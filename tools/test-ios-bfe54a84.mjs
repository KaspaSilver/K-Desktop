// K bfe54a84 (5.5.1 (7)): the Shared Pot panel offers View in Explorer, the pot's address in the chosen explorer,
// then OK (owner, 2026-12-09). Its note is K's whole note.
//
//   node tools/test-ios-bfe54a84.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const screens = read("ui/invite-screens.js"), app = read("ui/app.js");
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

test("View in Explorer, then OK, opening the pot's address", () => {
  assert.match(screens, /const url = address \? deps\.explorerAddressUrl\?\.\(address\) : null;/);
  assert.match(screens, /choices: \[\.\.\.\(url \? \[\{ id: "explorer", title: "View in Explorer", icon: ICONS\.globe \}\] : \[\]\), \{ id: "ok", title: "OK", icon: ICONS\.check \}\]/);
  assert.match(screens, /if \(answer === "explorer" && url\) window\.open\(url, "_blank", "noopener,noreferrer"\);/);
  assert.match(app, /initInviteScreens\(\{\n    manager: inviteManager, account: \(\) => engine\.address \|\| null, explorerTxUrl, explorerAddressUrl,/);
});

test("the note is K's", () => {
  assert.ok(screens.includes("Every invite comes out of it. Anyone can add to it, and the network lets nothing out of it but invites: one a week for each username, up to 5 saved. An invite nobody opens in 30 days goes back. Renewing, listing or moving a username starts its count over."));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
