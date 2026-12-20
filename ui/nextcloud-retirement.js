// K has no Nextcloud of its own since 5.6 (K fda98c49, owner 2026-12-19): no connecting a server, no
// contacts or Portfolio sync, nothing sent through one (photos, videos, files, long voice notes), no
// Nextcloud import / export in Contacts or Portfolio. A Nextcloud share someone else sends (K Android,
// an older K Desktop) still previews and plays (app.js nextcloudShareDownloadUrl, the relay probe).
//
// What a connection left in this browser goes once (K NextcloudRetirement, owner: "Revoke and
// forget"): each saved login's app password is revoked on its server, then the login and every other
// Nextcloud setting are deleted. Files on the server stay. A server that can't be reached is tried
// again on later loads, and forgotten after the fifth. A login sealed with an account's password
// waits until that account is unlocked: only then can its app password be read to revoke it.
import { readNextcloudAccount, NEXTCLOUD_STORAGE_KEY } from "./key-vault.js";
import { reencodeAddress } from "../engine/network.js";
import { nextcloudOffReason } from "./nextcloud-availability.js";

const TRIES_KEY = "kachat-nextcloud-retire-tries-v1";
const MAX_TRIES = 5;
/** At most one try counted a day (K 9ca47639, audit 2026-12-19): a computer offline for an afternoon, or many reloads,
 *  don't use the five up. */
const LAST_TRY_KEY = "kachat-nextcloud-retire-last-try-v1";
const TRY_GAP_MS = 20 * 3_600_000;
// The other things a connection kept, none of them secret: the single-Portfolio file's merged
// logins and this browser's upload id.
const LEFTOVER_KEYS = ["kachat-nextcloud-single-portfolio-logins-v1", "kachat-nextcloud-upload-id"];

// On a site K hosts the relay is a server someone else runs, so a login never goes through it
// (owner, 2026-11-12): its revoke goes straight to the server too.
const DIRECT_ONLY = nextcloudOffReason({ hostname: typeof location !== "undefined" ? location.hostname : "" }) === "hosted";

/** True on a site K hosts: a Nextcloud server is only ever reached directly, never through the
 *  site's relay (a shared link's preview included). */
export function nextcloudDirectOnly() {
  return DIRECT_ONLY;
}

function isNextcloudStorageKey(key) {
  const name = String(key ?? "");
  return name === NEXTCLOUD_STORAGE_KEY || name.endsWith(`:${NEXTCLOUD_STORAGE_KEY}`);
}

function storedLoginKeys(store = localStorage) {
  const out = [];
  for (let i = 0; i < Number(store.length || 0); i += 1) {
    const key = store.key(i);
    if (key != null && isNextcloudStorageKey(key)) out.push(key);
  }
  return out;
}

function revokeUrl(account) {
  const server = String(account.server || "").replace(/\/+$/, "");
  if (DIRECT_ONLY || account.direct) return `${server}/ocs/v2.php/core/apppassword`;
  return `${import.meta.env.BASE_URL}nc-proxy/${encodeURIComponent(server)}/ocs/v2.php/core/apppassword`;
}

/** Revokes the app password on its server. True when it is gone there: 200, or 401 (it no longer
 *  signs in); false when the server couldn't be reached or refused. A server that isn't https is forgotten unsent: the
 *  password never goes in the clear, nor along a redirect (K 9ca47639, audit 2026-12-19). */
export async function revokeAppPassword(account, log = null) {
  if (!account?.server || !account?.username || !account?.appPassword) return true;
  let secure = false;
  try { secure = new URL(String(account.server)).protocol === "https:"; } catch { secure = false; }
  if (!secure) { log?.("[Nextcloud] Retiring: a login on a server that isn't https is forgotten without sending its password"); return true; }
  const url = revokeUrl(account);
  const headers = new Headers({
    Authorization: "Basic " + btoa(`${account.username}:${account.appPassword}`),
    "OCS-APIRequest": "true",
  });
  const relayed = !url.startsWith(String(account.server || "").replace(/\/+$/, ""));
  // A relayed write names the Nextcloud it is for; the relay takes writes only to that origin (DSK-003).
  try { if (relayed) headers.set("x-kachat-nextcloud-origin", new URL(account.server).origin); } catch { /* not a URL: nothing to revoke */ }
  try {
    // redirects refused, so the Authorization header goes only to the server named
    const response = await fetch(url, relayed
      ? { method: "DELETE", headers, redirect: "error" }
      : { method: "DELETE", headers, mode: "cors", credentials: "omit", redirect: "error" });
    log?.(`[Nextcloud] Retiring: app password revoke answered HTTP ${response.status}`);
    return response.status === 200 || response.status === 401;
  } catch (error) {
    log?.(`[Nextcloud] Retiring: app password revoke failed: ${error?.message || error}`);
    return false;
  }
}

/**
 * The Nextcloud logins an account being removed from this browser still keeps, on both network
 * encodings, read before its data is erased so the removal can revoke them. Only a login whose app
 * password can be read now (in plaintext, or sealed with a vault that is open).
 */
export function storedNextcloudLoginsFor(address, accountScopedKey) {
  if (!address || typeof accountScopedKey !== "function") return [];
  const seen = new Set();
  const out = [];
  for (const encoded of new Set([address, reencodeAddress(address, "kaspa"), reencodeAddress(address, "kaspatest")].filter(Boolean))) {
    let account = null;
    try { account = readNextcloudAccount(accountScopedKey(NEXTCLOUD_STORAGE_KEY, encoded)); } catch { account = null; }
    if (!account?.server || !account.username || !account.appPassword || account.locked) continue;
    const id = `${account.server}\u0000${account.username}\u0000${account.appPassword}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ server: account.server, username: account.username, appPassword: account.appPassword, direct: Boolean(account.direct) });
  }
  return out;
}

/** Revokes each of `logins` on its server, best effort, all at once. */
export async function revokeNextcloudLogins(logins, log = null) {
  await Promise.allSettled((Array.isArray(logins) ? logins : []).map((account) => revokeAppPassword(account, log)));
}

function readTries(store) {
  try {
    const raw = JSON.parse(store.getItem(TRIES_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

let running = false;
// Logins tried in this page load: a failed one is tried again on the next load, not on every unlock.
const triedThisLoad = new Set();

/**
 * Revokes and forgets every Nextcloud login left in this browser (every account's), then the rest of
 * the Nextcloud settings once none is left. Safe to call often (at load and whenever the vault opens
 * or locks): one run at a time, and each login is tried at most once per page load.
 */
export async function retireNextcloud({ log = null, store = localStorage, now = () => Date.now() } = {}) {
  if (running) return;
  running = true;
  try {
    const tries = readTries(store);
    // one try counted a day at most, whatever the number of loads
    const lastTry = Number(store.getItem(LAST_TRY_KEY)) || 0;
    const counts = now() - lastTry >= TRY_GAP_MS;
    let counted = false;
    let left = 0;
    for (const key of storedLoginKeys(store)) {
      let account = null;
      try { account = readNextcloudAccount(key); } catch { account = null; }
      // Sealed with a password that isn't entered yet: its app password can't be read to revoke it.
      if (account?.locked && !account.unreadable) { left += 1; continue; }
      // Nothing readable to revoke (no login, or a sealed one that no longer opens): forgotten.
      if (!account?.server || !account.username || !account.appPassword) {
        store.removeItem(key);
        delete tries[key];
        continue;
      }
      if (triedThisLoad.has(key)) { left += 1; continue; }
      triedThisLoad.add(key);
      const count = Number(tries[key] || 0) + (counts ? 1 : 0);
      tries[key] = count;
      if (counts) counted = true;
      try { store.setItem(TRIES_KEY, JSON.stringify(tries)); } catch { /* counted again next time */ }
      if (await revokeAppPassword(account, log) || count >= MAX_TRIES) {
        store.removeItem(key);
        delete tries[key];
        log?.(`[Nextcloud] Retiring: a saved login was forgotten${count >= MAX_TRIES ? " after its fifth try" : ""}`);
      } else {
        left += 1;
      }
    }
    if (counted) { try { store.setItem(LAST_TRY_KEY, String(now())); } catch { /* counted again */ } }
    if (left === 0) {
      store.removeItem(TRIES_KEY);
      store.removeItem(LAST_TRY_KEY);
      for (const key of LEFTOVER_KEYS) store.removeItem(key);
    } else {
      try { store.setItem(TRIES_KEY, JSON.stringify(tries)); } catch { /* counted again next time */ }
    }
  } finally {
    running = false;
  }
}
