// K 22ddf6e1 (5.5.1 (8)): Edit KaChat Profile's Save is at the top right (it was a row under Links), and the
// "couldn't be checked" note moves to Links' footer; Usernames' search key is Done, which only lets go of the
// keyboard (it searches as you type), and a swipe on the screen lets go of it too (owner, 2026-12-09).
//
//   node tools/test-ios-22ddf6e1.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const names = read("../ui/kachat-names-live.js");
const market = read("../ui/kachat-market.js");
const editor = names.slice(names.indexOf("export function openLiveProfileEditor"), names.indexOf("layer.el.addEventListener(\"change\""));

test("Save is the editor's top-right button, Cancel top left, with the same gate as before", () => {
  assert.match(editor, /data-kmkt-close>Cancel<\/button>\s*<h2 class="kmkt-navbar-title">Edit KaChat Profile<\/h2>\s*<button class="kmkt-nav-button trailing bold" type="button" data-kl-profile-save \$\{canSave\(\) \? "" : "disabled"\}>Save<\/button>/);
  assert.match(editor, /const canSave = \(\) => loaded && !blocked\(\) && rt != null;/);
  assert.match(editor, /if \(!canSave\(\)\) return;/, "save() keeps the gate");
  assert.match(editor, /syncSave\(\);\s*hydrateSocialImages\(body\)/, "the body's first draw sets it");
  assert.match(editor, /put\("\[data-kl-linktree-foot\]", linktreeFooter\(\)\);\s*syncSave\(\);/, "every live update sets it");
});

test("no Save Profile row under Links; the unchecked-links note is in Links' footer", () => {
  assert.doesNotMatch(editor, /saveHtml|data-kl-profile-save-wrap|"Save Profile"<|>\s*\$\{saving/);
  assert.match(editor, /const linktreeFooter = [\s\S]*?hasUncheckedLinks\(\)\s*\? footer\("Some links couldn't be checked from this device right now\./);
  assert.match(editor, /title: "Save Profile", confirmTitle: "Save Profile", doneTitle: "Profile saved"/, "the review sheet is unchanged");
  assert.match(read("../ui/kachat-market.css"), /\.kmkt-nav-button:disabled \{ opacity: \.35; cursor: default; \}/);
});

test("Usernames' search key is Done; Enter and a swipe let go of the keyboard", () => {
  assert.match(market, /<input type="search" enterkeyhint="done" data-kmkt-search/);
  assert.match(market, /marketEl\.addEventListener\("keydown", onMarketKeydown\);\s*marketEl\.addEventListener\("touchmove", onMarketTouchMove, \{ passive: true \}\);/);
  const fake = (matchesSearch) => {
    let blurred = 0, prevented = 0;
    const input = { closest: (s) => (s === "[data-kmkt-search]" && matchesSearch ? input : null), blur: () => { blurred += 1; } };
    return { input, count: () => ({ blurred, prevented }), event: (key) => ({ key, isComposing: false, target: input, preventDefault: () => { prevented += 1; } }) };
  };
  const src = market.slice(market.indexOf("function onMarketKeydown"), market.indexOf("/** A swipe on the screen"));
  const onKeydown = new Function("Element", `${src}; return onMarketKeydown;`)(Object);
  const f = fake(true);
  onKeydown(f.event("Enter"));
  assert.deepEqual(f.count(), { blurred: 1, prevented: 1 });
  onKeydown(f.event("a"));
  assert.deepEqual(f.count(), { blurred: 1, prevented: 1 }, "other keys type");
  const g = fake(false);
  onKeydown(g.event("Enter"));
  assert.deepEqual(g.count(), { blurred: 0, prevented: 0 }, "only the search field");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
