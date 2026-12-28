// An address's history as Manage Addresses and Cold Storage read it (K 9e6d97bf, owner 2026-11-30:
// "history took long to show"). Pure apart from the `fetch` it is handed, so
// tools/test-ios-9e6d97bf-wallet.mjs runs it as is; ui/app.js and ui/coldstorage.js draw the rows.
//
// - A page is retried on a backoff (K ChatService.fetchFullTransactionsResult,
//   historyPageRetryDelaysSeconds 0 / 0.6 / 2 / 5): the first try waits 10 s, a retry 20 s. K's
//   retry also takes a connection of its own, since a pooled one that died quietly held every try
//   until a force close; a web page can't pick its connection, so here the timeout is what keeps a
//   dead one from holding the read (an aborted request isn't waited on again).
// - A spending address's history opens on the newest 25 when nothing shows yet, then reads up to 200
//   (K SpendingAddressTransactionHistoryView.loadTransactions).
// - The last full list read for an address is kept while K runs, so reopening its history draws it
//   at once and refreshes underneath (K AddressHistoryMemory): memory only, 12 addresses, cleared on
//   an account switch. A read that fails with nothing keeps what's shown.

/** Seconds before each try of a page (K historyPageRetryDelaysSeconds), in ms. */
export const HISTORY_PAGE_RETRY_DELAYS_MS = Object.freeze([0, 600, 2000, 5000]);
/** How long the first try of a page waits, and a retry (K: 10 s on the shared connection, 20 s). */
export const HISTORY_FIRST_TRY_TIMEOUT_MS = 10_000;
export const HISTORY_RETRY_TIMEOUT_MS = 20_000;
/** The newest this many first, while the rest load (K: pageSize 25, maxTransactions 25). */
export const HISTORY_FIRST_SHOWN = 25;
/** Then up to this many, in one page (K: pageSize 200, maxTransactions 200). */
export const HISTORY_FULL_READ = 200;
/** How many addresses' lists the memory keeps (K AddressHistoryMemory.limit). */
export const HISTORY_MEMORY_LIMIT = 12;

/** The Kaspa REST API counts what one internet connection asks (3,000 points that fill back up at about 2 a second, a point an
 *  address in a big lookup, shared with every other app and phone on it) and says how long to wait once that's used up: until
 *  when, per server. Giving up after the 8 s above left gifts on "Checking…" (K 9eb1c52b, owner 2026-12-28). */
const limitedUntil = new Map();
/** The longest one page waits for that in all, and what a caller with another way to know gives it. */
export const HISTORY_LONGEST_LIMIT_WAIT_MS = 90_000;
const HISTORY_SHORT_LIMIT_WAIT_MS = 8_000;
function noteLimit(response, base, now) {
  const seconds = Number(String(response?.headers?.get?.("Retry-After") ?? "").trim());
  if (Number.isFinite(seconds) && seconds > 0) limitedUntil.set(base, now() + Math.min(seconds, 600) * 1000);
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  if (typeof AbortController === "undefined") return undefined;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/**
 * An address's history from the Kaspa REST server, newest first, a page at a time: `{ transactions,
 * complete }`. `complete` is false when a page could not be read after every try (a genuinely
 * incomplete read, not the end of the list): the caller says so rather than present a short list as
 * the whole story; `truncated` is true when it stopped at `maxTransactions` (more may be there). `fetchImpl(url, init)` is
 * the fetch to use; `sleep(ms)` waits between tries. When the server says to wait (429 with Retry-After), a page does, up to
 * 90 s; `waitsForLimit: false` is for a caller with another way to know, which a minute's wait would only hold up.
 */
export async function fetchAddressHistoryResult(address, {
  baseUrl, pageSize = 50, maxTransactions = 10_000, fetchImpl = globalThis.fetch, sleep = defaultSleep,
  delaysMs = HISTORY_PAGE_RETRY_DELAYS_MS, waitsForLimit = true, now = () => Date.now(),
} = {}) {
  const clean = String(address || "").trim();
  const base = String(baseUrl || "https://api.kaspa.org").replace(/\/+$/, "");
  const all = [];
  if (!clean) return { transactions: all, complete: true }; // an empty address would 404 as /addresses//…
  let offset = 0;
  while (all.length < maxTransactions) {
    const url = `${base}/addresses/${encodeURIComponent(clean)}/full-transactions?limit=${pageSize}&offset=${offset}&resolve_previous_outpoints=light`;
    let page = null;
    const giveUpAt = now() + (waitsForLimit ? HISTORY_LONGEST_LIMIT_WAIT_MS : HISTORY_SHORT_LIMIT_WAIT_MS);
    for (let attempt = 0; attempt < delaysMs.length; attempt += 1) {
      let pause = delaysMs[attempt];
      const left = (limitedUntil.get(base) || 0) - now();
      if (left > 0) {
        // a little apart, so everything that waited doesn't ask in the same instant
        const wait = left + 200 + Math.random() * 1300;
        if (now() + wait > giveUpAt) break;
        pause = Math.max(pause, wait);
      }
      if (pause > 0) await sleep(pause);
      try {
        const response = await fetchImpl(url, {
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: timeoutSignal(attempt === 0 ? HISTORY_FIRST_TRY_TIMEOUT_MS : HISTORY_RETRY_TIMEOUT_MS),
        });
        if (!response?.ok) {
          // 4xx other than 429 will not improve by asking again
          const status = Number(response?.status) || 0;
          if (status === 429) noteLimit(response, base, now);
          if (status === 429 || status >= 500 || status === 0) continue;
          break;
        }
        const json = await response.json();
        if (!Array.isArray(json)) continue;
        page = json;
        break;
      } catch { /* timed out or unreachable: the next try */ }
    }
    if (!page) return { transactions: all, complete: false };
    if (!page.length) break;
    all.push(...page);
    if (page.length < pageSize) break;
    offset += page.length;
  }
  // `truncated`: it stopped at `maxTransactions`, so older ones may be there unread; "nothing older" can't be told from it
  // (audit 2026-12-07 M13)
  return { transactions: all.slice(0, maxTransactions), complete: true, truncated: all.length >= maxTransactions };
}

/**
 * One history load (K loadTransactions). `shown` is what's on screen now (the remembered list, or
 * nothing); `firstPage` asks for the newest 25 first when nothing shows; `read(pageSize, max)` ->
 * `{ transactions, complete }`; `belongs(tx)` keeps what belongs in history (block rewards the chain
 * never accepted paid nothing); `show(list)` draws the first 25 while the rest load; `isCurrent()`
 * false once a newer load or another address took over (null is returned then).
 * Returns `{ transactions, complete, remember }`: what to show, whether the read was whole, and
 * whether to keep it as the address's last list.
 */
export async function loadAddressHistory({ shown = [], firstPage = false, read, belongs = () => true, show = () => {}, isCurrent = () => true }) {
  let current = Array.isArray(shown) ? shown : [];
  if (firstPage && !current.length) {
    const first = await read(HISTORY_FIRST_SHOWN, HISTORY_FIRST_SHOWN);
    if (!isCurrent()) return null;
    // It failed with nothing: say so now, not after the long read's own retries too (K ad477625).
    // Try Again reads again.
    if (!first.complete && !first.transactions.length) return { transactions: current, complete: false, remember: false };
    if (!current.length && first.transactions.length) {
      current = first.transactions.filter(belongs);
      if (current.length) show(current);
    }
    // all of it fitted: nothing more to read
    if (first.complete && first.transactions.length < HISTORY_FIRST_SHOWN) {
      return { transactions: current, complete: true, remember: true };
    }
  }
  const result = await read(HISTORY_FULL_READ, HISTORY_FULL_READ);
  if (!isCurrent()) return null;
  // A read that failed with nothing keeps what's shown (the last list, or the first 25).
  if (result.complete || result.transactions.length) {
    return { transactions: result.transactions.filter(belongs), complete: result.complete, remember: result.complete };
  }
  return { transactions: current, complete: false, remember: false };
}

/** The last history read for each address (K AddressHistoryMemory): `transactions(address, account)`
 *  -> a copy of the list, or null; `store(list, address, account)`. Kept for `limit` addresses, the
 *  oldest stored going first; all of it dropped when `account` (the hot wallet's address) changes. */
export function createAddressHistoryMemory({ limit = HISTORY_MEMORY_LIMIT } = {}) {
  let lists = new Map();
  let account = null;
  const checkAccount = (current) => {
    const key = String(current || "").toLowerCase();
    if (key !== account) {
      lists = new Map();
      account = key;
    }
  };
  return {
    transactions(address, currentAccount) {
      checkAccount(currentAccount);
      const list = lists.get(String(address || "").toLowerCase());
      return list ? [...list] : null;
    },
    store(transactions, address, currentAccount) {
      checkAccount(currentAccount);
      const key = String(address || "").toLowerCase();
      if (!key) return;
      lists.delete(key);
      lists.set(key, [...(transactions || [])]);
      while (lists.size > limit) lists.delete(lists.keys().next().value);
    },
  };
}

/** The one memory Manage Addresses and Cold Storage share, as K's. */
export const addressHistoryMemory = createAddressHistoryMemory();
