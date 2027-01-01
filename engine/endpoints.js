// Central, user-configurable endpoint registry (Settings > Connectivity). Every
// hardcoded API base now reads through here, so the defaults below reproduce the
// exact current behavior — nothing changes unless the user edits a field.
//
// Keys mirror iOS's AppSettings connectivity fields:
//   kaspaApi     — Kaspa REST API (api.kaspa.org): balances, tx history, fees
//   kasiaIndexer — Kasia message indexer (COMM message query)
//   pushIndexer  — Kasia push/notification indexer
//   kachatNamesIndexer — where .kachat names and profiles are read (iOS 7abc06e8 kachatNamesIndexerURL,
//                  Connection Settings > Domains): its own field, apart from the message indexer, so
//                  anyone can run the names indexer themselves
//   trestlyApi   — Trestly's kUSDT API (iOS AppSettings.trestlyAPIURL, KaPay 3d126db): which kUSDT
//                  coins an address has. Asked DIRECTLY, never through the /nc-proxy relay (a capped
//                  Cloudflare function; api.trestly.io sends CORS *), so it is deliberately absent
//                  from INDEXER_PROXY_HOST_RE below. Defaults to engine/kusdt.js KUSDT_DEPLOYMENTS
//                  apiBase (tools/test-kusdt-ui.mjs holds the two equal).
//   trustedNode  — wRPC node endpoint ("" = auto-discover via the resolver)
import { IS_TESTNET } from "./network.js";
import { indexerKey, watchIndexerFetch } from "./indexer-health.js";

// Each network keeps its own connection settings (iOS AppSettings.connectionProfiles): switching
// to testnet shows testnet values, switching back brings the mainnet ones back untouched.
const ENDPOINTS_KEY = IS_TESTNET ? "kachat-endpoints-testnet-v1" : "kachat-endpoints-v1";

/** KaChat's own indexer on mainnet (iOS AppSettings.defaultIndexerURL): chat, groups, KaPosts,
 *  public chats, push, .kachat names and translation, all on one name. */
export const DEFAULT_MAINNET_INDEXER = "https://indexer.kachat.app";
const MAINNET_ENDPOINT_DEFAULTS = Object.freeze({
  kaspaApi: "https://api.kaspa.org",
  // KaChat's own indexer (indexer.kachat.app since 2026-10-28, iOS) is the default chat/message +
  // group-chat
  // indexer, matching iOS/Android. In a browser it is routed through the same-origin proxy when the
  // server hosting the page has one (see vite.config.mjs / installIndexerProxy), because the
  // indexer sends no CORS headers of its own.
  kasiaIndexer: DEFAULT_MAINNET_INDEXER,
  kapostIndexer: DEFAULT_MAINNET_INDEXER,
  broadcastIndexer: DEFAULT_MAINNET_INDEXER,
  pushIndexer: DEFAULT_MAINNET_INDEXER,
  kachatNamesIndexer: DEFAULT_MAINNET_INDEXER,
  trestlyApi: "https://api.trestly.io/api/v1",
  translationService: DEFAULT_MAINNET_INDEXER,
  trustedNode: "",
  // Retired: the hosted mode is always the public-node scan with KaChat's node as fallback. The
  // key stays so an older stored value does not surface as an unknown endpoint.
  nodeScan: "",
});
// Testnet has no KaChat indexer by default (owner, 2026-10-28: the old testnet host is gone from
// the app until testnet has a kachat.app one): chat, push, KaPosts, public chats and .kachat names
// are blank there - names are read from the chain - unless someone points a field at their own.
export const DEFAULT_TESTNET_INDEXER = "";
// What testnet starts with (iOS ConnectionProfile.defaults(.testnet)): the public testnet-10 REST
// API and automatic node discovery. Custom URLs are kept.
const TESTNET_ENDPOINT_DEFAULTS = Object.freeze({
  kaspaApi: "https://api-tn10.kaspa.org",
  kasiaIndexer: DEFAULT_TESTNET_INDEXER,
  kapostIndexer: DEFAULT_TESTNET_INDEXER,
  broadcastIndexer: DEFAULT_TESTNET_INDEXER,
  pushIndexer: DEFAULT_TESTNET_INDEXER,
  kachatNamesIndexer: DEFAULT_TESTNET_INDEXER,
  trestlyApi: "https://testnet.trestly.io/api/v1",
  // Not read: translation follows the message indexer, so it's off on testnet (KaChat iOS 148a5331,
  // getEndpoint's FOLLOWS_MESSAGE_INDEXER). Kept so an older stored value isn't an unknown key.
  translationService: DEFAULT_MAINNET_INDEXER,
  trustedNode: "",
  nodeScan: "",
});
export const ENDPOINT_DEFAULTS = IS_TESTNET ? TESTNET_ENDPOINT_DEFAULTS : MAINNET_ENDPOINT_DEFAULTS;
// The node "Default (Recommended)" connects to. iOS talks gRPC to toccata.kaspium.io; a browser
// can only open wRPC over WebSocket.
// The hosted "Better" choice: Kasia's public mainnet node, the one the Kasia web app connects to
// by default (VITE_DEFAULT_MAINNET_KASPA_NODE_URL in its .env.production), wRPC over TLS with
// Borsh encoding like everything this client speaks. Replaces KaChat's own node here, which
// readers abroad could not always reach.
// A mainnet node: there is no default node on testnet (iOS hides it from the pickers there).
// None on mainnet either since 2026-10-13: the owner dropped Kasia's node (it never answered), so
// the "Better" choice is gone and Automatic Node Scan is the hosted mode.
// Testnet-10's default (K 5.6, owner 2026-12-14): kaspa.stream's public node, as its resolvers hand out (K speaks its
// /wrpc/json path; this client speaks Borsh, the same node's /wrpc/borsh). It's what testnet starts on, once; Automatic
// Scan is still a choice.
export const TESTNET_DEFAULT_NODE = "wss://alpha-10.kaspa.stream/kaspa/testnet-10/wrpc/borsh";
export const DEFAULT_TRUSTED_NODE = IS_TESTNET ? TESTNET_DEFAULT_NODE : "";
const RETIRED_NODE_URLS = ["wss://wrpc.kasia.fyi"];

// Retired / superseded chat-indexer defaults. Drop any stored override still pointing at one of
// these so it falls back to the current default (indexer.kachat.app): indexer.kasia.fyi is offline,
// and indexer.kasia.wtf was the previous default now replaced by KaChat's own indexer.
const RETIRED_INDEXER_URLS = ["https://indexer.kasia.fyi", "https://indexer.kasia.wtf"];

function loadStored() {
  try {
    const raw = JSON.parse(localStorage.getItem(ENDPOINTS_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}

let overrides = loadStored();

(function migrateRetiredIndexer() {
  const current = overrides.kasiaIndexer;
  if (current != null && RETIRED_INDEXER_URLS.includes(String(current).trim().replace(/\/+$/, ""))) {
    delete overrides.kasiaIndexer;
    try { localStorage.setItem(ENDPOINTS_KEY, JSON.stringify(overrides)); } catch {}
  }
})();

// The .kachat names indexer got its own field (iOS 7abc06e8). Settings saved before it existed read
// names from the message indexer, so a custom one is copied over once; neither old default host
// serves names, so one of those goes back to the default.
(function migrateNamesIndexer() {
  const flag = `${ENDPOINTS_KEY}-names-indexer`;
  let changed = false;
  try {
    if (!localStorage.getItem(flag)) {
      if (overrides.kachatNamesIndexer == null && overrides.kasiaIndexer != null && String(overrides.kasiaIndexer).trim()) {
        overrides.kachatNamesIndexer = String(overrides.kasiaIndexer).trim();
        changed = true;
      }
      localStorage.setItem(flag, "1");
    }
  } catch { /* storage blocked: nothing to carry over */ }
  const names = overrides.kachatNamesIndexer;
  if (names != null && RETIRED_INDEXER_URLS.includes(String(names).trim().replace(/\/+$/, ""))) {
    delete overrides.kachatNamesIndexer;
    changed = true;
  }
  if (changed) { try { localStorage.setItem(ENDPOINTS_KEY, JSON.stringify(overrides)); } catch {} }
})();

// Testnet kept from before it had a default node (scanning): the default, once (K 5.6 kachat_tn10_default_node_v1).
(function testnetDefaultNodeOnce() {
  if (!IS_TESTNET) return;
  const flag = "kachat-tn10-default-node-v1";
  try {
    if (localStorage.getItem(flag)) return;
    localStorage.setItem(flag, "1");
    if (!String(overrides.trustedNode || "").trim()) {
      overrides.trustedNode = TESTNET_DEFAULT_NODE;
      localStorage.setItem(ENDPOINTS_KEY, JSON.stringify(overrides));
    }
  } catch { /* storage blocked: scanning, as before */ }
})();

// Someone who picked "Kasia Public Node" goes back to Automatic Node Scan: that node is retired.
(function migrateRetiredNode() {
  const current = String(overrides.trustedNode || "").trim().replace(/\/+$/, "").toLowerCase();
  if (current && RETIRED_NODE_URLS.includes(current)) {
    delete overrides.trustedNode;
    try { localStorage.setItem(ENDPOINTS_KEY, JSON.stringify(overrides)); } catch {}
  }
})();

// In the Vite dev browser, the chat indexers may send no CORS headers, so direct fetch() calls
// would be blocked. Group chat and 1:1 sync REQUIRE these hosts, so we transparently reroute every
// request to the indexer hosts (indexer.kachat.app — the current default — and the legacy
// kasia.wtf, still valid as a manual override) through the same-origin /nc-proxy middleware (see
// vite.config.mjs), which forwards it server-side where CORS does not apply. Wrapping fetch once —
// rather than rewriting URLs in getEndpoint() — covers ALL call sites (sync.js, group-indexer.js,
// messages.js, kaposts.js, broadcasts.js, and the settings input path) and keeps the URLs real
// https:// everywhere else, so normalizeBaseUrl and any deployment without the proxy still hit the
// host directly.
// api.kaspa.org rides through the proxy too: its RATE-LIMIT/error responses carry no CORS
// headers, so direct browser fetches degrade into a wall of red CORS noise the moment a
// balance-lookup burst trips its limiter. Server-side forwarding has no CORS at all.
// The Kaspa public node resolver's seed servers (*.kaspa.green/.red/.stream/.blue/.ws) are on the
// list too: the SDK's Resolver asks them over plain HTTPS from the page, and not every seed sends
// an Access-Control-Allow-Origin header - a browser then refuses the answer ("blocked by CORS
// policy", seen from kachat.app against adam.kaspa.green) and Automatic Scan stalls on a server
// that would have answered a curl. Relayed same-origin, the answer arrives. The wRPC websocket
// that follows is not a fetch and is unaffected.
const INDEXER_PROXY_HOST_RE = /(^|\.)kasia\.wtf$|^indexer\.kachat\.app$|^api(-tn\d+)?\.kaspa\.org$|(^|\.)kaspa\.(green|red|stream|blue|ws)$|^api\.gateio\.ws$|(^|\.)finance\.yahoo\.com$/i;
/// Where the proxy lives, relative to wherever the app is served from.
///
/// The published site sits under /desktop/, so the proxy is at /desktop/nc-proxy/ - a root-absolute
/// /nc-proxy/ 404s there. Vite substitutes BASE_URL at build time; every other caller of the proxy
/// already goes through it (see nextcloud.js), and this one did not.
function proxyRoot() {
  let base = "/";
  try { base = import.meta.env.BASE_URL || "/"; } catch { base = "/"; }
  return `${base}nc-proxy/`;
}

/// What the proxy answers a probe with, so "the proxy is here" is a 200 rather than an error the
/// browser console reports in red on a perfectly healthy deployment.
const PROBE_REPLY = "kachat-proxy";

let proxyProbe = null;
/// Is this page served by something that carries the /nc-proxy handler (dev server, preview
/// server, the Docker build)? Asked once and remembered. Link previews and other scrapes that
/// need a same-origin relay check this rather than assuming "dev server or nothing".
export function isProxyAvailable() {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return Promise.resolve(false);
  if (!proxyProbe) {
    const nativeFetch = window.__kasiaNativeFetch || window.fetch.bind(window);
    proxyProbe = (async () => {
      // Two ways to ask, tried in the order that avoids a red 4xx in the console for the
      // deployment at hand. On a public site the relay is asked to fetch this site's own
      // manifest: every version of the middleware answers that with 200 (the __probe route
      // is newer than some running proxies - kachat.app's answered it with "Bad proxy target"
      // while the page in front of it was Build 8). On localhost the relay refuses to fetch
      // itself (its SSRF guard), so __probe goes first there.
      let base = "/";
      try { base = import.meta.env.BASE_URL || "/"; } catch { base = "/"; }
      const host = String(window.location.hostname || "").toLowerCase();
      const local = host === "localhost" || host === "0.0.0.0" || host.endsWith(".localhost") || /^127\./.test(host) || host === "::1" || host === "[::1]";
      const viaProbe = async () => {
        const response = await nativeFetch(`${proxyRoot()}__probe`, { cache: "no-store" });
        const body = (await response.text()).trim();
        if (response.ok) return body === PROBE_REPLY;
        return response.status === 400 && body === "Bad proxy target";
      };
      const viaSelf = async () => {
        const target = `${proxyRoot()}${encodeURIComponent(window.location.origin)}${base}manifest.json`;
        const response = await nativeFetch(target, { cache: "no-store" });
        if (!response.ok) return false;
        const body = (await response.text()).trim();
        return /"name":\s*"K(aChat)?"/.test(body);
      };
      try {
        if (local) return (await viaProbe()) || (await viaSelf());
        return (await viaSelf()) || (await viaProbe());
      } catch {
        proxyProbe = null; // nobody answered (offline at launch): no relay for now, and the next caller asks again
        return false;
      }
    })();
  }
  return proxyProbe;
}
export function proxiedUrl(url) {
  const parsed = new URL(url, window.location.origin);
  return `${proxyRoot()}${encodeURIComponent(parsed.origin)}${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
}

/// Running as a browser extension page (the KaChat Wallet extension). Extensions reach their
/// declared hosts without CORS and have no same-origin relay to reroute through.
function isExtensionPage() {
  const protocol = typeof location !== "undefined" ? String(location.protocol || "") : "";
  return protocol === "chrome-extension:" || protocol === "moz-extension:" || protocol === "safari-web-extension:";
}

// The relay allows each client 600 requests a minute (tools/relay-guard.mjs) for EVERYTHING it
// carries: indexer and Kaspa API reads, but also Nextcloud, Talk and link previews. A catch-up sync
// alone ran at 500-570 a minute through it (desktop.kachat.app, 2026-10-09), so anything on top -
// connecting Nextcloud, a second tab - hit the limit and every request answered 429 for a minute
// ("Nextcloud returned HTTP 429"). The indexer/API traffic is paced here to stay well under it, and
// a 429 that still comes back is waited out once instead of failing the sync.
const RELAY_PACE_MAX = 420;
const RELAY_PACE_WINDOW_MS = 60_000;
const relayPaceStamps = [];
async function relayPaceSlot() {
  for (;;) {
    const now = Date.now();
    while (relayPaceStamps.length && now - relayPaceStamps[0] >= RELAY_PACE_WINDOW_MS) relayPaceStamps.shift();
    if (relayPaceStamps.length < RELAY_PACE_MAX) { relayPaceStamps.push(now); return; }
    await new Promise((resolve) => setTimeout(resolve, Math.max(50, RELAY_PACE_WINDOW_MS - (now - relayPaceStamps[0]) + 10)));
  }
}
/** Whether a 429 is the relay's own limit ("Too many requests", text/plain) rather than the
 *  target's. Reads a clone, so the caller's response is untouched. */
export async function isRelayRateLimit(response) {
  if (response?.status !== 429) return false;
  try { return (await response.clone().text()).trim() === "Too many requests"; } catch { return false; }
}

// Hosts that answer a browser page on any origin by themselves (checked 2026-11-19: the KaChat
// indexer reflects the page's origin, GET and POST with Content-Type, on errors too; api.kaspa.org,
// and gate.io send "*"). These are asked DIRECTLY, and the relay is only a fallback. Every
// request the relay carries is a Cloudflare Pages Function call on desktop.kachat.app, and the
// free plan stops them all at 100,000 a day: with the indexer's chat sync relayed, a few active
// users used that up ("Workers daily request limit exceeded", 2026-11-19), and the relay then
// answered nothing until midnight UTC - Nextcloud-free sites included.
//
// A direct GET that fails at the network level (a CORS refusal looks the same: api.kaspa.org's
// rate-limit answers carry no CORS header) is tried once through the relay. A relay that answered
// carries that host for 5 minutes; a relay that failed too (the server is down) isn't asked again
// for that host for a minute, so an outage never doubles into relay calls. A POST isn't repeated:
// it may have reached the server.
// kaspa.stream's REST API (the Explorer, K 961fc05a) sends "*" too (checked 2026-11-25), and exposes
// x-next-page-before, which an address page's Load More reads; its seed servers stay relayed.
const DIRECT_FIRST_HOST_RE = /^indexer\.kachat\.app$|^api(-tn\d+)?\.kaspa\.org$|^api\.gateio\.ws$|^api(-tn\d+)?\.kaspa\.stream$/i;
const DIRECT_FIRST_RELAY_MS = 5 * 60_000;
const DIRECT_FIRST_NO_RELAY_MS = 60_000;
const directFirstRelayUntil = new Map();
const directFirstNoRelayUntil = new Map();
export async function directFirst(host, method, direct, relay, now = () => Date.now()) {
  const replayable = method === "GET" || method === "HEAD";
  if (replayable && (directFirstRelayUntil.get(host) || 0) > now()) {
    try {
      const response = await relay();
      if (response && response.status < 500) return response;
    } catch { /* fall through to direct */ }
    directFirstRelayUntil.delete(host);
  }
  try {
    return await direct();
  } catch (error) {
    // given up on by its caller or its time limit: the relay would be asked with the same ended wait, and blamed for it
    if (error?.name === "AbortError" || error?.name === "TimeoutError") throw error;
    if (!replayable || (directFirstNoRelayUntil.get(host) || 0) > now()) throw error;
    let response = null;
    try { response = await relay(); } catch { response = null; }
    if (response && response.status < 500) {
      directFirstRelayUntil.set(host, now() + DIRECT_FIRST_RELAY_MS);
      return response;
    }
    directFirstNoRelayUntil.set(host, now() + DIRECT_FIRST_NO_RELAY_MS);
    throw error;
  }
}

function installIndexerProxy() {
  if (typeof window === "undefined" || typeof window.fetch !== "function" || window.__kasiaProxyInstalled) return;
  if (isExtensionPage()) return;
  window.__kasiaProxyInstalled = true;
  const browserFetch = window.fetch.bind(window);
  window.__kasiaNativeFetch = browserFetch;
  // A read of one of K's servers that set no limit of its own gets one: a server that takes the request and never
  // answers held its caller for good, the message sweep included. Timed per request, not over the relay's waits.
  const nativeFetch = (input, init) => browserFetch(input, withReadLimit(input, init));

  // Is this page being served by something that carries the /nc-proxy handler?
  //
  // It used to be gated on import.meta.env.DEV, on the assumption that anything else was a
  // packaged build talking to the network directly, where CORS does not apply. That assumption was
  // wrong the moment the app was published as a website: the production build served at
  // kachat.app is a browser page like any other, the indexer sends no Access-Control-Allow-Origin,
  // and every request it made was refused. The proxy was mounted on the preview server all along -
  // only the client half of it was switched off.
  //
  // Asked rather than assumed, because the answer differs per deployment: the dev server and the
  // preview server behind kachat.app both have it, a plain static host serving the built files
  // does not, and a file:// open has no server at all. The proxy answers __probe with a known
  // string; anything else - a 404, an SPA fallback page, a network error - means no proxy, and
  // requests go direct exactly as before.
  const proxyAvailable = () => isProxyAvailable();

  const routedFetch = (input, init) => {
    let rawUrl = "";
    try {
      // Cover every fetch input shape: string, URL instance (sync.js builds these - a URL has
      // no .url property, so it used to silently bypass the proxy), and Request.
      rawUrl = typeof input === "string" ? input
        : (input instanceof URL) ? input.href
        : (input && input.url) || "";
      if (rawUrl) {
        const parsed = new URL(rawUrl, window.location.origin);
        if (INDEXER_PROXY_HOST_RE.test(parsed.hostname)) {
          const proxied = `${proxyRoot()}${encodeURIComponent(parsed.origin)}${parsed.pathname}${parsed.search}`;
          const direct = () => nativeFetch(input, init);
          const relayed = () => (typeof input === "string" || input instanceof URL)
            ? nativeFetch(proxied, init)
            : nativeFetch(new Request(proxied, input), init);
          const method = String(init?.method || input?.method || "GET").toUpperCase();
          if (DIRECT_FIRST_HOST_RE.test(parsed.hostname)) {
            return traceApiCall(rawUrl, init, () => directFirst(parsed.hostname.toLowerCase(), method, direct, async () => {
              if (!(await proxyAvailable())) return null;
              await relayPaceSlot();
              return relayed();
            }));
          }
          return traceApiCall(rawUrl, init, () => proxyAvailable().then(async (ok) => {
            if (!ok) return direct();
            // The relay is a convenience, not a dependency. When it cannot answer - a stale
            // relay passing a redirect through (the browser then follows it cross-origin and
            // CORS refuses it, seen from kachat.app), a hung upstream surfacing as a 5xx from
            // the CDN in front - a GET is tried directly, which is exactly what would have
            // happened without a relay. Bodies cannot be replayed, so a POST is not retried.
            try {
              await relayPaceSlot();
              let response = await relayed();
              // Over the relay's limit anyway (another tab, Nextcloud traffic): a GET waits out
              // the window it names, once, rather than failing the read.
              if (response.status === 429 && (method === "GET" || method === "HEAD") && await isRelayRateLimit(response)) {
                const wait = Math.min(60, Math.max(1, Number(response.headers.get("retry-after")) || 60)) * 1000;
                await new Promise((resolve) => setTimeout(resolve, wait));
                await relayPaceSlot();
                response = await relayed();
              }
              if (response.status >= 500 && (method === "GET" || method === "HEAD")) {
                try { return await direct(); } catch { return response; }
              }
              return response;
            } catch (error) {
              if (method === "GET" || method === "HEAD") return direct();
              throw error;
            }
          }));
        }
      }
    } catch { /* fall through to native fetch */ }
    return traceApiCall(rawUrl, init, () => nativeFetch(input, init));
  };
  // Every request to the KaChat indexer reports how it went (engine/indexer-health.js), whichever
  // caller made it and whichever way it was routed.
  window.fetch = (input, init) => {
    let url = "";
    try { url = typeof input === "string" ? input : (input instanceof URL) ? input.href : (input && input.url) || ""; } catch { url = ""; }
    if (!isTrackedIndexerUrl(url)) return routedFetch(input, init);
    return watchIndexerFetch(url, () => routedFetch(input, init), { isRelayLimit: isRelayRateLimit });
  };
}
const READ_LIMIT_MS = 30_000;
/** `init` with a 30 s limit when it is a GET to one of the set servers (or the relay carrying one) without its own. */
export function withReadLimit(input, init) {
  if (init?.signal || !(typeof input === "string" || input instanceof URL) || typeof AbortSignal?.timeout !== "function") return init;
  if (!["GET", "HEAD"].includes(String(init?.method || "GET").toUpperCase())) return init;
  try {
    const url = new URL(input, globalThis.location?.origin || "http://localhost");
    const relayed = url.pathname.match(/\/nc-proxy\/([^/]+)/)?.[1];
    const host = relayed ? new URL(decodeURIComponent(relayed)).host : url.host;
    const servers = Object.values(getEndpoints()).map((base) => { try { return new URL(base).host; } catch { return ""; } });
    if (!servers.includes(host)) return init;
  } catch { return init; }
  return { ...init, signal: AbortSignal.timeout(READ_LIMIT_MS) };
}
/** Whether `url` is on the indexer chats or KaPost read from, not its own relay or anything else. */
function isTrackedIndexerUrl(url) {
  if (!url) return false;
  let key = "";
  try { key = indexerKey(new URL(url, window.location.origin).href); } catch { return false; }
  return Boolean(key) && [getEndpoint("kasiaIndexer"), getEndpoint("kapostIndexer"), getEndpoint("broadcastIndexer")].some((base) => indexerKey(base) === key);
}
installIndexerProxy();

// Verbose API Logging (iOS Diagnostics): every indexer/API request with its method, status and
// timing, handed to whatever log sink the app registers. Off, nothing here runs - failed and slow
// requests are still reported by their own callers.
let verboseApiLogging = false;
let apiLogSink = null;
const API_HOST_RE = /(^|\.)kasia\.wtf$|^indexer\.kachat\.app$|^api(-tn\d+)?\.kaspa\.org$/i;
export function setVerboseApiLogging(enabled, sink = null) {
  verboseApiLogging = Boolean(enabled);
  if (sink) apiLogSink = sink;
}
function traceApiCall(rawUrl, init, run) {
  if (!verboseApiLogging || !apiLogSink || !rawUrl) return run();
  let host = "";
  try { host = new URL(rawUrl, window.location.origin).hostname; } catch { host = ""; }
  if (!API_HOST_RE.test(host)) return run();
  const method = String(init?.method || "GET").toUpperCase();
  const started = performance.now();
  const shortUrl = rawUrl.length > 160 ? `${rawUrl.slice(0, 157)}...` : rawUrl;
  return run().then((response) => {
    apiLogSink(`[API] ${method} ${shortUrl} -> ${response?.status ?? "?"} in ${Math.round(performance.now() - started)}ms`);
    return response;
  }, (error) => {
    apiLogSink(`[API] ${method} ${shortUrl} -> failed after ${Math.round(performance.now() - started)}ms: ${error?.message || error}`);
    throw error;
  });
}

function persist() {
  try { localStorage.setItem(ENDPOINTS_KEY, JSON.stringify(overrides)); } catch {}
}

// Returns the effective endpoint for a key (override if set and non-empty, else
// the default). Trailing slashes are trimmed so callers can append paths safely.
// KaPost, Public Chats and post translation run on KaChat's own indexer, so they follow the
// message indexer (KaChat iOS 148a5331 AppSettings.kaPostIndexerURL / publicChatIndexerURL /
// translationServiceURL = indexerURL): on testnet, where it's blank, they are off. Settings has no
// field of their own any more, and a value saved for one of them earlier is not read.
const FOLLOWS_MESSAGE_INDEXER = new Set(["kapostIndexer", "broadcastIndexer", "translationService"]);

export function getEndpoint(key) {
  if (FOLLOWS_MESSAGE_INDEXER.has(key)) return getEndpoint("kasiaIndexer");
  const value = overrides[key];
  const resolved = (value != null && String(value).trim()) ? String(value).trim() : (ENDPOINT_DEFAULTS[key] || "");
  return resolved.replace(/\/+$/, "");
}

export function getEndpoints() {
  const out = {};
  for (const key of Object.keys(ENDPOINT_DEFAULTS)) out[key] = getEndpoint(key);
  return out;
}

// Raw stored override for a key (may be "" if the user cleared it). Used by the
// settings UI to show exactly what the user typed vs. the default.
export function getEndpointOverride(key) {
  return overrides[key] != null ? String(overrides[key]) : "";
}

export function setEndpoint(key, value) {
  if (!(key in ENDPOINT_DEFAULTS) || FOLLOWS_MESSAGE_INDEXER.has(key)) return;
  const clean = String(value ?? "").trim();
  if (!clean || clean === ENDPOINT_DEFAULTS[key]) delete overrides[key];
  else overrides[key] = clean;
  persist();
}

export function resetEndpoints() {
  overrides = {};
  persist();
}
