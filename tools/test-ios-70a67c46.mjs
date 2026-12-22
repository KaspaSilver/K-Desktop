// K 70a67c46 (owner 2026-12-22): the starter tips close only from their own buttons, never from a tap outside. On a
// computer that is a click on the dimmed screen, Escape and a resize of the window; every other panel question still
// takes those as its last choice.
//
//   node tools/test-ios-70a67c46.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const menu = read("ui/action-menu.js"), app = read("ui/app.js");
const fnSource = (src, name) => { const i = src.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return src.slice(i, src.indexOf("\n}\n", i) + 2); };

test("askInPanel takes tapOutsideCloses, true unless said, and the panel keeps open only when it's false", () => {
  const ask = fnSource(menu, "askInPanel");
  assert.match(menu, /export function askInPanel\(\{ title, note = "", choices, warning = "", tapOutsideCloses = true \}\)/);
  assert.match(ask, /keepsOpen: !tapOutsideCloses/);
});

test("a click on the dim, Escape and a resize leave a panel that keeps open; other panels still close", () => {
  assert.match(menu, /else if \(!open\.keepsOpen && !event\.target\.closest\("\.action-menu"\)/);
  assert.match(menu, /if \(event\.key === "Escape"\) \{ event\.preventDefault\(\); event\.stopPropagation\(\); if \(!open\.keepsOpen\) closeActionMenu\(\{ focus: true \}\); \}/);
  const resize = menu.slice(menu.indexOf('window.addEventListener("resize"'));
  assert.match(resize, /if \(open\.keepsOpen\) \{[\s\S]*?return;\s*\}\s*closeActionMenu\(\);/);
  // a choice still closes it: pick() is the same for every panel
  assert.match(fnSource(menu, "pick"), /closeActionMenu\(\);\s*item\?\.action\(\);/);
});

test("both starter tips ask with tapOutsideCloses false; nothing else does", () => {
  assert.match(fnSource(app, "scheduleStarterTips"), /ask: \(tip\) => askInPanel\(\{ \.\.\.tip, tapOutsideCloses: false \}\)/);
  const uses = [...`${app}\n${read("ui/coldstorage.js")}\n${read("ui/covenant-screens.js")}`.matchAll(/tapOutsideCloses: false/g)];
  assert.equal(uses.length, 1);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
