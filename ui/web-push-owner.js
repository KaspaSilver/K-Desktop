// Which tab owns this browser's Web Push registration (audit 2026-11-29).
//
// The browser has one push subscription, and the push service binds it to one wallet. Two tabs
// signed in to two accounts (allowed) each found "another account had this browser" on their
// one-minute round and moved the registration to themselves, so it flapped between the accounts
// every minute and the worker's mirror with it. Now one tab owns it: the tab that signed in last
// takes it once, keeps a heartbeat in localStorage while it is open, and gives it up when it
// closes or signs out. Any other tab leaves it alone while that heartbeat is live, and takes it
// only once the owner is gone (closed, frozen, or signed out).
//
// Pure: the record and the decision. ui/web-push.js does the storage and the timers.

export const WEB_PUSH_OWNER_KEY = "kachat-web-push-owner-v1";
// Written every 20 s while this tab owns it. A hidden tab's timers can be held to once a minute
// (Chrome's intensive throttling), so the owner counts as gone only after three minutes of silence.
export const WEB_PUSH_OWNER_HEARTBEAT_MS = 20_000;
export const WEB_PUSH_OWNER_TTL_MS = 3 * 60_000;

/** The stored owner record, or null. */
export function parseWebPushOwner(raw) {
  let owner = null;
  try { owner = JSON.parse(raw || "null"); } catch { return null; }
  if (!owner || typeof owner !== "object" || !owner.tabId) return null;
  return { tabId: String(owner.tabId), wallet: String(owner.wallet || ""), at: Number(owner.at) || 0 };
}

export function webPushOwnerIsLive(owner, now = Date.now(), ttlMs = WEB_PUSH_OWNER_TTL_MS) {
  return Boolean(owner?.tabId) && now - Number(owner.at || 0) < ttlMs && Number(owner.at || 0) <= now + ttlMs;
}

/**
 * "claim": this tab registers and becomes the owner - it just signed in here (`wallet` is not
 *   the one it last claimed for: the newest signed-in tab wins, once), it is the owner already,
 *   or no live tab owns it.
 * "leave": another live tab owns it; this tab registers, removes and moves nothing.
 * "none": not signed in here and no other live owner: the round goes on as before (a stored
 *   registration that should go still goes), without claiming.
 */
export function webPushOwnerDecision({ owner, tabId, wallet, claimedWallet, now = Date.now(), ttlMs = WEB_PUSH_OWNER_TTL_MS }) {
  const otherLiveOwner = webPushOwnerIsLive(owner, now, ttlMs) && owner.tabId !== tabId;
  if (!wallet) return otherLiveOwner ? "leave" : "none";
  if (claimedWallet !== wallet) return "claim";
  return otherLiveOwner ? "leave" : "claim";
}
