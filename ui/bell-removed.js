// Profile's bell: Clear All and swipe to delete (K a0271930, owner 2026-11-28). Removed rows stay
// gone on this device:
// - wallet, username and mention rows (ui/app.js globalNotifications) by id: a per-account list of
//   removed ids, newest 1,000 kept, that recordGlobalNotification refuses (a room's mention backfill
//   or the address catch-up can't bring one back);
// - KaPost rows, which the indexer serves again on every load, by id and by a "cleared through"
//   time: Clear All saves the newest time it cleared, rows at or before it stay out, and the list
//   stops paging older once it reaches that time;
// - mentions also by Clear All's newest mention (K 09c9e601 L8), so a room's backfill of older
//   mentions doesn't refill a cleared bell.
// Account-scoped like the rest of the bell (accountScopedKey), so Delete Account's prefix sweep
// drops these keys with the others. Pure apart from the storage passed in, so
// tools/test-ios-a0271930-bell-clear.mjs runs it without the app.
import { timeMs } from "./notification-recency.js";

export const BELL_REMOVED_MAX = 1000;
/** Wallet / username / mention rows removed from the bell (K globalNotifCenter.removed.<wallet>). */
export const NOTIF_CENTER_REMOVED_KEY = "kachat-notif-center-removed-v1";
/** KaPost rows deleted from the bell (K kapostsNotifCenter.dismissed.<wallet>). */
export const KAPOSTS_NOTIF_DISMISSED_KEY = "kachat-kaposts-notif-dismissed-v1";
/** Clear All's time, ms (K kapostsNotifCenter.clearedThrough.<wallet>). */
export const KAPOSTS_NOTIF_CLEARED_THROUGH_KEY = "kachat-kaposts-notif-cleared-through-v1";

/** A stored id list, oldest first; anything unreadable is an empty one. */
export function parseRemovedIds(raw) {
  let list;
  try { list = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.map((id) => String(id ?? "")).filter(Boolean);
}

/** `list` with `ids` added at the end (oldest first), each once, the newest `max` kept. */
export function rememberRemovedIds(list, ids, max = BELL_REMOVED_MAX) {
  const out = Array.isArray(list) ? list.map(String) : [];
  const known = new Set(out);
  for (const raw of ids || []) {
    const id = String(raw ?? "");
    if (!id || known.has(id)) continue;
    known.add(id);
    out.push(id);
  }
  return out.length > max ? out.slice(out.length - max) : out;
}

/** Whether a KaPost notification was deleted or cleared from the bell (K isRemoved(id:timestampMs:)).
 *  A row with no time is new, never one Clear All saw. */
export function isKaPostNotificationRemoved(removal, id, timestamp) {
  const through = Number(removal?.clearedThrough) || 0;
  const at = timeMs(timestamp);
  if (through > 0 && at > 0 && at <= through) return true;
  return Boolean(removal?.dismissed?.has?.(String(id ?? "")));
}

/** The oldest time on a page of raw notifications (ms), 0 when none has one. */
export function oldestNotificationTime(items) {
  let oldest = 0;
  for (const item of items || []) {
    const at = timeMs(item?.timestamp);
    if (at > 0 && (oldest === 0 || at < oldest)) oldest = at;
  }
  return oldest;
}

/** A page reached what Clear All hid: nothing older can show, so the list stops paging. */
export function reachedClearedThrough(oldestMs, clearedThrough) {
  const through = Number(clearedThrough) || 0;
  const oldest = Number(oldestMs) || 0;
  return through > 0 && oldest > 0 && oldest <= through;
}

/** Clear All's time: the newest row it cleared, or 0 - no cut-off at all - when none was loaded
 *  (K 09c9e601, audit 2026-11-28 M9: "now" hid every Posts notification still loading, or served
 *  late by the indexer, for good). */
export function clearAllThroughTime(timestamps) {
  let newest = 0;
  for (const value of timestamps || []) {
    const at = timeMs(value);
    if (at > newest) newest = at;
  }
  return newest;
}

/** The newest mention Clear All took away, ms (K globalNotifCenter.mentionsCleared.<wallet>,
 *  audit 2026-11-28 L8): older mentions - a room's backfill - don't refill a cleared bell. Mentions
 *  only: a receive found late by the catch-up is still news. */
export const NOTIF_CENTER_MENTIONS_CLEARED_KEY = "kachat-notif-center-mentions-cleared-v1";

/** The newest mention's time among `rows` (ms), never below `current`. */
export function mentionsClearedThroughAfterClear(rows, current = 0) {
  let newest = Math.max(0, Number(current) || 0);
  for (const row of rows || []) {
    if (row?.source !== "mention") continue;
    const at = timeMs(row.timestamp);
    if (at > newest) newest = at;
  }
  return newest;
}

/** Whether a row being recorded is a mention from before the last Clear All (K record's guard). */
export function isMentionBeforeClear(item, mentionsClearedThrough) {
  const through = Number(mentionsClearedThrough) || 0;
  if (item?.source !== "mention" || through <= 0) return false;
  const at = timeMs(item.timestamp);
  return at > 0 && at <= through;
}

function read(storage, key) {
  try { return storage?.getItem?.(key) ?? null; } catch { return null; }
}
function write(storage, key, value) {
  try { storage?.setItem?.(key, value); } catch { /* storage full or blocked */ }
}

/** The removed wallet rows' ids for one account (`scopedKey(base)` names its key). */
export function loadRemovedWalletIds(storage, scopedKey) {
  return parseRemovedIds(read(storage, scopedKey(NOTIF_CENTER_REMOVED_KEY)));
}
/** Adds `ids` to the account's removed wallet rows; the list it saved. */
export function saveRemovedWalletIds(storage, scopedKey, list, ids) {
  const next = rememberRemovedIds(list, ids);
  write(storage, scopedKey(NOTIF_CENTER_REMOVED_KEY), JSON.stringify(next));
  return next;
}

/** The account's mention cut-off (ms; 0 when never cleared). */
export function loadMentionsClearedThrough(storage, scopedKey) {
  return Math.max(0, Number(read(storage, scopedKey(NOTIF_CENTER_MENTIONS_CLEARED_KEY))) || 0);
}
/** Saves the cut-off Clear All of `rows` leaves (moves only forward); the value saved. */
export function saveMentionsClearedThrough(storage, scopedKey, rows, current = 0) {
  const next = mentionsClearedThroughAfterClear(rows, current);
  if (next > (Number(current) || 0)) write(storage, scopedKey(NOTIF_CENTER_MENTIONS_CLEARED_KEY), String(next));
  return next;
}

/** What the account removed of KaPost's rows: { dismissed: Set, dismissedList, clearedThrough }. */
export function loadKaPostBellRemoval(storage, scopedKey) {
  const dismissedList = parseRemovedIds(read(storage, scopedKey(KAPOSTS_NOTIF_DISMISSED_KEY)));
  const clearedThrough = Math.max(0, Number(read(storage, scopedKey(KAPOSTS_NOTIF_CLEARED_THROUGH_KEY))) || 0);
  return { dismissed: new Set(dismissedList), dismissedList, clearedThrough };
}
/** Swipe to delete a KaPost row (K dismiss(id:)). */
export function dismissKaPostNotification(storage, scopedKey, id) {
  const clean = String(id ?? "");
  if (!clean) return;
  const { dismissedList, dismissed } = loadKaPostBellRemoval(storage, scopedKey);
  if (dismissed.has(clean)) return;
  write(storage, scopedKey(KAPOSTS_NOTIF_DISMISSED_KEY), JSON.stringify(rememberRemovedIds(dismissedList, [clean])));
}
/** Clear All: every KaPost row up to `throughMs` stays out; never moves the time back (K clearAll(through:)). */
export function clearKaPostNotificationsThrough(storage, scopedKey, throughMs) {
  const through = Math.floor(Number(throughMs) || 0);
  if (through <= 0) return;
  const { clearedThrough } = loadKaPostBellRemoval(storage, scopedKey);
  if (through <= clearedThrough) return;
  write(storage, scopedKey(KAPOSTS_NOTIF_CLEARED_THROUGH_KEY), String(through));
}

/** Clear All of KaPost rows with no time (audit 2026-11-29): no cut-off can reach them, so they go
 *  by id; every other row goes by clearAllThroughTime. */
export function untimedRowIds(items) {
  return (items || []).filter((item) => !timeMs(item?.timestamp)).map((item) => String(item?.id ?? "")).filter(Boolean);
}
/** Deletes several KaPost rows by id at once (one read, one write). */
export function dismissKaPostNotifications(storage, scopedKey, ids) {
  const clean = (ids || []).map((id) => String(id ?? "")).filter(Boolean);
  if (!clean.length) return;
  const { dismissedList } = loadKaPostBellRemoval(storage, scopedKey);
  write(storage, scopedKey(KAPOSTS_NOTIF_DISMISSED_KEY), JSON.stringify(rememberRemovedIds(dismissedList, clean)));
}

/** The wallet rows Clear All takes (audit 2026-11-29): only those the bell last drew, when it says
 *  which (`drawnIds`), so a row that arrived after the redraw - never seen - stays. No list: all. */
export function walletRowsToClear(rows, drawnIds) {
  const all = Array.isArray(rows) ? rows : [];
  if (!Array.isArray(drawnIds)) return all;
  const drawn = new Set(drawnIds.map((id) => String(id ?? "")));
  return all.filter((row) => drawn.has(String(row?.id ?? "")));
}
