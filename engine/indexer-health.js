// Whether the KaChat indexer is answering (iOS 4f8e14bb IndexerHealth, KaPost ee5ec98). It counts as
// down only after several failures in a row, so one timeout never moves the app off it, and failures
// within a few seconds of each other count once: a dropped connection fails everything in flight
// together. While it's down, one cheap request a minute checks whether it's back.
//
// This sees failures only. An indexer that answers 200 with old data looks healthy here, on iOS too.

export const INDEXER_FAILURE_SPACING_MS = 5_000;
export const INDEXER_FAILURES_TO_GO_DOWN = 3;
/** Failures further apart than this aren't a run. */
export const INDEXER_FAILURE_WINDOW_MS = 120_000;
export const INDEXER_RETRY_INTERVAL_MS = 60_000;
/** Recovery probes that must answer in a row, with no failed read between, before an outage ends
 *  (KaPost 369794e, KaPlay 077d777): the probe is one tiny read, which can pass in a partial outage
 *  while real pages still fail - one pass reloaded everything, failed three times and went down
 *  again about once a minute. A real read that answers ends it at once. */
export const INDEXER_PROBE_PASSES_TO_RECOVER = 2;
/** An aborted request this old was a timeout, not someone moving on (Desktop's timeouts are aborts). */
export const INDEXER_TIMEOUT_ABORT_MS = 10_000;
/** On recovery the sync cursors go back to the outage's start minus this (iOS catchUpAfterIndexerOutage). */
export const INDEXER_RECOVERY_MARGIN_MS = 10 * 60 * 1000;

const OUTAGE_KEY = "kachat_indexer_down_since";

/** The origin an indexer URL is tracked under, or "" for no URL. */
export function indexerKey(url) {
  try { return new URL(String(url || "")).origin.toLowerCase(); } catch { return ""; }
}

function readStoredOutages(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(OUTAGE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}

/** The detector, per indexer origin. `storage` keeps an outage across a reload, so the first answer
 *  after it still closes it and the window read from the chain is read again from the indexer. */
export function createIndexerHealth({ now = () => Date.now(), storage = globalThis.localStorage ?? null } = {}) {
  const entries = new Map();
  const listeners = new Set();
  const entry = (key) => {
    let found = entries.get(key);
    if (!found) {
      const unfinished = Number(readStoredOutages(storage)[key]) || null;
      found = { downSince: null, unfinished, failures: 0, lastFailureAt: -Infinity, retryAt: -Infinity, probing: false, probePasses: 0 };
      entries.set(key, found);
    }
    return found;
  };
  const store = () => {
    try {
      const all = {};
      for (const [key, value] of entries) {
        const since = value.downSince ?? value.unfinished;
        if (since != null) all[key] = since;
      }
      if (Object.keys(all).length) storage?.setItem(OUTAGE_KEY, JSON.stringify(all));
      else storage?.removeItem(OUTAGE_KEY);
    } catch { /* kept for this page */ }
  };
  const announce = (change) => {
    for (const listener of listeners) { try { listener(change); } catch { /* the others still hear */ } }
  };
  return {
    isDown: (url) => entry(indexerKey(url)).downSince != null,
    /** When the current outage began (ms), or null. */
    downSince: (url) => entry(indexerKey(url)).downSince,
    /** Up, but a request failed lately (within the failure window): Connection Status says
     *  Degraded (K 8cb4c88e IndexerHealth.hasRecentFailures). */
    hasRecentFailures(url) {
      const found = entry(indexerKey(url));
      return found.failures > 0 && now() - found.lastFailureAt <= INDEXER_FAILURE_WINDOW_MS;
    },
    /** True at most once a minute, while it's down. */
    claimRecoveryCheck(url) {
      const found = entry(indexerKey(url));
      const at = now();
      if (found.downSince == null || at < found.retryAt) return false;
      found.retryAt = at + INDEXER_RETRY_INTERVAL_MS;
      found.probing = true; // the next answer is this probe's
      return true;
    },
    recordFailure(url) {
      const key = indexerKey(url);
      if (!key) return;
      const found = entry(key);
      const at = now();
      // a failed read while down breaks the probes' run
      found.probePasses = 0;
      found.probing = false;
      const sinceLast = at - found.lastFailureAt;
      if (sinceLast > INDEXER_FAILURE_WINDOW_MS) found.failures = 0;
      if (found.failures === 0 || sinceLast >= INDEXER_FAILURE_SPACING_MS) {
        found.lastFailureAt = at;
        found.failures += 1;
      }
      if (found.downSince != null || found.failures < INDEXER_FAILURES_TO_GO_DOWN) return;
      // still the outage the page was closed during: it began back then
      found.downSince = found.unfinished ?? at;
      found.unfinished = null;
      found.retryAt = at + INDEXER_RETRY_INTERVAL_MS;
      store();
      announce({ key, down: true, downSinceMs: found.downSince });
    },
    recordAnswer(url) {
      const key = indexerKey(url);
      if (!key) return;
      const found = entry(key);
      found.failures = 0;
      const wentDownAt = found.downSince ?? found.unfinished;
      if (wentDownAt == null) return;
      if (found.downSince != null && found.probing) {
        // a recovery probe passed: one more in a row is needed, and it may go at once
        found.probing = false;
        found.probePasses += 1;
        if (found.probePasses < INDEXER_PROBE_PASSES_TO_RECOVER) { found.retryAt = now(); return; }
      }
      found.probePasses = 0;
      found.probing = false;
      found.downSince = null;
      found.unfinished = null;
      store();
      announce({ key, down: false, downSinceMs: wentDownAt });
    },
    /** `listener({ key, down, downSinceMs })`; returns the unsubscribe. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset() { entries.clear(); store(); },
  };
}

export const indexerHealth = createIndexerHealth();
export const onIndexerAvailabilityChange = (listener) => indexerHealth.subscribe(listener);
export const isIndexerDown = (url) => indexerHealth.isDown(url);

/** How the indexer at `url` is doing, for Settings > Advanced > Connection Settings Status (K 8cb4c88e
 *  KasiaAPIClient.connectionState): "disconnected" once it's down (several failures in a row),
 *  "degraded" while a request failed within the last two minutes, else "connected"; "notSet" when
 *  Settings names none. Desktop has no suspected-DPI state, so nothing else reads as Degraded. */
export function indexerConnectionState(url, { health = indexerHealth } = {}) {
  if (!indexerKey(url)) return "notSet";
  if (health.isDown(url)) return "disconnected";
  if (health.hasRecentFailures(url)) return "degraded";
  return "connected";
}

/** One cheap request, so the state reflects the indexer now (the screen showing it opened; K
 *  8cb4c88e checkIndexerNow). The page's fetch watcher records how it went, as for any read; this
 *  never throws. */
export async function checkIndexerNow(baseUrl, { fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  if (!indexerKey(baseUrl)) return;
  await probeIndexer(baseUrl, { fetchImpl });
}

/** What the liveness checks ask, in order (K 46bde0ad KasiaAPIClient.probeIndexer): `/metrics`
 *  first; when the server answers it with an HTTP error, cheap endpoints every K indexer serves. */
export const INDEXER_PROBE_PATHS = ["/metrics", "/stats", "/broadcast-channels"];

/** Whether the indexer answers, for the liveness checks (Connection Status, the once-a-minute
 *  recovery check). On 2026-12-01 the indexer's `/metrics` returned 502 while every real read
 *  worked, so Connection Status read Degraded and an outage could never end (audit 2026-12-01-3 U1):
 *  an HTTP error (or a proxy's HTML page) tries the next path; no answer at all stops at once,
 *  since another path won't do better. The page's fetch watcher records each request, and the last
 *  one decides, as on iOS. Never throws. */
export async function probeIndexer(baseUrl, { fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (!indexerKey(base)) return false;
  for (const path of INDEXER_PROBE_PATHS) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    } catch {
      return false; // recorded as a failure by the watcher
    }
    const html = /text\/html/i.test(response?.headers?.get?.("content-type") || "");
    const status = Number(response?.status) || 0;
    const ok = typeof response?.ok === "boolean" ? response.ok : status >= 200 && status < 300;
    if (ok && !html) return true;
  }
  return false;
}

const browserIsOffline =() => globalThis.navigator?.onLine === false;

/** A timeout or dropped connection this soon after the network changed is the handoff, not the
 *  indexer (K 01f71184 KaPostsIndexerHealth.networkChangeGrace, release audit B1: timeouts on a
 *  network switch turned the outage's block stream on). An HTTP answer still counts. */
export const INDEXER_NETWORK_CHANGE_GRACE_MS = 30_000;
/** On cellular (an expensive connection: cellular or Save-Data, as the foreground beat reads it) a
 *  slow link times out for longer after a handoff, so it waits 2 minutes (K e0ecf6ec
 *  KasiaAPIClient.cellularChangeGrace, audit 2026-11-29 R8). */
export const INDEXER_CELLULAR_CHANGE_GRACE_MS = 120_000;
/** The grace for the connection now (Network Information API where the browser has it). */
export function networkChangeGraceMs(nav = globalThis.navigator) {
  const connection = nav?.connection;
  const expensive = Boolean(connection) && (connection.saveData === true || connection.type === "cellular");
  return expensive ? INDEXER_CELLULAR_CHANGE_GRACE_MS : INDEXER_NETWORK_CHANGE_GRACE_MS;
}
let lastNetworkChangeAt = -Infinity;
/** The connection changed (online/offline, or navigator.connection's change event). */
export function noteNetworkChange(at = Date.now()) { lastNetworkChangeAt = at; }
export const msSinceNetworkChange = (at = Date.now()) => at - lastNetworkChangeAt;
try {
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("online", () => noteNetworkChange());
    globalThis.addEventListener("offline", () => noteNetworkChange());
  }
  globalThis.navigator?.connection?.addEventListener?.("change", () => noteNetworkChange());
} catch { /* no events here (node, a worker) */ }

/** What one finished fetch says about the indexer: "answered", "down" or "inconclusive".
 *  `relayLimited`: a 429 from the app's own relay, which says nothing about the indexer.
 *  `sinceNetworkChangeMs`: a failed request within 30 s of a network change (`graceMs`: 2 minutes on
 *  cellular) says nothing either. */
export function indexerFetchOutcome({ response = null, error = null, elapsedMs = 0, relayLimited = false, offline = browserIsOffline(), sinceNetworkChangeMs = msSinceNetworkChange(), graceMs = networkChangeGraceMs() } = {}) {
  if (offline || relayLimited) return "inconclusive";
  if (error) {
    if (sinceNetworkChangeMs < graceMs) return "inconclusive";
    if (error?.name === "AbortError") return elapsedMs >= INDEXER_TIMEOUT_ABORT_MS ? "down" : "inconclusive";
    return "down";
  }
  const status = Number(response?.status) || 0;
  if (status === 429 || status >= 500) return "down";
  // A CDN's or proxy's HTML page is not the indexer answering; a body it can't decode still is.
  if (status === 200 && /text\/html/i.test(response?.headers?.get?.("content-type") || "")) return "down";
  return "answered";
}

/** Runs one indexer fetch and reports how it went, before the caller sees the result. */
export async function watchIndexerFetch(url, run, { isRelayLimit = async () => false, health = indexerHealth } = {}) {
  const startedAt = Date.now();
  let response;
  try {
    response = await run();
  } catch (error) {
    const outcome = indexerFetchOutcome({ error, elapsedMs: Date.now() - startedAt });
    if (outcome === "down") health.recordFailure(url);
    throw error;
  }
  const relayLimited = response?.status === 429 ? await isRelayLimit(response) : false;
  const outcome = indexerFetchOutcome({ response, relayLimited });
  if (outcome === "down") health.recordFailure(url);
  else if (outcome === "answered") health.recordAnswer(url);
  return response;
}

/** For a caller about to read the indexer: true while it's down. Once a minute a single cheap
 *  request goes out to find out whether it's back. */
export function shouldSkipIndexer(baseUrl, { health = indexerHealth, probe = null } = {}) {
  if (!health.isDown(baseUrl)) return false;
  if (health.claimRecoveryCheck(baseUrl)) {
    const check = probe ?? (() => probeIndexer(baseUrl));
    Promise.resolve().then(check).catch(() => {});
  }
  return true;
}

/** The indexer's answer or, once it's confirmed down, the same thing read from the chain, so callers
 *  work the same either way. A one-off failure with the indexer up is thrown as it always was, for
 *  the caller's own retry. */
export async function fromIndexerOrChain(baseUrl, indexer, chain, options = {}) {
  if (shouldSkipIndexer(baseUrl, options)) return chain();
  try {
    return await indexer();
  } catch (error) {
    if (!(options.health ?? indexerHealth).isDown(baseUrl)) throw error;
    return chain();
  }
}
