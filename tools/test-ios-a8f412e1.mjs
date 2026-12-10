// K a8f412e1 (5.5.1 (7)): Explorer: a contract with no signature check (the invite pot: no key exists) stays
// Quantum Resistant when spent, read from the spend's signature script (owner, 2026-12-09). A script-hash input
// keeps its signature script; the contract (the script's last push) is read with pushes stepped over.
//
//   node tools/test-ios-a8f412e1.mjs
import assert from "node:assert/strict";
import { revealsKey, spendFrom, keyExposure, keyExposureTag, transactionFromIndexed } from "../engine/explorer.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const push = (bytes) => (bytes.length <= 0x4b ? [bytes.length, ...bytes] : bytes.length <= 0xff ? [0x4c, bytes.length, ...bytes] : [0x4d, bytes.length & 0xff, bytes.length >> 8, ...bytes]);
// A contract that checks a signature: <32-byte key> OP_CHECKSIG.
const keyed = [0x20, ...new Array(32).fill(0x11), 0xac];
// A contract with no signature check whose pushed data holds 0xac bytes: they must not read as opcodes.
const keyless = [0x20, ...new Array(32).fill(0xac), 0x87, 0x51, 0x4c, 3, 0xac, 0xad, 0xae, 0x75];
const QUANTUM = "kaspa:ppetz76c8a5dmjpcmjctz7gee564xq32nuuc5zt00847yuuj3u4runus40tnq";
const OTHER = "kaspa:qqmeaccount0000000000000000000000000000000000000000000000";
const spendTx = (script, from = QUANTUM) => ({ transaction_id: "ab".repeat(32), inputs: [{ index: 0, previous_outpoint_address: from, previous_outpoint_amount: 100, signature_script: script }], outputs: [{ index: 0, script_public_key_address: OTHER, amount: 90 }] });

await test("revealsKey reads the contract, the script's last push, with pushes stepped over", () => {
  assert.equal(revealsKey(hex([...push(new Array(65).fill(1)), ...push(keyed)])), true);
  assert.equal(revealsKey(hex([0x00, 0x51, ...push(keyless)])), false);
  assert.equal(revealsKey(hex(push(new Array(300).fill(0)).concat(push(keyless)))), false, "a long push (OP_PUSHDATA2) before it");
  for (const op of [0xa9, 0xab, 0xac, 0xad, 0xae, 0xaf]) assert.equal(revealsKey(hex(push([0x51, op]))), true, op.toString(16));
  assert.equal(revealsKey(""), null);
  assert.equal(revealsKey("zz"), null);
  assert.equal(revealsKey(hex([0x05, 1, 2])), null, "a push past the end");
  assert.equal(revealsKey(hex([0xac])), null, "a script that does more than push");
});

await test("a script-hash input keeps its signature script; a regular one doesn't", () => {
  const tx = transactionFromIndexed(spendTx(hex(push(keyless))));
  assert.equal(tx.inputs[0].signatureScript, hex(push(keyless)));
  const regular = transactionFromIndexed(spendTx("41" + "00".repeat(65), OTHER));
  assert.equal(regular.inputs[0].signatureScript, undefined);
});

await test("a spend whose contract checks no signature stays Quantum Resistant, kept for good", async () => {
  const mapped = (script) => [transactionFromIndexed(spendTx(script))];
  assert.equal(spendFrom(mapped(hex(push(keyless))), QUANTUM), "keyless");
  assert.equal(spendFrom(mapped(hex(push(keyed))), QUANTUM), "exposedBySpend");
  assert.equal(spendFrom(mapped("zz"), QUANTUM), "exposedBySpend", "unreadable: exposed, as before");
  assert.equal(spendFrom([], QUANTUM), null);
  const memory = new Map();
  let now = 0;
  assert.equal(await keyExposure({ address: QUANTUM, loaded: mapped(hex(push(keyless))), memory, now: () => now }), "keyless");
  now = 10 * 3_600_000;
  assert.equal(await keyExposure({ address: QUANTUM, nextPageBefore: 5, memory, now: () => now, fetchPage: () => assert.fail("remembered") }), "keyless");
  // found on a later page too
  assert.equal(await keyExposure({ address: QUANTUM, nextPageBefore: 5, memory: new Map(), fetchPage: async () => ({ transactions: mapped(hex(push(keyless))), next: null }) }), "keyless");
  assert.deepEqual(keyExposureTag("keyless"), keyExposureTag("hidden"));
  assert.equal(keyExposureTag("keyless").title, "Quantum Resistant");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
