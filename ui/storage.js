// IndexedDB-backed persistence for the desktop chat state.
//
// Conversations/messages used to live in localStorage, whose ~5MB origin quota
// a single large phone-backup import can exceed (forcing message trimming).
// This module moves those keys into IndexedDB — database "kachat-desktop",
// a single "kv" object store keyed by the exact same account-scoped key
// strings app.js already uses — while keeping the app's READ path fully
// synchronous:
//
//   * initChatStorage() opens the database once at startup and warms an
//     in-memory Map with every stored entry (all accounts). It also performs a
//     one-time migration: chat-state keys still sitting in localStorage are
//     copied into IndexedDB and then REMOVED from localStorage, freeing the
//     quota for everything that stays there (settings, caches, dock prefs…).
//   * chatStorageGetSync() reads from that cache — no async plumbing anywhere
//     in the app's state-restore paths.
//   * chatStorageSetSync() updates the cache immediately and schedules a
//     debounced (300ms) fire-and-forget IndexedDB write; concurrent writes to
//     the same key coalesce so only the latest snapshot is flushed.
//   * flushChatStorage() force-starts any pending write immediately —
//     called from beforeunload/visibilitychange as a best-effort final save.
//
// If IndexedDB is unavailable (Safari private mode, disabled storage, open
// timeout), the module degrades to plain localStorage passthrough — including
// the original synchronous QuotaExceededError, which app.js's legacy
// quota-aware persistState() fallback still handles.

const DB_NAME = "kachat-desktop";
const DB_VERSION = 1;
const STORE_NAME = "kv";
const FLUSH_DEBOUNCE_MS = 300;
const OPEN_TIMEOUT_MS = 5000;

const DELETE_SENTINEL = Symbol("kachat-storage-delete");

let db = null;
let durable = false; // true once IndexedDB is open and the cache is warmed
const cache = new Map(); // key -> stored value (mirror of the kv store)
const pendingWrites = new Map(); // key -> value | DELETE_SENTINEL
let flushTimer = null;
let flushErrorHandler = null;
// Overlapping flushes (audit 2026-11-29): a write's sequence number per key, so a failed batch
// re-queues a value only if nothing newer was written for that key since (whether still queued or
// already taken by a later flush). IndexedDB itself runs readwrite transactions on the store in the
// order they were created, so a later batch always lands after an earlier one; each flush still
// opens its transaction synchronously, which is what lets a pagehide flush finish.
const writeSeq = new Map(); // key -> sequence number of its latest set/remove
let nextWriteSeq = 0;
let flushCount = 0;
// The id of the last flush issued when a failed batch re-queued values: a flush that lands is only
// "everything is safe" (the success handler, which drops the emergency localStorage copies) when it
// was started after that, and so carried what was re-queued.
let lastRequeueFlushId = 0;
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;
let retryDelayMs = 0;
// Another tab took this account (ui/app.js pauseForOtherTab): nothing more is written from here.
let writesPaused = false;

function openDatabase() {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open blocked by another tab"));
  });
}

function openDatabaseWithTimeout(ms) {
  return Promise.race([
    openDatabase(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("IndexedDB open timed out")), ms)),
  ]);
}

function readAllEntries(database) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const keysRequest = store.getAllKeys();
    const valuesRequest = store.getAll();
    tx.oncomplete = () => {
      const keys = keysRequest.result || [];
      const values = valuesRequest.result || [];
      const entries = new Map();
      for (let i = 0; i < keys.length; i += 1) entries.set(String(keys[i]), values[i]);
      resolve(entries);
    };
    tx.onerror = () => reject(tx.error || new Error("IndexedDB read failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB read aborted"));
  });
}

function writeEntries(database, entries) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(STORE_NAME, "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    const store = tx.objectStore(STORE_NAME);
    for (const [key, value] of entries) {
      if (value === DELETE_SENTINEL) store.delete(key);
      else store.put(value, key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB write aborted"));
  });
}

/**
 * Open the database, warm the in-memory cache with every stored entry, and
 * migrate any localStorage keys matched by `shouldMigrateKey` into IndexedDB
 * (deleting them from localStorage afterwards — this is what frees the quota).
 * When both stores hold the same key, the IndexedDB copy wins (localStorage
 * can only contain a stale pre-migration copy at that point) and the stale
 * localStorage copy is still removed.
 *
 * Returns { durable } — false means IndexedDB is unusable and every
 * chatStorage*Sync call passes straight through to localStorage.
 */
export async function initChatStorage({ shouldMigrateKey = () => false, log = () => {}, resolveConflict = null } = {}) {
  if (durable) return { durable };
  try {
    if (typeof indexedDB === "undefined") throw new Error("IndexedDB is not available");
    db = await openDatabaseWithTimeout(OPEN_TIMEOUT_MS);
    const stored = await readAllEntries(db);
    for (const [key, value] of stored) cache.set(key, value);

    // One-time migration of matching localStorage keys.
    const migratable = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && shouldMigrateKey(key)) migratable.push(key);
      }
    } catch { /* localStorage itself unavailable — nothing to migrate */ }

    const toWrite = new Map();
    for (const key of migratable) {
      const value = localStorage.getItem(key);
      if (value === null) continue;
      if (cache.has(key)) {
        // Both hold it: the localStorage copy is the emergency one written when an IndexedDB save
        // failed (audit 2026-11-27), newer than what IndexedDB kept. The app merges the two
        // (resolveConflict); without it IndexedDB's copy stands.
        let merged = null;
        try { merged = resolveConflict ? resolveConflict(key, cache.get(key), value) : null; } catch { merged = null; }
        if (typeof merged === "string" && merged !== cache.get(key)) {
          cache.set(key, merged);
          toWrite.set(key, merged);
        }
        continue;
      }
      cache.set(key, value);
      toWrite.set(key, value);
    }
    if (toWrite.size > 0) {
      await writeEntries(db, toWrite); // awaited: only delete after a confirmed write
      log(`Migrated ${toWrite.size} chat-state key(s) from localStorage into IndexedDB.`);
    }
    for (const key of migratable) {
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    }

    durable = true;
    db.onversionchange = () => { try { db.close(); } catch { /* ignore */ } };
  } catch (error) {
    db = null;
    durable = false;
    log(`IndexedDB unavailable (${error?.message || error}) — chat state stays in localStorage.`);
  }
  return { durable };
}

/** Called (with the Error) whenever a debounced IndexedDB flush fails. */
export function setChatStorageFlushErrorHandler(handler) {
  flushErrorHandler = typeof handler === "function" ? handler : null;
}

let flushSuccessHandler = null;
/** Called after a debounced IndexedDB flush lands: what an emergency localStorage copy held is now
 *  safely in IndexedDB, and the copy can go. */
export function setChatStorageFlushSuccessHandler(handler) {
  flushSuccessHandler = typeof handler === "function" ? handler : null;
}

/** Synchronous read: warmed cache in IndexedDB mode, localStorage otherwise. */
export function chatStorageGetSync(key) {
  if (!durable) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  return cache.has(key) ? cache.get(key) : null;
}

/**
 * Synchronous write: cache is updated immediately (reads see it right away),
 * the IndexedDB write happens on a 300ms debounce. In localStorage-fallback
 * mode this writes synchronously and CAN throw QuotaExceededError — callers
 * (persistState) keep their legacy quota handling for exactly that case.
 */
export function chatStorageSetSync(key, value) {
  if (writesPaused) return;
  if (!durable) {
    localStorage.setItem(key, value);
    return;
  }
  // The same value again (a save on leaving, with nothing new) is on disk, or still queued: a failed write stays queued.
  if (cache.get(key) === value) return;
  cache.set(key, value);
  queueWrite(key, value);
}

export function chatStorageRemoveSync(key) {
  if (writesPaused) return;
  if (!durable) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    return;
  }
  cache.delete(key);
  queueWrite(key, DELETE_SENTINEL);
}

/** Every key the chat storage holds (the warmed cache, or localStorage in fallback mode). */
export function chatStorageKeysSync() {
  if (durable) return [...cache.keys()];
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
  } catch { /* localStorage itself unavailable */ }
  return keys;
}

/** Another tab has this account now (audit 2026-11-29): every later set and remove from this page
 *  is dropped. Whatever was queued before is written first. */
export function pauseChatStorageWrites() {
  if (writesPaused) return Promise.resolve();
  const flushed = flushChatStorage();
  writesPaused = true;
  return flushed;
}
export function chatStorageWritesPaused() { return writesPaused; }
/** Whether the chat storage is IndexedDB (true) or the localStorage fallback (false). */
export function chatStorageIsDurable() { return durable; }

function queueWrite(key, value) {
  nextWriteSeq += 1;
  writeSeq.set(key, nextWriteSeq);
  pendingWrites.set(key, value);
  scheduleFlush();
}

function scheduleFlush(delayMs = FLUSH_DEBOUNCE_MS) {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPendingWrites();
  }, delayMs);
}

/**
 * Start any pending IndexedDB write immediately (cancelling the debounce).
 * Safe to call from beforeunload: the transaction is opened synchronously, so
 * the browser will usually let it complete even as the page tears down.
 * Resolves to whether what was waiting landed.
 */
export function flushChatStorage() {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  return flushPendingWrites();
}

function flushPendingWrites() {
  if (!durable || pendingWrites.size === 0) return Promise.resolve(true);
  const batch = new Map(pendingWrites);
  const seqs = new Map([...batch.keys()].map((key) => [key, writeSeq.get(key)]));
  pendingWrites.clear();
  flushCount += 1;
  const flushId = flushCount;
  return writeEntries(db, batch).then(() => {
    retryDelayMs = 0;
    // Started before an earlier batch failed and re-queued its values: those are not written yet,
    // so the emergency copies covering them stay.
    if (flushId <= lastRequeueFlushId) return true;
    try { flushSuccessHandler?.(); } catch { /* the handler's own problem */ }
    return true;
  }, (error) => {
    // Re-queue what failed so a later flush retries it — unless a newer write for the same key
    // came after it (still queued, or already taken by a flush started meanwhile): written back,
    // this older value would land over it.
    let requeued = false;
    for (const [key, value] of batch) {
      if (writeSeq.get(key) !== seqs.get(key) || pendingWrites.has(key)) continue;
      pendingWrites.set(key, value);
      requeued = true;
    }
    if (requeued) lastRequeueFlushId = flushCount;
    try { flushErrorHandler?.(error); } catch { /* handler must not break flushing */ }
    // Nothing else may write for a while: the retry is scheduled here, backing off to 30 s.
    if (pendingWrites.size > 0) {
      retryDelayMs = retryDelayMs ? Math.min(retryDelayMs * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
      scheduleFlush(retryDelayMs);
    }
    return false;
  });
}

// ---------------------------------------------------------------------------
// Low-level async API (kv store of JSON-serializable values). The app itself
// uses the synchronous cache facade above; these are the primitives for code
// that can await (and they keep the cache coherent when IndexedDB is active).
// ---------------------------------------------------------------------------

