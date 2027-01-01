// Inheritance Vaults' manager (K 5.6 InheritanceManager.swift, owner 2026-12-16; Wallet > Covenants, testnet first):
// Kaspa kept until a date, which Check In moves on, and which goes to the Trusted Address if nobody does. End Early sends it
// to the Reset Address, the only other place. The contracts, keys and amounts are engine/inheritance-vault.js; this keeps
// each account's vaults in storage, reads the node, works out every action as a plan its Review shows (K VaultPlan), and
// sends exactly that (K VaultRun).
//
// No server and no history has any part in finding anything: the owner's K finds everything from the account's words, and
// the one it's left to from the Trusted Address alone, both in any full node's UTXO set. The REST history is only shown.
//
// Wiring (a few lines in the app):
//
//   const inheritance = createInheritanceVaults({
//     engine,                                  // the KaspaEngine (getUtxosWithCovenants, getMempoolEntry, getFeeEstimate,
//                                              // currentDagPoint, currentVirtualDaaScore, withRpc, connect, kaspa)
//     account: () => engine.address || null,   // the Chatting Address of the account signed in
//     signer: () => ({ mnemonic, passphrase, passphraseForm }) | null,   // the account's words (or root: () => Uint8Array)
//     freshQuantumAddress: async () => ({ address, index }),   // a fresh quantum-resistant spending address, reserved
//     payers: async () => [{ index, address, balanceSompi, label }],    // the account's own addresses that can pay, never
//                                              // the Chatting Address (K backupPayers)
//     payFrom: async ({ index, address, to, amountSompi, extraFeeSompi, expectedFeeSompi }) => txId,   // an ordinary send
//     estimatePayFee: async ({ index, to, amountSompi }) => sompi,     // optional: what that send pays the network at least
//     notify: ({ id, title, body, targetKind, targetId }) => {},       // the bell, and a desktop notification
//     toast: (text) => {}, log: (text) => {},
//     network: "testnet" | "mainnet",
//     // optional:
//     history: (address, most) => ({ transactions, complete }),   // REST history (app's fetchAddressHistoryResult)
//     everUsed: (addresses) => { used: Set } | null,             // the ones ever used, remembered (ui/addresses-ever-used.js)
//     ownAddresses: async () => [address],     // every address something could be left on: spending, Cold Storage, multisig
//     isOwnAddress: (address) => boolean,      // one of this account's hot addresses (never a Trusted Address)
//     ownAddressLabel: (address) => string | null,
//     isTimedVaultAddress: (address) => boolean, isGone: (address) => boolean,   // the Timed Vaults' own answers
//     isExpected: async (isPlace) => boolean,  // a Timed Vault withdrawal on its way to one of these addresses
//     isActing: () => boolean,                 // a Timed Vault action is going out
//     markOwn: (txId) => {},                   // K's own transaction: no Received notice for it
//     notificationsEnabled: () => boolean, isActive: () => boolean,
//     submit: async (built, label) => txId,    // tests only: in place of the node
//   }, { storage: localStorage, now: () => Date.now(), sleep: (ms) => Promise });
//
// Returns { run, refresh, lookAgain, subscribe, reload, reset, vaults, left, addresses, refusal, depositNote,
// isVaultAddress, hasEnded, totalSompi, needsLook, readyCount, balance, standing, ..., planCheckIn, planEnd, planClaim,
// planCreate, planDelete, planReset, planRepair, runPlan, lookUp, stopFollowing, scanForPast, readHistory, ... } (the
// object at the end of this file). `inheritanceHasSavedVaults(storage, address)` and `removeInheritanceData(storage,
// address)` are for Delete Account. Words: `INHERITANCE_TEXT`, `INHERITANCE_FAILURES`, `inheritanceText`.
import {
  Inheritance, InheritanceClock, InheritanceID, InheritanceSeal, inheritanceStanding, inheritanceOwnerKey, inheritanceBackupKey,
  INHERITANCE_SPECK_SOMPI, INHERITANCE_MAX_COINS, INHERITANCE_DATA_COINS, INHERITANCE_GENERATIONS, INHERITANCE_RESET_FUNDS,
  inheritanceResetItem, inheritanceTrustedItem, inheritanceFirstSetup, inheritanceDataKey, inheritanceKeyPlace, inheritanceFund, inheritanceDataPlaces,
  encodeInheritanceData, readInheritanceData, isInheritanceDataAmount, inheritanceBeaconAddress, inheritanceBeaconAmounts, inheritanceBeaconSeals,
  inheritanceBeaconOwn, inheritanceBeaconMissing, takeInheritanceBeacon, INHERITANCE_BEACON_EACH, inheritanceMarkerAddress, inheritanceMarkerAmount,
  inheritanceMarkerIds, takeInheritanceMarker, INHERITANCE_LEAST_TO_TELL, inheritanceDepositDay, inheritanceMostSompi, inheritanceHasEnded,
  inheritanceRefusal, inheritanceHistoryMove, inheritanceMove, pricedFee, INHERITANCE_REFUSALS,
} from "../engine/inheritance-vault.js";
import { covenantRoot, ContractSpendError } from "../engine/contract-spend.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { computeSighash, restModelTxIdHex, scriptPublicKeyFromAddress } from "../engine/payment-signatures.js";
import { concat, hex, unhex, pushData, maxFeerate } from "../engine/kachat-names/codec.js";
import { addressFromScriptPublicKey } from "../engine/kachat-names/registry-state.js";
import { submitConfirmingAcceptance, SEND_OUTCOME_UNKNOWN, SEND_OUTCOME_UNKNOWN_MESSAGE } from "../engine/transactions.js";
import { isValidKaspaAddress, KAS_UNIT } from "../engine/network.js";
import { kDateText } from "./date-text.js";
import { delayToNextBeat, beatIntervalMs } from "./foreground-beat.js";

// MARK: - Words (K's, English)

const big = (value) => { try { return BigInt(value ?? 0); } catch { return 0n; } };
const sum = (values) => values.reduce((total, value) => total + big(value), 0n);
const lower = (value) => String(value ?? "").trim().toLowerCase();
const hexOf = (bytes) => (bytes ? hex(bytes) : "");
const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

/** "1.5 KAS", as K's WaitingPeriodText.amount. */
export function inheritanceAmount(sompi) {
  const value = big(sompi), whole = value / 100_000_000n, part = (value % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${part ? `.${part}` : ""} ${KAS_UNIT}`;
}
const counted = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;
const capital = (text) => text.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
const dateText = (ms, options) => kDateText(ms, options, "en-US");

/** A limit and a date (K InheritanceText). */
export const inheritanceText = {
  /** "1 Year, 6 Months". */
  length(months) {
    if (months === InheritanceID.testDay) return "1 Day";
    if (months === InheritanceID.testMinutes) return "5 Minutes";
    const years = Math.floor(months / 12), rest = months % 12;
    return capital([years ? counted(years, "year") : "", rest ? counted(rest, "month") : ""].filter(Boolean).join(", ") || "0 months");
  },
  title: (id) => inheritanceText.length(id.months),
  /** The moment a day begins for the contract, which is when it ends (00:00 UTC), by this computer's clock. */
  day(day, clock) {
    if (clock !== InheritanceClock.days) return inheritanceText.moment(clock.date(day));
    return dateText(clock.date(day), { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  },
  moment: (ms) => dateText(ms, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
  /** Why there's nothing to check in: it has its whole limit, until the day changes. */
  nextCheckIn: (clock, at = Date.now()) => `This vault already has its full limit. You can check in from ${inheritanceText.moment(clock.claimable(clock.now(at) + 1))}.`,
  /** "1 year, 5 months"; null once it's over. */
  left: (day, clock, at = Date.now()) => span(at, clock.date(day), clock),
  /** How long until the network has it over; null once it does. */
  wait: (day, clock, at = Date.now()) => (clock.isOver(day, at) ? null : span(at, clock.claimable(day), InheritanceClock.minutes)),
};
/** At most two units, as K's DateComponentsFormatter: years and months far off, months and days, then hours. */
function span(at, until, clock) {
  const gap = until - at;
  if (gap <= 0) return null;
  if (gap > 60 * DAY || gap > DAY) {
    const from = new Date(at), to = new Date(until);
    let months = (to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth();
    const stepped = (count) => { const date = new Date(at); date.setMonth(date.getMonth() + count); return date.getTime(); };
    if (stepped(months) > until) months -= 1;
    const days = Math.floor((until - stepped(months)) / DAY);
    if (gap > 60 * DAY) return [months >= 12 ? counted(Math.floor(months / 12), "year") : "", months % 12 ? counted(months % 12, "month") : ""].filter(Boolean).join(", ") || counted(days, "day");
    return [months ? counted(months, "month") : "", days ? counted(days, "day") : ""].filter(Boolean).join(", ") || counted(Math.floor(gap / HOUR), "hour");
  }
  if (clock === InheritanceClock.days) return counted(Math.floor(gap / HOUR), "hour");
  if (gap > HOUR) return [counted(Math.floor(gap / HOUR), "hour"), Math.floor((gap % HOUR) / MINUTE) ? counted(Math.floor((gap % HOUR) / MINUTE), "minute") : ""].filter(Boolean).join(", ");
  return [Math.floor(gap / MINUTE) ? counted(Math.floor(gap / MINUTE), "minute") : "", counted(Math.floor((gap % MINUTE) / 1000), "second")].filter(Boolean).join(", ");
}

/** What K says when something can't be done (K InheritanceManager.Failure, LeftFailure, and the Timed Vaults' it uses). */
export const INHERITANCE_FAILURES = Object.freeze({
  backingUp: "This vault's backup is still on its way to the network. Receive opens by itself once it's there.",
  notBackedUp: "Part of your vaults' backup isn't on chain, so your account's words alone wouldn't bring them all back.",
  ended: INHERITANCE_REFUSALS.ended,
  deletedVault: INHERITANCE_REFUSALS.deletedVault,
  sameAddress: "The Trusted Address and the Reset Address can't be the same. End Early would send everything to the person you're leaving it to.",
  vaultAddress: "That address belongs to one of your vaults. Pick an address outside them.",
  nothing: "There's no Kaspa here to move.",
  notOver: "This can't be claimed yet.",
  holdsKaspa: "This vault still holds Kaspa. End it early first.",
  noNode: "No Kaspa node answered. Try again in a moment.",
  tooMany: "You have as many vaults as K can keep. Delete an empty one first.",
  // K's says "phone" and iPhone Settings
  clock: "Your computer's clock is more than an hour off from the Kaspa network's. Set it to update automatically, then try again.",
  givenUp: "K gave up on this try and is sending its Kaspa back to you. Try again to start over.",
  returning: "Your vault backup is already on its way back to you.",
  unsure: "This vault held Kaspa when K last saw it, and K can't see where it went. Try again in an hour.",
  notAnAddress: "That isn't a Kaspa address.",
  own: "That's the Trusted Address of your own vault.",
  nothingLeft: "No inheritance vault with Kaspa in it is left to this address.",
  ownAccount: "That's one of this account's addresses. Pick one this account's words can't reach, like your KasSigner's.",
  signedOut: "Sign in again to do this.",
  expected: "A withdrawal from a Timed Vault is on its way to this vault. Wait until it arrives, or cancel it first.",
  foundEarlier: "K just found your earlier vaults on the Kaspa network. Close this to see them.",
  notEnough: "That address doesn't hold enough. Pick another, or add Kaspa to it.",
  stillWaiting: "The network is busy, and your payment isn't in yet. It isn't lost: try again and K keeps waiting for it, with nothing more to pay.",
  comingSoon: "Inheritance Vaults are on Testnet only for now.",
});
export class InheritanceError extends Error {
  constructor(code, message = INHERITANCE_FAILURES[code]) { super(message); this.name = "InheritanceError"; this.code = code; this.userFacing = true; }
}
const fail = (code, message) => new InheritanceError(code, message);

/** Everything else the screens and notices say (K's own strings). */
export const INHERITANCE_TEXT = Object.freeze({
  readyTitle: "An Inheritance Is Ready",
  readyBody: (amount) => `${amount} was left to you and can be claimed now, in Wallet > Covenants > Inheritance Vaults.`,
  claimedTitle: "Your Inheritance Vault Was Claimed",
  claimedBody: (amount) => `${amount} went to its Trusted Address, because its limit passed without a check-in.`,
  remindTitle: "Check In to Your Inheritance Vault",
  remindBody: (amount, day) => `${amount} goes to your Trusted Address after ${day} unless you check in.`,
  endedTitle: "Your Inheritance Vault Has Ended",
  endedBody: (amount) => `${amount} can go to your Trusted Address now. Open K to check in and keep it.`,
  mayBeReadyTitle: "An Inheritance May Be Ready",
  mayBeReadyBody: "Open K to see whether it can be claimed.",
  depositNote: (day) => `What arrives here ends on ${day} unless you check in. Before that it can only go to your Reset Address.`,
  checkedIn: (day) => `You're checked in. It ends on ${day} now.`,
  scan: {
    nothing: "This account has no past vaults on the Kaspa network.",
    returning: "K found a vault backup that was never finished. Its Kaspa is coming back to you.",
    recentDay: "K found a vault backup that isn't finished, paid for a short while ago. If you're not making it on another phone, scan again tomorrow and its Kaspa comes back.",
  },
});

// MARK: - Coins and transactions

const coinName = (coin) => `${lower(coin.transactionId)}:${Number(coin.index)}`;
/** A node's coin (engine getUtxosWithCovenants) as the contracts take it. */
const coinOf = (utxo) => ({
  transactionId: lower(utxo.outpoint?.transactionId ?? utxo.transactionId), index: Number(utxo.outpoint?.index ?? utxo.index ?? 0),
  amountSompi: big(utxo.amount ?? utxo.amountSompi), blockDaaScore: big(utxo.blockDaaScore), script: lower(utxo.scriptPublicKey ?? utxo.script ?? ""),
  isPlain: !(utxo.covenantId ?? null),
});
const byScore = (a, b) => (a.blockDaaScore < b.blockDaaScore ? -1 : a.blockDaaScore > b.blockDaaScore ? 1 : 0);

const harmonic = (values) => values.reduce((total, value) => total + 1_000_000_000_000n / value, 0n);
/** KIP-9, as engine/contract-spend.js. */
function fitsStorageMass(inputs, outputs) {
  if (!outputs.every((value) => value > 0n)) return false;
  const relaxed = outputs.length === 1 || inputs.length === 1 || (outputs.length === 2 && inputs.length === 2);
  const spent = relaxed ? harmonic(inputs) : BigInt(inputs.length) * (1_000_000_000_000n / (sum(inputs) / BigInt(inputs.length)));
  return harmonic(outputs) - spent <= 100_000n;
}
const storageMass = (inputs, outputs) => { const mass = harmonic(outputs) - harmonic(inputs); return mass > 0n ? mass : 0n; };
function minimumFee(inputs, scriptLength, outputs, sigOps) {
  const bytes = 2 + 8 + inputs * (36 + 8 + scriptLength + 8) + 8 + outputs.reduce((total, output) => total + 18 + output.script.length, 0) + 8 + 20 + 8 + 32 + 8;
  const compute = bytes + outputs.reduce((total, output) => total + (2 + output.script.length) * 10, 0) + inputs * sigOps * 1000;
  return BigInt(Math.max(compute, bytes * 2)) * 100n;
}

/**
 * Coins each under its own script (K buildContractSpend's `coins pieces` form): `pieces` `[{ coin, redeem, lockingScript }]`.
 * An empty `tag` is a key behind its hash (KIP-22), not a contract. `outputs(fee)` answers `[{ value, script }]` or null.
 * The answer is what `submitBuilt` sends: `{ model, scripts, coins, lockingScripts, fee, txId }`.
 */
export function buildPieces({ pieces, args = new Uint8Array(0), tag = new Uint8Array(0), sigOps = 1, lockTime = 0n, key = null, outputs }) {
  if (!pieces.length) throw new ContractSpendError("No coins to spend");
  const entry = tag.length ? concat([tag.length], tag) : new Uint8Array(0);
  const tails = pieces.map((piece) => concat(entry, pushData(piece.redeem)));
  const free = outputs(0n);
  const tooSmall = () => new ContractSpendError("Amount is too small to cover the network fee");
  if (!free) throw tooSmall();
  const fee = minimumFee(pieces.length, args.length + (key ? 66 : 0) + Math.max(...tails.map((tail) => tail.length)), free, sigOps);
  const paid = outputs(fee), amounts = pieces.map((piece) => big(piece.coin.amountSompi));
  if (!paid || !fitsStorageMass(amounts, paid.map((output) => output.value))) throw tooSmall();
  const model = {
    version: 0, lockTime: BigInt(lockTime), gas: 0n, payload: new Uint8Array(0), subnetworkId: new Uint8Array(20),
    inputs: pieces.map((piece) => ({ txid: unhex(piece.coin.transactionId), index: Number(piece.coin.index), sequence: 0n, sigOpCount: sigOps })),
    outputs: paid.map((output) => ({ amount: output.value, scriptVersion: 0, script: output.script, covenant: null })),
  };
  const scripts = pieces.map((piece, index) => {
    if (!key) return concat(args, tails[index]);
    const signature = schnorr.sign(computeSighash(model, index, piece.lockingScript, amounts[index]), key);
    return concat(args, [0x41], signature, [0x01], tails[index]);
  });
  return { model, scripts, coins: pieces.map((piece) => piece.coin), lockingScripts: pieces.map((piece) => piece.lockingScript), fee: sum(amounts) - sum(paid.map((output) => output.value)), txId: restModelTxIdHex(model) };
}

/** Sends one spend of K's scripts, each input with its own locking script (a vault's change with the day; the engine's
 *  `submitContractSpend` takes one for all). The id worked out here must be the SDK's own, or nothing goes out. */
export async function submitBuilt(engine, built, { label }) {
  const script = (bytes) => new engine.kaspa.ScriptPublicKey(0, hex(bytes));
  const locking = (index) => built.lockingScripts?.[index] ?? built.lockingScript;
  const tx = new engine.kaspa.Transaction({
    version: 0,
    inputs: built.model.inputs.map((input, i) => {
      const outpoint = { transactionId: built.coins[i].transactionId, index: input.index };
      return {
        previousOutpoint: outpoint, signatureScript: hex(built.scripts[i]), sequence: input.sequence, sigOpCount: input.sigOpCount,
        utxo: { address: undefined, outpoint, amount: big(built.coins[i].amountSompi), scriptPublicKey: script(locking(i)), blockDaaScore: 0n, isCoinbase: false },
      };
    }),
    outputs: built.model.outputs.map((output) => ({ value: output.amount, scriptPublicKey: script(output.script) })),
    lockTime: built.model.lockTime, subnetworkId: "00".repeat(20), gas: 0n, payload: hex(built.model.payload),
  });
  tx.finalize();
  if (lower(tx.id) !== built.txId) throw new ContractSpendError("This transaction couldn't be put together as planned, so it wasn't sent.");
  await engine.connect();
  const txid = await submitConfirmingAcceptance({
    withRpc: engine.withRpc.bind(engine), submit: (rpc, { allowOrphan = false } = {}) => rpc.submitTransaction({ transaction: tx, allowOrphan }),
    txid: built.txId, spends: built.coins.map((coin) => `${coin.transactionId}:${coin.index}`), escalateOrphan: false, label,
    log: typeof engine.log === "function" ? engine.log : () => {}, marksUnknownOutcome: false,
  });
  return lower(txid || built.txId);
}

/** One payment of the backup (K VaultPayment): coins of exact amounts, paid from a temporary KIP-22 address. */
const USUAL_FEE = 300_000n, MOST_FEE = 10_000_000n;
function payment(outputs, sent = () => {}) { return { outputs, sent, sompi: sum(outputs.map((output) => output.amount)) }; }
/** Its transaction from `utxos` of the temporary address `fund` (`{ address, key, redeem }`); change back there when it
 *  can be a coin of its own. `planned`: the fee worked out before (0n: the least). */
function paymentTx(pay, fund, utxos, planned = 0n) {
  const fundScript = scriptPublicKeyFromAddress(fund.address), paid = pay.outputs.map((output) => {
    const script = scriptPublicKeyFromAddress(output.address);
    if (!script) throw fail("notAnAddress");
    return { value: big(output.amount), script };
  });
  const coins = [];
  for (const coin of [...utxos].sort((a, b) => (b.amountSompi > a.amountSompi ? 1 : -1))) {
    if (sum(coins.map((c) => c.amountSompi)) < pay.sompi + (planned > 2_000_000n ? planned : 2_000_000n)) coins.push(coin);
  }
  const total = sum(coins.map((coin) => coin.amountSompi));
  return buildPieces({
    pieces: coins.map((coin) => ({ coin, redeem: fund.redeem, lockingScript: fundScript })), key: fund.key,
    outputs: (least) => {
      if (total < pay.sompi + least) return null;
      const wanted = planned > least ? planned : least, room = total - pay.sompi;
      const fee = least === 0n ? 0n : wanted < room ? wanted : room;
      const rest = total - pay.sompi - fee;
      const keeps = rest >= 20_000_000n && fitsStorageMass(coins.map((coin) => coin.amountSompi), [...paid.map((output) => output.value), rest]);
      return keeps ? [...paid, { value: rest, script: fundScript }] : paid;
    },
  });
}
/** What it pays at the network's rate, worked out on a coin with plenty on it (K VaultPayment.fee). */
function paymentFee(pay, fund, rate) {
  const trial = { transactionId: "00".repeat(32), index: 0, amountSompi: 10_000_000_000n };
  const made = paymentTx(pay, fund, [trial]);
  const storage = storageMass([trial.amountSompi], made.model.outputs.map((output) => output.amount));
  const cap = MOST_FEE * BigInt(pay.outputs.length);
  return pricedFee(made.fee, rate, 10n ** 18n, made.fee > cap ? made.fee : cap, storage);
}
/** Coins on one of K's own KIP-22 addresses back to `home`, all of them less the fee. */
function returnTx(coins, place, home) {
  const to = scriptPublicKeyFromAddress(home), from = scriptPublicKeyFromAddress(place.address), total = sum(coins.map((coin) => coin.amountSompi));
  if (!to || !from) throw fail("notAnAddress");
  return buildPieces({ pieces: coins.map((coin) => ({ coin, redeem: place.redeem, lockingScript: from })), key: place.key, outputs: (fee) => (total > fee ? [{ value: total - fee, script: to }] : null) });
}

// MARK: - A plan, and its run (K VaultPlan, VaultRun)

/** What a vault action puts on chain, worked out before anything goes: its Review shows who pays what to whom, and a swipe
 *  sends exactly these, one after another. `to`, `from`: `{ name, address, icon, detail }`. Steps: `{ group, send() }`. */
export function makePlan({ headline, note = "", to }) {
  return {
    headline, note, to, from: [], sompi: 0n, fee: 0n, groups: [], steps: [], through: null, isChained: false, leavesYou: false, fromCanChange: false,
    recheck: null, onFirst: null, afterFirst: null, onEnd: null, madeInheritance: null,
    add(built) { this.sompi += big(built.model.outputs[0]?.amount); this.fee += big(built.fee); },
  };
}
const errorText = (error) => (error?.code === SEND_OUTCOME_UNKNOWN ? SEND_OUTCOME_UNKNOWN_MESSAGE : String(error?.message || error || "Something went wrong. Please try again."));

// MARK: - Storage

const storageKey = (account) => `kachat_inheritance_v4_${lower(account)}`;
const emptySaved = () => ({
  setups: {}, generation: 0, vaults: [], trusted: {}, unfinished: {}, used: [], days: {}, owedVaults: [], owedFunds: [], owedSetups: [], tried: {}, left: [], watched: [],
  moves: [], goneAt: {}, holding: {}, emptySince: {}, untold: [], gone: [], told: [], fundsLooked: false, markerSeen: [], sentAt: {}, fundings: {}, takeOut: null, reminders: [],
});
function readSaved(raw) {
  const out = emptySaved(), object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}), list = (value) => (Array.isArray(value) ? value : []);
  if (!raw || typeof raw !== "object") return out;
  for (const key of ["setups", "trusted", "unfinished", "days", "tried", "goneAt", "holding", "emptySince", "sentAt", "fundings"]) out[key] = object(raw[key]);
  for (const key of ["vaults", "used", "owedVaults", "owedFunds", "owedSetups", "watched", "untold", "gone", "told", "markerSeen", "reminders"]) out[key] = list(raw[key]);
  out.generation = Number(raw.generation) || 0;
  out.left = list(raw.left).filter((left) => typeof left?.trusted === "string" && typeof left?.seal === "string").map((left) => ({ trusted: left.trusted, seal: left.seal, raw: Number(left.raw), days: list(left.days).map(Number) }));
  out.moves = list(raw.moves).map((move) => ({ ...move, sompi: big(move.sompi) }));
  out.fundsLooked = raw.fundsLooked === true;
  out.takeOut = typeof raw.takeOut === "string" ? raw.takeOut : null;
  return out;
}
const json = (value) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v));
/** Anything saved for an account that isn't signed in (Delete Account's warning). */
export function inheritanceHasSavedVaults(storage, address) {
  try { return (JSON.parse(storage.getItem(storageKey(address)) || "null")?.vaults || []).length > 0; } catch { return false; }
}
export function removeInheritanceData(storage, address) {
  for (const key of [storageKey(address), `${storageKey(address)}_unreadable`]) { try { storage.removeItem(key); } catch { /* blocked */ } }
}
const leftId = (left) => `${left.trusted}:${left.seal}:${left.raw}`;
const leftVault = (left) => new InheritanceID(left.raw);
function leftContract(left) {
  const id = leftVault(left), seal = unhex(left.seal), trusted = unhex(left.trusted);
  if (!seal || seal.length !== 24 || !trusted) return null;
  return new Inheritance({ seal, mark: id.mark, limitDays: id.limitDays, trusted, clock: id.clock });
}

// MARK: - The manager

export function createInheritanceVaults(deps, { storage = globalThis.localStorage, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const engine = deps.engine, network = deps.network === "mainnet" ? "mainnet" : "testnet";
  /** Testnet first (owner, 2026-12-16): on mainnet nothing is made, looked for, or followed. */
  const isComingSoon = network === "mainnet";
  const listeners = new Set();
  let account = null, saved = emptySaved(), rootCache = null;
  /** What each vault holds, by the day it ends (a Map day -> sompi); missing until read. */
  let held = new Map(), leftHeld = new Map();
  let needsBackup = false, missingSompi = 0n, hasLooked = false;
  let runningFor = null, runTask = null, loopOn = false, acting = false;
  let contracts = new Map(), everyDay = new Map(), seals = new Map(), tails = new Map();
  let scannedAt = new Map(), backupCheckedAt = 0, deletedSince = new Map(), forgotAt = 0, missingSince = null, untoldLookedAt = new Map(), checkingIn = new Map();
  let leftLookedAt = 0, leftOffset = 0, mergedAt = 0, fundsCheckedAt = 0, telling = new Set(), spentHere = new Set(), movedAt = new Map();
  let restoreLook = { next: 0, empties: 0, failures: 0 };
  const changed = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a screen already gone */ } } };
  const log = (text) => { try { deps.log?.(`[Inheritance] ${text}`); } catch { /* fine */ } };

  function clear() {
    saved = emptySaved(); rootCache = null; contracts = new Map(); everyDay = new Map(); seals = new Map(); tails = new Map(); held = new Map(); leftHeld = new Map();
    leftLookedAt = 0; leftOffset = 0; mergedAt = 0; fundsCheckedAt = 0; needsBackup = false; missingSompi = 0n; scannedAt = new Map(); backupCheckedAt = 0;
    deletedSince = new Map(); missingSince = null; untoldLookedAt = new Map(); checkingIn = new Map(); spentHere = new Set(); movedAt = new Map();
    restoreLook = { next: 0, empties: 0, failures: 0 }; hasLooked = false;
  }
  /** Another account is open, or none: nothing of the last one stays. */
  function load() {
    const current = deps.account() || null;
    if (current === account) return account;
    clear();
    account = current;
    if (account) {
      const text = (() => { try { return storage.getItem(storageKey(account)); } catch { return null; } })();
      try { saved = readSaved(JSON.parse(text || "null")); } catch {
        // one that can't be read is kept aside, never lost to the next save; the vaults are found again on chain
        try { storage.setItem(`${storageKey(account)}_unreadable`, text); } catch { /* full */ }
      }
    }
    changed();
    return account;
  }
  function save() {
    if (!account || deps.account() !== account) return;
    try { storage.setItem(storageKey(account), json(saved)); } catch (error) { log(`couldn't be saved: ${error?.message || error}`); }
    changed();
  }
  /** Saved in another tab. */
  function reload(key) {
    if (!account || key !== storageKey(account)) return;
    try { saved = readSaved(JSON.parse(storage.getItem(key) || "null")); } catch { return; }
    contracts = new Map(); changed();
  }
  const still = (owner) => owner != null && owner === account && deps.account() === owner;
  const signedOut = () => fail("signedOut");
  function root() {
    if (rootCache) return rootCache;
    const given = deps.root?.();
    if (given) return (rootCache = given);
    const signer = deps.signer?.();
    if (!signer?.mnemonic || !engine?.kaspa) return null;
    return (rootCache = covenantRoot(engine.kaspa, signer));
  }

  // MARK: State

  const vaults = () => saved.vaults.map((raw) => new InheritanceID(raw)).filter((id) => id.isValid(network)).sort(InheritanceID.compare);
  const scriptOf = (text) => (text ? unhex(text) : null);
  const resetScript = (generation) => scriptOf(saved.setups[generation] ?? saved.tried[generation]);
  const trustedScript = (id) => scriptOf(saved.trusted[id.raw]);
  const hasSetup = () => saved.setups[saved.generation] != null;
  const addressOfScript = (script) => (script ? addressFromScriptPublicKey(script)?.toLowerCase() ?? null : null);
  function seal(id) {
    if (seals.has(id.place)) return seals.get(id.place);
    const reset = resetScript(id.generation), r = root();
    if (!reset || !r) return null;
    const made = InheritanceSeal.fromRoot(r, id.place, reset, network);
    seals.set(id.place, made);
    return made;
  }
  function contract(id) {
    if (contracts.has(id.raw)) return contracts.get(id.raw);
    const trusted = trustedScript(id), sealed = seal(id);
    if (!trusted || !sealed) return null;
    const made = new Inheritance({ seal: sealed.bytes, mark: id.mark, limitDays: id.limitDays, trusted, clock: id.clock });
    contracts.set(id.raw, made);
    return made;
  }
  function address(made, day) {
    let known = tails.get(made);
    if (!known) tails.set(made, (known = new Map()));
    if (!known.has(day)) known.set(day, made.address(day));
    return known.get(day);
  }
  const days = (id) => (saved.days[id.raw] || []).map(Number);
  function note(day, id) { if (!days(id).includes(day)) { saved.days[id.raw] = [...days(id), day]; save(); } }
  const newest = (id) => { if (id.clock !== InheritanceClock.days) return []; const day = id.clock.now(now()) + InheritanceID.firstDays(id.months); return [day - 1, day, day + 1]; };
  const balance = (id) => { const sums = held.get(id.raw); return sums ? sum([...sums.values()]) : null; };
  const standingOf = (sums, id) => (sums && sums.size ? inheritanceStanding(sums, (day) => id.clock.isOver(day, now())) : null);
  const standing = (id) => standingOf(held.get(id.raw), id);
  const leftStanding = (left) => standingOf(leftHeld.get(leftId(left)), leftVault(left));
  const endDay = (id) => standing(id)?.day ?? null;
  const totalSompi = () => sum([...held.values()].flatMap((sums) => [...sums.values()]));
  const canCheckIn = (id) => [...(held.get(id.raw)?.keys() || [])].some((day) => day < id.clock.now(now()) + id.limitDays);
  const left = () => saved.left.filter((item) => !(leftHeld.get(leftId(item))?.size === 0));
  /** One of theirs has ended, or one left to them: the row in Covenants has a dot. */
  const needsLook = () => vaults().some((id) => (standing(id)?.ended ?? 0n) > 0n) || saved.left.some((item) => (leftStanding(item)?.ended ?? 0n) > 0n);
  /** The same for the Wallet's badge: not for a little anyone could have left there. */
  const readyCount = () => vaults().filter((id) => (standing(id)?.ended ?? 0n) > INHERITANCE_LEAST_TO_TELL).length + saved.left.filter((item) => (leftStanding(item)?.ended ?? 0n) > INHERITANCE_LEAST_TO_TELL).length;

  /** One left to them is over: in the bell, once. */
  function tellReady() {
    if (!account) return;
    for (const item of saved.left) {
      const id = leftId(item);
      if (saved.told.includes(id)) continue;
      const ended = leftStanding(item)?.ended ?? 0n;
      if (ended <= INHERITANCE_LEAST_TO_TELL) continue;
      saved.told = [...saved.told, id].slice(-200);
      saved.reminders = saved.reminders.filter((reminder) => reminder.id !== `claim-${id.slice(-24)}`);
      save();
      deps.notify?.({ id: `inheritance-ready-${id.slice(-24)}`, title: INHERITANCE_TEXT.readyTitle, body: INHERITANCE_TEXT.readyBody(inheritanceAmount(ended)), targetKind: "covenants", targetId: "inheritance" });
    }
  }

  // MARK: Send guards

  function placeOf(text) {
    load();
    const typed = lower(text);
    for (const id of vaults()) {
      const known = everyDay.get(id.raw)?.dayOf.get(typed);
      if (known != null) return { id, day: known };
      const made = contract(id);
      const day = made ? days(id).find((d) => address(made, d) === typed) : undefined;
      if (day != null) return { id, day };
    }
    return null;
  }
  /** One of this account's inheritance vault addresses. */
  const isVaultAddress = (text) => placeOf(text) != null;
  /** Its date has passed, by this computer's clock. */
  const hasEnded = (text) => inheritanceHasEnded(placeOf(text), now());
  /** Why nothing can be sent there, from anywhere in K: K's words, or null. */
  function refusal(text) {
    const why = inheritanceRefusal(text, { placeOf, gone: saved.gone, isGone: (typed) => Boolean(deps.isGone?.(typed)) }, now());
    return why ? INHERITANCE_FAILURES[why] : null;
  }
  /** What the Review of a send there says: that address's own date. */
  const depositNote = (text) => { const place = placeOf(text); return place ? INHERITANCE_TEXT.depositNote(inheritanceText.day(place.day, place.id.clock)) : null; };
  /** An address of one of this account's vaults, of either kind: no Reset Address. */
  const isVault = (text) => Boolean(deps.isTimedVaultAddress?.(lower(text))) || isVaultAddress(text);
  /** Every address of every vault this account knows of: Vault Addresses, and what sends check. */
  function addresses() {
    load();
    const out = new Set();
    for (const id of vaults()) {
      for (const known of everyDay.get(id.raw)?.dayOf.keys() || []) out.add(known);
      const made = contract(id);
      if (made) for (const day of days(id)) { const at = address(made, day); if (at) out.add(at); }
    }
    return [...out];
  }

  /** Every address a vault may have had, worked out once: of one counted in minutes, the last day's. */
  function learnAddresses(id, made) {
    const range = id.ends(now()), known = everyDay.get(id.raw);
    const first = known ? known.through + 1 : id.clock === InheritanceClock.minutes ? Math.max(range.from, id.clock.now(now()) - 1_440) : range.from;
    if (first > range.through) return;
    const found = made.addresses(first, range.through);
    everyDay.set(id.raw, { through: range.through, dayOf: new Map([...(known?.dayOf || []), ...found]) });
  }

  /** Vault Addresses: one for each date it could have ended, the newest first. `[{ address, title, state }]`. */
  function addressLines(id) {
    load();
    const made = contract(id);
    if (!made) return [];
    const range = id.ends(now()), current = endDay(id), today = id.clock.now(now());
    const from = id.clock === InheritanceClock.minutes ? Math.max(range.from, range.through - 20_000) : range.from;
    const dayOf = made.addresses(from, range.through);
    const lines = [...dayOf].filter(([, day]) => day <= today + id.limitDays);
    for (const day of days(id)) if (day < range.from || day > range.through) { const at = address(made, day); if (at) lines.push([at, day]); }
    return lines.sort((a, b) => b[1] - a[1]).map(([at, day]) => ({ address: at, day, title: `${id.clock.isOver(day, now()) ? "Ended" : "Ends"} ${inheritanceText.day(day, id.clock)}`, state: day === current ? "current" : null }));
  }
  /** What each holds, on every date, as a node has it now: address -> sompi. Anything found is the vault's again. */
  async function addressBalances(id) {
    const owner = load(), made = contract(id);
    if (!owner || !made) throw signedOut();
    const sums = sumsOf(await scan(made, id, { known: days(id), all: true }));
    if (!still(owner)) throw signedOut();
    for (const day of sums.keys()) note(day, id);
    noteHolding(id, sums.size > 0);
    setHeld(id, sums);
    const out = new Map();
    for (const [day, sompi] of sums) { const at = address(made, day); if (at && !out.has(at)) out.set(at, sompi); }
    return out;
  }
  function setHeld(id, sums) {
    const before = held.get(id.raw);
    if (before && before.size === sums.size && [...sums].every(([day, sompi]) => before.get(day) === sompi)) return;
    held.set(id.raw, sums);
    changed();
  }

  /** Where Kaspa goes in now: the day what's in it ends, or the whole limit from today for an empty one. Kept before it's
   *  shown. `{ address, day }`. */
  async function depositAddress(id) {
    const owner = load();
    await checkClock(true);
    await refresh();
    const made = contract(id), sums = held.get(id.raw);
    // one found with no node answering could be anywhere: nothing is shown
    if (!made || !sums) throw fail("noNode");
    // nothing goes in before the words, and whoever it's left to, can find it; looked at every time
    const r = root(), reset = resetScript(id.generation);
    if (!still(owner) || !r || !reset) throw signedOut();
    const parts = [...payments(await readBackup(id), r), ...missing(await readData(r, inheritanceResetItem(id.generation)), reset, r, inheritanceResetItem(id.generation))];
    if (!still(owner)) throw signedOut();
    if (parts.length) throw fail(now() - (Number(saved.sentAt[id.raw]) || 0) < 15 * MINUTE ? "backingUp" : "notBackedUp");
    const day = inheritanceDepositDay(sums, { today: id.clock.now(now()), whole: InheritanceID.firstDays(id.months), isTest: id.isTest });
    const at = address(made, day);
    if (!at) throw fail("noNode");
    note(day, id);
    return { address: at, day };
  }

  /** The end is a date, worked out by this computer's clock: far off from the network's, Kaspa could end at once. */
  async function checkClock(needsAnswer = false) {
    const seconds = await networkTime();
    if (seconds == null) { if (needsAnswer) throw fail("noNode"); return; }
    if (Math.abs(now() / 1000 - seconds) > 3_600) throw fail("clock");
  }
  async function networkTime() {
    try { const point = await engine.currentDagPoint(); const ms = Number(point?.pastMedianTime ?? 0); return ms > 0 ? ms / 1000 : null; } catch { return null; }
  }

  // MARK: History, read from the Kaspa REST API, only to show it

  const moves = (id) => saved.moves.filter((move) => move.vault === id.raw);
  function keep(found) {
    let all = [...saved.moves];
    for (const move of found) {
      const at = all.findIndex((entry) => entry.vault === move.vault && entry.txId === move.txId);
      if (at >= 0) all[at] = move; else all.push(move);
    }
    all = all.sort((a, b) => (b.at ?? Infinity) - (a.at ?? Infinity)).slice(0, 500);
    if (json(all) !== json(saved.moves)) { saved.moves = all; save(); }
  }
  /** Every transaction of one vault, across each day's address it has been at. False when some couldn't be read.
   *  `knownOnly`: only the addresses this computer knows of. */
  async function readHistory(id, { knownOnly = false } = {}) {
    const owner = load(), made = contract(id);
    if (!owner || !made || !deps.history) return false;
    const range = id.ends(now()), dayOf = made.addresses(id.clock === InheritanceClock.minutes ? Math.max(range.from, range.through - 20_000) : range.from, range.through);
    for (const day of days(id)) { const at = address(made, day); if (at && !dayOf.has(at)) dayOf.set(at, day); }
    let complete = true;
    const known = new Set(days(id)), first = [...dayOf].filter(([, day]) => known.has(day)).sort((a, b) => b[1] - a[1]).map(([at]) => at);
    const firstMoves = await readMoves(first.slice(0, 100), id, dayOf);
    if (!still(owner)) return false;
    if (!firstMoves.complete) complete = false;
    keep(firstMoves.moves);
    if (knownOnly) return complete;
    let asked = [];
    const rest = [...dayOf.keys()].filter((at) => !first.includes(at));
    // remembered between looks: a long limit is thousands of addresses, each counted by the server (K 38e3570e, audit 2026-12-28)
    const active = rest.length ? await Promise.resolve(deps.everUsed?.(rest)).catch(() => null) : { used: [] };
    if (active) asked = [...active.used].map(lower).sort((a, b) => (dayOf.get(b) ?? 0) - (dayOf.get(a) ?? 0)); else complete = false;
    if (asked.length > 100) { asked = asked.slice(0, 100); complete = false; }
    const others = await readMoves(asked, id, dayOf);
    if (!still(owner)) return false;
    if (!others.complete) complete = false;
    keep(others.moves);
    return complete;
  }
  async function readMoves(asked, id, dayOf) {
    const owner = account, byId = new Map();
    let complete = true;
    for (let start = 0; start < asked.length; start += 4) {
      if (!still(owner)) return { moves: [], complete: false };
      const results = await Promise.all(asked.slice(start, start + 4).map((at) => Promise.resolve(deps.history(at, 200)).catch(() => ({ transactions: [], complete: false }))));
      for (const result of results) {
        if (!result?.complete) complete = false;
        for (const tx of result?.transactions || []) if (tx.is_accepted !== false) byId.set(lower(tx.transaction_id), tx);
      }
    }
    return { moves: [...byId.values()].map((tx) => inheritanceHistoryMove(tx, { vault: id.raw, dayOf, kind: kindOf(tx, id) })), complete };
  }
  /** A claim or an end: by the tag in its first input's script, else by where it went. */
  function kindOf(tx, id) {
    try {
      const pushes = readPushes(unhex(String(tx.inputs?.[0]?.signature_script || "")));
      const tag = pushes.at(-2), redeem = pushes.at(-1);
      if (tag && redeem && tag.length === 4) { const kind = inheritanceMove(redeem, hex(tag)); if (kind) return kind; }
    } catch { /* not a script this can read */ }
    const trusted = addressOfScript(trustedScript(id));
    return trusted && lower(tx.outputs?.[0]?.script_public_key_address) === trusted ? "inheritanceClaimed" : null;
  }

  // MARK: Reading

  /** On opening K, on its screens, and while they're up. `look`: vaults left to someone here too, now; else once an hour. */
  function run({ look = false } = {}) {
    const owner = load();
    if (!owner || isComingSoon && !saved.vaults.length) return Promise.resolve();
    if (runningFor === owner && runTask) return runTask;
    if (acting || deps.isActing?.()) return Promise.resolve();
    runningFor = owner;
    runTask = runNow(owner, look).catch((error) => log(`run: ${error?.message || error}`)).finally(() => { if (runningFor === owner) { runningFor = null; runTask = null; } });
    return runTask;
  }
  async function runNow(owner, look) {
    if (Object.keys(saved.unfinished).length) await settleUnfinished();
    if (!isComingSoon) await checkFunds();
    if (!still(owner)) return;
    if (saved.owedVaults.length || saved.owedFunds.length || saved.owedSetups.length) await settleReturns();
    if (!still(owner)) return;
    if (Object.keys(saved.setups).length || Object.keys(saved.unfinished).length) {
      hasLooked = true;
      // any made on another device with the same words
      if (!isComingSoon && (look || now() - mergedAt > HOUR)) {
        mergedAt = now();
        try { await restore(); } catch (error) { log(`merge: ${error?.message || error}`); if (!still(owner)) return; mergedAt = now() - 50 * MINUTE; }
      }
    } else if (!isComingSoon && (look || now() >= restoreLook.next)) {
      restoreLook.next = now() + 15_000;
      try {
        const found = await restore();
        if (!still(owner)) return;
        if (!found) { restoreLook.empties += 1; restoreLook.next = now() + (restoreLook.empties === 1 ? MINUTE : HOUR); }
        hasLooked = true;
      } catch (error) {
        log(`restore: ${error?.message || error}`);
        if (!still(owner)) return;
        restoreLook.failures += 1;
        // no answer says nothing: again by itself
        if (restoreLook.failures <= 6) restoreLook.next = now() + 20_000;
      }
    }
    if (!still(owner)) return;
    await refresh();
    if (!still(owner)) return;
    remind();
    startLoop();
    await refreshLeft({ look });
    if (!still(owner)) return;
    tellReady();
    tellUntold();
    if (!isComingSoon && (look || now() - forgotAt > (deletedSince.size ? 50_000 : 10 * MINUTE))) {
      forgotAt = now();
      await forgetDeleted();
      if (!still(owner)) return;
    }
    await checkBackup();
    if (!still(owner)) return;
    remind();
    deliverReminders();
    changed();
  }
  /** Pull to refresh: everything, on every day, and any vault made on another device. */
  async function lookAgain() {
    load();
    if (!isComingSoon) await restore().catch(() => false);
    await refresh({ all: true });
    await refreshLeft({ look: true, all: true });
    // what each one found holds, read now: a find alone left a new one off the list until the screen was opened again (K a82875ce)
    await refreshLeft();
    tellReady();
    remind();
    changed();
  }
  const isComingBack = () => Object.keys(saved.unfinished).length > 0 || saved.owedVaults.length > 0 || saved.owedFunds.length > 0 || saved.owedSetups.length > 0;
  function startLoop() {
    if (loopOn || !(saved.vaults.length || saved.left.length || isComingBack())) return;
    loopOn = true;
    const owner = account;
    (async () => {
      while (loopOn && still(owner)) {
        // dates move in days: every quarter of an hour is plenty; a backup that stopped halfway comes back sooner. Woken on a
        // shared beat, so the network wakes once (K audit 2026-12-21 B8)
        const wait = isComingBack() ? 2 * MINUTE - 2_000 : 15 * MINUTE - 2_000;
        await sleep(wait + delayToNextBeat(beatIntervalMs(), 6_000, now() + wait));
        if (!loopOn || !still(owner)) break;
        if (!(deps.isActive ? deps.isActive() : !globalThis.document?.hidden)) continue;
        await run();
      }
      if (account === owner) loopOn = false;
    })();
  }

  const isSpentHere = (name) => spentHere.has(name) && (!movedAt.has(name) || now() - movedAt.get(name) < 3 * MINUTE);
  function markSpent(built) { for (const coin of built.coins) { const name = coinName(coin); spentHere.add(name); movedAt.set(name, now()); } }
  /** Coins on these addresses, plain ones only: address -> coins. Throws when no node answered. */
  async function readNode(asked, { evenSpent = false } = {}) {
    const byScript = new Map(), out = new Map();
    for (const at of asked) { const script = scriptPublicKeyFromAddress(at); if (script) byScript.set(hex(script), lower(at)); }
    for (let start = 0; start < asked.length; start += 300) {
      const some = asked.slice(start, start + 300);
      const found = await engine.getUtxosWithCovenants(some, { includeJustSpent: evenSpent });
      for (const utxo of found || []) {
        const coin = coinOf(utxo), at = byScript.get(coin.script) || lower(utxo.address);
        if (!at || !coin.isPlain) continue;
        if (!out.has(at)) out.set(at, []);
        out.get(at).push(coin);
      }
    }
    return out;
  }
  const plain = (asked) => readNode(asked);
  /** Coins on these days' addresses, by day (`dayOf`: address -> day). */
  async function read(dayOf, { evenSpent = false } = {}) {
    const found = new Map(), coins = await readNode([...dayOf.keys()], { evenSpent });
    for (const [at, list] of coins) {
      const real = list.filter((coin) => coin.amountSompi >= 1_000_000n && (evenSpent || !isSpentHere(coinName(coin))));
      const day = dayOf.get(at);
      if (day != null && real.length) found.set(day, real);
    }
    return found;
  }
  async function coinsOn(made, list) {
    const dayOf = new Map();
    for (const day of list) { const at = address(made, day); if (at) dayOf.set(at, day); }
    return read(dayOf);
  }
  /** Every day one could end: where its Kaspa is, with nothing else known. One counted in minutes: unless `all`, only the
   *  `known` ones, the last hour's and those still to come. */
  async function scan(made, id, { known = [], all = false, evenSpent = false } = {}) {
    const range = id.ends(now());
    if (id.clock === InheritanceClock.minutes && !all) {
      const dayOf = new Map();
      for (let day = Math.max(range.from, id.clock.now(now()) - 60); day <= range.through; day += 1) { const at = address(made, day); if (at) dayOf.set(at, day); }
      for (const day of known) { const at = address(made, day); if (at) dayOf.set(at, day); }
      return read(dayOf, { evenSpent });
    }
    const dayOf = made.addresses(id.clock === InheritanceClock.minutes ? Math.max(range.from, range.through - 20_000) : range.from, range.through);
    // one handed out while a clock was wrong can be outside of it
    for (const day of known) if (day < range.from || day > range.through) { const at = address(made, day); if (at) dayOf.set(at, day); }
    return read(dayOf, { evenSpent });
  }
  /** What's on each day, specks left out: they're nobody's vault. */
  function sumsOf(coins) {
    const out = new Map();
    for (const [day, list] of coins) { const total = sum(list.map((coin) => coin.amountSompi)); if (total > INHERITANCE_SPECK_SOMPI) out.set(day, total); }
    return out;
  }

  /** `all`: looks at every day, as after a check-in on another device. */
  async function refresh({ all = false } = {}) {
    const owner = load();
    for (const id of vaults()) {
      const made = contract(id);
      if (!made) continue;
      learnAddresses(id, made);
      let found;
      try { found = await coinsOn(made, [...new Set([...days(id), ...newest(id)])]); } catch { continue; }
      if (!still(owner)) return;
      let sums = sumsOf(found);
      for (const day of sums.keys()) note(day, id);
      // less where it should be than last time: checked in elsewhere, ended or claimed. Every day is looked at
      const seen = scannedAt.get(id.raw) || 0, before = balance(id);
      if (all || sum([...sums.values()]) < (before ?? 1n) || (!sums.size && now() - seen > (id.clock === InheritanceClock.minutes ? 20_000 : 10 * MINUTE))) {
        let everywhere;
        try { everywhere = await scan(made, id, { known: days(id), all }); } catch { continue; }
        if (!still(owner)) return;
        scannedAt.set(id.raw, now());
        sums = sumsOf(everywhere);
        for (const day of sums.keys()) note(day, id);
      }
      // checked in just now: for a moment no node lists its Kaspa. Only until its new day shows: after that, empty is empty (End
      // Early or a check-in on another device, test 2026-12-20: the old balance stayed up to three minutes)
      const checkIn = checkingIn.get(id.raw);
      if (checkIn && sums.has(checkIn.day)) checkingIn.delete(id.raw);
      else if (!sums.size && held.get(id.raw)?.size && checkIn && now() - checkIn.at < 3 * MINUTE) continue;
      noteHolding(id, sums.size > 0);
      setHeld(id, sums);
    }
  }
  function noteHolding(id, holds) {
    const name = String(id.raw);
    if (holds) {
      if (saved.holding[name] != null && saved.emptySince[name] == null) return;
      saved.holding[name] = now();
      delete saved.emptySince[name];
    } else {
      if (saved.holding[name] == null || saved.emptySince[name] != null) return;
      saved.emptySince[name] = now();
      saved.untold = [...saved.untold.filter((raw) => raw !== id.raw), id.raw];
      void tellClaimed(id);
    }
    save();
  }
  /** Its Kaspa is gone: claimed by whoever it was left to, and the owner is told once. A history is a moment behind. */
  async function tellClaimed(id) {
    const owner = account;
    if (telling.has(id.raw)) return;
    telling.add(id.raw);
    try {
      for (const wait of [5, 20, 60]) {
        await sleep(wait * 1000);
        if (!still(owner)) return;
        await readHistory(id, { knownOnly: true });
        const list = moves(id), last = list.find((move) => move.kind !== "received");
        if (!still(owner) || !last || last.kind === "checkedIn") continue;
        if (last.kind === "claimed") {
          const since = Number(saved.holding[id.raw]) || 0;
          const all = list.filter((move) => move.kind === "claimed" && (move.at ?? Infinity) > since - HOUR);
          const sompi = [last.sompi, sum(all.map((move) => move.sompi))].reduce((a, b) => (a > b ? a : b));
          deps.notify?.({ id: `inheritance-claimed-${last.txId}`, title: INHERITANCE_TEXT.claimedTitle, body: INHERITANCE_TEXT.claimedBody(inheritanceAmount(sompi)), targetKind: "covenants", targetId: "inheritance" });
        }
        saved.untold = saved.untold.filter((raw) => raw !== id.raw);
        save();
        return;
      }
    } finally { telling.delete(id.raw); }
  }
  /** What K was closed on, or no server could say: for a week after it was seen empty. */
  function tellUntold() {
    for (const raw of saved.untold) {
      if (now() - (Number(saved.emptySince[raw]) || 0) > 7 * DAY) { saved.untold = saved.untold.filter((entry) => entry !== raw); save(); }
      else if (now() - (untoldLookedAt.get(raw) || 0) > HOUR) { untoldLookedAt.set(raw, now()); void tellClaimed(new InheritanceID(raw)); }
    }
  }

  /** Before a vault is let go of for good: nothing on any day, a coin just spent here counted; no Timed Vault withdrawal on
   *  its way to it; and one last seen holding Kaspa needs to show where that went, or to have been empty for an hour. */
  async function confirmEmpty(id) {
    const owner = account, made = contract(id);
    if (!owner || !made) throw signedOut();
    // a clock that's behind would look at too few days
    await checkClock();
    const found = sumsOf(await scan(made, id, { known: days(id), all: true, evenSpent: true }));
    if (!still(owner)) throw signedOut();
    if (found.size) throw fail("holdsKaspa");
    const range = id.ends(now()), own = new Set([...made.addresses(id.clock === InheritanceClock.minutes ? Math.max(range.from, range.through - 20_000) : range.from, range.through).keys(), ...days(id).map((day) => address(made, day))]);
    if (await Promise.resolve(deps.isExpected?.((at) => own.has(lower(at)))).then(Boolean)) throw fail("expected");
    if (!still(owner)) throw signedOut();
    noteHolding(id, false);
    const since = saved.holding[id.raw];
    if (since == null) return;
    const hasLeft = () => moves(id).some((move) => (move.kind === "ended" || move.kind === "claimed") && (move.at ?? 0) > since - HOUR);
    if (hasLeft()) return;
    await readHistory(id);
    if (!still(owner)) throw signedOut();
    if (hasLeft()) return;
    const empty = saved.emptySince[id.raw];
    if (empty == null || now() - empty <= HOUR) throw fail("unsure");
  }

  // MARK: Inheritances left to someone here: found from their own address, on any full node

  /** A Trusted Address that isn't in K (another wallet's): followed only when something is left to it. */
  async function lookUp(text) {
    const owner = load(), typed = lower(text), script = validAddress(typed) ? scriptPublicKeyFromAddress(typed) : null;
    if (!script) throw fail("notAnAddress");
    const looked = await find([script], { all: true });
    if (!still(owner)) throw signedOut();
    // some of it couldn't be read: not the same as nothing there
    if (!looked.found.length && !looked.isComplete) throw fail("noNode");
    if (!looked.found.length) throw fail(vaults().some((id) => hexOf(trustedScript(id)) === hex(script)) ? "own" : "nothingLeft");
    const trusted = hex(script);
    if (!saved.watched.includes(trusted)) saved.watched.push(trusted);
    saved.left = saved.left.filter((item) => !(item.trusted === trusted && looked.checked.has(leftId(item))));
    for (const item of looked.found) { saved.left.push(item.left); leftHeld.set(leftId(item.left), item.held); }
    save();
    remind();
    startLoop();
  }
  function stopFollowing(item) {
    saved.watched = saved.watched.filter((trusted) => trusted !== item.trusted);
    for (const gone of saved.left) if (gone.trusted === item.trusted) leftHeld.delete(leftId(gone));
    saved.left = saved.left.filter((entry) => entry.trusted !== item.trusted);
    save();
    remind();
  }
  const isWatched = (item) => saved.watched.includes(item.trusted);
  function validAddress(text) {
    const typed = lower(text);
    return isValidKaspaAddress(typed) && typed.startsWith(network === "mainnet" ? "kaspa:" : "kaspatest:") && scriptPublicKeyFromAddress(typed) != null;
  }
  /** Every address this account could be left something on, as scripts: its own and the ones looked up. */
  async function ownScripts() {
    if (!account) return [];
    const texts = [account, ...((await Promise.resolve(deps.ownAddresses?.()).catch(() => [])) || [])];
    const seen = new Set(), out = [];
    for (const script of [...texts.filter(validAddress).map((text) => scriptPublicKeyFromAddress(lower(text))), ...saved.watched.map(unhex)]) {
      if (!script || seen.has(hex(script))) continue;
      seen.add(hex(script)); out.push(script);
    }
    return out;
  }
  /** Every vault with Kaspa in it that's left to one of these. What anyone's coins say is believed only once the vault they
   *  name is there; not every one is looked at in one go. */
  async function find(scripts, { all = false } = {}) {
    const beacons = new Map();
    for (const script of scripts) { const at = inheritanceBeaconAddress(script); if (at && !beacons.has(at)) beacons.set(at, script); }
    const said = await plain([...beacons.keys()]);
    const own = new Set(vaults().map((id) => seal(id)?.bytes).filter(Boolean).map(hex));
    const pairs = [];
    for (const [at, coins] of said) {
      const trusted = beacons.get(at);
      if (!trusted) continue;
      for (const sealed of inheritanceBeaconSeals(coins)) if (!own.has(hex(sealed))) pairs.push({ trusted, seal: sealed });
    }
    const asked = new Set(scripts.map(hex)), known = saved.left.filter((item) => asked.has(item.trusted));
    if (!pairs.length && !known.length) return { found: [], checked: new Set(), isComplete: true };
    const markers = new Map();
    for (const pair of pairs) { const at = inheritanceMarkerAddress(pair.seal); if (at) markers.set(at, [...(markers.get(at) || []), pair]); }
    const others = [], named = new Set(known.map(leftId));
    for (const [at, coins] of await plain([...markers.keys()])) {
      for (const pair of markers.get(at) || []) {
        for (const id of inheritanceMarkerIds(coins, 0, 0, { network })) {
          const item = { trusted: hex(pair.trusted), seal: hex(pair.seal), raw: id.raw, days: [] };
          if (!named.has(leftId(item))) { named.add(leftId(item)); others.push(item); }
        }
      }
    }
    // a few of the rest, the next few the next time
    others.sort((a, b) => (leftId(a) < leftId(b) ? -1 : 1));
    const from = others.length > 40 && leftOffset < others.length ? leftOffset : 0, some = others.slice(from, from + 40);
    leftOffset = from + some.length;
    let isComplete = some.length === others.length;
    const checked = new Set(), found = [];
    for (const entry of [...known, ...some]) {
      if (checked.has(leftId(entry))) continue;
      const made = leftContract(entry);
      if (!made) continue;
      let coins;
      try { coins = await scan(made, leftVault(entry), { known: entry.days, all }); } catch { isComplete = false; continue; }
      checked.add(leftId(entry));
      const sums = sumsOf(coins);
      if (!sums.size) continue;
      found.push({ left: { ...entry, days: [...sums.keys()].sort((a, b) => a - b) }, held: sums });
    }
    return { found, checked, isComplete };
  }
  async function refreshLeft({ look = false, all = false } = {}) {
    if (isComingSoon) return;
    const owner = load();
    if (look || now() - leftLookedAt > HOUR) {
      const watched = [...saved.watched], asked = await ownScripts();
      let looked;
      try { looked = await find(asked, { all }); } catch { return; }
      if (!still(owner)) return;
      leftLookedAt = looked.isComplete ? now() : now() - 50 * MINUTE;
      const before = new Set(asked.map(hex));
      // one looked up by hand, or let go of, while this was reading: neither undone by it
      let found = looked.found.filter((item) => !(watched.includes(item.left.trusted) && !saved.watched.includes(item.left.trusted)));
      found = [...found, ...saved.left.filter((item) => !before.has(item.trusted) || !looked.checked.has(leftId(item))).map((item) => ({ left: item, held: leftHeld.get(leftId(item)) || new Map() }))];
      const own = new Set(vaults().map((id) => seal(id)?.bytes).filter(Boolean).map(hex));
      found = found.filter((item) => !own.has(item.left.seal));
      const list = found.map((item) => item.left).sort((a, b) => (leftId(a) < leftId(b) ? -1 : 1));
      const next = new Map(found.map((item) => [leftId(item.left), item.held]));
      // one never read yet isn't an empty one
      for (const item of list) if (!leftHeld.has(leftId(item)) && !looked.checked.has(leftId(item))) next.delete(leftId(item));
      leftHeld = next;
      if (json(saved.left) !== json(list)) { saved.left = list; save(); } else changed();
      return;
    }
    for (const item of [...saved.left]) {
      const made = leftContract(item), id = leftId(item), vault = leftVault(item);
      if (!made) continue;
      let sums;
      try { sums = sumsOf(await coinsOn(made, item.days)); } catch { continue; }
      if (!still(owner)) return;
      // its owner checked in: it ends another day now
      const isLess = sum([...sums.values()]) < (leftHeld.has(id) ? sum([...leftHeld.get(id).values()]) : 1n);
      if ((isLess || vault.clock === InheritanceClock.minutes) && now() - (scannedAt.get(id) || 0) > (vault.clock === InheritanceClock.minutes ? 20_000 : 10 * MINUTE)) {
        try { sums = sumsOf(await scan(made, vault, { known: item.days })); } catch { continue; }
        if (!still(owner)) return;
        scannedAt.set(id, now());
        const entry = saved.left.find((other) => leftId(other) === id);
        if (entry && json([...entry.days].sort()) !== json([...sums.keys()].sort())) { entry.days = [...sums.keys()].sort((a, b) => a - b); save(); }
      }
      leftHeld.set(id, sums);
    }
    changed();
  }

  // MARK: Each button as a plan its Review shows

  /** What the network asks of a transaction that shouldn't wait, sompi a gram: 0, the least, when no node says. */
  async function urgentRate() {
    try { const rate = (await engine.getFeeEstimate()).priority.feerate; return Number.isFinite(rate) && rate >= 0 ? Math.min(rate, maxFeerate) : 0; } catch { return 0; }
  }
  let market = null;
  /** What gets a transaction in within about `seconds` (K networkRate): two points of the node's curve give the rest. */
  async function networkRate(seconds = 15) {
    if (!market || now() - market.at > MINUTE) {
      let found;
      try { found = await engine.getFeeEstimate(); } catch { return 0; }
      const fast = found.priority, slow = found.normal;
      let scale = 0;
      if (slow.feerate > 1 && fast.feerate > slow.feerate * 1.001 && slow.seconds > fast.seconds) scale = (slow.seconds - fast.seconds) / (slow.feerate ** -3 - fast.feerate ** -3);
      market = { scale, at: now() };
    }
    if (!(market.scale > 0) || !Number.isFinite(market.scale)) return 0;
    return Math.min((market.scale / Math.max(seconds, 0.5)) ** (1 / 3), maxFeerate);
  }
  /** What a backup's coins can cost over the usual while the network is busy. */
  async function busyExtra(count) {
    const rate = await networkRate(4), each = BigInt(Math.min(Number(MOST_FEE), Math.trunc(50_000 * rate)));
    return each > USUAL_FEE ? BigInt(count) * (each - USUAL_FEE) : 0n;
  }

  /** What it's signed with and every coin it holds now, on whatever day, the largest first. */
  async function everything(id) {
    const owner = load(), r = root(), made = contract(id), sealed = seal(id);
    if (!owner || !r || !made || !sealed) throw signedOut();
    const found = await scan(made, id, { known: days(id) });
    if (!still(owner)) throw signedOut();
    for (const day of sumsOf(found).keys()) note(day, id);
    const all = [...found].flatMap(([day, list]) => list.map((coin) => ({ ...coin, day }))).sort((a, b) => (b.amountSompi > a.amountSompi ? 1 : b.amountSompi < a.amountSompi ? -1 : 0));
    return { owner, made, sealed, key: inheritanceOwnerKey(r, id.place, network), all };
  }
  function batches(coins) {
    const out = [];
    for (let at = 0; at < coins.length; at += INHERITANCE_MAX_COINS) out.push(coins.slice(at, at + INHERITANCE_MAX_COINS));
    return out.filter((batch) => sum(batch.map((coin) => coin.amountSompi)) > INHERITANCE_SPECK_SOMPI);
  }
  /** "1 Year · Ends Dec 18, 2027". */
  const partyName = (made, id, day) => `${id ? inheritanceText.title(id) : "Inheritance Vaults"} · ${made.clock.isOver(day, now()) ? "Ended" : "Ends"} ${inheritanceText.day(day, made.clock)}`;
  const parties = (made, id, coins, detail = null) => [...new Set(coins.map((coin) => coin.day))].sort((a, b) => a - b).map((day) => ({ name: partyName(made, id, day), address: made.address(day), icon: "hourglass", detail }));

  /** One transaction already signed: exactly what the Review showed. */
  function step(group, built, { owner, label, move = null, before = () => {} }) {
    return {
      group,
      async send() {
        if (!still(owner)) throw signedOut();
        before();
        if (move) { if (move.kind === "checkedIn") checkingIn.set(move.id.raw, { at: now(), day: move.day }); else checkingIn.delete(move.id.raw); }
        const kept = new Set(spentHere);
        markSpent(built);
        try { deps.markOwn?.(built.txId); } catch { /* fine */ }
        let txId;
        try { txId = await (deps.submit ? deps.submit(built, label) : submitBuilt(engine, built, { label })); } catch (error) {
          if (still(owner) && error?.code !== SEND_OUTCOME_UNKNOWN) spentHere = kept;
          throw error;
        }
        // in its history at once, whenever the REST API lists it
        if (still(owner) && move) keep([{ txId: lower(txId), vault: move.id.raw, kind: move.kind, sompi: big(built.model.outputs[0]?.amount), at: now(), day: move.day ?? null }]);
        return lower(txId);
      },
    };
  }

  /** Check In: the whole limit again from today. */
  async function planCheckIn(id) {
    const { owner, made, sealed, key, all } = await everything(id);
    // the network's day, whatever this computer's clock says: the contract takes none that hasn't come
    const seconds = await networkTime(), today = seconds != null ? Math.trunc(seconds * 1000 / id.clock.millis) : id.clock.now(now());
    const until = today + made.limitDays, coins = all.filter((coin) => coin.day < until);
    if (!all.length) throw fail("nothing");
    if (!coins.length) throw fail("upToDate", inheritanceText.nextCheckIn(id.clock, now()));
    const plan = makePlan({
      headline: "Check In", note: `It will end on ${inheritanceText.day(until, id.clock)} instead. Your Kaspa stays in this vault. Only the network fee leaves it.`,
      to: { name: partyName(made, id, until), address: made.address(until), icon: "hourglass", detail: "The same vault's address for the new end date." },
    });
    plan.from = parties(made, id, coins, "This vault's address for its end date now.");
    plan.groups = ["Move the end date"];
    const rate = await urgentRate();
    for (const batch of batches(coins)) {
      const built = made.checkIn(batch, { today, seal: sealed, ownerKey: key, feeRate: rate });
      plan.add(built);
      plan.steps.push(step(0, built, { owner, label: "Inheritance check-in", move: { id, kind: "checkedIn", day: until }, before: () => note(until, id) }));
    }
    if (!plan.steps.length) throw fail("nothing");
    const moved = plan.sompi;
    plan.onEnd = (allSent) => {
      if (allSent && still(owner)) {
        // its reminders move now, not when a node shows it
        const next = new Map([...(held.get(id.raw) || [])].filter(([day]) => day > until));
        next.set(until, moved);
        held.set(id.raw, next);
        remind();
      }
      void run();
      return allSent ? INHERITANCE_TEXT.checkedIn(inheritanceText.day(until, id.clock)) : null;
    };
    return plan;
  }
  /** End Early: everything to the Reset Address. */
  async function planEnd(id) {
    const { owner, made, sealed, key, all } = await everything(id);
    if (!all.length) throw fail("nothing");
    const plan = makePlan({ headline: "End Early", note: "Everything in this vault goes to your Reset Address now.", to: { name: "Reset Address", address: addressOfScript(sealed.reset), icon: "back" } });
    plan.from = parties(made, id, all);
    plan.groups = ["Everything in the vault"];
    const rate = await urgentRate();
    for (const batch of batches(all)) {
      const built = made.end(batch, { seal: sealed, ownerKey: key, feeRate: rate });
      plan.add(built);
      plan.steps.push(step(0, built, { owner, label: "Inheritance ended early", move: { id, kind: "ended" } }));
    }
    if (!plan.steps.length) throw fail("nothing");
    plan.onEnd = () => { void run(); return null; };
    return plan;
  }
  /** Its day has come: to the Trusted Address. By the one it's left to (`left`), or by its owner (`id`). */
  async function planClaim({ id = null, left: item = null } = {}) {
    const owner = load();
    if (!owner) throw signedOut();
    const made = id ? contract(id) : item ? leftContract(item) : null, vault = id || (item && leftVault(item));
    if (!made) throw fail(id ? "signedOut" : "nothing");
    const found = await scan(made, vault, { known: id ? days(id) : item.days });
    if (!still(owner)) throw signedOut();
    if (!found.size) throw fail("nothing");
    const coins = [...found].flatMap(([day, list]) => list.map((coin) => ({ ...coin, day })))
      .filter((coin) => vault.clock.isOver(coin.day, now()) && coin.amountSompi > INHERITANCE_SPECK_SOMPI).sort((a, b) => (b.amountSompi > a.amountSompi ? 1 : -1));
    if (!coins.length) throw fail("notOver");
    const plan = makePlan({ headline: "Claim", note: "It can only go to the Trusted Address its owner chose.", to: { name: "Trusted Address", address: made.trustedAddress, icon: "trusted" } });
    plan.from = parties(made, id, coins);
    plan.groups = ["Everything in the vault"];
    const rate = await urgentRate();
    for (const coin of coins) {
      const built = made.claim(coin, { feeRate: rate });
      plan.add(built);
      plan.steps.push(step(0, built, { owner, label: "Inheritance claimed", move: id ? { id, kind: "claimed" } : null }));
    }
    plan.onEnd = () => { void run(); return null; };
    return plan;
  }

  // MARK: The backup: a setup's Reset Address for its owner, and for each vault its Trusted Address, what tells that
  // address, and which vault it is

  async function readData(r, item) {
    const places = inheritanceDataPlaces(r, item, network);
    if (places.length !== INHERITANCE_DATA_COINS) throw signedOut();
    const found = await plain(places.map((place) => place.address));
    return places.map((place) => ({ place, coins: found.get(place.address) || [] }));
  }
  /** The address they say, the oldest at each place first, then the others. */
  const said = (data, r, item) => readInheritanceData(data.map((entry) => entry.coins.filter((coin) => isInheritanceDataAmount(coin.amountSompi)).sort(byScore).slice(0, 16).map((coin) => coin.amountSompi)), r, item, network);
  const isMostlyThere = (data) => data.filter((entry) => entry.coins.some((coin) => isInheritanceDataAmount(coin.amountSompi))).length * 2 > data.length;
  function missing(data, script, r, item) {
    const expected = encodeInheritanceData(script, r, item, network);
    if (!expected) throw fail("notAnAddress");
    return data.map((entry, index) => [entry, expected[index]]).filter(([entry, amount]) => !entry.coins.some((coin) => coin.amountSompi === amount)).map(([entry, amount]) => payment([{ address: entry.place.address, amount }]));
  }
  async function readBackup(id, trusted = trustedScript(id), sealed = seal(id)) {
    const r = root(), owner = account;
    if (!trusted || !sealed || !r) throw signedOut();
    const marker = inheritanceMarkerAddress(sealed.bytes), beacon = inheritanceBeaconAddress(trusted);
    if (!marker || !beacon) throw signedOut();
    const data = await readData(r, inheritanceTrustedItem(id));
    const found = await plain([marker, beacon]);
    const backup = { id, trusted, seal: sealed, markerAddress: marker, marker: (found.get(marker) || []).filter((coin) => coin.amountSompi === inheritanceMarkerAmount(id)), data, beacon: found.get(beacon) || [] };
    // its marker on chain once: from then on, nothing of its backup there means it was taken back
    if (backup.marker.length && still(owner) && saved.vaults.includes(id.raw) && !saved.markerSeen.includes(id.raw)) { saved.markerSeen.push(id.raw); save(); }
    return backup;
  }
  function beaconPayments(backup) {
    const at = inheritanceBeaconAddress(backup.trusted), amounts = inheritanceBeaconAmounts(backup.seal.bytes);
    return inheritanceBeaconMissing(backup.beacon, backup.seal.bytes).map((half) => payment(amounts.slice(half * INHERITANCE_BEACON_EACH, (half + 1) * INHERITANCE_BEACON_EACH).map((amount) => ({ address: at, amount }))));
  }
  /** Everything of it that isn't on chain, in the order it has to go: the marker, the Trusted Address, then what tells it. */
  function payments(backup, r) {
    return [...(backup.marker.length ? [] : [payment([{ address: backup.markerAddress, amount: inheritanceMarkerAmount(backup.id) }])]), ...missing(backup.data, backup.trusted, r, inheritanceTrustedItem(backup.id)), ...beaconPayments(backup)];
  }
  /** Everything of it a node holds now, a line for each part; null when none answered. */
  async function backupLines() {
    const owner = load(), r = root();
    if (!owner || !r) return null;
    const heldOn = (data) => data.flatMap((entry) => entry.coins.map((coin) => ({ address: entry.place.address, sompi: coin.amountSompi })));
    const lines = [];
    try {
      if (hasSetup()) lines.push({ id: "reset", kind: "reset", coins: heldOn(await readData(r, inheritanceResetItem(saved.generation))) });
      for (const id of vaults()) {
        const backup = await readBackup(id);
        const coins = [...backup.marker.map((coin) => ({ address: backup.markerAddress, sompi: coin.amountSompi })), ...heldOn(backup.data)];
        const own = inheritanceBeaconOwn(backup.beacon, backup.seal.bytes);
        if (own) coins.push({ address: inheritanceBeaconAddress(backup.trusted), sompi: sum(own.map((coin) => coin.amountSompi)) });
        lines.push({ id: String(id.raw), kind: "vault", vault: id, coins });
      }
    } catch { return null; }
    if (!still(owner)) return null;
    return lines.filter((line) => line.coins.length).map((line) => ({ ...line, sompi: sum(line.coins.map((coin) => coin.sompi)) }));
  }

  // MARK: Paying for it: a temporary address, filled by one ordinary send from the address picked (K WaitingPeriodManager.pay)

  const isFundTx = (coin, funding) => (funding.txId ? lower(coin.transactionId) === funding.txId : coin.amountSompi === big(funding.sompi));
  async function heldOn(at) { return sum(((await plain([at])).get(lower(at)) || []).map((coin) => coin.amountSompi)); }
  /** What was paid to a temporary address and isn't there yet: 0 once it landed, or when the network doesn't have it. */
  async function onItsWay(at) {
    const owner = load(), key = lower(at), funding = saved.fundings[key];
    if (!owner || !funding) return 0n;
    const hasLanded = async () => ((await plain([key])).get(key) || []).some((coin) => isFundTx(coin, funding));
    const forget = () => { if (still(owner) && saved.fundings[key]?.txId === funding.txId) { delete saved.fundings[key]; save(); } };
    if (await hasLanded()) { forget(); return 0n; }
    const age = now() - Number(funding.at);
    if (!funding.txId) { if (age > 10 * MINUTE) { forget(); return 0n; } return big(funding.sompi); }
    if (age < 2 * MINUTE) return big(funding.sompi);
    if (await engine.getMempoolEntry(funding.txId).catch(() => null)) return big(funding.sompi);
    if (await hasLanded()) { forget(); return 0n; }
    if (age <= 15 * MINUTE) return big(funding.sompi);
    forget();
    return 0n;
  }
  async function isFundingComing(at) {
    if (!saved.fundings[lower(at)]) return false;
    try { return (await onItsWay(at)) > 0n || saved.fundings[lower(at)] != null; } catch { return true; }
  }
  async function waitForFunding(at, needed, owner) {
    for (let tries = 0; tries < 300; tries += 1) {
      if (!still(owner)) throw signedOut();
      const have = await heldOn(at).catch(() => null);
      if (have != null && have >= needed) { delete saved.fundings[lower(at)]; save(); return; }
      await sleep(2_000);
    }
    throw fail("stillWaiting");
  }
  /** What an ordinary send pays over the least to go in at the network's rate: at most 0.1 KAS. */
  function extraFee(least, rate, moving, leftOver) {
    const storage = storageMass([moving + leftOver], leftOver > least ? [moving, leftOver - least] : [moving]);
    const extra = pricedFee(least, rate, 10n ** 18n, least > MOST_FEE ? least : MOST_FEE, storage) - least;
    return leftOver > least + extra ? extra : 0n;
  }
  /** Coins of exact amounts paid from a temporary KIP-22 address, filled first by one ordinary send (group 0). */
  async function pay(sends, fund, plan, payerIndex, owner) {
    const rate = await networkRate(4);
    const each = sends.map((send) => paymentFee(send, fund, rate)), fees = sum(each), coins = sum(sends.map((send) => send.sompi)), needed = coins + fees;
    // a payment for it that went out and isn't there yet counts: never paid twice
    const coming = await onItsWay(fund.address), onFund = await heldOn(fund.address), have = onFund + coming;
    const short = needed > have && coming === 0n ? (needed - have > 20_000_000n ? needed - have : 20_000_000n) : 0n;
    plan.sompi = coins; plan.fee = fees; plan.through = fund.address;
    if (fees > 50_000_000n) plan.note = `The network is busy right now, so the fee is higher than usual. You can wait for a quieter time and pay much less.${plan.note ? `\n\n${plan.note}` : ""}`;
    if (short > 0n) {
      const payers = (await Promise.resolve(deps.payers?.()).catch(() => [])) || [];
      const payer = payers.find((entry) => entry.index === payerIndex) || (payerIndex == null ? [...payers].filter((entry) => big(entry.balanceSompi) >= short + 5_000_000n).sort((a, b) => (big(b.balanceSompi) > big(a.balanceSompi) ? 1 : -1))[0] : null);
      if (!payer || !still(owner)) throw fail("notEnough");
      const paying = await heldOn(payer.address);
      if (paying <= short) throw fail("notEnough");
      const least = big(await Promise.resolve(deps.estimatePayFee?.({ index: payer.index, to: fund.address, amountSompi: short })).catch(() => null) ?? USUAL_FEE);
      const extra = extraFee(least, rate, short, paying - short), fee = least + extra, known = deps.estimatePayFee != null;
      if (!still(owner)) throw signedOut();
      plan.fee += fee;
      plan.from = [{ name: deps.ownAddressLabel?.(payer.address) || payer.label || "", address: payer.address, icon: "wallet" }];
      plan.fromCanChange = true;
      plan.steps.push({
        group: 0,
        async send() {
          if (!still(owner)) throw signedOut();
          const key = lower(fund.address), before = saved.fundings[key];
          // kept before it goes: K closed in between still knows there's one
          saved.fundings[key] = { txId: null, sompi: String(short + coming), at: now() };
          save();
          let txId;
          try { txId = await deps.payFrom({ index: payer.index, address: payer.address, to: fund.address, amountSompi: short, extraFeeSompi: extra, expectedFeeSompi: known ? fee : null }); } catch (error) {
            if (still(owner)) {
              // no answer: followed by its id, so another address never pays for the same again
              if (error?.code === SEND_OUTCOME_UNKNOWN && error.txid) saved.fundings[key].txId = lower(error.txid); else if (error?.code !== SEND_OUTCOME_UNKNOWN) { if (before) saved.fundings[key] = before; else delete saved.fundings[key]; }
              save();
            }
            throw error;
          }
          if (still(owner)) { saved.fundings[key].txId = lower(txId); save(); }
          await waitForFunding(fund.address, needed, owner);
          return lower(txId);
        },
      });
    } else if (coming > 0n) {
      const enough = needed < have ? needed : have, txId = saved.fundings[lower(fund.address)]?.txId || "";
      plan.from = [{ name: "Your payment, already on its way", address: fund.address, icon: "lock" }];
      plan.leavesYou = false;
      plan.steps.push({ group: 0, async send() { if (!still(owner)) throw signedOut(); await waitForFunding(fund.address, enough, owner); return txId; } });
    } else {
      plan.from = [{ name: "What's left of your last try", address: fund.address, icon: "lock" }];
    }
    const change = [];
    sends.forEach((send, at) => {
      plan.steps.push({
        group: 1,
        async send() {
          // a node that hasn't seen the one before it yet refuses this one: a moment, then again
          for (let tries = 1; ; tries += 1) {
            if (!still(owner)) throw signedOut();
            try {
              const node = ((await plain([fund.address])).get(lower(fund.address)) || []).filter((coin) => !isSpentHere(coinName(coin)));
              const known = new Set(node.map(coinName));
              const built = paymentTx(send, fund, [...node, ...change.filter((coin) => !known.has(coinName(coin)) && !isSpentHere(coinName(coin)))], each[at]);
              try { deps.markOwn?.(built.txId); } catch { /* fine */ }
              const txId = await (deps.submit ? deps.submit(built, "Vault backup") : submitBuilt(engine, built, { label: "Vault backup" }));
              markSpent(built);
              // its change pays for the next one before any node lists it
              if (built.model.outputs.length > send.outputs.length) change.push({ transactionId: lower(txId), index: send.outputs.length, amountSompi: built.model.outputs.at(-1).amount, blockDaaScore: 0n });
              send.sent();
              return lower(txId);
            } catch (error) {
              if (tries >= 8 || error?.code === SEND_OUTCOME_UNKNOWN || !still(owner)) throw error;
              await sleep(1_500);
            }
          }
        },
      });
    });
  }

  /** Where coins coming back go: a fresh quantum-resistant address kept for it until Kaspa lands there (never the Chatting
   *  Address, and never one that would tie two vaults together). Null when none could be checked. */
  async function homeForReturns() {
    const owner = load();
    if (saved.takeOut && validAddress(saved.takeOut)) {
      const there = await heldOn(saved.takeOut).catch(() => null);
      if (!still(owner)) return null;
      if (there === 0n) return saved.takeOut;
    }
    const fresh = await Promise.resolve(deps.freshQuantumAddress?.()).catch(() => null);
    if (!fresh?.address || !still(owner)) return null;
    saved.takeOut = lower(fresh.address);
    save();
    return saved.takeOut;
  }
  function usedTakeOutAddress(at) { if (saved.takeOut && saved.takeOut === lower(at)) { saved.takeOut = null; save(); } }

  /** A new vault left to `trusted` (a script): its whole backup, the Reset Address's too the first time, paid by the
   *  address picked. On the list once every coin went. `months`: its limit (or InheritanceID.testMinutes/testDay). */
  async function planCreate({ trusted, reset: newReset = null, months, payerIndex }) {
    const owner = load(), r = root();
    if (!owner || !r || isComingSoon) throw fail(isComingSoon ? "comingSoon" : "signedOut");
    await checkClock(true);
    // none here: never before knowing there are none on chain, and any made elsewhere since
    await restore();
    if (!still(owner)) throw signedOut();
    if (newReset && hasSetup()) { hasLooked = true; throw fail("foundEarlier"); }
    let setup = saved.generation;
    if (!hasSetup() && setup === 0 && newReset) setup = inheritanceFirstSetup(newReset);
    const known = scriptOf(saved.setups[setup]), reset = known || newReset;
    if (!reset) throw fail("notAnAddress");
    if (hex(reset) === hex(trusted)) throw fail("sameAddress");
    if (!known && isVault(addressOfScript(reset))) throw fail("vaultAddress");
    while (!known && setup < INHERITANCE_GENERATIONS - 1 && saved.owedSetups.includes(setup)) setup += 1;
    let setupData = await readData(r, inheritanceResetItem(setup));
    if (!known) {
      // another address's coins there (a try given up): the next setup, never one stream over two contents
      for (;;) {
        const expected = encodeInheritanceData(reset, r, inheritanceResetItem(setup), network);
        if (setup >= INHERITANCE_GENERATIONS - 1 || !expected) break;
        const pairs = setupData.map((entry, index) => [entry, expected[index]]);
        if (!pairs.some(([entry, amount]) => entry.coins.some((coin) => isInheritanceDataAmount(coin.amountSompi) && coin.amountSompi !== amount))) break;
        if (pairs.some(([entry, amount]) => entry.coins.some((coin) => coin.amountSompi === amount))) break;
        // one that can't be read and wasn't begun here may be a vault's: left alone, never sent back
        const isTry = saved.tried[setup] != null || !isMostlyThere(setupData);
        if (isTry && !saved.owedSetups.includes(setup)) { saved.owedSetups.push(setup); save(); }
        setup += 1;
        setupData = await readData(r, inheritanceResetItem(setup));
      }
    }
    if (!still(owner)) throw signedOut();
    // the same one again after a try that stopped goes on where that did
    const again = Object.keys(saved.unfinished).map((raw) => new InheritanceID(Number(raw)))
      .find((id) => id.generation === setup && id.months === months && hexOf(trustedScript(id)) === hex(trusted) && (known || saved.tried[setup] === hex(reset)));
    let id = again;
    if (!id) {
      const taken = new Set([...saved.vaults, ...saved.owedVaults, ...Object.keys(saved.unfinished).map(Number)].map((raw) => new InheritanceID(raw).place));
      let free = Array.from({ length: InheritanceID.slots }, (_, slot) => setup * InheritanceID.slots + slot).filter((place) => !taken.has(place));
      // nor one where a coin says there's a vault already
      const placeAt = new Map();
      for (const place of free) { const at = inheritanceMarkerAddress(InheritanceSeal.fromRoot(r, place, reset, network).bytes); if (at) placeAt.set(at, place); }
      const full = new Set([...(await plain([...placeAt.keys()])).keys()].map((at) => placeAt.get(at)));
      if (!still(owner)) throw signedOut();
      free = free.filter((place) => !full.has(place));
      const today = InheritanceClock.days.now(now());
      if (today > InheritanceID.lastDay) throw fail("clock");
      // any of them, not the first: after a reinstall nothing says which were used
      const unused = free.filter((place) => !saved.used.includes(place)), pool = unused.length ? unused : free;
      if (!pool.length) throw fail("tooMany");
      let place = pool[Math.floor(Math.random() * pool.length)];
      // nor, after a reinstall, a deleted vault's place: its funding address has been on chain, and paying from it again ties the two
      // together (K audit 2026-12-20). One that can't be checked keeps the pick above
      const foundUsed = new Set();
      for (const candidate of [...unused].sort(() => Math.random() - 0.5).slice(0, 8)) {
        const address = inheritanceFund(r, candidate, network)?.address;
        if (!address || !deps.history) continue;
        let used = null;
        try { const read = await deps.history(address, 5); used = read?.transactions?.length ? true : read?.complete ? false : null; } catch { used = null; }
        if (!still(owner)) throw signedOut();
        if (used === false) { place = candidate; break; }
        if (used == null) break;
        foundUsed.add(candidate);
      }
      // never one just found used: only one not checked, or proven unused (K audit 2026-12-21 L-Vaults). Every free one found used:
      // the pick stands rather than no vault at all
      if (foundUsed.has(place)) {
        const rest = free.filter((entry) => !foundUsed.has(entry)), restUnused = rest.filter((entry) => !saved.used.includes(entry)), from = restUnused.length ? restUnused : rest;
        if (from.length) place = from[Math.floor(Math.random() * from.length)];
      }
      id = InheritanceID.make({ generation: setup, slot: place % InheritanceID.slots, months, madeDay: Math.max(InheritanceID.firstDay, today), nonce: Math.floor(Math.random() * InheritanceID.nonces) });
    }
    const sealed = InheritanceSeal.fromRoot(r, id.place, reset, network);
    if (!id.isValid(network)) throw signedOut();
    const backup = await readBackup(id, trusted, sealed);
    // a setup in use has its Reset Address's coins; any gone missing aren't this vault's to pay for (`planRepair`)
    const sends = [...(known ? [] : missing(setupData, reset, r, inheritanceResetItem(setup))), ...payments(backup, r)];
    const fund = inheritanceFund(r, id.place, network);
    if (!still(owner) || !fund) throw signedOut();
    const plan = makePlan({
      headline: "Create an Inheritance Vault",
      note: "This is kept on chain as the vault's backup. It lets your account's words restore the vault, and its Trusted Address find it. It comes back when you delete the vault or reset.",
      to: { name: `${inheritanceText.title(id)}: Vault Backup`, address: null, icon: "lock" },
    });
    plan.groups = ["Payment for the backup", "Backup coins"];
    plan.isChained = true; plan.leavesYou = true; plan.madeInheritance = id;
    if (sends.length) await pay(sends, fund, plan, payerIndex, owner);
    const planned = setup, isAgain = Boolean(again);
    // given up while the Review was up, and some of it on its way back: worked out again
    plan.recheck = async () => {
      if (!still(owner)) throw signedOut();
      if (saved.owedVaults.includes(id.raw) || saved.owedSetups.includes(planned) || (isAgain && saved.unfinished[id.raw] == null)) throw fail("givenUp");
    };
    plan.onFirst = () => {
      if (!still(owner)) return;
      // before any of it is on chain: whatever this stops at can be finished, or taken back
      if (!known) saved.tried[setup] = hex(reset);
      saved.trusted[id.raw] = hex(trusted);
      saved.unfinished[id.raw] = now();
      if (!saved.used.includes(id.place)) saved.used.push(id.place);
      seals.set(id.place, sealed);
      contracts.delete(id.raw);
      isWanted(id);
      save();
    };
    plan.onEnd = (allSent) => { if (allSent && still(owner)) made(id); return null; };
    return plan;
  }
  /** Nothing of its backup is owed back any more. */
  function isWanted(id) {
    saved.owedVaults = saved.owedVaults.filter((raw) => raw !== id.raw);
    saved.owedSetups = saved.owedSetups.filter((setup) => setup !== id.generation);
    saved.owedFunds = saved.owedFunds.filter((place) => place !== id.place);
  }
  /** Its whole backup is out: on the list. */
  function made(id) {
    isWanted(id);
    if (saved.tried[id.generation] != null) {
      saved.setups[id.generation] = saved.tried[id.generation];
      delete saved.tried[id.generation];
      saved.generation = Math.max(saved.generation, id.generation);
    }
    delete saved.unfinished[id.raw];
    if (!saved.vaults.includes(id.raw)) saved.vaults.push(id.raw);
    saved.sentAt[id.raw] = now();
    if (!held.has(id.raw)) held.set(id.raw, new Map());
    save();
  }
  /** One that stopped halfway: all of it there after all is a vault; else, after a while, it comes back. */
  async function settleUnfinished() {
    const owner = account, r = root();
    if (!owner || !r) return;
    for (const raw of Object.keys(saved.unfinished).sort()) {
      const id = new InheritanceID(Number(raw)), reset = resetScript(id.generation);
      let left, gaps;
      try {
        left = payments(await readBackup(id), r);
        gaps = reset ? missing(await readData(r, inheritanceResetItem(id.generation)), reset, r, inheritanceResetItem(id.generation)) : null;
      } catch { continue; }
      if (!still(owner) || !gaps) continue;
      // being made this very moment, or tried again since
      const since = saved.unfinished[raw];
      if (acting || deps.isActing?.() || since == null) continue;
      if (!left.length && (!gaps.length || saved.setups[id.generation] != null)) made(id);
      else if (now() - since > 10 * MINUTE) {
        // what it was paid with isn't there yet
        const fund = inheritanceFund(r, id.place, network);
        if (fund && await isFundingComing(fund.address)) continue;
        if (!still(owner) || acting || saved.unfinished[raw] == null) continue;
        delete saved.unfinished[raw];
        saved.owedVaults.push(id.raw);
        if (!saved.owedFunds.includes(id.place)) saved.owedFunds.push(id.place);
        // its setup never came to be
        if (saved.setups[id.generation] == null && !saved.owedSetups.includes(id.generation)) saved.owedSetups.push(id.generation);
        save();
      }
    }
  }

  /** An empty vault for good: its backup back. Never while it holds Kaspa or a withdrawal is on its way to it. */
  async function planDelete(id) {
    const owner = load();
    if (!owner) throw signedOut();
    if (!contract(id)) throw fail(saved.goneAt[id.raw] != null ? "returning" : "signedOut");
    // another device's in the same place keeps what they share
    await restore();
    await confirmEmpty(id);
    if (!still(owner)) throw signedOut();
    // its history stays in Details
    void readHistory(id);
    const plan = await returns({ headline: "Delete for Good", note: "K can't find it again after this, so Kaspa sent to it later is lost. Its backup coin comes back to you.", owner, gone: [id], setups: [] });
    // Kaspa that arrived while the Review was up
    plan.recheck = () => confirmEmpty(id);
    return plan;
  }
  /** Everything this setup has on chain back, for a new Reset Address: only with every vault empty. */
  async function planReset() {
    const owner = load();
    if (!owner) throw signedOut();
    if (!hasSetup()) throw fail(saved.owedSetups.length ? "returning" : "signedOut");
    // another device's vaults go with it, so they're looked at too
    await restore();
    const gone = vaults(), setups = Object.keys(saved.setups).map(Number).sort((a, b) => a - b);
    for (const id of gone) await confirmEmpty(id);
    if (!still(owner)) throw signedOut();
    for (const id of gone) void readHistory(id);
    const plan = await returns({ headline: "Reset Inheritance Vaults", note: "You Can't Recover These Vaults After This\nK and your account's words can't find them again. Kaspa sent to one of their addresses later can be lost for good.", owner, gone, setups });
    plan.recheck = async () => {
      await restore();
      if (json(vaults().map((id) => id.raw).sort()) !== json(gone.map((id) => id.raw).sort())) throw fail("foundEarlier");
      for (const id of gone) await confirmEmpty(id);
    };
    return plan;
  }

  const isDust = (coins) => sum(coins.map((coin) => coin.amountSompi)) <= 3_000_000n;
  const plainBack = (place, coins) => (isDust(coins) ? null : { coins, isWhole: false, make: (list, home) => returnTx(list, place, home) });
  /** A vault's part, what was sent last first: while the rest is there, the words alone can take it back. */
  async function onChain(id) {
    const r = root(), sealed = seal(id);
    if (!r || !sealed) throw signedOut();
    const backupKey = inheritanceBackupKey(r, id.place, network), back = [], trusted = trustedScript(id);
    // another vault in the same place (made on another device) may be told by the same coins
    const isShared = vaults().some((other) => other.raw !== id.raw && other.place === id.place && hexOf(trustedScript(other)) === hexOf(trusted));
    if (!isShared && trusted) {
      const at = inheritanceBeaconAddress(trusted), own = at ? inheritanceBeaconOwn((await plain([at])).get(at) || [], sealed.bytes) : null;
      if (own) back.push({ coins: own, isWhole: true, make: (list, home) => takeInheritanceBeacon(list, { trusted, seal: sealed, backupKey, to: scriptPublicKeyFromAddress(home) }) });
    }
    for (const entry of await readData(r, inheritanceTrustedItem(id))) { const item = plainBack(entry.place, entry.coins); if (item) back.push(item); }
    const marker = inheritanceMarkerAddress(sealed.bytes);
    if (marker) {
      const coins = ((await plain([marker])).get(marker) || []).filter((coin) => coin.amountSompi === inheritanceMarkerAmount(id));
      if (!isDust(coins)) back.push({ coins: coins.slice(0, 20), isWhole: false, make: (list, home) => takeInheritanceMarker(list, { seal: sealed, backupKey, to: scriptPublicKeyFromAddress(home) }) });
    }
    return back;
  }
  async function fundOnChain(number) {
    const r = root(), fund = r && inheritanceFund(r, number, network);
    if (!fund) throw signedOut();
    const item = plainBack(fund, (await plain([fund.address])).get(fund.address) || []);
    return item ? [item] : [];
  }
  async function setupOnChain(setup) {
    const r = root();
    if (!r) throw signedOut();
    return (await readData(r, inheritanceResetItem(setup))).map((entry) => plainBack(entry.place, entry.coins)).filter(Boolean);
  }
  /** Off the list, with what of them is still on chain on its way back. */
  function letGo(gone, setups) {
    for (const id of gone) {
      saved.vaults = saved.vaults.filter((raw) => raw !== id.raw);
      // its Trusted Address is kept until it's all back: it takes it
      if (!saved.owedVaults.includes(id.raw)) saved.owedVaults.push(id.raw);
      if (!saved.owedFunds.includes(id.place)) saved.owedFunds.push(id.place);
      held.delete(id.raw);
      const made = contract(id);
      if (made) saved.gone = [...saved.gone, ...days(id).map((day) => address(made, day)).filter(Boolean)];
      delete saved.days[id.raw]; delete saved.holding[id.raw]; delete saved.emptySince[id.raw];
      saved.markerSeen = saved.markerSeen.filter((raw) => raw !== id.raw);
      saved.goneAt = Object.fromEntries(Object.entries(saved.goneAt).filter(([, at]) => now() - at < DAY));
      saved.goneAt[id.raw] = now();
    }
    for (const setup of setups) {
      saved.tried[setup] = saved.setups[setup];
      delete saved.setups[setup];
      if (!saved.owedSetups.includes(setup)) saved.owedSetups.push(setup);
      const fund = INHERITANCE_RESET_FUNDS + setup;
      if (!saved.owedFunds.includes(fund)) saved.owedFunds.push(fund);
      saved.generation = Math.min(Math.max(saved.generation, setup + 1), INHERITANCE_GENERATIONS - 1);
      needsBackup = false;
    }
    save();
  }
  /** Deleted, or reset, on another device with the same words: nothing of its backup is left and it holds nothing. Seen
   *  twice, a minute apart beside the rest of its setup, an hour when the whole setup is gone, and never one being made. */
  async function forgetDeleted() {
    const owner = account, r = root();
    if (!owner || !r || !hasSetup()) return;
    const isSettled = (name, wait) => { const since = deletedSince.get(name) ?? now(); deletedSince.set(name, since); return now() - since >= wait; };
    const recent = (name) => now() - (Number(saved.sentAt[name]) || 0) < 15 * MINUTE;
    for (const setup of [...new Set([...vaults().map((id) => id.generation), ...Object.keys(saved.setups).map(Number)])].sort((a, b) => a - b)) {
      const mine = vaults().filter((id) => id.generation === setup);
      if (mine.some((id) => saved.unfinished[id.raw] != null || recent(id.raw)) || recent(`reset${setup}`)) continue;
      let reset;
      try { reset = await readData(r, inheritanceResetItem(setup)); } catch { continue; }
      if (!still(owner)) return;
      const isSetupThere = reset.some((entry) => entry.coins.length);
      const without = [];
      for (const id of mine) {
        let backup;
        try { backup = await readBackup(id); } catch { return; }
        if (!still(owner)) return;
        const halves = inheritanceBeaconMissing(backup.beacon, backup.seal.bytes).length;
        // only one whose marker this computer has seen on chain: one just made reads empty too
        if (saved.markerSeen.includes(id.raw) && !backup.marker.length && backup.data.every((entry) => !entry.coins.length) && halves * INHERITANCE_BEACON_EACH >= inheritanceBeaconAmounts(backup.seal.bytes).length) without.push(id);
        else deletedSince.delete(String(id.raw));
      }
      if (isSetupThere) {
        deletedSince.delete(`s${setup}`);
        for (const id of without) {
          if (!isSettled(String(id.raw), 50_000)) continue;
          try { await confirmEmpty(id); } catch { continue; }
          if (!still(owner)) return;
          log("one deleted on another device left the list");
          letGo([id], []);
        }
      } else if (without.length === mine.length && isSettled(`s${setup}`, HOUR)) {
        for (const id of mine) { try { await confirmEmpty(id); } catch { return; } if (!still(owner)) return; }
        log(`setup ${setup} was reset on another device`);
        letGo(mine, [setup]);
      }
    }
  }
  async function returns({ headline, note, owner, gone, setups }) {
    const back = [];
    for (const id of gone) back.push(...await onChain(id), ...await fundOnChain(id.place));
    for (const setup of setups) back.push(...await fundOnChain(INHERITANCE_RESET_FUNDS + setup), ...await setupOnChain(setup));
    // a fresh quantum-protected address, always: two vaults' coins back on one address would tie them together
    const home = await homeForReturns();
    if (!home || !still(owner)) throw fail("noNode");
    const plan = makePlan({ headline, note, to: { name: deps.ownAddressLabel?.(home) || "Fresh Quantum-Resistant Address", address: home, icon: "wallet" } });
    plan.from = [{ name: "Vault Backup", address: null, icon: "lock" }];
    plan.groups = ["Your vault backup back to you"];
    for (const item of back) {
      const coins = item.coins.filter((coin) => !isSpentHere(coinName(coin)));
      if ((coins.length !== item.coins.length && item.isWhole) || isDust(coins)) continue;
      const built = item.make(coins, home);
      plan.add(built);
      plan.steps.push(step(0, built, { owner, label: "Vault backup back" }));
    }
    // once the first coin is on its way back: one that couldn't go forgets nothing
    plan.afterFirst = () => { if (still(owner)) letGo(gone, setups); };
    plan.onEnd = () => { usedTakeOutAddress(home); remind(); return null; };
    return plan;
  }
  /** Kaspa left on a temporary address, there an hour: a try that ended before anything of it was kept. True when there's
   *  one too new to take back. */
  async function checkFunds({ all = false } = {}) {
    const owner = account, r = root();
    if (!owner || !r || (!all && now() - fundsCheckedAt <= HOUR)) return false;
    const isWide = all || !saved.fundsLooked;
    let numbers = new Set(Object.keys(saved.unfinished).map((raw) => new InheritanceID(Number(raw)).place));
    if (isWide) numbers = new Set(Array.from({ length: INHERITANCE_RESET_FUNDS + INHERITANCE_GENERATIONS }, (_, n) => n));
    else for (const setup of new Set([...Object.keys(saved.setups), ...Object.keys(saved.tried)].map(Number))) {
      for (let place = setup * InheritanceID.slots; place < (setup + 1) * InheritanceID.slots; place += 1) numbers.add(place);
      numbers.add(INHERITANCE_RESET_FUNDS + setup);
    }
    const numberOf = new Map();
    for (const number of numbers) { const fund = inheritanceFund(r, number, network); if (fund && !numberOf.has(fund.address)) numberOf.set(fund.address, number); }
    let found;
    try { found = await plain([...numberOf.keys()]); } catch { return false; }
    if (!still(owner)) return false;
    // a little is what a payment leaves over
    const some = [...found].filter(([, coins]) => sum(coins.map((coin) => coin.amountSompi)) > 25_000_000n);
    let isYoung = false;
    if (some.length) {
      const score = big(await engine.currentVirtualDaaScore().catch(() => null));
      if (score <= 36_000n || !still(owner)) return false;
      for (const [at, coins] of some) {
        const number = numberOf.get(at);
        if (number == null || saved.owedFunds.includes(number)) continue;
        if (!coins.every((coin) => coin.blockDaaScore < score - 36_000n)) { isYoung = true; continue; }
        saved.owedFunds.push(number);
        save();
      }
    }
    fundsCheckedAt = now();
    if (isWide && !isYoung && !saved.fundsLooked) { saved.fundsLooked = true; save(); }
    return isYoung;
  }
  /** What a delete, a reset or a given-up vault couldn't finish, until none of it is left on chain. */
  async function settleReturns() {
    const owner = account, r = root();
    if (!owner || !r) return;
    let home = null;
    const send = async (all) => {
      for (const item of all) {
        // an action began meanwhile: what it just paid in isn't left over
        if (acting || deps.isActing?.()) return;
        const coins = item.coins.filter((coin) => !isSpentHere(coinName(coin)));
        if ((coins.length !== item.coins.length && item.isWhole) || isDust(coins)) continue;
        if (!home) home = await homeForReturns();
        if (!still(owner) || !home) continue;
        try { await step(0, item.make(coins, home), { owner, label: "Vault backup back" }).send(); } catch (error) { log(`coin not given back: ${error?.message || error}`); }
        if (!still(owner)) return;
      }
    };
    for (const raw of [...saved.owedVaults]) {
      const id = new InheritanceID(raw);
      // half of what tells the one it's left to can't be taken back alone: what was to pay for the other half is still on
      // the temporary address
      try {
        const backup = await readBackup(id), halves = beaconPayments(backup), fund = inheritanceFund(r, id.place, network);
        if (halves.length === 1 && fund) {
          const coins = ((await plain([fund.address])).get(fund.address) || []).filter((coin) => !isSpentHere(coinName(coin)));
          if (still(owner) && coins.length) {
            await step(0, paymentTx(halves[0], fund, coins), { owner, label: "Vault backup" }).send().catch(() => {});
            if (!still(owner)) return;
            continue;
          }
        }
      } catch { /* read below */ }
      let all;
      try { all = await onChain(id); } catch { continue; }
      if (!still(owner)) return;
      if (!all.length) { saved.owedVaults = saved.owedVaults.filter((entry) => entry !== raw); delete saved.trusted[raw]; contracts.delete(raw); save(); }
      else {
        await send(all);
        // two vaults' coins never on one address
        if (saved.owedVaults.length > 1 && still(owner) && home) { usedTakeOutAddress(home); home = null; }
      }
      if (!still(owner)) return;
    }
    const busy = () => [...saved.owedVaults, ...Object.keys(saved.unfinished).map(Number)].map((raw) => new InheritanceID(raw));
    for (const number of [...saved.owedFunds]) {
      if (busy().some((id) => id.place === number)) continue;
      let all;
      try { all = await fundOnChain(number); } catch { continue; }
      if (!still(owner)) return;
      if (!all.length) {
        const fund = inheritanceFund(r, number, network);
        if (fund && await isFundingComing(fund.address)) continue;
        if (!still(owner)) return;
        saved.owedFunds = saved.owedFunds.filter((entry) => entry !== number);
        save();
      } else await send(all);
      if (!still(owner)) return;
    }
    for (const setup of [...saved.owedSetups]) {
      if (busy().some((id) => id.generation === setup)) continue;
      let all;
      // another device finished one with the same words and Reset Address: the coins that say it are its backup too, and this setup
      // is one with a vault in it (K audit 2026-12-31). No answer: nothing is taken back, and it's asked again
      const reset = typeof saved.tried[setup] === "string" ? saved.tried[setup] : null;
      if (reset) {
        let hasOther;
        try { hasOther = await hasAnotherVault(setup, reset); } catch { continue; }
        if (!still(owner)) return;
        if (hasOther) {
          saved.owedSetups = saved.owedSetups.filter((entry) => entry !== setup);
          saved.setups[setup] = reset;
          delete saved.tried[setup];
          saved.generation = Math.max(saved.generation, setup);
          save();
          log(`setup ${setup} has a vault made on another device, kept`);
          try { await restore(); } catch { /* found on the next look */ }
          if (!still(owner)) return;
          continue;
        }
      }
      try { all = await setupOnChain(setup); } catch { continue; }
      if (!still(owner)) return;
      if (!all.length) { saved.owedSetups = saved.owedSetups.filter((entry) => entry !== setup); delete saved.tried[setup]; save(); } else await send(all);
      if (!still(owner)) return;
    }
  }
  /** Whether a setup holds a vault this device didn't make: a marker at one of its places, with that vault's own coins there,
   *  scrambled with these words (anyone it's left to can send a marker). */
  async function hasAnotherVault(setup, reset) {
    const r = root();
    if (!r) return false;
    const slotOf = new Map();
    for (let slot = 0; slot < InheritanceID.slots; slot += 1) { const at = inheritanceMarkerAddress(InheritanceSeal.fromRoot(r, setup * InheritanceID.slots + slot, unhex(reset), network).bytes); if (at) slotOf.set(at, slot); }
    const own = new Set([...saved.owedVaults, ...Object.keys(saved.unfinished).map(Number), ...Object.keys(saved.goneAt).map(Number)]);
    const named = [];
    for (const [at, coins] of await plain([...slotOf.keys()])) if (slotOf.has(at)) named.push(...inheritanceMarkerIds(coins, setup, slotOf.get(at), { most: 16, network }).filter((id) => !own.has(id.raw)));
    for (const id of named) {
      // all of it: one nobody can finish or read would bring a setup the owner reset back, every time
      if (said(await readData(r, inheritanceTrustedItem(id)), r, inheritanceTrustedItem(id))) return true;
    }
    return false;
  }
  /** Everything of the backup that isn't on chain: the Reset Address's part, then each vault's, every one paid from an
   *  address of its own. Without what was only just sent. */
  async function missingParts() {
    const r = root();
    if (!r || !hasSetup()) throw signedOut();
    const isRecent = (name) => now() - (Number(saved.sentAt[name]) || 0) < 10 * MINUTE, mine = vaults(), parts = [];
    for (const setup of [...new Set([...mine.map((id) => id.generation), saved.generation])].sort((a, b) => a - b)) {
      const reset = resetScript(setup);
      if (!reset || isRecent(`reset${setup}`) || mine.some((id) => id.generation === setup && isRecent(String(id.raw)))) continue;
      parts.push({ id: null, name: `reset${setup}`, fund: INHERITANCE_RESET_FUNDS + setup, sends: missing(await readData(r, inheritanceResetItem(setup)), reset, r, inheritanceResetItem(setup)) });
    }
    for (const id of mine) if (!isRecent(String(id.raw))) parts.push({ id, name: String(id.raw), fund: id.place, sends: payments(await readBackup(id), r) });
    return parts.filter((part) => part.sends.length);
  }
  /** Whether the account's words would bring everything back: looked at every hour, said once it's been missing a while. */
  async function checkBackup() {
    const owner = account;
    if (!owner || !hasSetup() || now() - backupCheckedAt <= HOUR) return;
    let parts;
    try { parts = await missingParts(); } catch { return; }
    if (!still(owner)) return;
    if (parts.length) {
      missingSince ??= now();
      missingSompi = parts[0].sends.reduce((total, send) => total + send.sompi + 1_000_000n, 25_000_000n);
      needsBackup = now() - missingSince > MINUTE;
    } else { missingSince = null; needsBackup = false; backupCheckedAt = now(); }
    changed();
  }
  /** What's missing of the backup, sent again: one part at a time, each with a payment and an address of its own. */
  async function planRepair(payerIndex) {
    const owner = load(), r = root();
    if (!owner || !r) throw signedOut();
    const part = (await missingParts())[0] || null;
    if (!still(owner)) throw signedOut();
    const name = part?.id ? `${inheritanceText.title(part.id)}: Vault Backup` : "Vault Backup";
    const plan = makePlan({ headline: "Back Up Again", note: "", to: { name, address: null, icon: "lock" } });
    plan.groups = ["Payment for the backup", "Backup coins"];
    plan.isChained = true; plan.leavesYou = true;
    if (part) {
      const fund = inheritanceFund(r, part.fund, network);
      if (!fund) throw signedOut();
      await pay(part.sends, fund, plan, payerIndex, owner);
    }
    plan.onEnd = (allSent) => {
      if (!allSent || !still(owner)) return null;
      if (part) { saved.sentAt[part.name] = now(); save(); }
      needsBackup = false; backupCheckedAt = 0; changed();
      return null;
    };
    return plan;
  }

  // MARK: Restoring: the account's words and the UTXO set alone

  /** Scan for Past Vaults: this account's, and any left to it, now. "found" | "nothing" | "returning" | "recentDay". */
  async function scanForPast() {
    const owner = load();
    if (!owner) throw signedOut();
    await restore();
    const found = vaults().length > 0 || hasSetup();
    if (!still(owner)) throw signedOut();
    hasLooked = true;
    await refreshLeft({ look: true });
    if (!still(owner)) throw signedOut();
    tellReady();
    const isFundYoung = await checkFunds({ all: true }), isSetupYoung = await noteBrokenSetups();
    if (!still(owner)) throw signedOut();
    const isOwed = saved.owedFunds.length > 0 || saved.owedSetups.length > 0 || saved.owedVaults.length > 0;
    if (found || isOwed) void run();
    changed();
    if (found || left().length) return "found";
    return isOwed || Object.keys(saved.unfinished).length ? "returning" : isFundYoung || isSetupYoung ? "recentDay" : "nothing";
  }
  /** What's left of a first vault that was never finished: Reset Address coins that don't read as a whole, a day old or
   *  more, with no vault known under them. They come back. True when there's one too new to take back. */
  async function noteBrokenSetups() {
    const owner = account, r = root();
    if (!owner || !r) return false;
    let isYoung = false;
    const setupOf = new Map();
    for (let setup = 0; setup < INHERITANCE_GENERATIONS; setup += 1) for (const place of inheritanceDataPlaces(r, inheritanceResetItem(setup), network)) if (!setupOf.has(place.address)) setupOf.set(place.address, setup);
    let found;
    try { found = await plain([...setupOf.keys()]); } catch { return false; }
    const score = big(await engine.currentVirtualDaaScore().catch(() => null));
    if (!found.size || score <= 864_000n) return false;
    for (const setup of [...new Set([...found.keys()].map((at) => setupOf.get(at)))].sort((a, b) => a - b)) {
      let data;
      try { data = await readData(r, inheritanceResetItem(setup)); } catch { return isYoung; }
      if (!still(owner)) return isYoung;
      const coins = data.flatMap((entry) => entry.coins).filter((coin) => isInheritanceDataAmount(coin.amountSompi));
      // most of it there: a vault whose backup lost a piece, never one that wasn't finished
      if (data.filter((entry) => entry.coins.length).length * 2 > data.length) continue;
      if (!coins.length || said(data, r, inheritanceResetItem(setup))) continue;
      const hasVault = [...saved.vaults, ...saved.owedVaults, ...Object.keys(saved.unfinished).map(Number)].some((raw) => new InheritanceID(raw).generation === setup);
      if (hasVault || saved.setups[setup] != null || saved.tried[setup] != null || saved.owedSetups.includes(setup)) continue;
      if (!coins.every((coin) => coin.blockDaaScore < score - 864_000n)) { isYoung = true; continue; }
      saved.owedSetups.push(setup);
      save();
    }
    return isYoung;
  }
  /** Every setup whose Reset Address is all there, each of its vaults by the coins at its place, that vault's Trusted
   *  Address, and where its Kaspa is. What isn't here is put on the list. True when there was any. */
  async function restore() {
    const owner = load(), r = root();
    if (!owner || !r) throw signedOut();
    const mine = { ...saved.setups }, setupOf = new Map();
    // one being made or given back here isn't one to find
    for (let setup = 0; setup < INHERITANCE_GENERATIONS; setup += 1) {
      if (mine[setup] != null || saved.tried[setup] != null || saved.owedSetups.includes(setup)) continue;
      const place = inheritanceKeyPlace(inheritanceDataKey(r, inheritanceResetItem(setup), 0, network));
      if (place) setupOf.set(place.address, setup);
    }
    const there = [...(await plain([...setupOf.keys()])).keys()].map((at) => setupOf.get(at)).sort((a, b) => a - b);
    const resets = new Map(Object.entries(mine).map(([setup, reset]) => [Number(setup), unhex(reset)]));
    for (const setup of there) {
      const data = await readData(r, inheritanceResetItem(setup)), reset = said(data, r, inheritanceResetItem(setup));
      if (!reset) { log(`restore: setup ${setup} has ${data.filter((entry) => entry.coins.length).length} of ${INHERITANCE_DATA_COINS} coins, unread`); continue; }
      resets.set(setup, reset);
    }
    const isKnown = (id) => (saved.goneAt[id.raw] != null && now() - saved.goneAt[id.raw] < DAY) || saved.vaults.includes(id.raw) || saved.owedVaults.includes(id.raw) || saved.unfinished[id.raw] != null;
    const trusted = new Map();
    for (const [setup, reset] of resets) {
      const places = new Map();
      for (let slot = 0; slot < InheritanceID.slots; slot += 1) { const at = inheritanceMarkerAddress(InheritanceSeal.fromRoot(r, setup * InheritanceID.slots + slot, reset, network).bytes); if (at) places.set(at, slot); }
      // anyone it's left to can send a coin there too: only one whose Trusted Address is there, scrambled with these words
      const named = [];
      for (const [at, coins] of await plain([...places.keys()])) if (places.has(at)) named.push(...inheritanceMarkerIds(coins, setup, places.get(at), { most: 16, network }).filter((id) => !isKnown(id)));
      if (!still(owner)) return false;
      const asked = named.map((id) => ({ id, places: inheritanceDataPlaces(r, inheritanceTrustedItem(id), network) }));
      const found = await plain(asked.flatMap((item) => item.places.map((place) => place.address)));
      for (const item of asked) {
        const data = item.places.map((place) => ({ place, coins: found.get(place.address) || [] }));
        const script = said(data, r, inheritanceTrustedItem(item.id));
        if (!script) { log(`restore: place ${item.id.place} has ${data.filter((entry) => entry.coins.length).length} of ${INHERITANCE_DATA_COINS} coins, unread`); continue; }
        trusted.set(item.id.raw, script);
      }
      if (!still(owner)) return false;
    }
    // as it is now: another look, or a vault made, may have come first
    const found = [...trusted].filter(([raw]) => !isKnown(new InheritanceID(raw)));
    // one before the setup in use, with nothing in it, is one that was reset
    const fresh = [...resets].filter(([setup]) => saved.setups[setup] == null && saved.tried[setup] == null && !saved.owedSetups.includes(setup) && (setup >= saved.generation || found.some(([raw]) => new InheritanceID(raw).generation === setup)));
    if (!fresh.length && !found.length) return false;
    log(`restore: ${found.length} vaults`);
    for (const [setup, reset] of fresh) saved.setups[setup] = hex(reset);
    saved.generation = Math.max(...fresh.map(([setup]) => setup), saved.generation);
    for (const [raw, script] of found) {
      const id = new InheritanceID(raw);
      saved.trusted[raw] = hex(script);
      saved.vaults.push(raw);
      if (!saved.used.includes(id.place)) saved.used.push(id.place);
    }
    save();
    if (found.length) await refresh({ all: true });
    return true;
  }

  // MARK: Reminders: three months (with a limit of six or more; owner, 2026-12-30), a month, a week and a day before a vault ends, and the day it does; for one left to someone here, the
  // day it ends. The nearest few, delivered as notices when their moment comes while K is open (iOS schedules them).

  function remind() {
    if (!account || !(saved.vaults.length || saved.left.length || hasLooked)) return;
    const all = [], others = [], unread = [];
    for (const id of vaults()) {
      const sums = held.get(id.raw);
      if (!sums) { unread.push(`${id.raw}-`); continue; }
      const main = endDay(id);
      if (main == null || id.clock.isOver(main, now()) || !sums.has(main)) continue;
      const add = (day, sompi, name) => {
        const amount = inheritanceAmount(sompi);
        for (const before of [90, 30, 7, 1]) if (before < id.limitDays && (before < 90 || id.limitDays >= 180)) all.push({ id: `${id.raw}-${name}${before}`, at: id.clock.date(day - before), title: INHERITANCE_TEXT.remindTitle, body: INHERITANCE_TEXT.remindBody(amount, inheritanceText.day(day, id.clock)) });
        all.push({ id: `${id.raw}-${name}0`, at: id.clock.date(day), title: INHERITANCE_TEXT.endedTitle, body: INHERITANCE_TEXT.endedBody(amount) });
      };
      add(main, sums.get(main), "");
      // a smaller part that ends first has its own, unless it's next to nothing
      const sooner = [...sums].filter(([day, sompi]) => day < main && !id.clock.isOver(day, now()) && sompi > 100_000_000n).sort((a, b) => a[0] - b[0])[0];
      if (sooner) add(sooner[0], sooner[1], "sooner-");
    }
    for (const item of saved.left) {
      const name = `claim-${leftId(item).slice(-24)}`;
      if (!leftHeld.has(leftId(item))) { unread.push(name); continue; }
      const day = leftStanding(item)?.day, vault = leftVault(item);
      if (day == null) continue;
      others.push({ id: name, at: vault.clock.claimable(day) + (vault.clock === InheritanceClock.days ? HOUR : 10_000), title: INHERITANCE_TEXT.mayBeReadyTitle, body: INHERITANCE_TEXT.mayBeReadyBody });
    }
    // theirs never push out the owner's own
    const nearest = (some, most) => some.filter((reminder) => reminder.at > now() + MINUTE).sort((a, b) => a.at - b.at).slice(0, most);
    const kept = saved.reminders.filter((reminder) => unread.some((prefix) => reminder.id.startsWith(prefix)));
    const next = [...nearest(all, 12), ...nearest(others, 4), ...kept];
    if (json(next) !== json(saved.reminders)) { saved.reminders = next; save(); }
  }
  /** The ones whose moment has come. */
  function deliverReminders() {
    if (!account || !saved.reminders.length || deps.notificationsEnabled?.() === false) return;
    const due = saved.reminders.filter((reminder) => reminder.at <= now());
    if (!due.length) return;
    saved.reminders = saved.reminders.filter((reminder) => reminder.at > now());
    save();
    for (const reminder of due) if (now() - reminder.at < DAY) deps.notify?.({ id: `inheritance-${reminder.id}`, title: reminder.title, body: reminder.body, targetKind: "covenants", targetId: "inheritance" });
  }

  // MARK: Sending a plan (K VaultRun)

  /** Sends a plan's steps one after another: `onChange(state)` as each goes. Resolves with the state:
   *  `{ states: ["waiting"|"working"|{sent}|{failed}], isBusy, succeeded, allSent, error, outcome, isUnsure, nothingWent, isSlow }`. */
  async function runPlan(plan, onChange = () => {}) {
    const state = { states: plan.steps.map(() => "waiting"), isBusy: true, succeeded: false, allSent: false, error: null, outcome: null, isUnsure: false, nothingWent: false, isSlow: false };
    const tell = () => { try { onChange(state); } catch { /* the screen's own */ } };
    acting = true;
    tell();
    try {
      try { await plan.recheck?.(); } catch (error) { state.error = errorText(error); state.nothingWent = true; return state; }
      let sent = 0;
      // before anything goes, so what stops halfway is known
      plan.onFirst?.();
      if (!plan.steps.length) plan.afterFirst?.();
      for (const [index, item] of plan.steps.entries()) {
        state.states[index] = "working";
        tell();
        const slow = typeof setTimeout === "function" ? setTimeout(() => { state.isSlow = true; tell(); }, 8_000) : null;
        try {
          const txId = await item.send();
          state.states[index] = { sent: txId };
          if (sent === 0) plan.afterFirst?.();
          sent += 1;
        } catch (error) {
          const message = errorText(error);
          if (error?.code === SEND_OUTCOME_UNKNOWN) state.isUnsure = true;
          state.nothingWent = error?.code === "stillWaiting" ? false : sent === 0 && !state.isUnsure;
          state.states[index] = { failed: message };
          state.error = message;
          if (plan.isChained) break;
        } finally { if (slow) clearTimeout(slow); state.isSlow = false; }
        tell();
      }
      state.allSent = sent === plan.steps.length;
      if (sent > 0 || !plan.steps.length) state.outcome = plan.onEnd?.(state.allSent) ?? null;
      // some of it out, each on its own: over, and the list says which didn't go
      state.succeeded = state.allSent || (sent > 0 && !plan.isChained);
      return state;
    } finally {
      acting = false;
      state.isBusy = false;
      tell();
      changed();
      void run();
    }
  }

  /** A Trusted Address typed or scanned: `{ script, problem }`. Never one of this account's own, nor a vault's. */
  function trustedCheck(text, { reset = null } = {}) {
    const typed = lower(text);
    if (!typed) return { script: null, problem: null };
    if (!validAddress(typed)) return { script: null, problem: INHERITANCE_FAILURES.notAnAddress };
    if (typed === lower(account) || deps.isOwnAddress?.(typed) || isVault(typed)) return { script: null, problem: INHERITANCE_FAILURES.ownAccount };
    const script = scriptPublicKeyFromAddress(typed);
    // never the Reset Address too
    if (reset && hex(reset) === hex(script)) return { script: null, problem: INHERITANCE_FAILURES.sameAddress };
    return { script, problem: null };
  }
  /** A Reset Address typed: `{ script, problem, isOwn }`. Any address will do; one of this account's own is said to. */
  function resetCheck(text, trustedText = "") {
    const typed = lower(text);
    if (!typed) return { script: null, problem: null, isOwn: false };
    if (!validAddress(typed)) return { script: null, problem: INHERITANCE_FAILURES.notAnAddress, isOwn: false };
    const script = scriptPublicKeyFromAddress(typed);
    if (isVault(typed)) return { script: null, problem: INHERITANCE_FAILURES.vaultAddress, isOwn: false };
    if (lower(trustedText) && hexOf(scriptPublicKeyFromAddress(lower(trustedText))) === hex(script)) return { script: null, problem: INHERITANCE_FAILURES.sameAddress, isOwn: false };
    return { script, problem: null, isOwn: typed === lower(account) || Boolean(deps.isOwnAddress?.(typed)) };
  }

  return {
    // reading
    load, run, refresh, lookAgain, refreshLeft, reload, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    reset() { loopOn = false; account = null; clear(); changed(); },
    isComingSoon: () => isComingSoon, hasLooked: () => hasLooked, isActing: () => acting,
    vaults: () => { load(); return vaults(); }, left: () => { load(); return left(); }, isWatched, hasSetup: () => { load(); return hasSetup(); },
    generation: () => saved.generation, resetAddress: () => addressOfScript(scriptOf(saved.setups[saved.generation])),
    trustedAddress: (id) => addressOfScript(trustedScript(id)), contract, leftContract, leftId, leftVault,
    balance, standing, leftStanding, leftHeld: (item) => leftHeld.get(leftId(item)) ?? null, endDay, canCheckIn,
    totalSompi: () => { load(); return totalSompi(); }, needsLook: () => { load(); return needsLook(); }, readyCount: () => { load(); return readyCount(); },
    needsBackup: () => needsBackup, missingSompi: () => missingSompi, mostSompi: (first) => inheritanceMostSompi(first), busyExtra,
    // send guards
    refusal, isVaultAddress, hasEnded, depositNote, addresses, goneAddresses: () => [...saved.gone],
    // screens
    depositAddress, addressLines,
    /** The day Kaspa sent in now would end on, by what's held: a Receive showing another (a check-in elsewhere) works it out again. */
    depositDay: (id) => { const sums = held.get(id.raw); return sums ? inheritanceDepositDay(sums, { today: id.clock.now(now()), whole: InheritanceID.firstDays(id.months), isTest: id.isTest }) : null; }, addressBalances, backupLines, moves: (id) => { load(); return moves(id); }, allMoves: () => { load(); return [...saved.moves]; },
    readHistory, lookUp, stopFollowing, scanForPast, trustedCheck, resetCheck,
    reminders: () => [...saved.reminders],
    // actions
    planCheckIn, planEnd, planClaim, planCreate, planDelete, planReset, planRepair, runPlan, restore,
  };
}

/** The pushes of a script, in order (null for an opcode that pushes nothing it says). */
function readPushes(script) {
  const out = [];
  let at = 0;
  while (at < script.length) {
    const op = script[at];
    let length = 0, head = 1;
    if (op >= 1 && op <= 75) length = op;
    else if (op === 0x4c) { length = script[at + 1]; head = 2; }
    else if (op === 0x4d) { length = script[at + 1] | (script[at + 2] << 8); head = 3; }
    else if (op === 0x4e) { length = (script[at + 1] | (script[at + 2] << 8) | (script[at + 3] << 16)) + script[at + 4] * 16_777_216; head = 5; }
    else { out.push(null); at += 1; continue; }
    if (at + head + length > script.length) return out;
    out.push(script.slice(at + head, at + head + length));
    at += head + length;
  }
  return out;
}
