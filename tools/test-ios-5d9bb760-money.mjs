// node tools/test-ios-5d9bb760-money.mjs - K 5d9bb760 (audit 2026-12-01), the money fixes for sends
// and quantum-safe addresses that Desktop shares:
// - M1: a KAS send whose outcome is unknown remembers its coins (markUnknownOutcome), and every
//   hot-wallet pick leads with that coin, so a resend conflicts with the first and at most one lands.
// - M2: a hot-wallet quantum-safe source spends every coin, up to the input cap (the Review names any
//   left behind, Coin Control is hidden); change, a send to itself and Compound go to a fresh
//   quantum-safe slot.
// - L1: a spending send refuses an address that changed under it (expectedAddress).
// - L2: a fresh quantum slot is checked again after the probe's await, and Manage Addresses' new
//   address is picked in line with the change picks and payment requests.
// - L3: Cold Storage files a spent quantum address under the account the send started on.
// Offline only: the RPC is an in-memory UTXO set that records what would be submitted, the coins are
// fake, and nothing leaves the machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { deriveSpendingWallet } from "../engine/wallet.js";
import { QUANTUM_INDEX_BASE, QUANTUM_CHANGE_UNAVAILABLE } from "../engine/quantum.js";
import {
  sendKaspa, sendMaxKaspa, sweepAllToSelf, estimateMaxSend, estimateOnchainFeeDetail, estimateSendFeeDetail,
  submitConfirmingAcceptance, markUnknownOutcome, unknownOutcomeLead, leadingWith, clearUnknownOutcomeCoins,
  clearJustSpentOutpoints, maxSendEntries, quantumSourceEntries, quantumCoinsLeftBehind, isQuantumSourceEntries,
  planQuantumSourceSend, checkFeeAgainstReview, SEND_OUTCOME_UNKNOWN, JUST_SPENT_HOLD_MS, MAX_SEND_INPUT_LIMIT,
  QUANTUM_MAX_FOLDED_CHANGE_SOMPI, QUANTUM_SMALL_CHANGE_MESSAGE, QUANTUM_SELF_SEND_MESSAGE,
} from "../engine/transactions.js";
import { KaspaEngine, SPENDING_ADDRESS_CHANGED } from "../engine/index.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const app = read("ui/app.js");
const cold = read("ui/coldstorage.js");
const engineTx = read("engine/transactions.js");

const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });

let failed = 0;
async function test(name, fn) {
  clearUnknownOutcomeCoins();
  clearJustSpentOutpoints();
  try { await fn(); console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); }
}

const KAS = 100_000_000n;
// Public all-zero-entropy 24-word BIP39 test mnemonic - not a real wallet.
const WORDS = [...Array(23).fill("abandon"), "art"].join(" ");
const legacy = deriveSpendingWallet(kaspa, WORDS, 1);
const dest = deriveSpendingWallet(kaspa, WORDS, 0).address;
const quantum = deriveSpendingWallet(kaspa, WORDS, QUANTUM_INDEX_BASE + 1);
const freshSlot = deriveSpendingWallet(kaspa, WORDS, QUANTUM_INDEX_BASE + 2);

let txCounter = 0;
function coin(address, amountSompi) {
  txCounter += 1;
  return {
    address,
    outpoint: { transactionId: (0x5d9b000 + txCounter).toString(16).padStart(64, "0"), index: txCounter % 3 },
    amount: amountSompi,
    scriptPublicKey: kaspa.payToAddressScript(address),
    blockDaaScore: 1000n,
    isCoinbase: false,
  };
}
const keyOf = (entry) => `${entry.outpoint.transactionId}:${entry.outpoint.index}`;
function stubRpc() {
  const rpc = {
    utxos: new Map(),
    submitted: [],
    async getUtxosByAddresses(addresses) {
      const list = (Array.isArray(addresses) ? addresses : addresses?.addresses || []).map(String);
      return { entries: list.flatMap((a) => rpc.utxos.get(a) || []) };
    },
    async submitTransaction({ transaction }) {
      rpc.submitted.push(transaction);
      return { transactionId: transaction.id };
    },
    async getMempoolEntry() { return { mempoolEntry: {} }; },
  };
  return rpc;
}
// The generator's PendingTransaction.submit only takes a real RpcClient: route it to the stub.
kaspa.PendingTransaction.prototype.submit = async function submitToStub(rpc) {
  return (await rpc.submitTransaction({ transaction: this.transaction })).transactionId;
};
const scriptOf = (spk) => String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
const spentKeys = (tx) => [...tx.inputs].map((input) => `${input.previousOutpoint.transactionId}:${input.previousOutpoint.index}`);
const feeOf = (tx) => [...tx.inputs].reduce((s, i) => s + BigInt(i.utxo.amount), 0n) - [...tx.outputs].reduce((s, o) => s + BigInt(o.value), 0n);

// --- M1: unknown outcomes ------------------------------------------------------------------------

await test("M1: a submit whose answer is lost remembers its coins; a refusal doesn't", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    const spends = ["aa".repeat(32) + ":0", "bb".repeat(32) + ":1"];
    await assert.rejects(
      submitConfirmingAcceptance({ rpc: { getMempoolEntry: async () => { throw new Error("not found"); } }, submit: async () => { throw new Error("Transaction broadcast timed out after 15 seconds."); }, txid: "ab".repeat(32), spends, lostAnswerWaitMs: 1 }),
      (error) => error.code === SEND_OUTCOME_UNKNOWN,
    );
    const entries = spends.map((key, i) => ({ outpoint: { transactionId: key.split(":")[0], index: Number(key.split(":")[1]) }, amount: BigInt(i + 1) * KAS }));
    assert.equal(unknownOutcomeLead(entries), spends[1], "the largest remembered coin leads");
    clearUnknownOutcomeCoins();
    await assert.rejects(
      submitConfirmingAcceptance({ rpc: { getMempoolEntry: async () => { throw new Error("not found"); } }, submit: async () => { throw new Error("transaction rejected: fee too low"); }, txid: "cd".repeat(32), spends }),
      (error) => error.code !== SEND_OUTCOME_UNKNOWN,
    );
    assert.equal(unknownOutcomeLead(entries), null, "a node's verdict remembers nothing");
  } finally { globalThis.fetch = saved; }
});

await test("M1: remembered for a day (K 1c54aa68, saved across a reload), then forgotten", () => {
  const entry = coin(legacy.address, KAS);
  const DAY = 24 * 60 * 60 * 1000;
  markUnknownOutcome([keyOf(entry)], 1_000);
  assert.equal(unknownOutcomeLead([entry], 1_000 + JUST_SPENT_HOLD_MS), keyOf(entry), "past the old 10-minute hold");
  assert.equal(unknownOutcomeLead([entry], 1_000 + DAY - 1), keyOf(entry));
  assert.equal(unknownOutcomeLead([entry], 1_000 + DAY), null);
  const a = coin(legacy.address, KAS); const b = coin(legacy.address, 2n * KAS); const c = coin(legacy.address, 3n * KAS);
  assert.deepEqual(leadingWith(keyOf(c), [a, b, c]).map(keyOf), [c, a, b].map(keyOf), "moved to the front, order otherwise kept");
  assert.deepEqual(leadingWith(null, [a, b]).map(keyOf), [a, b].map(keyOf));
});

await test("M1: a plain send leads with the unknown-outcome coin, not the coin that arrived since", async () => {
  // The earlier send spent the 50 KAS coin and got no answer; a 10 KAS coin is the smallest, which
  // the generator would take first on its own.
  const rpc = stubRpc();
  const earlier = coin(legacy.address, 50n * KAS);
  const small = coin(legacy.address, 10n * KAS);
  rpc.utxos.set(legacy.address, [small, earlier]);
  markUnknownOutcome([keyOf(earlier)]);
  await sendKaspa({ kaspa, rpc, privateKey: legacy.privateKey, sourceAddress: legacy.address, destinationAddress: dest, amountKas: "5", changeAddress: legacy.address });
  assert.equal(spentKeys(rpc.submitted[0])[0], keyOf(earlier), "the resend spends the first send's coin, so at most one lands");
  // and without the mark the send takes the fewest coins, largest first (K selectUtxosForPayment): the 50 KAS one alone
  clearUnknownOutcomeCoins();
  clearJustSpentOutpoints();
  const rpc2 = stubRpc();
  rpc2.utxos.set(legacy.address, [small, earlier]);
  await sendKaspa({ kaspa, rpc: rpc2, privateKey: legacy.privateKey, sourceAddress: legacy.address, destinationAddress: dest, amountKas: "5", changeAddress: legacy.address });
  assert.deepEqual(spentKeys(rpc2.submitted[0]), [keyOf(earlier)]);
});

await test("M1: a message to self leads with it too", async () => {
  const rpc = stubRpc();
  const earlier = coin(legacy.address, 2n * KAS);
  const big = coin(legacy.address, 40n * KAS);
  rpc.utxos.set(legacy.address, [big, earlier]);
  markUnknownOutcome([keyOf(earlier)]);
  await sendKaspa({ kaspa, rpc, privateKey: legacy.privateKey, sourceAddress: legacy.address, destinationAddress: legacy.address, amountKas: "0.2", payload: new Uint8Array(40) });
  assert.equal(spentKeys(rpc.submitted[0])[0], keyOf(earlier));
});

await test("M1: Max over more coins than one transaction keeps the unknown-outcome coin among them", () => {
  const coins = Array.from({ length: MAX_SEND_INPUT_LIMIT + 5 }, (_, i) => coin(legacy.address, BigInt(i + 10) * KAS));
  const smallest = coins[0];
  assert.ok(!maxSendEntries(coins).map(keyOf).includes(keyOf(smallest)), "unmarked, the smallest is left out");
  markUnknownOutcome([keyOf(smallest)]);
  const picked = maxSendEntries(coins).map(keyOf);
  assert.equal(picked.length, MAX_SEND_INPUT_LIMIT);
  assert.ok(picked.includes(keyOf(smallest)), "marked, it is spent");
});

await test("M1: the pick reads the engine's own marks (source)", () => {
  assert.match(engineTx, /if \(error\?\.code === SEND_OUTCOME_UNKNOWN\) \{ releaseHeld\(held\); if \(marksUnknownOutcome\) markUnknownOutcome\(spends\); \}/);
  assert.match(engineTx, /entries = ledByUnknownOutcome\(entries\.sort\(bySompiDesc\)\);/);
  assert.match(engineTx, /const sorted = ledByUnknownOutcome\(\[\.\.\.entries\]\.sort\(bySompiDesc\)\);/);
});

// --- M2: quantum-safe sources spend every coin --------------------------------------------------

await test("M2: a quantum source spends every coin, change to the fresh slot", async () => {
  // 2 x 10 KAS and a send of 5: the second coin used to stay behind the key the spend reveals.
  const rpc = stubRpc();
  const coins = [coin(quantum.address, 10n * KAS), coin(quantum.address, 10n * KAS)];
  rpc.utxos.set(quantum.address, coins);
  const sent = await sendKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "5", changeAddress: freshSlot.address, redeemScript: quantum.redeemScript });
  const tx = rpc.submitted[0];
  assert.equal([...tx.inputs].length, 2, "both coins");
  const outputs = [...tx.outputs];
  assert.equal(BigInt(outputs[0].value), 5n * KAS);
  assert.equal(scriptOf(outputs[1].scriptPublicKey), scriptOf(kaspa.payToAddressScript(freshSlot.address)), "change on the fresh quantum slot");
  assert.equal(sent.changeLanded, true);
  assert.ok([...tx.inputs].every((input) => input.signatureScript.length / 2 === 101), "KIP-22 signature scripts");
});

await test("M2: coin control has no say on a quantum source", async () => {
  const rpc = stubRpc();
  const coins = [coin(quantum.address, 10n * KAS), coin(quantum.address, 7n * KAS), coin(quantum.address, 3n * KAS)];
  rpc.utxos.set(quantum.address, coins);
  await sendKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "1", selectedOutpoints: [keyOf(coins[0])], changeAddress: freshSlot.address, redeemScript: quantum.redeemScript });
  assert.equal([...rpc.submitted[0].inputs].length, 3);
});

await test("M2: past the input cap the largest go, and the estimate counts the rest", async () => {
  const rpc = stubRpc();
  const coins = Array.from({ length: MAX_SEND_INPUT_LIMIT + 3 }, (_, i) => coin(quantum.address, KAS + BigInt(i)));
  rpc.utxos.set(quantum.address, coins);
  assert.equal(quantumCoinsLeftBehind(coins), 3);
  assert.equal(quantumSourceEntries(coins).length, MAX_SEND_INPUT_LIMIT);
  assert.ok(isQuantumSourceEntries(coins) && !isQuantumSourceEntries([coin(legacy.address, KAS)]));
  const detail = await estimateSendFeeDetail({ kaspa, rpc, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "2", quantumChange: true });
  assert.equal(detail.coinsLeftBehind, 3, "the Review names the coins left behind");
  const legacyRpc = stubRpc();
  legacyRpc.utxos.set(legacy.address, [coin(legacy.address, 10n * KAS)]);
  assert.equal((await estimateSendFeeDetail({ kaspa, rpc: legacyRpc, sourceAddress: legacy.address, destinationAddress: dest, amountKas: "2" })).coinsLeftBehind, 0);
  await sendKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "2", changeAddress: freshSlot.address, redeemScript: quantum.redeemScript });
  assert.equal([...rpc.submitted[0].inputs].length, MAX_SEND_INPUT_LIMIT);
  // an unknown-outcome coin leads even when it is among the smallest
  clearUnknownOutcomeCoins();
  markUnknownOutcome([keyOf(coins[0])]);
  assert.equal(keyOf(quantumSourceEntries(coins)[0]), keyOf(coins[0]));
});

await test("M2: the Review's fee is the fee the send pays", async () => {
  const rpc = stubRpc();
  rpc.utxos.set(quantum.address, [coin(quantum.address, 10n * KAS), coin(quantum.address, 4n * KAS), coin(quantum.address, KAS)]);
  const detail = await estimateSendFeeDetail({ kaspa, rpc, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "6", quantumChange: true });
  await sendKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "6", changeAddress: freshSlot.address, redeemScript: quantum.redeemScript, expectedFeeSompi: detail.policyFeeSompi });
  const paid = feeOf(rpc.submitted[0]);
  assert.equal(paid, detail.sdkFeeSompi, "estimate and send price the same plan");
  assert.doesNotThrow(() => checkFeeAgainstReview(paid, detail.policyFeeSompi));
});

await test("M2: change too small to stand is folded into the fee, up to 0.1 KAS; more is refused", () => {
  const coins = [coin(quantum.address, 10n * KAS)];
  const exact = planQuantumSourceSend({ kaspa, entries: coins, destinationAddress: dest, amountSompi: 10n * KAS - 5_000_000n, changeAddress: freshSlot.address });
  assert.equal(exact.outputs.length, 1, "no change output");
  assert.ok(exact.foldedChangeSompi > 0n && exact.foldedChangeSompi <= QUANTUM_MAX_FOLDED_CHANGE_SOMPI);
  assert.equal(exact.feeSompi, 5_000_000n, "inputs - outputs");
  assert.match(engineTx, /if \(folded > QUANTUM_MAX_FOLDED_CHANGE_SOMPI\) throw new Error\(QUANTUM_SMALL_CHANGE_MESSAGE\);/, "a bigger remainder is refused");
  assert.ok(QUANTUM_SMALL_CHANGE_MESSAGE.length > 0);
  const kept = planQuantumSourceSend({ kaspa, entries: coins, destinationAddress: dest, amountSompi: 5n * KAS, changeAddress: freshSlot.address });
  assert.equal(kept.outputs.length, 2);
  assert.equal(kept.foldedChangeSompi, 0n);
  assert.equal(kept.feeSompi, kept.floorFeeSompi, "with change, exactly the floor");
  assert.throws(() => planQuantumSourceSend({ kaspa, entries: coins, destinationAddress: dest, amountSompi: 11n * KAS, changeAddress: freshSlot.address }), /Insufficient/);
});

await test("M2: nothing goes back onto the revealed key", async () => {
  const rpc = stubRpc();
  rpc.utxos.set(quantum.address, [coin(quantum.address, 10n * KAS), coin(quantum.address, 10n * KAS)]);
  await assert.rejects(sendKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: dest, amountKas: "5", redeemScript: quantum.redeemScript }),
    (error) => error.message === QUANTUM_CHANGE_UNAVAILABLE, "change with no fresh slot");
  await assert.rejects(sendKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: quantum.address, amountKas: "5", changeAddress: freshSlot.address, redeemScript: quantum.redeemScript }),
    (error) => error.message === QUANTUM_SELF_SEND_MESSAGE, "a send to itself");
  await assert.rejects(sendMaxKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: quantum.address, redeemScript: quantum.redeemScript }),
    (error) => error.message === QUANTUM_SELF_SEND_MESSAGE, "a Max to itself");
  assert.equal(rpc.submitted.length, 0);
});

await test("M2: Max from a quantum source is every coin, whatever was picked", async () => {
  const rpc = stubRpc();
  const coins = [coin(quantum.address, 3n * KAS), coin(quantum.address, 2n * KAS), coin(quantum.address, KAS)];
  rpc.utxos.set(quantum.address, coins);
  const est = await estimateMaxSend({ kaspa, rpc, sourceAddress: quantum.address, destinationAddress: dest, selectedOutpoints: [keyOf(coins[0])] });
  assert.equal(est.inputCount, 3);
  assert.equal(est.coinsLeftBehind, 0);
  const sent = await sendMaxKaspa({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: dest, selectedOutpoints: [keyOf(coins[0])], redeemScript: quantum.redeemScript, expectedAmountSompi: est.amountSompi, expectedOutpoints: est.outpoints });
  assert.equal([...rpc.submitted[0].inputs].length, 3);
  assert.equal(sent.amountSompi, est.amountSompi);
});

await test("M2: Compound of a quantum source moves every coin to the fresh slot", async () => {
  const rpc = stubRpc();
  const coins = [coin(quantum.address, 3n * KAS), coin(quantum.address, 2n * KAS)];
  rpc.utxos.set(quantum.address, coins);
  await sweepAllToSelf({ kaspa, rpc, privateKey: quantum.privateKey, sourceAddress: quantum.address, destinationAddress: freshSlot.address, selectedOutpoints: [keyOf(coins[0])], redeemScript: quantum.redeemScript });
  const tx = rpc.submitted[0];
  assert.equal([...tx.inputs].length, 2, "coin control has no say");
  assert.equal([...tx.outputs].length, 1);
  assert.equal(scriptOf([...tx.outputs][0].scriptPublicKey), scriptOf(kaspa.payToAddressScript(freshSlot.address)));
  // a legacy compound still consolidates in place, with its pick
  const rpc2 = stubRpc();
  const legacyCoins = [coin(legacy.address, 3n * KAS), coin(legacy.address, 2n * KAS), coin(legacy.address, KAS)];
  rpc2.utxos.set(legacy.address, legacyCoins);
  await sweepAllToSelf({ kaspa, rpc: rpc2, privateKey: legacy.privateKey, sourceAddress: legacy.address, selectedOutpoints: [keyOf(legacyCoins[0]), keyOf(legacyCoins[1])] });
  assert.equal([...rpc2.submitted[0].inputs].length, 2);
  assert.equal(scriptOf([...rpc2.submitted[0].outputs][0].scriptPublicKey), scriptOf(kaspa.payToAddressScript(legacy.address)));
});

await test("M2: the engine refuses a quantum Compound with nowhere fresh to go (source)", () => {
  const compound = String(KaspaEngine.prototype.compoundSpending);
  assert.match(compound, /spending\.quantum && \(!destinationAddress/);
  assert.match(compound, /throw new Error\(QUANTUM_CHANGE_UNAVAILABLE\)/);
  assert.match(compound, /destinationAddress,\n/);
});

await test("M2: the app sends a quantum Compound and a send to itself to a fresh slot (source)", () => {
  assert.match(app, /if \(sendKaspaSourceIndex != null && isQuantumIndex\(sendKaspaSourceIndex\)\) \{\n\s+return compoundQuantumSpending\(/);
  assert.match(app, /async function compoundQuantumSpending\(\{ index, totalFeeKas = null, feeMultiplier = 1, expectedAddress = null \}\) \{\n\s+const account = spendingSendAccount\(\);\n\s+const fresh = await verifiedFreshQuantumSlot\(account\);\n\s+if \(!fresh\?\.address\) throw new Error\(QUANTUM_CHANGE_UNAVAILABLE\);/);
  assert.match(app, /destinationAddress: fresh\.address, expectedAddress,/);
  assert.match(app, /if \(selfSend && isQuantumIndex\(index\)\) \{\n\s+const slot = await verifiedFreshQuantumSlot\(account\);\n\s+if \(!slot\) throw new Error\(QUANTUM_CHANGE_UNAVAILABLE\);\n\s+return \{ \.\.\.slot, selfSend: true \};/);
  // since K 46bde0ad through the send's change plan (spendingChangePlan selfSendTo)
  assert.match(app, /selfSendTo = slot\?\.selfSend \? slot\.address : null;/);
  assert.match(app, /destinationAddress: plan\.selfSendTo \|\| destination,/);
});

await test("M2: Coin Control is hidden and the Review names coins left behind (source)", () => {
  assert.match(app, /if \(sendKaspaCoinToggle\) sendKaspaCoinToggle\.hidden = sendKaspaSourceIsQuantum\(\) \|\| sendKaspaIsMulti\(\);/);
  assert.match(app, /sendKaspaCoinsLeftBehind = leftBehind;/);
  assert.match(app, /sendKaspaCoinsLeftBehind = Number\(plan\.coinsLeftBehind\) \|\| 0;/);
  assert.match(app, /stay behind the key this send puts on chain\. Send them on in another transaction right after\./);
  assert.match(app, /Compounding puts this address's key on chain, so its coins move to a new quantum-safe address of this account\./);
  assert.match(app, /data-send-kaspa-quantum-note/);
  // the chat payment and tip sheets refuse a pick on a quantum source
  assert.match(app, /if \(tip\.fundingIndex != null && isQuantumIndex\(tip\.fundingIndex\)\) \{ showCopyToast\(QUANTUM_SPENDS_EVERY_COIN\); return; \}/);
  assert.match(app, /if \(paymentSourceIndex != null && isQuantumIndex\(paymentSourceIndex\)\) \{ showCopyToast\(QUANTUM_SPENDS_EVERY_COIN\); return; \}/);
});

// --- L1: the address the screen showed --------------------------------------------------------------

await test("L1: a spending send refuses an index that now derives to another address", () => {
  for (const call of ["sendFromSpending", "sendMaxFromSpending", "compoundSpending"]) {
    const source = String(KaspaEngine.prototype[call]);
    assert.match(source, /expectedAddress = null/, `${call} takes expectedAddress`);
    assert.match(source, /requireSpendingAddress\(spending, expectedAddress\);/, `${call} checks it before anything is built`);
  }
  assert.equal(SPENDING_ADDRESS_CHANGED, "This address isn't part of the account you're signed in to.");
  assert.match(app, /const expectedAddress = deriveSpendingAddressAt\(sourceIndex\);/);
  assert.match(app, /expectedAddress: deriveSpendingAddressAt\(sendKaspaSourceIndex\), \/\/ K 5d9bb760 L1/);
});

// --- L2: fresh quantum slots are checked again after the await ----------------------------------

await test("L2: the probe's slot is checked again once it answers, and Generate is in line", () => {
  assert.match(app, /async function freshQuantumSlotFor\(account\) \{/);
  assert.match(app, /if \(!Number\.isInteger\(slot\?\.index\) \|\| chainLocalIndex\(slot\.index\) > bound\(\)\) return slot;\n\s+atLeast = chainLocalIndex\(slot\.index\);/);
  assert.match(app, /readQMaxIndex: \(\) => Math\.max\(bound\(\), atLeast\),/);
  assert.match(app, /readyIndex = await takeFreshQuantumSlotInLine\(account\);/);
  assert.match(app, /function takeFreshQuantumSlotInLine\(account\) \{\n\s+const owner = account\.owner;\n\s+const pick = changeSlotPicks\.then\(/);
});

// --- L3: Cold Storage's spent mark has its owner -------------------------------------------------

await test("L3: Cold Storage files the spent mark under the account the send started on", () => {
  const broadcast = cold.slice(cold.indexOf("async function sendBroadcast()"));
  assert.ok(broadcast.indexOf("const owner = deps.engine?.address || undefined;") < broadcast.indexOf("await broadcastSigned("), "taken before the await");
  assert.match(broadcast, /markQuantumAddress\("spent", flow\.fromAddress, owner\);/);
  assert.match(broadcast, /markQuantumAddress\("used", flow\.isCompound \? flow\.reservedChange : flow\.unsigned\.changeAddress, owner\);/);
  assert.match(cold, /localStorage\.setItem\(deps\.accountScopedKey\(COLD_QUANTUM_MARKS_KEY, owner\)/);
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("ios-5d9bb760-money: ok");
