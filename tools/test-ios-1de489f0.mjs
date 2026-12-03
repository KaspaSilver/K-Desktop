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

await test("Posts isn't a Hub section, yet stays off for whoever had switched it off", () => {
  assert.ok(!HUB_SECTIONS.includes("kaposts") && !HUB_SECTIONS.includes("settings"));
  const hidden = parseHubHidden('["chess","kaposts","settings"]');
  assert.deepEqual(hidden, ["chess", "kaposts"], "Settings can't be switched off");
  assert.equal(serializeHubHidden(hidden), '["chess","kaposts"]');
  assert.deepEqual(parseHubOrder('["kaposts","kasshi"]'), ["kasshi"], "an order saved with Posts in it still reads");
  for (const wide of [true, false]) {
    assert.ok(hubAwareDockLayout(wide, {}).dock.includes("kaposts"));
    assert.ok(!hubAwareDockLayout(wide, { hidden }).dock.includes("kaposts"));
    assert.ok(!hubAwareDockLayout(wide, {}).hub.includes("kaposts"));
  }
});

await test("the switch: asked before off, kept with the Hub's, nothing changed on Cancel", async () => {
  const source = app.slice(app.indexOf('document.querySelector("[data-posts-switch]")?.addEventListener'), app.indexOf("/** Posts' parts of Settings follow its switch"));
  const run = async ({ checked, on, yes = true, hidden = ["chess"] }) => {
    const saved = [];
    let handler = null;
    vm.runInNewContext(source, {
      document: { querySelector: () => ({ addEventListener: (_, fn) => { handler = fn; } }) }, postsFeatureOn: () => on, confirmTurnOffPosts: async () => yes,
      hubSettings: () => ({ hidden, order: ["kasshi"] }), applyHubSettings: (value, what) => saved.push([[...value.hidden], [...value.order], what]), syncPostsSettingsRows: () => saved.push("drawn"), paintPostsSettings() {},
    });
    await handler({ target: { checked } });
    return saved;
  };
  assert.deepEqual(await run({ checked: false, on: true }), [[["chess", "kaposts"], ["kasshi"], "Posts"], "drawn"]);
  assert.deepEqual(await run({ checked: false, on: true, yes: false }), ["drawn"], "Cancel puts the switch back");
  assert.deepEqual(await run({ checked: true, on: false, hidden: ["chess", "kaposts"] }), [[["chess"], ["kasshi"], "Posts"], "drawn"]);
  assert.match(html, /<input type="checkbox" data-posts-switch aria-label="Posts" checked>/);
  assert.match(html, /data-posts-settings><span><strong>Cool down before post/, "the rest of it goes with the switch off");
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
  for (const name of ["kaPostsFeatureChanged", "resetKaPostsForAccount"]) assert.match(fnSource(kaposts, name), /leftFeed = \{ top: 0, thread: \[\] \};/, `${name}: not another account's`);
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
  assert.match(app, /registerActionMenu\("\[data-composer-plus\]", \{\n\s*label: "Send", placement: "above", width: 236, items: composerPlusItems/);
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
  assert.equal((html.match(/data-composer-step-cancel>Cancel</g) || []).length, 3);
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
