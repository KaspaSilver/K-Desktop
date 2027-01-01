// The Setup Guide opens on Choose Your Language (K a7670f6b), and since K f4e704f4 has only that and the currency.
//
//   node tools/test-ios-a7670f6b.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");

test("no Welcome Guide since K 6a7f2fe9 (owner, 2026-12-30): a new account goes straight into K", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(app, /SETUP_STEPS|SETUP_ICONS|setupGuideModal/);
  assert.doesNotMatch(html, /setup-guide|data-help-welcome|Welcome Guide/);
  assert.ok(!existsSync(new URL("../ui/setup-guide.css", import.meta.url)));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
