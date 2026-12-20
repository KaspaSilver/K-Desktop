// Gift request pot version 2 (K 9ca47639, contracts/gift_request_pot_v2.sil, owner 2026-12-19): version 1 with a 0.005 KAS
// cap, so a note sealed to the owner's quantum-safe key (a box) fits. Both scripts against silverc's own compile; the note
// both ways; which pot someone asking uses; the owner reading both and moving version 1's Kaspa over; Take Out both.
//
//   node tools/test-gift-request-v2.mjs
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  GiftRequestPot, giftRequestRedeemVersion, isGiftRequestRedeem, makeGiftRequestNote, sealGiftRequestNote, openGiftRequestNote,
  takesGiftRequests, giftRequestUsualFee, GIFT_REQUEST_MAX_PAYLOAD, GIFT_REQUEST_MAX_PAYLOAD_V2,
} from "../engine/gift-request.js";
import { quantumSafeKeys, makeKeyRecord, parseKeyRecord, encodeKeyRecord, addressOfKey, QuantumSafeChatKeyStore, hexToBytes } from "../engine/quantum-safe.js";
import { createGiftRequestManager } from "../ui/gift-request-manager.js";
import { hex } from "../engine/kachat-names/codec.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; };

// silverc's own scripts for an owner key of 0x22 bytes (K GiftRequestSelfTest)
const SILVERC_V1 = "7604030e3147876375b3519c69b4519c690270177600050000000001a569b1b9bf00c378876900d5200000000000000000000000000000000000"
  + "000000000000000000000000000000876900c2b9be0390d00394a26900c20480969800a26975516776048e53bef6876375768201419d75762022"
  + "22222222222222222222222222222222222222222222222222222222222222ac697551676a6868";
const SILVERC_V2 = "7604030e3147876375b3519c69b4519c690270177600050000000001a569b1b9bf00c378876900d5200000000000000000000000000000000000"
  + "000000000000000000000000000000876900c2b9be0320a10794a26900c20480969800a26975516776048e53bef6876375768201419d75762022"
  + "22222222222222222222222222222222222222222222222222222222222222ac697551676a6868";

const OWNER_KEY = new Uint8Array(32).fill(0x31), ASKER_KEY = new Uint8Array(32).fill(0x32);
const OWNER = addressOfKey(schnorr.getPublicKey(OWNER_KEY), "kaspa:"), ASKER = addressOfKey(schnorr.getPublicKey(ASKER_KEY), "kaspa:");
const ownerKeys = quantumSafeKeys(new Uint8Array(64).fill(0x41), OWNER);
const askerKeys = quantumSafeKeys(new Uint8Array(64).fill(0x42), ASKER);
const ownerRecord = parseKeyRecord(encodeKeyRecord(makeKeyRecord(ownerKeys, { kid: 0, createdMs: 1, chattingPrivateKey: OWNER_KEY })));

await test("both scripts are silverc's, and each is told apart", () => {
  const owner = new Uint8Array(32).fill(0x22);
  assert.equal(hex(new GiftRequestPot(owner, 1).redeem), SILVERC_V1);
  assert.equal(hex(new GiftRequestPot(owner, 2).redeem), SILVERC_V2);
  assert.equal(giftRequestRedeemVersion(new GiftRequestPot(owner, 2).redeem), 2);
  assert.equal(giftRequestRedeemVersion(new GiftRequestPot(owner, 1).redeem), 1);
  assert.ok(isGiftRequestRedeem(SILVERC_V2));
  const v1 = GiftRequestPot.forAddress(OWNER, 1), v2 = GiftRequestPot.forAddress(OWNER, 2);
  assert.notEqual(v1.address, v2.address);
  assert.equal(v2.other.address, v1.address);
  assert.equal(v1.linkKey, v1.address);
  assert.equal(v2.linkKey, v1.address, "a link's records go by version 1's address");
  // each pot by its own cap: a coin of 0.103 KAS takes a version 1 request, not a version 2 one
  const coin = { amountSompi: "10300000", covenantId: null };
  assert.ok(v1.takesRequests(coin) && !v2.takesRequests(coin) && takesGiftRequests(coin));
  assert.equal(giftRequestUsualFee(2), 375_000n);
});

await test("a version 2 note is a box only the owner's words open", () => {
  const v2 = GiftRequestPot.forAddress(OWNER, 2);
  const note = makeGiftRequestNote({ pot: v2.address, address: ASKER, message: "Hi! New here.", mark: "00112233aabbccdd", key: ASKER_KEY });
  assert.throws(() => sealGiftRequestNote(note, { owner: v2.owner, senderKey: ASKER_KEY, version: 2 }), /couldn't check this link/);
  const payload = sealGiftRequestNote(note, { owner: v2.owner, senderKey: ASKER_KEY, version: 2, ownerKey: ownerRecord, ownerAddress: OWNER });
  assert.ok(payload.length > GIFT_REQUEST_MAX_PAYLOAD && payload.length <= GIFT_REQUEST_MAX_PAYLOAD_V2);
  assert.deepEqual([...payload.slice(16, 20)], [0xff, 0x4b, 0x51, 0x04], "kchat:1:giftask: then FF 4B 51 04");
  const ownerContext = { keys: ownerKeys, store: new QuantumSafeChatKeyStore({ account: OWNER }) };
  const opened = openGiftRequestNote({ payloadHex: hex(payload), privateKey: OWNER_KEY, pot: v2.address, quantumSafe: ownerContext });
  assert.equal(opened?.m, "Hi! New here.");
  assert.equal(openGiftRequestNote({ payloadHex: hex(payload), privateKey: OWNER_KEY, pot: v2.address }), null, "not without the words");
  assert.equal(openGiftRequestNote({ payloadHex: hex(payload), privateKey: ASKER_KEY, pot: v2.address, quantumSafe: { keys: askerKeys } }), null);
  assert.equal(openGiftRequestNote({ payloadHex: hex(payload), privateKey: OWNER_KEY, pot: v2.other.address, quantumSafe: ownerContext }), null, "signed for its own pot");
  // version 1 as before
  const v1 = GiftRequestPot.forAddress(OWNER, 1);
  const note1 = makeGiftRequestNote({ pot: v1.address, address: ASKER, message: "Hi", mark: "00112233aabbccdd", key: ASKER_KEY });
  const payload1 = sealGiftRequestNote(note1, { owner: v1.owner, senderKey: ASKER_KEY });
  assert.equal(openGiftRequestNote({ payloadHex: hex(payload1), privateKey: OWNER_KEY, pot: v1.address })?.m, "Hi");
});

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}

await test("someone asking uses version 2 once the owner has a key, version 1 when they haven't, nothing when unread", async () => {
  let lookup = { status: "key", record: ownerRecord };
  const coins = { [GiftRequestPot.forAddress(OWNER, 1).address]: [], [GiftRequestPot.forAddress(OWNER, 2).address]: [{ transactionId: "aa".repeat(32), index: 0, amountSompi: "200000000", blockDaaScore: 1, covenantId: null }] };
  const manager = createGiftRequestManager({
    account: () => ASKER, scopedKey: (k) => `${ASKER}:${k}`, privateKey: () => ASKER_KEY,
    utxos: async ([address]) => coins[address] || [], virtualDaa: async () => 100_000n,
    history: async () => ({ transactions: [], complete: true }), lookupKey: async () => lookup,
  }, { storage: new MemoryStorage(), wait: async () => {} });
  assert.equal((await manager.status(OWNER)).status, "open");
  assert.equal(manager.potFor(OWNER).version, 2);
  const prepared = await manager.prepare(OWNER, "hello");
  assert.equal(prepared.pot.version, 2);
  assert.deepEqual([...prepared.payload.slice(16, 20)], [0xff, 0x4b, 0x51, 0x04]);
  lookup = { status: "none" };
  const manager1 = createGiftRequestManager({
    account: () => ASKER, scopedKey: (k) => `${ASKER}:${k}`, privateKey: () => ASKER_KEY,
    utxos: async () => [], virtualDaa: async () => 100_000n, history: async () => ({ transactions: [], complete: true }), lookupKey: async () => lookup,
  }, { storage: new MemoryStorage(), wait: async () => {} });
  await manager1.status(OWNER);
  assert.equal(manager1.potFor(OWNER).version, 1);
  lookup = { status: "unknown" };
  const managerU = createGiftRequestManager({
    account: () => ASKER, scopedKey: (k) => `${ASKER}:${k}`, privateKey: () => ASKER_KEY,
    utxos: async () => [], virtualDaa: async () => 100_000n, history: async () => ({ transactions: [], complete: true }), lookupKey: async () => lookup,
  }, { storage: new MemoryStorage(), wait: async () => {} });
  assert.equal((await managerU.status(OWNER)).status, "unknown");
  await assert.rejects(managerU.prepare(OWNER, "hello"), (error) => error.code === "unchecked");
});

await test("the owner reads both pots, moves version 1's Kaspa over, opens a box, and Take Out empties both", async () => {
  const v1 = GiftRequestPot.forAddress(OWNER, 1), v2 = GiftRequestPot.forAddress(OWNER, 2);
  const submitted = [];
  const coins = {
    [v1.address]: [{ transactionId: "11".repeat(32), index: 0, amountSompi: "50000000", blockDaaScore: 1, covenantId: null }],
    [v2.address]: [{ transactionId: "22".repeat(32), index: 0, amountSompi: "100000000", blockDaaScore: 1, covenantId: null }],
  };
  const note = makeGiftRequestNote({ pot: v2.address, address: ASKER, message: "Quantum-safe ask", mark: "0011223344556677", key: ASKER_KEY });
  const payload = sealGiftRequestNote(note, { owner: v2.owner, senderKey: ASKER_KEY, version: 2, ownerKey: ownerRecord, ownerAddress: OWNER });
  const askTx = { transaction_id: "33".repeat(32), block_time: 1_766_000_000_000, is_accepted: true, payload: hex(payload),
    inputs: [{ previous_outpoint_address: v2.address, signature_script: "04030e3147" }], outputs: [] };
  const manager = createGiftRequestManager({
    account: () => OWNER, scopedKey: (k) => `${OWNER}:${k}`, privateKey: () => OWNER_KEY,
    utxos: async ([address]) => coins[address] || [], virtualDaa: async () => 100_000n,
    history: async (address) => ({ transactions: address === v2.address ? [askTx] : [], complete: true }),
    submit: async (spend, label) => { submitted.push(label); return spend.txId; },
    quantumSafe: () => ({ keys: ownerKeys, store: new QuantumSafeChatKeyStore({ account: OWNER }) }),
    ownKeyConfirmed: async () => true,
  }, { storage: new MemoryStorage(), wait: async () => {} });
  await manager.refresh({ force: true });
  assert.equal(manager.pot().version, 2);
  assert.equal(manager.potSompi(), 150_000_000n, "both pots counted");
  assert.ok(submitted.includes("Gift request pot moved to its quantum-safe version"));
  assert.equal(manager.waiting()[0]?.message, "Quantum-safe ask");
  submitted.length = 0;
  coins[v2.address] = coins[v2.address].map((c) => ({ ...c, transactionId: "44".repeat(32) }));
  await manager.takeOut();
  assert.equal(submitted.filter((label) => label === "Gift request pot take out").length, 2, "both pots emptied");
  assert.deepEqual(manager.registeredPots(), [v1.address, v2.address], "both registered for pushes once a pot held Kaspa");
});

console.log(`test-gift-request-v2: ${passed} passed`);
