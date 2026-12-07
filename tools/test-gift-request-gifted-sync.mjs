// A gift request's Gifted, on every device (owner, 2026-12-07: "do we not have cross sync when it comes to gift requests
// on whether or not you have given a gift"): a payment from one of this account's addresses to the asker after they
// asked is found on the network and marks their request Gifted, whichever device sent it. Each payment answers one
// request; a payment from someone else, or one before the request, marks nothing.
//
//   node tools/test-gift-request-gifted-sync.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { createGiftRequestManager, GIFT_REQUESTS_KEY } from "../ui/gift-request-manager.js";

Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const ownerKey = new Uint8Array(32).fill(0x07);
const owner = addressOf(schnorr.getPublicKey(ownerKey)).toLowerCase();
const asker = addressOf(schnorr.getPublicKey(new Uint8Array(32).fill(0x09))).toLowerCase();
const spending = addressOf(schnorr.getPublicKey(new Uint8Array(32).fill(0x0c))).toLowerCase();
const stranger = addressOf(schnorr.getPublicKey(new Uint8Array(32).fill(0x0d))).toLowerCase();
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const T0 = 1_800_000_000_000;
const payment = (txId, from, to, sompi, at) => ({
  transaction_id: txId, block_time: at, is_accepted: true,
  inputs: [{ previous_outpoint_address: from }], outputs: [{ script_public_key_address: to, amount: String(sompi) }, { script_public_key_address: from, amount: "5" }],
});
function owning(requests, askerHistory, { onGifted = () => {} } = {}) {
  const storage = memoryStorage();
  storage.setItem(`${owner}:${GIFT_REQUESTS_KEY}`, JSON.stringify({ requests, deleted: [] }));
  const m = createGiftRequestManager({
    account: () => owner, scopedKey: (base) => `${owner}:${base}`, privateKey: () => ownerKey,
    utxos: async () => [], virtualDaa: async () => 1n,
    history: async (address) => (address === asker ? { transactions: askerHistory, complete: true } : { transactions: [], complete: true }),
    submit: async () => { throw new Error("nothing is sent"); }, markOwn: () => {}, verifiedUsername: async () => null,
    isBlocked: () => false, log: () => {}, ownAddresses: () => new Set([owner, spending]), onGifted,
  }, { storage, wait: async () => {}, now: () => T0 + 86_400_000 });
  return m;
}
const waiting = (id, at) => ({ id, address: asker, message: "hi", mark: "m", at, answer: { kind: "waiting" }, factsChecked: true });

await test("a gift sent from another device, or another From address, marks the request Gifted here", async () => {
  const told = [];
  const m = owning([waiting("r1", T0)], [payment("aa".repeat(32), spending, asker, 150_000_000n, T0 + 60_000)], { onGifted: (r) => told.push(r.id) });
  await m.refresh({ force: true });
  const [row] = m.requests();
  assert.deepEqual(row.answer, { kind: "gifted", sompi: "150000000", txId: "aa".repeat(32) });
  assert.deepEqual(told, ["r1"], "the app moves the chat to Chats");
});

await test("each payment answers one request: the newest before it", async () => {
  const m = owning([waiting("r2", T0 + 120_000), waiting("r1", T0)], [
    payment("aa".repeat(32), owner, asker, 100n, T0 + 60_000),
    payment("bb".repeat(32), owner, asker, 200n, T0 + 180_000),
  ]);
  await m.refresh({ force: true });
  const by = Object.fromEntries(m.requests().map((r) => [r.id, r.answer]));
  assert.equal(by.r1.txId, "aa".repeat(32));
  assert.equal(by.r2.txId, "bb".repeat(32));
});

await test("a payment from someone else, one from before the request, or one already counted marks nothing", async () => {
  const m = owning([waiting("r1", T0), { ...waiting("r0", T0 - 600_000), answer: { kind: "gifted", sompi: "1", txId: "cc".repeat(32) } }], [
    payment("dd".repeat(32), stranger, asker, 100n, T0 + 60_000),
    payment("ee".repeat(32), owner, asker, 100n, T0 - 60_000),
    payment("cc".repeat(32), owner, asker, 100n, T0 + 30_000),
  ]);
  await m.refresh({ force: true });
  assert.equal(m.requests().find((r) => r.id === "r1").answer.kind, "waiting");
});

await test("the app gives the manager this account's addresses and moves the chat on a gift found", () => {
  const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
  assert.match(app, /ownAddresses: \(\) => ownWalletAddressSet\(\),/);
  assert.match(app, /onGifted: \(request\) => \{ acceptChat\(request\.address\); renderChats\(\); rerenderGiftRequestRows\(request\.address\); \},/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
