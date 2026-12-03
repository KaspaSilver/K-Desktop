// KasSigner multisig (K 345a03c3, owner 2026-12-03): Kaspa's 45' scheme as rusty-kaspa's wallet and KasSigner
// v1.1 make it. M of N cosigner keys (2 to 5), every address a P2SH of `OP_M <keys> OP_N OP_CHECKMULTISIG`.
// Only public keys here: every signature is made on a KasSigner. Mainnet alone, as a unit signs for no other.
//
// The group and its addresses (K MultisigGroup), what a unit or another K hands over (MultisigImport), a spend
// going round its cosigners (MultisigTransaction) and the same things as chat messages (MultisigMessage).
// Nothing read from a code, a paste or a chat is trusted: scripts are rebuilt from the group's own keys and
// every signature is verified over the transaction. Pure: no DOM, no WASM, no network. Checked against
// KasSigner's own vectors, byte for byte, by tools/test-multisig.mjs: run it after any change.

import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import { p2shScript, pushData, concat, bytesEqual } from "../engine/kachat-names/codec.js";
import { p2shAddress, addressFromScriptPublicKey } from "../engine/kachat-names/registry-state.js";
import { computeSighash, restModelTxIdHex } from "../engine/payment-signatures.js";
import { bytesToHex, hexToBytes, looksLikeKspt, decodeKspt, encodeGroupKspt, KSPT_VERSION_V6 } from "./kspt.js";

const Point = secp256k1.Point;
const ORDER = Point.Fn.ORDER;
const HARDENED = 0x80000000;
export const RECEIVE_CHAIN = 0;
export const CHANGE_CHAIN = 1;
/** The most keys a KasSigner signs with. */
export const MULTISIG_MAX_KEYS = 5;
const DESCRIPTOR_PREFIX = "multi_hd45(";
const COSIGNER_PATH = "/45'/111111'/0']";

/** An error whose words are K's, with `code` for what a screen does about it. */
export class MultisigError extends Error {
  constructor(code, message) { super(message); this.name = "MultisigError"; this.code = code; }
}
const ERRORS = {
  notADescriptor: "That isn't a KasSigner multisig descriptor.",
  badKey: "That isn't a multisig kpub from KasSigner.",
  notACosignerKey: "That's a watch-only kpub, not a multisig one. A wallet made with it could never be spent. On KasSigner, choose kpub Multisig QR.",
  repeatedKey: "That key is already in this wallet.",
  keyCount: "A multisig wallet takes 2 to 5 keys.",
  threshold: "The signatures needed must be between 1 and the number of keys.",
  // a transaction
  notARequest: "That isn't a multisig transaction K can read.",
  otherWallet: "That transaction doesn't spend from this multisig wallet.",
  badSignature: "A signature in it is wrong, so it won't be used. Sign again on KasSigner.",
  otherTransaction: "That's a different transaction from the one shown here, so it won't be used.",
  nothingNew: "There's no new signature in it. Sign with another cosigner's KasSigner.",
  notComplete: "It doesn't have enough signatures yet.",
  // the wallet (ui/multisig-manager.js)
  unreadable: "Couldn't read this wallet's coins. Check your connection and try again.",
  noCoins: "This wallet has no Kaspa to send.",
  notEnough: "Insufficient funds to cover that amount plus the network fee",
  tooManyCoins: "That amount needs more coins than KasSigner can sign at once. Send a smaller amount.",
  coinsGone: "This transaction's Kaspa isn't there any more. Another signer may have just sent it: check that it arrived before you make a new one.",
  changeOutOfReach: "Don't sign this one. It sends this wallet's own Kaspa to an address so far ahead that nobody's K would find it. Ask whoever made it to make a new one.",
  badAddress: "Enter a valid Kaspa address.",
  noWallet: "You don't have the multisig wallet this is for yet. Ask who sent it to send you the wallet too: they open it, tap the key button, then Send to the Signers in Chat.",
};
export const multisigError = (code) => new MultisigError(code, ERRORS[code] || code);

// MARK: - Extended public keys

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Decode(text) {
  let value = 0n;
  for (const char of text) {
    const at = BASE58.indexOf(char);
    if (at < 0) return null;
    value = value * 58n + BigInt(at);
  }
  const bytes = [];
  while (value > 0n) { bytes.unshift(Number(value & 0xffn)); value >>= 8n; }
  for (const char of text) { if (char !== "1") break; bytes.unshift(0); }
  return new Uint8Array(bytes);
}
function base58Encode(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let text = "";
  while (value > 0n) { text = BASE58[Number(value % 58n)] + text; value /= 58n; }
  for (const byte of bytes) { if (byte) break; text = `1${text}`; }
  return text;
}
const checksum = (body) => sha256(sha256(body)).slice(0, 4);
const KPUB_VERSION = [0x03, 0x8f, 0x33, 0x2e];
const KPUB_BYTES = 78;

/** A kpub's parts, or null: `{ depth, chainCode, point }`. */
function parseKpub(text) {
  const clean = String(text || "");
  if (!clean.startsWith("kpub") || clean.length > 120) return null;
  const raw = base58Decode(clean);
  if (!raw || raw.length !== KPUB_BYTES + 4) return null;
  const body = raw.slice(0, KPUB_BYTES);
  if (!bytesEqual(checksum(body), raw.slice(KPUB_BYTES)) || !KPUB_VERSION.every((b, i) => body[i] === b)) return null;
  try { return { depth: body[4], chainCode: body.slice(13, 45), point: Point.fromBytes(body.slice(45)) }; } catch { return null; }
}
/** BIP32's public child, not hardened. */
function childKey(parent, index) {
  if (!Number.isInteger(index) || index < 0 || index >= HARDENED || parent.depth >= 255) throw multisigError("badKey");
  const data = new Uint8Array(37);
  data.set(parent.point.toBytes(true));
  new DataView(data.buffer).setUint32(33, index);
  const hash = hmac(sha512, parent.chainCode, data);
  const tweak = BigInt(`0x${bytesToHex(hash.slice(0, 32))}`);
  if (tweak >= ORDER) throw multisigError("badKey");
  const point = tweak === 0n ? parent.point : Point.BASE.multiply(tweak).add(parent.point);
  if (point.equals(Point.ZERO)) throw multisigError("badKey");
  return { depth: parent.depth + 1, chainCode: hash.slice(32), point };
}
/** A key at `m/45'/111111'/0'` that works: depth 3, and its first child can be made. */
function cosignerKey(text) {
  const key = parseKpub(text);
  if (!key || key.depth !== 3) return null;
  try { childKey(key, 0); } catch { return null; }
  return key;
}
export const shortKpub = (kpub) => `${String(kpub).slice(0, 10)}…${String(kpub).slice(-8)}`;

// MARK: - The group

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const placeKey = (place) => `${place.cosigner}/${place.chain}/${place.index}`;
const isPlace = (place, total) => Number.isInteger(place?.cosigner) && place.cosigner >= 0 && place.cosigner < total
  && (place.chain === RECEIVE_CHAIN || place.chain === CHANGE_CHAIN) && Number.isInteger(place.index) && place.index >= 0 && place.index < HARDENED;

/**
 * M of N cosigner keys. The keys are kept in cosigner order: their base58 texts sorted, so every unit and
 * wallet holding the same keys builds the same addresses, and a key's place in that order is its cosigner
 * number and its place in every script. A place is `{ cosigner, chain, index }`: whose branch, receive (0) or
 * change (1), and its number.
 */
export class MultisigGroup {
  constructor(required, kpubs) {
    if (!Array.isArray(kpubs) || kpubs.length < 2 || kpubs.length > MULTISIG_MAX_KEYS) throw multisigError("keyCount");
    if (!Number.isInteger(required) || required < 1 || required > kpubs.length) throw multisigError("threshold");
    const sorted = kpubs.map(String).sort(byText);
    const keys = sorted.map(cosignerKey);
    if (keys.some((key) => !key)) throw multisigError("badKey");
    // by its public key, whatever its text says: the holder of a key twice in a group could not tell which
    // place is theirs
    if (new Set(keys.map((key) => bytesToHex(key.point.toBytes(true)))).size !== keys.length) throw multisigError("repeatedKey");
    this.required = required;
    this.kpubs = Object.freeze(sorted);
    this.roots = keys;
    this.branches = new Map(); // "cosigner/chain" -> every key worked down to it, once
    this.derived = new Map(); // placeKey -> { keys, redeem, script, address }
  }

  /** `multi_hd45(M,<kpub>,...)`, with or without KasSigner's `#` line above it. The written order means nothing. */
  static fromDescriptor(text) {
    let body = String(text || "").replace(/^﻿/, "").trim();
    if (body.startsWith("#")) {
      const end = body.search(/[\r\n]/);
      if (end < 0) throw multisigError("notADescriptor");
      body = body.slice(end).trim();
    }
    if (!body.startsWith(DESCRIPTOR_PREFIX) || !body.endsWith(")")) throw multisigError("notADescriptor");
    const [first, ...keys] = body.slice(DESCRIPTOR_PREFIX.length, -1).split(",");
    if (!/^[1-9][0-9]{0,3}$/.test(first)) throw multisigError("notADescriptor");
    return new MultisigGroup(Number(first), keys);
  }

  get total() { return this.kpubs.length; }
  /** "2 of 3" */
  get title() { return `${this.required} of ${this.total}`; }
  /** The whole group in one line: what every cosigner keeps, and what a KasSigner loads to check change. */
  get descriptor() { return `${DESCRIPTOR_PREFIX}${this.required},${this.kpubs.join(",")})`; }
  equals(other) { return other instanceof MultisigGroup && this.descriptor === other.descriptor; }
  /** A key's cosigner number, or -1. */
  position(kpub) { return this.kpubs.indexOf(kpub); }

  /** One address: its x-only keys in cosigner order, redeem script, locking script and address. */
  at(place) {
    if (!isPlace(place, this.total)) throw multisigError("otherWallet");
    const id = placeKey(place);
    const known = this.derived.get(id);
    if (known) return known;
    const branch = `${place.cosigner}/${place.chain}`;
    let parents = this.branches.get(branch);
    if (!parents) {
      parents = this.roots.map((key) => childKey(childKey(key, place.cosigner), place.chain));
      this.branches.set(branch, parents);
    }
    const keys = parents.map((key) => childKey(key, place.index).point.toBytes(true).slice(1));
    const redeem = concat([0x50 + this.required], ...keys.flatMap((key) => [[0x20], key]), [0x50 + keys.length, 0xae]);
    const script = p2shScript(redeem);
    const made = { keys, redeem, script, address: p2shAddress(script, "kaspa") };
    this.derived.set(id, made);
    return made;
  }
  address(place) { return this.at(place).address; }

  /** Bytes a signed input's script takes: the signatures, then the redeem script pushed. */
  get signatureScriptLength() {
    const redeem = 3 + 33 * this.total;
    return this.required * 66 + (redeem <= 75 ? 1 : 2) + redeem;
  }
}
const groupOrNull = (make) => { try { return make(); } catch { return null; } };

// MARK: - What a KasSigner (or another K) hands over while a wallet is being made

/**
 * A cosigner's key or a whole wallet, from a scan's bytes or a pasted text: `{ kind: "key", kpub, marked }` or
 * `{ kind: "group", group }`. Throws MultisigError. `marked`: the key came with its path
 * (`[fingerprint/45'/111111'/0']kpub...`), so it's certainly a multisig one. A bare kpub is the same 111
 * characters as a watch-only (44') one: only the person knows which screen it was read from.
 */
export function readMultisigImport(source) {
  let text = source;
  if (source instanceof Uint8Array) {
    // a kpub's raw form: what one KasSigner shows another
    if (source.length === KPUB_BYTES + 1 && source[0] === 0x01 && KPUB_VERSION.every((b, i) => source[i + 1] === b)) {
      const body = source.slice(1);
      return readKey(base58Encode(concat(body, checksum(body))), false);
    }
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(source); } catch { throw multisigError("badKey"); }
  }
  const clean = String(text || "").trim();
  if (clean.startsWith("[")) {
    const rest = clean.slice(9);
    if (!/^\[[0-9a-fA-F]{8}/.test(clean)) throw multisigError("badKey");
    if (!rest.startsWith(COSIGNER_PATH)) throw multisigError(rest.startsWith("/44'") ? "notACosignerKey" : "badKey");
    return readKey(rest.slice(COSIGNER_PATH.length), true);
  }
  if (clean.startsWith("kpub")) return readKey(clean, false);
  if (clean.includes(DESCRIPTOR_PREFIX)) return { kind: "group", group: MultisigGroup.fromDescriptor(clean) };
  throw multisigError("badKey");
}
function readKey(kpub, marked) {
  if (!cosignerKey(kpub)) throw multisigError("badKey");
  return { kind: "key", kpub, marked };
}

// MARK: - A spend going round its cosigners

/** The mainnet address a key's or a script hash's output pays, null for any other script. */
function paidAddress(script) {
  const b = script || [];
  const known = (b.length === 34 && b[0] === 0x20 && b[33] === 0xac) || (b.length === 35 && b[0] === 0x21 && b[34] === 0xab)
    || (b.length === 35 && b[0] === 0xaa && b[1] === 0x20 && b[34] === 0x87);
  return known ? addressFromScriptPublicKey(b, "kaspa") : null;
}
const sum = (items, amount) => items.reduce((total, item) => total + amount(item), 0n);

/**
 * A multisig spend: a KSPT whose every input is this group's, with the signatures collected so far. Made with
 * `build` or `read`; never changed, `adding` gives another. Inputs: `{ txId, index, amount, place, address,
 * script, redeem, signatures: Map(position -> 64 bytes, checked) }`. Outputs: `{ amount, script, address,
 * place }`, `place` set when the group's own keys make the address: change.
 */
export class MultisigTransaction {
  constructor(group, inputs, outputs) { this.group = group; this.inputs = inputs; this.outputs = outputs; }

  /** `coins`: `[{ txId, index, amount, script, place }]`; `outputs`: `[{ script, amount, place }]` (bytes, BigInt). */
  static build(group, coins, outputs) {
    const inputs = coins.map((coin) => {
      const own = group.at(coin.place);
      if (!bytesEqual(own.script, coin.script)) throw multisigError("otherWallet");
      return { txId: coin.txId.toLowerCase(), index: coin.index, amount: BigInt(coin.amount), place: { ...coin.place }, address: own.address, script: own.script, redeem: own.redeem, signatures: new Map() };
    });
    const made = outputs.map((output) => {
      if (output.place && !bytesEqual(group.at(output.place).script, output.script)) throw multisigError("otherWallet");
      return { amount: BigInt(output.amount), script: output.script, address: paidAddress(output.script), place: output.place ? { ...output.place } : null };
    });
    const transaction = new MultisigTransaction(group, inputs, made);
    if (!inputs.length || !made.length || made.some((o) => !o.address) || transaction.totalIn < transaction.totalOut) throw multisigError("notARequest");
    return transaction;
  }

  /** One read from bytes: every script rebuilt, every signature verified. Throws MultisigError. */
  static read(kspt, group) {
    let decoded;
    try { decoded = decodeKspt(kspt); } catch { throw multisigError("notARequest"); }
    if (decoded.version !== KSPT_VERSION_V6 || decoded.txVersion !== 0 || decoded.lockTime !== 0n || decoded.gas !== 0n
      || decoded.payloadHex || !/^0+$/.test(decoded.subnetworkIdHex)) throw multisigError("notARequest");
    const inputPlaces = new Map(), outputPlaces = new Map();
    for (const record of decoded.records) {
      const place = { cosigner: record.cosigner, chain: record.chain, index: record.addrIndex };
      if (record.type === "inputHint") inputPlaces.set(record.index, place);
      else if (record.type === "outputHint") outputPlaces.set(record.index, place);
      else throw multisigError("notARequest"); // covenants, or another kind of wallet's inputs
    }
    const seen = new Set();
    const inputs = decoded.inputs.map((input, i) => {
      const place = inputPlaces.get(i);
      if (!place) throw multisigError("notARequest");
      const own = isPlace(place, group.total) ? groupOrNull(() => group.at(place)) : null;
      if (!own || input.spkVersion !== 0 || input.spkScriptHex !== bytesToHex(own.script) || input.redeemScriptHex !== bytesToHex(own.redeem)) throw multisigError("otherWallet");
      // exactly what a spend of this group commits: one signature operation a key, no relative lock
      const outpoint = `${input.prevTxId}:${input.prevIndex}`;
      if (input.sigOpCount !== group.total || input.sequence !== 0n || seen.has(outpoint)) throw multisigError("notARequest");
      seen.add(outpoint);
      return { txId: input.prevTxId, index: input.prevIndex, amount: input.amountSompi, place, address: own.address, script: own.script, redeem: own.redeem, signatures: new Map() };
    });
    const outputs = decoded.outputs.map((output, i) => {
      const script = hexToBytes(output.spkScriptHex);
      const address = output.spkVersion === 0 && output.valueSompi > 0n ? paidAddress(script) : null;
      if (!address) throw multisigError("notARequest");
      const place = outputPlaces.get(i) || null;
      if (place && !(isPlace(place, group.total) && bytesEqual(groupOrNull(() => group.at(place))?.script || new Uint8Array(0), script))) throw multisigError("otherWallet");
      return { amount: output.valueSompi, script, address, place };
    });
    const transaction = new MultisigTransaction(group, inputs, outputs);
    if (transaction.totalIn < transaction.totalOut) throw multisigError("notARequest");
    // last: the hashes are over everything above
    decoded.inputs.forEach((input, i) => {
      if (!input.signatures.length) return;
      const hash = computeSighash(transaction.model, i, inputs[i].script, inputs[i].amount);
      const keys = group.at(inputs[i].place).keys;
      for (const signature of input.signatures) {
        const bytes = hexToBytes(signature.signatureHex);
        let ok = false;
        try { ok = signature.sighashType === 0x01 && signature.pubkeyPos < group.total && schnorr.verify(bytes, hash, keys[signature.pubkeyPos]); } catch { ok = false; }
        if (!ok) throw multisigError("badSignature");
        inputs[i].signatures.set(signature.pubkeyPos, bytes);
      }
    });
    return transaction;
  }

  // what it does
  get totalIn() { return sum(this.inputs, (i) => i.amount); }
  get totalOut() { return sum(this.outputs, (o) => o.amount); }
  get fee() { return this.totalIn - this.totalOut; }
  /** Outputs that leave the wallet. */
  get payments() { return this.outputs.filter((output) => !output.place); }
  get paid() { return sum(this.payments, (o) => o.amount); }
  /** All of what comes back: one made elsewhere can have several. */
  get change() { return sum(this.outputs.filter((output) => output.place), (o) => o.amount); }

  /** The cosigners (by number) who have signed every input, in order. */
  get signers() {
    const [first, ...rest] = this.inputs;
    return [...first.signatures.keys()].filter((position) => rest.every((input) => input.signatures.has(position))).sort((a, b) => a - b);
  }
  get isComplete() { return this.signers.length >= this.group.required; }

  /** The request, with every signature collected: a KasSigner checks the ones already in. */
  get kspt() {
    const hint = (place) => ({ cosigner: place.cosigner, chain: place.chain, addrIndex: place.index });
    return encodeGroupKspt({
      inputs: this.inputs.map((input) => ({
        prevTxId: input.txId, prevIndex: input.index, amountSompi: input.amount, sequence: 0n, sigOpCount: this.group.total, spkVersion: 0,
        script: input.script, redeem: input.redeem, hint: hint(input.place),
        signatures: [...input.signatures].sort((a, b) => a[0] - b[0]).map(([pubkeyPos, signature]) => ({ pubkeyPos, sighashType: 0x01, signature })),
      })),
      outputs: this.outputs.map((output) => ({ valueSompi: output.amount, spkVersion: 0, script: output.script, hint: output.place ? hint(output.place) : null })),
    });
  }

  /** The same transaction, whoever has signed it. */
  isSameAs(other) {
    return this.group.equals(other.group) && this.txId === other.txId
      && this.inputs.every((input, i) => input.amount === other.inputs[i].amount && bytesEqual(input.script, other.inputs[i].script));
  }
  /** This one with another copy's signatures too (read, so each is checked already). Throws when it's another
   *  transaction or adds no signer. */
  adding(reply) {
    if (!this.isSameAs(reply)) throw multisigError("otherTransaction");
    // the one already held stays: the same cosigner signing twice is no conflict
    const merged = new MultisigTransaction(this.group, this.inputs.map((input, i) => ({ ...input, signatures: new Map([...reply.inputs[i].signatures, ...input.signatures]) })), this.outputs);
    if (merged.signers.length <= this.signers.length) throw multisigError("nothingNew");
    return merged;
  }

  get model() {
    return {
      version: 0, lockTime: 0n, subnetworkId: new Uint8Array(20), gas: 0n, payload: new Uint8Array(0),
      inputs: this.inputs.map((input) => ({ txid: hexToBytes(input.txId), index: input.index, sequence: 0n, sigOpCount: this.group.total })),
      outputs: this.outputs.map((output) => ({ amount: output.amount, scriptVersion: 0, script: output.script, covenant: null })),
    };
  }
  /** The same for every copy of it, signed or not: a transaction's id leaves the signatures out. */
  get txId() { return (this.knownId ||= restModelTxIdHex(this.model)); }

  /** Each input's signature script, ready for the network: the lowest M signatures in key order, then the
   *  redeem script. */
  finishedScripts() {
    const signing = this.signers.slice(0, this.group.required);
    if (signing.length !== this.group.required) throw multisigError("notComplete");
    return this.inputs.map((input) => concat(...signing.flatMap((position) => [[0x41], input.signatures.get(position), [0x01]]), pushData(input.redeem)));
  }
}

// MARK: - As text, in a paste or a chat

/** A request's bytes from pasted text: hex (Copy Request) or base64 (a chat's own form), null otherwise. A
 *  message copied out of a chat may start with a line of names. */
export function ksptFromText(text) {
  let body = String(text || "").trim();
  if (body.startsWith("#")) body = body.replace(/^[^\r\n]*/, "");
  const packed = body.replace(/\s+/g, "");
  let data = packed ? hexToBytes(packed) : null; // hex is also valid base64, so it's tried first
  if (!data && /^[A-Za-z0-9+/]+={0,2}$/.test(packed)) { try { data = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)); } catch { data = null; } }
  return data && looksLikeKspt(data) ? data : null;
}
export const ksptText = (kspt) => bytesToHex(kspt);

const PEOPLE_START = "#K ";
// The fingerprint is KasSigner's own business: zeros, as everywhere, mean it isn't known.
const KEY_START = "[00000000/45'/111111'/0']";
function splitPeople(text) {
  if (!text.startsWith(PEOPLE_START)) return { people: null, body: text };
  const end = text.slice(0, 600).indexOf("\n"); // five addresses at most: an ordinary long message isn't searched
  return end < 0 ? { people: null, body: text } : { people: text.slice(PEOPLE_START.length, end), body: text.slice(end + 1) };
}

/** What a message is when it's nothing but a piece of multisig: "request", "wallet", "key" or null. Only its
 *  first characters are looked at: every bubble and list row asks. */
export function multisigMessageKind(message) {
  const text = String(message || "");
  switch (text[0]) {
    case "#": { const { body } = splitPeople(text); return body.startsWith("#") ? null : multisigMessageKind(body); }
    // "KSPT" and version 6, in base64 (its seventh character also carries the next byte's first bits) and in hex
    case "S": return /^S1NQVA[YZab]/.test(text) && text.length > 200 ? "request" : null;
    case "4": return text.slice(0, 10).toLowerCase() === "4b53505406" && text.length > 300 ? "request" : null;
    case "m": return text.startsWith(DESCRIPTOR_PREFIX) ? "wallet" : null;
    case "[": return text.slice(9).startsWith(`${COSIGNER_PATH}kpub`) ? "key" : null;
    default: return null;
  }
}
/** The message read: `{ kind: "request", kspt }`, `{ kind: "wallet", group }`, `{ kind: "key", kpub }` or null. */
export function readMultisigMessage(message) {
  const { body } = splitPeople(String(message || ""));
  const kind = multisigMessageKind(body);
  try {
    if (kind === "request") { const kspt = ksptFromText(body); return kspt ? { kind, kspt } : null; }
    if (kind === "wallet") { const read = readMultisigImport(body); return read.kind === "group" ? { kind, group: read.group } : null; }
    if (kind === "key") { const read = readMultisigImport(body); return read.kind === "key" ? { kind, kpub: read.kpub } : null; }
  } catch { /* not one after all */ }
  return null;
}
/** Who its sender named for each key, `{ position: address }`: a line over a wallet or a transaction
 *  (`#K 0=kaspa:...,2=kaspa:...`), so every signer's K can say whose turn it is. Only names: nothing is decided
 *  by it. `isAddress`: the app's own check. */
export function peopleInMultisigMessage(message, isAddress = (address) => /^kaspa:[a-z0-9]{61,63}$/.test(address)) {
  const people = {};
  for (const entry of (splitPeople(String(message || "")).people || "").split(",").slice(0, MULTISIG_MAX_KEYS)) {
    const found = /^([0-4])=(.+)$/.exec(entry);
    const address = found?.[2].toLowerCase();
    if (address && isAddress(address)) people[Number(found[1])] = address;
  }
  return people;
}
/** What's sent: the same text Paste reads. */
export function multisigMessageText(message, people = {}) {
  if (message.kind === "key") return KEY_START + message.kpub;
  const text = message.kind === "wallet" ? message.group.descriptor : btoa(String.fromCharCode(...message.kspt));
  const named = Object.entries(people).filter(([, address]) => address).sort(([a], [b]) => a - b);
  return named.length ? `${PEOPLE_START}${named.map(([position, address]) => `${position}=${address}`).join(",")}\n${text}` : text;
}
/** The line a list, a quote and a notification show instead of it (K MultisigMessage.preview), or null. */
export function multisigMessagePreview(message) {
  return { request: "Multisig transaction to sign", wallet: "Multisig wallet", key: "Multisig key" }[multisigMessageKind(message)] || null;
}
