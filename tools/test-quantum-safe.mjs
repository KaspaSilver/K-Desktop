// Quantum-safe chats' bytes (K 4e2f96c6 QuantumSafeSelfTest): the shared vectors every K client carries
// (tools/quantum-safe-vectors.json, K QUANTUM_SAFE_VECTORS.json), then round trips through the reader and the sealer.
//
//   node tools/test-quantum-safe.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  quantumSafeKeys, kemPublicKey, signerPublicKey, kemDecapsulate, ecdhSecret, convIdOf, makeChatKey, directionKey,
  parseSetup, openSetupAsRecipient, openSetupAsSender, openMessage, openSelf, parseBox, openBox, makeSetup, sealMessage, sealSelf,
  parseKeyRecord, isValidKeyRecord, makeKeyRecord, encodeKeyRecord, chooseKeyRecord, keyRecordPayload,
  QuantumSafeChatKeyStore, QuantumSafeSetupOffer, openQuantumSafe, sealQuantumSafe, isQuantumSafePayload, QuantumSafeLedger,
  bytesToHex as x, hexToBytes as h, boxTo, addressOfKey,
} from "../engine/quantum-safe.js";

const v = JSON.parse(readFileSync(new URL("./quantum-safe-vectors.json", import.meta.url), "utf8"));
const A = v.addressA.toLowerCase(), B = v.addressB.toLowerCase();
const keysA = quantumSafeKeys(h(v.seedA), v.addressA);
const keysB = quantumSafeKeys(h(v.seedB), v.addressB);
let passed = 0;
function makeChatKeyFor(account, peer) {
  const recordB = parseKeyRecord(encodeKeyRecord(makeKeyRecord(keysB, { kid: 0, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyB) })));
  const ctx = { keys: keysA, store: new QuantumSafeChatKeyStore({ account }), privateKey: h(v.chattingPrivateKeyA) };
  const offer = new QuantumSafeSetupOffer({ account, peer, record: recordB, selfKey: keysA.selfKey });
  const setup = sealQuantumSafe(new TextEncoder().encode("x"), peer, { context: ctx, senderPrivateKey: ctx.privateKey, offer });
  return offer.chatKeyIn(`kchat:1:comm:abc:${Buffer.from(setup).toString("base64")}`);
}
const test = (name, fn) => { fn(); passed += 1; };

test("keys from the words", () => {
  assert.equal(x(keysA.root), v.rootA);
  assert.equal(x(keysA.selfKey), v.selfKeyA);
  assert.equal(x(keysA.kemSeed(0)), v.kemSeedA0);
  assert.equal(x(keysA.sigSeed(0)), v.sigSeedA0);
  assert.equal(x(keysB.kemSeed(0)), v.kemSeedB0);
  assert.equal(x(keysB.sigSeed(0)), v.sigSeedB0);
  assert.equal(x(kemPublicKey(keysB.kemSeed(0))), v.xwingPublicKeyB0);
  assert.equal(x(signerPublicKey(keysA.sigSeed(0))), v.mldsaPublicKeyA0);
});

test("the setup, from both sides", () => {
  const setup = parseSetup(h(v.setupBlob));
  assert.equal(x(setup.ciphertext), v.setupCiphertext);
  assert.equal(x(setup.convId), v.convId);
  const ssX = kemDecapsulate(setup.ciphertext, keysB.kemSeed(setup.kid));
  assert.equal(x(ssX), v.ssX);
  const ssEc = ecdhSecret(h(v.chattingPrivateKeyB), A);
  assert.equal(x(ssEc), v.ssEc);
  const asB = openSetupAsRecipient(setup, { ssX, ssEc, sender: A, recipient: B });
  assert.equal(x(asB.plaintext), v.setupPlaintext);
  assert.equal(x(asB.chatKey.key), v.chatKey);
  assert.equal(x(directionKey(asB.chatKey, A)), v.directionKeyA);
  assert.equal(x(directionKey(asB.chatKey, B)), v.directionKeyB);
  const asA = openSetupAsSender(setup, { selfKey: keysA.selfKey, sender: A, recipient: B });
  assert.equal(x(asA.chatKey.key), v.chatKey);
  assert.equal(x(asA.plaintext), v.setupPlaintext);
  assert.equal(x(openMessage(h(v.replyBlob), asB.chatKey, B)), v.replyPlaintext);
  // the same bytes again from the same nonces
  const made = makeSetup({ plaintext: h(v.setupPlaintext), kid: 0, ciphertext: setup.ciphertext, ssX, ssEc: ecdhSecret(h(v.chattingPrivateKeyA), B), sender: A, recipient: B, senderSelfKey: keysA.selfKey, wrapNonce: h(v.setupWrapNonce), nonce: h(v.setupNonce) });
  assert.equal(x(made.blob), v.setupBlob);
  assert.equal(x(sealMessage(h(v.replyPlaintext), asB.chatKey, B, h(v.replyNonce))), v.replyBlob);
  assert.equal(x(convIdOf(setup.ciphertext)), v.convId);
  assert.equal(x(makeChatKey({ ssX, ssEc, convId: setup.convId, initiator: A, responder: B }).key), v.chatKey);
});

test("self-sealed and the box", () => {
  assert.equal(x(openSelf(h(v.selfBlob), keysA.selfKey)), v.selfPlaintext);
  assert.equal(x(sealSelf(h(v.selfPlaintext), keysA.selfKey, h(v.selfNonce))), v.selfBlob);
  const box = parseBox(h(v.boxBlob));
  assert.equal(x(openBox(box, kemDecapsulate(box.ciphertext, keysB.kemSeed(box.kid)), B)), v.boxPlaintext);
  assert.throws(() => openBox(box, kemDecapsulate(box.ciphertext, keysB.kemSeed(box.kid)), A));
});

test("the key record", () => {
  const record = parseKeyRecord(v.recordA0);
  assert.ok(record);
  assert.equal(x(record.signingPublicKey), v.mldsaPublicKeyA0);
  assert.ok(isValidKeyRecord(record, A));
  assert.ok(!isValidKeyRecord(record, B), "replayed under another address");
  const tampered = parseKeyRecord(v.recordA0);
  tampered.kemPublicKey = Uint8Array.from(tampered.kemPublicKey); tampered.kemPublicKey[0] ^= 1;
  assert.ok(!isValidKeyRecord(tampered, A));
  // made here, checked here (ML-DSA signing is hedged: only verification must agree)
  const made = makeKeyRecord(keysA, { kid: 0, createdMs: 1_766_000_000_000, chattingPrivateKey: h(v.chattingPrivateKeyA) });
  assert.equal(x(made.kemPublicKey), x(kemPublicKey(keysA.kemSeed(0))));
  const parsed = parseKeyRecord(encodeKeyRecord(made));
  assert.ok(isValidKeyRecord(parsed, A));
  assert.equal(encodeKeyRecord(made).length, 6558);
  assert.ok(new TextDecoder().decode(keyRecordPayload(made).slice(0, 26)).startsWith("kchat:1:self_stash:pq_key:"));
  // pinning: the earliest valid kid 0; a change only with the key before it
  const change = makeKeyRecord(keysA, { kid: 1, createdMs: 1_766_000_000_001, chattingPrivateKey: h(v.chattingPrivateKeyA) });
  assert.ok(isValidKeyRecord(parseKeyRecord(encodeKeyRecord(change)), A, record.signingPublicKey));
  assert.equal(chooseKeyRecord([record, parsed, change], null, A).kid, 1);
  assert.equal(chooseKeyRecord([tampered, parsed], null, A), parsed);
  const forged = makeKeyRecord(keysB, { kid: 1, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyA) });
  assert.equal(chooseKeyRecord([record, forged], null, A), record, "a change not signed by the pinned key is ignored");
  assert.equal(addressOfKey(schnorr.getPublicKey(h(v.chattingPrivateKeyA)), "kaspa:"), A);
});

test("somebody else sending copied sealed bytes doesn't get them opened as theirs (K 38e3570e, audit 2026-12-28 M8)", () => {
  const recordB = parseKeyRecord(encodeKeyRecord(makeKeyRecord(keysB, { kid: 0, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyB) })));
  const ctxA = { keys: keysA, store: new QuantumSafeChatKeyStore({ account: A }), privateKey: h(v.chattingPrivateKeyA) };
  const ctxB = { keys: keysB, store: new QuantumSafeChatKeyStore({ account: B }), privateKey: h(v.chattingPrivateKeyB) };
  const text = new TextEncoder().encode("between us"), stranger = `${A.slice(0, -6)}qqqqqq`;
  const offer = new QuantumSafeSetupOffer({ account: A, peer: B, record: recordB, selfKey: keysA.selfKey });
  const setup = sealQuantumSafe(text, B, { context: ctxA, senderPrivateKey: ctxA.privateKey, offer });
  ctxA.store.add(offer.chatKeyIn(`kchat:1:comm:abc:${Buffer.from(setup).toString("base64")}`));
  assert.equal(openQuantumSafe(setup, { ...ctxB, counterpart: A.toUpperCase() }).status, "opened");
  assert.notEqual(openQuantumSafe(setup, { ...ctxB, counterpart: stranger }).status, "opened", "the setup, once its key is known");
  const message = sealQuantumSafe(text, B, { context: ctxA, senderPrivateKey: ctxA.privateKey });
  assert.equal(message[3], 2);
  assert.equal(openQuantumSafe(message, { ...ctxB, counterpart: A }).status, "opened");
  assert.equal(openQuantumSafe(message, { ...ctxB, counterpart: stranger }).status, "not");
  assert.equal(openQuantumSafe(message, ctxB).status, "opened", "with nobody named, the key says whose it is");
  assert.equal(openQuantumSafe(message, { ...ctxA, counterpart: B }).status, "opened", "your own, read back");
});

test("a damaged list of chat keys is set aside and a new one begun; one that can't be is left as it was", () => {
  const key = makeChatKeyFor(A, B);
  for (const canSetAside of [true, false]) {
    let text = "{\"not\":\"a list\"}", aside = null;
    const storage = { read: () => text, write: (next) => { text = next; }, setAside: (bad) => { if (!canSetAside) throw new Error("full"); aside = bad; return true; } };
    const store = new QuantumSafeChatKeyStore({ account: A, storage });
    store.add(key);
    assert.equal(store.keysWith(B).length, 1);
    if (canSetAside) { assert.equal(aside, "{\"not\":\"a list\"}"); assert.equal(new QuantumSafeChatKeyStore({ account: A, storage }).keysWith(B).length, 1, "kept"); }
    else assert.equal(text, "{\"not\":\"a list\"}");
  }
});

test("reader and sealer round trip", () => {
  const recordB = parseKeyRecord(encodeKeyRecord(makeKeyRecord(keysB, { kid: 0, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyB) })));
  const storeA = new QuantumSafeChatKeyStore({ account: A });
  const storeB = new QuantumSafeChatKeyStore({ account: B });
  const ctxA = { keys: keysA, store: storeA, privateKey: h(v.chattingPrivateKeyA) };
  const ctxB = { keys: keysB, store: storeB, privateKey: h(v.chattingPrivateKeyB) };
  const text = new TextEncoder().encode("hello, quantum-safe");
  // no key with them and no offer: today's way
  assert.equal(sealQuantumSafe(text, B, { context: ctxA, senderPrivateKey: ctxA.privateKey }), null);
  const offer = new QuantumSafeSetupOffer({ account: A, peer: B, record: recordB, selfKey: keysA.selfKey });
  const setup = sealQuantumSafe(text, B, { context: ctxA, senderPrivateKey: ctxA.privateKey, offer });
  const sent = offer.chatKeyIn(`kchat:1:comm:abc:${Buffer.from(setup).toString("base64")}`);
  assert.ok(sent);
  storeA.add(sent);
  // a reply from B that arrives before B read the setup... B reads the setup first
  const atB = openQuantumSafe(setup, { ...ctxB, counterpart: A });
  assert.equal(atB.status, "opened");
  assert.equal(new TextDecoder().decode(atB.plaintext), "hello, quantum-safe");
  const reply = sealQuantumSafe(new TextEncoder().encode("hi back"), A, { context: ctxB, senderPrivateKey: ctxB.privateKey });
  assert.equal(new TextDecoder().decode(openQuantumSafe(reply, ctxA).plaintext), "hi back");
  // read back of one's own send, on the same device and on a fresh one with the same words
  assert.equal(new TextDecoder().decode(openQuantumSafe(setup, { ...ctxA, counterpart: B }).plaintext), "hello, quantum-safe");
  const freshA = { ...ctxA, store: new QuantumSafeChatKeyStore({ account: A }) };
  const waiting = openQuantumSafe(reply, freshA);
  assert.equal(waiting.status, "waiting");
  let learned = null;
  freshA.store.onLearned((info) => { learned = info; });
  assert.equal(openQuantumSafe(setup, { ...freshA, counterpart: B }).status, "opened");
  assert.deepEqual(learned, { peer: B, account: A });
  assert.equal(new TextDecoder().decode(openQuantumSafe(reply, freshA).plaintext), "hi back");
  // never back: A's next message to B is type 2 without an offer
  const next = sealQuantumSafe(text, B, { context: ctxA, senderPrivateKey: ctxA.privateKey });
  assert.equal(next[3], 2);
  // with two keys, the one they started
  const offerB = new QuantumSafeSetupOffer({ account: B, peer: A, record: parseKeyRecord(encodeKeyRecord(makeKeyRecord(keysA, { kid: 0, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyA) }))), selfKey: keysB.selfKey });
  const storeB2 = new QuantumSafeChatKeyStore({ account: B });
  const setupB = sealQuantumSafe(text, A, { context: { ...ctxB, store: storeB2 }, senderPrivateKey: ctxB.privateKey, offer: offerB });
  openQuantumSafe(setupB, { ...ctxA, counterpart: B });
  assert.equal(storeA.keysWith(B).length, 2);
  const chosen = sealQuantumSafe(text, B, { context: ctxA, senderPrivateKey: ctxA.privateKey });
  assert.equal(x(chosen.slice(4, 12)), x(parseSetup(setupB).convId));
  // your own chat: self-sealed
  assert.equal(sealQuantumSafe(text, A, { context: ctxA })[3], 3);
  // locked keys: refused rather than today's way
  assert.throws(() => sealQuantumSafe(text, B, { context: { ...ctxA, store: new QuantumSafeChatKeyStore({ account: A }), cannotReadNow: true } }));
  // a box to B's key, opened by B only
  const box = boxTo(new TextEncoder().encode("{\"root\":1}"), recordB, B);
  assert.equal(openQuantumSafe(box, ctxB).status, "opened");
  assert.equal(openQuantumSafe(box, ctxA).status, "not");
  // a plain ECIES-looking blob is "not"
  assert.equal(openQuantumSafe(new Uint8Array(80), ctxA).status, "not");
});

test("sealed payloads told apart; the ledger and the store persist", () => {
  const blob = h(v.replyBlob);
  const b64 = Buffer.from(blob).toString("base64");
  assert.ok(isQuantumSafePayload(blob));
  assert.ok(isQuantumSafePayload(Buffer.from(b64).toString("hex")));
  assert.ok(isQuantumSafePayload(Buffer.from(`kchat:1:comm:alias:${b64}`).toString("hex")));
  assert.ok(isQuantumSafePayload(new Uint8Array([...Buffer.from("kchat:1:pay:"), ...blob])));
  assert.ok(!isQuantumSafePayload(Buffer.from("kchat:1:comm:alias:AAAA").toString("hex")));
  let saved = null;
  const ledger = new QuantumSafeLedger({ storage: { read: () => saved, write: (t) => { saved = t; } } });
  ledger.noteIfSealed("a".repeat(64), blob);
  ledger.noteIfSealed("b".repeat(64), new Uint8Array(40));
  assert.ok(ledger.has("a".repeat(64)) && !ledger.has("b".repeat(64)));
  let kept = null;
  const storage = { read: () => kept, write: (t) => { kept = t; } };
  const store = new QuantumSafeChatKeyStore({ account: A, storage });
  const setup = parseSetup(h(v.setupBlob));
  store.add(openSetupAsSender(setup, { selfKey: keysA.selfKey, sender: A, recipient: B }).chatKey);
  const again = new QuantumSafeChatKeyStore({ account: A, storage });
  assert.equal(x(again.key(setup.convId).key), v.chatKey);
  // a saved value that isn't a list is never written over
  const odd = { value: "{\"not\":\"a list\"}" };
  const oddStore = new QuantumSafeChatKeyStore({ account: A, storage: { read: () => odd.value, write: (t) => { odd.value = t; } } });
  oddStore.add(again.key(setup.convId));
  assert.equal(odd.value, "{\"not\":\"a list\"}");
});

console.log(`test-quantum-safe: ${passed} passed`);
