// node tools/test-ios-09c9e601-hub.mjs - K 09c9e601 (owner, 2026-11-28): Settings > Appearance >
// Kaspa Hub switches each Hub section on or off and reorders them, applied on Save; Posts off turns
// the feature off (no poll, no KaPost pushes, no bell rows or counts, nothing opens it, Profile keeps
// only who you are); Show Profile Badge. Audit 2026-11-28 M1, M2, M3, L3, L4, L13.
// Desktop (lead's call): a section switched off is hidden under More AND in a computer's left dock;
// the order is More's, and the Hub sections' order within the left dock once reordered.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  RAIL_ORDER, PHONE_BAR, HUB_SECTIONS, HUB_HIDDEN_KEY, HUB_ORDER_KEY, parseHubHidden, parseHubOrder, serializeHubHidden,
  serializeHubOrder, orderedHubSections, visibleHubSections, hubSectionHidden, hubTapAction, hubAwareDockLayout,
  moveHubSection, hubOrderToSave, dockLayoutFor,
  INSIDE_TABS, hubSettingsStartOrder,
} from "../ui/dock-arrangement.js";
import { buildRegistrationFields, registrationFingerprint, KAPOSTS_REGISTRATION_OFF } from "../ui/web-push-core.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const kaposts = read("ui/kaposts.js");
const hubSettingsJs = read("ui/hub-settings.js");
const html = read("index.html");
const css = read("ui/styles.css");
let passed = 0;
const test = (name, f) => { try { f(); passed += 1; console.log(`ok - ${name}`); } catch (e) { console.error(`not ok - ${name}`); throw e; } };
const fn = (src, name) => { const i = src.search(new RegExp(`(?:async )?function ${name}\\(`)); assert.ok(i >= 0, name); return src.slice(i, src.indexOf("\n}\n", i)); };

const NAMES = {
  "address-book": "Contacts", kaposts: "Posts", portfolio: "Portfolio", "cold-storage": "Cold Storage", "kachat-names": "Usernames",
  swaps: "Buy/Sell", chess: "Arcade", explorer: "Explorer", apps: "Kaspa Websites", kasshi: "Kasshi",
};
const nameOf = (tab) => NAMES[tab] || tab;
// No Buy/Sell (owner, 2026-11-30: it is Wallet's, with no dock item or Hub section)
// nor Posts (K 1de489f0: it's on the dock)
const ALPHA = ["chess", "cold-storage", "address-book", "explorer", "apps", "kasshi", "portfolio", "kachat-names"];
const PHONE_ALPHA = ALPHA.filter((tab) => !(tab in INSIDE_TABS));

test("the Hub sections are what a phone keeps under More; kept for the whole app as K keys them", () => {
  // (a phone's More leaves out the three inside Wallet and Chats, K a512e744)
  assert.deepEqual(HUB_SECTIONS.filter((tab) => !(tab in INSIDE_TABS)), dockLayoutFor(false).hub);
  assert.ok(!HUB_SECTIONS.some((tab) => PHONE_BAR.includes(tab)));
  assert.equal(HUB_HIDDEN_KEY, "kachat_hub_hidden_sections");
  assert.equal(HUB_ORDER_KEY, "kachat_hub_order_v1");
  // not account-scoped (K UserDefaults.standard)
  assert.match(fn(app, "hubSettings"), /localStorage\.getItem\(HUB_HIDDEN_KEY\)/);
  assert.match(fn(app, "hubSettings"), /localStorage\.getItem\(HUB_ORDER_KEY\)/);
  assert.doesNotMatch(fn(app, "hubSettings"), /accountScopedKey/);
});

test("saved values: JSON or K's comma form, unknown and retired names handled, sorted hidden", () => {
  assert.deepEqual(parseHubHidden(null), []);
  assert.deepEqual(parseHubHidden('["kaposts","nope","chess","kaposts"]'), ["chess", "kaposts"]);
  assert.deepEqual(parseHubHidden("kaposts,chess"), ["chess", "kaposts"]);
  assert.deepEqual(parseHubHidden('["kachat-stats"]'), ["explorer"], "a retired tab is its successor");
  assert.deepEqual(parseHubHidden('["chats","wallet","profile","settings"]'), [], "core items can't be switched off");
  assert.equal(parseHubOrder(null), null);
  assert.equal(parseHubOrder(""), null);
  assert.equal(parseHubOrder("[]"), null);
  assert.deepEqual(parseHubOrder('["kasshi","chess"]'), ["kasshi", "chess"]);
  assert.equal(serializeHubHidden(["kaposts", "chess", "x"]), '["chess","kaposts"]');
  assert.equal(serializeHubOrder(["kasshi", "chats", "chess"]), '["kasshi","chess"]');
});

test("order: alphabetical by the name shown until reordered, then the saved order and the rest", () => {
  assert.deepEqual(orderedHubSections(null, nameOf), ALPHA);
  const saved = ["kasshi", "explorer"];
  const ordered = orderedHubSections(saved, nameOf);
  assert.deepEqual(ordered.slice(0, 2), saved);
  assert.deepEqual(ordered.slice(2), ALPHA.filter((tab) => !saved.includes(tab)));
  assert.deepEqual(visibleHubSections({ hidden: ["kaposts", "chess"], order: null, nameOf }), ALPHA.filter((t) => t !== "chess"));
  assert.ok(hubSectionHidden("kaposts", ["kaposts"]));
  assert.ok(!hubSectionHidden("chats", ["kaposts"]));
});

test("a computer's dock: hidden sections leave it; once reordered the Hub slots follow the order", () => {
  assert.deepEqual(hubAwareDockLayout(true, { nameOf }).dock, RAIL_ORDER, "nothing changed: the dock as before");
  const hidden = hubAwareDockLayout(true, { hidden: ["kaposts", "explorer"], nameOf });
  assert.deepEqual(hidden.dock, RAIL_ORDER.filter((t) => t !== "kaposts" && t !== "explorer"));
  assert.deepEqual(hidden.hub, []);
  const order = ["kasshi", "chess", "address-book"];
  // the other items keep their places (Profile and Settings stay the last two)
  const all = hubAwareDockLayout(true, { order, nameOf }).dock;
  for (const core of ["chats", "kaposts", "wallet", "profile", "settings"]) assert.equal(all.indexOf(core), RAIL_ORDER.indexOf(core), core);
  const reordered = hubAwareDockLayout(true, { hidden: ["portfolio"], order, nameOf }).dock;
  for (const core of ["chats", "wallet"]) assert.equal(reordered.indexOf(core), RAIL_ORDER.indexOf(core), core);
  assert.deepEqual(reordered.slice(-2), ["profile", "settings"]);
  const sections = reordered.filter((t) => HUB_SECTIONS.includes(t));
  assert.deepEqual(sections, visibleHubSections({ hidden: ["portfolio"], order, nameOf }));
  assert.equal(reordered.length, RAIL_ORDER.length - 1);
  // every section off: only the core items
  assert.deepEqual(hubAwareDockLayout(true, { hidden: HUB_SECTIONS, order, nameOf }).dock, ["chats", "kaposts", "wallet", "profile", "settings"]);
  assert.deepEqual(hubAwareDockLayout(true, { hidden: ["kaposts"], order, nameOf }).dock, all.filter((t) => t !== "kaposts"));
});

test("a phone's bar: More holds the sections on, in order; with none More leaves the bar (L4)", () => {
  const narrow = hubAwareDockLayout(false, { nameOf });
  assert.deepEqual(narrow.dock, PHONE_BAR);
  assert.deepEqual(narrow.hub, PHONE_ALPHA);
  const one = hubAwareDockLayout(false, { hidden: HUB_SECTIONS.filter((t) => t !== "chess"), nameOf });
  assert.deepEqual(one.hub, ["chess"]);
  assert.deepEqual(one.dock, PHONE_BAR);
  const none = hubAwareDockLayout(false, { hidden: HUB_SECTIONS, nameOf });
  assert.deepEqual(none.hub, []);
  assert.deepEqual(none.dock, ["wallet", "chats", "kaposts", "profile"]);
  assert.deepEqual(hubAwareDockLayout(false, { hidden: ["kaposts"], nameOf }).dock, ["hub", "wallet", "chats", "profile"], "Posts switched off leaves the bar");
  assert.equal(hubTapAction([]), "none");
  assert.equal(hubTapAction(["chess"]), "open");
  assert.equal(hubTapAction(["chess", "kasshi"]), "menu");
});

test("More with one section opens it (never the menu, L3); with none it does nothing (L4)", () => {
  const tapped = fn(app, "hubButtonTapped");
  assert.match(tapped, /const tapAction = hubTapAction\(hubVisibleTabs\(\)\);\n\s*if \(tapAction === "none"\) return;/);
  assert.match(tapped, /if \(tapAction === "open"\) \{\n\s*const only = hubVisibleTabs\(\)\[0\];\n\s*if \(!\(currentAppTab === "hub" && hubSection === only\)\) openHubSectionFromMenu\(only\);\n\s*return;/);
  assert.ok(tapped.indexOf('tapAction === "open"') < tapped.indexOf("openHubMenu();"), "before any menu");
  assert.match(fn(app, "hubMenuTabs"), /return hubVisibleTabs\(\);/);
  assert.match(fn(app, "currentDockLayout"), /hubAwareDockLayout\(WIDE_DOCK_QUERY\.matches, \{ \.\.\.hubSettings\(\), nameOf: tabFullName \}\)/);
  assert.doesNotMatch(app, /dockLayoutFor\(WIDE_DOCK_QUERY\.matches\)/, "every dock layout reads the Hub settings");
});

test("nothing opens a section switched off: links, notifications, the restored spot (M2)", () => {
  const active = fn(app, "setActiveAppTab");
  assert.match(active, /tab = currentTabId\(tab\);\n[\s\S]*?if \(hubSectionSwitchedOff\(tab\) && !viaEntryPoint\) \{ showHubSectionOffToast\(tab\); return false; \}/);
  assert.ok(active.indexOf("hubSectionSwitchedOff(tab)") < active.indexOf("hubSection = tab;"), "before anything is switched");
  assert.match(fn(app, "restoreLastAppTab"), /if \(saved && !hubSectionSwitchedOff\(saved\) && /);
  assert.match(fn(app, "openHubCardLink"), /if \(hubSectionSwitchedOff\(card\.tab\)\) \{ showHubSectionOffToast\(card\.tab\); return; \}/);
  assert.match(fn(app, "openKaChatInternalLink"), /if \(link\.kind === "kapost" && !postsFeatureOn\(\)\) showHubSectionOffToast\("kaposts"\);/);
  // Posts' own openers refuse too, so no target is left waiting for Posts to come back
  for (const name of ["openKaPostFromNotification", "openKaPostsProfileFor", "openKaPostsFollowList"]) {
    assert.match(fn(kaposts, name), /!postsFeatureOn\(\)\) return;/, name);
  }
  assert.match(app, /openKaPostComposer: \(text\) => \{ if \(!postsFeatureOn\(\)\) \{ showHubSectionOffToast\("kaposts"\); return; \}/);
  assert.match(app, /openKaPostQuickComposer: \(text, handlers\) => \{ if \(!postsFeatureOn\(\)\) \{ showHubSectionOffToast\("kaposts"\); return false; \}/);
  assert.match(app, /if \(tipPostId && postsFeatureOn\(\)\) \{ setActiveAppTab\("kaposts"\);/, "a tip's card opens its payment instead");
  assert.match(app, /postsEnabled: \(\) => postsFeatureOn\(\),/);
});

test("User Info: no See All Posts or follow counts with Posts off; room @mentions open User Info", () => {
  assert.match(app, /const noPosts = isBot \|\| !postsFeatureOn\(\);/);
  assert.match(app, /loadChatInfoFollowCounts\(contact\.address, noPosts\);/);
  assert.match(read("ui/broadcasts.js"), /if \(found\?\.address\) deps\.openUserInfo\?\.\(found\.address\);/);
});

test("Posts off: no poll, no Posts rows or counts in the bell, dock or icon (L13)", () => {
  assert.match(fn(kaposts, "runKaPostNotificationPoll"), /if \(!postsFeatureOn\(\)\) return Promise\.resolve\(\);/);
  assert.match(fn(kaposts, "kaPostsUnseenCount"), /return deps && postsFeatureOn\(\) \? loadUnseenKaPostsCount\(\) : 0;/);
  assert.match(fn(kaposts, "allNotificationsUnseen"), /\(postsFeatureOn\(\) \? loadUnseenKaPostsCount\(\) : 0\)/, "the bell icon's dot");
  assert.match(fn(kaposts, "loadNotificationsFirstPage"), /if \(!postsFeatureOn\(\)\) \{ panel\.items = \[\]; panel\.loading = false;/);
  assert.match(fn(kaposts, "loadMoreNotifications"), /!postsFeatureOn\(\)\) return;/);
  assert.match(kaposts, /const items = \[\.\.\.\(postsFeatureOn\(\) \? panel\.items \|\| \[\] : \[\]\), \.\.\.walletRows\]/);
  // Profile's dock badge counts the bell, KaPost's part through kaPostsUnseenCount
  assert.match(fn(app, "tabUnreadCount"), /if \(tab === "profile"\) return unreadNotifCount\(\) \+ \(Number\(kaPostsUnseenCount\(\)\) \|\| 0\);/);
});

test("Posts off: Profile keeps only who you are", () => {
  assert.match(kaposts, /const bare = isRootProfilePanel\(panel\) && !postsFeatureOn\(\);/);
  assert.match(kaposts, /\$\{bare \? "" : `<span class="kaposts-profile-counts">/);
  assert.doesNotMatch(kaposts, /data-kaposts-see-all/, "no See All Posts");
  assert.match(kaposts, /const pageHtml = bare \? "" : `/, "no Posts / Replies or rows");
  assert.match(fn(kaposts, "syncComposeButton"), /button\.hidden = !feedEl \|\| feedEl\.hidden \|\| !postsFeatureOn\(\);/);
  assert.match(fn(kaposts, "openPosterProfile"), /if \(isRootProfilePanel\(panel\) && !postsFeatureOn\(\)\) \{\n\s*panel\.loading = false;/, "nothing of Posts loads");
  // Edit Profile and Log Out stay
  assert.match(fn(kaposts, "rootProfileButtonsHtml"), /data-kaposts-edit-profile[\s\S]*data-kaposts-log-out/);
});

test("Posts off: the push registration sends every KaPost kind false and no key (M3)", () => {
  const input = { endpoint: "https://push.example/abc", p256dh: "p", authSecret: "a", kapostsWatchAuthors: ["aa".repeat(32)], kapostsBlockedPubkeys: ["bb".repeat(32)] };
  const off = buildRegistrationFields({ ...input, kaposts: { ...KAPOSTS_REGISTRATION_OFF } });
  assert.equal(off.kaposts_pubkey, null);
  for (const kind of ["likes", "dislikes", "comments", "reposts", "follows", "mentions"]) assert.equal(off[`kaposts_notify_${kind}`], false, kind);
  assert.deepEqual([...off.kaposts_watch_authors], []);
  assert.deepEqual([...off.kaposts_blocked_pubkeys], []);
  // left out entirely, the kinds would read true: that's the audit's case
  assert.equal(buildRegistrationFields(input).kaposts_notify_likes, true);
  const on = buildRegistrationFields({ ...input, kaposts: { pubkey: `02${"cc".repeat(32)}` } });
  assert.notEqual(registrationFingerprint(on, "w"), registrationFingerprint(off, "w"), "switching registers again");
  assert.match(app, /if \(!postsFeatureOn\(\)\) kaposts = \{ \.\.\.KAPOSTS_REGISTRATION_OFF \};/);
  // the worker's kinds (K's App Group set) are all off too
  assert.match(app, /likes: postsFeatureOn\(\) && \(accountShellPrefs\.kaPostsNotifyLikes \?\? true\) !== false,/);
  assert.match(app, /mentions: postsFeatureOn\(\) && \(accountShellPrefs\.kaPostsNotifyMentions \?\? true\) !== false,/);
});

test("Save applies everything at once; a section now off closes and its kept state goes (M1)", () => {
  const apply = fn(app, "applyHubSettings");
  assert.match(apply, /setSettingItem\(HUB_HIDDEN_KEY, hiddenText\)/);
  assert.match(apply, /hubSettings\.value = stored \? null : /);
  assert.match(apply, /hubSettingsChanged\(before\);/);
  // the apply half, shared with another tab's Save (audit 2026-11-29: tools/test-audit-2026-11-29-hub.mjs)
  const changedHub = fn(app, "hubSettingsChanged");
  assert.match(changedHub, /if \(lastHubSection && hubSectionSwitchedOff\(lastHubSection\)\) \{ lastHubSection = null; hubLeftAt = null; \}/);
  assert.match(changedHub, /if \(screen && hubSectionSwitchedOff\(screen\) && \(nowHidden\.includes\(screen\) \|\| !onEntryPointScreen\(\)\)\) \{ hubSection = null; setActiveAppTab\("chats"\); \}/);
  assert.match(changedHub, /if \(postsFeatureOn\(\) !== postsWasOn\) postsFeatureSwitched\(\);/);
  const switched = fn(app, "postsFeatureSwitched");
  assert.match(switched, /kaPostsFeatureChanged\(\);/);
  assert.match(switched, /scheduleWebPushSync\(/);
  assert.match(switched, /syncPostsSettingsRows\(\);/, "Posts' parts of Settings hide");
  const changed = fn(kaposts, "kaPostsFeatureChanged");
  assert.match(changed, /stopKaPostsPolling\(\);\n\s*pendingComposeText = null;/, "a waiting compose is dropped");
  assert.match(changed, /keptProfilePanel = null;\n\s*keptNotificationsPanel = null;/);
  assert.match(fn(app, "syncPostsSettingsRows"), /for \(const el of document\.querySelectorAll\("\[data-posts-settings\]"\)\) el\.hidden = !on;/);
  // the screen: Save top right, which saves and goes back; Back drops the edits
  assert.match(hubSettingsJs, /deps\.save\(result\);\n\s*deps\.close\(\);/);
  assert.match(hubSettingsJs, /export function openHubSettings\(\) \{\n\s*if \(!deps\) return;\n\s*const saved = deps\.saved\(\);/);
  assert.match(hubSettingsJs, /order: hubSettingsStartOrder\(saved\.order, deps\.nameOf, \{ wide \}\)/);
  assert.match(app, /if \(name === "kaspa-hub"\) openHubSettings\(\);/);
});

test("reorder: drag by the handle, or Arrow Up / Arrow Down on it; saved only when changed", () => {
  assert.deepEqual(moveHubSection(["a", "b", "c"], "c", -1), ["a", "c", "b"]);
  assert.deepEqual(moveHubSection(["a", "b", "c"], "a", -1), ["a", "b", "c"]);
  assert.deepEqual(moveHubSection(["a", "b", "c"], "a", 5), ["b", "c", "a"]);
  assert.equal(hubOrderToSave(orderedHubSections(null, nameOf), null, nameOf), null, "unchanged: still alphabetical");
  // (on a phone, with the screens inside Wallet and Chats left out: tools/test-ios-a512e744.mjs)
  const moved = moveHubSection(hubSettingsStartOrder(null, nameOf), "kasshi", -6);
  assert.deepEqual(hubOrderToSave(moved, null, nameOf).filter((tab) => !(tab in INSIDE_TABS)), moved);
  assert.deepEqual(hubOrderToSave(orderedHubSections(["chess"], nameOf), ["chess"], nameOf), ["chess"]);
  assert.match(hubSettingsJs, /list\.addEventListener\("pointerdown", startDrag\);/);
  assert.match(hubSettingsJs, /handle\.setPointerCapture\(event\.pointerId\)/);
  assert.match(hubSettingsJs, /event\.key !== "ArrowUp" && event\.key !== "ArrowDown"/);
  assert.match(css, /\.hub-settings-handle \{[^}]*touch-action: none;/);
});

test("the screens: Settings > Appearance > Kaspa Hub and Show Profile Badge", () => {
  const custom = html.slice(html.indexOf('<p class="settings-group-label" hidden>Appearance</p>'), html.indexOf('<p class="settings-group-label" hidden>Advanced</p>'));
  assert.match(custom, /data-pref-profile-badge checked/);
  assert.match(custom, /data-settings-open-subscreen="kaspa-hub"><span class="settings-row-icon settings-row-icon-kaspa" aria-hidden="true"><img src="\.\/ui\/assets\/kaspa-logo\.png"[^>]*\/><\/span><span class="settings-row-copy"><strong data-dock-settings-name>Kaspa Hub<\/strong>/);
  assert.match(custom, /Choose what Kaspa Hub shows\./);
  assert.match(html, /<section class="settings-group" data-settings-subscreen="kaspa-hub" data-settings-title="Kaspa Hub">/);
  assert.match(html, /data-hub-settings-save>Save<\/button>/);
  assert.match(html, /data-hub-settings-list><\/div>/);
});

test("Show Profile Badge: off, the Profile dock item has no badge; the bell still counts", () => {
  assert.match(fn(app, "profileBadgeKey"), /return "kachat_dock_profile_badge_shown";/);
  assert.match(fn(app, "profileBadgeShown"), /localStorage\.getItem\(profileBadgeKey\(\)\) !== "false"/);
  assert.match(fn(app, "refreshTabBadges"), /const count = tab === "profile" && !profileBadgeShown\(\) \? 0 : tabUnreadCount\(tab\);/);
  // the bell itself counts with no switch: syncKaPostsBell reads allNotificationsUnseen
  assert.doesNotMatch(fn(kaposts, "allNotificationsUnseen"), /profileBadge/);
});

console.log(`ios 09c9e601 hub: ${passed} passed`);

test("on a computer the screen is called Dock; on a narrow window Kaspa Hub (owner, 2026-11-30)", () => {
  const app = read("ui/app.js");
  assert.match(app, /function dockSettingsName\(\) \{ return WIDE_DOCK_QUERY\.matches \? "Dock" : "Kaspa Hub"; \}/);
  assert.match(app, /applyDockSettingsName\(\);\nWIDE_DOCK_QUERY\.addEventListener\?\.\("change", \(\) => \{\n  applyDockSettingsName\(\);/);
  assert.match(app, /const where = tab === "kaposts" \? "Chats" : `Appearance > \$\{dockSettingsName\(\)\}`;/);
});
