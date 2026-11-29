// K a0271930 ("Notifications bell: Clear All and swipe to delete"): Profile's bell has Clear All at
// the top left (asks first, in a popover on the button) and a red Delete on a left swipe for every
// row (a right-click with a mouse). Removed rows stay gone on this device: the wallet's, username
// and mention rows by id (recordGlobalNotification refuses them), KaPost's by id and by a "cleared
// through" time, and the list stops paging once it reaches what Clear All hid. Plain node, run from
// the repo root:
//
//   node tools/test-ios-a0271930-bell-clear.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as B from "../ui/bell-removed.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const kaposts = read("ui/kaposts.js");
const css = read("ui/kaposts-drawer.css");

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    map,
  };
}
const scoped = (wallet) => (base) => `kachat-account-data-v1:${wallet}:${base}`;

// --- pure pieces ---------------------------------------------------------------------------------

// Removed ids: oldest first, each once, the newest 1,000 kept.
assert.deepEqual(B.rememberRemovedIds([], ["a", "b", "a", "", null]), ["a", "b"]);
assert.deepEqual(B.rememberRemovedIds(["a"], ["a", "c"]), ["a", "c"]);
{
  const many = Array.from({ length: 1005 }, (_, i) => `id-${i}`);
  const kept = B.rememberRemovedIds([], many);
  assert.equal(kept.length, B.BELL_REMOVED_MAX);
  assert.equal(kept[0], "id-5");
  assert.equal(kept.at(-1), "id-1004");
  assert.equal(B.BELL_REMOVED_MAX, 1000);
}
assert.deepEqual(B.parseRemovedIds("not json"), []);
assert.deepEqual(B.parseRemovedIds('{"a":1}'), []);
assert.deepEqual(B.parseRemovedIds('["x", 2, null]'), ["x", "2"]);

// KaPost rows: by id, or at/before Clear All's time (seconds or ms); a row with no time is new.
{
  const removal = { dismissed: new Set(["gone"]), clearedThrough: 1_700_000_000_000 };
  assert.equal(B.isKaPostNotificationRemoved(removal, "gone", 1_800_000_000_000), true);
  assert.equal(B.isKaPostNotificationRemoved(removal, "x", 1_700_000_000_000), true, "at the time is cleared");
  assert.equal(B.isKaPostNotificationRemoved(removal, "x", 1_699_999_999_999), true);
  assert.equal(B.isKaPostNotificationRemoved(removal, "x", 1_700_000_000_001), false, "after it shows");
  assert.equal(B.isKaPostNotificationRemoved(removal, "x", 1_600_000_000), true, "seconds read as seconds");
  assert.equal(B.isKaPostNotificationRemoved(removal, "x", 0), false, "no time: not one Clear All saw");
  assert.equal(B.isKaPostNotificationRemoved({ dismissed: new Set(), clearedThrough: 0 }, "x", 5), false);
  assert.equal(B.isKaPostNotificationRemoved(null, "x", 5), false);
}

// Paging stops once a page reaches what Clear All hid (times in ms; KaPost's seconds read as seconds).
const T = 1_700_000_000_000;
assert.equal(B.oldestNotificationTime([{ timestamp: T + 3000 }, { timestamp: T + 1000 }, {}, { timestamp: T + 2000 }]), T + 1000);
assert.equal(B.oldestNotificationTime([{ timestamp: 1_700_000_000 }]), T, "seconds");
assert.equal(B.oldestNotificationTime([]), 0);
assert.equal(B.reachedClearedThrough(T, T), true);
assert.equal(B.reachedClearedThrough(T - 1, T), true);
assert.equal(B.reachedClearedThrough(T + 1, T), false);
assert.equal(B.reachedClearedThrough(T, 0), false, "never cleared: page on");
assert.equal(B.reachedClearedThrough(0, T), false, "an empty page decides nothing");

// Clear All's time: the newest row it cleared; none loaded, no cut-off at all (K 09c9e601 M9).
assert.equal(B.clearAllThroughTime([T + 1000, T + 5000, T + 3000]), T + 5000);
assert.equal(B.clearAllThroughTime([]), 0);
assert.equal(B.clearAllThroughTime([undefined, 0]), 0);

// --- storage, per account -----------------------------------------------------------------------
{
  const storage = memoryStorage();
  const alice = scoped("kaspa:alice");
  const bob = scoped("kaspa:bob");
  let list = B.loadRemovedWalletIds(storage, alice);
  assert.deepEqual(list, []);
  list = B.saveRemovedWalletIds(storage, alice, list, ["kusdt-1", "mention-ab"]);
  assert.deepEqual(B.loadRemovedWalletIds(storage, alice), ["kusdt-1", "mention-ab"]);
  assert.deepEqual(B.loadRemovedWalletIds(storage, bob), [], "another account's bell is its own");
  assert.ok(storage.map.has(`kachat-account-data-v1:kaspa:alice:${B.NOTIF_CENTER_REMOVED_KEY}`), "account-scoped key");

  B.dismissKaPostNotification(storage, alice, "n1");
  B.dismissKaPostNotification(storage, alice, "n1");
  B.dismissKaPostNotification(storage, alice, "");
  let removal = B.loadKaPostBellRemoval(storage, alice);
  assert.deepEqual(removal.dismissedList, ["n1"]);
  assert.equal(removal.clearedThrough, 0);
  B.clearKaPostNotificationsThrough(storage, alice, T + 5000);
  B.clearKaPostNotificationsThrough(storage, alice, T + 4000); // never moves back
  removal = B.loadKaPostBellRemoval(storage, alice);
  assert.equal(removal.clearedThrough, T + 5000);
  assert.equal(B.isKaPostNotificationRemoved(removal, "n1", T + 9000), true);
  assert.equal(B.isKaPostNotificationRemoved(removal, "n2", T + 4999), true);
  assert.equal(B.isKaPostNotificationRemoved(removal, "n2", T + 5001), false);
  assert.equal(B.loadKaPostBellRemoval(storage, bob).clearedThrough, 0);
  // Every new key sits under the account prefix, which Delete Account sweeps whole.
  for (const key of storage.map.keys()) assert.ok(key.startsWith("kachat-account-data-v1:kaspa:alice:"), key);
}
assert.match(app, /const prefix = `\$\{ACCOUNT_DATA_PREFIX\}:\$\{encoded\}:`;[\s\S]{0,400}key\?\.startsWith\(prefix\)[\s\S]{0,120}localStorage\.removeItem\(key\)/,
  "Delete Account drops every key under the account's prefix (the bell's new keys included)");

// --- ui/app.js: the wallet's rows -----------------------------------------------------------------
assert.match(app, /import \{ loadRemovedWalletIds, saveRemovedWalletIds[^}]*\} from "\.\/bell-removed\.js";/);
{
  const record = app.slice(app.indexOf("function recordGlobalNotification(item)"), app.indexOf("globalNotifications.unshift({", app.indexOf("function recordGlobalNotification(item)")));
  assert.match(record, /if \(notifCenterRemovedIds\.has\(id\)\) return;/, "record refuses a removed id");
}
assert.match(app, /function loadNotifCenter\(\)[\s\S]{0,700}notifCenterRemovedList = engine\.address \? loadRemovedWalletIds\(localStorage, \(base\) => accountScopedKey\(base\)\) : \[\];/,
  "the removed ids load with the account's bell");
assert.match(app, /function removeWalletNotification\(id\) \{[\s\S]{0,300}rememberRemovedNotifications\(\[clean\]\);[\s\S]{0,200}persistNotifCenter\(\);\s*updateNotifBadge\(\);/);
// Clear All takes the rows the bell last drew (audit 2026-11-29: tools/test-audit-2026-11-29-posts.mjs)
assert.match(app, /function clearWalletNotifications\(drawnIds\) \{[\s\S]{0,500}const cleared = walletRowsToClear\(globalNotifications, drawnIds\);[\s\S]{0,300}rememberRemovedNotifications\(cleared\.map\(\(n\) => n\.id\)\);[\s\S]{0,120}globalNotifications = globalNotifications\.filter\(\(n\) => !gone\.has\(n\.id\)\);\s*persistNotifCenter\(\);\s*updateNotifBadge\(\);/);
assert.match(app, /removeWalletNotification: \(id\) => removeWalletNotification\(id\),\s*clearWalletNotifications: \(drawnIds\) => clearWalletNotifications\(drawnIds\),/);
// Unread counts read only what is still in the list.
assert.match(app, /function unreadNotifCount\(\) \{\s*return globalNotifications\.filter\(notifIsUnread\)\.length;/);

// Simulate the app's wallet bell with the module and a fake storage.
{
  const storage = memoryStorage();
  const key = scoped("kaspa:me");
  let removedList = B.loadRemovedWalletIds(storage, key);
  let removed = new Set(removedList);
  let rows = [];
  const record = (id) => { if (!removed.has(id) && !rows.some((r) => r.id === id)) rows.unshift({ id }); };
  const forget = (ids) => { removedList = B.saveRemovedWalletIds(storage, key, removedList, ids); removed = new Set(removedList); };
  record("mention-1"); record("kusdt-2"); record("wallet-3");
  forget(["kusdt-2"]); rows = rows.filter((r) => r.id !== "kusdt-2");
  record("kusdt-2");
  assert.deepEqual(rows.map((r) => r.id).sort(), ["mention-1", "wallet-3"], "a deleted row doesn't come back");
  forget(rows.map((r) => r.id)); rows = [];
  record("mention-1"); record("wallet-3"); record("wallet-4");
  assert.deepEqual(rows.map((r) => r.id), ["wallet-4"], "Clear All's rows stay gone, new ones come in");
  // a reload of the account reads the same list
  assert.deepEqual(new Set(B.loadRemovedWalletIds(storage, key)), new Set(["kusdt-2", "mention-1", "wallet-3"]));
}

// --- ui/kaposts.js: the bell screen ---------------------------------------------------------------
assert.match(kaposts, /import \{ attachRowSwipes \} from "\.\/row-swipe\.js";/);
assert.match(kaposts, /notifClearAllEl\.textContent = "Clear All";/);
assert.match(kaposts, /if \(back\) back\.after\(notifClearAllEl\); else header\.prepend\(notifClearAllEl\);/, "Clear All at the top left");
assert.match(kaposts, /openPopover\(notifClearAllEl, `[\s\S]{0,120}Clear All Notifications\?[\s\S]{0,200}data-kaposts-notif-clear-confirm[\s\S]{0,300}data-kaposts-notif-pop-cancel/,
  "Clear All asks first, in a popover on the button");
assert.match(kaposts, /clearAllButton\.disabled = !onBell \|\| bellRowCount\(activePanel\) === 0;/, "Clear All is off with no rows");
assert.match(kaposts, /\[data-kaposts-notif-clear\]"\)\) \{\s*closePopover\(\);/, "the click that opens the confirm doesn't close it");
{
  const fn = kaposts.slice(kaposts.indexOf("function clearAllBellNotifications()"), kaposts.indexOf("function deleteBellRow("));
  assert.match(fn, /clearAllThroughTime\(\(panel\.items \|\| \[\]\)\.map\(\(item\) => item\.timestamp\)\)/);
  assert.match(fn, /clearKaPostNotificationsThrough\(/);
  assert.match(fn, /deps\.clearWalletNotifications\?\.\(bellDrawnWalletIds\.slice\(\)\);/);
  assert.match(fn, /panel\.pager\.hasMore = false;/);
}
{
  const fn = kaposts.slice(kaposts.indexOf("function deleteBellRow("), kaposts.indexOf("function attachBellRowSwipes()"));
  assert.match(fn, /raw\.startsWith\("w:"\)\) deps\.removeWalletNotification\?\.\(id\);/);
  assert.match(fn, /dismissKaPostNotification\(localStorage, \(base\) => deps\.accountScopedKey\(base\), id\);/);
}
// Swipes: a red Delete, a long swipe runs it (K allowsFullSwipe), only on the bell; the panel body
// keeps them across redraws.
assert.match(kaposts, /BELL_DELETE_ACTIONS = \{ left: \[\{ id: "delete", title: "Delete", icon: "trash", tint: "red" \}\], right: \[\], fullLeft: true \}/);
assert.match(kaposts, /attachRowSwipes\(panelBodyEl, \{\s*rowAttr: "data-kaposts-notif-swipe",\s*enabled: \(\) => activePanel\?\.type === "notifications",/);
assert.match(kaposts, /panelBodyEl = document\.querySelector\("\[data-kaposts-panel-body\]"\);\s*attachBellRowSwipes\(\);/);
assert.match(kaposts, /data-kaposts-wallet-notification="\$\{deps\.escapeHtml\(item\.id\)\}" data-kaposts-notif-swipe="w:\$\{deps\.escapeHtml\(item\.id\)\}"/);
assert.match(kaposts, /data-kaposts-notification="\$\{deps\.escapeHtml\(item\.id\)\}" data-kaposts-notif-swipe="k:\$\{deps\.escapeHtml\(item\.id\)\}"/);
assert.match(kaposts, /notifRowSwipes\?\.refresh\(\); \/\/ the row left open/);
// A mouse: right-click a row for the same Delete.
assert.match(kaposts, /const bellRow = activePanel\?\.type === "notifications" \? event\.target\.closest\("\[data-kaposts-notif-swipe\]"\) : null;[\s\S]{0,700}openPopover\(at, [\s\S]{0,80}data-kaposts-notif-delete=/);
assert.match(kaposts, /const bellDelete = event\.target\.closest\("\[data-kaposts-notif-delete\]"\);\s*if \(bellDelete\) \{ closePopover\(\); deleteBellRow\(bellDelete\.dataset\.kapostsNotifDelete\); return; \}/);
// KaPost rows the indexer serves again are left out, on the first page and every older one, and
// the paging stops at Clear All's time.
assert.match(kaposts, /const rows = page\.notifications\.map\(mapNotificationRow\)\.filter\(Boolean\)\.filter\(\(row\) => !isKaPostNotificationRemoved\(removal, row\.id, row\.timestamp\)\);/);
assert.match(kaposts, /if \(reachedClearedThrough\(oldestNotificationTime\(page\.notifications\), removal\.clearedThrough\)\) pager\.hasMore = false;/);
assert.match(kaposts, /const rows = fresh\.map\(mapNotificationRow\)\.filter\(Boolean\)\.filter\(\(row\) => !isKaPostNotificationRemoved\(removal, row\.id, row\.timestamp\)\);/);
assert.match(kaposts, /if \(reachedClearedThrough\(oldestNotificationTime\(fresh\), removal\.clearedThrough\)\) pager\.hasMore = false;/);
// The unseen count (the bell's dot, Profile's badge) never counts a removed row.
{
  const poll = kaposts.slice(kaposts.indexOf("async function pollKaPostNotificationsForPings()"), kaposts.indexOf("recordUnseenKaPostsArrivals(fresh.length)"));
  assert.match(poll, /if \(firstRun\) continue;[\s\S]{0,200}if \(isKaPostNotificationRemoved\(removal, id, n\.timestamp\)\) continue;[\s\S]*fresh\.push/);
}

// --- CSS --------------------------------------------------------------------------------------------
assert.match(css, /\.kaposts-panel-clear-all \{/);
assert.match(css, /\[data-kaposts-panel\]\[data-kaposts-panel-notifications\] > \.kaposts-panel-body \{ position: relative;/, "the swipe layer sits beside its row");
assert.match(css, /\[data-kaposts-notif-swipe\] \{ touch-action: pan-y pinch-zoom; \}/);

console.log("ok - K a0271930 bell Clear All and swipe to delete");
