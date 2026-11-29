// Stores bucketed by wallet ({ [wallet]: bucket }), kept as one stored value per wallet
// (audit 2026-11-29). The group messages, seen ids, reactions and edits were each one value for
// every account on the device. Each tab holds its own copy (the chat storage's cache is filled once
// at start) and wrote the whole value back, so two tabs on two accounts overwrote each other's
// buckets, and a pending save could put back an account another tab had just deleted.
//
// Now each wallet's bucket is its own key, `<prefix>:<wallet>:<baseKey>` - the account-scoped form
// Delete Account sweeps - and a save writes only the buckets this page changed since it last read
// or wrote them. Callers keep the { [wallet]: bucket } shape. The old single value is split into
// per-wallet keys the first time it is read, then removed; a wallet that already has its own key
// keeps it (that one is newer).
//
// `storage`: { get(key) -> string | null, set(key, value), remove(key), keys() -> string[] }.
// set may throw (localStorage full); saveAll then throws the first error after trying the rest.

const isBucket = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function walletBucketKey(prefix, baseKey, wallet) {
  return `${prefix}:${wallet}:${baseKey}`;
}

/** The wallet a stored key belongs to, or "" when it is not one of this store's keys. */
export function walletOfBucketKey(prefix, baseKey, key) {
  const head = `${prefix}:`;
  const tail = `:${baseKey}`;
  const text = String(key || "");
  if (!text.startsWith(head) || !text.endsWith(tail) || text.length <= head.length + tail.length) return "";
  return text.slice(head.length, text.length - tail.length);
}

export function createWalletBucketStore({ baseKey, prefix, storage }) {
  // wallet -> its bucket as this page last read or wrote it. A bucket that still serializes the
  // same was not changed here, and is never written: another tab may have changed or removed it.
  const known = new Map();
  const keyFor = (wallet) => walletBucketKey(prefix, baseKey, wallet);

  function migrateLegacy() {
    let raw = null;
    try { raw = storage.get(baseKey); } catch { return; }
    if (raw == null) return;
    let legacy = null;
    try { legacy = JSON.parse(raw); } catch { legacy = null; }
    if (isBucket(legacy)) {
      for (const [wallet, bucket] of Object.entries(legacy)) {
        if (!wallet || !isBucket(bucket)) continue;
        const key = keyFor(wallet);
        if (storage.get(key) != null) continue;
        // A failure (storage full) leaves the old value in place, to be split next time.
        storage.set(key, JSON.stringify(bucket));
      }
    }
    storage.remove(baseKey);
  }

  /** Every wallet's bucket: { [wallet]: bucket }, freshly parsed. */
  function loadAll() {
    try { migrateLegacy(); } catch { /* split on a later read */ }
    const all = {};
    let keys = [];
    try { keys = [...storage.keys()]; } catch { keys = []; }
    for (const key of keys) {
      const wallet = walletOfBucketKey(prefix, baseKey, key);
      if (!wallet) continue;
      let raw = null;
      try { raw = storage.get(key); } catch { raw = null; }
      if (raw == null) continue;
      let bucket = null;
      try { bucket = JSON.parse(raw); } catch { bucket = null; }
      if (!isBucket(bucket)) continue;
      all[wallet] = bucket;
      known.set(wallet, raw);
    }
    return all;
  }

  /** Writes the buckets of `all` that changed since this page read or wrote them. A wallet left out
   *  of `all` is left alone (forget() removes one). */
  function saveAll(all) {
    let failure = null;
    for (const [wallet, bucket] of Object.entries(isBucket(all) ? all : {})) {
      if (!wallet || !isBucket(bucket)) continue;
      const serialized = JSON.stringify(bucket);
      const before = known.get(wallet);
      if (serialized === before) continue;
      if (before === undefined && serialized === "{}") continue;
      try {
        storage.set(keyFor(wallet), serialized);
        known.set(wallet, serialized);
      } catch (error) {
        if (!failure) failure = error;
      }
    }
    if (failure) throw failure;
    return true;
  }

  /** A wallet's bucket goes (Delete Account), with what an unsplit old value held for it. The
   *  caller drops any copy it holds in memory, or its next save writes the bucket again. */
  function forget(wallet) {
    if (!wallet) return;
    try { migrateLegacy(); } catch { /* the old value is cleaned by the caller's sweep */ }
    known.delete(wallet);
    storage.remove(keyFor(wallet));
  }

  return { baseKey, keyFor, loadAll, saveAll, forget };
}
