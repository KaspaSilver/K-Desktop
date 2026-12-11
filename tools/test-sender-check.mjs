// Show now, check later (K 1c54aa68 UnverifiedSenders, audits 2026-12-10-6 S1 and -7): an incoming 1:1 row from the last
// day is checked against its transaction's inputs and only ever tagged: "Checking sender…" until settled, nothing once
// proven, "Sender not verified" once settled unproven. Never a forged verdict, never a row removed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSenderCheck, SENDER_TAG } from "../ui/sender-check.js";

const store = new Map();
const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
let clock = 1_000_000_000_000;
let account = "kaspa:me";
const tx = (n) => n.toString(16).padStart(64, "0");
const rows = [
  { txid: tx(1), contact: "kaspa:alice", timeMs: clock - 60_000 },
  { txid: tx(2), contact: "kaspa:alice", timeMs: clock - 60_000 },
  { txid: tx(3), contact: "kaspa:bob", timeMs: clock - 60_000 },
  { txid: tx(4), contact: "kaspa:bob", timeMs: clock - 2 * 86_400_000 }, // too old: never tagged
];
const verdicts = { [tx(1)]: "proven", [tx(2)]: "forged", [tx(3)]: "unknown" };
const asked = [];
const changed = [];
const check = createSenderCheck({
  storage, account: () => account, rows: () => rows,
  prove: async ({ txId, expected }) => { asked.push([txId, expected]); return verdicts[txId]; },
  onChange: (txids) => changed.push(...txids), now: () => clock,
});

await check.pass();
assert.equal(check.tag(tx(1)), null, "proven: no tag");
assert.equal(check.tag(tx(2)), SENDER_TAG.notVerified, "a definite answer without the contact: not verified, never forged");
assert.equal(check.tag(tx(3)), SENDER_TAG.checking, "unknown: still checking");
assert.equal(check.tag(tx(4)), null, "older than a day: never checked");
assert.deepEqual(asked.map(([, e]) => e).sort(), ["kaspa:alice", "kaspa:alice", "kaspa:bob"], "checked against the chat's contact");
assert.ok(changed.includes(tx(1)) && changed.includes(tx(3)));

// unknown answers back off; the sixth settles it
for (let i = 0; i < 5; i += 1) { clock += 700_000; await check.pass(); }
assert.equal(check.tag(tx(3)), SENDER_TAG.notVerified, "six unknown answers: not verified");
const asksFor3 = asked.filter(([t]) => t === tx(3)).length;
assert.equal(asksFor3, 6);
clock += 700_000; await check.pass();
assert.equal(asked.filter(([t]) => t === tx(3)).length, 6, "settled: not asked again");

// a proven row is remembered across a reload: never "Checking sender…" again
const again = createSenderCheck({ storage, account: () => account, rows: () => rows, prove: async () => "unknown", now: () => clock });
await again.pass();
assert.equal(again.tag(tx(1)), null);
assert.equal(again.tag(tx(2)), SENDER_TAG.notVerified, "the settled tag kept");

// another account: its own book
account = "kaspa:other";
assert.equal(check.tag(tx(2)), null);

// a day later the tags go
account = "kaspa:me";
clock += 2 * 86_400_000;
assert.equal(check.tag(tx(2)), null);

// the chat tags the bubble and never removes a row
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
assert.match(app, /"Sender not verified" : "Checking sender…"/);
assert.match(app, /statusEl: deliveryIcon \|\| senderTagElement\(message\)/);
assert.match(app, /prove: \(\{ txId, expected \}\) => engine\.provenChainSender\(\{ txId, expected \}\)/);
assert.match(app, /storageKey: \(\) => accountScopedKey\(SENDER_CHECK_KEY\)/);
console.log("sender-check: ok");
