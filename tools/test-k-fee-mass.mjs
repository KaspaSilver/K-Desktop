// Fees as K iPhone prices them (KaspaFeePolicy.minimumStandardFee): 100 sompi a gram of the heavier of compute and transient
// mass, never storage mass, which only has to fit under the standard limit (audit 2026-12-18: a 0.27 KAS output paid
// 0.037 KAS on Desktop against ~0.002 on K; a testnet node took K's fee).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
globalThis.WebSocket = globalThis.WebSocket || class {};
const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });
const T = await import("../engine/transactions.js");
const NET = "mainnet";
const key = new kaspa.PrivateKey("5a".padEnd(62, "0") + "4d");
const from = key.toAddress(NET).toString(), to = new kaspa.PrivateKey("5a".padEnd(62, "0") + "4e").toAddress(NET).toString();
const coin = (amount) => ({ address: from, outpoint: { transactionId: "a".repeat(64), index: 0 }, amount, scriptPublicKey: kaspa.payToAddressScript(from), blockDaaScore: 1n, isCoinbase: false });
const sdkFee = (tx) => BigInt(kaspa.calculateTransactionFee(NET, tx, 1));
const mass = (tx) => BigInt(kaspa.calculateTransactionMass(NET, tx, 1));
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

test("a small output pays K's fee, not its storage mass at 100 sompi a gram", () => {
  const tx = kaspa.createTransaction([coin(199_009_406_729n)], [{ address: to, amount: 27_049_646n }, { address: from, amount: 198_978_357_083n }], 0n);
  assert.ok(sdkFee(tx) > 3_000_000n, "the SDK prices the storage mass");
  assert.ok(T.floorFeeSompiFor(kaspa, tx) < 250_000n, "K: ~2,000 grams of compute mass");
  assert.ok(T.floorFeeSompiFor(kaspa, tx) >= mass(tx), "never under the network's own floor, a sompi a gram of everything");
});

test("a large output is unchanged; a payload weighs as the SDK weighs it", () => {
  const big = kaspa.createTransaction([coin(199_009_406_729n)], [{ address: to, amount: 100_000_000_000n }, { address: from, amount: 99_005_406_729n }], 0n);
  assert.equal(T.floorFeeSompiFor(kaspa, big), sdkFee(big));
  const withPayload = kaspa.createTransaction([coin(199_009_406_729n)], [{ address: from, amount: 199_000_000_000n }], 0n, new Uint8Array(150));
  assert.equal(T.floorFeeSompiFor(kaspa, withPayload), sdkFee(withPayload));
});

test("the estimate prices the fee mass, never the generator's storage-inclusive mass", () => {
  const src = readFileSync(join(repo, "engine/transactions.js"), "utf8");
  assert.match(src, /for \(const pending of result\.transactions \|\| \[\]\) massGrams \+= feeMassOfSdkTransaction\(pending\.transaction\);/);
  assert.match(src, /const massOf = \(tx\) => \{\n\s*try \{ return feeMassOfSdkTransaction\(tx\); \} catch \{ return 0n; \}/);
  const slow = readFileSync(join(repo, "engine/slow-sends.js"), "utf8");
  assert.match(slow, /const mass = floor \/ 100n > overall \? floor \/ 100n : overall;/);
});

console.log(`K fee mass: ${passed} passed`);
