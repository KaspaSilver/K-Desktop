// node tools/test-ios-b49a021d-menus.mjs - K b49a021d, the menus: More's sections are alphabetical,
// a section left over a minute ago is forgotten (More's next click is the menu), and the Posts menu
// is a glass card from the top, only as tall as its rows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const app = read("ui/app.js");
const kaposts = read("ui/kaposts.js");
const drawerCss = read("ui/kaposts-drawer.css");

let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

test("More's menu lists its sections alphabetically by the name shown", () => {
  // until reordered in Settings > Customization > Kaspa Hub (K 09c9e601): the dock layout puts the
  // sections in that order, alphabetical by tabFullName by default (ui/dock-arrangement.js)
  assert.match(app, /function hubMenuTabs\(\) \{\n\s+return hubVisibleTabs\(\);\n\}/);
  assert.match(app, /return hubAwareDockLayout\(WIDE_DOCK_QUERY\.matches, \{ \.\.\.hubSettings\(\), nameOf: tabFullName \}\);/);
  assert.match(app, /return hubMenuTabs\(\)\.map\(\(tab\) => \{/);
});
test("a section left over a minute ago is forgotten", () => {
  assert.match(app, /const HUB_REMEMBER_FOR_MS = 60_000;/);
  assert.match(app, /if \(tab === "hub"\) hubLeftAt = null;\n\s+else if \(currentAppTab === "hub" && lastHubSection && !hubLeftAt\) hubLeftAt = Date\.now\(\);\n\s+currentAppTab = tab;/);
  // in a section, More goes back to Kaspa Hub's page (K 63daa3ed); from elsewhere the stale section is forgotten first
  assert.match(app, /if \(currentAppTab === "hub"\) \{[\s\S]*?if \(hubSection\) void openHubPage\(\);\n\s+return;\n\s+\}\n\s+forgetStaleHubSection\(\);/);
  // declared before setActiveAppTab, which runs during start-up
  assert.ok(app.indexOf("let hubLeftAt = null;") < app.indexOf("function setActiveAppTab("));
});
test("Posts has no menu any more (K db9dc228, owner 2026-12-02)", () => {
  assert.doesNotMatch(kaposts, /openFeedDrawer|kaposts-drawer-|data-kaposts-menu/);
  assert.doesNotMatch(drawerCss, /\.kaposts-drawer-/);
});
console.log(`ios b49a021d menus: ${passed} passed`);
