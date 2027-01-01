// K 5.6 47463893 (owner 2026-12-17): slow sends and Raise the Fee. A payment out and not in a block yet says Still
// Waiting, and its fee can be raised with the same coins (submitTransactionReplacement), so only one of the two can land.
// engine/slow-sends.js (the math and the build), ui/slow-sends.js (the watch), ui/raise-fee.js and the app's wiring.
// Plain node, from the repo root:
//   node tools/test-ios-5-6-slow-sends.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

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
const S = await import("../engine/slow-sends.js");
const { createSlowSends } = await import("../ui/slow-sends.js");

// BIP39's own test phrase: public, nobody's account
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const chat = W.importMnemonic(kaspa, WORDS);
const s0 = W.deriveSpendingWallet(kaspa, WORDS, 0);
const to = W.deriveSpendingWallet(kaspa, WORDS, 7).address;
const spk = (address) => { const p = kaspa.payToAddressScript(address); return { version: 0, script: typeof p === "string" ? p : p.script }; };
let n = 0;
const coin = (address, kas) => ({ address, outpoint: { transactionId: (++n).toString(16).padStart(64, "0"), index: 0 }, amount: BigInt(Math.round(kas * 1e8)), scriptPublicKey: spk(address), blockDaaScore: 1n, isCoinbase: false });

/** A signed payment from the Chatting Address: 3 KAS to `to`, the rest back, at a low fee. */
function sentPayment({ change = true, payload = "" } = {}) {
  const c = coin(chat.address, 10);
  const outputs = [{ address: to, amount: 300_000_000n }];
  if (change) outputs.push({ address: chat.address, amount: 1_000_000_000n - 300_000_000n - 3_000n });
  const tx = kaspa.createTransaction([c], change ? outputs : [{ address: to, amount: 1_000_000_000n - 3_000n }], 0n, payload || undefined);
  return kaspa.signTransaction(tx, [new kaspa.PrivateKey(chat.privateKeyHex)], true);
}
const sources = { [chat.address.toLowerCase()]: null, [s0.address.toLowerCase()]: 0 };

await test("a send is noted as it goes out, and a plain one becomes a slow send to watch", () => {
  const signed = sentPayment({ payload: "6b6368" });
  T.noteSubmittedTransaction(signed);
  const snap = T.submittedTransactionSnapshot(signed.id);
  assert.equal(snap.id, String(signed.id).toLowerCase());
  assert.equal(snap.inputs[0].address, chat.address);
  assert.equal(snap.payload, "6b6368");
  const item = S.slowSendItem(snap, { owner: chat.address, recipient: to, sources });
  assert.equal(item.txIds.length, 1);
  assert.equal(S.slowSendSompi(item), 300_000_000n);
  assert.equal(S.slowSendFee(item), 3_000n);
  assert.equal(item.coins[0].spendingIndex, null);
  // a coin on an address that isn't the account's, or three outputs: not rebuilt here
  assert.equal(S.slowSendItem(snap, { owner: chat.address, recipient: to, sources: { [s0.address.toLowerCase()]: 0 } }), null);
  assert.equal(S.slowSendItem({ ...snap, outputs: [...snap.outputs, snap.outputs[0]] }, { owner: chat.address, recipient: to, sources }), null);
  assert.equal(S.slowSendOutputAddress(kaspa, item.outputs[0]), to);
});

await test("a higher fee comes out of what's left over, or out of the amount when nothing is (never a swap's deposit)", () => {
  const item = S.slowSendItem(T.snapshotSdkTransaction(sentPayment()), { owner: chat.address, recipient: to, sources });
  const raised = S.slowSendOutputsAtFee(item, 50_000n);
  assert.equal(raised[0].sompi, "300000000");
  assert.equal(BigInt(raised[1].sompi), BigInt(item.outputs[1].sompi) - 47_000n);
  assert.equal(S.slowSendOutputsAtFee(item, 2_000n), null, "never lower");
  const single = S.slowSendItem(T.snapshotSdkTransaction(sentPayment({ change: false })), { owner: chat.address, recipient: to, sources });
  assert.equal(BigInt(S.slowSendOutputsAtFee(single, 50_000n)[0].sompi), 1_000_000_000n - 50_000n);
  assert.equal(S.slowSendOutputsAtFee({ ...single, keepsAmount: true }, 50_000n), null);
});

await test("a node takes it only at a higher rate; the quote's least replaces it, and the suggestion follows the network", () => {
  const item = S.slowSendItem(T.snapshotSdkTransaction(sentPayment()), { owner: chat.address, recipient: to, sources });
  assert.equal(S.slowSendReplaces(kaspa, item, 3_010n), false);
  const quote = S.slowSendQuote(kaspa, item, { priority: { feerate: 10, seconds: 1 }, normal: { feerate: 1, seconds: 60 } });
  assert.ok(S.slowSendReplaces(kaspa, item, quote.least));
  assert.ok(quote.suggested >= quote.least && quote.suggested <= quote.most);
  assert.ok(quote.suggested >= 6_000n, "at least twice what it pays");
  assert.equal(quote.seconds, null, "under every bucket: nobody can say");
  assert.match(S.slowSendWaitingText(null), /still waiting to get into a block/);
  assert.match(S.slowSendWaitingText(3 * 3600), /about 3 hours/);
});

await test("the raise spends the very same coins, signed, paying the new fee", () => {
  const signed = sentPayment();
  const item = S.slowSendItem(T.snapshotSdkTransaction(signed), { owner: chat.address, recipient: to, sources });
  const outputs = S.slowSendOutputsAtFee(item, 60_000n);
  const raised = S.buildRaisedSlowSend(kaspa, item, outputs, { [chat.address]: { privateKey: chat.privateKeyHex } });
  const before = [...signed.inputs].map((i) => `${i.previousOutpoint.transactionId}:${i.previousOutpoint.index}`);
  const after = [...raised.inputs].map((i) => `${i.previousOutpoint.transactionId}:${i.previousOutpoint.index}`);
  assert.deepEqual(after, before);
  assert.notEqual(raised.id, signed.id);
  assert.equal(S.slowSendFee({ ...item, outputs: T.snapshotSdkTransaction(raised).outputs }), 60_000n);
  assert.ok([...raised.inputs].every((i) => String(i.signatureScript).length > 100));
  assert.throws(() => S.buildRaisedSlowSend(kaspa, item, outputs, {}), /Could not derive/);
});

await test("the watch: waiting, raised, the row follows the try that counts, then through", async () => {
  let clock = 1_000_000;
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const signed = sentPayment();
  T.noteSubmittedTransaction(signed);
  const id = String(signed.id).toLowerCase();
  let answer = "waiting";
  const raisedWith = [];
  const engine = {
    address: chat.address, kaspa,
    slowSendSnapshot: (txid) => T.submittedTransactionSnapshot(txid),
    slowSendLook: async () => answer,
    slowSendCoinsThere: async () => true,
    getFeeEstimate: async () => ({ priority: { feerate: 2, seconds: 1 }, normal: { feerate: 1, seconds: 30 } }),
    raiseSlowSend: async ({ item, outputs }) => { raisedWith.push(outputs); return "f".repeat(64); },
  };
  const told = [], follows = [], settled = [];
  const slow = createSlowSends({ engine, storage, now: () => clock, wait: async (ms) => { clock += ms; }, hooks: {
    tell: (item, o) => told.push(o.rings), follow: (item, a, b) => follows.push([a, b]), settled: (item) => settled.push(item.id),
  } });
  const item = slow.watch({ txid: id, owner: chat.address, recipient: to, sources });
  assert.ok(item);
  assert.ok(store.has(`kachat-slow-sends-v1-${chat.address.toLowerCase()}`), "saved for a reload");
  assert.equal(await slow.landing(id, 2_000), "waiting");
  slow.leave(item.id);
  assert.deepEqual(told, [false], "left on Still Waiting: a quiet row in the bell");
  const quote = await slow.quote(slow.pending(id));
  const next = await slow.raise(item.id, quote.suggested, {});
  assert.equal(next, "f".repeat(64));
  assert.deepEqual(follows, [[id, next]]);
  assert.deepEqual(slow.pending(next).txIds, [id, next]);
  assert.equal(S.slowSendFee(slow.pending(next)), quote.suggested);
  answer = { landed: next };
  assert.deepEqual(await slow.landing(next, 2_000), { landed: next });
  assert.equal(slow.pending(id), null);
  assert.deepEqual(settled, [id]);
});

await test("a raise refused: landed already, spent on by a later send, or not enough left", async () => {
  const signed = sentPayment();
  T.noteSubmittedTransaction(signed);
  const id = String(signed.id).toLowerCase();
  let answer = "waiting";
  const engine = { address: chat.address, kaspa, slowSendSnapshot: (t) => T.submittedTransactionSnapshot(t), slowSendLook: async () => answer, getFeeEstimate: async () => null, raiseSlowSend: async () => "e".repeat(64) };
  const slow = createSlowSends({ engine, storage: null, wait: async () => {} });
  slow.watch({ txid: id, owner: chat.address, recipient: to, sources });
  await assert.rejects(slow.raise(id, 10n ** 12n, {}), /isn't enough left/);
  // a later send spends what it left over
  const child = kaspa.signTransaction(kaspa.createTransaction([{ address: chat.address, outpoint: { transactionId: id, index: 1 }, amount: 699_997_000n, scriptPublicKey: spk(chat.address), blockDaaScore: 0n, isCoinbase: false }], [{ address: to, amount: 100_000_000n }, { address: chat.address, amount: 599_990_000n }], 0n), [new kaspa.PrivateKey(chat.privateKeyHex)], true);
  T.noteSubmittedTransaction(child);
  assert.equal(slow.pending(id).isSpentOn, true);
  await assert.rejects(slow.raise(id, 60_000n, {}), /uses what's left over/);
  answer = { landed: id };
  await assert.rejects(slow.raise(id, 60_000n, {}), /just went through/);
  assert.equal(slow.pending(id), null);
});

// 5.6 (32): a raise is kept before it goes out, so a closed tab still knows it
function watched(raiseSlowSend, { answer = () => "waiting" } = {}) {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const signed = sentPayment();
  T.noteSubmittedTransaction(signed);
  const id = String(signed.id).toLowerCase();
  const follows = [];
  const engine = { address: chat.address, kaspa, slowSendSnapshot: (t) => T.submittedTransactionSnapshot(t), slowSendLook: async (item) => answer(item), getFeeEstimate: async () => null, raiseSlowSend };
  // the background watch never wakes: only the raise is looked at here
  const make = () => createSlowSends({ engine, storage, wait: () => new Promise(() => {}), hooks: { follow: (item, a, b) => follows.push([a, b]) } });
  const slow = make();
  slow.watch({ txid: id, owner: chat.address, recipient: to, sources });
  return { slow, id, follows, make, saved: () => JSON.parse([...store.values()][0])[0] };
}
const NEW = "f".repeat(64), OTHER = "e".repeat(64);

await test("the tab closed before the node answered: the raised one is known after a reload, and followed once it lands", async () => {
  let landed = null;
  const w = watched(({ onSigned }) => { onSigned(NEW.toUpperCase()); return new Promise(() => {}); }, { answer: () => (landed ? { landed } : "waiting") });
  void w.slow.raise(w.id, 60_000n, {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(w.saved().txIds, [w.id, NEW]);
  assert.equal(w.saved().follows, w.id, "the row stays on the one before until one lands");
  assert.equal(S.slowSendFee(w.saved()), 60_000n);
  const after = w.make();
  assert.equal(S.slowSendShownId(after.pending(NEW)), w.id);
  landed = NEW;
  assert.deepEqual(await after.landing(w.id, 1_000), { landed: NEW });
  assert.deepEqual(w.follows, [[w.id, NEW]]);
});

await test("a raise the node refuses: the payment as it was, its id still known; the next raise counts", async () => {
  const next = [NEW, OTHER, NEW];
  let refuse = true;
  const w = watched(async ({ onSigned }) => { const txid = next.shift(); onSigned(txid); if (refuse) throw new Error("rejected: already in the mempool"); return txid; });
  await assert.rejects(w.slow.raise(w.id, 60_000n, {}), /needs a higher fee/);
  assert.equal(S.slowSendFee(w.slow.pending(w.id)), 3_000n, "its own fee again");
  assert.equal(S.slowSendShownId(w.slow.pending(w.id)), w.id);
  assert.deepEqual(w.slow.pending(w.id).txIds, [w.id, NEW]);
  await assert.rejects(w.slow.raise(w.id, 70_000n, {}), /needs a higher fee/);
  refuse = false;
  assert.equal(await w.slow.raise(w.id, 60_000n, {}), NEW);
  const item = w.slow.pending(w.id);
  assert.deepEqual(item.txIds, [w.id, OTHER, NEW], "the one that counts is the newest");
  assert.equal(item.amounts.length, 3);
  assert.equal(S.slowSendShownId(item), NEW);
  assert.equal(S.slowSendFee(item), 60_000n);
  assert.deepEqual(w.follows, [[w.id, NEW]]);
});

await test("not signed, or its answer lost", async () => {
  const locked = watched(async () => { throw new Error("Sign in again to do this."); });
  const before = JSON.stringify(locked.saved());
  await assert.rejects(locked.slow.raise(locked.id, 60_000n, {}), /Sign in again/);
  assert.equal(JSON.stringify(locked.saved()), before);
  const lost = watched(async ({ onSigned }) => { onSigned(NEW); throw Object.assign(new Error("timed out"), { answerLost: true, txid: NEW }); });
  assert.equal(await lost.slow.raise(lost.id, 60_000n, {}), NEW);
  assert.deepEqual(lost.saved().txIds, [lost.id, NEW]);
  assert.equal(lost.saved().follows, lost.id);
});

await test("the engine gives the id before it submits; the current fee, or less, is too low, never not enough", async () => {
  const { KaspaEngine } = await import("../engine/index.js");
  const item = S.slowSendItem(T.snapshotSdkTransaction(sentPayment()), { owner: chat.address, recipient: to, sources });
  const order = [];
  const fake = { requireSdk() {}, connect: async () => {}, address: chat.address, privateKeyHex: chat.privateKeyHex, kaspa,
    withRpc: async (fn) => fn({ submitTransactionReplacement: async ({ transaction }) => { order.push(["submit", String(transaction.id)]); return { transactionId: transaction.id }; } }) };
  const txid = await KaspaEngine.prototype.raiseSlowSend.call(fake, { item, outputs: S.slowSendOutputsAtFee(item, 60_000n), onSigned: (id) => order.push(["signed", id]) });
  assert.deepEqual(order, [["signed", txid], ["submit", txid]]);
  const w = watched(async () => NEW);
  for (const fee of [3_000n, 2_000n]) await assert.rejects(w.slow.raise(w.id, fee, {}), /needs a higher fee/);
});

await test("the app: Send Kaspa waits for a block then says Still Waiting; chat payments watched; Raise the Fee from details and the bell", () => {
  assert.match(app, /sendFn: \(args\) => sendKaspaSendAndWatch\(args, async/);
  assert.match(app, /slowSends\.landing\(txid, 10_000\)/);
  assert.match(app, /showSendKaspaStillWaiting\(sent\)/);
  assert.match(app, /sendKaspaSwipe\.setWaiting\(\{ text: slowSendWaitingText/);
  assert.match(app, /chat: \{ conversationId: conversationEntry\.id, messageId: liveMessage\.id, tells: spendingFunded, contact: contact\.address, memo \}/);
  assert.match(app, /if \(slow\) choices\.push\(\{ id: "raise", title: "Raise the Fee"/);
  assert.match(app, /notif\.targetKind === "slowSend"/);
  assert.match(app, /"Your Payment Is Still Waiting"/);
  assert.match(app, /"Your Payment Didn't Go Through"/);
  const swipe = read("ui/send-kaspa-components.js");
  assert.match(swipe, /still \? "Still Waiting"/);
  assert.match(swipe, /data-sk-swipe-raise>Raise the Fee</);
  assert.match(swipe, /data-sk-swipe-leave>Leave It</);
  const raise = read("ui/raise-fee.js");
  assert.match(raise, /Nothing was left over from this payment, so the extra fee comes out of the amount\./);
  assert.match(raise, /askHighFee/);
  const engineSrc = read("engine/index.js");
  assert.match(engineSrc, /rpc\.submitTransactionReplacement\(\{ transaction: tx \}\)/);
});

console.log(`ios 5.6 slow sends: ${passed} passed`);
