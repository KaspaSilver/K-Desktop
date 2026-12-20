// Gift Requests (K b4ca4a7b GiftRequestPot.swift, owner 2026-12-05): a permanent link for a bio. Someone new to K taps
// it, makes an account and asks its owner for a gift; the owner sees who asked and decides. Someone new has no Kaspa,
// so the owner's request pot pays the network fee of a request: a transaction spending one of the pot's coins straight
// back to the pot, carrying a note sealed to the owner (K contracts/gift_request_pot.sil). The network keeps the pot's
// rules: asking needs no key, and nothing but the fee leaves; only the owner takes the Kaspa out. No indexer, no server.
// MESSAGING.md "Gift Requests" (`kchat:1:giftask:`) is the format; this is K's, byte for byte.
import { sha256 } from "@noble/hashes/sha2.js";
import { buildContractSpend, ContractSpendError } from "./contract-spend.js";
import { scriptPublicKeyFromAddress } from "./payment-signatures.js";
import { concat, hex, unhex, utf8, p2shScript } from "./kachat-names/codec.js";
import { p2shAddress, addressOf, keyOf, addressPrefix } from "./kachat-names/registry-state.js";
import { toActiveNetworkAddress } from "./network.js";
import { signBytes, verifyBytes } from "./group.js";
import { sealKasiaBytes, openKasiaBytes } from "./kasia-cipher.js";
import { boxTo, openQuantumSafe, quantumSafeKind, QS_KIND } from "./quantum-safe.js";
import { GIFT_LINK_HOST } from "./kaspa-gift.js";

/** What one request may cost the pot at most, how often each coin can be asked with (DAA score, ten a second), and the
 *  least a request leaves on a coin: all as the contract has them. Version 2 (K 9ca47639, contracts/gift_request_pot_v2.sil,
 *  owner 2026-12-19) is version 1 with room for a note sealed to the owner's quantum-safe key: a cap of 0.005 KAS. */
export const GIFT_REQUEST_MAX_FEE = 250_000n;
export const GIFT_REQUEST_MAX_FEE_V2 = 500_000n;
export const giftRequestMaxFee = (version = 1) => (Number(version) === 2 ? GIFT_REQUEST_MAX_FEE_V2 : GIFT_REQUEST_MAX_FEE);
export const GIFT_REQUEST_GAP = 6_000n;
export const GIFT_REQUEST_LEAST = 10_000_000n;
/** About what a request costs the pot, for "About N requests" (a note of a few words is 0.0011 KAS, a full one 0.002). */
export const GIFT_REQUEST_USUAL_FEE = 150_000n;
/** Version 2's note is a quantum-safe box, about 1,160 bytes more: about 0.0037 KAS a request (K usualFeeSompi(version:)). */
export const giftRequestUsualFee = (version = 1) => (Number(version) === 2 ? 375_000n : GIFT_REQUEST_USUAL_FEE);

/** silverc's dispatch tags. */
export const GIFT_REQUEST_TAGS = Object.freeze({ ask: "030e3147", takeOut: "8e53bef6" });

/** What silverc makes of contracts/gift_request_pot.sil, before and after the owner's key (K GiftRequestPot.head/tail). */
export const GIFT_REQUEST_HEAD = unhex(
  "7604030e3147876375b3519c69b4519c6902701776000500000000" + "01a569b1b9bf00c378876900d520" + "00".repeat(32)
  + "876900c2b9be0390d00394a26900c204809698" + "00a26975516776048e53bef6876375768201419d757620",
);
export const GIFT_REQUEST_TAIL = unhex("ac697551676a6868");
/** Version 2's script is version 1's with MAX_FEE pushed as 500,000 instead of 250,000 (K headV2, checked against silverc
 *  by K's GiftRequestSelfTest). */
export const GIFT_REQUEST_HEAD_V2 = (() => {
  const text = hex(GIFT_REQUEST_HEAD);
  const at = text.indexOf("0390d003");
  return unhex(`${text.slice(0, at)}0320a107${text.slice(at + 8)}`);
})();
const headFor = (version) => (version === 2 ? GIFT_REQUEST_HEAD_V2 : GIFT_REQUEST_HEAD);

/** The pot of whoever's chatting address this is (a Schnorr address on this network), or null. `version` 1
 *  (contracts/gift_request_pot.sil, notes sealed today's way) or 2 (the note a box to the owner's quantum-safe key). One
 *  link, two pots: someone asking uses version 2 once the owner has published a quantum-safe key, and the owner's K reads
 *  both and moves version 1's Kaspa over (ui/gift-request-manager.js). */
export class GiftRequestPot {
  constructor(owner, version = 1) {
    if (!(owner instanceof Uint8Array) || owner.length !== 32) throw new ContractSpendError("That isn't a chatting address.");
    if (version !== 1 && version !== 2) throw new ContractSpendError("That isn't a gift request pot.");
    this.owner = owner;
    this.version = version;
    this.redeem = concat(headFor(version), owner, GIFT_REQUEST_TAIL);
    this.lockingScript = p2shScript(this.redeem);
  }
  static forAddress(address, version = 1) {
    const key = keyOf(activeAskAddress(address) || "");
    return key ? new GiftRequestPot(key, version) : null;
  }
  get ownerAddress() { return addressOf(this.owner); }
  get address() { return p2shAddress(this.lockingScript)?.toLowerCase() || null; }
  get maxFee() { return giftRequestMaxFee(this.version); }
  /** The same owner's pot of the other version. */
  get other() { return new GiftRequestPot(this.owner, this.version === 2 ? 1 : 2); }
  /** What a link's device records are kept by (asked before, its mark): version 1's address, whichever pot is asked. */
  get linkKey() { return this.version === 1 ? this.address : this.other.address; }
  /** A coin this pot's requests can use: ordinary, and able to pay one under its own contract's cap. */
  takesRequests(coin) { return takesGiftRequests(coin, this.version); }

  /** A request: the coin back to the pot, less the network fee, with the sealed note. No key has a part in it.
   *  Coins: `{ transactionId, index, amountSompi }`. */
  ask({ coin, payload }) {
    const amount = BigInt(coin.amountSompi);
    const script = this.lockingScript;
    const cap = this.maxFee;
    return buildContractSpend({
      coins: [coin], redeem: this.redeem, lockingScript: script, tag: unhex(GIFT_REQUEST_TAGS.ask), sigOps: 0,
      // the contract asks the coin to be GAP old
      sequence: GIFT_REQUEST_GAP, payload,
      outputs: (fee) => (fee <= cap && amount >= fee + GIFT_REQUEST_LEAST ? [{ value: amount - fee, script }] : null),
    });
  }
  /** Everything in these coins to one address, with the owner's key (the pot merged into one: to its own address). */
  takeOut({ coins, to, key }) {
    const target = scriptPublicKeyFromAddress(to);
    if (!target) throw new ContractSpendError("That isn't a Kaspa address.");
    const all = coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
    return buildContractSpend({
      coins, redeem: this.redeem, lockingScript: this.lockingScript, tag: unhex(GIFT_REQUEST_TAGS.takeOut), sigOps: 1, key,
      outputs: (fee) => (all > fee ? [{ value: all - fee, script: target }] : null),
    });
  }
  /** The owner's coins back into the pot as `count` coins of one size, with the owner's key: how K keeps the pot as
   *  several coins, each with its own 10-minute clock (K cbf88b2d). Throws when the network's limit on small outputs
   *  (KIP-9 storage mass) won't take that many. */
  rebuild({ coins, count, key }) {
    const script = this.lockingScript;
    const all = coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
    const parts = BigInt(Math.max(1, Math.floor(Number(count) || 1)));
    return buildContractSpend({
      coins, redeem: this.redeem, lockingScript: script, tag: unhex(GIFT_REQUEST_TAGS.takeOut), sigOps: 1, key,
      outputs: (fee) => {
        if (all <= fee) return null;
        const each = (all - fee) / parts, last = (all - fee) - each * (parts - 1n);
        return Array.from({ length: Number(parts) }, (_, i) => ({ value: i === Number(parts) - 1 ? last : each, script }));
      },
    });
  }
}

/** Up to five requests back to back, then one about every two minutes: each coin takes one every ten (K cbf88b2d; one
 *  coin and one every ten minutes before). Spam burns at most about 1.8 KAS a day. */
export const GIFT_REQUEST_MOST_COINS = 5;
/** How many coins a pot of `total` sompi is kept as: up to five, each big enough for many requests, and few enough that
 *  splitting it fits the network's limit on small outputs (KIP-9: about (k²−1)·0.1 KAS). */
export function giftRequestCoinCount(total) {
  const all = BigInt(total);
  for (let count = GIFT_REQUEST_MOST_COINS; count > 1; count -= 1) {
    const massFloor = BigInt(count * count - 1) * 12_000_000n;
    if (all >= massFloor && all / BigInt(count) >= GIFT_REQUEST_LEAST * 3n / 2n) return count;
  }
  return 1;
}

/** The asker's own row for a request in the owner's chat: made when it's asked, before its transaction is known, the same
 *  for one resumed later (K cbf88b2d GiftRequestChat.askId). */
export const giftAskRowId = (account, owner, message) =>
  hex(sha256(new TextEncoder().encode(`kachat-giftask-row:${String(account).toLowerCase()}:${String(owner).toLowerCase()}:${message}`)));

/** A stable row id for a gift or invite note with no transaction of its own here: an invite opened on this browser (K
 *  0e2946a6 GiftRequestChat.noteId). */
export const giftNoteRowId = (text) => hex(sha256(new TextEncoder().encode(`kachat-gift-note:${String(text).toLowerCase()}`)));

/** A coin a request can use: ordinary, and able to pay one (each pot by its own contract's cap; version 1's by default). */
export const takesGiftRequests = (coin, version = 1) => !coin.covenantId && BigInt(coin.amountSompi) >= GIFT_REQUEST_LEAST + giftRequestMaxFee(version);

/** Which way a signature script spent a pot: a request is the tag first, taking out the 66-byte signature then the tag. */
export function giftRequestEntry(signatureScriptHex) {
  const script = String(signatureScriptHex || "").toLowerCase();
  if (script.startsWith(`04${GIFT_REQUEST_TAGS.ask}`)) return "ask";
  if (script.slice(132).startsWith(`04${GIFT_REQUEST_TAGS.takeOut}`)) return "takeOut";
  return null;
}
/** Whether a redeem script is a request pot's (whoever's): for histories and the Explorer. */
export function isGiftRequestRedeem(redeem) {
  return giftRequestRedeemVersion(redeem) != null;
}
/** The version of a pot's script (1 or 2), or null when it isn't one (K GiftRequestPot.version(ofRedeem:)). */
export function giftRequestRedeemVersion(redeem) {
  const bytes = redeem instanceof Uint8Array ? redeem : unhex(String(redeem || ""));
  if (bytes.length !== GIFT_REQUEST_HEAD.length + 32 + GIFT_REQUEST_TAIL.length) return null;
  const same = (part, at) => part.every((byte, i) => bytes[at + i] === byte);
  if (!same(GIFT_REQUEST_TAIL, bytes.length - GIFT_REQUEST_TAIL.length)) return null;
  if (same(GIFT_REQUEST_HEAD, 0)) return 1;
  if (same(GIFT_REQUEST_HEAD_V2, 0)) return 2;
  return null;
}

// MARK: - The note

export const GIFT_REQUEST_MESSAGE_LIMIT = 100;
/** So that a request always costs the pot less than the contract's MAX_FEE (audit 2026-12-05-2 L5). */
export const GIFT_REQUEST_MESSAGE_BYTES = 300;
export const GIFT_REQUEST_MAX_PAYLOAD = 700;
/** A box is about 1,160 bytes more: version 2's request then costs about 0.0045 KAS at most, under its 0.005. */
export const GIFT_REQUEST_MAX_PAYLOAD_V2 = 1_900;
export const giftRequestMaxPayload = (version = 1) => (Number(version) === 2 ? GIFT_REQUEST_MAX_PAYLOAD_V2 : GIFT_REQUEST_MAX_PAYLOAD);
const PREFIX = utf8("kchat:1:giftask:");
const encoder = new TextEncoder();

export class GiftRequestError extends Error {
  constructor(code, message) { super(message); this.code = code; this.userFacing = true; }
}

/** A message as it can go: trimmed, then cut to the characters and bytes a note holds. */
export function trimGiftRequestMessage(text) {
  let out = [...String(text ?? "").trim()].slice(0, GIFT_REQUEST_MESSAGE_LIMIT);
  while (encoder.encode(out.join("")).length > GIFT_REQUEST_MESSAGE_BYTES) out = out.slice(0, -1);
  return out.join("");
}
/** The same cut while typing (no trim: spaces between words stay). */
export function cutGiftRequestMessage(text) {
  let out = [...String(text ?? "")].slice(0, GIFT_REQUEST_MESSAGE_LIMIT);
  while (encoder.encode(out.join("")).length > GIFT_REQUEST_MESSAGE_BYTES) out = out.slice(0, -1);
  return out.join("");
}
export const giftRequestSigningHash = ({ pot, a, m, d }) => sha256(utf8(`kachat-giftask-v1|${String(pot).toLowerCase()}|${String(a).toLowerCase()}|${m}|${d}`));

/** The note, signed with the asker's chatting key (32-byte private key). */
export function makeGiftRequestNote({ pot, address, message, mark, key }) {
  const note = { a: String(address).toLowerCase(), m: trimGiftRequestMessage(message), d: String(mark) };
  note.s = hex(signBytes(giftRequestSigningHash({ pot, ...note }), key));
  return note;
}
/** The request's payload: the prefix, then the note sealed to the owner's x-only key and readable by the sender's words;
 *  for a version 2 pot (`version` 2) a box to the owner's published quantum-safe key (`ownerKey`, its record), which only
 *  the owner's words open (K GiftRequestNote.sealed(for:ownerKey:senderKey:)). */
export function sealGiftRequestNote(note, { owner, senderKey, version = 1, ownerKey = null, ownerAddress = null }) {
  const json = utf8(JSON.stringify({ a: note.a, m: note.m, d: note.d, s: note.s }));
  let sealed;
  if (Number(version) === 2) {
    if (!ownerKey) throw new GiftRequestError("unchecked", "K couldn't check this link just now. Try again in a moment.");
    sealed = boxTo(json, ownerKey, String(ownerAddress || addressOf(owner)).toLowerCase());
  } else {
    sealed = sealKasiaBytes(concat([0x02], owner), json, senderKey);
  }
  const payload = concat(PREFIX, sealed);
  if (payload.length > giftRequestMaxPayload(version)) throw new GiftRequestError("tooLong", "Your message is too long. Make it shorter and try again.");
  return payload;
}
/** The note in a request's payload to `pot`, opened with the owner's key: null for anything else, a note on another
 *  network, or one its address didn't sign. */
/** `quantumSafe` ({ keys, store }, the owner's): a version 2 note is a box to the owner's quantum-safe key. */
export function openGiftRequestNote({ payloadHex, privateKey, pot, quantumSafe = null }) {
  try {
    const text = String(payloadHex || "");
    if (text.length > GIFT_REQUEST_MAX_PAYLOAD_V2 * 4 || !/^[0-9a-f]*$/i.test(text)) return null;
    const payload = unhex(text);
    if (payload.length <= PREFIX.length || !PREFIX.every((byte, i) => payload[i] === byte)) return null;
    const sealed = payload.subarray(PREFIX.length);
    let opened = null;
    if (quantumSafeKind(sealed) === QS_KIND.box) {
      const result = openQuantumSafe(Uint8Array.from(sealed), { ...(quantumSafe || {}), privateKey });
      if (result.status === "opened") opened = result.plaintext;
    }
    const note = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened || openKasiaBytes(sealed, privateKey)));
    if (!note || typeof note.a !== "string" || typeof note.m !== "string" || typeof note.d !== "string" || typeof note.s !== "string") return null;
    const address = activeAskAddress(note.a);
    const key = address && keyOf(address);
    if (!key || !/^[0-9a-f]{128}$/i.test(note.s)) return null;
    if (!verifyBytes(unhex(note.s), giftRequestSigningHash({ pot, a: address, m: note.m, d: note.d }), key)) return null;
    return { a: address, m: trimGiftRequestMessage(note.m), d: note.d.slice(0, 32), s: note.s };
  } catch { return null; }
}

// MARK: - The link

/** An address as a link or a note carries it (without "kaspa:" in a link): this network's, a Schnorr one, or null. */
export function activeAskAddress(raw) {
  let text = String(raw ?? "").trim().toLowerCase();
  if (!text || text.length > 100) return null;
  if (!text.includes(":")) text = `kaspa:${text}`;
  if (!/^kaspa(test|sim|dev)?:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{61,63}$/.test(text)) return null;
  const active = toActiveNetworkAddress(text);
  return active && keyOf(active, addressPrefix) ? active.toLowerCase() : null;
}
/** A gift request link's url for an address: `https://share.kdigitalfreedom.app/ask/<address without "kaspa:">`. */
export function giftAskUrl(address) {
  const bare = String(address || "").toLowerCase().replace(/^kaspa:/, "");
  return `https://${GIFT_LINK_HOST}/ask/${bare}`;
}
/** Whose gift request link this is (`https://share.kdigitalfreedom.app/ask/<address>`, `kachat://ask/<address>`): the
 *  owner's address on this network, or null. */
export function parseGiftAskLink(text) {
  const match = /^(?:kachat:\/\/ask\/|https?:\/\/(?:(?:www\.)?kachat\.app|share\.kdigitalfreedom\.app)\/ask\/)([^/?#\s]+)\/?(?:[?#].*)?$/i.exec(String(text || "").trim());
  if (!match) return null;
  let raw = "";
  try { raw = decodeURIComponent(match[1]); } catch { return null; }
  const address = activeAskAddress(raw);
  return address ? { address } : null;
}
export const hasGiftAskLink = (text) => /(?:kachat:\/\/ask\/|\/ask\/)/i.test(String(text || ""));
