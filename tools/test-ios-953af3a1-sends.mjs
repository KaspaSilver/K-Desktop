// K 953af3a1 (AUDIT_2026-12-21.md), sends and payments: a payment SlowSends gives up on loses its chat row (M7), the Still
// Waiting screen on the shared beat with the mempool asked before the coins (B3), Multi Send's emptied quantum addresses
// without a fresh slot, a fixed quantum From paying itself refused on To, and a gift request's Gifted following Raise the
// Fee (Lows).
//   node tools/test-ios-953af3a1-sends.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(repo, file), "utf8");
const app = read("ui/app.js");
/** A top-level function of ui/app.js on its own. */
const grab = (name, kind = "function") => {
  const at = app.indexOf(`\n${kind} ${name}(`);
  assert.ok(at > 0, name);
  return app.slice(at + 1, app.indexOf("\n}\n", at) + 2);
};
let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const memory = () => { const map = new Map(); return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }; };
const id = (c) => c.repeat(64);

globalThis.WebSocket = globalThis.WebSocket || class {};
const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });
const T = await import("../engine/transactions.js");
const W = await import("../engine/wallet.js");
const S = await import("../engine/slow-sends.js");
const N = await import("../engine/payment-notice.js");
const { createSlowSends } = await import("../ui/slow-sends.js");
const { KaspaEngine } = await import("../engine/index.js");
const { beatIntervalMs } = await import("../ui/foreground-beat.js");

// BIP39's own test phrase: public, nobody's account
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const chat = W.importMnemonic(kaspa, WORDS);
const to = W.deriveSpendingWallet(kaspa, WORDS, 7).address;
const spk = (address) => { const p = kaspa.payToAddressScript(address); return { version: 0, script: typeof p === "string" ? p : p.script }; };
let n = 0;
const coin = (address, kas) => ({ address, outpoint: { transactionId: (++n).toString(16).padStart(64, "0"), index: 0 }, amount: BigInt(Math.round(kas * 1e8)), scriptPublicKey: spk(address), blockDaaScore: 1n, isCoinbase: false });
function sentPayment() {
  const c = coin(chat.address, 10);
  const tx = kaspa.createTransaction([c], [{ address: to, amount: 300_000_000n }, { address: chat.address, amount: 700_000_000n - 3_000n }], 0n);
  return kaspa.signTransaction(tx, [new kaspa.PrivateKey(chat.privateKeyHex)], true);
}
const sources = { [chat.address.toLowerCase()]: null };
function watchedItem() {
  const signed = sentPayment();
  T.noteSubmittedTransaction(signed);
  return S.slowSendItem(T.submittedTransactionSnapshot(signed.id), { owner: chat.address, recipient: to, sources, now: Date.now() });
}

await test("B3: a waiting payment's look asks the mempool first, and reads no coins while a node holds it", async () => {
  const item = watchedItem();
  let coinReads = 0, mempool = true;
  const fake = {
    kaspa, requireSdk() {}, withRpc: async (fn) => fn({}),
    getUtxosWithCovenants: async () => { coinReads += 1; return [{ outpoint: { transactionId: item.txIds[0], index: 0 }, blockDaaScore: 5n }]; },
    getMempoolEntry: async () => (mempool ? { isOrphan: false } : null),
  };
  assert.equal(await KaspaEngine.prototype.slowSendLook.call(fake, item, { now: Date.now() }), "waiting");
  assert.equal(coinReads, 0, "no coin read while it waits");
  // out of the mempool: one coin read finds it in a block
  mempool = false;
  assert.deepEqual(await KaspaEngine.prototype.slowSendLook.call(fake, item, { now: Date.now() }), { landed: item.txIds[0] });
  assert.equal(coinReads, 1);
  // an orphan isn't a node holding it
  mempool = true;
  fake.getMempoolEntry = async () => ({ isOrphan: true });
  assert.deepEqual(await KaspaEngine.prototype.slowSendLook.call(fake, item, { now: Date.now() }), { landed: item.txIds[0] });
});

await test("B3: Still Waiting looks four times five seconds apart, then on the shared beat, never while hidden", async () => {
  let clock = 1_700_000_000_000;
  const waits = [];
  let looks = 0, answer = "waiting", hidden = false;
  const engine = { address: chat.address, kaspa, slowSendSnapshot: (t) => T.submittedTransactionSnapshot(t), slowSendLook: async () => { looks += 1; return answer; } };
  // the background watch's first sleep never ends: only the screen's looks run here
  let background = true;
  const wait = (ms) => { if (background) { background = false; return new Promise(() => {}); } waits.push(ms); clock += ms; return Promise.resolve(); };
  const slow = createSlowSends({ engine, storage: memory(), now: () => clock, wait });
  const signed = sentPayment();
  T.noteSubmittedTransaction(signed);
  const txid = String(signed.id).toLowerCase();
  slow.watch({ txid, owner: chat.address, recipient: to, sources });
  // its screen is up: the background watch leaves it to the screen
  slow.hold(txid);
  // after six looks: hidden for three seconds, then it lands
  let hiddenOnce = false;
  const open = () => { if (looks === 6 && !hiddenOnce) { hidden = true; hiddenOnce = true; } return true; };
  const isHidden = () => { if (hidden && waits.filter((ms) => ms === 1_000).length >= 3) { hidden = false; answer = { landed: txid }; } return hidden; };
  const result = await slow.stillWaiting(txid, open, { hidden: isHidden });
  assert.deepEqual(result, { landed: txid });
  assert.deepEqual(waits.slice(0, 4), [5_000, 5_000, 5_000, 5_000], "four quick looks");
  const beat = waits.slice(4).filter((ms) => ms !== 1_000);
  assert.ok(beat.length >= 2 && beat.every((ms) => ms >= 1_000 && ms <= beatIntervalMs() + 4_000), `then the beat: ${beat}`);
  assert.equal(waits.filter((ms) => ms === 1_000).length, 3, "hidden: waits, no look");
  assert.equal(looks, 7, "one look per wake, none while hidden");
  assert.equal(slow.pending(txid), null, "landed: no longer waiting");
  // a screen gone (or a newer look) stops it, with nothing more read
  const other = sentPayment();
  T.noteSubmittedTransaction(other);
  const second = String(other.id).toLowerCase();
  slow.watch({ txid: second, owner: chat.address, recipient: to, sources });
  slow.hold(second);
  answer = "waiting";
  looks = 0;
  let calls = 0;
  assert.equal(await slow.stillWaiting(second, () => (calls += 1) < 3, { hidden: () => false }), null);
  assert.equal(looks, 1);
});

await test("B3: both Still Waiting screens use it, with a round so an older look stops", () => {
  const start = app.indexOf("\nfunction showSendKaspaStillWaiting(");
  const fn = app.slice(start, app.indexOf("\n}\n", start));
  assert.match(fn, /const round = \+\+sendKaspaStillWaitingRound;/);
  assert.match(fn, /await slowSends\.stillWaiting\(txid, open\)/);
  assert.doesNotMatch(fn, /landing\(txid, 3_000\)/);
  const raise = read("ui/raise-fee.js");
  assert.match(raise, /const round = \+\+waitingRound;/);
  assert.match(raise, /await slowSends\.stillWaiting\(txid, open\)/);
  assert.doesNotMatch(raise, /landing\(txid, 3_000\)/);
});

/** dropSlowSendRows on its own, with what it reaches for. */
function dropper({ known = false, owner = chat.address, conversations }) {
  const store = memory(), noticesDropped = [], giftDropped = [], rendered = [];
  let persisted = 0;
  const ctx = {
    engine: { address: owner }, state: { conversations }, activeConversationId: conversations[0]?.id,
    isTransactionKnown: async ({ txid, afterRejection, trustNode }) => { assert.equal(afterRejection, true); assert.equal(trustNode, false); return known === true || known === txid; },
    lostPaymentTries: (w) => JSON.parse(store.getItem(`lost:${w}`) || "{}"), saveLostPaymentTries: (w, t) => store.setItem(`lost:${w}`, JSON.stringify(t)),
    withLostPaymentTry: N.withLostPaymentTry, dropUnsentPaymentNotice: (w, t) => noticesDropped.push([w, t]),
    lastMessageFor: (c) => c.messages.at(-1) || null, persistState: () => { persisted += 1; }, scheduleRenderChats: () => {},
    renderMessages: (c) => rendered.push(c.id), giftRequestManager: { sendDropped: (ids) => giftDropped.push(ids) },
  };
  const names = Object.keys(ctx);
  const run = new Function(...names, `${grab("dropSlowSendRows", "async function")} return dropSlowSendRows;`)(...names.map((k) => ctx[k]));
  return { run, store, noticesDropped, giftDropped, rendered, persisted: () => persisted };
}

await test("M7: a payment the network dropped loses its chat row, its tries are lost ones, and a gift request waits again", async () => {
  const a = id("a"), b = id("b");
  const row = { id: "m1", messageType: "payment", direction: "outgoing", txid: a.toUpperCase(), createdAt: 5 };
  const other = { id: "m2", messageType: "text", direction: "outgoing", txid: a, createdAt: 3 };
  const tip = { id: "m3", messageType: "payment", direction: "outgoing", txid: b, createdAt: 7 };
  const incoming = { id: "m4", messageType: "payment", direction: "incoming", txid: b, createdAt: 8 };
  const chatWith = { id: "c1", createdAt: 1, lastActivityAt: 5, messages: [other, row] };
  const own = { id: "c2", createdAt: 1, lastActivityAt: 8, messages: [tip, incoming] };
  const d = dropper({ conversations: [chatWith, own] });
  const item = { id: a, owner: chat.address, txIds: [a, b], chat: { conversationId: "c1", messageId: "m1" } };
  await d.run(item);
  assert.deepEqual(chatWith.messages.map((m) => m.id), ["m2"], "the payment row goes, nothing else");
  assert.deepEqual(own.messages.map((m) => m.id), ["m4"], "a tip filed in Your Address too");
  assert.equal(chatWith.lastActivityAt, 3);
  const tries = JSON.parse(d.store.getItem(`lost:${chat.address}`));
  assert.ok(N.lostPaymentTryAt(tries, a) != null && N.lostPaymentTryAt(tries, b) != null, "a notice read back never files it again");
  assert.deepEqual(d.noticesDropped, [[chat.address, a], [chat.address, b]]);
  assert.deepEqual(d.giftDropped, [[a, b]]);
  assert.deepEqual(d.rendered, ["c1"]);
  assert.equal(d.persisted(), 1);
});

await test("M7: never when the built-in REST API says a try was accepted, another account's, or one with no chat", async () => {
  const a = id("c"), b = id("d");
  const make = () => [{ id: "c1", createdAt: 1, messages: [{ id: "m1", messageType: "payment", direction: "outgoing", txid: a, createdAt: 5 }] }];
  for (const [label, options, item] of [
    ["accepted", { known: b }, { owner: chat.address, txIds: [a, b], chat: {} }],
    ["another account", { owner: "kaspa:someoneelse" }, { owner: chat.address, txIds: [a], chat: {} }],
    ["no chat", {}, { owner: chat.address, txIds: [a], chat: null }],
  ]) {
    const conversations = make();
    const d = dropper({ ...options, conversations });
    await d.run(item);
    assert.equal(conversations[0].messages.length, 1, label);
    assert.equal(d.store.getItem(`lost:${chat.address}`), null, label);
    assert.deepEqual(d.giftDropped, [], label);
  }
  // wired to the dropped hook
  assert.match(app, /dropped: \(item\) => \{[\s\S]{0,700}dropSlowSendRows\(item\)\.catch\(\(\) => \{\}\);\n {4}\},/);
});

const { createGiftRequestManager, GIFT_REQUESTS_KEY } = await import("../ui/gift-request-manager.js");
await test("L-Gifts: a gift request's Gifted follows Raise the Fee; a dropped gift's request waits again", async () => {
  const owner = "kaspa:owner", storage = memory();
  const rows = [
    { id: "r1", address: "kaspa:asker", message: "hi", mark: "m", at: 1, answer: { kind: "gifted", sompi: "100", txId: id("1") }, factsChecked: true },
    { id: "r2", address: "kaspa:asker2", message: "hi", mark: "m", at: 2, answer: { kind: "gifted", sompi: "50", txId: id("2") }, factsChecked: true },
    { id: "r3", address: "kaspa:asker3", message: "hi", mark: "m", at: 3, answer: { kind: "waiting" }, factsChecked: true },
  ];
  storage.setItem(`${owner}:${GIFT_REQUESTS_KEY}`, JSON.stringify({ requests: rows, deleted: [] }));
  const m = createGiftRequestManager({ account: () => owner, scopedKey: (k) => `${owner}:${k}`, privateKey: () => null, utxos: async () => [], virtualDaa: async () => 1n,
    history: async () => ({ transactions: [], complete: true }), submit: async () => {}, log: () => {} }, { storage, wait: async () => {} });
  m.sendReplaced(id("1").toUpperCase(), id("9"), 90n);
  const byId = () => Object.fromEntries(m.requests().map((r) => [r.id, r.answer]));
  assert.deepEqual(byId().r1, { kind: "gifted", sompi: "90", txId: id("9") });
  assert.deepEqual(byId().r2, { kind: "gifted", sompi: "50", txId: id("2") }, "another gift untouched");
  m.sendDropped([id("9"), id("7")]);
  assert.deepEqual(byId().r1, { kind: "waiting" });
  assert.deepEqual(byId().r2, { kind: "gifted", sompi: "50", txId: id("2") });
  assert.equal(JSON.parse(storage.getItem(`${owner}:${GIFT_REQUESTS_KEY}`)).requests.find((r) => r.id === "r1").answer.kind, "waiting", "saved");
  // the app's follow passes it on, for the signed-in account
  const replaced = [];
  const ctx = {
    engine: { address: chat.address }, state: { conversations: [], contacts: [] }, activeConversationId: null,
    saveLostPaymentTries: () => {}, withLostPaymentTry: N.withLostPaymentTry, withoutLostPaymentTry: N.withoutLostPaymentTry, lostPaymentTries: () => ({}),
    dropUnsentPaymentNotice: () => {}, slowSendAmountOf: () => 77n, kasTextFromSompi: String, applyMessagePatch: () => {}, renderMessages: () => {}, persistState: () => {},
    sendSpendingPaymentNotice: () => {}, giftRequestManager: { sendReplaced: (...args) => replaced.push(args) },
  };
  const names = Object.keys(ctx);
  const follow = new Function(...names, `${grab("followSlowSend")} return followSlowSend;`)(...names.map((k) => ctx[k]));
  follow({ owner: chat.address, chat: null }, id("1"), id("2"));
  assert.deepEqual(replaced, [[id("1"), id("2"), 77n]]);
  follow({ owner: "kaspa:other", chat: null }, id("1"), id("3"));
  assert.equal(replaced.length, 1, "another account's request list isn't this one");
});

await test("L-Sends: Multi Send with no fresh slot moves the primary and Tips From off the quantum addresses it emptied", () => {
  const Q = 1_000_000, owner = "kaspa:me";
  const run = ({ picks, used, changeOwner, primaryBefore, tipsFrom }) => {
    const rotated = [];
    const accountShellPrefs = { kaPostsTipSources: tipsFrom === undefined ? {} : { [owner]: tipsFrom, "kaspa:other": Q + 1 } };
    let saved = 0;
    const follow = new Function("isQuantumIndex", "rotatePrimarySpendingTo", "accountShellPrefs", "persistAccountShellPreferences",
      `${grab("followEmptiedQuantumPicks")} return followEmptiedQuantumPicks;`)((i) => Number.isInteger(i) && i >= Q, (fresh, o) => rotated.push([fresh.index, o]), accountShellPrefs, () => { saved += 1; });
    follow({ picks, used, changeOwner, primaryBefore, owner });
    return { rotated, tips: accountShellPrefs.kaPostsTipSources, saved };
  };
  const picks = [{ kind: "spending", index: Q + 1, address: "kaspa:q1" }, { kind: "spending", index: 2, address: "kaspa:r2" }, { kind: "chatting", index: null, address: "kaspa:me" }];
  // change back on a regular spending address: both go there
  let out = run({ picks, used: ["kaspa:q1", "kaspa:r2"], changeOwner: "kaspa:r2", primaryBefore: Q + 1, tipsFrom: Q + 1 });
  assert.deepEqual(out.rotated, [[2, owner]]);
  assert.equal(out.tips[owner], 2);
  assert.equal(out.tips["kaspa:other"], Q + 1, "another account's untouched");
  // back on the Chatting Address: Tips From goes there, the primary has no regular slot to go to
  out = run({ picks, used: ["kaspa:q1", "kaspa:me"], changeOwner: "kaspa:me", primaryBefore: Q + 1, tipsFrom: Q + 1 });
  assert.deepEqual(out.rotated, []);
  assert.equal(owner in out.tips, false);
  // nothing came back
  out = run({ picks, used: ["kaspa:q1"], changeOwner: null, primaryBefore: 2, tipsFrom: Q + 1 });
  assert.deepEqual([out.rotated, owner in out.tips], [[], false]);
  // a quantum pick it didn't spend from, or Tips From elsewhere: left as they are
  out = run({ picks, used: ["kaspa:r2"], changeOwner: "kaspa:r2", primaryBefore: Q + 1, tipsFrom: Q + 1 });
  assert.deepEqual([out.rotated, out.tips[owner], out.saved], [[], Q + 1, 0]);
  // wired: the branch with no fresh slot
  assert.match(app, /\} else \{\n\s+runPostSubmitStep\("Emptied address", \(\) => followEmptiedQuantumPicks\(\{ picks: sendKaspaPicks, used: result\.used, changeOwner: sent\.changeOwner, primaryBefore, owner \}\)\);/);
});

await test("L-Sends: a fixed quantum-protected From can't continue past To when it's paying itself", () => {
  const Q = 1_000_000;
  const make = ({ locked, index, from, recipient, multi = false }) => new Function("sendKaspaSourceLocked", "sendKaspaIsMulti", "sendKaspaCompound", "sendKaspaRecipient", "sendKaspaRule", "sendKaspaPicks",
    "sendKaspaSourceIndex", "isQuantumIndex", "sendKaspaSourceAddress",
    `${grab("sendKaspaQuantumPaysItself")}\n${grab("sendKaspaLockedQuantumPaysItself")} return sendKaspaLockedQuantumPaysItself;`)(
    locked, () => multi, false, recipient, null, [], index, (i) => Number.isInteger(i) && i >= Q, () => from)();
  assert.equal(make({ locked: true, index: Q + 3, from: "kaspa:qq", recipient: "KASPA:QQ" }), true);
  assert.equal(make({ locked: false, index: Q + 3, from: "kaspa:qq", recipient: "kaspa:qq" }), false, "From is shown then, and refuses it there");
  assert.equal(make({ locked: true, index: 3, from: "kaspa:rr", recipient: "kaspa:rr" }), false, "a regular address may pay itself");
  assert.equal(make({ locked: true, index: Q + 3, from: "kaspa:qq", recipient: "kaspa:other" }), false);
  assert.match(app, /canContinue: \(\) => Boolean\(sendKaspaRecipient\) && !sendKaspaLockedQuantumPaysItself\(\),/);
  assert.match(app, /data-send-kaspa-to-self-note hidden>A quantum-protected address can't be used here\.</);
  assert.match(app, /!sendKaspaRecipient \|\| sendKaspaLockedQuantumPaysItself\(\)\) return;/);
});

console.log(`\n${passed} passed`);
