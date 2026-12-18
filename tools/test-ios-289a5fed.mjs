// K 289a5fed (5.5.1): sending to yourself is allowed (audit 2026-11-27 had refused From = To), except a
// quantum-protected address paying itself, since the send puts its key on chain; gift request link cards, in chats and
// in posts, show the link symbol of Profile's Referral Link button.
//
//   node tools/test-ios-289a5fed.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isQuantumIndex, QUANTUM_INDEX_BASE } from "../engine/quantum.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), posts = read("ui/kaposts.js");
const fnSource = (name) => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = app.indexOf(") {", start) + 2;
  for (; i < app.length; i += 1) { if (app[i] === "{") depth += 1; else if (app[i] === "}" && (depth -= 1) === 0) break; }
  return app.slice(start, i + 1);
};
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

// sendKaspaQuantumPaysItself as it ships, against stand-ins
function paysItself({ index, from, to, compound = false, rule = null }) {
  // (not a Multi Send: K 5.6's several-address case is tools/test-ios-5-6-multi-send.mjs)
  return new Function("sendKaspaCompound", "sendKaspaRecipient", "sendKaspaRule", "sendKaspaSourceIndex", "isQuantumIndex", "sendKaspaSourceAddress", "sendKaspaIsMulti",
    `${fnSource("sendKaspaQuantumPaysItself")}; return sendKaspaQuantumPaysItself();`)(compound, to, rule, index, isQuantumIndex, () => from, () => false);
}

test("the Chatting Address paying itself is allowed", () => {
  assert.equal(paysItself({ index: null, from: "kaspa:qme", to: "kaspa:qme" }), false);
});
test("an ordinary spending address paying itself is allowed", () => {
  assert.equal(paysItself({ index: 3, from: "kaspa:qspend", to: "KASPA:QSPEND" }), false);
});
test("a quantum-protected address paying itself is refused", () => {
  assert.equal(paysItself({ index: QUANTUM_INDEX_BASE + 2, from: "kaspa:pquantum", to: " kaspa:pquantum " }), true);
});
test("a quantum-protected address paying anyone else is allowed", () => {
  assert.equal(paysItself({ index: QUANTUM_INDEX_BASE + 2, from: "kaspa:pquantum", to: "kaspa:qsomeone" }), false);
});
test("Review and the From step use it, and say why", () => {
  assert.match(fnSource("sendKaspaCanReview"), /&& !sendKaspaQuantumPaysItself\(\)/);
  assert.match(app, /canContinue: \(\) => \(sendKaspaOneList \? sendKaspaPicks\.length > 0 : sendKaspaSinglePicked && !\(sendKaspaPaysOwnVault\(\) && sendKaspaSourceIndex == null\)\) && !sendKaspaQuantumPaysItself\(\),/);
  assert.match(app, /data-send-kaspa-self-note hidden>A quantum-protected address can't pay itself: this send puts its key on chain\. Pick another one to send from\.<\/p>/);
  assert.doesNotMatch(app, /sendKaspaSendsToItself/);
});
test("gift request link cards show the Referral Link button's link symbol", () => {
  const symbol = posts.match(/const REFERRAL_LINK_SVG = '(<svg[^']+<\/svg>)';/)[1];
  assert.equal(app.match(/var GIFT_ASK_ICON = '(<svg[^']+<\/svg>)';/)[1], symbol);
  assert.match(app, /<span class="internal-link-icon gift-link-icon">\$\{GIFT_ASK_ICON\}<\/span>/);
  assert.match(app, /icons: \{ gift: GIFT_ICON, invite: INVITE_ICON, ask: GIFT_ASK_ICON \},/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
