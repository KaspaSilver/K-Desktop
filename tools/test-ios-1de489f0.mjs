// K 1de489f0 (owner, 2026-12-03): Posts on the dock with Settings behind Profile's gear, the accounts held
// from Profile (tools/test-account-switcher.mjs), the chats' and Contacts' + as the shared panel, Add Public
// Chat, one Add Kaspa Address, and Username Fees' last 24 hours (tools/test-ios-30eefd5b.mjs).
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { hubAwareDockLayout, parseHubHidden, serializeHubHidden, parseHubOrder, HUB_SECTIONS } from "../ui/dock-arrangement.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), html = read("index.html"), kaposts = read("ui/kaposts.js"), menu = read("ui/action-menu.js"), contacts = read("ui/address-book.js");
const fnSource = (source, name) => {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}", start) + 2);
};
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

await test("Posts isn't a Hub section, and can't be off (K 345a03c3): whoever had switched it off has it back", () => {
  assert.ok(!HUB_SECTIONS.includes("kaposts") && !HUB_SECTIONS.includes("settings"));
  const hidden = parseHubHidden('["chess","kaposts","settings"]');
  assert.deepEqual(hidden, ["chess"]);
  assert.equal(serializeHubHidden(hidden), '["chess"]');
  assert.deepEqual(parseHubOrder('["kaposts","kasshi"]'), ["kasshi"], "an order saved with Posts in it still reads");
  for (const wide of [true, false]) {
    assert.ok(hubAwareDockLayout(wide, { hidden: ["kaposts"] }).dock.includes("kaposts"));
    assert.ok(!hubAwareDockLayout(wide, {}).hub.includes("kaposts"));
  }
  assert.doesNotMatch(app + html, /data-posts-switch|confirmTurnOffPosts/);
});

await test("Posts again: what's open closes and the feed keeps its place, else its top; from elsewhere it's as you left it", () => {
  const run = (over) => {
    const calls = [];
    vm.runInNewContext(`${fnSource(kaposts, "kaPostsFeedToTop")}; kaPostsFeedToTop();`, {
      deps: {}, threadStack: [], activePanel: null, savedFeedScroll: 900, closeKaPostCovers: () => calls.push("closed"), requestAnimationFrame: (fn) => fn(),
      kapostsScrollEl: () => ({ scrollTo: ({ top }) => calls.push(top) }), ...over,
    });
    return calls;
  };
  assert.deepEqual(run({}), [0]);
  assert.deepEqual(run({ threadStack: ["p"] }), ["closed"]);
  assert.deepEqual(run({ activePanel: {} }), ["closed"]);
  assert.match(app, /if \(wasOnKaPost\) \{ try \{ kaPostsFeedToTop\(\); \}/, "only when Posts was already up");
  const root = fnSource(kaposts, "setKaPostsRootMode");
  assert.match(root, /if \(changed\) leftFeed = \{ top: threadStack\.length \|\| activePanel \? savedFeedScroll : contentScrollTop, thread: \[\.\.\.threadStack\] \};/);
  assert.match(root, /threadStack = leftFeed\.thread\.filter\(\(id\) => findPost\(id\)\);/);
  assert.match(fnSource(kaposts, "resetKaPostsForAccount"), /leftFeed = \{ top: 0, thread: \[\] \};/, "not another account's");
});

await test("Settings from Profile on a phone: back at the left, the dot at the right; its own item on a computer", () => {
  const run = ({ home, pushed = false }) => {
    const classes = new Set(pushed ? ["settings-pushed"] : []);
    const back = { hidden: !pushed, setAttribute(_, value) { this.label = value; } };
    const header = { querySelector: () => back, classList: { contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
    vm.runInNewContext(`${fnSource(app, "syncSettingsInside")}; syncSettingsInside();`, {
      document: { querySelector: () => header, body: { classList: { contains: () => true } } }, screenHome: () => home, tabDockLabel: () => "Profile",
    });
    return [classes.has("settings-inside"), back.hidden, back.label];
  };
  assert.deepEqual(run({ home: "profile" }), [true, false, "Back to Profile"]);
  assert.deepEqual(run({ home: null }), [false, true, "Back"]);
  assert.deepEqual(run({ home: "profile", pushed: true }), [false, false, "Back"], "a page inside Settings goes back to Settings");
});

await test("the + panel: over its button, following it, rows closing up; nothing lights until the pointer has moved", () => {
  assert.match(app, /registerActionMenu\("\[data-composer-plus\]", \{\s*label: "Send", placement: "above", width: 236, items: composerPlusItems/);
  assert.match(app, /registerActionMenu\("\[data-group-plus\]", \{ label: "Send", placement: "above", width: 236, items: groupPlusItems/);
  const placed = (at, needs) => {
    const classes = new Set();
    const panel = { style: {}, scrollHeight: needs, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
    vm.runInNewContext(`${fnSource(menu, "placeAbove")}; placeAbove(panel, at);`, { panel, at, window: { innerWidth: 390, innerHeight: 844 } });
    return [panel.style.right, panel.style.bottom, panel.style.maxHeight, classes.has("close-rows")];
  };
  assert.deepEqual(placed({ right: 374, top: 708 }, 466), ["16px", "144px", "692px", false]);
  assert.deepEqual(placed({ right: 374, top: 382 }, 466), ["16px", "470px", "366px", true]);
  const picked = vm.runInNewContext(`const ACTION_PICKS_FROM_PX = 16; ${fnSource(menu, "pickedBy")}; pickedBy`, { itemUnder: () => "row" });
  assert.equal(picked({ x: 0, y: 0 }, { clientX: 10, clientY: 10 }), null);
  assert.equal(picked({ x: 0, y: 0 }, { clientX: 10, clientY: -20 }), "row");
  assert.doesNotMatch(html + app + read("ui/nextcloud.js"), /data-composer-plus-menu|data-group-plus-menu|data-nextcloud-pick/, "the tiles are gone");
  // chess (K 345a03c3), which dollars and on chain or Nextcloud (K 4b37172c) all ask in the panel itself now
  assert.equal((html.match(/data-composer-step-cancel>Cancel</g) || []).length, 0, "no step cards left");
});

await test("Contacts' + is the panel; Portfolio's has one Add Kaspa Address, with your own on its screen", () => {
  const titles = (connected) => [...vm.runInNewContext(`${fnSource(contacts, "contactsActionItems")}; contactsActionItems()`, { ICONS: {}, isNextcloudConnected: () => connected, chooseImportFile() {} })].map((item) => item.title);
  assert.deepEqual(titles(false), ["Add Contact", "Import File", "Export File"]);
  assert.deepEqual(titles(true).slice(3), ["Import from Nextcloud", "Export to Nextcloud"]);
  assert.match(contacts, /registerActionMenu\("\[data-ab-actions\]"/);
  const portfolio = read("ui/portfolio.js");
  assert.doesNotMatch(portfolio, /Add Chatting Address/);
  assert.match(portfolio, /data-portfolio-import-own>Use My Chatting Address<\/button>/);
  assert.match(read("ui/kachat-market.js"), /\$\{period\("Last 24 Hours", s\.last24h\)\}/);
});

await test("Add Public Chat, never Add Room", () => {
  for (const source of [app, html, read("ui/broadcasts.js"), read("ui/styles.css")]) assert.doesNotMatch(source, /\bAdd Room\b/);
  assert.match(app, /removed\. Add it again anytime from Add Public Chat\./);
});

console.log(`ios 1de489f0: ${passed} passed`);
