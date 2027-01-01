// Inheritance Vaults (K 5.6 Inheritance.swift, owner 2026-12-16; testnet first): Kaspa kept until a date, which Check In
// moves on, and which goes to the Trusted Address if nobody does. End Early sends it to the Reset Address, the only other
// place. The network holds the rules (K contracts/inheritance.sil, inheritance_beacon.sil, inheritance_marker.sil); no
// server and no indexer has a part. The owner's K finds everything from the account's words, and whoever it's left to
// from the Trusted Address alone (`InheritanceBeacon`), both in any full node's UTXO set.
//
// Pure: the scripts, keys, addresses, the backup's amounts and the spends. Storage, the node and timers belong to a manager.
// Byte for byte silverc's (K scripts/inheritance_check/compile.py; tools/test-inheritance-vault.mjs).
import { sha256 } from "@noble/hashes/sha2.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concat, hex, unhex, blake2b256, p2shScript, pushData, bytesEqual } from "./kachat-names/codec.js";
import { p2shAddress, addressFromScriptPublicKey } from "./kachat-names/registry-state.js";
import { computeSighash } from "./payment-signatures.js";
import { deriveKey, publicKeyOf, buildContractSpend, ContractSpendError } from "./contract-spend.js";
import { IS_TESTNET } from "./network.js";

/** "mainnet" | "testnet": the network this page runs on. */
const DEFAULT_NETWORK = IS_TESTNET ? "testnet" : "mainnet";
const bigOf = (value) => BigInt(value ?? 0);
const sumOf = (values) => values.reduce((sum, value) => sum + bigOf(value), 0n);
const amountOf = (coin) => bigOf(coin.amountSompi);

// MARK: - Keys (K CovenantKeys.derive / CovenantKeys.name)

/** Vaults' keys (Timed and Inheritance) have names of their own on each network: the same words on testnet would show
 *  mainnet's keys and use its scrambling twice (K audit 2026-12-16 MON-1). Mainnet's can never change; testnet's number
 *  goes up when the contracts do. */
export function covenantKeyName(info, network = DEFAULT_NETWORK) {
  if (!info.startsWith("vault:") && !info.startsWith("inherit:")) return info;
  return (network === "mainnet" ? "mainnet:" : "testnet2:") + info;
}
const derive = (root, info, network, length = 32) => deriveKey(root, covenantKeyName(info, network), length);

// MARK: - Clock (K InheritanceClock)

/** What a vault's end is counted in, since 1970 (UTC): days, or on testnet minutes, for one that goes through everything
 *  in five. Wherever this says a day, it's one of these. Times are milliseconds. */
export class InheritanceClock {
  constructor(name, millis, lag) { Object.assign(this, { name, millis, lag }); Object.freeze(this); }
  /** Today, or this minute, as the network would have it: its clock is the middle of its last blocks' times, behind. */
  now(at = Date.now()) { return Math.trunc((at / 1000 - this.lag) / (this.millis / 1000)); }
  /** When `day` starts, in milliseconds. */
  date(day) { return day * this.millis; }
  /** Over as the network has it: it can be claimed. */
  isOver(day, at = Date.now()) { return day <= this.now(at); }
  /** When the network will have it over, in milliseconds. */
  claimable(day) { return this.date(day) + this.lag * 1000; }
}
InheritanceClock.days = new InheritanceClock("days", 86_400_000, 7_200);
InheritanceClock.minutes = new InheritanceClock("minutes", 60_000, 180);

// MARK: - Which vault (K InheritanceID)

const SLOTS = 32, NONCES = 16, DAYS = 8_192, LOW = 2 ** 24;
/** Which inheritance vault: its setup (its Reset Address), its place among the setup's, its limit in months, the day it
 *  was made and a small random number, in one whole number. Its low 24 bits are in the marker coin. */
export class InheritanceID {
  static slots = SLOTS;
  static nonces = NONCES;
  /** The longest that's read, ten years: testnet has vaults made with one. */
  static maximumMonths = 120;
  /** The longest a new one gets, two years (owner, 2026-12-30): a check-in starts it again whenever its owner likes, and whoever
   *  it's left to never waits longer. It can go up later; a vault keeps the limit it was made with (K longestNewMonths). */
  static longestNewMonths = 24;
  /** In place of the months: one day, to try a claim out. Testnet only. */
  static testDay = 127;
  /** And five minutes, to go through everything. Testnet only. */
  static testMinutes = 126;
  /** 2026-12-01, in days since 1970: the first day any was made. */
  static firstDay = 20_788;
  /** The last day one can be made (May 2049): there's no room in the marker coin for a later one. */
  static lastDay = 20_788 + DAYS - 1;

  constructor(raw) { this.raw = Number(raw); Object.freeze(this); }
  static make({ generation, slot, months, madeDay, nonce }) {
    return new InheritanceID((((generation * SLOTS + slot) * 128 + months) * DAYS + (madeDay - InheritanceID.firstDay)) * NONCES + nonce);
  }
  /** From the marker coin's low 24 bits and where it was found. */
  static fromLow(generation, slot, low) { return new InheritanceID((generation * SLOTS + slot) * LOW + (low % LOW)); }

  get nonce() { return this.raw % NONCES; }
  get madeDay() { return Math.floor(this.raw / NONCES) % DAYS + InheritanceID.firstDay; }
  get months() { return Math.floor(this.raw / NONCES / DAYS) % 128; }
  get slot() { return Math.floor(this.raw / NONCES / DAYS / 128) % SLOTS; }
  /** Its setup and slot: what its keys are made of. */
  get place() { return Math.floor(this.raw / LOW); }
  get generation() { return Math.floor(this.raw / NONCES / DAYS / 128 / SLOTS); }
  /** The test limits only on testnet, read from a coin too: anyone can leave one (K audit 2026-12-16 S3). */
  isValid(network = DEFAULT_NETWORK) {
    const months = this.months;
    return this.raw > 0 && this.generation < INHERITANCE_GENERATIONS
      && ((months >= 1 && months <= InheritanceID.maximumMonths) || (this.isTest && network !== "mainnet"));
  }
  /** Its limit, the day it was made and its random number: what its marker coin says. Never changed. */
  get low() { return this.raw % LOW; }
  get mark() { const low = this.low; return Uint8Array.of((low >> 16) & 0xff, (low >> 8) & 0xff, low & 0xff); }

  /** A limit in whole days, never shorter than its months: an average month is 30.436875 days, and a day more for the
   *  one it's counted from. Eight minutes for the test one (what the network's clock is behind comes off it). Never changed. */
  static limitDays(months) {
    if (months === InheritanceID.testMinutes) return 8;
    if (months === InheritanceID.testDay) return 2;
    return Math.floor((months * 30_436_875 + 999_999) / 1_000_000) + 1;
  }
  get limitDays() { return InheritanceID.limitDays(this.months); }
  /** How many days from today Kaspa put in an empty one ends. The testnet day's is one short of its limit, so it can be
   *  checked in at once. */
  static firstDays(months) { return months === InheritanceID.testDay ? 1 : InheritanceID.limitDays(months); }
  get isTest() { return this.months === InheritanceID.testDay || this.months === InheritanceID.testMinutes; }
  static clock(months) { return months === InheritanceID.testMinutes ? InheritanceClock.minutes : InheritanceClock.days; }
  get clock() { return InheritanceID.clock(this.months); }
  /** Where its Kaspa could first end: never before the whole limit from the start of the day it was made. One made by a
   *  device whose clock ran ahead is looked for from today (K audit 2026-12-16 I6). */
  firstEnd(at = Date.now()) {
    const made = Math.min(this.madeDay, InheritanceClock.days.now(at));
    return (this.clock === InheritanceClock.days ? made : made * 1_440) + this.limitDays - 1;
  }
  /** Every end it could have, up to one made now: `{ from, through }`, both included. */
  ends(at = Date.now()) {
    const from = this.firstEnd(at);
    return { from, through: Math.max(from, this.clock.now(at) + 1 + this.limitDays) };
  }
  /** Sorted by limit, then by number. */
  static compare(a, b) { return a.months === b.months ? a.raw - b.raw : a.months - b.months; }
  equals(other) { return other instanceof InheritanceID && other.raw === this.raw; }
}

// MARK: - What's in a vault (K InheritanceStanding)

const heldEntries = (held) => (held instanceof Map ? [...held.entries()] : Object.entries(held || {})).map(([day, sompi]) => [Number(day), bigOf(sompi)]);
/**
 * What a vault's card says (K audit 2026-12-16 I10): anyone can send a little to any day's address, so the day shown is the
 * one a real part of it ends. `held`: sompi by day (a Map or an object). `isOver(day)`: as the network has it.
 * `day`: the first day a tenth or more of what still runs ends; with nothing running, the day most of it ended.
 * `ended`: what can be claimed now. `sooner`: what ends before `day`, from `soonerDay`.
 */
export function inheritanceStanding(held, isOver) {
  const entries = heldEntries(held).sort((a, b) => a[0] - b[0]);
  const over = entries.filter(([day]) => isOver(day)), running = entries.filter(([day]) => !isOver(day));
  const least = sumOf(running.map(([, sompi]) => sompi)) / 10n;
  const strong = running.filter(([, sompi]) => sompi >= least).map(([day]) => day);
  const first = strong.length ? Math.min(...strong) : null;
  const before = first == null ? [] : running.filter(([day]) => day < first);
  let most = null;
  for (const entry of over) if (!most || entry[1] > most[1]) most = entry;
  return {
    day: first ?? (most ? most[0] : null),
    ended: sumOf(over.map(([, sompi]) => sompi)),
    sooner: sumOf(before.map(([, sompi]) => sompi)),
    soonerDay: before.length ? Math.min(...before.map(([day]) => day)) : null,
  };
}

// MARK: - The seal (K InheritanceSeal)

export const inheritanceOwnerKey = (root, place, network = DEFAULT_NETWORK) => derive(root, `inherit:3:${place}:owner`, network);
export const inheritanceBackupKey = (root, place, network = DEFAULT_NETWORK) => derive(root, `inherit:3:${place}:backup`, network);
const pushedBytes = (data) => concat([data.length], data);

/** What a vault hides behind 24 bytes: the key that checks in and ends it, the one that takes its backup back, and the
 *  Reset Address (a script). Shown only when it's used. Every vault has keys of its own. */
export class InheritanceSeal {
  constructor({ owner, backup, reset }) { Object.assign(this, { owner, backup, reset }); }
  /** X-only keys from the account's words. */
  static fromRoot(root, place, reset, network = DEFAULT_NETWORK) {
    return new InheritanceSeal({ owner: publicKeyOf(inheritanceOwnerKey(root, place, network)), backup: publicKeyOf(inheritanceBackupKey(root, place, network)), reset });
  }
  get hidden() { return blake2b256(this.backup); }
  get versioned() { return concat([0, 0], this.reset); }
  get bytes() { return blake2b256(concat(this.owner, this.hidden, this.versioned)).slice(0, 24); }
  /** Shown to a vault: not the backup key itself, so using the owner's key never gives the backup away. */
  get shownToVault() { return concat(pushedBytes(this.owner), pushedBytes(this.hidden), pushedBytes(this.versioned)); }
  get shownToBackup() { return concat(pushedBytes(this.owner), pushedBytes(this.backup), pushedBytes(this.versioned)); }
}

// MARK: - The contract (K Inheritance; contracts/inheritance.sil)

export const INHERITANCE_MAX_COINS = 8;
/** The most the owner's own spends (a check-in, an end) may pay the network, as the contract has it; a claim, which anyone
 *  can push through, a tenth of it. */
export const INHERITANCE_MAX_OWNER_FEE_SOMPI = 100_000_000n;
export const INHERITANCE_MAX_FEE_SOMPI = 10_000_000n;
/** No more than this on one day's address is a speck anyone can leave there (K audit 2026-12-16 I10). */
export const INHERITANCE_SPECK_SOMPI = 5_000_000n;
export const INHERITANCE_TAGS = Object.freeze({ checkIn: "64102af3", claim: "26aa3fc0", end: "1980f71c", take: "433e8698" });

const LOOP = "7652799f6376547978be93557a75785193537a757b75727b68".repeat(INHERITANCE_MAX_COINS);
/** What it pays is tied to no contract (K audit 2026-12-16 VR-1). */
const FREE = `d520${"00".repeat(32)}87`;
const PIECES = Object.fromEntries(Object.entries({
  start: `6c7604${INHERITANCE_TAGS.checkIn}876375567982599f697555798201209d7554798201209d755379825197009d7552798201419d75557955797e54797eaa0001187f18`,
  limit: "876952795679ac69b2009c695679",
  afterUnit: "9576050088526a74a269b0",
  length: "93765379a069b4519c697652790108527958cd7e010352797e7eb976c9",
  rest: "94765193bc7c7eb976c976",
  checkIn: `937cbc7eaa02000001aa7e01207e7c7e01877e00c38800b358a16900b3787853799458a169${LOOP}00c254790400e1f50594a269757575757575757575757575757551677604${INHERITANCE_TAGS.claim}87637578`,
  // one output, or a version 0 transaction: never shared with another contract
  pays: `b2009cb4519c9b69b976${FREE}6976c3`,
  claim: `876976c278be048096980094a26975757551677604${INHERITANCE_TAGS.end}87637555798201209d7554798201209d755379825197009d7552798201419d75557955797e54797eaa0001187f18`,
  finish: `876952795679ac69b4519c6900${FREE}6900c35479876900b358a16900b3787853799458a169${LOOP}00c254790400e1f50594a2697575757575757575757551676a686868`,
}).map(([name, text]) => [name, unhex(text)]));

/** A script number, pushed: little-endian, its top bit the sign; 1 to 16 are one byte (K Inheritance.pushed). */
function pushedInt(value) {
  if (value >= 1 && value <= 16) return Uint8Array.of(0x50 + value);
  const bytes = [];
  for (let rest = Math.abs(value); rest > 0; rest = Math.floor(rest / 256)) bytes.push(rest % 256);
  if (bytes.length && bytes.at(-1) & 0x80) bytes.push(0);
  if (value < 0) bytes[bytes.length - 1] |= 0x80;
  return Uint8Array.of(bytes.length, ...bytes);
}
/** A script as the contracts see it on an output, its version first, pushed. */
const pushedScript = (script) => concat([script.length + 2, 0, 0], script);
const u64le = (value) => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(value), true); return out; };
/** What comes before the tail: the day, and which vault it is. */
const HEAD_COUNT = 14;

/** The redeem script of one day: `6b 08 <day, 8 bytes>` then the tail, which is the same whatever the day. */
export function inheritanceRedeem(day, tail) {
  if (!Number.isInteger(day) || day < 0) throw new ContractSpendError("That isn't a vault day.");
  return concat([0x6b, 0x08], u64le(day), tail);
}

/** What the network asks at least, raised to `feeRate` times that when it's given, never past `cap` or a tenth of what
 *  moves (K WaitingPeriod.priced, without the storage mass, as Inheritance.spend calls it). */
export function pricedFee(least, feeRate, total, cap, storage = 0n) {
  if (least <= 0n || !Number.isFinite(feeRate) || feeRate <= 0) return least;
  const wanted = Math.max(Number(least) / 100, Number(storage)) * feeRate;
  const most = cap < total / 10n ? cap : total / 10n;
  const fee = BigInt(Math.trunc(Math.min(wanted, Number(most))));
  return fee > least ? fee : least;
}

/**
 * Coins of several scripts that take the same arguments, each with its own (K KasiaTransactionBuilder.buildContractSpend's
 * `coins pieces` form): a vault's, whose script changes with the day it ends. Every script here is the same length, so
 * buildContractSpend sizes and checks it (66 bytes standing for each signature), then each input is signed for its own.
 * `pieces`: `[{ redeem, lockingScript }]`, one a coin.
 */
function spendSeveral({ coins, pieces, args = new Uint8Array(0), tag, sigOps, lockTime = 0n, key = null, outputs }) {
  if (!coins.length) throw new ContractSpendError("No coins to spend");
  if (pieces.some((piece) => piece.redeem.length !== pieces[0].redeem.length)) throw new ContractSpendError("These coins can't be spent together.");
  const sized = buildContractSpend({ coins, redeem: pieces[0].redeem, lockingScript: pieces[0].lockingScript, args: key ? concat(args, new Uint8Array(66)) : args, tag, sigOps, lockTime, key: null, outputs });
  const tails = pieces.map((piece) => concat([tag.length], tag, pushData(piece.redeem)));
  const scripts = coins.map((coin, index) => {
    if (!key) return concat(args, tails[index]);
    const signature = schnorr.sign(computeSighash(sized.model, index, pieces[index].lockingScript, amountOf(coin)), key);
    return concat(args, [0x41], signature, [0x01], tails[index]);
  });
  return { ...sized, scripts, lockingScripts: pieces.map((piece) => piece.lockingScript) };
}

/**
 * An inheritance vault's contract: everything in it but the day it ends. None of it can move anything early. `seal`:
 * `InheritanceSeal.bytes`; `mark`: `InheritanceID.mark`; `trusted`: the Trusted Address's script, where it goes if its
 * owner stops checking in. The day is a date, not an age in blocks: limits are years.
 * Coins: `{ transactionId, index, amountSompi, day }`, `day` the day the coin's address ends.
 */
export class Inheritance {
  constructor({ seal, mark, limitDays, trusted, clock = InheritanceClock.days }) { Object.assign(this, { seal, mark, limitDays, trusted, clock }); }
  /** For the vault `id` with this seal and Trusted Address. */
  static of(id, sealBytes, trusted) { return new Inheritance({ seal: sealBytes, mark: id.mark, limitDays: id.limitDays, trusted, clock: id.clock }); }

  /** All of it after the day: it names its own length, to put a new day in. */
  get tail() {
    if (this.knownTail) return this.knownTail;
    const time = concat(pushedInt(this.clock.millis), PIECES.afterUnit);
    const made = (length) => concat([this.mark.length], this.mark, PIECES.start, this.seal, PIECES.limit, time, [0x56, 0x79], pushedInt(this.limitDays),
      PIECES.length, pushedInt(length), PIECES.rest, pushedInt(HEAD_COUNT - length), PIECES.checkIn, time, PIECES.pays, pushedScript(this.trusted),
      PIECES.claim, this.seal, PIECES.finish);
    let length = 860, script = made(length);
    // its length is in it: until they agree
    while (script.length + 10 !== length) { length = script.length + 10; script = made(length); }
    return (this.knownTail = script);
  }
  redeem(day) { return inheritanceRedeem(day, this.tail); }
  lockingScript(day) { return p2shScript(this.redeem(day)); }
  /** Lowercased. */
  address(day) { return p2shAddress(this.lockingScript(day))?.toLowerCase() ?? null; }
  /** The address of each of these days (both included), lowercased, to its day. */
  addresses(from, through) {
    const tail = this.tail, out = new Map();
    for (let day = from; day <= through; day += 1) {
      const address = p2shAddress(p2shScript(inheritanceRedeem(day, tail)))?.toLowerCase();
      if (address && !out.has(address)) out.set(address, day);
    }
    return out;
  }
  get trustedAddress() { return addressFromScriptPublicKey(this.trusted)?.toLowerCase() ?? null; }

  spend(coins, { args = new Uint8Array(0), tag, lockTime, key = null, to, feeRate = 0, cap }) {
    if (coins.length > INHERITANCE_MAX_COINS) throw new ContractSpendError(`A vault spend takes at most ${INHERITANCE_MAX_COINS} coins.`);
    const tail = this.tail, total = sumOf(coins.map((coin) => coin.amountSompi));
    const pieces = coins.map((coin) => { const redeem = inheritanceRedeem(coin.day, tail); return { redeem, lockingScript: p2shScript(redeem) }; });
    // at the network's own rate when it asks for more than the least, as a Timed Vault's way out
    return spendSeveral({ coins, pieces, args, tag: unhex(tag), sigOps: 1, lockTime, key, outputs: (least) => {
      const fee = pricedFee(least, feeRate, total, cap);
      return fee < total ? [{ value: total - fee, script: to }] : null;
    } });
  }
  /** Check In: up to eight coins, whatever days they end, into one that ends the whole limit from `today`. */
  checkIn(coins, { today, seal, ownerKey, feeRate = 0 }) {
    // a lock time reads a minus as a very late date
    if (!Number.isInteger(today) || today <= 0) throw Object.assign(new ContractSpendError("That day can't be signed."), { code: "badDay" });
    return this.spend(coins, { args: concat(pushedInt(today), seal.shownToVault), tag: INHERITANCE_TAGS.checkIn, lockTime: BigInt(today) * BigInt(this.clock.millis),
      key: ownerKey, to: this.lockingScript(today + this.limitDays), feeRate, cap: INHERITANCE_MAX_OWNER_FEE_SOMPI });
  }
  /** Its day has come: one coin to the Trusted Address. Nobody's signature is needed. */
  claim(coin, { feeRate = 0 } = {}) {
    return this.spend([coin], { tag: INHERITANCE_TAGS.claim, lockTime: BigInt(coin.day) * BigInt(this.clock.millis), to: this.trusted, feeRate, cap: INHERITANCE_MAX_FEE_SOMPI });
  }
  /** End Early: up to eight coins to the Reset Address, at any time. */
  end(coins, { seal, ownerKey, feeRate = 0 }) {
    return this.spend(coins, { args: seal.shownToVault, tag: INHERITANCE_TAGS.end, lockTime: 0n, key: ownerKey, to: seal.reset, feeRate, cap: INHERITANCE_MAX_OWNER_FEE_SOMPI });
  }
}

/** What a spend of a vault's script did (a TX_KINDS name), by its tag (hex); null when it isn't one (K Inheritance.move). */
export function inheritanceMove(redeem, tag) {
  const bytes = typeof redeem === "string" ? unhex(redeem) : redeem;
  const tagHex = typeof tag === "string" ? tag.toLowerCase() : hex(tag || new Uint8Array(0));
  const { start, finish } = PIECES;
  if (!bytes || bytes.length <= HEAD_COUNT + start.length || !bytesEqual(bytes.slice(HEAD_COUNT, HEAD_COUNT + start.length), start) || !bytesEqual(bytes.slice(-finish.length), finish)) return null;
  if (tagHex === INHERITANCE_TAGS.checkIn) return "inheritanceCheckedIn";
  if (tagHex === INHERITANCE_TAGS.claim) return "inheritanceClaimed";
  if (tagHex === INHERITANCE_TAGS.end) return "inheritanceEnded";
  return null;
}

// MARK: - An address's script in 33 bytes (K PackedScript)

export const PACKED_SCRIPT_LENGTH = 33;
export function packScript(script) {
  const b = script;
  if (b.length === 34 && b[0] === 0x20 && b[33] === 0xac) return concat([0], b.slice(1, 33));
  if (b.length === 35 && b[0] === 0xaa && b[1] === 0x20 && b[34] === 0x87) return concat([1], b.slice(2, 34));
  if (b.length === 35 && b[0] === 0x21 && b[34] === 0xab && (b[1] === 2 || b[1] === 3)) return concat([b[1]], b.slice(2, 34));
  return null;
}
export function unpackScript(packed) {
  if (packed.length !== PACKED_SCRIPT_LENGTH) return null;
  const rest = packed.slice(1);
  if (packed[0] === 0) return concat([0x20], rest, [0xac]);
  if (packed[0] === 1) return concat([0xaa, 0x20], rest, [0x87]);
  if (packed[0] === 2 || packed[0] === 3) return concat([0x21], packed, [0xab]);
  return null;
}

// MARK: - The backup on chain (K InheritanceData)

/** An address kept for the vaults' owner as 12 coins, three bytes each, scrambled with the account's words. Items by
 *  name: `inheritanceResetItem(generation)`, one for all of a setup's vaults, and `inheritanceTrustedItem(id)`. */
export const INHERITANCE_DATA_COINS = 12;
export const INHERITANCE_DATA_BASE = 20_000_000n;
const DATA_LENGTH = INHERITANCE_DATA_COINS * 3;
const DATA_VERSION = 3;
export const INHERITANCE_GENERATIONS = 32;
/** Every temporary address by a number: a vault's place, then from here on a setup's. */
export const INHERITANCE_RESET_FUNDS = INHERITANCE_GENERATIONS * SLOTS;
export const inheritanceResetItem = (generation) => `reset:${generation}`;
export const inheritanceTrustedItem = (id) => `trusted:${id.raw}`;

/** Where an account's first setup goes: it follows from its Reset Address (K audit 2026-12-16 I11). */
export const inheritanceFirstSetup = (reset) => sha256(reset)[0] % 16;
export const inheritanceDataKey = (root, item, coin, network = DEFAULT_NETWORK) => derive(root, `inherit:3:${item}:${coin}`, network);
/** The temporary address that pays for a vault's backup: each vault's own (K audit 2026-12-16 I4). */
export const inheritanceFundKey = (root, place, network = DEFAULT_NETWORK) => derive(root, `inherit:3:fund:${place}`, network);
/** Reset Address coins that went missing are sent again from one of their own. */
export const inheritanceResetFundKey = (root, generation, network = DEFAULT_NETWORK) => derive(root, `inherit:3:fund-reset:${generation}`, network);
/** A key behind its hash (KIP-22), with the script that spends it: `{ address, key, redeem }`. */
export function inheritanceKeyPlace(key) {
  const redeem = concat([0x20], publicKeyOf(key), [0xac]);
  const address = p2shAddress(p2shScript(redeem));
  return address ? { address: address.toLowerCase(), key, redeem } : null;
}
export function inheritanceFund(root, number, network = DEFAULT_NETWORK) {
  return inheritanceKeyPlace(number < INHERITANCE_RESET_FUNDS ? inheritanceFundKey(root, number, network) : inheritanceResetFundKey(root, number - INHERITANCE_RESET_FUNDS, network));
}
export function inheritanceDataPlaces(root, item, network = DEFAULT_NETWORK) {
  return Array.from({ length: INHERITANCE_DATA_COINS }, (_, coin) => inheritanceKeyPlace(inheritanceDataKey(root, item, coin, network))).filter(Boolean);
}
const dataStream = (root, item, network) => derive(root, `inherit:3:${item}:stream`, network, DATA_LENGTH);
const dataCheck = (packed) => sha256(concat([DATA_VERSION], packed)).slice(0, DATA_LENGTH - PACKED_SCRIPT_LENGTH);
export const isInheritanceDataAmount = (amount) => { const value = bigOf(amount); return value >= INHERITANCE_DATA_BASE && value - INHERITANCE_DATA_BASE < 1n << 24n; };

/** The twelve amounts that say `script`, or null for a script that can't be packed. */
export function encodeInheritanceData(script, root, item, network = DEFAULT_NETWORK) {
  const packed = packScript(script);
  if (!packed) return null;
  const plain = concat(packed, dataCheck(packed)), pad = dataStream(root, item, network);
  const sealed = plain.map((byte, i) => byte ^ pad[i]);
  return Array.from({ length: INHERITANCE_DATA_COINS }, (_, coin) => INHERITANCE_DATA_BASE + BigInt((sealed[3 * coin] << 16) | (sealed[3 * coin + 1] << 8) | sealed[3 * coin + 2]));
}
export const decodeInheritanceData = (amounts, root, item, network = DEFAULT_NETWORK) => readInheritanceData(amounts.map((amount) => [amount]), root, item, network);
/**
 * The same from everything at each place, the likeliest first: the first of each, then the others a stranger's coin there
 * hid (K audit 2026-12-17 I1). At most 65,536 tries. `places`: twelve lists of amounts, the oldest first.
 */
export function readInheritanceData(places, root, item, network = DEFAULT_NETWORK) {
  const amounts = places.map((list) => list.map(bigOf).filter(isInheritanceDataAmount));
  if (amounts.length !== INHERITANCE_DATA_COINS || !amounts.every((list) => list.length)) return null;
  const pad = dataStream(root, item, network), plain = new Uint8Array(DATA_LENGTH);
  const put = (index, amount) => {
    const value = Number(amount - INHERITANCE_DATA_BASE);
    plain[3 * index] = ((value >> 16) & 0xff) ^ pad[3 * index];
    plain[3 * index + 1] = ((value >> 8) & 0xff) ^ pad[3 * index + 1];
    plain[3 * index + 2] = (value & 0xff) ^ pad[3 * index + 2];
  };
  const script = () => {
    // what an address can be, before anything is hashed
    if (plain[0] > 3) return null;
    const packed = plain.slice(0, PACKED_SCRIPT_LENGTH);
    return bytesEqual(dataCheck(packed), plain.slice(PACKED_SCRIPT_LENGTH)) ? unpackScript(packed) : null;
  };
  for (let index = 0; index < INHERITANCE_DATA_COINS; index += 1) put(index, amounts[index][0]);
  const found = script();
  if (found) return found;
  const several = amounts.map((list, index) => (list.length > 1 ? index : -1)).filter((index) => index >= 0);
  if (!several.length) return null;
  const picks = new Array(several.length).fill(0);
  for (let tries = 1; tries < 65_536; tries += 1) {
    // the next combination, as a number goes up by one
    let at = 0;
    while (at < several.length) {
      const index = several[at];
      picks[at] = (picks[at] + 1) % amounts[index].length;
      put(index, amounts[index][picks[at]]);
      if (picks[at] !== 0) break;
      at += 1;
    }
    if (at === several.length) break;
    const next = script();
    if (next) return next;
  }
  return null;
}

// MARK: - The backup contracts (K BackupContract): whoever takes a coin shows what the seal hides and signs with the backup key

const BACKUP_START = `7604${INHERITANCE_TAGS.take}87637553798201209d7552798201209d7578825197009d75768201419d75`;
function takeBack(coins, redeem, { seal, backupKey, to }) {
  const total = sumOf(coins.map((coin) => coin.amountSompi));
  return buildContractSpend({ coins, redeem, lockingScript: p2shScript(redeem), args: seal.shownToBackup, tag: unhex(INHERITANCE_TAGS.take), sigOps: 1, key: backupKey,
    outputs: (fee) => (fee < total ? [{ value: total - fee, script: to }] : null) });
}
const coinTx = (coin) => String(coin.transactionId).toLowerCase();
const scoreOf = (coin) => bigOf(coin.blockDaaScore);
const byScore = (a, b) => (scoreOf(a) < scoreOf(b) ? -1 : scoreOf(a) > scoreOf(b) ? 1 : 0);

// MARK: - What tells the one it's left to (K InheritanceBeacon; contracts/inheritance_beacon.sil)

/** Eight coins at an address made of the Trusted Address alone. Their amounts say the seal, three bytes each, from which
 *  the vaults' own addresses follow. Four coins a transaction. */
export const INHERITANCE_BEACON_PARTS = 8;
export const INHERITANCE_BEACON_BASE = 45_000_000n;
export const INHERITANCE_BEACON_EACH = 4;
const BEACON_CHECK = "76bfb9bf876976be0440a5ae02947600a2697604000000019f6952797804000000019354cd00537f7e537a757777";
export function inheritanceBeaconRedeem(trusted) {
  let text = `${BACKUP_START}765379ac69${hex(pushedScript(trusted))}827c75519600a06900`;
  for (let part = 0; part < INHERITANCE_BEACON_PARTS; part += 1) text += (part === 0 ? "00" : (0x50 + part).toString(16)) + BEACON_CHECK;
  for (let part = 1; part < INHERITANCE_BEACON_EACH; part += 1) text += `${(0x50 + part).toString(16)}76ba00ba8769765493ba54ba876975`;
  return unhex(`${text}5379aa5579787e54797eaa0001187f5279876975757575757551676a68`);
}
export const inheritanceBeaconAddress = (trusted) => p2shAddress(p2shScript(inheritanceBeaconRedeem(trusted)))?.toLowerCase() ?? null;
export function inheritanceBeaconAmounts(seal) {
  return Array.from({ length: INHERITANCE_BEACON_PARTS }, (_, part) => INHERITANCE_BEACON_BASE + BigInt(seal[3 * part] | (seal[3 * part + 1] << 8) | (seal[3 * part + 2] << 16)));
}
/** The halves on an address: the four coins of one transaction, in order, and the twelve bytes they say. */
function beaconHalves(coins) {
  const groups = new Map();
  for (const coin of coins) { const id = coinTx(coin); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(coin); }
  const halves = [];
  for (const group of groups.values()) {
    const four = [...group].sort((a, b) => Number(a.index) - Number(b.index));
    if (four.length !== INHERITANCE_BEACON_EACH || !four.every((coin) => amountOf(coin) >= INHERITANCE_BEACON_BASE && amountOf(coin) - INHERITANCE_BEACON_BASE < 1n << 24n)) continue;
    const bytes = new Uint8Array(12);
    four.forEach((coin, i) => { const value = Number(amountOf(coin) - INHERITANCE_BEACON_BASE); bytes.set([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff], 3 * i); });
    halves.push({ coins: four, bytes });
  }
  return halves.sort((a, b) => byScore(a.coins[0], b.coins[0]));
}
/** Every seal they could say: two transactions each, and whose belong together isn't known until a vault is found with it.
 *  Those that landed closest come first (K audit 2026-12-16 S6); with more than 64, only the ones near each other. */
export function inheritanceBeaconSeals(coins) {
  const some = beaconHalves(coins), reach = some.length > 64 ? 8 : some.length, pairs = [];
  some.forEach((first, i) => {
    for (let j = Math.max(0, i - reach); j < Math.min(some.length, i + reach + 1); j += 1) {
      if (j === i) continue;
      const a = scoreOf(first.coins[0]), b = scoreOf(some[j].coins[0]);
      pairs.push({ apart: a > b ? a - b : b - a, seal: concat(first.bytes, some[j].bytes) });
    }
  });
  return pairs.sort((x, y) => (x.apart < y.apart ? -1 : x.apart > y.apart ? 1 : 0)).slice(0, 4_096).map((pair) => pair.seal);
}
/** The eight that say this seal, in order; null when they aren't all there. */
export function inheritanceBeaconOwn(coins, seal) {
  const some = beaconHalves(coins);
  const first = some.find((half) => bytesEqual(half.bytes, seal.slice(0, 12)));
  const second = first && some.find((half) => bytesEqual(half.bytes, seal.slice(12)) && coinTx(half.coins[0]) !== coinTx(first.coins[0]));
  return second ? [...first.coins, ...second.coins] : null;
}
/** Which of its two transactions aren't there (0 and 1). */
export function inheritanceBeaconMissing(coins, seal) {
  const there = new Set(beaconHalves(coins).map((half) => hex(half.bytes)));
  return [seal.slice(0, 12), seal.slice(12)].map((part, index) => (there.has(hex(part)) ? -1 : index)).filter((index) => index >= 0);
}
/** Takes the beacon's coins back with the backup key. `to`: a script. */
export const takeInheritanceBeacon = (coins, { trusted, seal, backupKey, to }) => takeBack(coins, inheritanceBeaconRedeem(trusted), { seal, backupKey, to });

// MARK: - Which vault it is (K InheritanceMarker; contracts/inheritance_marker.sil)

/** One small coin a vault, at an address made of its seal: its amount says which vault it is. */
export const INHERITANCE_MARKER_BASE = 20_000_000n;
/** `slot`: always 0 now that every vault has a seal of its own. */
export function inheritanceMarkerRedeem(seal, slot = 0) {
  return concat(unhex(BACKUP_START), [1, 0x20 + slot], unhex("827c75519600a069765379ac695279aa5479787e53797eaa0001187f18"), seal, unhex("8769757575757551676a68"));
}
export const inheritanceMarkerAddress = (seal) => p2shAddress(p2shScript(inheritanceMarkerRedeem(seal)))?.toLowerCase() ?? null;
export const inheritanceMarkerAmount = (id) => INHERITANCE_MARKER_BASE + BigInt(id.low);
export function inheritanceMarkerId(amount, generation, slot, network = DEFAULT_NETWORK) {
  const value = bigOf(amount);
  if (value < INHERITANCE_MARKER_BASE || value - INHERITANCE_MARKER_BASE >= 1n << 24n) return null;
  const id = InheritanceID.fromLow(generation, slot, Number(value - INHERITANCE_MARKER_BASE));
  return id.isValid(network) ? id : null;
}
/** The vaults its coins say, the oldest first: anyone can send one there, so a few. */
export function inheritanceMarkerIds(coins, generation, slot, { most = 6, network = DEFAULT_NETWORK } = {}) {
  const seen = new Set(), out = [];
  for (const coin of [...coins].sort(byScore)) {
    const id = inheritanceMarkerId(coin.amountSompi, generation, slot, network);
    if (!id || seen.has(id.raw)) continue;
    seen.add(id.raw); out.push(id);
    if (out.length >= most) break;
  }
  return out;
}
export const takeInheritanceMarker = (coins, { seal, backupKey, to }) => takeBack(coins, inheritanceMarkerRedeem(seal.bytes), { seal, backupKey, to });

// MARK: - The manager's pure parts (K InheritanceManager)

/** Less than this ended is nothing to tell about: anyone could have left it (K audit 2026-12-17 I2). */
export const INHERITANCE_LEAST_TO_TELL = 100_000_000n;
/** The day what goes in now ends, beside what it holds (`held`, sompi by day) (K InheritanceManager.depositDay). */
export function inheritanceDepositDay(held, { today, whole, isTest }) {
  // a test one always takes Kaspa that a check-in can still put off; nor one that holds next to nothing (whoever it's left
  // to could have put that there, K audit 2026-12-17 I4); nor a day with less than half the limit left
  const entries = heldEntries(held);
  if (isTest || sumOf(entries.map(([, sompi]) => sompi)) < INHERITANCE_LEAST_TO_TELL) return today + whole;
  const days = entries.filter(([, sompi]) => sompi >= INHERITANCE_LEAST_TO_TELL / 2n).map(([day]) => day);
  if (!days.length) return today + whole;
  const latest = Math.max(...days);
  return (latest - today) * 2 < whole ? today + whole : latest;
}
/** Some of it ends before a check-in now would have it end (K canCheckIn). */
export const inheritanceCanCheckIn = (held, id, at = Date.now()) => heldEntries(held).some(([day]) => day < id.clock.now(at) + id.limitDays);
/** Where one that goes in now ends, a day either side: another device's deposit lands there (K newest). Days only. */
export function inheritanceNewestDays(id, at = Date.now()) {
  if (id.clock !== InheritanceClock.days) return [];
  const day = id.clock.now(at) + InheritanceID.firstDays(id.months);
  return [day - 1, day, day + 1];
}
/** Up to eight coins a spend, the largest first as given; specks anyone can send there don't stop the rest (K batches). */
export function inheritanceBatches(coins) {
  const out = [];
  for (let at = 0; at < coins.length; at += INHERITANCE_MAX_COINS) out.push(coins.slice(at, at + INHERITANCE_MAX_COINS));
  return out.filter((batch) => sumOf(batch.map((coin) => coin.amountSompi)) > INHERITANCE_SPECK_SOMPI);
}
/** The most making one can cost, the first with the Reset Address's part too: what its payer must hold (K mostSompi). */
export function inheritanceMostSompi(first) {
  const part = (1n << 24n) - 1n, usualFee = 300_000n; // VaultPayment.usualFeeSompi
  const address = BigInt(INHERITANCE_DATA_COINS) * (INHERITANCE_DATA_BASE + part + usualFee);
  const beacon = BigInt(INHERITANCE_BEACON_PARTS) * (INHERITANCE_BEACON_BASE + part) + 1_000_000n;
  const most = address * (first ? 2n : 1n) + beacon + INHERITANCE_MARKER_BASE + part + 2_000_000n + 5_000_000n;
  return (most + 9_999_999n) / 10_000_000n * 10_000_000n;
}
/** Its date has passed, by the device's clock: never mind the few minutes the network's is behind. `place`: `{ id, day }`. */
export const inheritanceHasEnded = (place, at = Date.now()) => Boolean(place) && place.id.clock.date(place.day) <= at;
export const INHERITANCE_REFUSALS = Object.freeze({
  ended: "This vault address has ended, so Kaspa sent here could be claimed right away. Open the vault and tap Receive for its address now.",
  deletedVault: "This address belongs to a vault you deleted. Kaspa sent there can't be found again.",
});
/**
 * Why nothing can be sent to `text`, from anywhere in K (K InheritanceManager.refusal): "ended" for an address of a vault
 * whose date has passed, "deletedVault" for one of a vault deleted for good; null otherwise. `placeOf(address)`: the
 * account's `{ id, day }` for one of its vault addresses, or null. `gone`: addresses of deleted vaults. `isGone(address)`:
 * the Timed Vaults' own answer, if any.
 */
export function inheritanceRefusal(text, { placeOf, gone = [], isGone = () => false }, at = Date.now()) {
  const typed = String(text || "").trim().toLowerCase(), place = placeOf(typed);
  if (inheritanceHasEnded(place, at)) return "ended";
  if (isGone(typed) || ([...gone].some((address) => String(address).toLowerCase() === typed) && !place)) return "deletedVault";
  return null;
}
/**
 * One transaction of a vault's, as its history shows it (K InheritanceManager.move): REST fields (`transaction_id`,
 * `block_time`, inputs' `previous_outpoint_address`, outputs' `script_public_key_address` and `amount`). `dayOf`: the
 * vault's addresses to their days (a Map). `kind`: what covenantKind made of it, to tell a claim from an end.
 */
export function inheritanceHistoryMove(tx, { vault, dayOf, kind = null }) {
  const day = (address) => dayOf.get(String(address || "").toLowerCase());
  const isOut = (tx.inputs || []).some((input) => day(input.previous_outpoint_address) != null);
  const landed = (tx.outputs || []).filter((output) => day(output.script_public_key_address) != null);
  const back = sumOf(landed.map((output) => output.amount));
  const at = Number(tx.block_time) > 0 ? Number(tx.block_time) : null, txId = String(tx.transaction_id || "").toLowerCase();
  if (!isOut) return { txId, vault, kind: "received", sompi: back, at };
  if (back > 0n) return { txId, vault, kind: "checkedIn", sompi: back, at, day: Math.max(...landed.map((output) => day(output.script_public_key_address))) };
  return { txId, vault, kind: kind === "inheritanceClaimed" ? "claimed" : "ended", sompi: bigOf(tx.outputs?.[0]?.amount), at };
}
