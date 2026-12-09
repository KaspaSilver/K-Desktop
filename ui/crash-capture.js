// Crash capture for Diagnostics (iOS 8e1c3500 CrashCapture): the diagnostics file held only the
// session it was exported from (app.log, the newest 400 lines of this page load), so a page that
// broke and was reloaded lost what broke it. Kept here, across reloads:
// - every engine log line, timestamped, in a log of at most 3 MB (`log-history.txt` in the file),
//   oldest first, a "Launch K …" line at each page load;
// - each uncaught error and unhandled promise rejection with its stack (`crashes/`, the newest 20,
//   each kept once by content).
// Its own IndexedDB database ("k-diagnostics"), apart from the chat store: no account's data, and it
// keeps writing when another tab holds the account. Lines are written in batches (every 2 s, at once
// for an error, and when the page is hidden or closed). Addresses and tx ids are shortened as in app.log.

import { shortenLogAddresses, shortenLogTxIds } from "./log-addresses.js";

export const CRASH_LOG_CAP_BYTES = 3_000_000;
export const CRASH_REPORTS_KEPT = 20;
const FLUSH_MS = 2000;
const TRIM_EVERY_FLUSHES = 50;

const shorten = (text) => shortenLogTxIds(shortenLogAddresses(String(text ?? "")));

/** "2026-12-09T22-06-18Z", as iOS names its crash files. */
export function crashFileStamp(date) {
  return date.toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
}

/** 8 hex characters of FNV-1a over `text`: a report's identity, as iOS's 4 bytes of SHA-256. */
export function crashDigest(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Errors that say nothing or aren't K's: a cross-origin script's "Script error.", the browser's
 *  ResizeObserver notice. */
function ignoredError(message, error) {
  if (!error && /^Script error\.?$/i.test(message)) return true;
  return /ResizeObserver loop/i.test(message);
}

/**
 * `backend`: { addChunk(text), chunks() -> [{ key, text }] oldest first, deleteChunks(keys),
 *              putReport({ name, digest, text }), reports() -> [{ name, digest, text }], deleteReports(names) }
 */
export function createCrashCapture({ backend, now = () => new Date(), logCapBytes = CRASH_LOG_CAP_BYTES,
  keptReports = CRASH_REPORTS_KEPT, flushMs = FLUSH_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = [];
  let timer = null;
  let flushes = 0;
  let started = false;
  let version = "?";
  let writing = Promise.resolve();

  const queue = (work) => {
    writing = writing.then(work).catch(() => { /* diagnostics never break the app */ });
    return writing;
  };

  function schedule() {
    if (timer || !backend) return;
    timer = setTimer(() => { timer = null; void flush(); }, flushMs);
  }

  function flush() {
    if (timer) { clearTimer(timer); timer = null; }
    if (!backend || !pending.length) return writing;
    const text = pending.join("");
    pending = [];
    flushes += 1;
    const trimToo = flushes % TRIM_EVERY_FLUSHES === 0;
    return queue(async () => {
      await backend.addChunk(text);
      if (trimToo) await trimLog();
    });
  }

  async function trimLog() {
    const chunks = await backend.chunks();
    let total = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0);
    const drop = [];
    for (const chunk of chunks) {
      if (total <= logCapBytes) break;
      total -= chunk.text.length;
      drop.push(chunk.key);
    }
    if (drop.length) await backend.deleteChunks(drop);
  }

  function append(message) {
    pending.push(`${now().toISOString()} ${shorten(message)}\n`);
    schedule();
  }

  /** "Launch K 5.5.1 (5), build 460, <browser>": the first line of each page load. */
  function start({ versionLabel = "?", build = "?", userAgent = "" } = {}) {
    if (started) return;
    started = true;
    version = `${versionLabel}, build ${build}`;
    pending.unshift(`${now().toISOString()} === Launch K ${version}, ${userAgent || "unknown browser"} ===\n`);
    schedule();
    void queue(() => trimLog());
  }

  /** An uncaught error or unhandled rejection: kept as a report and in the log, written at once. */
  function recordError(kind, error, message = "") {
    // The error's own message first: the event's reads "Uncaught TypeError: …".
    const text = String(error?.message || (typeof error === "string" ? error : "") || message || "");
    if (ignoredError(text, error)) return writing;
    const name = error?.name || (error && typeof error === "object" ? error.constructor?.name : "") || "Error";
    const stack = String(error?.stack || "").trim();
    let detail = `${name}: ${text}`;
    if (!text && error != null && typeof error === "object") {
      try { detail = `${name}: ${JSON.stringify(error)}`; } catch { /* keep the name */ }
    }
    // A stack that starts with "TypeError: …" already says it.
    const body = shorten(`${kind}\nK ${version}\n${stack.startsWith(detail) ? stack : `${detail}${stack ? `\n${stack}` : ""}`}`);
    const at = now();
    const digest = crashDigest(body);
    const slug = kind.toLowerCase().includes("rejection") ? "rejection" : "error";
    pending.push(`${at.toISOString()} ${body.replace(/\n/g, "\n    ")}\n`);
    if (!backend) return writing;
    const report = { name: `${crashFileStamp(at)}-${slug}-${digest}.txt`, digest, text: `${at.toISOString()} ${body}\n` };
    void flush();
    return queue(async () => {
      const reports = await backend.reports();
      if (reports.some((existing) => existing.digest === digest)) return;
      await backend.putReport(report);
      const newestFirst = [...reports, report].sort((a, b) => (a.name < b.name ? 1 : -1));
      const extra = newestFirst.slice(keptReports).map((old) => old.name);
      if (extra.length) await backend.deleteReports(extra);
    });
  }

  /** The log across reloads, then each report, newest first: what Diagnostics adds to its file. */
  async function exportFiles() {
    await flush();
    await writing;
    if (!backend) return [];
    const out = [];
    try {
      const history = (await backend.chunks()).map((chunk) => chunk.text).join("");
      if (history) out.push({ name: "log-history.txt", data: history });
      const reports = (await backend.reports()).sort((a, b) => (a.name < b.name ? 1 : -1));
      for (const report of reports) out.push({ name: `crashes/${report.name}`, data: report.text });
    } catch { /* the file goes without them */ }
    return out;
  }

  return { start, append, recordError, flush, exportFiles, trimLog };
}

/** Uncaught errors and unhandled rejections of `target` (the window) go to `capture`. */
export function installCrashHandlers(capture, target = globalThis) {
  if (!target?.addEventListener) return;
  target.addEventListener("error", (event) => {
    // A failed <img>/<script> load reaches the window only in the capture phase; this listener isn't one.
    if (event?.target && event.target !== target) return;
    void capture.recordError("Uncaught error", event?.error, event?.message
      || (event?.filename ? `at ${event.filename}:${event.lineno}:${event.colno}` : ""));
  });
  target.addEventListener("unhandledrejection", (event) => {
    void capture.recordError("Unhandled rejection", event?.reason);
  });
  const flushNow = () => { void capture.flush(); };
  target.addEventListener("pagehide", flushNow);
  target.document?.addEventListener?.("visibilitychange", () => {
    if (target.document.visibilityState === "hidden") flushNow();
  });
}

/** The IndexedDB backend: database "k-diagnostics", a "log" store of chunks (auto-numbered, oldest
 *  first) and a "crashes" store of reports by name. Null where IndexedDB isn't there. */
export function indexedDbCrashBackend(idb = globalThis.indexedDB) {
  if (!idb) return null;
  let opened = null;
  const open = () => (opened ||= new Promise((resolve, reject) => {
    const request = idb.open("k-diagnostics", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("log")) db.createObjectStore("log", { autoIncrement: true });
      if (!db.objectStoreNames.contains("crashes")) db.createObjectStore("crashes", { keyPath: "name" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opened = null; reject(request.error || new Error("k-diagnostics did not open")); };
    request.onblocked = () => { opened = null; reject(new Error("k-diagnostics is blocked")); };
  }));
  const run = async (storeName, mode, work) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      Promise.resolve(work(store, (value) => { result = value; })).catch(reject);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("aborted"));
    });
  };
  const all = (storeName) => run(storeName, "readonly", (store, done) => {
    const rows = [];
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) { done(rows); return; }
      rows.push({ key: at.key, value: at.value });
      at.continue();
    };
  });
  return {
    addChunk: (text) => run("log", "readwrite", (store) => { store.add(text); }),
    chunks: async () => (await all("log")).map((row) => ({ key: row.key, text: String(row.value) })),
    deleteChunks: (keys) => run("log", "readwrite", (store) => { for (const key of keys) store.delete(key); }),
    putReport: (report) => run("crashes", "readwrite", (store) => { store.put(report); }),
    reports: async () => (await all("crashes")).map((row) => row.value),
    deleteReports: (names) => run("crashes", "readwrite", (store) => { for (const name of names) store.delete(name); }),
  };
}

/** The app's one capture: errors are caught from the moment this module loads. */
export const crashCapture = createCrashCapture({ backend: typeof window === "undefined" ? null : indexedDbCrashBackend() });
if (typeof window !== "undefined") installCrashHandlers(crashCapture, window);
