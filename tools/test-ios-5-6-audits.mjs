// K 5.6's audits of 2026-12-16 and 2026-12-17 (AUDIT_2026-12-16.md, AUDIT_2026-12-17.md, AUDIT_2026-12-17-2.md): the fixes
// that have a Desktop counterpart outside the vaults.
//   node tools/test-ios-5-6-audits.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.WebSocket = globalThis.WebSocket || class {};
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("../ui/app.js");
const { cancelScheduledEntry, KAPOSTS_SCHEDULED_CANCEL_GONE_OUT, KAPOSTS_SCHEDULED_CANCEL_UNREACHED } = await import("../engine/kaposts.js");
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }

await test("12-16 T11: a payment card names only the row's own other side, never a line a payer's memo ends in", () => {
  assert.match(app, /const side = \(outgoing \? \[message\?\.receiver, message\?\.receiverAddress\] : \[message\?\.sender, message\?\.senderAddress\]\)/);
  assert.match(app, /&& side\.includes\(words\[1\]\.toLowerCase\(\)\)\) \{/);
});

await test("12-16: a wallet-only account pays a request to a Chatting Address plainly, never as a chat message", () => {
  assert.match(app, /const asChatPayment = Boolean\(request\?\.toChattingAddress && sendKaspaRecipient && !walletOnlyActive\(\)/);
  assert.match(app, /if \(request\?\.toChattingAddress && !walletOnlyActive\(\) && request\.address\.toLowerCase\(\) === String\(destination/);
});

await test("12-17-2 H1: a slow send the network dropped lets its coins go before they lead the next pick", () => {
  const slow = read("../ui/slow-sends.js");
  assert.match(slow, /releaseSpentOutpoints\(keys\);\n\s+markUnknownOutcome\(keys, now\(\)\);/);
});

await test("12-17-2 M6: cancelling a scheduled post at its time asks whether it went out", async () => {
  const entry = { id: "a", status: "scheduled", onServer: true, spentOutpoints: [] };
  const base = () => ({
    id: "a", readEntries: () => [entry], inFlight: new Set(),
    cancelOnServer: async () => { const e = new Error("gone"); e.apiCode = "NOT_FOUND"; throw e; },
    remove: () => { removed = true; },
  });
  let removed = false, marked = false;
  assert.equal(await cancelScheduledEntry({ ...base(), hasGoneOut: async () => true, markSubmitted: () => { marked = true; } }), KAPOSTS_SCHEDULED_CANCEL_GONE_OUT);
  assert.equal(removed, false);
  assert.equal(marked, true);
  assert.equal(await cancelScheduledEntry({ ...base(), hasGoneOut: async () => null }), KAPOSTS_SCHEDULED_CANCEL_UNREACHED);
  assert.equal(removed, false);
  assert.equal(await cancelScheduledEntry({ ...base(), hasGoneOut: async () => false }), null);
  assert.equal(removed, true, "not gone out: cancelled");
});

console.log(`ios 5.6 audits: ${passed} passed`);
