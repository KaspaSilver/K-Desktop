// Timed Vaults (K 5.6 WaitingPeriod.swift, VaultRecovery.swift; owner 2026-12-14, replacing Waiting Period; MESSAGING.md
// "Covenants"). Testnet only for now. Kaspa in a vault can't be sent straight to anyone: a withdrawal is put on hold first
// (contracts/vault_hold.sil), for as long as the vault's wait, and the Recovery Phrase can cancel it to the Safe Address
// (contracts/vault_safe.sil) until it leaves. The network holds the rules (contracts/vault.sil), whoever has the key.
//
// Quantum resistant: every rule address hides its key, and a spend, which shows it, leaves nothing behind: what isn't sent
// goes to the next rule, whose key nobody has seen. The rules of one vault are a chain made beforehand, each naming the one
// after it. Their keys come from the words, never from the Chatting Address's key, which is on chain.
//
// Pure and deterministic: the scripts, keys, chain, payloads and transactions. No node, no storage, no UI. These scripts
// hold money: every byte is K's (tools/test-timed-vault.mjs checks them against silverc and Kaspa's own script engine).
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { concat, hex, unhex, utf8, blake2b256, p2shScript, bytesEqual } from "./kachat-names/codec.js";
import { p2shAddress, addressFromScriptPublicKey } from "./kachat-names/registry-state.js";
import { scriptPublicKeyFromAddress } from "./payment-signatures.js";
import { deriveKey, covenantRootFromSeed, buildContractSpend, ContractSpendError } from "./contract-spend.js";
import { IS_TESTNET, KAS_UNIT } from "./network.js";

export { covenantRootFromSeed };

// MARK: - Limits (K WaitingPeriod's statics)

/** Seconds. What's offered: the words bring a vault back because there are only these. Add to them; never change or drop
 *  one (K WaitingPeriod.choices). */
export const VAULT_WAIT_CHOICES = Object.freeze([600, 3600, 43_200, 86_400, 259_200, 604_800]);
/** Any other wait picked on the wheel: whole minutes, 10 minutes to 30 days (K WaitingPeriod.minimumWait/maximumWait). */
export const VAULT_MINIMUM_WAIT = 600;
export const VAULT_MAXIMUM_WAIT = 30 * 86_400;
/** More waits checked against silverc: numbers whose top byte reads as a minus, and the longest (K WaitingPeriod.testWaits). */
export const VAULT_TEST_WAITS = Object.freeze([5_400, 9_000, 864_000, VAULT_MAXIMUM_WAIT]);
/** K WaitingPeriod.isValid(_:). */
export const isValidVaultWait = (wait) => Number.isInteger(wait) && (VAULT_WAIT_CHOICES.includes(wait) || (wait % 60 === 0 && wait >= VAULT_MINIMUM_WAIT && wait <= VAULT_MAXIMUM_WAIT));
/** How many rules one vault's chain has, one for every spend. Never changed: every address depends on it (K WaitingPeriod.chainLength). */
export const VAULT_CHAIN_LENGTH = 1_000;
/** Kaspa counts ten a second (K WaitingPeriod.scorePerSecond). */
export const VAULT_SCORE_PER_SECOND = 10n;
/** As many coins as one spend can use, and the most it can pay the network, as the contracts have them (K maxCoins, maxFeeSompi). */
export const VAULT_MAX_COINS = 8;
export const VAULT_MAX_FEE_SOMPI = 10_000_000n;
/** What leaves the vault for good (a sweep, a cancel, an escape) may pay this much (K maxExitFeeSompi). */
export const VAULT_MAX_EXIT_FEE_SOMPI = 100_000_000n;
/** An escape's, which the account's words alone can send: a hundredth of what moves, never under 0.1 KAS nor over 1 (owner,
 *  2026-12-31; K maxEscapeFeeSompi). */
export const vaultMaxEscapeFeeSompi = (moving) => {
  const share = BigInt(moving) / 100n;
  return share < VAULT_MAX_FEE_SOMPI ? VAULT_MAX_FEE_SOMPI : share > VAULT_MAX_EXIT_FEE_SOMPI ? VAULT_MAX_EXIT_FEE_SOMPI : share;
};
/** The least that can be sent, or left behind (K minimumSompi). */
export const VAULT_MINIMUM_SOMPI = 20_000_000n;
/** The least put in one: enough to send some and leave some (K minimumDepositSompi). */
export const VAULT_MINIMUM_DEPOSIT_SOMPI = 50_000_000n;
/** Random numbers a vault's id picks from (K VaultID.nonces). */
export const VAULT_NONCES = 128;
/** The most vault setups an account looks through: each reset is the next one (K VaultData.generations). */
export const VAULT_GENERATIONS = 32;
/** At most this many vaults in one setup, one marker coin slot each (K VaultRecovery.maxVaults). */
export const VAULT_MAX_VAULTS = 32;
/** A Recovery Phrase's length (K VaultRecovery.wordCount). */
export const VAULT_RECOVERY_WORD_COUNT = 12;
/** The network's least rate, sompi a gram (K KaspaFeePolicy.minimumRelayFeePerGramSompi). */
export const MINIMUM_RELAY_FEE_PER_GRAM = 100;
/** KIP-9 (K KasiaTransactionBuilder.storageMassParameter, maxStandardMass). */
const STORAGE_MASS_PARAMETER = 1_000_000_000_000n;

/** silverc's dispatch tags (K WaitingPeriod's spendTag … safeSpendTag): `start` is the rule's spend, `hurry` Speed Up, `back`
 *  Put Back in Vault; `escape` is the same in the rule, the hold and the Safe Address. */
export const VAULT_TAGS = Object.freeze({
  start: "b5db2731", recover: "0f9275c2", send: "e445fe19", hurry: "3d12c82f", cancel: "7668511c", escape: "5c364751", back: "8a3ae821", safeSpend: "bf4a1660",
});
/** A start's payload: this, then the script (its version first) of who it's for, last. The hold's contract reads it there
 *  (K WaitingPeriod.payloadPrefix). */
export const VAULT_PAYLOAD_PREFIX = "kvt:2:hold:";
const PAYLOAD_PREFIX = utf8(VAULT_PAYLOAD_PREFIX);

// MARK: - Keys (K CovenantKeys, VaultID, WaitingPeriod.Place)

/** The network a vault's keys are named for: "mainnet" or "testnet". */
export const DEFAULT_VAULT_NETWORK = IS_TESTNET ? "testnet" : "mainnet";
const isMainnet = (network) => {
  if (network === "mainnet") return true;
  if (network === "testnet") return false;
  throw new Error(`A vault's network is "mainnet" or "testnet", not ${JSON.stringify(network)}.`);
};

/** Vaults' keys (Timed and Inheritance) have names of their own on each network: the same words on testnet would show
 *  mainnet's keys. Mainnet's can never change; testnet's number goes up when that kind's contracts do: Timed Vaults' changed on
 *  2026-12-21 (Put Back straight to the vault's address now) and 2026-12-31 (what an escape may pay the network), Inheritance
 *  Vaults' didn't (K CovenantKeys.name). */
export function vaultKeyName(info, network = DEFAULT_VAULT_NETWORK) {
  const mainnet = isMainnet(network);
  if (!info.startsWith("vault:") && !info.startsWith("inherit:")) return info;
  if (mainnet) return `mainnet:${info}`;
  return (info.startsWith("vault:") ? "testnet4:" : "testnet2:") + info;
}
/** HKDF-SHA256 under the network's name for `info` (K CovenantKeys.derive). */
export const vaultDerive = (key, info, network = DEFAULT_VAULT_NETWORK, length = 32) => deriveKey(key, vaultKeyName(info, network), length);

/** X-only public key of a private one, or null (K WaitingPeriod.publicKey). */
export function vaultPublicKey(key) { try { return schnorr.getPublicKey(key); } catch { return null; } }

/** Which vault: its setup (`generation`), its marker coin's slot, a random number picked when it's made, and its wait, in
 *  one whole number (K VaultID). */
export class VaultID {
  constructor(raw) { this.raw = Number(raw); }
  /** K VaultID(generation:slot:nonce:wait:). */
  static of({ generation, slot, nonce, wait }) {
    const raw = ((BigInt(generation) * 32n + BigInt(slot)) * BigInt(VAULT_NONCES) + BigInt(nonce)) << 16n | BigInt(Math.trunc(wait / 60));
    return new VaultID(Number(raw));
  }
  /** Seconds. */
  get wait() { return (this.raw % 65_536) * 60; }
  get nonce() { return Math.floor(this.raw / 65_536) % 128; }
  get slot() { return Math.floor(this.raw / 8_388_608) % 32; }
  get generation() { return Math.floor(this.raw / 268_435_456); }
  get isValid() { return Number.isSafeInteger(this.raw) && this.raw > 0 && this.generation < VAULT_GENERATIONS && isValidVaultWait(this.wait); }
  /** What its keys are made from, beside the words. Never changed: every address depends on it. */
  get seed() { return `${this.generation}:${this.slot}:${this.nonce}:${this.wait}`; }
  equals(other) { return other instanceof VaultID && other.raw === this.raw; }
  toJSON() { return this.raw; }
}
/** K VaultID's `<`: by wait, then by number. For `Array.sort`. */
export const compareVaultIDs = (a, b) => (a.wait === b.wait ? a.raw - b.raw : a.wait - b.wait);
const vaultIdOf = (vault) => (vault instanceof VaultID ? vault : new VaultID(vault));

/** A rule's own key, from the words (K WaitingPeriod.spendKey). */
export const vaultSpendKey = (root, vault, index, network = DEFAULT_VAULT_NETWORK) => vaultDerive(root, `vault:${vaultIdOf(vault).seed}:${index}:spend`, network);

/** The Recovery Phrase's two keys: the one that cancels, sweeps and speeds up, and the Safe Addresses' (K WaitingPeriod.PhraseKey). */
export const PHRASE_KEYS = Object.freeze({ recovery: "recovery", safe: "safe" });
const N = secp256k1.Point.Fn.ORDER;
const toNumber = (bytes) => BigInt(`0x${hex(bytes) || "0"}`);
const toBytes32 = (number) => unhex(number.toString(16).padStart(64, "0"));
/** Added to one of the phrase's two keys at one place (K WaitingPeriod.Place.tweak). Made from that key's public half. */
const placeTweak = (base, what, place, network) => {
  if (what !== PHRASE_KEYS.recovery && what !== PHRASE_KEYS.safe) throw new Error(`Not a phrase key: ${what}`);
  return toNumber(vaultDerive(base, `vault:${what}:${vaultIdOf(place.vault).seed}:${place.index}`, network));
};
/** A place's public key from the phrase's (x-only): libsecp256k1's xonly_pubkey_tweak_add (K WaitingPeriod.placePublicKey). */
export function placePublicKey(base, what, place, network = DEFAULT_VAULT_NETWORK) {
  try {
    const tweak = placeTweak(base, what, place, network);
    if (tweak >= N || base.length !== 32) return null;
    const point = secp256k1.Point.fromHex(`02${hex(base)}`);
    const sum = tweak === 0n ? point : point.add(secp256k1.Point.BASE.multiply(tweak));
    if (sum.equals(secp256k1.Point.ZERO)) return null;
    return sum.toBytes(true).slice(1);
  } catch { return null; }
}
/** And its private key, from the phrase's: libsecp256k1's keypair_xonly_tweak_add (K WaitingPeriod.placePrivateKey). */
export function placePrivateKey(key, what, place, network = DEFAULT_VAULT_NETWORK) {
  try {
    const base = vaultPublicKey(key);
    if (!base) return null;
    const tweak = placeTweak(base, what, place, network);
    if (tweak >= N) return null;
    let secret = toNumber(key);
    // the key whose public point has an even y, as an x-only key is read
    if (secp256k1.Point.BASE.multiply(secret).toBytes(true)[0] === 0x03) secret = N - secret;
    const sum = (secret + tweak) % N;
    return sum === 0n ? null : toBytes32(sum);
  } catch { return null; }
}
/** The account's key that sends a Safe Address to the Trusted Address, from the words; each place has its own
 *  (K WaitingPeriod.safeEscapeKey). */
export const safeEscapeKey = (root, place, network = DEFAULT_VAULT_NETWORK) => vaultDerive(root, `vault:safe-escape:${vaultIdOf(place.vault).seed}:${place.index}`, network);
/** What hides a place's Trusted Address in its contracts (K WaitingPeriod.trustedSecret). */
export const trustedSecret = (root, place, network = DEFAULT_VAULT_NETWORK) => vaultDerive(root, `vault:trusted:${vaultIdOf(place.vault).seed}:${place.index}`, network);
/** K WaitingPeriod.trustedHash: BLAKE2b-256 of the secret and the Trusted Address's script, its version first. */
export const trustedHash = (trusted, secret) => blake2b256(concat(secret, versioned(trusted)));

// MARK: - The scripts, as silverc makes them (K WaitingPeriod.Piece)

/** A script number, pushed: little-endian, with a zero on top when the last byte would read as a minus (K pushed(number:)). */
function pushedNumber(number) {
  const bytes = [];
  for (let rest = BigInt(number); rest > 0n; rest >>= 8n) bytes.push(Number(rest & 0xffn));
  if (bytes.length && bytes.at(-1) & 0x80) bytes.push(0);
  return Uint8Array.of(bytes.length, ...bytes);
}
/** A small script number as a signature script must push it: the fewest bytes, OP_0, OP_1 to OP_16, else its bytes (K
 *  pushed(small:)). */
const pushedSmall = (number) => (number === 0 ? Uint8Array.of(0x00) : number <= 16 ? Uint8Array.of(0x50 + number) : pushedNumber(number));
/** K pushed(_ data:): never a small-number opcode. */
function pushed(data) {
  if (data.length <= 75) return concat([data.length], data);
  if (data.length <= 255) return concat([0x4c, data.length], data);
  return concat([0x4d, data.length & 0xff, data.length >> 8], data);
}
/** A script as the contracts see it on an output: its version first. */
const versioned = (script) => concat([0, 0], script);

const LOOP = "7652799f6376547978be93557a75785193537a757b75727b68".repeat(VAULT_MAX_COINS);
/** What it pays is tied to no contract (audit 2026-12-16 VR-1). */
const FREE = `d520${"00".repeat(32)}87`;
/** The payload's prefix and the output's script after what was shown, hashed as a transaction's id is, against the outpoint. */
const PROVES_WHO = `${hex([PAYLOAD_PREFIX.length])}${hex(PAYLOAD_PREFIX)}7e78c37e760d${hex(utf8("TransactionID"))}a75279ba8769`;
const T = VAULT_TAGS;
/** The most an escape may pay the network (`vaultMaxEscapeFeeSompi`), worked out from the total on top of the stack. */
const ESCAPE_MOST = "016496007804809698009f63048096980077670052790400e1f505a0630400e1f505776752797768767b757768";
/** The end of the rule's escape and the Safe Address's: its one output is all of it but that. */
const ESCAPE_PAYS = `5379${ESCAPE_MOST}7600c25779527994a26975757575757575757551676a`;
/** The hold's `back`, one level of its tree after another; the counter as silverc pushes it: OP_0, then OP_1 to OP_9. */
const LEVELS = Array.from({ length: 10 }, (_, level) => `${level ? hex([0x50 + level]) : "00"}54797801209552790120950120937f0053795297009c63547952797e77677855797e776876aa557a7554795296557a757b757b757b75`).join("");
const PIECES = Object.fromEntries(Object.entries({
  // the hold
  holdStart: `7604${T.send}87637576825197009d75`,
  holdSend: `7600050000000001a569b1b2009cb4519c9b69b976${FREE}6978${PROVES_WHO}78c25279be048096980094a26975757551677604${T.hurry}8763755279825197009d75788201209d75768201419d7578aa20`,
  holdHurry: `8769765279ac69b2009cb4519c9b69b976${FREE}695379${PROVES_WHO}78c25279be048096980094a269757575757551677604${T.cancel}876375788201209d75768201419d7578aa20`,
  holdCancel: `8769765279ac69b3519c69b4519c6900${FREE}6900c3`,
  holdEscape: `876900c200be0400e1f50594a269757551677604${T.escape}876375788201209d75768201419d757620`,
  holdEscapeMiddle: `ac69b3519c69b4519c6900${FREE}697800c37eaa20`,
  holdBack: `876900be${ESCAPE_MOST}7600c200be527994a269757575757551677604${T.back}876375527982599f697578825197009d75768201419d757620`,
  // the output's script, hashed, climbs the ten siblings `path` holds to `ahead` (the loop, unrolled ten times)
  holdBackMiddle: `ac69b2009c69b3519c69b4519c6900c200be048096980094a269527900a253790200049f9a6978827c7551960240019c6900c3aa5379${LEVELS}7820`,
  holdEnd: "8769757575757551676a6868686868",
  // the rule
  ruleStart: `7604${T.start}876375768201419d757620`,
  ruleHold: "ac69b2009c6900c376",
  ruleFirst: "8778",
  ruleSecond: "879b6900c2b452a169b4529c6351c3",
  ruleMiddle: `87697651c293776800b358a16900b3787853799458a169${LOOP}54795479048096980094a2697575757575757551677604${T.recover}876375788201209d75768201419d7578aa20`,
  recoverMiddle: `8769765279ac69b4519c6900${FREE}6900c3`,
  recoverEnd: `876900b358a16900b3787853799458a169${LOOP}00c254790400e1f50594a2697575757575755167` + `7604${T.escape}876375788201209d75768201419d757620`,
  escapeMiddle: `ac69b4519c6900${FREE}697800c37eaa20`,
  ruleEnd: `876900b358a16900b3787853799458a169${LOOP}${ESCAPE_PAYS}686868`,
  // the Safe Address
  safeStart: `7604${T.safeSpend}876375768201419d757620`,
  safeMiddle: `ac697551677604${T.escape}876375788201209d75768201419d757620`,
  safeEscape: `ac69b4519c6900${FREE}697800c37eaa20`,
  safeEnd: `876900b358a16900b3787853799458a169${LOOP}${ESCAPE_PAYS}6868`,
}).map(([name, text]) => [name, unhex(text)]));

/** The Safe Address's redeem script (contracts/vault_safe.sil): the Recovery Phrase's second key moves it anywhere; the
 *  account's escape key only to the Trusted Address (K WaitingPeriod.safeRedeem). */
export const safeRedeem = ({ safeKey, escapeKey, trustedHash: hash }) => concat(PIECES.safeStart, safeKey, PIECES.safeMiddle, escapeKey, PIECES.safeEscape, hash, PIECES.safeEnd);
/** Its script public key (K WaitingPeriod.safeScript(safeKey:escapeKey:trustedHash:)). */
export const safeScriptOf = (parts) => p2shScript(safeRedeem(parts));
/** A place's Safe Address, as a script public key: what a cancel or a sweep pays. `base`: the phrase's public safe key
 *  (K WaitingPeriod.safeScript(_:at:trusted:root:)). */
export function safeScriptAt(base, place, trusted, root, network = DEFAULT_VAULT_NETWORK) {
  const safeKey = placePublicKey(base, PHRASE_KEYS.safe, place, network), escapeKey = vaultPublicKey(safeEscapeKey(root, place, network));
  if (!safeKey || !escapeKey) return null;
  return safeScriptOf({ safeKey, escapeKey, trustedHash: trustedHash(trusted, trustedSecret(root, place, network)) });
}

// MARK: - Where Put Back in Vault may go (K WaitingPeriod.Ahead; owner, 2026-12-21)

/** The tree a hold's `back` checks its output against (contracts/vault_hold.sil): 1,024 leaves, leaf i the BLAKE2b-256 of rule
 *  i's script (its version first) when i comes after the hold's rule, 32 zero bytes otherwise; a node is the BLAKE2b-256 of its
 *  two children, left first. A hold's script holds only the root (`rule.ahead`). */
export class VaultAhead {
  static depth = 10;
  static width = 1 << VaultAhead.depth;
  static leaf(script) { return blake2b256(versioned(script)); }
  constructor() {
    // levels[0] the leaves, levels[depth] the root
    this.levels = [];
    let empty = new Uint8Array(32);
    for (let level = 0; level <= VaultAhead.depth; level += 1) {
      this.levels.push(new Array(VaultAhead.width >> level).fill(empty));
      empty = blake2b256(concat(empty, empty));
    }
  }
  get root() { return this.levels[VaultAhead.depth][0]; }
  set(place, script) {
    if (!Number.isInteger(place) || place < 0 || place >= VaultAhead.width) return;
    this.levels[0][place] = VaultAhead.leaf(script);
    for (let level = 1, at = place >> 1; level <= VaultAhead.depth; level += 1, at >>= 1) {
      this.levels[level][at] = blake2b256(concat(this.levels[level - 1][at * 2], this.levels[level - 1][at * 2 + 1]));
    }
  }
  /** The ten siblings from leaf `place` up. */
  path(place) { return concat(...Array.from({ length: VaultAhead.depth }, (_, level) => this.levels[level][(place >> level) ^ 1])); }
  /** The root `path` climbs to from `script` at `place`, as the contract works it out; null when it would refuse the shape. */
  static climb(script, place, path) {
    if (!Number.isInteger(place) || place < 0 || place >= VaultAhead.width || path.length !== VaultAhead.depth * 32) return null;
    let node = VaultAhead.leaf(script);
    for (let level = 0; level < VaultAhead.depth; level += 1) {
      const sibling = path.slice(level * 32, (level + 1) * 32);
      node = blake2b256((place >> level) % 2 === 0 ? concat(node, sibling) : concat(sibling, node));
    }
    return node;
  }
  /** The tree the holds of the rule at `index` were made with, from its vault's whole chain. */
  static of(chain, index) {
    const tree = new VaultAhead();
    for (const rule of chain) if (rule.index > index) tree.set(rule.index, rule.lockingScript);
    return tree;
  }
}

// MARK: - Fees (K WaitingPeriod.priced, KasiaTransactionBuilder.storageMass)

/** KIP-9 storage mass, in rusty-kaspa's integer math (K KasiaTransactionBuilder.storageMass). */
export function storageMass(inputAmounts, outputAmounts) {
  const harmonic = (amounts) => amounts.reduce((sum, amount) => sum + STORAGE_MASS_PARAMETER / (BigInt(amount) > 0n ? BigInt(amount) : 1n), 0n);
  const outs = harmonic(outputAmounts);
  if (outputAmounts.length === 1 || inputAmounts.length === 1 || (outputAmounts.length === 2 && inputAmounts.length === 2)) {
    const ins = harmonic(inputAmounts);
    return outs > ins ? outs - ins : 0n;
  }
  const sum = inputAmounts.reduce((total, amount) => total + BigInt(amount), 0n), count = BigInt(Math.max(inputAmounts.length, 1));
  const mean = sum / count > 0n ? sum / count : 1n, arithmetic = BigInt(inputAmounts.length) * (STORAGE_MASS_PARAMETER / mean);
  return outs > arithmetic ? outs - arithmetic : 0n;
}
/** What a spend that shouldn't wait pays: its least fee at the node's rate (`feeRate`, sompi a gram; 0: the least), never
 *  more than `cap` or a tenth of what moves. `storage`: its storage mass, which a node ranks it by when that's the larger
 *  (K WaitingPeriod.priced). */
export function vaultPriced(least, feeRate, { storage = 0n, moving, cap = VAULT_MAX_EXIT_FEE_SOMPI } = {}) {
  least = BigInt(least);
  if (!(least > 0n) || !Number.isFinite(feeRate) || !(feeRate > 0)) return least;
  const wanted = Math.max(Number(least) / MINIMUM_RELAY_FEE_PER_GRAM, Number(storage)) * feeRate;
  const most = BigInt(cap) < BigInt(moving) / 10n ? BigInt(cap) : BigInt(moving) / 10n;
  const picked = BigInt(Math.trunc(Math.min(wanted, Number(most))));
  return picked > least ? picked : least;
}

// MARK: - Spending

/** Why K refuses a spend; `code` is K WaitingPeriod.Failure's case (or "invalidAddress"). */
export class TimedVaultError extends ContractSpendError {
  constructor(code, message) { super(message); this.name = "TimedVaultError"; this.code = code; }
}
const kas = (sompi) => { const whole = sompi / 100_000_000n, part = String(sompi % 100_000_000n).padStart(8, "0").replace(/0+$/, ""); return `${whole}${part ? `.${part}` : ""} ${KAS_UNIT}`; };
const failure = {
  tooSmall: () => new TimedVaultError("tooSmall", `Send at least ${kas(VAULT_MINIMUM_SOMPI)}.`),
  leavesTooLittle: () => new TimedVaultError("leavesTooLittle", `Leave at least ${kas(VAULT_MINIMUM_SOMPI)}, or send everything.`),
  notEnough: () => new TimedVaultError("notEnough", "This is more than this rule holds."),
  tooManyCoins: (most) => new TimedVaultError("tooManyCoins", `One send can carry ${kas(most)} from here. Send the rest after it.`),
  notThisVault: () => new TimedVaultError("notThisVault", "That Recovery Phrase isn't this vault's."),
  lastAddress: () => new TimedVaultError("lastAddress", "This is the vault's last address: send everything, or sweep it to your Safe Address."),
  invalidAddress: () => new TimedVaultError("invalidAddress", "That isn't a Kaspa address."),
};
const sumOf = (coins) => coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
const scriptOf = (address) => { const script = scriptPublicKeyFromAddress(address); if (!script) throw failure.invalidAddress(); return script; };
/** The largest first, as many as one spend can use (K WaitingPeriod.usable). Coins: `{ transactionId, index, amountSompi }`. */
export const usableVaultCoins = (coins) => [...coins].sort((a, b) => { const x = BigInt(a.amountSompi), y = BigInt(b.amountSompi); return x > y ? -1 : x < y ? 1 : 0; }).slice(0, VAULT_MAX_COINS);

/** One vault rule's contract: its script, its address, and what it puts a withdrawal in (K struct WaitingPeriod). `owner`:
 *  x-only, shown by the first spend. `recoveryHash`: BLAKE2b-256 of this rule's recovery key. `safe`: the Safe Address's
 *  script. `next`: the script of the rule after this one (the last rule's is its own Safe Address). `ahead`: the root of the
 *  tree of every later rule's script (`VaultAhead`), where Put Back in Vault may go. `trusted`: the Trusted
 *  Address's script, hidden behind `trustedSecret`. `network` names the keys it signs with. */
export class TimedVaultRule {
  constructor({ vault, index, owner, recoveryHash, safe, next, ahead, trusted, trustedSecret: secret, network = DEFAULT_VAULT_NETWORK }) {
    isMainnet(network);
    // without it the script would be another contract's, and Kaspa put on hold there couldn't be put back
    if (ahead?.length !== 32) throw new Error("A rule needs the tree of the rules after it.");
    Object.assign(this, { vault: vaultIdOf(vault), index, owner, recoveryHash, safe, next, ahead, trusted, trustedSecret: secret, network });
    this.holdScript = p2shScript(this.holdRedeem);
    this.lockingScript = p2shScript(this.redeem);
  }
  get wait() { return this.vault.wait; }
  get waitScore() { return BigInt(this.wait) * VAULT_SCORE_PER_SECOND; }
  get isLast() { return bytesEqual(this.next, this.safe); }
  get place() { return { vault: this.vault, index: this.index }; }
  get address() { return (this.knownAddress ||= p2shAddress(this.lockingScript)?.toLowerCase() ?? null); }
  /** What every withdrawal this rule starts waits in (K holdAddress). */
  get holdAddress() { return (this.knownHoldAddress ||= p2shAddress(this.holdScript)?.toLowerCase() ?? null); }
  get safeAddress() { return addressFromScriptPublicKey(this.safe)?.toLowerCase() ?? null; }
  /** The rule after this one; null for the last (K nextAddress). */
  get nextAddress() { return this.isLast ? null : addressFromScriptPublicKey(this.next)?.toLowerCase() ?? null; }
  get trustedHash() { return trustedHash(this.trusted, this.trustedSecret); }

  /** What every withdrawal this rule starts waits in, whoever it's for (K WaitingPeriod.holdRedeem). */
  get holdRedeem() {
    const P = PIECES;
    return concat(P.holdStart, pushedNumber(this.waitScore), P.holdSend, this.recoveryHash, P.holdHurry, this.recoveryHash, P.holdCancel,
      pushed(versioned(this.safe)), P.holdEscape, this.owner, P.holdEscapeMiddle, this.trustedHash,
      P.holdBack, this.owner, P.holdBackMiddle, this.ahead, P.holdEnd);
  }
  /** The rule's own redeem script (K WaitingPeriod.redeem). */
  get redeem() {
    const P = PIECES;
    return concat(P.ruleStart, this.owner, P.ruleHold, pushed(versioned(this.holdScript)),
      P.ruleFirst, pushed(versioned(this.next)), P.ruleSecond, pushed(versioned(this.next)), P.ruleMiddle,
      this.recoveryHash, P.recoverMiddle, pushed(versioned(this.safe)), P.recoverEnd, this.owner, P.escapeMiddle,
      this.trustedHash, P.ruleEnd);
  }

  spendKey(root) { return vaultSpendKey(root, this.vault, this.index, this.network); }

  /** The rule's `start` entry, the fee priced on the storage mass too (K WaitingPeriod.spend). */
  spend(coins, payload, root, feeRate, outputs) {
    const total = sumOf(coins), amounts = coins.map((coin) => BigInt(coin.amountSompi));
    return buildContractSpend({
      coins, redeem: this.redeem, lockingScript: this.lockingScript, tag: unhex(T.start), sigOps: 1, payload, key: this.spendKey(root),
      outputs: (least) => {
        const shape = outputs(least), storage = shape ? storageMass(amounts, shape.map((output) => output.value)) : 0n;
        return outputs(vaultPriced(least, feeRate, { storage, moving: total, cap: VAULT_MAX_FEE_SOMPI }));
      },
    });
  }
  /** Puts `amount` (sompi; null: everything one transaction can carry) on hold for `to`; the rest goes to the next rule
   *  (K WaitingPeriod.start). */
  start({ amount = null, to, coins: all, root, feeRate = 0 }) {
    const recipient = scriptOf(to), hold = this.holdScript, payload = concat(PAYLOAD_PREFIX, versioned(recipient));
    // every coin that fits, even when fewer would do: this spend shows the key, so nothing should stay behind it
    const coins = usableVaultCoins(all), total = sumOf(coins);
    const everything = () => this.spend(coins, payload, root, feeRate, (fee) => (fee < total ? [{ value: total - fee, script: hold }] : null));
    if (amount == null) return everything();
    amount = BigInt(amount);
    if (!(sumOf(all) > amount)) throw failure.notEnough();
    if (!(total > amount)) throw failure.tooManyCoins(total);
    // the fee is worked out on what's left before it; the chain's last address can leave nothing behind, only send everything
    if (this.isLast || total - amount < VAULT_MINIMUM_SOMPI + (feeRate > 0 ? VAULT_MAX_FEE_SOMPI : VAULT_MAX_FEE_SOMPI / 2n)) {
      const whole = everything(), sent = whole.model.outputs[0].amount;
      // Max, quoted at one rate and built at a higher one: within the most a fee can be of everything is everything
      if (sent < amount && amount + VAULT_MAX_FEE_SOMPI >= total) return whole;
      // a hundredth of a Kaspa more or less than everything is everything, however little that is
      const near = amount / 10n > 1n ? amount / 10n : 1n;
      if (!(sent >= amount && sent - amount < (near < 1_000_000n ? near : 1_000_000n))) {
        throw this.isLast ? failure.lastAddress() : amount < VAULT_MINIMUM_SOMPI ? failure.tooSmall() : failure.leavesTooLittle();
      }
      return whole;
    }
    if (amount < VAULT_MINIMUM_SOMPI) throw failure.tooSmall();
    return this.spend(coins, payload, root, feeRate, (fee) => (total > amount + fee ? [{ value: amount, script: hold }, { value: total - amount - fee, script: this.next }] : null));
  }
  /** Everything to the next rule, with no wait: for Kaspa on an address whose key has been shown (K WaitingPeriod.move(_:root:)). */
  move(all, root, { feeRate = 0 } = {}) {
    if (this.isLast) throw failure.notEnough();
    const coins = usableVaultCoins(all), total = sumOf(coins);
    return this.spend(coins, new Uint8Array(0), root, feeRate, (fee) => (fee < total ? [{ value: total - fee, script: this.next }] : null));
  }

  /** One coin on hold: `args`, then the signature unless there's no key (K WaitingPeriod.spendHold). */
  spendHold(coin, { tag, args = new Uint8Array(0), sequence = 0n, key = null, to, feeRate = 0, cap = VAULT_MAX_FEE_SOMPI, sigOps = 1 }) {
    const amount = BigInt(coin.amountSompi);
    return buildContractSpend({
      coins: [coin], redeem: this.holdRedeem, lockingScript: this.holdScript, args, tag: unhex(tag), sigOps, sequence, key,
      outputs: (least) => { const fee = vaultPriced(least, feeRate, { moving: amount, cap }); return fee < amount ? [{ value: amount - fee, script: to }] : null; },
    });
  }
  /** Past its wait: to whoever it's for, as `proof` (`timedVaultProof`) shows. Nobody's signature (K WaitingPeriod.send). */
  send(coin, to, proof, { feeRate = 0 } = {}) {
    return this.spendHold(coin, { tag: T.send, args: pushed(proof), sequence: this.waitScore, to: scriptOf(to), feeRate });
  }
  /** Speed Up: the same, at once, by the Recovery Phrase's recovery key (K WaitingPeriod.hurry). */
  hurry(coin, to, proof, recoveryKey, { feeRate = 0 } = {}) {
    const recipient = scriptOf(to), own = this.own(recoveryKey);
    return this.spendHold(coin, { tag: T.hurry, args: concat(pushed(proof), pushed(own.shown)), key: own.key, to: recipient, feeRate });
  }
  /** This rule's recovery key from the phrase's private one, checked against this vault, or `notThisVault` (K WaitingPeriod.own). */
  own(recoveryKey) {
    const key = placePrivateKey(recoveryKey, PHRASE_KEYS.recovery, this.place, this.network), shown = key && vaultPublicKey(key);
    if (!shown || !bytesEqual(blake2b256(shown), this.recoveryHash)) throw failure.notThisVault();
    return { key, shown };
  }
  /** To the Safe Address, at any time until it has left: the Recovery Phrase only (K WaitingPeriod.cancel). */
  cancel(coin, recoveryKey, { feeRate = 0 } = {}) {
    const own = this.own(recoveryKey);
    return this.spendHold(coin, { tag: T.cancel, args: pushed(own.shown), key: own.key, to: this.safe, feeRate, cap: VAULT_MAX_EXIT_FEE_SOMPI });
  }
  /** Put Back in Vault, at any time until it has left: the account's words. Straight to `target`, a later rule of the same vault
   *  (the one it's on now: owner, 2026-12-21), where everything waits again. `chain` is the vault's, for the path (K
   *  WaitingPeriod.back). */
  back(coin, target, chain, root, { feeRate = 0 } = {}) {
    if (!target) throw failure.lastAddress();
    // another vault's chain, or a target not on it, isn't "the last address" (K audit 2026-12-21 L-Vaults)
    if (!target.vault.equals(this.vault) || !chain[target.index] || !bytesEqual(chain[target.index].lockingScript, target.lockingScript)) throw failure.notThisVault();
    if (!(target.index > this.index)) throw failure.lastAddress();
    const path = VaultAhead.of(chain, this.index).path(target.index), climbed = VaultAhead.climb(target.lockingScript, target.index, path);
    // what the contract will work out, checked here first
    if (!climbed || !bytesEqual(climbed, this.ahead)) throw failure.notThisVault();
    // its ten hashes run past what one signature operation's worth of script units covers (Kaspa's engine)
    return this.spendHold(coin, { tag: T.back, args: concat(pushedSmall(target.index), pushed(path)), key: this.spendKey(root), to: target.lockingScript, feeRate, sigOps: 2 });
  }
  /** Everything one spend can carry from this rule to the Safe Address, at any time: the recovery key only (K WaitingPeriod.recover). */
  recover(all, recoveryKey, { feeRate = 0 } = {}) {
    const own = this.own(recoveryKey), coins = usableVaultCoins(all), total = sumOf(coins);
    return buildContractSpend({
      coins, redeem: this.redeem, lockingScript: this.lockingScript, args: pushed(own.shown), tag: unhex(T.recover), sigOps: 1, key: own.key,
      outputs: (least) => { const fee = vaultPriced(least, feeRate, { moving: total }); return fee < total ? [{ value: total - fee, script: this.safe }] : null; },
    });
  }
  /** Everything one spend can carry from this rule to the Trusted Address, at once: the rule's own key, from the words
   *  (K WaitingPeriod.escape; a lost Recovery Phrase). */
  escape(all, root, { feeRate = 0 } = {}) {
    const coins = usableVaultCoins(all), total = sumOf(coins);
    return buildContractSpend({
      coins, redeem: this.redeem, lockingScript: this.lockingScript, args: pushed(this.trustedSecret), tag: unhex(T.escape), sigOps: 1, key: this.spendKey(root),
      outputs: (least) => { const fee = vaultPriced(least, feeRate, { moving: total, cap: vaultMaxEscapeFeeSompi(total) }); return fee < total ? [{ value: total - fee, script: this.trusted }] : null; },
    });
  }
  /** A withdrawal on hold to the Trusted Address instead, before it leaves: the key of the rule that started it (K WaitingPeriod.escapeHold). */
  escapeHold(coin, root, { feeRate = 0 } = {}) {
    return this.spendHold(coin, { tag: T.escape, args: pushed(this.trustedSecret), key: this.spendKey(root), to: this.trusted, feeRate, cap: vaultMaxEscapeFeeSompi(coin.amountSompi) });
  }
}

// MARK: - The chain (K WaitingPeriod.chain)

/** The chain of one vault, from its last rule back, yielding now and then so a worker can stay responsive. `recoveryKey`
 *  and `safeKey` are the phrase's public ones (x-only); every rule has its own of each. Returns `[]` when anything is off. */
export function* timedVaultChainSteps({ root, vault, recoveryKey, safeKey, trusted, length = VAULT_CHAIN_LENGTH, network = DEFAULT_VAULT_NETWORK }) {
  isMainnet(network);
  vault = vaultIdOf(vault);
  if (recoveryKey?.length !== 32 || safeKey?.length !== 32 || !trusted?.length) return [];
  const rules = [];
  let next = null;
  // what each rule's holds may put back into: the rules after it, so a rule's leaf goes in once it's made
  const ahead = new VaultAhead();
  for (let index = length - 1; index >= 0; index -= 1) {
    const place = { vault, index };
    const owner = vaultPublicKey(vaultSpendKey(root, vault, index, network)), recovery = placePublicKey(recoveryKey, PHRASE_KEYS.recovery, place, network);
    const safe = safeScriptAt(safeKey, place, trusted, root, network);
    if (!owner || !recovery || !safe) return [];
    const rule = new TimedVaultRule({ vault, index, owner, recoveryHash: blake2b256(recovery), safe, next: next ?? safe, ahead: ahead.root, trusted, trustedSecret: trustedSecret(root, place, network), network });
    rules.push(rule);
    next = rule.lockingScript;
    ahead.set(index, rule.lockingScript);
    if (index % 8 === 0) yield index;
  }
  return rules.reverse();
}
/** The whole chain at once (K WaitingPeriod.chain). */
export function timedVaultChain(options) {
  const steps = timedVaultChainSteps(options);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

// MARK: - The Safe Address's spends (K WaitingPeriod.escapeSafe, spendSafe)

/** Up to eight of one Safe Address's coins to the Trusted Address: the account's escape key. `safeKey`: the phrase's public one. */
export function escapeSafe({ coins: all, place, safeKey: base, trusted, root, feeRate = 0, network = DEFAULT_VAULT_NETWORK }) {
  const escapeKey = safeEscapeKey(root, place, network), escape = vaultPublicKey(escapeKey), safeKey = placePublicKey(base, PHRASE_KEYS.safe, place, network);
  if (!escape || !safeKey) throw failure.invalidAddress();
  const secret = trustedSecret(root, place, network), redeem = safeRedeem({ safeKey, escapeKey: escape, trustedHash: trustedHash(trusted, secret) });
  const coins = usableVaultCoins(all), total = sumOf(coins);
  return buildContractSpend({
    coins, redeem, lockingScript: p2shScript(redeem), args: pushed(secret), tag: unhex(T.escape), sigOps: 1, key: escapeKey,
    outputs: (least) => { const fee = vaultPriced(least, feeRate, { moving: total, cap: vaultMaxEscapeFeeSompi(total) }); return fee < total ? [{ value: total - fee, script: trusted }] : null; },
  });
}
/** Up to eight of one Safe Address's coins anywhere (`to`: an address or a script): the Recovery Phrase's Safe Address key
 *  (`safePrivateKey`, the phrase's own). */
export function spendSafe({ coins: all, place, to, safePrivateKey: base, trusted, root, feeRate = 0, network = DEFAULT_VAULT_NETWORK }) {
  const destination = typeof to === "string" ? scriptOf(to) : to;
  const key = placePrivateKey(base, PHRASE_KEYS.safe, place, network), safeKey = key && vaultPublicKey(key), escape = vaultPublicKey(safeEscapeKey(root, place, network));
  if (!safeKey || !escape) throw failure.invalidAddress();
  const secret = trustedSecret(root, place, network), redeem = safeRedeem({ safeKey, escapeKey: escape, trustedHash: trustedHash(trusted, secret) });
  const coins = usableVaultCoins(all), total = sumOf(coins);
  return buildContractSpend({
    coins, redeem, lockingScript: p2shScript(redeem), tag: unhex(T.safeSpend), sigOps: 1, key,
    outputs: (least) => { const fee = vaultPriced(least, feeRate, { moving: total, cap: VAULT_MAX_FEE_SOMPI }); return fee < total ? [{ value: total - fee, script: destination }] : null; },
  });
}

// MARK: - Reading (K WaitingPeriod.recipient, proof, move)

const bytesOf = (data) => (typeof data === "string" ? unhex(data) : data);

/** Who a start was for, as its payload (bytes or hex) says it; null when it isn't one (K WaitingPeriod.recipient). */
export function timedVaultRecipient(payload, hrp = undefined) {
  try {
    const bytes = bytesOf(payload);
    if (bytes.length < PAYLOAD_PREFIX.length || !bytesEqual(bytes.slice(0, PAYLOAD_PREFIX.length), PAYLOAD_PREFIX)) return null;
    const script = bytes.slice(PAYLOAD_PREFIX.length);
    if (script.length <= 2 || script[0] !== 0 || script[1] !== 0) return null;
    return addressFromScriptPublicKey(script.slice(2), hrp)?.toLowerCase() ?? null;
  } catch { return null; }
}

/** What a transaction's id is the hash of, its payload last (K KasiaTransactionBuilder.transactionIdPreimage). `model`: as
 *  buildContractSpend makes it (`{ version, inputs: [{ txid, index, sequence }], outputs: [{ amount, scriptVersion, script }],
 *  lockTime, subnetworkId, gas, payload }`). */
export function transactionIdPreimage(model) {
  const parts = [];
  const le = (value, bytes) => { const out = new Uint8Array(bytes); let rest = BigInt(value); for (let i = 0; i < bytes; i += 1) { out[i] = Number(rest & 0xffn); rest >>= 8n; } return out; };
  const varBytes = (data) => concat(le(data.length, 8), data);
  const pad = (data, length) => (data.length >= length ? data.slice(0, length) : concat(new Uint8Array(length - data.length), data));
  parts.push(le(model.version, 2), le(model.inputs.length, 8));
  for (const input of model.inputs) parts.push(pad(bytesOf(input.txid), 32), le(input.index, 4), varBytes(new Uint8Array(0)), le(input.sequence, 8));
  parts.push(le(model.outputs.length, 8));
  for (const output of model.outputs) {
    parts.push(le(output.amount, 8), le(output.scriptVersion || 0, 2), varBytes(output.script));
    if (model.version >= 1) parts.push(Uint8Array.of(0)); // no covenant
  }
  const subnetwork = bytesOf(model.subnetworkId);
  parts.push(le(model.lockTime, 8), subnetwork.length >= 20 ? subnetwork.slice(0, 20) : concat(subnetwork, new Uint8Array(20 - subnetwork.length)), le(model.gas, 8), varBytes(bytesOf(model.payload)));
  return concat(...parts);
}
/** What shows the hold's contract who a start was for: that transaction as its id hashes it, up to its payload's end before
 *  who it's for. Kept with the hold; null when the transaction isn't a start (K WaitingPeriod.proof). */
export function timedVaultProof(model) {
  const payload = bytesOf(model.payload);
  if (Number(model.version) !== 0 || payload.length <= PAYLOAD_PREFIX.length || !bytesEqual(payload.slice(0, PAYLOAD_PREFIX.length), PAYLOAD_PREFIX)) return null;
  const preimage = transactionIdPreimage(model);
  return preimage.slice(0, preimage.length - payload.length);
}

const startsWith = (data, start) => data.length >= start.length && bytesEqual(data.slice(0, start.length), start);
const endsWith = (data, end) => data.length >= end.length && bytesEqual(data.slice(data.length - end.length), end);
/** What a spend of one of these scripts did (a TX_KINDS name: waitingHeld, waitingAdded, waitingSent, waitingCancelled,
 *  waitingEscaped, waitingBack), by its tag; null when it isn't one of them (K WaitingPeriod.move(redeem:tag:payloadHex:)).
 *  `redeem` and `tag`: bytes or hex. */
export function timedVaultMove(redeem, tag, payloadHex = "") {
  let script, entry;
  try { script = bytesOf(redeem); entry = typeof tag === "string" ? tag.toLowerCase() : hex(tag); } catch { return null; }
  if (startsWith(script, PIECES.safeStart) && endsWith(script, PIECES.safeEnd)) return entry === T.escape ? "waitingEscaped" : null;
  if (startsWith(script, PIECES.ruleStart) && endsWith(script, PIECES.ruleEnd)) {
    if (entry === T.recover) return "waitingCancelled";
    if (entry === T.escape) return "waitingEscaped";
    if (entry !== T.start) return null;
    return String(payloadHex || "").toLowerCase().startsWith(hex(PAYLOAD_PREFIX)) ? "waitingHeld" : "waitingAdded";
  }
  if (!startsWith(script, PIECES.holdStart) || !endsWith(script, PIECES.holdEnd)) return null;
  if (entry === T.send || entry === T.hurry) return "waitingSent";
  if (entry === T.cancel) return "waitingCancelled";
  if (entry === T.escape) return "waitingEscaped";
  if (entry === T.back) return "waitingBack";
  return null;
}

// MARK: - The Recovery Phrase (K VaultRecovery)

/** A key of the phrase (no passphrase): m/44'/111111'/0'/0/0 signs cancels, sweeps and Speed Up; m/22'/111111'/0'/0/0 is the
 *  Safe Address's. Null when the words aren't a valid phrase. `kaspa`: the loaded Rusty Kaspa SDK (K VaultRecovery.privateKey). */
export function vaultRecoveryPrivateKey(kaspa, words, which) {
  if (which !== PHRASE_KEYS.recovery && which !== PHRASE_KEYS.safe) throw new Error(`Not a phrase key: ${which}`);
  const list = Array.isArray(words) ? words : String(words || "").split(/\s+/);
  const phrase = list.map((word) => String(word).trim().toLowerCase()).filter(Boolean).join(" ");
  let mnemonic, master, derived;
  try {
    if (typeof kaspa.Mnemonic.validate === "function" && !kaspa.Mnemonic.validate(phrase)) return null;
    mnemonic = new kaspa.Mnemonic(phrase.normalize("NFKD"));
    master = new kaspa.XPrv(mnemonic.toSeed(""));
    derived = master.derivePath(`m/${which === PHRASE_KEYS.recovery ? 44 : 22}'/111111'/0'/0/0`);
    return unhex(derived.toPrivateKey().toString());
  } catch { return null; } finally { for (const made of [derived, master, mnemonic]) { try { made?.free?.(); } catch { /* freed */ } } }
}
/** The two public keys (x-only) a phrase gives, `{ recovery, safe }`, or null (K VaultRecovery.publicKeys). */
export function vaultRecoveryPublicKeys(kaspa, words) {
  const recovery = vaultRecoveryPrivateKey(kaspa, words, PHRASE_KEYS.recovery), safe = vaultRecoveryPrivateKey(kaspa, words, PHRASE_KEYS.safe);
  try { return recovery && safe ? { recovery: vaultPublicKey(recovery), safe: vaultPublicKey(safe) } : null; } finally { recovery?.fill(0); safe?.fill(0); }
}
/** The words typed for this vault: its recovery key, or null when they're another phrase's (K VaultRecovery.recoveryKey). */
export function vaultRecoveryKey(kaspa, words, keys) {
  const key = vaultRecoveryPrivateKey(kaspa, words, PHRASE_KEYS.recovery), shown = key && vaultPublicKey(key);
  return shown && bytesEqual(shown, keys.recovery) ? key : null;
}
/** The words typed for this vault: the Safe Address's key, or null when they're another phrase's (K VaultRecovery.safeKey). */
export function vaultSafeKey(kaspa, words, keys) {
  const key = vaultRecoveryPrivateKey(kaspa, words, PHRASE_KEYS.safe), shown = key && vaultPublicKey(key);
  return shown && bytesEqual(shown, keys.safe) ? key : null;
}
/** A setup as K keeps it: recovery (32) + safe (32) + the Trusted Address's script, hex (K VaultRecovery.setKeys). */
export const encodeVaultSetup = ({ recovery, safe, trusted }) => hex(concat(recovery, safe, trusted));
/** And back; null when it isn't one (K VaultRecovery.parse). */
export function parseVaultSetup(saved) {
  try { const data = unhex(String(saved)); return data.length > 64 ? { recovery: data.slice(0, 32), safe: data.slice(32, 64), trusted: data.slice(64) } : null; } catch { return null; }
}
