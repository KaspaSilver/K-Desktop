// Invites (K 7e0a520b Invites.swift, owner 2026-12-04; K INVITES.md, MESSAGING.md "Invites"): whoever owns a .kachat
// username can give someone new about 0.2 KAS to start with, one a week, up to five saved. It comes out of a pot anyone
// can add to and nobody can take from. The network holds every rule (K contracts/invite_pot.sil, invite_book.sil,
// invite_link.sil); no server and no indexer has a part in it.
//
// Three contracts: the pot; what a username took from it and hasn't given away yet (the book); and one invite behind a
// link. A username's own age is the only memory: taking invites spends it back to its owner, which starts the count over.
// Pure: no DOM, no network. ui/invite-manager.js keeps them, ui/invite-screens.js shows them.
import { concat, hex, unhex, p2shScript, bytesEqual, pushData } from "./kachat-names/codec.js";
import { addressOf, p2shAddress, addressPrefix } from "./kachat-names/registry-state.js";
import { deriveKey, publicKeyOf, buildContractSpend, ContractSpendError } from "./contract-spend.js";
import { scriptPublicKeyFromAddress } from "./payment-signatures.js";
import { INVITE_TAGS, INVITE_CONTRACTS_MAINNET, INVITE_CONTRACTS_TESTNET } from "./invite-contracts.js";
import { GIFT_LINK_HOST } from "./kaspa-gift.js";

/** The most one username saves up. */
export const INVITE_MOST = 5;
/** What leaves the pot for each, what's behind a link, and what the person gets at least: the rest pays the network. */
export const INVITE_AMOUNT = 20_800_000n;
export const INVITE_LINK_AMOUNT = 20_400_000n;
export const INVITE_GIVEN_SOMPI = 20_000_000n;
export const INVITE_MAX_FEE = 3_000_000n;
export const INVITE_MAX_BACK_FEE = 1_000_000n;
export const INVITE_MERGE_FEE_PER_COIN = 800_000n;
/** What can be put together: coins that aren't enough for five invites alone, and no specks. */
export const INVITE_MERGEABLE = Object.freeze({ least: 2_000_000n, below: 200_000_000n });
/** Five years of DAA score, after which the pot asks for no username's expiry any more. */
export const INVITE_FAR = 1_576_800_000n;
export const INVITE_LEAST_POT_COIN = 30_000_000n;
export const INVITE_MAX_POT_COINS = 8;
/** Anything can go in; K asks for enough to be used without putting coins together first. */
export const INVITE_LEAST_ADDED_SOMPI = 100_000_000n;
/** A coin on a link's address worth counting. */
export const INVITE_SPECK_SOMPI = 1_000_000n;
export { INVITE_TAGS };

const bytes = (value) => (value instanceof Uint8Array ? value : unhex(value));

/** One network's three contracts. */
export class InviteContracts {
  constructor(raw) {
    Object.assign(this, raw);
    this.linkHeadBytes = unhex(raw.linkHead); this.linkTailBytes = unhex(raw.linkTail);
    this.bookHeadBytes = unhex(raw.bookHead); this.bookTailBytes = unhex(raw.bookTail);
    this.potRedeem = unhex(raw.pot);
    this.potScript = p2shScript(this.potRedeem);
    /** The pot's script with its version, as the others hold it. */
    this.potKey = concat([0, 0], this.potScript);
  }
  get potAddress() { return p2shAddress(this.potScript)?.toLowerCase() || null; }
  linkRedeem(key) { return concat(this.linkHeadBytes, bytes(key), [0x25], this.potKey, this.linkTailBytes); }
  bookRedeem(keeper) { return concat(this.bookHeadBytes, bytes(keeper), [0x25], this.potKey, this.bookTailBytes); }
  linkScript(key) { return p2shScript(this.linkRedeem(key)); }
  bookScript(keeper) { return p2shScript(this.bookRedeem(keeper)); }
  linkAddress(key) { return p2shAddress(this.linkScript(key))?.toLowerCase() || null; }
  bookAddress(keeper) { return p2shAddress(this.bookScript(keeper))?.toLowerCase() || null; }

  /** How many a username whose coin is this old can take, and whether it may at all. All bigint but `price`/`expiresAt`. */
  earned({ coinDaa, nowDaa, price, expiresAt }) {
    coinDaa = BigInt(coinDaa); nowDaa = BigInt(nowDaa);
    if (BigInt(price) !== 0n || nowDaa <= coinDaa || !this.isPaid({ coinDaa, expiresAt })) return 0;
    const weeks = (nowDaa - coinDaa - 1n) / this.week;
    return Number(weeks < BigInt(INVITE_MOST) ? weeks : BigInt(INVITE_MOST));
  }
  /** The contract's own rule: it was paid for when its coin was made (invite_pot.sil says what `far` is for). */
  isPaid({ coinDaa, expiresAt }) {
    coinDaa = BigInt(coinDaa);
    return coinDaa > this.clockDaa + INVITE_FAR || BigInt(expiresAt) > this.clockMs + (coinDaa - this.clockDaa) * 100n;
  }

  // MARK: Transactions. Coins: `{ transactionId, index, amountSompi }`.

  /** One of the saved invites behind a link. The rest goes back to the book. */
  make({ coin, link, keeperKey }) {
    const keeper = publicKeyOf(keeperKey);
    const script = this.bookScript(keeper);
    const amount = BigInt(coin.amountSompi);
    return buildContractSpend({
      coins: [coin], redeem: this.bookRedeem(keeper), lockingScript: script, args: pushData(bytes(link)), tag: unhex(INVITE_TAGS.make), sigOps: 1, key: keeperKey,
      // the contract sets what the network gets
      outputs: (fee) => {
        if (fee > INVITE_AMOUNT - INVITE_LINK_AMOUNT || amount < INVITE_AMOUNT) return null;
        const first = { value: INVITE_LINK_AMOUNT, script: this.linkScript(link) };
        return amount >= 2n * INVITE_AMOUNT ? [first, { value: amount - INVITE_AMOUNT, script }] : [first];
      },
    });
  }
  /** Whoever has the link, to any address. */
  open({ coins, linkKey, to }) {
    const key = publicKeyOf(linkKey);
    const target = scriptPublicKeyFromAddress(to);
    if (!target) throw new ContractSpendError("That isn't a Kaspa address.");
    const all = coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
    // everything the link has beyond what was promised goes to the network: the least it asks for is what a busy one drops
    const extra = all > INVITE_GIVEN_SOMPI ? (all - INVITE_GIVEN_SOMPI < INVITE_LINK_AMOUNT - INVITE_GIVEN_SOMPI ? all - INVITE_GIVEN_SOMPI : INVITE_LINK_AMOUNT - INVITE_GIVEN_SOMPI) : 0n;
    return buildContractSpend({
      coins, redeem: this.linkRedeem(key), lockingScript: this.linkScript(key), tag: unhex(INVITE_TAGS.open), sigOps: 1, key: linkKey,
      outputs: (fee) => { const paid = fee > extra ? fee : extra; return all > paid ? [{ value: all - paid, script: target }] : null; },
    });
  }
  /** Nobody opened it in time: back to the pot. No key has a part in it. */
  linkGoesBack({ coin, key }) { return this.#goBack(coin, this.linkRedeem(key), INVITE_TAGS.linkBack, this.linkBack); }
  /** Nobody used them for a long time. */
  bookGoesBack({ coin, keeper }) { return this.#goBack(coin, this.bookRedeem(keeper), INVITE_TAGS.bookBack, this.bookBack); }
  #goBack(coin, redeem, tag, age) {
    const amount = BigInt(coin.amountSompi);
    return buildContractSpend({
      coins: [coin], redeem, lockingScript: p2shScript(redeem), tag: unhex(tag), sigOps: 0, sequence: age,
      outputs: (fee) => (fee <= INVITE_MAX_BACK_FEE && amount > fee ? [{ value: amount - fee, script: this.potScript }] : null),
    });
  }
  /** Small coins of the pot into one, when none of them is big enough alone. */
  merge({ coins }) {
    const all = coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
    return buildContractSpend({
      coins, redeem: this.potRedeem, lockingScript: this.potScript, tag: unhex(INVITE_TAGS.merge), sigOps: 0,
      outputs: (fee) => (fee <= BigInt(coins.length) * INVITE_MERGE_FEE_PER_COIN && all > fee ? [{ value: all - fee, script: this.potScript }] : null),
    });
  }
}

export const INVITES_MAINNET = new InviteContracts(INVITE_CONTRACTS_MAINNET);
export const INVITES_TESTNET = new InviteContracts(INVITE_CONTRACTS_TESTNET);
/** This build's network's. */
export const INVITES = addressPrefix === "kaspa" ? INVITES_MAINNET : INVITES_TESTNET;

/** What a spend of one of the three did, from its redeem script and tag: `{ contracts, move }`, move one of made, opened,
 *  returned, merged. Null for any other script. */
export function inviteMove(redeem, tag) {
  redeem = bytes(redeem);
  const t = hex(bytes(tag));
  for (const c of [INVITES_MAINNET, INVITES_TESTNET]) {
    if (bytesEqual(redeem, c.potRedeem)) return t === INVITE_TAGS.invite ? { contracts: c, move: "made" } : t === INVITE_TAGS.merge ? { contracts: c, move: "merged" } : null;
    if (redeem.length === c.linkHeadBytes.length + 70 + c.linkTailBytes.length && bytesEqual(redeem, c.linkRedeem(redeem.slice(c.linkHeadBytes.length, c.linkHeadBytes.length + 32)))) {
      return t === INVITE_TAGS.open ? { contracts: c, move: "opened" } : t === INVITE_TAGS.linkBack ? { contracts: c, move: "returned" } : null;
    }
    if (redeem.length === c.bookHeadBytes.length + 70 + c.bookTailBytes.length && bytesEqual(redeem, c.bookRedeem(redeem.slice(c.bookHeadBytes.length, c.bookHeadBytes.length + 32)))) {
      return t === INVITE_TAGS.make ? { contracts: c, move: "made" } : t === INVITE_TAGS.bookBack ? { contracts: c, move: "returned" } : null;
    }
  }
  return null;
}

// MARK: - The link

/** The network in the link's first byte (gifts have 1 and 2). */
const VERSION = addressPrefix === "kaspa" ? 3 : 4;
const base64url = (data) => btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * What opens an invite: a one-time key made from what the link carries after its `#`, which no browser sends, and who
 * it's from. It looks like a gift's link and opens the same page, so someone without K is told how to get it.
 */
export class InviteLink {
  constructor(secret, inviter) {
    if (secret?.length !== 16 || inviter?.length !== 32) throw new Error("That isn't an invite.");
    this.secret = secret;
    /** The chatting address's key of whoever made it. */
    this.inviter = inviter;
    // who it's from has a part in it: nobody can put another name on someone's link
    this.claimKey = deriveKey(concat(secret, inviter), "kachat-invite-claim-v1", 32);
    /** X-only. */
    this.key = publicKeyOf(this.claimKey);
  }
  /** One's own, from the words and the saved coin it was made from ("txid:index"): a coin is spent once, so no link is
   *  ever made twice, and the words find every one again in the book's own history. */
  static own(root, coin, inviter) { return new InviteLink(deriveKey(root, `invite:link:${coin}`, 16), inviter); }
  /** What's after the `#`, or null when it isn't one, or another network's. */
  static fromCode(code) {
    const text = String(code || "");
    if (text.length >= 100 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
    try {
      const data = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      if (data.length !== 49 || data[0] !== VERSION) return null;
      return new InviteLink(data.slice(1, 17), data.slice(17, 49));
    } catch { return null; }
  }
  get id() { return hex(this.secret); }
  get inviterAddress() { return addressOf(this.inviter)?.toLowerCase() || null; }
  get address() { return INVITES.linkAddress(this.key); }
  get code() { return base64url(Uint8Array.of(VERSION, ...this.secret, ...this.inviter)); }
  get url() { return `https://${GIFT_LINK_HOST}/gift/open#${this.code}`; }
}
/** An invite link's parse: the same shapes as a gift's. */
export function parseInviteLink(text) {
  const match = /^(?:https?:\/\/(?:(?:www\.)?kachat\.app|share\.kdigitalfreedom\.app)|kachat:\/)\/gift\/open\/?#([A-Za-z0-9_-]+)$/i.exec(String(text || "").trim());
  return match ? InviteLink.fromCode(match[1]) : null;
}
/** Whether a text's gift link is an invite (engine/kaspa-gift.js, where previews read it too). */
export { isInviteCode as hasInviteLink } from "./kaspa-gift.js";
