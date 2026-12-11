// Show now, check later (K 1c54aa68 UnverifiedSenders, audits 2026-12-10-6 S1 and -7): a 1:1 message carries no
// sender signature, so only its transaction's inputs prove who sent it, and the message indexer's word is all Desktop
// had. An incoming row from the last day is shown at once, like any other, and checked afterwards against the REST
// API. The check only ever tags the bubble: it never removes, hides, holds or rewrites a row, and it never says
// someone else sent it (a REST server could fake that).
//   - proven (the contact signed an input): no tag, remembered;
//   - until settled: "Checking sender…", tried again on a backoff;
//   - settled as not proven (a definite answer without the contact, or 6 unknown answers): "Sender not verified".
// Per account, saved: `{ rows: { txid: { c, t, a, n, s } }, proven: [txid] }`, at most CAP rows and PROVEN_CAP proven.

export const SENDER_CHECK_KEY = "kachat-unverified-senders-v1";
export const SENDER_TAG = Object.freeze({ checking: "checking", notVerified: "notVerified" });
const CAP = 500;
const PROVEN_CAP = 5_000;
const PER_PASS = 10;
const CONCURRENCY = 3;
const MAX_UNKNOWN = 6;
const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const TXID = /^[0-9a-f]{64}$/;

/**
 * `storage`: localStorage-like. `account()`: the account open now. `rows()`: the incoming 1:1 rows to consider,
 * `[{ txid, contact, timeMs }]`. `prove({ txId, expected })`: "proven" | "forged" | "unknown". `isActive()`: the
 * window is in front. `onChange(txids)`: tags changed for these rows.
 */
export function createSenderCheck({ storage, account, rows, prove, isActive = () => true, onChange = () => {}, now = () => Date.now(), storageKey = null }) {
  let owner = null;
  let book = { rows: {}, proven: [] };
  let provenSet = new Set();
  let running = false;

  // the app files it under the account's own prefix (Delete Account takes it with the rest)
  const keyFor = (wallet) => (storageKey ? storageKey(wallet) : `${SENDER_CHECK_KEY}:${String(wallet || "").toLowerCase()}`);
  function load() {
    const wallet = String(account() || "").toLowerCase();
    if (wallet === owner) return wallet;
    owner = wallet;
    book = { rows: {}, proven: [] };
    if (wallet) {
      try {
        const saved = JSON.parse(storage.getItem(keyFor(wallet)) || "null");
        if (saved && typeof saved === "object") book = { rows: saved.rows && typeof saved.rows === "object" ? saved.rows : {}, proven: Array.isArray(saved.proven) ? saved.proven : [] };
      } catch { /* a fresh book */ }
    }
    provenSet = new Set(book.proven);
    return wallet;
  }
  function save(wallet) {
    if (!wallet || wallet !== owner) return;
    const entries = Object.entries(book.rows).sort((a, b) => Number(b[1].t || 0) - Number(a[1].t || 0)).slice(0, CAP);
    book.rows = Object.fromEntries(entries);
    if (book.proven.length > PROVEN_CAP) book.proven = book.proven.slice(-PROVEN_CAP);
    try { storage.setItem(keyFor(wallet), JSON.stringify(book)); } catch { /* best-effort */ }
  }

  /** The rows from the last day not yet proven or noted: noted now, as "Checking sender…". Older rows leave. */
  function noteRecent(wallet) {
    const cutoff = now() - RECENT_WINDOW_MS;
    let changed = false;
    for (const [txid, row] of Object.entries(book.rows)) {
      if (Number(row.t || 0) < cutoff) { delete book.rows[txid]; changed = true; }
    }
    const noted = [];
    for (const row of rows() || []) {
      const txid = String(row?.txid || "").toLowerCase();
      const contact = String(row?.contact || "").toLowerCase();
      const timeMs = Math.min(Number(row?.timeMs || 0) || now(), now());
      if (!TXID.test(txid) || !contact || contact === wallet || timeMs < cutoff || provenSet.has(txid) || book.rows[txid]) continue;
      book.rows[txid] = { c: contact, t: timeMs, a: 0, n: 0, s: 0 };
      noted.push(txid);
      changed = true;
    }
    return { changed, noted };
  }

  /** What a row's bubble shows: SENDER_TAG.checking, SENDER_TAG.notVerified, or null (proven, old, or not checked). */
  function tag(txid) {
    const wallet = load();
    if (!wallet) return null;
    const row = book.rows[String(txid || "").toLowerCase()];
    if (!row || Number(row.t || 0) < now() - RECENT_WINDOW_MS) return null;
    return row.s === 1 ? SENDER_TAG.notVerified : SENDER_TAG.checking;
  }

  /** One pass: notes new rows, then checks at most PER_PASS due rows, CONCURRENCY at a time. */
  async function pass() {
    if (running || !isActive()) return;
    const wallet = load();
    if (!wallet) return;
    running = true;
    const changedRows = new Set();
    try {
      const { changed, noted } = noteRecent(wallet);
      for (const txid of noted) changedRows.add(txid);
      if (changed) save(wallet);
      const due = Object.entries(book.rows)
        .filter(([, row]) => row.s === 0 && Number(row.n || 0) <= now())
        .sort((a, b) => Number(b[1].t || 0) - Number(a[1].t || 0))
        .slice(0, PER_PASS);
      for (let start = 0; start < due.length; start += CONCURRENCY) {
        const batch = due.slice(start, start + CONCURRENCY);
        const verdicts = await Promise.all(batch.map(async ([txid, row]) => {
          try { return await prove({ txId: txid, expected: row.c }); } catch { return "unknown"; }
        }));
        // another account opened meanwhile: nothing of this one is written into it
        if (String(account() || "").toLowerCase() !== wallet) return;
        batch.forEach(([txid, row], index) => {
          const verdict = verdicts[index];
          if (!book.rows[txid]) return;
          if (verdict === "proven") {
            delete book.rows[txid];
            if (!provenSet.has(txid)) { provenSet.add(txid); book.proven.push(txid); }
          } else if (verdict === "forged") {
            // a definite answer without the contact: settled, said as "not verified", never "forged"
            row.s = 1;
          } else {
            row.a = Number(row.a || 0) + 1;
            if (row.a >= MAX_UNKNOWN) row.s = 1;
            else row.n = now() + BACKOFF_MS[Math.min(row.a - 1, BACKOFF_MS.length - 1)];
          }
          changedRows.add(txid);
        });
        save(wallet);
        if (!isActive()) break;
      }
    } finally {
      running = false;
      if (changedRows.size) { try { onChange([...changedRows]); } catch { /* the chat draws again later */ } }
    }
  }

  /** Coming back to K: rows under ten minutes old are tried again on the next pass. */
  function retryFreshRows() {
    const wallet = load();
    if (!wallet) return;
    const fresh = now() - 10 * 60 * 1000;
    for (const row of Object.values(book.rows)) if (row.s === 0 && Number(row.t || 0) >= fresh) row.n = 0;
  }

  /** Delete Account / sign-out of this account's data: its book goes. */
  function forget(wallet) {
    try { storage.removeItem(keyFor(wallet)); } catch { /* nothing saved */ }
    if (String(wallet || "").toLowerCase() === owner) { owner = null; book = { rows: {}, proven: [] }; provenSet = new Set(); }
  }

  return { pass, tag, retryFreshRows, forget, keyFor };
}
