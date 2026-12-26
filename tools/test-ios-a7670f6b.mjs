// The Setup Guide opens on Choose Your Language (K a7670f6b), and since K f4e704f4 has only that and the currency.
//
//   node tools/test-ios-a7670f6b.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../ui/setup-guide.css", import.meta.url), "utf8");
const steps = app.slice(app.indexOf("const SETUP_STEPS = ["), app.indexOf("];", app.indexOf("const SETUP_STEPS = [")));

test("the guide's steps: Language and Currency, then straight into K (K f4e704f4)", () => {
  assert.deepEqual([...steps.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]),
    ["Choose Your Language", "Choose Your Currency"]);
  assert.doesNotMatch(app, /title: "Welcome to K"|title: "How Your Address Works"|"addresses-more"|title: "Paying for Messages"|title: "What Others Can See"/);
  assert.doesNotMatch(app, /SETUP_ICONS\.(wave|lockShield)/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
