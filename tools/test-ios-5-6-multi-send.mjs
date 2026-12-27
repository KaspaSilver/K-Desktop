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
  assert.match(app, /const used = await freshAddressUsedState\(saved, owner, \{ nodeIsEnough: true \}\);\n\s+if \(engine\.address !== owner \|\| used == null\) return null;\n\s+if \(!used\) return saved;/);
  assert.match(app, /if \(txid\) usedSelfSendAddress\(destination\);/);
  // 5.6 (32): one that may have landed counts as used too, or it was offered again after "Not confirmed"
  assert.match(app, /onFailed\?\.\(error, \{ destination \}\)/);
  assert.match(app, /onFailed: \(error, \{ destination \} = \{\}\) => \{\n.*\n    if \(error\?\.code === SEND_OUTCOME_UNKNOWN \|\| error\?\.submittedTxids\?\.length\) usedSelfSendAddress\(destination\);/);
});

// 5.6 (32): the Review shows what its plan pays. The app's own fee functions, over plans of real coins.
function feeScreen(sources) {
  const take = (name) => { const at = app.indexOf(`function ${name}(`); assert.ok(at > 0, name); return app.slice(at, app.indexOf("\n}\n", at) + 2); };
  const names = ["sendKaspaTotalFeeKas", "sendKaspaPickedFeeKas", "sendKaspaMultiExtraSompi", "sendKaspaMultiPlanIsCurrent", "setSendKaspaCustomFee"];
  const screen = new Function("h", `const { kasToSompi, trimKas8 } = h; const SEND_FEE_MULTIPLIERS = { normal: 1, fast: 2, priority: 5 };
    let sendKaspaBaseFeeKas = null, sendKaspaFoldedKas = 0, sendKaspaCustomFeeKas = null, sendKaspaFeeTier = "normal", sendKaspaMultiPlan = null, amount = null;
    const sendKaspaIsMulti = () => true, sendKaspaAmountSompi = () => amount;
    ${names.map(take).join("\n")}
    return {
      open(a, tier) { amount = a; sendKaspaFeeTier = tier; sendKaspaCustomFeeKas = null; this.estimate(); },
      estimate() { const p = h.plan(amount, 0n); sendKaspaMultiPlan = { ...p, extraSompi: 0n }; sendKaspaBaseFeeKas = Number(p.feeSompi - p.foldedSompi) / 1e8; sendKaspaFoldedKas = Number(p.foldedSompi) / 1e8; this.replan(); },
      replan() { if (sendKaspaMultiPlanIsCurrent()) return; const extra = sendKaspaMultiExtraSompi(); sendKaspaMultiPlan = { ...h.plan(amount, extra), extraSompi: extra }; if (!sendKaspaMultiPlanIsCurrent()) throw new Error("planned again and again"); },
      type(sompi) { setSendKaspaCustomFee(sompi); this.replan(); },
      shown: () => kasToSompi(trimKas8(sendKaspaTotalFeeKas())), picked: () => kasToSompi(trimKas8(sendKaspaPickedFeeKas())),
      swipe() { return { expected: this.shown(), sent: h.plan(amount, sendKaspaMultiExtraSompi()), review: sendKaspaMultiPlan }; },
    };`)({ kasToSompi: (t) => { const [w, p = ""] = String(t).split("."); return BigInt(w || 0) * 100_000_000n + BigInt((p + "00000000").slice(0, 8)); }, trimKas8: (v) => Number(v).toFixed(8).replace(/\.?0+$/, "") || "0",
    plan: (amountSompi, extraFeeSompi) => T.planMultiSend({ kaspa, sources, amountSompi, extraFeeSompi, recipientAddress: to, freshChangeAddress: q1.address }) });
  return screen;
}
const payersOf = (plan) => [...new Set(plan.coins.map((c) => c.address))].sort().join();

await test("the fee shown is the one its plan pays, at every speed, so no swipe is refused for good", () => {
  let swipes = 0, dearer = 0;
  for (const big of [0.3, 3]) for (const small of [0.0002, 0.0005, 0.00113, 0.003, 0.01, 0.2]) for (const quantum of [false, true]) {
    const sources = [src(quantum ? q0 : s0, [big]), src(s1, [small]), src(chat, [small + 0.00000777], { chatting: true })];
    const max = T.planMultiSend({ kaspa, sources, amountSompi: null, recipientAddress: to, freshChangeAddress: q1.address }).amount;
    const whole = BigInt(Math.round(big * 1e8));
    for (const amount of [max, ...[225_000n, 250_000n, 300_000n, 400_000n, 1_200_000n].map((left) => whole - left)]) for (const tier of ["normal", "fast", "priority"]) {
      const screen = feeScreen(sources);
      try { screen.open(amount, tier); } catch (error) { assert.match(error.message, /don't hold enough for this and its network fee/); continue; }
      const { expected, sent, review } = screen.swipe();
      T.checkFeeAgainstReview(sent.feeSompi, expected);
      assert.equal(expected, sent.feeSompi, "shown to the sompi");
      assert.equal(payersOf(sent), payersOf(review));
      swipes += 1;
      if (expected > screen.picked() + 1_000n) dearer += 1;
    }
  }
  assert.ok(swipes > 200 && dearer > 10, `the refused ones are in here (${swipes} swipes, ${dearer} that took a dearer plan)`);
});

await test("OK on the fee shown changes nothing; a typed one is planned again", () => {
  const screen = feeScreen([src(s0, [0.3]), src(s1, [0.003]), src(chat, [0.00300777], { chatting: true })]);
  screen.open(29_775_000n, "fast");
  const shown = screen.shown();
  assert.ok(shown > screen.picked(), "another coin's fee is in it");
  screen.type(shown);
  assert.equal(screen.shown(), shown, "never grows at an OK");
  screen.type(60_000_00n / 10n);
  assert.equal(screen.shown(), screen.swipe().sent.feeSompi);
});

await test("the swipe waits for that plan, and says why when there is none", () => {
  assert.match(app, /const planning = sendKaspaSwipeWait\.plan && sendKaspaIsMulti\(\);/);
  assert.match(app, /&& !planning && sendKaspaBaseFeeKas != null\);/);
  assert.match(app, /if \(sendKaspaIsMulti\(\) && plan\.amount === sendKaspaAmountSompi\(\)\) sendKaspaMultiPlan = /);
  assert.match(app, /setSendKaspaFeeError\(userFacingError\(error\) \|\| SEND_FEE_UNKNOWN_TEXT\);\n.*\n.*scrollIntoView\(\{ block: "nearest" \}\);\n      \}\n    \}\n  \}, 150\);/);
});

console.log(`ios 5.6 multi send: ${passed} passed`);
