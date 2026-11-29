// Keeps localStorage JSON maps in memory with coalesced writes (K 09c9e601, audit 2026-11-28 M11:
// the used-address cache was read and rewritten whole for every address). Desktop's last-known
// spending balances and used state (kachat-spending-balcache-v1, per account) were parsed whole for
// every row of an address list and written whole for every "used" answer; now a key is read once,
// changes land in memory at once, and one write per key goes out after `delayMs` (or on flush).
//
// And a short-lived reuse of a live list (L12, K recentSpendingAddressList): address pickers
// reuse the last list for `maxAgeMs` for the same key, cleared whenever the account's addresses
// change (a hide, label or reveal).
//
// Pure apart from the storage and timers handed in. Tested by tools/test-ios-09c9e601-wallet.mjs.

/**
 * `storage`: { getItem, setItem }. `canWrite(key)`: false drops a pending write (the account was
 * removed meanwhile, so its data mustn't come back).
 */
export function createCoalescedJsonCache({
  storage, delayMs = 1000, canWrite = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id),
} = {}) {
  const memory = new Map(); // key -> object
  const dirty = new Set();
  let timer = null;

  function read(key) {
    if (memory.has(key)) return memory.get(key);
    let value = {};
    try {
      const parsed = JSON.parse(storage.getItem(key) || "{}");
      value = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { value = {}; }
    memory.set(key, value);
    return value;
  }

  function flush() {
    if (timer != null) { clearTimer(timer); timer = null; }
    for (const key of [...dirty]) {
      dirty.delete(key);
      if (!memory.has(key)) continue;
      try { if (canWrite(key)) storage.setItem(key, JSON.stringify(memory.get(key))); } catch { /* best-effort */ }
    }
  }

  function schedule() {
    if (timer != null) return;
    timer = setTimer(() => { timer = null; flush(); }, delayMs);
  }

  /** Entries merged in (each replaces that address's entry), written once soon. */
  function update(key, updates) {
    const map = read(key);
    let changed = false;
    for (const [field, entry] of Object.entries(updates || {})) {
      if (JSON.stringify(map[field]) === JSON.stringify(entry)) continue;
      map[field] = entry;
      changed = true;
    }
    if (!changed) return false;
    dirty.add(key);
    schedule();
    return true;
  }

  /** Drops a key from memory and any write pending for it (its account was removed). */
  function forget(key) {
    memory.delete(key);
    dirty.delete(key);
  }

  /** Everything dropped: memory, the writes pending and their timer (Settings > Cache clears the
   *  stored copies, which nothing held here may write back; audit 2026-11-29 wallet 12). */
  function clear() {
    if (timer != null) { clearTimer(timer); timer = null; }
    memory.clear();
    dirty.clear();
  }

  return { read, update, flush, forget, clear, pending: () => dirty.size };
}

/** The last list per key, reused for `maxAgeMs` (K RecentSpendingList, 20 s). */
export function createRecentList({ maxAgeMs = 20_000, now = () => Date.now() } = {}) {
  let snap = null; // { key, at, value }
  return {
    get(key) {
      if (!snap || snap.key !== key || now() - snap.at >= maxAgeMs) return null;
      return snap.value;
    },
    set(key, value) { snap = { key, at: now(), value }; },
    clear() { snap = null; },
  };
}
