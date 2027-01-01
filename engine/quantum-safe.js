// Quantum-safe private chats (K 4e2f96c6, 9ca47639; K QUANTUM_SAFE_CHATS.md is the contract, QUANTUM_SAFE_VECTORS.json the
// bytes, tools/quantum-safe-vectors.json here). X-Wing (ML-KEM-768 + X25519) and ML-DSA-65 from @noble/post-quantum 0.7.1,
// pinned: update it only after tools/test-quantum-safe.mjs passes the shared vectors.
//
// Every key comes from the BIP39 seed (the words and passphrase), never from the chatting key, which a quantum computer
// could work out from the chatting address:
//   root       = HKDF-SHA256(ikm = seed64, salt = "kachat-pq-v1",     info = UTF8(chatting address, lowercase))
//   selfKey    = HKDF-SHA256(ikm = root,   salt = "kachat-self-v1",   info = "")
//   kemSeed(k) = HKDF-SHA256(ikm = root,   salt = "kachat-pq-kem-v1", info = u32le(k))
//   sigSeed(k) = HKDF-SHA256(ikm = root,   salt = "kachat-pq-sig-v1", info = u32le(k))
//
// Sealed bytes all start 0xFF 'K' 'Q' and a type (K QuantumSafeCipher):
//   1 setup    FF4B5101 || kid u32le || ct (1120) || wrapNonce (12) || wrap (32+16) || nonce (12) || body || tag (16)
//   2 message  FF4B5102 || convId (8) || nonce (12) || body || tag (16)
//   3 self     FF4B5103 || nonce (12) || body || tag (16)
//   4 box      FF4B5104 || kid u32le || ct (1120) || nonce (12) || body || tag (16)
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import { decodeAddress, encodeAddress, AddressVersion } from "./kachat-names/registry-state.js";

const enc = new TextEncoder();
const utf8 = (text) => enc.encode(String(text));
export const QS_MAGIC = Uint8Array.of(0xff, 0x4b, 0x51);
export const QS_KIND = Object.freeze({ setup: 1, message: 2, selfSealed: 3, box: 4 });
const CONV_ID_BYTES = 8;
const KEM_CIPHERTEXT_BYTES = 1120;
const KEM_PUBLIC_KEY_BYTES = 1216;
const SIG_PUBLIC_KEY_BYTES = 1952;
const SIG_BYTES = 3309;
const WRAPPED_BYTES = 12 + 32 + 16;
/** What a setup adds to the text it seals: a fee estimate's, for the one text per chat that carries it. */
export const SETUP_OVERHEAD_BYTES = 4 + 4 + KEM_CIPHERTEXT_BYTES + WRAPPED_BYTES + 12 + 16;

export function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
export const bytesToHex = (bytes) => Array.from(bytes || [], (b) => b.toString(16).padStart(2, "0")).join("");
export function hexToBytes(hex) {
  const clean = String(hex || "").trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const sameBytes = (a, b) => a?.length === b?.length && a.every((byte, i) => byte === b[i]);
const u32le = (value) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(value) >>> 0, true); return b; };
const u64le = (value) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(value), true); return b; };
const readU32 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true);
const readU64 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset + at, 8).getBigUint64(0, true);
const kdf = (ikm, salt, info) => hkdf(sha256, ikm, typeof salt === "string" ? utf8(salt) : salt, info, 32);

// MARK: - Keys (K QuantumSafeKeys)

/** An account's quantum-safe keys, from its 64-byte BIP39 seed and its chatting address. */
export function quantumSafeKeys(seed64, chattingAddress) {
  const account = String(chattingAddress || "").toLowerCase();
  if (!(seed64 instanceof Uint8Array) || seed64.length !== 64 || !account) throw new Error("Quantum-safe keys need the words.");
  const root = kdf(seed64, "kachat-pq-v1", utf8(account));
  return Object.freeze({
    account,
    root,
    selfKey: kdf(root, "kachat-self-v1", new Uint8Array(0)),
    // an exported chat archive's (Encrypted Backup Envelope version 2, owner 2027-01-01): from the words, so a quantum
    // computer can't work it out from the address
    archiveKey: kdf(root, "kachat-archive-v2", new Uint8Array(0)),
    kemSeed: (kid = 0) => kdf(root, "kachat-pq-kem-v1", u32le(kid)),
    sigSeed: (kid = 0) => kdf(root, "kachat-pq-sig-v1", u32le(kid)),
  });
}

// MARK: - X-Wing and ML-DSA-65 (K QuantumSafeKEM / QuantumSafeSigner)

export const kemPublicKey = (seed) => ml_kem768_x25519.keygen(seed).publicKey;
/** `{ ciphertext, sharedSecret }` for a fresh secret to `publicKey`. */
export function kemEncapsulate(publicKey) {
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey);
  return { ciphertext: cipherText, sharedSecret };
}
/** A tampered ciphertext gives a different secret, never an error (implicit rejection): the message's tag fails. */
export const kemDecapsulate = (ciphertext, seed) => ml_kem768_x25519.decapsulate(ciphertext, ml_kem768_x25519.keygen(seed).secretKey);
export const signerPublicKey = (seed) => ml_dsa65.keygen(seed).publicKey;
export const signerSign = (message, context, seed) => ml_dsa65.sign(message, ml_dsa65.keygen(seed).secretKey, { context });
export function signerVerify(signature, message, context, publicKey) {
  try { return ml_dsa65.verify(signature, message, publicKey, { context }); } catch { return false; }
}

// MARK: - Addresses

/** The x-only key of a Schnorr chatting address, or null. */
export function xOnlyKeyOfAddress(address) {
  const decoded = decodeAddress(String(address || "").toLowerCase());
  if (!decoded || decoded.version !== AddressVersion.pubKey || decoded.payload.length !== 32) return null;
  return decoded.payload;
}
/** The chatting address of a 32-byte (x-only) or compressed key, on `like`'s network. */
export function addressOfKey(publicKey, like) {
  const key = publicKey?.length === 33 ? publicKey.subarray(1) : publicKey;
  const hrp = String(like || "").split(":")[0];
  if (key?.length !== 32 || !hrp) return null;
  return encodeAddress(hrp, AddressVersion.pubKey, key).toLowerCase();
}
/** Today's secp256k1 shared secret (the x-coordinate), as Kasia's ECDH makes it: either parity gives the same x. */
export function ecdhSecret(privateKey, peerAddress) {
  const xonly = xOnlyKeyOfAddress(peerAddress);
  if (!xonly) throw new Error("Not a chatting address.");
  return secp256k1.getSharedSecret(privateKey, concatBytes(Uint8Array.of(2), xonly), true).slice(1, 33);
}

// MARK: - ChaCha20-Poly1305: nonce (12) || ciphertext || tag (16)

function seal(plaintext, key, aad, nonce = null) {
  const n = nonce || randomBytes(12);
  return concatBytes(n, chacha20poly1305(key, n, aad).encrypt(plaintext));
}
function open(combined, key, aad) {
  if (!combined || combined.length < 12 + 16) throw new Error("cannot open");
  return chacha20poly1305(key, combined.subarray(0, 12), aad).decrypt(combined.subarray(12));
}
const header = (kind) => concatBytes(QS_MAGIC, Uint8Array.of(kind));
const aadFor = (kind, convId) => concatBytes(header(kind), convId);
const wrapAad = (convId, peer) => concatBytes(utf8("kachat-pq-wrap-v1"), convId, utf8(String(peer).toLowerCase()));

// MARK: - Cipher (K QuantumSafeCipher)

/** The type a blob claims, or null when it doesn't start with the magic. A plain (ECIES) message can start with it by
 *  chance, 1 in 16.7 million: a reader that fails to open it as claimed tries the old way too. */
export function quantumSafeKind(blob) {
  if (!(blob instanceof Uint8Array) || blob.length < 4 || blob[0] !== 0xff || blob[1] !== 0x4b || blob[2] !== 0x51) return null;
  return blob[3];
}
export const convIdOf = (ciphertext) => sha256(concatBytes(utf8("kachat-pq-conv-id-v1"), ciphertext)).slice(0, CONV_ID_BYTES);

/** A chat's key, from one setup. `initiator` sent it, `responder` got it (lowercase). */
export function makeChatKey({ ssX, ssEc, convId, initiator, responder }) {
  const a = String(initiator).toLowerCase(), b = String(responder).toLowerCase();
  return { convId, key: kdf(concatBytes(ssX, ssEc), convId, concatBytes(utf8("kachat-pq-ck-v1"), utf8(a), utf8(b))), initiator: a, responder: b };
}
/** The key `sender`'s messages in this chat are sealed with. */
export const directionKey = (chatKey, sender) => kdf(chatKey.key, chatKey.convId, concatBytes(utf8("kachat-pq-dir-v1"), utf8(String(sender).toLowerCase())));
export const peerOf = (chatKey, account) => (String(account).toLowerCase() === chatKey.initiator ? chatKey.responder : chatKey.initiator);

export function parseSetup(blob) {
  if (quantumSafeKind(blob) !== QS_KIND.setup || blob.length < SETUP_OVERHEAD_BYTES) return null;
  const ciphertext = blob.slice(8, 8 + KEM_CIPHERTEXT_BYTES);
  return {
    kid: readU32(blob, 4),
    ciphertext,
    wrapped: blob.slice(8 + KEM_CIPHERTEXT_BYTES, 8 + KEM_CIPHERTEXT_BYTES + WRAPPED_BYTES),
    sealed: blob.slice(8 + KEM_CIPHERTEXT_BYTES + WRAPPED_BYTES),
    convId: convIdOf(ciphertext),
  };
}

/** The setup blob and its chat key. `ciphertext`/`ssX` from encapsulating to the recipient's published key `kid`;
 *  `senderSelfKey` seals the chat key for the sender's own devices. Nonces are random unless given (vectors). */
export function makeSetup({ plaintext, kid, ciphertext, ssX, ssEc, sender, recipient, senderSelfKey, wrapNonce = null, nonce = null }) {
  if (ciphertext?.length !== KEM_CIPHERTEXT_BYTES || ssX?.length !== 32 || ssEc?.length !== 32 || senderSelfKey?.length !== 32) throw new Error("malformed setup");
  const convId = convIdOf(ciphertext);
  const chatKey = makeChatKey({ ssX, ssEc, convId, initiator: sender, responder: recipient });
  const wrapped = seal(chatKey.key, senderSelfKey, wrapAad(convId, recipient), wrapNonce);
  const body = seal(plaintext, directionKey(chatKey, sender), aadFor(QS_KIND.setup, convId), nonce);
  return { blob: concatBytes(header(QS_KIND.setup), u32le(kid), ciphertext, wrapped, body), chatKey };
}
export function openSetupAsRecipient(setup, { ssX, ssEc, sender, recipient }) {
  const chatKey = makeChatKey({ ssX, ssEc, convId: setup.convId, initiator: sender, responder: recipient });
  return { plaintext: open(setup.sealed, directionKey(chatKey, sender), aadFor(QS_KIND.setup, chatKey.convId)), chatKey };
}
/** The sender's own devices (and a restored seed) open a setup they sent: the chat key from its wrap. */
export function openSetupAsSender(setup, { selfKey, sender, recipient }) {
  const key = open(setup.wrapped, selfKey, wrapAad(setup.convId, recipient));
  if (key.length !== 32) throw new Error("cannot open");
  const chatKey = { convId: setup.convId, key, initiator: String(sender).toLowerCase(), responder: String(recipient).toLowerCase() };
  return { plaintext: open(setup.sealed, directionKey(chatKey, sender), aadFor(QS_KIND.setup, setup.convId)), chatKey };
}
export function openSetupBody(setup, chatKey) {
  if (!sameBytes(chatKey.convId, setup.convId)) throw new Error("malformed");
  return open(setup.sealed, directionKey(chatKey, chatKey.initiator), aadFor(QS_KIND.setup, chatKey.convId));
}

export const sealMessage = (plaintext, chatKey, sender, nonce = null) =>
  concatBytes(header(QS_KIND.message), chatKey.convId, seal(plaintext, directionKey(chatKey, sender), aadFor(QS_KIND.message, chatKey.convId), nonce));
export function messageConvId(blob) {
  if (quantumSafeKind(blob) !== QS_KIND.message || blob.length < 4 + CONV_ID_BYTES + 12 + 16) return null;
  return blob.slice(4, 4 + CONV_ID_BYTES);
}
export function openMessage(blob, chatKey, sender) {
  const convId = messageConvId(blob);
  if (!convId || !sameBytes(convId, chatKey.convId)) throw new Error("malformed");
  return open(blob.subarray(4 + CONV_ID_BYTES), directionKey(chatKey, sender), aadFor(QS_KIND.message, convId));
}

export const sealSelf = (plaintext, selfKey, nonce = null) => concatBytes(header(QS_KIND.selfSealed), seal(plaintext, selfKey, header(QS_KIND.selfSealed), nonce));
export function openSelf(blob, selfKey) {
  if (quantumSafeKind(blob) !== QS_KIND.selfSealed || blob.length < 4 + 12 + 16) throw new Error("malformed");
  return open(blob.subarray(4), selfKey, blob.subarray(0, 4));
}

export function parseBox(blob) {
  if (quantumSafeKind(blob) !== QS_KIND.box || blob.length < 4 + 4 + KEM_CIPHERTEXT_BYTES + 12 + 16) return null;
  return { kid: readU32(blob, 4), ciphertext: blob.slice(8, 8 + KEM_CIPHERTEXT_BYTES), sealed: blob.slice(8 + KEM_CIPHERTEXT_BYTES), header: blob.slice(0, 8 + KEM_CIPHERTEXT_BYTES) };
}
/** A box's body key: from the X-Wing secret alone, bound to whom it's for. */
export const boxKey = (ssX, recipient) => kdf(ssX, "kachat-pq-box-v1", utf8(String(recipient).toLowerCase()));
export function sealBox(plaintext, { kid, ciphertext, ssX, recipient, nonce = null }) {
  if (ciphertext?.length !== KEM_CIPHERTEXT_BYTES || ssX?.length !== 32) throw new Error("malformed box");
  const head = concatBytes(header(QS_KIND.box), u32le(kid), ciphertext);
  return concatBytes(head, seal(plaintext, boxKey(ssX, recipient), head, nonce));
}
export const openBox = (box, ssX, recipient) => open(box.sealed, boxKey(ssX, recipient), box.header);
/** A box to `record`'s published key (a fresh encapsulation). */
export function boxTo(plaintext, record, recipient) {
  const { ciphertext, sharedSecret } = kemEncapsulate(record.kemPublicKey);
  return sealBox(plaintext, { kid: record.kid, ciphertext, ssX: sharedSecret, recipient });
}

// MARK: - Key record (K QuantumSafeKeyRecord)

export const KEY_RECORD_SCOPE = "pq_key";
const RECORD_HEADER = utf8("KPQK");
const RECORD_VERSION = 1;
const RECORD_FIXED = 4 + 1 + 4 + 8 + KEM_PUBLIC_KEY_BYTES + SIG_PUBLIC_KEY_BYTES + 64 + SIG_BYTES;
const RECORD_CONTEXT = utf8("kachat-pq-key-v1");
const RECORD_CHANGE_CONTEXT = utf8("kachat-pq-key-change-v1");

export function keyRecordMessage({ kid, createdMs, kemPublicKey: pk, signingPublicKey: spk }, address) {
  return concatBytes(utf8("kachat-pq-key-v1"), Uint8Array.of(RECORD_VERSION), u32le(kid), u64le(createdMs), pk, spk, utf8(String(address).toLowerCase()));
}
/** A new record for `keys`' account; `chattingPrivateKey` signs `sig`. */
export function makeKeyRecord(keys, { kid = 0, createdMs = Date.now(), chattingPrivateKey }) {
  const base = { kid, createdMs: BigInt(createdMs), kemPublicKey: kemPublicKey(keys.kemSeed(kid)), signingPublicKey: signerPublicKey(keys.sigSeed(kid)) };
  const m = keyRecordMessage(base, keys.account);
  return {
    ...base,
    signature: schnorr.sign(sha256(m), chattingPrivateKey),
    quantumSignature: signerSign(m, RECORD_CONTEXT, keys.sigSeed(kid)),
    previousQuantumSignature: kid === 0 ? null : signerSign(m, RECORD_CHANGE_CONTEXT, keys.sigSeed(kid - 1)),
  };
}
export const encodeKeyRecord = (r) => concatBytes(RECORD_HEADER, Uint8Array.of(RECORD_VERSION), u32le(r.kid), u64le(r.createdMs), r.kemPublicKey, r.signingPublicKey, r.signature, r.quantumSignature, r.previousQuantumSignature || new Uint8Array(0));
/** The whole transaction payload: `kchat:1:self_stash:pq_key:` then the record's raw bytes. */
export const keyRecordPayload = (r) => concatBytes(utf8(`kchat:1:self_stash:${KEY_RECORD_SCOPE}:`), encodeKeyRecord(r));
/** Parses only; `isValidKeyRecord` checks it. */
export function parseKeyRecord(data) {
  const d = data instanceof Uint8Array ? data : hexToBytes(data);
  if (!d || (d.length !== RECORD_FIXED && d.length !== RECORD_FIXED + SIG_BYTES) || !sameBytes(d.subarray(0, 4), RECORD_HEADER) || d[4] !== RECORD_VERSION) return null;
  let at = 5;
  const take = (n) => { const out = d.slice(at, at + n); at += n; return out; };
  const kid = readU32(take(4), 0);
  const createdMs = readU64(take(8), 0);
  const record = { kid, createdMs, kemPublicKey: take(KEM_PUBLIC_KEY_BYTES), signingPublicKey: take(SIG_PUBLIC_KEY_BYTES), signature: take(64), quantumSignature: take(SIG_BYTES), previousQuantumSignature: d.length > RECORD_FIXED ? take(SIG_BYTES) : null };
  // a first key has no key before it; a change must carry the old key's signature
  if ((kid === 0) !== (record.previousQuantumSignature == null)) return null;
  return record;
}
/** Both signatures, for `address` (the transaction's sender: a record can't be replayed under another address). A key
 *  change also needs the signing key of the record before it. */
export function isValidKeyRecord(record, address, previousSigningKey = null) {
  const xonly = xOnlyKeyOfAddress(address);
  if (!record || !xonly) return false;
  const m = keyRecordMessage(record, address);
  let schnorrOk = false;
  try { schnorrOk = schnorr.verify(record.signature, sha256(m), xonly); } catch { schnorrOk = false; }
  if (!schnorrOk || !signerVerify(record.quantumSignature, m, RECORD_CONTEXT, record.signingPublicKey)) return false;
  if (record.kid === 0) return true;
  if (!previousSigningKey || !record.previousQuantumSignature) return false;
  return signerVerify(record.previousQuantumSignature, m, RECORD_CHANGE_CONTEXT, previousSigningKey);
}
/** The pinned record, or the earliest valid first record, then each key change signed by the key before it, in kid order.
 *  A later record with a kid already seen is ignored (section 5.3). `records`: earliest on chain first. */
export function chooseKeyRecord(records, pinned, address) {
  let current = pinned || records.find((r) => r.kid === 0 && isValidKeyRecord(r, address)) || null;
  if (!current) return null;
  for (;;) {
    const key = current;
    const next = records.find((r) => r.kid === key.kid + 1 && isValidKeyRecord(r, address, key.signingPublicKey));
    if (!next) return current;
    current = next;
  }
}
export const sameKeyRecord = (a, b) => Boolean(a && b) && a.kid === b.kid && sameBytes(a.kemPublicKey, b.kemPublicKey) && sameBytes(a.signingPublicKey, b.signingPublicKey);

// MARK: - Chat key store (K QuantumSafeChatKeyStore)

const chatKeyToJson = (c) => ({ convId: bytesToHex(c.convId), key: bytesToHex(c.key), initiator: c.initiator, responder: c.responder });
function chatKeyFromJson(j) {
  const convId = hexToBytes(j?.convId), key = hexToBytes(j?.key);
  if (convId?.length !== CONV_ID_BYTES || key?.length !== 32 || !j.initiator || !j.responder) return null;
  return { convId, key, initiator: String(j.initiator).toLowerCase(), responder: String(j.responder).toLowerCase() };
}

/** The account's chat keys, by conversation id. Learned from setups as they're opened, from the chain, so a restored
 *  device learns them again. `storage`: { read(): string|null, write(string) } for this account, sealed by the caller. */
export class QuantumSafeChatKeyStore {
  constructor({ account, storage = null, now = () => Date.now() } = {}) {
    this.account = String(account || "").toLowerCase();
    this.storage = storage;
    this.now = now;
    this.entries = new Map(); // convId hex -> { chatKey, learnedAtMs }
    this.waiting = new Set();
    this.loaded = false;
    this.unreadable = false;
    this.listeners = new Set();
  }
  load() {
    if (this.loaded) return;
    this.loaded = true;
    let text = null;
    try { text = this.storage?.read?.() ?? null; } catch { this.unreadable = true; return; }
    if (text == null) return;
    let list = null;
    try { list = JSON.parse(text); } catch { list = null; }
    // a damaged list is set aside, and every chat read again for its key, as after an import: left as it was, those chats read as
    // having none for good (K 38e3570e). One that can't be set aside is never written over: new keys stay in memory
    if (!Array.isArray(list)) {
      let isAside = false;
      try { isAside = this.storage?.setAside?.(text) === true; } catch { isAside = false; }
      if (isAside) this.save(); else this.unreadable = true;
      return;
    }
    for (const item of list) {
      const chatKey = chatKeyFromJson(item?.chatKey);
      if (chatKey) this.entries.set(bytesToHex(chatKey.convId), { chatKey, learnedAtMs: Number(item.learnedAtMs) || 0 });
    }
  }
  save() {
    if (this.unreadable || !this.storage?.write) return;
    try { this.storage.write(JSON.stringify([...this.entries.values()].map((e) => ({ chatKey: chatKeyToJson(e.chatKey), learnedAtMs: e.learnedAtMs })))); } catch { /* kept in memory */ }
  }
  key(convId) { this.load(); return this.entries.get(bytesToHex(convId))?.chatKey || null; }
  /** Every key with `peer`, the first learned first. */
  keysWith(peer) {
    this.load();
    const p = String(peer || "").toLowerCase();
    return [...this.entries.values()].filter((e) => e.chatKey.initiator === p || e.chatKey.responder === p).sort((a, b) => a.learnedAtMs - b.learnedAtMs).map((e) => e.chatKey);
  }
  peers() { this.load(); return new Set([...this.entries.values()].map((e) => peerOf(e.chatKey, this.account))); }
  /** True when it's new here (a message that waited for it can be read now). */
  add(chatKey) {
    this.load();
    const id = bytesToHex(chatKey.convId);
    if (this.entries.has(id) || (chatKey.initiator !== this.account && chatKey.responder !== this.account)) return false;
    this.entries.set(id, { chatKey, learnedAtMs: this.now() });
    this.save();
    this.waiting.delete(id);
    // told whether or not a message waited for it in this run: one read before a reload waits too (the app keeps from when)
    for (const listener of this.listeners) { try { listener({ peer: peerOf(chatKey, this.account), account: this.account }); } catch { /* a listener's own problem */ } }
    return true;
  }
  /** A setup this device sent that never landed: its key goes, so the next text starts a new one. */
  remove(convId) { this.load(); if (this.entries.delete(bytesToHex(convId))) this.save(); }
  /** Anyone can name a key nobody has: the oldest go past 500 (K audit 2026-12-21). */
  noteWaiting(convId) {
    const id = bytesToHex(convId);
    if (this.waiting.has(id)) return;
    this.waiting.add(id);
    if (this.waiting.size > 500) this.waiting.delete(this.waiting.values().next().value);
  }
  onLearned(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  get size() { this.load(); return this.entries.size; }
}

// MARK: - Reader (K QuantumSafeReader)

/** Opens quantum-safe sealed bytes. `context`: { keys, privateKey (Uint8Array), store, counterpart? }.
 *  Returns { status: "not" | "opened" | "waiting", plaintext?, chatKey? }. */
// The chat key is this chat's: sealed bytes copied off the chain and sent again by somebody else opened as theirs (K 38e3570e,
// audit 2026-12-28 M8). With no other side known, the key alone says whose it is.
const isFromCounterpart = (counterpart, chatKey, account) => !counterpart || peerOf(chatKey, account) === String(counterpart).toLowerCase();
export function openQuantumSafe(sealed, context) {
  const kind = quantumSafeKind(sealed);
  if (kind == null || !context?.keys) return { status: "not" };
  const { keys, store } = context;
  const account = keys.account;
  // notes to yourself and boxes are never a message from somebody else (K 2027-01-01)
  const from = String(context.counterpart || "").toLowerCase();
  if (from && from !== account && (kind === QS_KIND.selfSealed || kind === QS_KIND.box)) return { status: "not" };
  try {
    if (kind === QS_KIND.message) {
      const convId = messageConvId(sealed);
      if (!convId) return { status: "not" };
      const chatKey = store?.key(convId);
      if (!chatKey) { store?.noteWaiting(convId); return { status: "waiting" }; }
      if (!isFromCounterpart(context.counterpart, chatKey, account)) return { status: "not" };
      // from the other side, or one of this account's own sends read back
      for (const sender of [peerOf(chatKey, account), account]) {
        try { return { status: "opened", plaintext: openMessage(sealed, chatKey, sender), chatKey }; } catch { /* the other direction */ }
      }
      return { status: "not" };
    }
    if (kind === QS_KIND.setup) {
      const setup = parseSetup(sealed);
      if (!setup) return { status: "not" };
      // already learned (an earlier read, the other device's copy): no X-Wing needed
      const known = store?.key(setup.convId);
      if (known && isFromCounterpart(context.counterpart, known, account)) { try { return { status: "opened", plaintext: openSetupBody(setup, known), chatKey: known }; } catch { /* below */ } }
      const counterpart = String(context.counterpart || "").toLowerCase();
      if (!counterpart || counterpart === account) return { status: "not" };
      // sent to this account: X-Wing with its key `kid`, and today's ECDH with the sender's chatting key
      try {
        const opened = openSetupAsRecipient(setup, { ssX: kemDecapsulate(setup.ciphertext, keys.kemSeed(setup.kid)), ssEc: ecdhSecret(context.privateKey, counterpart), sender: counterpart, recipient: account });
        store?.add(opened.chatKey);
        return { status: "opened", ...opened };
      } catch { /* one this account sent */ }
      // sent by this account, from another device or before a restore: the chat key from its own copy
      try {
        const opened = openSetupAsSender(setup, { selfKey: keys.selfKey, sender: account, recipient: counterpart });
        store?.add(opened.chatKey);
        return { status: "opened", ...opened };
      } catch { return { status: "not" }; }
    }
    if (kind === QS_KIND.selfSealed) {
      try { return { status: "opened", plaintext: openSelf(sealed, keys.selfKey) }; } catch { return { status: "not" }; }
    }
    if (kind === QS_KIND.box) {
      const box = parseBox(sealed);
      if (!box) return { status: "not" };
      try { return { status: "opened", plaintext: openBox(box, kemDecapsulate(box.ciphertext, keys.kemSeed(box.kid)), account), box: true }; } catch { return { status: "not" }; }
    }
  } catch { return { status: "not" }; }
  return { status: "not" };
}

// MARK: - Sealing (K QuantumSafeSealing)

/** A setup the next text may carry: made fresh per build (X-Wing's encapsulation is random); after the send went out,
 *  `chatKeyIn(payload)` finds the one in the transaction that was sent. */
export class QuantumSafeSetupOffer {
  constructor({ account, peer, record, selfKey }) {
    this.account = String(account).toLowerCase();
    this.peer = String(peer).toLowerCase();
    this.record = record;
    this.selfKey = selfKey;
    this.made = new Map();
  }
  note(chatKey) { this.made.set(bytesToHex(chatKey.convId), chatKey); }
  /** The chat key of the setup in a sent payload (`kchat:1:comm:…:<base64>` or a first-contact `dm`), or of raw sealed bytes. */
  chatKeyIn(payloadOrBlob) {
    let blob = payloadOrBlob instanceof Uint8Array && quantumSafeKind(payloadOrBlob) != null ? payloadOrBlob : null;
    if (!blob) {
      const text = typeof payloadOrBlob === "string" ? payloadOrBlob : new TextDecoder().decode(payloadOrBlob || new Uint8Array(0));
      const last = text.split(":").pop();
      blob = base64ToBytes(last);
    }
    const setup = blob ? parseSetup(blob) : null;
    return setup ? this.made.get(bytesToHex(setup.convId)) || null : null;
  }
}

/** Seals `plaintext` to `recipient` the quantum-safe way when it can: with the chat's key, or as a setup when `offer` is
 *  for them. Your own chat (Your Address) is self-sealed (type 3). Null: today's way (no key with them, no keys here).
 *  `context`: { keys, store, cannotReadNow? }. `senderPrivateKey` null: a price, not a send (only the size matters). */
export function sealQuantumSafe(plaintext, recipient, { context, senderPrivateKey = null, offer = null } = {}) {
  if (!context?.keys) return null;
  const account = context.keys.account;
  const to = String(recipient || "").toLowerCase();
  if (!to || !xOnlyKeyOfAddress(to)) return null;
  if (to === account) return sealSelf(plaintext, context.keys.selfKey);
  // the saved keys couldn't be read just now: which chats are quantum-safe isn't known, so nothing goes today's way by mistake
  if (context.cannotReadNow) throw new Error("K couldn't read this account's chat keys. Unlock K and try again.");
  // once a chat has a key, never back (section 7). With two, the one they started (they're sure to have it); of theirs, the newest
  const known = context.store?.keysWith(to) || [];
  const theirs = known.filter((k) => k.initiator === to);
  const chatKey = theirs[theirs.length - 1] || known[0];
  if (chatKey) return sealMessage(plaintext, chatKey, account);
  if (!offer || offer.account !== account || offer.peer !== to) return null;
  const { ciphertext, sharedSecret } = kemEncapsulate(offer.record.kemPublicKey);
  const ssEc = senderPrivateKey ? ecdhSecret(senderPrivateKey, to) : new Uint8Array(32);
  const { blob, chatKey: made } = makeSetup({ plaintext, kid: offer.record.kid, ciphertext, ssX: sharedSecret, ssEc, sender: account, recipient: to, senderSelfKey: offer.selfKey });
  if (senderPrivateKey) offer.note(made);
  return blob;
}

// MARK: - Telling sealed payloads apart (K QuantumSafeLedger.isSealed)

function base64ToBytes(text) {
  const clean = String(text || "").trim();
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  try {
    const raw = atob(clean);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  } catch { return null; }
}
const PAY_PREFIXES = ["kchat:1:pay:", "ciph_msg:1:pay:", "ciph_msg:pay:"].map(utf8);
const startsWith = (bytes, prefix) => bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);

/** Whether a payload (bytes, or hex) holds quantum-safe sealed bytes: the sealed bytes themselves, the indexer's
 *  hex(base64(sealed)), or a raw transaction payload (`kchat:1:comm:<alias>:<base64>`, a `dm`, a payment's `kchat:1:pay:`). */
export function isQuantumSafePayload(payload) {
  const bytes = payload instanceof Uint8Array ? payload : hexToBytes(payload);
  if (!bytes || !bytes.length) return false;
  if (quantumSafeKind(bytes) != null) return true;
  for (const prefix of PAY_PREFIXES) if (startsWith(bytes, prefix) && quantumSafeKind(bytes.subarray(prefix.length)) != null) return true;
  if (bytes.length >= 200_000) return false;
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return false; }
  const whole = base64ToBytes(text);
  if (whole && quantumSafeKind(whole) != null) return true;
  const last = text.split(":").pop();
  const fromBase64 = base64ToBytes(last);
  if (fromBase64 && quantumSafeKind(fromBase64) != null) return true;
  const fromHex = hexToBytes(last);
  if (fromHex && quantumSafeKind(fromHex) != null) return true;
  for (const prefix of ["kchat:1:pay:", "ciph_msg:1:pay:", "ciph_msg:pay:"]) {
    if (text.startsWith(prefix)) { const blob = hexToBytes(text.slice(prefix.length)); if (blob && quantumSafeKind(blob) != null) return true; }
  }
  return false;
}

// MARK: - Ledger (K QuantumSafeLedger): which txids were sealed the quantum-safe way. Nothing secret.

export class QuantumSafeLedger {
  constructor({ storage = null, limit = 50_000 } = {}) {
    this.storage = storage;
    this.limit = limit;
    this.order = [];
    this.ids = new Set();
    this.loaded = false;
    this.unreadable = false;
    this.listeners = new Set();
    this.saveTimer = null;
  }
  load() {
    if (this.loaded) return;
    this.loaded = true;
    let text = null;
    try { text = this.storage?.read?.() ?? null; } catch { this.unreadable = true; return; }
    if (text == null) return;
    if (typeof text !== "string") { this.unreadable = true; return; }
    for (const line of text.split("\n")) if (/^[0-9a-f]{64}$/.test(line) && !this.ids.has(line)) { this.ids.add(line); this.order.push(line); }
  }
  has(txId) { this.load(); return Boolean(txId) && this.ids.has(String(txId).toLowerCase()); }
  note(txId) {
    const id = String(txId || "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id)) return;
    this.load();
    if (this.ids.has(id)) return;
    this.ids.add(id);
    this.order.push(id);
    if (this.order.length > this.limit) for (const old of this.order.splice(0, this.order.length - this.limit)) this.ids.delete(old);
    if (!this.saveTimer) this.saveTimer = setTimeout(() => { this.saveTimer = null; if (!this.unreadable) { try { this.storage?.write?.(this.order.join("\n")); } catch { /* memory only */ } } }, 500);
    for (const listener of this.listeners) { try { listener(id); } catch { /* a listener's own problem */ } }
  }
  /** `txId` when `payload` (bytes or hex, any form) is quantum-safe. */
  noteIfSealed(txId, payload) { if (txId && payload && isQuantumSafePayload(payload)) this.note(txId); }
  onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  get size() { this.load(); return this.ids.size; }
}
