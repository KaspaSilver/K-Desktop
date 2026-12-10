// K a7670f6b (5.5.1 (11), owner 2026-12-10): the Setup Guide opens on Choose Your Language (no Welcome to K step), has
// no How Your Address Works step, and the fee step's last card shows the Kaspa logo in its badge's place.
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

test("the guide's steps: Language, Currency, How K Uses Kaspa, Your Chatting Address, Share", () => {
  assert.deepEqual([...steps.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]),
    ["Choose Your Language", "Choose Your Currency", "How K Uses Kaspa", "Your Chatting Address", "Share Your Chatting Address"]);
  assert.doesNotMatch(app, /title: "Welcome to K"|title: "How Your Address Works"|"addresses-more"|title: "Paying for Messages"|title: "What Others Can See"/);
  assert.doesNotMatch(app, /SETUP_ICONS\.(wave|lockShield)/);
});

test("the fee step's last card shows the Kaspa logo, no teal badge behind it", () => {
  assert.match(app, /\{ icon: SETUP_ICONS\.bolt, logo: kaspaLogoUrl, title: "A Little Goes a Long Way",/);
  assert.match(app, /\$\{logo \? `<img src="\$\{escapeHtml\(logo\)\}" alt="" \/>` : icon\}/);
  assert.match(css, /\.setup-guide-modal \.setup-guide-card > \.setup-address-icon\.logo \{ background: none; \}/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
