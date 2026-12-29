// A payment you sent from another device shows in the chat here, with its memo (owner, 2026-12-07: a 0.2 KAS gift with a
// memo sent from the phone never showed on Desktop). K reads its own sent payments on every sync
// (fetchOutgoingPayments); Desktop read them only once, when an account was restored. Now the chat's payment read files
// them too: from this wallet's Chatting Address, paying the contact, not a message's own transaction, never one already
// here. A payment From a spending address comes through K's payment_notice, as before. A sent payment filed this way
// answers the person's gift request at once (noteGifts).
//
//   node tools/test-sent-payments-sync.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
globalThis.localStorage = new MemoryStorage();
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });

const { syncIncomingPaymentsFromRest, invalidatePaymentPages } = await import("../engine/sync.js");
const { createGiftRequestManager, GIFT_REQUESTS_KEY } = await import("../ui/gift-request-manager.js");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

const wallet = "kaspa:qzk2jrk7wq3zdw2n0260v87fglky82cg5u3pwy73wpktk3u864yecm5djll40";
const contact = { id: "c1", address: "kaspa:qzh3q38cc7k9ywmcv2kx6m2ajxgf6gkexqqhwkhxth887d2puj2s6ah2epnet" };
const hex = (text) => Buffer.from(text, "utf8").toString("hex");
const T = 1_800_000_000_000;
const sent = (txid, { to = contact.address, sompi = 20_000_000, payload = "", from = wallet, at = T } = {}) => ({
  transaction_id: txid, block_time: at, payload,
  inputs: [{ previous_outpoint_address: from, previous_outpoint_amount: 100_000_000 }],
  outputs: [{ amount: sompi, script_public_key_address: to }, { amount: 79_000_000, script_public_key_address: from }],
});
const run = (txs, extra = {}) => {
  globalThis.fetch = async () => ({ ok: true, json: async () => txs });
  invalidatePaymentPages(); // a page is kept 30 s per address
  return syncIncomingPaymentsFromRest({ conversationId: "conv", contact, walletAddress: wallet, includeSent: true, ...extra });
};

await test("a chat payment sent from the phone is filed as Sent, with its memo read back with the seed", async () => {
  const payload = hex("kchat:1:pay:") + "abcdef";
  const result = await run([sent("a1".repeat(32), { payload })], {
    decryptSent: async (encryptedHex, address) => {
      assert.equal(encryptedHex, "abcdef");
      assert.equal(address, contact.address, "sealed to them");
      return JSON.stringify({ type: "payment", message: "Welcome to K" });
    },
  });
  assert.equal(result.messages.length, 1);
  const [row] = result.messages;
  assert.equal(row.direction, "outgoing");
  assert.equal(row.text, "Sent 0.2 KAS — Welcome to K");
  assert.equal(row.paymentAmountKas, "0.2");
  assert.equal(row.messageType, "payment");
  assert.equal(row.txid, "a1".repeat(32));
});

await test("a plain send to them is filed too, without a memo", async () => {
  const result = await run([sent("a2".repeat(32))]);
  assert.equal(result.messages[0]?.text, "Sent 0.2 KAS");
});

await test("never a message's own transaction, one already here, one to someone else, or one not from this wallet", async () => {
  const handshake = sent("b1".repeat(32), { payload: hex("ciph_msg:1:handshake:") + "00" });
  const knownTx = sent("b2".repeat(32));
  const elsewhere = sent("b3".repeat(32), { to: wallet.replace("ll40", "ll41") });
  const result = await run([handshake, knownTx, elsewhere], { knownTxids: ["b2".repeat(32)] });
  assert.equal(result.messages.length, 0);
});

await test("asked for only when the chat has no payment of this device's on its way", async () => {
  const off = await run([sent("c1".repeat(32))], { includeSent: false });
  assert.equal(off.messages.length, 0);
  const app = read("ui/app.js");
  assert.match(app, /const includeSent = !\(conversationEntry\.messages \|\| \[\]\)\.some\(\(m\) => m\.direction === "outgoing" && isPaymentLikeMessage\(m\) && !m\.txid && m\.status !== MESSAGE_STATUSES\.FAILED && !isLeftoverSend\(m\)\);/);
  assert.match(app, /ownAddresses: ownWalletAddressSet\(\),\s+includeSent,/);
  assert.match(app, /if \(incoming\.direction === "incoming" && incoming\.chatPayment && !catchUp/, "your own payment never rings");
  assert.match(read("engine/index.js"), /decryptSent = this\.privateKeyHex \? \(encryptedHex, address, options\) => this\.decryptSentMessage\(encryptedHex, address, options\) : null;/);
});

await test("a sent payment filed in the chat answers the person's gift request at once", async () => {
  const owner = "kaspa:qrowner";
  const storage = new MemoryStorage();
  storage.setItem(`${owner}:${GIFT_REQUESTS_KEY}`, JSON.stringify({ requests: [
    { id: "r1", address: contact.address, message: "hi", mark: "m", at: T - 60_000, answer: { kind: "waiting" } },
  ], deleted: [] }));
  const told = [];
  const m = createGiftRequestManager({ account: () => owner, scopedKey: (base) => `${owner}:${base}`, onGifted: (r) => told.push(r.id), log: () => {} }, { storage });
  m.noteGifts(contact.address.toUpperCase(), [{ txId: "A1".repeat(32), sompi: 20_000_000n, at: T }]);
  assert.deepEqual(m.requests()[0].answer, { kind: "gifted", sompi: "20000000", txId: "a1".repeat(32) });
  assert.deepEqual(told, ["r1"]);
  m.noteGifts(contact.address, [{ txId: "a1".repeat(32), sompi: 20_000_000n, at: T }]);
  assert.equal(told.length, 1, "once");
  assert.match(read("ui/app.js"), /giftRequestManager\?\.noteGifts\(contact\.address, \[\{ txId: incoming\.txid, sompi: kasToSompi\(incoming\.paymentAmountKas\) \?\? 0n, at: message\.createdAt \}\]\);/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
