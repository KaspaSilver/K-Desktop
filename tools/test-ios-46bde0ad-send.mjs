// node tools/test-ios-46bde0ad-send.mjs - K 46bde0ad (the third 2026-12-01 audit, and the second's
// money fixes), the sends and send Reviews part Desktop shares:
// - Manage Addresses only grows when you add an address (owner, 2026-12-01): a regular source's change
//   goes to a fresh slot only when the send empties it (sendEmptiesSource), and that slot replaces it
//   (its name and the primary move, the old one hides as waiting); a quantum-safe source's always.
//   Fresh slots K hands out by itself wait hidden until paid; a one-time tidy hid the empty used ones.
// - S2: the tidy only on a complete names read. S3: a replaced source stays shown for a .kachat name or
//   kUSDT, hides as waiting, and a waiting address comes back only on a coin no send holds.
// - S1: the change slot comes from the account the send started on (Desktop derives it from that
//   account's seed, so the refusal K needed isn't).
// - L1 (2026-12-01-2): Cold Storage's Max leads with a "Not confirmed" coin. L3: only money sends
//   remember their coins after an unknown outcome. M4: Tips From follows the change. L9 / D5 / M10:
//   Receive works its fresh address out once, reveals it after a second or a copy, QR floor 160.
// - Send Reviews show both full addresses with their pictures and names (SendReviewParty).
// - Cold Storage's signed-transaction messages in K's words.
// Offline only: the RPC is an in-memory UTXO set, the coins are fake, nothing leaves the machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { deriveSpendingWallet } from "../engine/wallet.js";
import { QUANTUM_INDEX_BASE } from "../engine/quantum.js";
import {
  sendKaspa, sweepAllToSelf, estimateOnchainFeeDetail, submitConfirmingAcceptance, sendEmptiesSource,
  unknownOutcomeLead, clearUnknownOutcomeCoins, clearJustSpentOutpoints, noteSpentOutpoints, SEND_OUTCOME_UNKNOWN,
} from "../engine/transactions.js";
import {
  CHANGE_MODE, spendingChangeMode, keepsReplacedShown, replaceSpendingPatch, quantumChainEndHiddenPatch,
  emptyUsedTidyTargets, SPENDING_TIDY_KEY,
} from "../ui/spending-replace.js";
import { RECEIVE_QR_MIN, RECEIVE_QR_MAX, receiveQrFitSize } from "../ui/receive-waiting.js";
import { reviewPartyHtml } from "../ui/send-steps.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const app = read("ui/app.js");
const cold = read("ui/coldstorage.js");
const kspt = read("ui/kspt.js");
const engineTx = read("engine/transactions.js");
const engineIndex = read("engine/index.js");
const stepsCss = read("ui/send-steps.css");
const styles = read("ui/styles.css");

const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });

let failed = 0;
let passed = 0;
async function test(name, fn) {
  clearUnknownOutcomeCoins();
  clearJustSpentOutpoints();
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); }
}
function fnOf(src, name) {
  const start = src.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  const body = src.indexOf("{\n", start);
  let depth = 0;
  for (let i = body; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
}

const KAS = 100_000_000n;
// Public all-zero-entropy 24-word BIP39 test mnemonic - not a real wallet.
const WORDS = [...Array(23).fill("abandon"), "art"].join(" ");
const regular = deriveSpendingWallet(kaspa, WORDS, 2);
const dest = deriveSpendingWallet(kaspa, WORDS, 0).address;
const freshSlot = deriveSpendingWallet(kaspa, WORDS, QUANTUM_INDEX_BASE + 3);

let txCounter = 0;
function coin(address, amountSompi, extra = {}) {
  txCounter += 1;
  return {
    address,
    outpoint: { transactionId: (0x46bde00 + txCounter).toString(16).padStart(64, "0"), index: txCounter % 3 },
    amount: amountSompi,
    scriptPublicKey: kaspa.payToAddressScript(address),
    blockDaaScore: 1000n,
    isCoinbase: false,
    ...extra,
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
kaspa.PendingTransaction.prototype.submit = async function submitToStub(rpc) {
  return (await rpc.submitTransaction({ transaction: this.transaction })).transactionId;
};
const scriptOf = (spk) => String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
const paysTo = (tx, address) => [...tx.outputs].some((o) => scriptOf(o.scriptPublicKey) === scriptOf(kaspa.payToAddressScript(address)));

// --- the rule ------------------------------------------------------------------------------------

await test("change mode: quantum always fresh, a regular payment or primary only if emptied, else on the source", () => {
  const q = QUANTUM_INDEX_BASE + 4;
  assert.equal(spendingChangeMode({ purpose: "payment", sourceIndex: q }), CHANGE_MODE.fresh);
  assert.equal(spendingChangeMode({ purpose: "withdraw", sourceIndex: q, primaryIndex: 0 }), CHANGE_MODE.fresh);
  assert.equal(spendingChangeMode({ purpose: "payment", sourceIndex: 3, primaryIndex: 0 }), CHANGE_MODE.ifEmptied);
  assert.equal(spendingChangeMode({ purpose: "withdraw", sourceIndex: 3, primaryIndex: 3 }), CHANGE_MODE.ifEmptied);
  assert.equal(spendingChangeMode({ purpose: "withdraw", sourceIndex: 3, primaryIndex: 0 }), null, "a non-primary keeps its change");
  assert.equal(spendingChangeMode({ purpose: "withdraw", sourceIndex: 3, primaryIndex: 3, selfSend: true }), null, "a Compound consolidates in place");
  assert.equal(spendingChangeMode({ purpose: "payment", sourceIndex: null }), null);
});

await test("sendEmptiesSource: every listed coin spent or held; an empty listing knows nothing", () => {
  const a = coin(regular.address, KAS);
  const b = coin(regular.address, 2n * KAS);
  assert.equal(sendEmptiesSource([a, b], [keyOf(a), keyOf(b)]), true);
  assert.equal(sendEmptiesSource([a, b], [keyOf(a)]), false, "a coin it doesn't spend stays");
  assert.equal(sendEmptiesSource([], []), false);
  noteSpentOutpoints([keyOf(b)]);
  assert.equal(sendEmptiesSource([a, b], [keyOf(a)]), true, "a coin a send from here holds counts as gone");
  assert.equal(sendEmptiesSource([a], [keyOf(a).toUpperCase()]), true, "keys compare without case");
});

// --- the engine ----------------------------------------------------------------------------------

await test("a regular source that keeps other coins gets its change back: no slot is asked for", async () => {
  const rpc = stubRpc();
  rpc.utxos.set(regular.address, [coin(regular.address, 100n * KAS), coin(regular.address, 100n * KAS)]);
  let asked = 0;
  const sent = await sendKaspa({ kaspa, rpc, privateKey: regular.privateKey, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", changeIfEmptied: async () => { asked += 1; return { address: freshSlot.address }; } });
  assert.equal(asked, 0);
  assert.equal([...rpc.submitted[0].inputs].length, 1, "the generator took one coin");
  assert.ok(paysTo(rpc.submitted[0], regular.address), "change back on the source");
  assert.equal(sent.sourceEmptied, false);
  assert.equal(sent.changeAddress, null);
});

await test("a send that empties a regular source puts its change on the fresh slot, asked once", async () => {
  const rpc = stubRpc();
  const only = coin(regular.address, 10n * KAS);
  rpc.utxos.set(regular.address, [only]);
  let asked = 0;
  const sent = await sendKaspa({ kaspa, rpc, privateKey: regular.privateKey, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", changeIfEmptied: async () => { asked += 1; return { address: freshSlot.address }; } });
  assert.equal(asked, 1);
  const tx = rpc.submitted[0];
  assert.ok(paysTo(tx, freshSlot.address), "change on the fresh slot");
  assert.ok(!paysTo(tx, regular.address), "nothing back on the emptied source");
  assert.equal(sent.sourceEmptied, true);
  assert.equal(sent.changeAddress, freshSlot.address);
  assert.equal(sent.changeLanded, true);
  assert.deepEqual(sent.spentOutpoints, [keyOf(only)]);
});

await test("a kUSDT (covenant) coin on the source keeps it from being empty", async () => {
  const rpc = stubRpc();
  rpc.utxos.set(regular.address, [coin(regular.address, 10n * KAS), coin(regular.address, 150_000_000n, { covenantId: "ab".repeat(32) })]);
  let asked = 0;
  const sent = await sendKaspa({ kaspa, rpc, privateKey: regular.privateKey, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", changeIfEmptied: async () => { asked += 1; return { address: freshSlot.address }; } });
  assert.equal(asked, 0);
  assert.equal(sent.sourceEmptied, false);
  assert.ok(paysTo(rpc.submitted[0], regular.address));
});

await test("no slot to be had: the change stays on the source and the send still goes", async () => {
  const rpc = stubRpc();
  rpc.utxos.set(regular.address, [coin(regular.address, 10n * KAS)]);
  const sent = await sendKaspa({ kaspa, rpc, privateKey: regular.privateKey, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", changeIfEmptied: async () => null });
  assert.ok(paysTo(rpc.submitted[0], regular.address));
  assert.equal(sent.changeAddress, null);
});

await test("the Review prices the same choice: 'ifEmptied' costs the fresh slot's longer output only when it empties", async () => {
  const rpc = stubRpc();
  rpc.utxos.set(regular.address, [coin(regular.address, 10n * KAS)]);
  const plain = await estimateOnchainFeeDetail({ kaspa, rpc, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5" });
  const ifEmptied = await estimateOnchainFeeDetail({ kaspa, rpc, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", quantumChange: "ifEmptied" });
  assert.ok(ifEmptied.feeSompi > plain.feeSompi, "the P2SH change output is longer");
  // and the send holds the fee shown
  await sendKaspa({ kaspa, rpc, privateKey: regular.privateKey, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", expectedFeeSompi: ifEmptied.feeSompi, changeIfEmptied: async () => ({ address: freshSlot.address }) });
  assert.equal(rpc.submitted.length, 1);
  // a source it doesn't empty is priced with its own change
  const rpc2 = stubRpc();
  rpc2.utxos.set(regular.address, [coin(regular.address, 100n * KAS), coin(regular.address, 100n * KAS)]);
  const keeps = await estimateOnchainFeeDetail({ kaspa, rpc: rpc2, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5", quantumChange: "ifEmptied" });
  const keepsPlain = await estimateOnchainFeeDetail({ kaspa, rpc: rpc2, sourceAddress: regular.address, destinationAddress: dest, amountKas: "5" });
  assert.equal(keeps.feeSompi, keepsPlain.feeSompi);
});

await test("L3: an unknown outcome remembers a payment's coins, not a message's or a Compound's", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    const lost = { rpc: { getMempoolEntry: async () => { throw new Error("not found"); } }, submit: async () => { throw new Error("Transaction broadcast timed out after 15 seconds."); }, txid: "ab".repeat(32), lostAnswerWaitMs: 1 };
    const entry = { outpoint: { transactionId: "cd".repeat(32), index: 0 }, amount: KAS };
    await assert.rejects(submitConfirmingAcceptance({ ...lost, spends: [keyOf(entry)], marksUnknownOutcome: false }), (e) => e.code === SEND_OUTCOME_UNKNOWN);
    assert.equal(unknownOutcomeLead([entry]), null, "a message moves nothing out");
    await assert.rejects(submitConfirmingAcceptance({ ...lost, spends: [keyOf(entry)] }), (e) => e.code === SEND_OUTCOME_UNKNOWN);
    assert.equal(unknownOutcomeLead([entry]), keyOf(entry), "money out (the default) is remembered");
  } finally { globalThis.fetch = saved; }
  // wired: messages, a Compound and a handshake-like payload send don't mark; Cold Storage's Compound doesn't
  assert.match(engineTx, /label: `\$\{label\} broadcast`, log, marksUnknownOutcome: false \}\);/);
  assert.match(engineTx, /label: "Compound broadcast", log, marksUnknownOutcome: false \}\);/);
  assert.match(engineTx, /const movesMoneyOut = to !== sourceAddress && \(exactAmount \|\| !payload\);/);
  assert.match(kspt, /marksUnknownOutcome: unsigned\.movesMoneyOut !== false,/);
  assert.match(kspt, /movesMoneyOut: String\(toAddress \|\| ""\)\.toLowerCase\(\) !== String\(fromAddress \|\| ""\)\.toLowerCase\(\),/);
  assert.match(cold, /if \(flow\.isCompound\) unsigned\.movesMoneyOut = false;/);
  assert.equal(typeof sweepAllToSelf, "function");
});

await test("sendFromSpending hands changeIfEmptied through", () => {
  assert.match(engineIndex, /changeIfEmptied: typeof changeIfEmptied === "function" \? changeIfEmptied : null,/);
});

// --- replacing the emptied source ----------------------------------------------------------------

await test("replaceSpendingPatch: the new one shown and named, the old one hidden as waiting, the primary moves", () => {
  const state = { activeIndex: 2, hidden: [QUANTUM_INDEX_BASE + 3, 7], labels: { 2: "Savings" } };
  const { patch, waiting } = replaceSpendingPatch(state, new Set([QUANTUM_INDEX_BASE + 3, 9]), { oldIndex: 2, newIndex: QUANTUM_INDEX_BASE + 3, hidesOld: true });
  assert.deepEqual(new Set(patch.hidden), new Set([7, 2]));
  assert.deepEqual(waiting, new Set([9, 2]));
  assert.equal(patch.labels[QUANTUM_INDEX_BASE + 3], "Savings");
  assert.equal(patch.activeIndex, QUANTUM_INDEX_BASE + 3);
  // the new one's own name stays; kept shown, the old one isn't hidden but the primary still moves
  const kept = replaceSpendingPatch({ activeIndex: 2, hidden: [], labels: { 2: "A", [QUANTUM_INDEX_BASE + 3]: "B" } }, new Set(), { oldIndex: 2, newIndex: QUANTUM_INDEX_BASE + 3, hidesOld: false });
  assert.deepEqual(kept.patch.hidden, []);
  assert.equal(kept.patch.labels, undefined);
  assert.equal(kept.patch.activeIndex, QUANTUM_INDEX_BASE + 3);
  assert.equal(replaceSpendingPatch({ activeIndex: 0, hidden: [] }, new Set(), { oldIndex: 2, newIndex: 5, hidesOld: true }).patch.activeIndex, undefined);
});

await test("S3: a name keeps a replaced regular source shown; another account's always; quantum never (kUSDT too until K cf8b57dd)", () => {
  assert.equal(keepsReplacedShown({ index: 2, holdsName: true }), true);
  assert.equal(keepsReplacedShown({ index: 2, activeOwner: false }), true, "what it holds can't be told for another account");
  assert.equal(keepsReplacedShown({ index: 2 }), false);
  assert.equal(keepsReplacedShown({ index: QUANTUM_INDEX_BASE + 1, holdsName: true, activeOwner: false }), false);
  const replace = fnOf(app, "replaceSpendingAddress");
  assert.match(replace, /holdsName: holdsKachatNameCached\(source\), activeOwner: active,/);
  assert.doesNotMatch(replace, /kusdt/i);
  // the old address read once more: Kaspa beyond the send's own coins keeps it shown
  assert.match(replace, /const listed = await engine\.getUtxosWithCovenants\(\[source\], \{ includeJustSpent: true \}\);\n\s+if \(listed\.length && !sendEmptiesSource\(listed, spentOutpoints\)\) hidesOld = false;/);
  assert.match(replace, /setWaitingReceiveIndices\(waiting, owner\);/);
});

await test("S3: a waiting address comes back only on a coin no send holds", () => {
  const batch = fnOf(app, "spendingBalancesBatchSompi");
  assert.match(batch, /byAddress\.liveFunded = new Set\(excludeJustSpentUtxos\(coins\)\.filter\(\(coin\) => coin\.amount > 0\)\.map\(\(coin\) => coin\.address\)\);/);
  assert.match(app, /return batched\.liveFunded && !batched\.liveFunded\.has\(address\) \? 0 : Number\(batched\.get\(address\)\);/);
  assert.match(app, /const liveFunded = balances\.liveFunded;/);
});

await test("settle: emptied replaces (Tips From follows), else the slot shows; unknown outcomes reveal it hidden", () => {
  const settle = fnOf(app, "settleSpendingChange");
  assert.match(settle, /if \(sourceEmptied === true && Number\.isInteger\(sourceIndex\)\) \{\n\s+await replaceSpendingAddress\(sourceIndex, fresh, owner, \{ oldAddress: sourceAddress, spentOutpoints \}\);\n\s+followTipsFromChange\(sourceIndex, fresh\.index, owner\);/);
  assert.match(settle, /if \(primaryFollows\) rotatePrimarySpendingTo\(fresh, owner\); else revealSpendingChangeAddress\(fresh, owner\);/);
  assert.match(settle, /if \(Number\.isInteger\(sourceIndex\) && isQuantumIndex\(sourceIndex\)\) followTipsFromChange/);
  const plan = fnOf(app, "spendingChangePlan");
  assert.match(plan, /if \(mode === CHANGE_MODE\.fresh\) \{\n\s+upfront = ready \? await verifiedFreshQuantumSlot\(account\) : null;\n\s+if \(!upfront\) throw new Error\(QUANTUM_CHANGE_UNAVAILABLE\);/);
  assert.match(plan, /\? \(\) => \(claim \?\?= verifiedFreshQuantumSlot\(account\)\.catch\(\(\) => null\)\)/, "claimed once, from the send's own account");
  assert.match(plan, /if \(slot\) revealChangeSlotWaiting\(slot, owner\);/);
  assert.match(fnOf(app, "keepChangeVisibleIfOutcomeUnknown"), /note = revealChangeSlotWaiting/);
  const tips = fnOf(app, "followTipsFromChange");
  assert.match(tips, /!isQuantumIndex\(newIndex\)\) return;/);
  assert.match(tips, /if \(sources\[owner\] !== oldIndex\) return;/);
  // all four sends go through it
  assert.match(app, /spendingChangePlan\(sourceIndex, \{ purpose: "withdraw", destination, account, primaryFollows \}\)/);
  assert.match(app, /await spendingChangePlan\(sourceIndex, \{ purpose: "payment", account: sourceAccount \}\)/);
  assert.match(app, /await spendingChangePlan\(tip\.fundingIndex, \{ purpose: "payment", account: tipAccount \}\)/);
  assert.match(app, /await spendingChangePlan\(fundingIndex, \{ purpose: "payment", account: spendingAccount \}\)/);
  assert.doesNotMatch(app, /freshSpendingChangeAddress\(/);
  // a quantum Compound empties its source too
  assert.match(fnOf(app, "compoundQuantumSpending"), /sourceIndex: index, fresh, sourceEmptied: true, owner: account\.owner, primaryFollows,/);
});

await test("fresh slots K hands out by itself wait hidden; a shown reveal un-hides", () => {
  const state = { qMaxIndex: 1, hidden: [4] };
  const { patch, covered } = quantumChainEndHiddenPatch(state, 3);
  assert.deepEqual(covered, [QUANTUM_INDEX_BASE + 2, QUANTUM_INDEX_BASE + 3]);
  assert.equal(patch.qMaxIndex, 3);
  assert.deepEqual(new Set(patch.hidden), new Set([4, QUANTUM_INDEX_BASE + 2, QUANTUM_INDEX_BASE + 3]));
  assert.deepEqual(quantumChainEndHiddenPatch(state, 1), { patch: {}, covered: [] });
  assert.match(app, /writeQMaxIndex: \(qMaxIndex\) => raiseQuantumChainEndHidden\(qMaxIndex, owner\),/);
  assert.match(fnOf(app, "reserveFreshSpendingAddresses"), /raiseQuantumChainEndHidden\(last, account\.owner\);/);
  assert.match(fnOf(app, "revealSpendingChangeAddress"), /showSpendingSlotFor\(fresh\.index, owner\);/);
  assert.match(fnOf(app, "rotatePrimarySpendingTo"), /showSpendingSlotFor\(fresh\.index, owner\);/);
  // handed out on both chains since K cf8b57dd (Receive hands out quantum slots)
  assert.match(fnOf(app, "revealWaitingReceiveAddress"), /\n\s+noteHandedOutReceive\(index, owner\);/);
  assert.doesNotMatch(fnOf(app, "revealWaitingReceiveAddress"), /if \(!isQuantumIndex\(index\)\) noteHandedOutReceive/);
});

await test("S2: the one-time tidy waits for known rows and a complete names read; keeps what it must", () => {
  const rows = [
    { index: 0, hidden: false, used: true, kas: 0 },
    { index: 1, hidden: false, used: true, kas: 0 },
    { index: 2, hidden: false, used: true, kas: 3 },
    { index: 3, hidden: false, used: false, kas: 0 },
    { index: 4, hidden: true, used: null, kas: null },
  ];
  assert.deepEqual(emptyUsedTidyTargets(rows, new Set([0])), [1]);
  assert.equal(emptyUsedTidyTargets([...rows, { index: 5, hidden: false, used: null, kas: 0 }]), null, "a shown row's use unknown: later");
  assert.equal(emptyUsedTidyTargets([{ index: 6, hidden: false, used: true, kas: null }]), null, "a balance unknown: later");
  assert.equal(SPENDING_TIDY_KEY, "kachat-spending-auto-cleanup-v1");
  assert.match(app, /if \(batched && nameRead\.complete && tidyOwner === engine\.address && spendingTidyDue\(tidyOwner\)\) \{/);
  const read = fnOf(app, "readKachatOwnersOfNames");
  assert.match(read, /complete: answer\?\.complete === true/);
  assert.match(read, /return \{ owners: new Set\(await kachatOwnersOfNames\(addresses\)\), complete: false \};/, "without a complete read nothing acts on a name's absence");
  const tidy = fnOf(app, "hideEmptyUsedAddressesOnce");
  assert.match(tidy, /const keep = new Set\(\[state\.activeIndex\]\);/);
  assert.match(tidy, /if \(Number\.isInteger\(tipsFrom\)\) keep\.add\(tipsFrom\);/);
  assert.match(tidy, /for \(const row of rows\) if \(nameOwners\.has\(row\.address\)\) keep\.add\(row\.index\);/);
  assert.match(tidy, /if \(!targets\) return false;/, "unknown rows: not marked done");
});

// --- Receive -------------------------------------------------------------------------------------

await test("L9 / D5: Receive works its fresh address out once per opening, reveals after a second or a copy", () => {
  const open = fnOf(app, "openReceiveKaspaScreen");
  assert.match(open, /const sheet = walletReceiveFreshFor\(account\);/);
  assert.match(open, /\(sheet\.deciding \?\?= freshReceiveAddress\(\{ revealing: false \}\)\.catch\(\(\) => null\)\)/);
  assert.doesNotMatch(open, /freshReceiveAddress\(\{ revealing: true \}\)/);
  assert.match(open, /scheduleWalletReceiveReveal\(sheet, run\);/);
  assert.match(app, /const WALLET_RECEIVE_REVEAL_MS = 1000;/);
  assert.match(fnOf(app, "revealWalletReceiveFresh"), /const resolved = await freshReceiveAddress\(\{ revealing: true \}\)\.catch\(\(\) => null\);/);
  assert.match(fnOf(app, "openWalletReceive"), /walletReceiveFresh = null;/);
  assert.match(app, /if \(walletReceiveFresh\?\.address === target\) revealWalletReceiveFresh\(walletReceiveFresh\);/);
});

await test("M10: the QR never goes under 160; past that the screen scrolls", () => {
  assert.equal(RECEIVE_QR_MIN, 160);
  assert.equal(receiveQrFitSize(1000), 160);
  assert.equal(receiveQrFitSize(50), RECEIVE_QR_MAX - 50);
  assert.match(fnOf(app, "fitReceiveSwitcherQr"), /body\.classList\.toggle\("receive-scrolls", body\.scrollHeight - body\.clientHeight > 1\);/);
  assert.match(styles, /\.chatting-address-screen\.receive-switcher \.chatting-address-body\.receive-scrolls \{ overflow-y: auto;/);
});

// --- Reviews -------------------------------------------------------------------------------------

await test("Reviews: To and From with the picture, the name and the whole address", () => {
  const address = `kaspa:${"q".repeat(61)}`;
  const html = reviewPartyHtml({ label: "From", address, name: "alice", avatarHtml: '<span class="ss-review-party-avatar">A</span>' });
  assert.match(html, /^<div class="ss-review-row ss-review-party"><span class="ss-review-party-avatar">A<\/span><span class="ss-review-party-text"><span class="ss-review-label">From<\/span><strong class="ss-review-party-name">alice<\/strong><code class="ss-review-party-address">kaspa:q{61}<\/code><\/span><\/div>$/);
  assert.match(reviewPartyHtml({ label: "To", address, name: null }), /<strong class="ss-review-party-name" hidden><\/strong>/);
  assert.match(reviewPartyHtml({ label: "To", address: "<x>" }), /&lt;x&gt;/);
  assert.match(stepsCss, /\.ss-review-party-address \{[^}]*overflow-wrap: anywhere; word-break: break-all; \}/, "wraps anywhere, never cut");
  assert.match(stepsCss, /\.ss-review-party-avatar \{\n\s+flex: 0 0 44px; width: 44px; height: 44px;/);
  const party = fnOf(app, "sendReviewPartyHtml");
  assert.match(party, /if \(isRecipient\) \{ try \{ kachatProfileOpened\(clean\); \}/, "paying someone counts as looking at them");
  assert.match(party, /const shown = given \|\| reviewPartyUsername\(clean\) \|\| \(typed && !given \? "" : String\(fallbackName \|\| ""\)\.trim\(\)\) \|\| null;/);
  // Send Kaspa, a chat's Send KAS, a tip
  assert.match(app, /sendReviewPartyHtml\(\{ label: "To", address: sendKaspaRecipient \|\| "", name: sendKaspaRecipientName\(\), isRecipient: true \}\)/);
  assert.match(app, /sendReviewPartyHtml\(\{ label: "From", address: sendKaspaSourceAddress\(\) \|\| "", fallbackName: sendKaspaSourceTitle\(\) \}\)/);
  assert.match(app, /sendReviewPartyHtml\(\{ \.\.\.payContactName\(\), label: "To", isRecipient: true \}\)/);
  assert.match(app, /sendReviewPartyHtml\(\{ label: "From", address: paymentFundingAddress\(\) \|\| "", fallbackName: paySourceTitle\(\) \}\)/);
  assert.match(app, /sendReviewPartyHtml\(\{ label: "To", address: tip\.address, name: named \? tip\.shownName : null, isRecipient: true \}\)/);
  assert.match(app, /sendReviewPartyHtml\(\{ label: "From", address: tip\.fundingAddress \|\| engine\.address \|\| "", fallbackName: tipSourceTitle\(\) \}\)/);
  // both Cold Storage Reviews
  assert.match(app, /reviewPartyHtml: \(options\) => sendReviewPartyHtml\(options\),/);
  assert.equal((cold.match(/\$\{sendToRowHtml\(/g) || []).length, 2);
  assert.equal((cold.match(/\$\{sendFromRowHtml\(\)\}/g) || []).length, 2);
  assert.match(fnOf(cold, "sendFromRowHtml"), /fallbackName: "Cold Storage"/);
});

// --- Cold Storage --------------------------------------------------------------------------------

await test("L1: Cold Storage's Max leads with a 'Not confirmed' coin past the input cap", () => {
  const max = fnOf(kspt, "estimateMaxAmount");
  assert.equal((max.match(/quantumSourceCoins\(spendable, conflictingOutpointKey\(spendable\)\)/g) || []).length, 2, "quantum and regular alike");
  assert.doesNotMatch(max, /\.slice\(0, KSPT_MAX_INPUTS\)/);
});

await test("Cold Storage's messages in K's words", () => {
  for (const text of [
    "The scanned transaction isn't signed.",
    "The signed transaction has a different number of inputs, so it won't be broadcast.",
    "The signed transaction has a different number of outputs, so it won't be broadcast.",
    "The signed transaction's output ${index} doesn't match what was sent for signing, so it won't be broadcast.",
    "The signed transaction's input ${index} doesn't match what was sent for signing, so it won't be broadcast.",
    "Input ${index} wasn't signed, so the transaction won't be broadcast.",
    "A signature came back ${sigBytes?.length ?? 0} bytes long instead of 64, so the transaction won't be broadcast.",
    "Input ${index} was signed with a signature type that doesn't cover the whole transaction, so it won't be broadcast.",
  ]) assert.ok(kspt.includes(text), text);
  assert.doesNotMatch(kspt, /Scanned transaction is not signed|Unexpected signature length/);
  assert.match(cold, /send\.building \? "Building the transaction…" : "Build Unsigned Transaction"/);
  assert.match(cold, /"The scanned transaction isn't signed\."/);
});

console.log(`\nios 46bde0ad send: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
