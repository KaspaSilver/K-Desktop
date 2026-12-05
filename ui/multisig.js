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
    // A scanned code is a whole key or a whole wallet, nothing else: one frame of a wallet's code, or one cut short,
    // holds keys too, and was read as one (K 1756bbed).
    const code = text.split(/\r\n|\r|\n/).filter((line) => !line.trim().startsWith("#")).join("").replace(/\s+/g, "");
    const keys = keysInText(code);
    if (!(code.startsWith(DESCRIPTOR_PREFIX) ? code.endsWith(")") : keys.length === 1 && keys[0] === code)) {
      throw multisigError(code.includes(DESCRIPTOR_PREFIX) ? "notADescriptor" : "badKey");
    }
    text = code;
  }
  // read wherever it stands in the text: pasted from a chat it may have words around it
  const clean = codeInText(text);
  // a wallet's code cut short is no key: its first key isn't the wallet (K 1756bbed)
  if (clean.startsWith(DESCRIPTOR_PREFIX) || straight(text).includes(DESCRIPTOR_PREFIX)) return { kind: "group", group: MultisigGroup.fromDescriptor(clean) };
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

// MARK: - As text (K e36493c5 MultisigText, owner 2026-12-03: no chat integration, only copy and paste)

// What multisig's Copy buttons put on the clipboard and its Paste buttons read: ordinary text for any chat, group
// or note. A `#` line on top says what it is; KasSigner's own files start with one too, and readers skip it.
// Nothing pasted is trusted: MultisigGroup and MultisigTransaction check all of it.

/** The key with the path that makes it a multisig one. Its seed's fingerprint isn't known here: zeros. */
export const keyText = (kpub) => `# Multisig key\n[00000000/45'/111111'/0']${kpub}`;
export const walletText = (group) => `# Multisig wallet, ${group.title}\n${group.descriptor}`;
/** The transaction with the signatures so far, in base64: a third shorter than hex. */
export const requestText = (transaction) => `# Multisig transaction, ${progressText(transaction)}\n${btoa(String.fromCharCode(...transaction.kspt))}`;
export const progressText = (transaction) => `${Math.min(transaction.signers.length, transaction.group.required)} of ${transaction.group.required} signatures`;
/** Whatever a person somewhere else needs to do to get their key here. */
export const inviteText = (required, total) => `I'm setting up a ${required} of ${total} multisig wallet and need your KasSigner's key. In K, open Wallet > Cold Storage > Multisig Wallet > Someone Else Is Making It. Scan your key, tap Copy My Key and paste it here. I'll send you the finished wallet once I have every key.`;

/** Keyboards and notes turn the path's ' into a curly one. */
const straight = (text) => String(text || "").replace(/^\uFEFF/, "").replace(/[\u2018\u2019\u2032]/g, "'");
/** Every key in a text, with its path when it has one: several people's answers copied together. */
export const keysInText = (text) => straight(text).match(/(?:\[[0-9a-fA-F]{8}\/[0-9'/]+\])?kpub[1-9A-HJ-NP-Za-km-z]{100,120}/g) || [];
/** The descriptor, else the first key, else the text itself. */
export function codeInText(text) {
  const clean = straight(text);
  const start = clean.indexOf(DESCRIPTOR_PREFIX), end = start < 0 ? -1 : clean.indexOf(")", start);
  // a chat or a mail can have broken it over lines
  if (end > 0) return clean.slice(start, end + 1).replace(/\s+/g, "");
  return keysInText(text)[0] || clean.trim();
}
/** A request's bytes from a text, with words around it or broken over lines, in hex or base64; null otherwise. */
export function ksptFromText(text) {
  const lines = String(text || "").split(/\r\n|\r|\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const code = (packed) => {
    let data = /^(?:[0-9a-f]{2})+$/i.test(packed) ? hexToBytes(packed) : null; // hex is also valid base64, so it's tried first
    if (!data && packed.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(packed)) { try { data = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)); } catch { data = null; } }
    return data && looksLikeKspt(data) ? data : null;
  };
  const whole = code(lines.join("").replace(/\s+/g, ""));
  if (whole) return whole;
  // broken over lines with words around it: from each line it could start on, as many as make it whole
  const few = lines.slice(0, 400);
  for (let start = 0; start < few.length; start += 1) {
    if (few[start].length < 8) continue;
    let joined = "", best = null;
    for (const line of few.slice(start)) {
      if (!/^[A-Za-z0-9+/=]+$/.test(line)) break;
      joined += line;
      best = code(joined) || best;
    }
    if (best) return best;
  }
  // a single word of a sentence
  for (const word of lines.join(" ").split(/\s+/)) { const found = word.length > 8 && code(word); if (found) return found; }
  return null;
}
export const ksptText = (kspt) => bytesToHex(kspt);
