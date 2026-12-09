// K deca63f2 (5.5.1 (5)): a gift request's push reads the pot again until the request is in (owner, 2026-12-09: the
// push came, tapping it did nothing, and the request showed only after a restart). The push comes once the request
// is accepted and the REST API often lists it seconds later: reads now, then after 3, 5, 8, 15, 30, 60 and 120 s,
// stopping once it's in. A tap waits up to 25 s for it, then opens the asker's chat.
//
//   node tools/test-ios-deca63f2.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { GiftRequestPot, makeGiftRequestNote, sealGiftRequestNote, GIFT_REQUEST_TAGS } from "../engine/gift-request.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { hex } from "../engine/kachat-names/codec.js";
import { createGiftRequestManager, GIFT_REQUEST_FOLLOW_WAITS, GIFT_REQUEST_TAP_WAIT_MS } from "../ui/gift-request-manager.js";

Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

const ownerKey = new Uint8Array(32).fill(0x07), askerKey = new Uint8Array(32).fill(0x09);
const owner = addressOf(schnorr.getPublicKey(ownerKey)), asker = addressOf(schnorr.getPublicKey(askerKey));
const pot = GiftRequestPot.forAddress(owner);
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const TX = "ab".repeat(32);
const askTx = () => ({
  transaction_id: TX, block_time: Date.now() - 5_000, is_accepted: true,
  payload: hex(sealGiftRequestNote(makeGiftRequestNote({ pot: pot.address, address: asker, message: "hi", mark: "1111111111111111", key: askerKey }), { owner: pot.owner, senderKey: askerKey })),
  inputs: [{ previous_outpoint_address: pot.address, signature_script: `04${GIFT_REQUEST_TAGS.ask}4c73${"00".repeat(115)}` }], outputs: [],
});

/** A manager whose pot history lists the request from read number `listedFrom` on (1 = the first read). */
function manager({ listedFrom, account = () => owner, clock } = {}) {
  let reads = 0;
  const waited = [];
  let t = 0;
  const m = createGiftRequestManager({
    account, scopedKey: (base) => `${owner}:${base}`, privateKey: () => ownerKey,
    utxos: async () => [], virtualDaa: async () => 1n,
    history: async (address) => {
      if (address !== pot.address) return { transactions: [], complete: true };
      reads += 1;
      return { transactions: reads >= listedFrom ? [askTx()] : [], complete: true };
    },
    submit: async () => { throw new Error("nothing is sent"); }, markOwn: () => {}, verifiedUsername: async () => null,
    isBlocked: () => false, log: () => {}, ownAddresses: () => new Set([owner]), onWaiting: () => {},
  }, { storage: memoryStorage(), wait: async (ms) => { waited.push(ms); t += ms; await new Promise((resolve) => setImmediate(resolve)); }, now: clock || (() => 1_800_000_000_000 + t) });
  return { m, reads: () => reads, waited };
}

await test("the waits: now, then 3, 5, 8, 15, 30, 60 and 120 seconds; a tap waits up to 25 s", () => {
  assert.deepEqual(GIFT_REQUEST_FOLLOW_WAITS, [0, 3, 5, 8, 15, 30, 60, 120]);
  assert.equal(GIFT_REQUEST_TAP_WAIT_MS, 25_000);
});

await test("a push whose request is listed on the third read: read three times, then it's in", async () => {
  const { m, reads, waited } = manager({ listedFrom: 3 });
  assert.equal(m.knows(TX), false);
  assert.equal(await m.follow(TX.toUpperCase()), true);
  assert.equal(reads(), 3);
  assert.deepEqual(waited, [3_000, 5_000]);
  assert.equal(m.knows(TX), true);
  assert.equal(m.waiting()[0].address, asker.toLowerCase());
  // known now: nothing more is read
  assert.equal(await m.follow(TX), true);
  assert.equal(reads(), 3);
});

await test("never listed: eight reads over about four minutes, then it stops", async () => {
  const { m, reads } = manager({ listedFrom: Infinity });
  assert.equal(await m.follow(TX), false);
  assert.equal(reads(), 8);
});

await test("one run per request: a second push for it waits on the first", async () => {
  const { m, reads } = manager({ listedFrom: 2 });
  const [a, b] = await Promise.all([m.follow(TX), m.follow(TX)]);
  assert.equal(a && b, true);
  assert.equal(reads(), 2);
});

await test("another account signed in meanwhile: it stops reading", async () => {
  let current = owner;
  const { m, reads } = manager({ listedFrom: Infinity, account: () => current });
  const run = m.follow(TX);
  current = asker;
  assert.equal(await run, false);
  assert.ok(reads() <= 1);
});

await test("a tap: waits for the request, up to 25 s", async () => {
  const found = manager({ listedFrom: 3 });
  assert.equal(await found.m.waitForRequest(TX), true);
  const never = manager({ listedFrom: Infinity });
  assert.equal(await never.m.waitForRequest(TX), false);
  assert.ok(never.waited.reduce((a, b) => a + b, 0) >= 25_000);
});

await test("Desktop: the push follows the request; a tap waits for it, then opens the chat if still on Chats", () => {
  const app = read("ui/app.js");
  assert.match(app, /if \(giftsOpen\(\)\) void giftRequestManager\?\.follow\(data\.txId\);/);
  assert.match(app, /await giftRequestManager\.waitForRequest\(id\);/);
  assert.match(app, /if \(engine\.address !== account \|\| currentAppTab !== "chats"\) return;/);
  const manager = read("ui/gift-request-manager.js");
  assert.match(manager, /if \(refreshRun && account && refreshingFor === account\) return refreshRun;/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
