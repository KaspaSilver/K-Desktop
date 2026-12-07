// Money fixes from the 2026-11-25 audit (findings 1, 31, 32). Offline only: fake coins, an
// in-memory RPC that records what would be submitted; nothing leaves the machine.
//
//   #1  A send too big for one transaction is a chain whose earlier transactions pay the change
//       address. With change going anywhere but the source (a fresh quantum-safe slot), the last
//       one can't be signed - after the earlier ones went out. Refused before anything is signed
//       (SEND_NEEDS_COMPOUND); a failure after part of a chain went out carries submittedTxids, and
//       the app reveals the fresh change slot for it.
//   #31 Coins a scheduled KaPost or a send of K's own still needs are "in use" (coinsInUseReason; Trestly's swap,
//       which checked them, left with kUSDT in K cf8b57dd).
//   #32 The KaPost tip sheet holds the tip to the fee the card showed (SEND_FEE_CHANGED), as the
//       chat's payment sheet does.
//
// Run from the repo root:
//
//   node tools/test-money-audit-2026-11-25.mjs

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import * as Q from "../engine/quantum.js";
import { deriveSpendingWallet } from "../engine/wallet.js";
import {
  sendKaspa, SEND_NEEDS_COMPOUND, SEND_NEEDS_COMPOUND_MESSAGE, coinsInUseReason, setReservedOutpoints,
  noteSpentOutpoints, clearJustSpentOutpoints,
} from "../engine/transactions.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const read = (...p) => readFileSync(join(repo, ...p), "utf8");

const r = {
  pass: 0, fail: 0, failures: [],
  check(ok, label) { if (ok) this.pass++; else { this.fail++; this.failures.push(label); } },
  eq(a, b, label) { this.check(a === b, `${label}: got ${String(a)}, expected ${String(b)}`); },
  async throws(fn, pred, label) {
    try { await fn(); this.check(false, `${label}: did not throw`); } catch (e) { this.check(pred(e), `${label}: threw ${e?.message ?? e}`); }
  },
};

const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });

const KAS = 100_000_000n;
// Public all-zero-entropy 24-word BIP39 test mnemonic - not a real wallet.
const WORDS = [...Array(23).fill("abandon"), "art"].join(" ");
const B = Q.QUANTUM_INDEX_BASE;

let txCounter = 0;
const fakeTxid = () => (0xd25000 + ++txCounter).toString(16).padStart(64, "0");
const coin = (address, amount) => ({
  address,
  outpoint: { transactionId: fakeTxid(), index: 0 },
  amount,
  scriptPublicKey: kaspa.payToAddressScript(address),
  blockDaaScore: 1000n,
  isCoinbase: false,
});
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
  };
  return rpc;
}
// The generator's PendingTransaction.submit only takes a real RpcClient: route it to the stub.
kaspa.PendingTransaction.prototype.submit = async function submitToStub(rpc) {
  return (await rpc.submitTransaction({ transaction: this.transaction })).transactionId;
};

const source = deriveSpendingWallet(kaspa, WORDS, 1);
const legacyOther = deriveSpendingWallet(kaspa, WORDS, 2);
const quantumChange = deriveSpendingWallet(kaspa, WORDS, B + 2);
const dest = deriveSpendingWallet(kaspa, WORDS, 0).address;

/** A 120 KAS send from 150 coins of 1 KAS: past one transaction's inputs, so the SDK chains it. */
async function bigSend(changeAddress) {
  const rpc = stubRpc();
  rpc.utxos.set(source.address, Array.from({ length: 150 }, () => coin(source.address, KAS)));
  let result = null;
  let error = null;
  try {
    result = await sendKaspa({ kaspa, rpc, privateKey: source.privateKey, sourceAddress: source.address, destinationAddress: dest, amountKas: "120", changeAddress });
  } catch (e) { error = e; }
  return { rpc, result, error };
}

async function main() {
  // MARK: #1 A chain with change at another address is refused before anything is signed
  for (const [label, change] of [["fresh quantum-safe change", quantumChange.address], ["another legacy address's change", legacyOther.address]]) {
    const { rpc, error } = await bigSend(change);
    r.eq(error?.code, SEND_NEEDS_COMPOUND, `#1 ${label}: refused as SEND_NEEDS_COMPOUND`);
    r.eq(error?.message, SEND_NEEDS_COMPOUND_MESSAGE, `#1 ${label}: says to compound, nothing sent`);
    r.check(/Compound UTXOs/.test(error?.message || "") && /Nothing was sent/.test(error?.message || ""), `#1 ${label}: message names Compound UTXOs`);
    r.eq(error?.noRetry, true, `#1 ${label}: not retried`);
    r.eq(rpc.submitted.length, 0, `#1 ${label}: nothing submitted`);
  }
  // Change back to the source: the chain is sound (every transaction is signed by the source key).
  for (const [label, change] of [["no change address", null], ["change to the source", source.address]]) {
    const { rpc, result, error } = await bigSend(change);
    r.check(!error, `#1 ${label}: the chained send goes (${error?.message || ""})`);
    r.check((result?.txids?.length || 0) > 1, `#1 ${label}: more than one transaction (${result?.txids?.length})`);
    r.eq(rpc.submitted.length, result?.txids?.length, `#1 ${label}: every transaction submitted`);
  }
  // A failure after part of a chain went out carries submittedTxids, signing included.
  {
    const realSign = kaspa.PendingTransaction.prototype.sign;
    let signs = 0;
    kaspa.PendingTransaction.prototype.sign = function failSecond(...args) {
      signs += 1;
      if (signs === 2) throw new Error("The transaction is partially signed");
      return realSign.apply(this, args);
    };
    try {
      const { rpc, error } = await bigSend(null);
      r.check(Boolean(error), "#1 sign failure mid-chain: throws");
      r.eq(rpc.submitted.length, 1, "#1 sign failure mid-chain: the first transaction went out");
      r.eq(error?.submittedTxids?.length, 1, "#1 sign failure mid-chain: the error carries the submitted txid");
      r.eq(String(error?.submittedTxids?.[0] || ""), String(rpc.submitted[0]?.id || "-"), "#1 sign failure mid-chain: it is that transaction's id");
    } finally {
      kaspa.PendingTransaction.prototype.sign = realSign;
    }
  }
  // The app reveals the fresh change slot on a part-sent failure, not only on an unknown outcome.
  const app = read("ui", "app.js");
  const keep = app.slice(app.indexOf("function keepChangeVisibleIfOutcomeUnknown("), app.indexOf("function rotatePrimarySpendingTo("));
  r.check(/error\?\.submittedTxids/.test(keep) && /SEND_OUTCOME_UNKNOWN \|\| partSent/.test(keep), "#1 keepChangeVisibleIfOutcomeUnknown reveals the slot when submittedTxids is set");

  // MARK: #31 Coins promised elsewhere
  clearJustSpentOutpoints();
  setReservedOutpoints([]);
  const a = `${"a1".repeat(32)}:0`;
  const b = `${"b2".repeat(32)}:1`;
  r.eq(coinsInUseReason([a, b]), null, "#31 free coins: no reason");
  setReservedOutpoints([b]);
  r.eq(coinsInUseReason([a, b]), "reserved", "#31 a scheduled KaPost's coin: reserved");
  r.eq(coinsInUseReason([a]), null, "#31 a reserved coin elsewhere doesn't count");
  setReservedOutpoints([]);
  noteSpentOutpoints([a], 1_000);
  r.eq(coinsInUseReason([a, b], 2_000), "held", "#31 a coin a send just spent: held");
  r.eq(coinsInUseReason([a, b], 1_000 + 600_001), null, "#31 the hold runs out");
  r.eq(coinsInUseReason([b], 2_000), null, "#31 a held coin no longer listed doesn't count");
  clearJustSpentOutpoints();

  // (Trestly's swap, which picked its own coins with this check, left with kUSDT: K cf8b57dd)

  // MARK: #32 The tip sheet holds the fee its card showed
  const tipStart = app.indexOf("async function sendTipNow(");
  const tipEnd = app.indexOf("tipModal?.querySelectorAll(\"[data-close-tip]\")", tipStart);
  const tipSend = app.slice(tipStart, tipEnd);
  r.check(/const expectedFeeSompi = max \? null : tipTotalFeeSompi\(\);/.test(tipSend), "#32 the shown total fee is taken, none at Max");
  r.check(/changeIfEmptied: tipChange\.changeIfEmptied,\s*expectedFeeSompi,/.test(tipSend), "#32 from a spending address the fee is held");
  r.check(/payload, exactAmount: true, extraFeeSompi, manualUtxos: manualKeys, expectedFeeSompi \}/.test(tipSend), "#32 a tip with a payload holds the fee");
  r.check(/\{ extraFeeSompi, manualUtxos: manualKeys, expectedFeeSompi \}\);/.test(tipSend), "#32 a plain tip holds the fee");
  const feeChanged = tipSend.slice(tipSend.indexOf("error?.code === SEND_FEE_CHANGED"));
  r.check(/filter\(\(entry\) => entry\.id !== message\.id\)/.test(feeChanged.slice(0, 600)) && /tipScheduleFee\(\)/.test(feeChanged.slice(0, 900)), "#32 SEND_FEE_CHANGED: no failed bubble, the fee is worked out again");
}

await main();
console.log(`money audit 2026-11-25: ${r.pass} checks passed, ${r.fail} failed`);
if (r.fail) {
  for (const failure of r.failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}
