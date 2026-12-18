// A payment the Kaspa WASM generator refuses for its change (owner 2026-12-10: Send a Gift of 0.2 KAS
// failed with "Storage mass exceeds maximum"). Desktop hands the generator its coins smallest first, and
// the generator stops at the first that covers the send: a 0.3 KAS coin leaves 0.1 KAS of change, over
// the KIP-9 storage-mass limit, and it refuses without trying the 9 KAS coin beside it. The coins are
// then picked as K iPhone picks them (KaChatTransactionBuilder.selectUtxosForPayment): largest first,
// change kept whenever it fits, change too small to stand folded into the fee only when no coin keeps it.
// Offline only: fake coins, an in-memory RPC that records what would be submitted.
//
//   node tools/test-payment-storage-mass.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { sendKaspa, clearJustSpentOutpoints, planStorageSafeSend, fitsStorageMassOf, estimateOnchainFeeDetail, isStorageMassRefusal, SMALL_SEND_MASS_MESSAGE } from "../engine/transactions.js";
import { NETWORK_ID } from "../engine/utils.js";

const here = dirname(fileURLToPath(import.meta.url));
const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(here, "..", "kaspa/kaspa_bg.wasm")) });

const KAS = 100_000_000n;
const key = new kaspa.PrivateKey("1".repeat(64));
const me = key.toKeypair().toAddress("mainnet").toString();
const friend = new kaspa.PrivateKey("2".repeat(64)).toKeypair().toAddress("mainnet").toString();
let n = 0;
const coin = (sompi) => ({
  address: me,
  outpoint: { transactionId: (0xdef000 + ++n).toString(16).padStart(64, "0"), index: 0 },
  amount: sompi, scriptPublicKey: kaspa.payToAddressScript(me), blockDaaScore: 1000n, isCoinbase: false,
});
function stubRpc(coins) {
  const rpc = {
    submitted: [],
    async getUtxosByAddresses() { clearJustSpentOutpoints(); return { entries: coins }; },
    async submitTransaction({ transaction }) { rpc.submitted.push(transaction); return { transactionId: transaction.id }; },
  };
  return rpc;
}
kaspa.PendingTransaction.prototype.submit = async function submitToStub(rpc) {
  return (await rpc.submitTransaction({ transaction: this.transaction })).transactionId;
};
const payload = new Uint8Array(180).fill(7);
const value = (out) => BigInt(out.value ?? out.amount);
const inputsOf = (coins, tx) => tx.inputs.map((input) => coins.find((c) => c.outpoint.transactionId === input.previousOutpoint.transactionId)?.amount ?? 0n);
const pay = (rpc, extra = {}) => sendKaspa({
  kaspa, rpc, privateKey: key.toString(), sourceAddress: me, destinationAddress: friend,
  amountKas: "0.2", payload, exactAmount: true, log: () => {}, ...extra,
});

// The SDK on its own: smallest first, it refuses (if an SDK update stops refusing, this says so).
{
  const coins = [coin(30_000_000n), coin(9n * KAS)];
  await assert.rejects(kaspa.createTransactions({ entries: coins, outputs: [{ address: friend, amount: 20_000_000n }], priorityFee: 0n, changeAddress: me, networkId: NETWORK_ID, payload }),
    (error) => isStorageMassRefusal(error));
}

// 1. The reported shape: a 0.3 KAS coin beside a 9 KAS coin. The payment goes, the 9 KAS coin pays it, change kept.
{
  const coins = [coin(30_000_000n), coin(9n * KAS)];
  const rpc = stubRpc(coins);
  const sent = await pay(rpc);
  assert.equal(rpc.submitted.length, 1);
  assert.equal(sent.txids.length, 1);
  const tx = rpc.submitted[0];
  const ins = inputsOf(coins, tx);
  assert.deepEqual(ins, [9n * KAS], "the biggest coin");
  const outs = tx.outputs.map(value);
  assert.equal(outs[0], 20_000_000n, "exactly what was asked");
  assert.equal(outs.length, 2, "with change");
  assert.ok(fitsStorageMassOf(ins, outs));
  const fee = ins[0] - outs[0] - outs[1];
  assert.ok(fee > 0n && fee < KAS / 100n, `a network fee only (${fee})`);
  assert.equal(BigInt(sent.result.summary.fees), fee);
}

// 2. The Review prices the same plan: what it shows is what the send pays, and the send isn't refused for its fee.
{
  const coins = [coin(30_000_000n), coin(9n * KAS)];
  const rpc = stubRpc(coins);
  const detail = await estimateOnchainFeeDetail({ kaspa, rpc, sourceAddress: me, destinationAddress: friend, amountKas: "0.2", payloadBytes: payload.length });
  assert.ok(detail && detail.feeSompi > 0n);
  assert.equal(detail.foldedChangeSompi ?? 0n, 0n);
  const sent = await pay(stubRpc(coins), { expectedFeeSompi: detail.feeSompi });
  assert.equal(BigInt(sent.result.summary.fees), detail.feeSompi);
}

// 3. The biggest coin a hair over the send: a second coin keeps the change rather than folding it (0.2051 + 0.205
//    for 0.2).
{
  const coins = [coin(20_500_000n), coin(20_510_000n)];
  const plan = planStorageSafeSend({ kaspa, entries: coins, to: friend, amountSompi: 20_000_000n, changeAddress: me, payload });
  assert.equal(plan.entries.length, 2);
  assert.equal(plan.outputs.length, 2);
  assert.equal(plan.foldedSompi, 0n);
  assert.ok(fitsStorageMassOf(plan.entries.map((c) => c.amount), plan.outputs.map((o) => o.amount)));
}

// 4. One coin a little over the send: the leftover can't stand, nothing else keeps it, so it folds into the fee.
{
  const coins = [coin(21_000_000n)];
  const plan = planStorageSafeSend({ kaspa, entries: coins, to: friend, amountSompi: 20_000_000n, changeAddress: me, payload });
  assert.equal(plan.outputs.length, 1);
  assert.ok(plan.foldedSompi > 0n);
  assert.equal(plan.feeSompi, 1_000_000n, "the whole leftover");
}

// 5. A leftover too big to give away that never fits: refused, nothing sent (0.05 KAS from one 0.3 KAS coin).
{
  const coins = [coin(30_000_000n)];
  assert.throws(() => planStorageSafeSend({ kaspa, entries: coins, to: friend, amountSompi: 5_000_000n, changeAddress: me, payload }), new RegExp(SMALL_SEND_MASS_MESSAGE.slice(0, 40)));
  const rpc = stubRpc(coins);
  await assert.rejects(pay(rpc, { amountKas: "0.05" }), /can't be sent from these coins/);
  assert.equal(rpc.submitted.length, 0);
}

// 6. A send the generator builds as before stays on the generator (one big coin).
{
  const coins = [coin(9n * KAS)];
  const rpc = stubRpc(coins);
  const sent = await pay(rpc);
  assert.equal(rpc.submitted.length, 1);
  assert.equal(sent.result.summary.foldedChangeSompi, undefined, "the generator's own summary, not the hand-built one");
}

console.log("payment-storage-mass: ok");
