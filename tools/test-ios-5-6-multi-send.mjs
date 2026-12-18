// K 5.6 01fb2214 / 47463893 (owner 2026-12-15, 2026-12-17): Multi Send - several of your own addresses to one place in
// one transaction (engine planMultiSend / buildMultiSendTx / sendMulti), Send Kaspa's From as one list (tick one or
// several) and To's Your Other Addresses with Fresh Address. Plain node, from the repo root:
//   node tools/test-ios-5-6-multi-send.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { multiPickRows } from "../ui/send-kaspa-components.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(repo, file), "utf8");
const app = read("ui/app.js");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

globalThis.WebSocket = globalThis.WebSocket || class {};
const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });
const T = await import("../engine/transactions.js");
const W = await import("../engine/wallet.js");
const { verifyKip22Spend } = await import("../engine/quantum.js");

// BIP39's own test phrase: public, nobody's account
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const chat = W.importMnemonic(kaspa, WORDS);
const s0 = W.deriveSpendingWallet(kaspa, WORDS, 0);
const s1 = W.deriveSpendingWallet(kaspa, WORDS, 1);
const q0 = W.deriveSpendingWallet(kaspa, WORDS, 1_000_000);
const q1 = W.deriveSpendingWallet(kaspa, WORDS, 1_000_001);
const to = W.deriveSpendingWallet(kaspa, WORDS, 7).address;
const spk = (address) => { const p = kaspa.payToAddressScript(address); return { version: 0, script: typeof p === "string" ? p : p.script }; };
let n = 0;
const coin = (address, kas) => ({ address, outpoint: { transactionId: (++n).toString(16).padStart(64, "0"), index: 0 }, amount: BigInt(Math.round(kas * 1e8)), scriptPublicKey: spk(address), blockDaaScore: 1n, isCoinbase: false });
const src = (wallet, kas, { chatting = false } = {}) => ({ address: wallet.address, isQuantum: Boolean(wallet.quantum), isChatting: chatting, entries: kas.map((k) => coin(wallet.address, k)) });
const name = (address) => ({ [chat.address]: "chat", [s0.address]: "s0", [s1.address]: "s1", [q0.address]: "q0" })[address] || address;

await test("only as many addresses as the amount needs: quantum ones first and whole, the Chatting Address last", () => {
  const sources = [src(chat, [5], { chatting: true }), src(s0, [2, 1]), src(q0, [1.5, 0.5])];
  const plan = T.planMultiSend({ kaspa, sources, amountSompi: 300_000_000n, recipientAddress: to, freshChangeAddress: q1.address });
  assert.deepEqual(plan.coins.map((c) => name(c.address)), ["q0", "q0", "s0"], "q0 whole, then s0's largest coin");
  assert.equal(plan.amount, 300_000_000n);
  assert.equal(name(plan.changeOwner), "s0", "the change is the last address's, back on it");
  assert.equal(plan.changeGoesToFresh, false);
  const leaving = T.multiSendLeaving(plan);
  assert.equal(leaving.reduce((all, l) => all + l.sompi, 0n), plan.amount + plan.feeSompi, "what leaves adds up to Total");
  const inputs = plan.coins.reduce((all, c) => all + c.entry.amount, 0n);
  assert.equal(inputs - plan.amount - plan.change, plan.feeSompi);
});

await test("a quantum address's leftover goes to a fresh slot; the Chatting Address is only spent when needed", () => {
  const sources = [src(chat, [5], { chatting: true }), src(q0, [2])];
  const plan = T.planMultiSend({ kaspa, sources, amountSompi: 100_000_000n, recipientAddress: to, freshChangeAddress: q1.address });
  assert.deepEqual(plan.coins.map((c) => name(c.address)), ["q0"]);
  assert.equal(plan.changeGoesToFresh, true);
  const big = T.planMultiSend({ kaspa, sources, amountSompi: 600_000_000n, recipientAddress: to, freshChangeAddress: q1.address });
  assert.deepEqual(big.coins.map((c) => name(c.address)), ["q0", "chat"]);
  assert.equal(name(big.changeOwner), "chat", "back on the Chatting Address, the last one spent");
  assert.equal(big.changeGoesToFresh, false);
});

await test("Max spends everything picked; too much says so", () => {
  const sources = [src(s0, [2, 1]), src(s1, [0.5])];
  const max = T.planMultiSend({ kaspa, sources, amountSompi: null, recipientAddress: to, freshChangeAddress: q1.address });
  assert.equal(max.coins.length, 3);
  assert.equal(max.change, 0n);
  assert.equal(max.amount + max.feeSompi, 350_000_000n);
  assert.throws(() => T.planMultiSend({ kaspa, sources, amountSompi: 400_000_000n, recipientAddress: to, freshChangeAddress: q1.address }), /more than the addresses you picked hold/);
  assert.throws(() => T.planMultiSend({ kaspa, sources: [src(s0, [])], amountSompi: 1n, recipientAddress: to }), /No spendable UTXOs/);
});

await test("each coin signed as its own address: plain inputs and KIP-22 ones in one transaction", () => {
  const sources = [src(s0, [1]), src(q0, [1.5]), src(chat, [3], { chatting: true })];
  const plan = T.planMultiSend({ kaspa, sources, amountSompi: 400_000_000n, recipientAddress: to, freshChangeAddress: q1.address });
  const signers = { [chat.address]: { privateKey: chat.privateKeyHex }, [s0.address]: { privateKey: s0.privateKeyHex }, [q0.address]: { privateKey: q0.privateKeyHex, redeemScript: q0.redeemScript } };
  const tx = T.buildMultiSendTx(kaspa, plan, { recipientAddress: to, changeAddress: plan.changeGoesToFresh ? q1.address : plan.changeOwner, signers });
  const inputs = [...tx.inputs];
  assert.equal(inputs.length, plan.coins.length);
  plan.coins.forEach((c, i) => {
    const bytes = String(inputs[i].signatureScript).length / 2;
    assert.equal(bytes, c.address === q0.address ? 101 : 66, `input ${i}`);
  });
  const qIdx = plan.coins.map((c, i) => (c.address === q0.address ? i : -1)).filter((i) => i >= 0);
  assert.ok(verifyKip22Spend(tx, q0.redeemScript, { only: qIdx }));
  // a coin is never signed by another address's key
  assert.throws(() => T.buildMultiSendTx(kaspa, plan, { recipientAddress: to, changeAddress: q1.address, signers: { ...signers, [s0.address]: { privateKey: s1.privateKeyHex } } }));
  const swapped = { ...plan, coins: plan.coins.map((c) => (c.address === s0.address ? { ...c, address: s1.address } : c)) };
  assert.throws(() => T.buildMultiSendTx(kaspa, swapped, { recipientAddress: to, changeAddress: q1.address, signers: { ...signers, [s1.address]: { privateKey: s1.privateKeyHex } } }), /isn't on the address/);
});

await test("the one list: every address holding Kaspa, nothing else, never the quantum address being paid", () => {
  const loaded = {
    chatting: { address: chat.address, balanceSompi: 5n },
    spending: [
      { index: 0, address: s0.address, label: "Address #1", balanceSompi: 0n, hidden: false },
      { index: 1, address: s1.address, label: "Savings", balanceSompi: 7n, hidden: true },
      { index: 1_000_000, address: q0.address, label: "", balanceSompi: 9n, hidden: false },
    ],
  };
  assert.deepEqual(multiPickRows(loaded).map((r) => name(r.address)), ["chat", "s1", "q0"]);
  assert.deepEqual(multiPickRows(loaded, { exclude: q0.address.toUpperCase() }).map((r) => name(r.address)), ["chat", "s1"]);
});

await test("Send Kaspa: From is the one list on a plain send, two or more ticked are a Multi Send", () => {
  assert.match(app, /function sendKaspaOneListApplies\(\) \{\n(  \/\/.*\n)?  return !sendKaspaGift && !sendKaspaPaymentRequest && !sendKaspaCompound && !sendKaspaRule/);
  assert.match(app, /function sendKaspaIsMulti\(\) \{ return sendKaspaOneList && sendKaspaPicks\.length >= 2; \}/);
  assert.match(app, /canContinue: \(\) => \(sendKaspaOneList \? sendKaspaPicks\.length > 0 :/);
  assert.match(app, /if \(sendKaspaIsMulti\(\)\) return sendKaspaMultiNow\(destination, amountKas\);/);
  assert.match(app, /if \(sendKaspaIsMulti\(\)\) \{ await fillMultiMax\(\); return; \}/);
  assert.match(app, /sendKaspaIsMulti\(\) \? sendKaspaMultiFromHtml\(\)/);
  assert.match(app, /sendKaspaCoinToggle\.hidden = sendKaspaSourceIsQuantum\(\) \|\| sendKaspaIsMulti\(\);/);
  // a request is paid from one address
  assert.match(app, /\/\/ a request is paid from one address, the Chatting Address to start with \(K 5\.6\)/);
  // the send is checked against the Review: its fee and who pays
  assert.match(app, /expectedFeeSompi: kasToSompi\(trimKas8\(sendKaspaTotalFeeKas\(\)\)\), expectedFrom,/);
  const engine = read("engine/index.js");
  assert.match(engine, /if \(expectedFrom && \(expectedFrom\.size !== used\.size/);
  assert.match(engine, /A quantum-protected address can't pay itself/);
});

await test("To: Your Other Addresses, the most first, then a Fresh Address given again until used", () => {
  assert.match(app, /<span>Your Other Addresses<\/span>/);
  assert.match(app, /registerActionMenu\("\[data-send-kaspa-own\]"/);
  assert.match(app, /title: "Fresh Address", hint: "Quantum Protected"/);
  assert.match(app, /if \(saved && loadSpendingBalCache\(\)\[saved\]\?\.used !== true\) return saved;/);
  assert.match(app, /if \(txid\) usedSelfSendAddress\(destination\);/);
});

console.log(`ios 5.6 multi send: ${passed} passed`);
