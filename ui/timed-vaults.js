// Timed Vaults (K 5.6 WaitingPeriodManager.swift, VaultRecovery.swift; owner 2026-12-14, replacing Waiting Period, which K
// deleted in 5.6): this account's vaults, what each holds, the withdrawals on hold, the backup on chain that brings them all
// back from the words, and every action's plan (its exact transactions, shown on a Review before anything goes). Testnet
// only: on mainnet a Timed Vault is Coming Soon (K WaitingPeriodManager.isComingSoon).
//
// The contracts and every transaction are engine/timed-vault.js (byte for byte K's), the backup coins
// engine/timed-vault-data.js. Nothing here is iOS-only: no Face ID, reminders, widgets, push or Keychain. The Recovery
// Phrase is never kept: only its two public keys and the Trusted Address's script, per setup.
//
// ─── API ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// createTimedVaults(deps, { storage = localStorage, now = Date.now, sleep, loop = true, chainLength = 1000 }) -> manager
//
// deps (only `engine` and `account` are required; the rest have defaults or are left out):
//   engine            KaspaEngine (engine/index.js): kaspa, connect(), getUtxosWithCovenants(addresses, { includeJustSpent }),
//                     getMempoolEntry(txId), getFeeEstimate(), currentVirtualDaaScore(), withRpc
//   account()         the Chatting Address of the account that's open, or null
//   signer()          { mnemonic, passphrase, passphraseForm } of that account, or null (no words: no vaults)
//   root()            optional: the covenant root (bytes) instead of `signer` (tests)
//   freshQuantumAddress()  Promise<{ address, index }>: a fresh quantum-resistant address, reserved (Take Out, returns)
//   ownAddresses()    Promise<[{ address, index, balanceSompi, balanceUnknown?, label? }]>: the account's spending
//                     addresses ("which address pays"); the Chatting Address is left out here whatever is passed
//   payFee({ fromIndex, to, amountSompi })                 Promise<bigint>: the least fee of an ordinary send from one
//   paySend({ fromIndex, to, amountSompi, extraFeeSompi, expectedFeeSompi, expectedAddress })  Promise<txId>: sends it;
//                     an unknown outcome throws `{ code: "SEND_OUTCOME_UNKNOWN", txid }` (engine/transactions.js)
//   notify({ id, title, body, ring, targetKind: "timedVaults" })  the bell, and a desktop notification when `ring`
//   toast(text), log(text)
//   network           "testnet" | "mainnet" (default: the page's)
//   inheritanceAddresses()  Set<string> of Inheritance Vault addresses (lowercased): a Timed Vault never sends there
//   inheritanceRefusal(address)  optional: why no send may go to that address (a deleted or ended Inheritance Vault's)
//   isOwnAddress(address)  optional: one of this account's own addresses (never a Trusted Address)
//   isUsedAddress(address)  optional: true when a fresh address was used already (Take Out's is given once)
//   labelOf(address)  optional: what to call an address (own address label, contact name)
//   markOwn(txId)     optional: a transaction of K's own, announced by no Received notice
//   history(address, max)  optional: { transactions, complete } (REST full-transactions); default getEndpoint("kaspaApi")
//   lastActivity(addresses)  optional: Map(address -> time) of the ones ever used, or null; default POST /addresses/active
//   fullTransaction(txId)  optional: one REST transaction, or null
//   submit(spend, label)   optional: sends a built spend (default engine/contract-spend.js submitContractSpend)
//   phraseKey(words, "recovery" | "safe")  optional: a Recovery Phrase's private key (default via engine.kaspa)
//   newRecoveryWords()     optional: 12 new words (default engine.kaspa's Mnemonic)
//
// manager:
//   run(), refresh(), lookAgain(), subscribe(fn) -> unsubscribe, reset() (sign-out), reload(storageKey) (another tab)
//   vaults() -> VaultID[] (shortest wait first), balance(vault) -> bigint|undefined, totalSompi(), onSafe(), onHold()
//   waiting(), left(), past(), titleOf(hold), holdLeavesAt(hold), isBusy(txId), hasKaspaUnderRules(), isComingSoon()
//   strays() (strangers' coins at hold addresses), canPutBack(hold), isDueOnBeat()
//   needsBackup(), isBackupGone(), hasSetup(), hasLooked(), generation(), isRetired(vault), retiredSafe(vault)
//   addressesLeft(vault), knownAddress(vault), currentAddress(vault), isMissingKaspa(vault), canAdd()
//   refusal(address, { vault } = {}) -> string|null: with `vault`, everything a withdrawal can't go to (its own addresses,
//     any Inheritance Vault's, a deleted vault's); without, only what no send in K may go to (a deleted vault's)
//   addresses() every address Kaspa was put on; isVaultAddress(address); isOwnPlace(address); isGone(address)
//   depositAddress(vault) -> { kind: "address", address } | { kind: "signedOut"|"unreachable"|"usedUp"|"notBackedUp"|"backingUp" }
//   quote(vault, { amount, to }) -> { amount, fee, feeRate }; start(vault, { amount, to, name, expectedFee, feeRate }) -> hold
//   sendNow(hold) -> string|null (what to say when it can't go yet)
//   history(vault) -> { moves, complete }; knownHistory(vault); addressLines(vault); addressBalances(vault)
//   safeHoldings(), backupEntries(), resetPlaces(), checkBackup(), scanForPast(), backupNeeds(), backupPayers()
//   freshTakeOutAddress(), usedTakeOutAddress(address), trustedAddress(vault?), trustedCheck(address) -> { script, problem }
//   makeRecovery() -> { words, keys }, setSettingUp(bool), setListShown(bool), isListShown()
//   plans (each -> a plan, shown on its Review): planCreate(wait, payerIndex), planBackup(keys, payerIndex), planRepair(),
//     planCancel(hold, words), planHurry(hold, words), planBack(hold), planSweep(vault, words), planEscape(vault|null),
//     planMoveFromSafe(to, words), planDelete(vault), planReset()
//   runPlan(plan, onChange) -> Promise<run>: sends a plan's transactions one after another (K VaultRun)
//   TEXT, FAILURES: K's words, verbatim
import {
  VaultID, VAULT_CHAIN_LENGTH, VAULT_MINIMUM_SOMPI, VAULT_MAX_FEE_SOMPI, VAULT_MAX_VAULTS, VAULT_SCORE_PER_SECOND, VAULT_NONCES, VAULT_GENERATIONS,
  DEFAULT_VAULT_NETWORK, isValidVaultWait, compareVaultIDs, timedVaultChainSteps, timedVaultProof, timedVaultRecipient, timedVaultMove,
  escapeSafe, spendSafe, vaultPriced, storageMass, VAULT_PAYLOAD_PREFIX, vaultRecoveryPrivateKey, vaultRecoveryPublicKeys, vaultPublicKey,
  encodeVaultSetup, parseVaultSetup, PHRASE_KEYS,
} from "../engine/timed-vault.js";
import {
  VAULT_MARKER_SLOTS, vaultMarkerKey, vaultMarkerRedeem, vaultMarkerAddress, vaultMarkerAmount, vaultOfMarker, VAULT_DATA_COINS,
  vaultDataKey, vaultDataRedeem, vaultDataAddress, encodeVaultData, readVaultData, isVaultDataAmount, vaultFund, VAULT_SPECK_SOMPI,
  VAULT_LEAST_HOLD_SOMPI, isWorthMoving, splitVaultCoins, VAULT_PAYMENT_MOST_FEE_SOMPI, VAULT_PAYMENT_USUAL_FEE_SOMPI, VAULT_BACKUP_MOST_SOMPI,
  VAULT_MARKER_PAYER_SOMPI, vaultMarkerCandidates, isVaultDataMostlyThere, buildVaultReturn, vaultPaymentFee, buildVaultPayment,
} from "../engine/timed-vault-data.js";
import { covenantRoot, submitContractSpend } from "../engine/contract-spend.js";
import { SEND_OUTCOME_UNKNOWN, SEND_OUTCOME_UNKNOWN_MESSAGE, sendFeeChangedError } from "../engine/transactions.js";
import { scriptPublicKeyFromAddress, restModelTxIdHex } from "../engine/payment-signatures.js";
import { addressFromScriptPublicKey } from "../engine/kachat-names/registry-state.js";
import { hex, unhex, bytesEqual, parsePushes, maxFeerate, utf8 } from "../engine/kachat-names/codec.js";
import { isQuantumIndex } from "../engine/quantum.js";
import { getEndpoint } from "../engine/endpoints.js";
import { KAS_UNIT, IS_TESTNET, ADDRESS_PREFIX } from "../engine/network.js";
import { formatSompiPlain } from "./send-kaspa-components.js";
import { onForegroundBeat } from "./foreground-beat.js";

const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const lower = (value) => String(value ?? "").trim().toLowerCase();
const big = (value) => { try { return BigInt(value ?? 0); } catch { return 0n; } };
const coinName = (coin) => `${lower(coin.transactionId)}:${Number(coin.index)}`;
const sumOf = (coins) => coins.reduce((sum, coin) => sum + big(coin.amountSompi), 0n);
const minBig = (a, b) => (a < b ? a : b);
const maxBig = (a, b) => (a > b ? a : b);
const vid = (vault) => (vault instanceof VaultID ? vault : new VaultID(vault));
/** "1.5 TKAS" (K WaitingPeriodText.amount). */
export const vaultAmount = (sompi) => `${formatSompiPlain(big(sompi))} ${KAS_UNIT}`;

// MARK: - K's words

/** The failures, verbatim (K WaitingPeriodManager.Failure, ActionFailure, BackupFailure, WaitingPeriod.Failure). */
export const FAILURES = Object.freeze({
  signedOut: "Sign in again to do this.",
  gone: "It has already left, or come back.",
  ownAddress: "That's one of this vault's own addresses. Pick an address outside it.",
  inheritance: "A Timed Vault can't send to an Inheritance Vault, because that address could end before the wait is over. Take the Kaspa out first, then add it there.",
  deletedVault: "This address belongs to a vault you deleted. Kaspa sent there can't be found again.",
  expected: "A withdrawal from a Timed Vault is on its way to this vault. Wait until it arrives, or cancel it first.",
  holdsKaspa: "This vault holds Kaspa or has a withdrawal waiting. Move it out first.",
  noNode: "No Kaspa node answered. Try again in a moment.",
  nothingToMove: "There's no Kaspa here to move.",
  unknownRecipient: "K can't find who this was for. Put it back in the vault, then send it again.",
  notSeenLeaving: "Kaspa that was in this vault is gone, and K hasn't found where it went yet. Pull down to refresh, then try again.",
  safeHoldsKaspa: "This vault's Safe Address still holds Kaspa. Move it out first.",
  notEmpty: "Your vaults or your Safe Address still hold Kaspa. Move it all out first.",
  foundEarlier: "K just found your earlier vaults on the Kaspa network. Close this to see them.",
  unreadable: "K found your vaults' backup but couldn't read it. Try again in a moment.",
  madeWithNewer: "This backup can't be read. It may have been made by a newer version of K.",
  noSetupsLeft: "This account has used every vault setup it can have. Use another account for new Timed Vaults.",
  notEnough: "That address doesn't hold enough. Pick another, or add Kaspa to it.",
  stillWaiting: "The network is busy, and your payment isn't in yet. It isn't lost: try again and K keeps waiting for it, with nothing more to pay.",
  notAllSent: "Not every part of the backup went out. Try again: what went is kept.",
  tooMany: "You have as many vaults as K can keep. Delete an empty one first.",
  notThisVault: "That Recovery Phrase isn't this vault's.",
  invalidAddress: "That isn't a Kaspa address.",
  ruleNotEnough: "This is more than this rule holds.",
  notYet: "The network isn't done counting its wait yet. Try again in a minute.",
  busy: "K is busy with another vault action. Try again in a moment.",
  ownTrusted: "That's one of this account's addresses. Pick one this account's words can't reach, like your KasSigner's.",
  lastAddress: "This is the vault's last address: send everything, or sweep it to your Safe Address.",
});
export class TimedVaultsError extends Error {
  constructor(code, message = FAILURES[code] || code) { super(message); this.name = "TimedVaultsError"; this.code = code; this.userFacing = true; }
}
const fail = (code) => new TimedVaultsError(code);

/** The rest of K's words the manager puts in notices and plans. */
export const TEXT = Object.freeze({
  safeAddress: "Safe Address", trustedAddress: "Trusted Address", onHold: "On Hold", vaultBackup: "Vault Backup",
  fresh: "Fresh Quantum-Resistant Address", unknownRecipient: "Unknown Recipient",
});

// MARK: - A withdrawal (K WaitingPeriodManager.Hold)

const ENDS = ["sent", "cancelled", "escaped", "back"];
/** `to` empty: only the node's coin is known. `proof`: hex, what shows the contract who it's for. `startedHere`: started on
 *  this device, the only ones K lets through by itself. `goneAt`: since when a node no longer has it. `stopTriedAt`: a Put Back,
 *  Cancel or Escape was tried on it; whatever the answer, K never lets it through by itself after that, so a refused or
 *  unanswered stop can't end with it sent to the person it was stopped from. Send It still sends it (K audit 2026-12-20 M10). */
function holdFrom(raw) {
  if (typeof raw?.txId !== "string" || typeof raw.address !== "string" || typeof raw.to !== "string" || !Number.isInteger(raw.vaultRaw)) return null;
  const end = (value) => (ENDS.includes(value) ? value : null);
  const vault = new VaultID(raw.vaultRaw);
  if (!vault.isValid) return null;
  return {
    txId: lower(raw.txId), wait: vault.wait, vaultRaw: vault.raw, index: Number(raw.index) || 0, address: lower(raw.address), to: lower(raw.to),
    proof: typeof raw.proof === "string" ? raw.proof : null, name: typeof raw.name === "string" ? raw.name : null, sompi: big(raw.sompi),
    startedAt: Number(raw.startedAt) || 0, score: raw.score == null ? null : big(raw.score), end: end(raw.end), endTxId: raw.endTxId || null,
    endedAt: raw.endedAt == null ? null : Number(raw.endedAt), isUnsure: raw.isUnsure === true, pending: end(raw.pending), pendingAt: raw.pendingAt == null ? null : Number(raw.pendingAt),
    spent: Array.isArray(raw.spent) ? raw.spent.map(String) : null, startedHere: typeof raw.startedHere === "boolean" ? raw.startedHere : null,
    goneAt: raw.goneAt == null ? null : Number(raw.goneAt), stopTriedAt: raw.stopTriedAt == null ? null : Number(raw.stopTriedAt), warned: typeof raw.warned === "boolean" ? raw.warned : null,
    // a stranger's coin at a hold address, never a withdrawal (K audit 2026-12-21 M2): listed so Put Back or Send to Safe Address can
    // take it, with no red dot, banner or alarm, and it holds up no delete or reset
    stray: raw.stray === true,
  };
}
export const holdIsKnown = (hold) => Boolean(hold.to);
export const holdWasStartedHere = (hold) => hold.startedHere ?? hold.spent != null;
/** K sends it on by itself once its wait is over: started here, and no stop was tried on it (K letsThroughBySelf). */
export const holdLetsThroughBySelf = (hold) => holdWasStartedHere(hold) && hold.stopTriedAt == null;
/** What became of it, as far as is known. */
export const holdOutcome = (hold) => hold.end || hold.pending;
/** By the clock: what's shown. The network's own count decides. */
export const holdLeavesAt = (hold) => hold.startedAt + hold.wait * 1000;

/** When a device with none of an account's vaults looks for them on chain again (K VaultLook). */
function vaultLook(now) {
  let next = 0, empties = 0, failures = 0, beganAt = -Infinity;
  return {
    isDue: () => now() >= next, began() { beganAt = now(); next = now() + 15_000; },
    /** The screen opened: it looks now, not at the hourly look, though never twice within 15 s. */
    asked() { if (now() - beganAt >= 15_000) next = Math.min(next, now()); },
    foundNone() { empties += 1; next = now() + (empties === 1 ? MINUTE : HOUR); },
    triesAgain() { failures += 1; return failures <= 6; },
  };
}

// MARK: - The manager

export function createTimedVaults(deps, { storage = globalThis.localStorage, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), loop = true, chainLength = VAULT_CHAIN_LENGTH } = {}) {
  const engine = deps.engine;
  const network = deps.network || DEFAULT_VAULT_NETWORK;
  const isComingSoon = () => network !== "testnet";
  const log = (text) => { try { deps.log?.(`[Vault] ${text}`); } catch { /* none */ } };
  const notify = (notice) => { try { deps.notify?.({ targetKind: "timedVaults", ...notice }); } catch { /* none */ } };
  const listeners = new Set();
  const changed = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a screen already gone */ } } };

  // saved, per account
  let account = null, vaults = [], deleted = new Set(), owedMarkers = new Set(), owedSetups = new Set(), safeFirst = new Set(), unread = new Set();
  let unfinished = {}, stopped = new Set(), fundings = {}, goneAddresses = new Set(), holds = [], unreadableHolds = [], onSafe = 0n;
  let ruleAddresses = new Set(), seenCoins = {}, current = {}, lookUp = {}, markerSentAt = new Map(), dataSentAt = new Map();
  let setupStore = { setups: {}, generation: null, payer: null, takeOut: null, returns: null };
  // coins at a hold address that didn't come from the vault: a stranger's, never a withdrawal; whose origin was read; and Put Backs
  // and moves made here, which walk on to the vault's current address with no bell row (K audit 2026-12-20)
  let notHolds = new Set(), originRead = new Set(), ownWalks = new Set();
  // what this device did with a vault, or already told of: transactions' ids, and the coins they spent ("txid:index"), each with its
  // time, the newest 1,000. Anything else that leaves a vault's address rings. `since`: from when on the list is whole; what's older
  // may be this device's own, so nothing is said of it (K VaultSpends; owner, 2026-12-31)
  let spends = { since: 0, ids: {} }, movingToldAt = new Map();
  // in memory
  let balances = new Map(), busy = new Set(), spentHere = new Set(), movedAt = new Map(), followedAt = new Map(), startReadAt = new Map();
  let chains = new Map(), chainTasks = new Map(), ownScripts = new Map(), histories = new Map(), retiredSafe = new Map();
  let backupLooks = new Map(), missingMarkers = new Set(), backedUp = new Set(), notVaults = new Map(), lookedThroughAt = new Map();
  let lookUpTriedAt = new Map(), absentSince = new Map(), discovered = new Map(), fundsCheckedAt = 0, market = null;
  let needsBackup = false, isBackupGone = false, hasLooked = false, isSafeRead = false, restoreLook = vaultLook(now);
  let isActing = false, isMarking = false, isSettling = false, isLookingThrough = false, isSettingUp = false, isListShown = false;
  // `lastRunAt`: when a run last began (`isDueOnBeat`)
  let running = null, timer = null, rootCache = null, lastRunAt = 0;

  // v6: the contracts of 2026-12-31 (what an escape may pay the network depends on what moves). The ones before made other addresses,
  // on testnet only: their vaults aren't in K any more (K WaitingPeriodManager.oldKeys)
  const vaultsKey = (owner) => `kachat-timed-vaults-v6:${lower(owner)}`;
  const setupsKey = (owner) => `kachat-vault-setups-v6:${lower(owner)}`;
  const oldKeys = (owner) => ["v5", "v4"].map((version) => ({ vaults: `kachat-timed-vaults-${version}:${lower(owner)}`, unreadable: `kachat-timed-vaults-${version}:${lower(owner)}-unreadable`, setups: `kachat-vault-setups-${version}:${lower(owner)}` }));
  const stillOwner = (owner) => Boolean(owner) && owner === account && lower(deps.account?.()) === owner;
  const read = (key) => { try { const text = storage?.getItem(key); return text == null ? null : JSON.parse(text); } catch { return undefined; } };
  const write = (key, value) => {
    if (!account || lower(deps.account?.()) !== account) return false;
    try { storage?.setItem(key, JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v))); return true; } catch (error) { log(`not saved: ${error?.message || error}`); return false; }
  };

  function clear() {
    vaults = []; deleted = new Set(); owedMarkers = new Set(); owedSetups = new Set(); safeFirst = new Set(); unread = new Set();
    unfinished = {}; stopped = new Set(); fundings = {}; goneAddresses = new Set(); holds = []; unreadableHolds = []; onSafe = 0n;
    ruleAddresses = new Set(); seenCoins = {}; current = {}; lookUp = {}; markerSentAt = new Map(); dataSentAt = new Map();
    setupStore = { setups: {}, generation: null, payer: null, takeOut: null, returns: null }; notHolds = new Set(); originRead = new Set(); ownWalks = new Set();
    spends = { since: 0, ids: {} }; movingToldAt = new Map();
    balances = new Map(); busy = new Set(); spentHere = new Set(); movedAt = new Map(); followedAt = new Map(); startReadAt = new Map();
    chains = new Map(); chainTasks = new Map(); ownScripts = new Map(); histories = new Map(); retiredSafe = new Map();
    backupLooks = new Map(); missingMarkers = new Set(); backedUp = new Set(); notVaults = new Map(); lookedThroughAt = new Map();
    lookUpTriedAt = new Map(); absentSince = new Map(); discovered = new Map(); fundsCheckedAt = 0; market = null;
    needsBackup = false; isBackupGone = false; hasLooked = false; isSafeRead = false; restoreLook = vaultLook(now); isActing = false; rootCache = null; lastRunAt = 0;
  }
  function readSaved(owner) {
    const raw = read(vaultsKey(owner));
    // one that can't be read is kept aside, never lost to the next save; the vaults are found again by their marker coins (VA-7)
    if (raw === undefined || (raw !== null && typeof raw !== "object")) { try { storage?.setItem(`${vaultsKey(owner)}-unreadable`, storage.getItem(vaultsKey(owner)) || ""); } catch { /* full */ } return; }
    if (!raw) return;
    const list = (value) => (Array.isArray(value) ? value : []), object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
    const ints = (value) => new Set(list(value).map(Number).filter(Number.isInteger));
    vaults = [...new Set(list(raw.vaults).map(Number))].map((value) => new VaultID(value)).filter((vault) => vault.isValid).sort(compareVaultIDs);
    deleted = ints(raw.deleted); owedMarkers = ints(raw.owedMarkers); owedSetups = ints(raw.owedSetups); safeFirst = ints(raw.safeFirst); unread = ints(raw.unread);
    unfinished = object(raw.unfinished); stopped = ints(raw.stopped); fundings = object(raw.fundings); goneAddresses = new Set(list(raw.gone).map(lower));
    // entry by entry: one hold this build can't read never empties the list for the next save (audit 2026-12-10-3 M1)
    holds = []; unreadableHolds = [];
    for (const entry of list(raw.holds)) { const hold = holdFrom(entry); if (hold) holds.push(hold); else unreadableHolds.push(entry); }
    unreadableHolds.push(...list(raw.unreadableHolds));
    onSafe = big(raw.onSafe); ruleAddresses = new Set(list(raw.rules).map(lower)); seenCoins = object(raw.seen); current = object(raw.current); lookUp = object(raw.lookUp);
    spends = { since: Number(raw.spends?.since) || 0, ids: object(raw.spends?.ids) };
    for (const [key, at] of Object.entries(object(raw.sentAt))) {
      if (now() - Number(at) >= DAY) continue;
      if (key.startsWith("m")) markerSentAt.set(Number(key.slice(1)), Number(at)); else if (key.startsWith("d")) dataSentAt.set(Number(key.slice(1)), Number(at));
    }
  }
  /** Saved by a build before the contracts of 2026-12-31: only the addresses are kept, so no send in K goes to a vault it can't find
   *  any more, with the address that paid and the fresh one reserved for Take Out. The rest goes. */
  function carryOver(owner) {
    const list = (value) => (Array.isArray(value) ? value.map(lower).filter(Boolean) : []);
    let isAny = false;
    for (const keys of oldKeys(owner)) {
      const old = read(keys.vaults), oldSetups = read(keys.setups);
      if (old && typeof old === "object") {
        const rules = list(old.rules);
        for (const address of rules) { ruleAddresses.add(address); goneAddresses.add(address); }
        for (const address of list(old.gone)) goneAddresses.add(address);
      }
      if (oldSetups && typeof oldSetups === "object") {
        if (setupStore.payer == null && Number.isInteger(oldSetups.payer)) setupStore.payer = oldSetups.payer;
        if (!setupStore.takeOut && typeof oldSetups.takeOut === "string") setupStore.takeOut = oldSetups.takeOut;
        if (!setupStore.returns && typeof oldSetups.returns === "string") setupStore.returns = oldSetups.returns;
      }
      if (old || oldSetups) isAny = true;
    }
    if (!isAny) return;
    // removed only once what's kept is saved
    if (save() && saveSetups()) for (const keys of oldKeys(owner)) for (const key of Object.values(keys)) { try { storage?.removeItem(key); } catch { /* blocked */ } }
  }
  /** This account's own, read again after a switch. */
  function load() {
    const next = lower(deps.account?.()) || null;
    if (next === account) return account;
    clear();
    account = next;
    if (account) {
      readSaved(account);
      const saved = read(setupsKey(account));
      if (saved && typeof saved === "object") setupStore = { setups: saved.setups && typeof saved.setups === "object" ? saved.setups : {}, generation: Number.isInteger(saved.generation) ? saved.generation : null, payer: Number.isInteger(saved.payer) ? saved.payer : null, takeOut: typeof saved.takeOut === "string" ? saved.takeOut : null, returns: typeof saved.returns === "string" ? saved.returns : null };
      carryOver(account);
      spentHere = new Set(holds.filter((hold) => !hold.end).flatMap((hold) => hold.spent || []));
    }
    changed();
    return account;
  }
  function save() {
    if (!account) return false;
    const sentAt = {};
    for (const [raw, at] of markerSentAt) if (now() - at < DAY) sentAt[`m${raw}`] = at;
    for (const [index, at] of dataSentAt) if (now() - at < DAY) sentAt[`d${index}`] = at;
    const saved = write(vaultsKey(account), {
      vaults: vaults.map((vault) => vault.raw), deleted: [...deleted], owedMarkers: [...owedMarkers], owedSetups: [...owedSetups], safeFirst: [...safeFirst],
      unread: [...unread], unfinished, stopped: [...stopped], fundings, gone: [...goneAddresses], holds, unreadableHolds, onSafe, rules: [...ruleAddresses],
      seen: seenCoins, current, lookUp, sentAt, spends,
    });
    changed();
    return saved;
  }
  const saveSetups = () => write(setupsKey(account), setupStore);

  // MARK: Setups (K VaultRecovery's per-account part)

  const setups = () => { const out = new Map(); for (const [number, text] of Object.entries(setupStore.setups)) { const keys = parseVaultSetup(text); if (keys && Number.isInteger(Number(number))) out.set(Number(number), keys); } return out; };
  const keysOf = (setup) => setups().get(setup) || null;
  const generation = () => (account ? Math.min(Math.max(0, setupStore.generation ?? 0), VAULT_GENERATIONS) : 0);
  const hasGeneration = () => setupStore.generation != null;
  function setGeneration(value) { setupStore.generation = Math.min(Math.max(0, value), VAULT_GENERATIONS); saveSetups(); }
  function setKeys(keys, setup) { if (!keys?.trusted?.length) return; setupStore.setups = { ...setupStore.setups, [setup]: encodeVaultSetup(keys) }; saveSetups(); changed(); }
  function forgetKeys(setup) { const next = { ...setupStore.setups }; delete next[setup]; setupStore.setups = next; saveSetups(); }
  const isRetired = (vault) => vid(vault).generation !== generation();
  const hasSetup = () => { load(); return keysOf(generation()) != null; };

  // MARK: The words, the node, the network's rate

  function rootOf() {
    if (!account) return null;
    if (deps.root) return deps.root() || null;
    if (rootCache?.account === account) return rootCache.root;
    const signer = deps.signer?.();
    if (!signer?.mnemonic || !engine?.kaspa) return null;
    rootCache = { account, root: covenantRoot(engine.kaspa, signer) };
    return rootCache.root;
  }
  const phraseKey = (words, which) => (deps.phraseKey ? deps.phraseKey(words, which) : vaultRecoveryPrivateKey(engine.kaspa, words, which));
  const shownOf = (key) => (key ? vaultPublicKey(key) : null);
  function recoveryKeyFor(words, keys) { const key = phraseKey(words, PHRASE_KEYS.recovery), shown = shownOf(key); return shown && bytesEqual(shown, keys.recovery) ? key : null; }
  function safeKeyFor(words, keys) { const key = phraseKey(words, PHRASE_KEYS.safe), shown = shownOf(key); return shown && bytesEqual(shown, keys.safe) ? key : null; }

  /** A node's coins at these addresses, each with the address it was read for: `{ transactionId, index, amountSompi,
   *  blockDaaScore, isCoinbase, covenantId, address }`. `free`: without the ones a send from here has just spent. Throws when
   *  no node answered. */
  async function nodeCoins(addresses, { free = false } = {}) {
    const asked = [...new Set(addresses.map(lower).filter(Boolean))];
    if (!asked.length) return [];
    const byScript = new Map();
    for (const address of asked) { const script = scriptPublicKeyFromAddress(address); if (script) byScript.set(hex(script), address); }
    await engine.connect?.();
    const list = await engine.getUtxosWithCovenants(asked, { includeJustSpent: !free });
    return list.map((entry) => ({
      transactionId: lower(entry.outpoint?.transactionId), index: Number(entry.outpoint?.index) || 0, amountSompi: big(entry.amount), blockDaaScore: big(entry.blockDaaScore),
      isCoinbase: Boolean(entry.isCoinbase), covenantId: entry.covenantId || null, address: byScript.get(lower(entry.scriptPublicKey)) || "",
    })).filter((coin) => coin.address);
  }
  const groupByAddress = (coins) => { const out = new Map(); for (const coin of coins) out.set(coin.address, [...(out.get(coin.address) || []), coin]); return out; };
  const isPlain = (coin) => !coin.covenantId;
  /** Without mined coins too young to spend: one would stop the whole transaction (audit 2026-12-17 V9). */
  async function ripe(coins) {
    if (!coins.some((coin) => coin.isCoinbase)) return coins;
    const score = await engine.currentVirtualDaaScore().catch(() => null);
    return coins.filter((coin) => !coin.isCoinbase || (score != null && big(score) - coin.blockDaaScore >= 1000n));
  }
  /** A node's coins at addresses of K's own contracts; one bound to a covenant id is as good as any there (audit 2026-12-16 V4). */
  const ownCoins = async (addresses, options) => (await nodeCoins(addresses, options)).map((coin) => ({ ...coin, covenantId: null }));
  const held = async (address) => sumOf((await nodeCoins([address])).filter(isPlain));
  const score = () => engine.currentVirtualDaaScore().then((value) => (value == null ? null : big(value))).catch(() => null);

  /** What the network asks of a transaction that shouldn't wait, sompi a gram: 0, the least, when no node says (VA-8). */
  async function urgentRate() {
    try { const found = await engine.getFeeEstimate(); const rate = Number(found?.priority?.feerate); return Number.isFinite(rate) && rate >= 0 ? Math.min(rate, maxFeerate) : 0; } catch { return 0; }
  }
  /** What gets a transaction in within about `seconds`: a node's estimate is a curve, the wait falling with the cube of the
   *  rate; two points of it give the rest. Asked for once a minute (audit 2026-12-17 T-A, V5). */
  async function networkRate(seconds = 15) {
    if (!market || now() - market.at > MINUTE) {
      let found;
      try { found = await engine.getFeeEstimate(); } catch { return 0; }
      const fast = found?.priority, slow = found?.normal;
      const values = [fast?.feerate, fast?.seconds, slow?.feerate, slow?.seconds].map(Number);
      if (!values.every((value) => Number.isFinite(value) && value >= 0)) return 0;
      const [fastRate, fastSeconds, slowRate, slowSeconds] = values;
      let scale = 0;
      if (slowRate > 1 && fastRate > slowRate * 1.001 && slowSeconds > fastSeconds) scale = (slowSeconds - fastSeconds) / (slowRate ** -3 - fastRate ** -3);
      market = { scale, at: now() };
    }
    if (!(Number.isFinite(market.scale) && market.scale > 0)) return 0;
    return Math.min((market.scale / Math.max(seconds, 0.5)) ** (1 / 3), maxFeerate);
  }
  /** Each of a chain of payments waits for the one before it, so each has to be quick. */
  const CHAINED_SECONDS = 4;
  /** What coins of a backup can cost over the usual while the network is busy. */
  async function busyExtra(payments) {
    const rate = await networkRate(CHAINED_SECONDS);
    const each = minBig(VAULT_PAYMENT_MOST_FEE_SOMPI, BigInt(Math.trunc(50_000 * rate)));
    return each > VAULT_PAYMENT_USUAL_FEE_SOMPI ? BigInt(payments) * (each - VAULT_PAYMENT_USUAL_FEE_SOMPI) : 0n;
  }

  // MARK: What this device did with its vaults (K VaultSpends)

  const beginSpends = () => { if (!spends.since) { spends.since = now(); save(); } };
  const isOwnSpend = (id) => spends.ids[lower(id)] != null;
  /** Whether something at that time, not on the list, wasn't done here. */
  const spendsCover = (at) => { beginSpends(); return at > spends.since; };
  function noteSpends(ids) {
    if (!spends.since) spends.since = now();
    for (const id of ids) spends.ids[lower(id)] = now();
    const kept = Object.entries(spends.ids);
    if (kept.length > 1_000) {
      kept.sort((a, b) => b[1] - a[1]);
      spends = { since: Math.max(spends.since, kept[999][1]), ids: Object.fromEntries(kept.slice(0, 1_000)) };
    }
    save();
  }
  /** Kaspa left one of a vault's addresses, and not by anything done on this device: whoever has the account's words can do that
   *  (owner, 2026-12-31). In the bell, and it rings; at most once in ten minutes a vault, however many transactions there are. */
  function warnMoving(raw, id, at) {
    const told = movingToldAt.get(raw) ?? -Infinity;
    // however long ago, with K closed
    if (!spendsCover(at) || at <= told || now() - told <= 10 * MINUTE) return;
    movingToldAt.set(raw, now());
    notify({ id: `vault-moving-${id}`, title: "Kaspa Is Moving in Your Timed Vault", body: "It wasn't done on this device. Not you? Use Sweep to Safe Address with your Recovery Phrase, in Wallet > Covenants.", ring: true });
  }

  async function submit(spend, label) {
    deps.markOwn?.(spend.txId);
    // before it goes: what it does is never an alarm here
    if (account) noteSpends([spend.txId, ...(spend.coins || []).map(coinName)]);
    if (deps.submit) return lower(await deps.submit(spend, label));
    return lower(await submitContractSpend(engine, spend, { label }));
  }
  const isUnknown = (error) => error?.code === SEND_OUTCOME_UNKNOWN;
  /** A coin spent here, until the network stops listing it. */
  function markSpent(spend) { for (const coin of spend.coins) { spentHere.add(coinName(coin)); movedAt.set(coinName(coin), now()); } }
  /** Spent from here, as far as is known. Moved on and still listed minutes later, it wasn't. */
  const isSpentHere = (name) => spentHere.has(name) && (!movedAt.has(name) || now() - movedAt.get(name) < 3 * MINUTE);

  // REST: histories, which addresses were ever used, one transaction
  const apiBase = () => String(getEndpoint("kaspaApi") || "").replace(/\/+$/, "");
  async function history(address, most) {
    if (deps.history) return deps.history(address, most);
    const { fetchAddressHistoryResult } = await import("./address-history.js");
    return fetchAddressHistoryResult(address, { baseUrl: apiBase(), maxTransactions: most });
  }
  async function lastActivity(addresses) {
    if (deps.lastActivity) return deps.lastActivity(addresses);
    const active = new Map();
    try {
      for (let start = 0; start < addresses.length; start += 100) {
        const response = await fetch(`${apiBase()}/addresses/active`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ addresses: addresses.slice(start, start + 100) }), cache: "no-store" });
        if (!response.ok) return null;
        const rows = await response.json();
        if (!Array.isArray(rows)) return null;
        for (const row of rows) if (row?.active) active.set(lower(row.address), Number(row.lastTxBlockTime) || 0);
      }
    } catch { return null; }
    return active;
  }
  async function fullTransaction(txId) {
    if (deps.fullTransaction) return deps.fullTransaction(txId);
    try { const response = await fetch(`${apiBase()}/transactions/${txId}?resolve_previous_outpoints=light`, { headers: { Accept: "application/json" }, cache: "no-store" }); return response.ok ? await response.json() : null; } catch { return null; }
  }
  const txTime = (tx) => { const at = Number(tx?.block_time); return at > 0 ? at : now(); };

  // MARK: The chains

  /** One vault's rules; empty without the words or its setup. A thousand addresses: worked out in slices. */
  async function chain(vault) {
    load();
    vault = vid(vault);
    if (chains.has(vault.raw)) return chains.get(vault.raw);
    const owner = account, root = rootOf(), keys = keysOf(vault.generation);
    if (!owner || !root || !vault.isValid || !keys) return [];
    if (!chainTasks.has(vault.raw)) chainTasks.set(vault.raw, makeChain({ root, vault, recoveryKey: keys.recovery, safeKey: keys.safe, trusted: keys.trusted }));
    const made = await chainTasks.get(vault.raw);
    if (owner !== account || !made.length) return [];
    chains.set(vault.raw, made);
    chainTasks.delete(vault.raw);
    return made;
  }
  async function makeChain(input) {
    const steps = timedVaultChainSteps({ ...input, length: chainLength, network });
    let until = Date.now() + 12;
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      if (Date.now() > until) { await new Promise((resolve) => setTimeout(resolve, 0)); until = Date.now() + 12; }
    }
  }
  const currentIndex = (vault) => Math.min(Number(current[vid(vault).raw]) || 0, chainLength - 1);
  /** The addresses a vault's chain has left, the one Kaspa goes to now included: 0 once its last has sent something. */
  const addressesLeft = (vault) => Math.max(0, chainLength - (Number(current[vid(vault).raw]) || 0));
  function advance(vault, index) {
    vault = vid(vault);
    if (index <= currentIndex(vault) || (Number(current[vault.raw]) || 0) >= Math.min(index, chainLength)) return;
    current[vault.raw] = Math.min(index, chainLength);
    save();
  }
  /** Whether how far along a vault is can be told: its history read, or Kaspa on it. */
  const isPlaceKnown = (vault) => !unread.has(vid(vault).raw) || (balances.get(vid(vault).raw) || 0n) > 0n;
  /** The address a vault is on now, to look at; never handed out from here (`depositAddress` checks first). */
  function knownAddress(vault) {
    vault = vid(vault);
    const rules = chains.get(vault.raw);
    return isPlaceKnown(vault) && rules?.[currentIndex(vault)] ? rules[currentIndex(vault)].address : null;
  }
  async function currentAddress(vault) { await chain(vault); return knownAddress(vault); }
  /** Whether an address is this vault's own, used or not, or one its withdrawals wait at. */
  function isOwn(address, vault) {
    vault = vid(vault);
    const rules = chains.get(vault.raw), script = scriptPublicKeyFromAddress(lower(address));
    if (!rules || !script) return false;
    if (!ownScripts.has(vault.raw)) ownScripts.set(vault.raw, new Set(rules.flatMap((rule) => [hex(rule.lockingScript), hex(rule.holdScript)])));
    return ownScripts.get(vault.raw).has(hex(script));
  }
  /** Of a vault deleted for good: Kaspa sent there is lost (audit 2026-12-17 V3). Found again since: it's a vault's once more. */
  function isGone(address) {
    load();
    const typed = lower(address);
    return goneAddresses.has(typed) && !vaults.some((vault) => isOwn(typed, vault));
  }
  const isVaultAddress = (address) => ruleAddresses.has(lower(address));
  /** Any address of a vault's here: its own, on hold, or a Safe Address. */
  function isOwnPlace(address) {
    const script = scriptPublicKeyFromAddress(lower(address));
    if (isVaultAddress(address)) return true;
    if (!script) return false;
    const shown = hex(script);
    return [...chains.values()].some((rules) => rules.some((rule) => hex(rule.lockingScript) === shown || hex(rule.holdScript) === shown || hex(rule.safe) === shown));
  }
  /** Why a withdrawal can't go there (`vault`), or why no send in K may (none): null when it can. */
  function refusal(address, { vault = null } = {}) {
    load();
    const typed = lower(address);
    if (!typed) return null;
    if (vault != null && isOwn(typed, vault)) return FAILURES.ownAddress;
    if (isGone(typed)) return FAILURES.deletedVault;
    if (vault != null && deps.inheritanceAddresses?.()?.has?.(typed)) return FAILURES.inheritance;
    // a deleted Inheritance Vault's address too (audit 2026-12-17-2)
    return vault != null ? deps.inheritanceRefusal?.(typed) || null : null;
  }
  function checkRecipient(address, vault) { const why = refusal(address, { vault }); if (why) throw new TimedVaultsError(why === FAILURES.ownAddress ? "ownAddress" : why === FAILURES.deletedVault ? "deletedVault" : "inheritance", why); }

  // MARK: What a vault holds (audit 2026-12-16 VA-1, VA-2)

  /** What a node has at the first `count` rules of a vault: on its own addresses, on hold, on its Safe Addresses, specks left
   *  out; `last`: the furthest rule any of it points to; `at`: by address. Throws when none answered. */
  async function contents(rules, count = Infinity) {
    const found = { held: 0n, onHold: 0n, onSafe: 0n, last: 0, at: new Map() };
    const end = Math.min(count, rules.length);
    // a stranger's coin at a hold address is no withdrawal: it never holds up a delete or reset (K audit 2026-12-21 M2)
    const strays = new Set([...notHolds, ...holds.filter((hold) => hold.stray).map((hold) => hold.txId)]);
    for (let start = 0; start < end; start += 100) {
      const placeOf = new Map();
      for (const rule of rules.slice(start, Math.min(start + 100, end))) {
        placeOf.set(rule.address, { kind: "own", index: rule.index }); placeOf.set(rule.holdAddress, { kind: "hold", index: rule.index }); placeOf.set(rule.safeAddress, { kind: "safe", index: rule.index });
      }
      for (const [address, coins] of groupByAddress(await ownCoins([...placeOf.keys()]))) {
        const place = placeOf.get(address);
        if (!place || !coins.length) continue;
        // on hold from a rule, or on its Safe Address: the vault had gone past it
        found.last = Math.max(found.last, place.kind === "own" ? place.index : Math.min(place.index + 1, rules.length - 1));
        const real = coins.filter((coin) => (place.kind === "hold" ? coin.index === 0 && coin.amountSompi >= VAULT_LEAST_HOLD_SOMPI && !strays.has(lower(coin.transactionId)) : coin.amountSompi >= 1_000_000n));
        if (!isWorthMoving(real)) continue;
        const total = sumOf(real);
        found.at.set(address, total);
        if (place.kind === "own") found.held += total; else if (place.kind === "hold") found.onHold += total; else found.onSafe += total;
      }
    }
    found.isEmpty = found.held === 0n && found.onHold === 0n && found.onSafe === 0n;
    return found;
  }
  /** A withdrawal of it hasn't ended, or was started, cancelled or sent a moment ago. */
  // a stray holds nothing up, unless a Put Back or Send to Safe Address of it is on its way (K audit 2026-12-21)
  const isLeaving = (vault) => holds.some((hold) => hold.vaultRaw === vid(vault).raw && !hold.end && (!hold.stray || hold.pending) && (now() - (hold.pendingAt ?? hold.startedAt) < MINUTE || (!hold.pending && holdLeavesAt(hold) - now() > -DAY)));
  /** All of a vault's addresses as a node has them, and K goes on from the furthest (audit 2026-12-16 VR-5). */
  async function lookThrough(vault, owner, count = Infinity) {
    vault = vid(vault);
    const rules = await chain(vault);
    if (!stillOwner(owner) || !rules.length) throw fail("signedOut");
    let found;
    try { found = await contents(rules, count); } catch { throw fail("noNode"); }
    if (!stillOwner(owner)) throw fail("signedOut");
    const isFurther = found.last > currentIndex(vault);
    if (isFurther) advance(vault, found.last);
    if (isFurther || (found.onHold > 0n && !waiting().some((hold) => hold.vaultRaw === vault.raw))) {
      isLookingThrough = true;
      const straysBefore = strays().length;
      try {
        await refresh();
        // what that found to be a stranger's no longer counts as on hold (K audit 2026-12-21 M2)
        if (found.onHold > 0n && strays().length !== straysBefore && stillOwner(owner)) { try { found = await contents(rules, count); } catch { /* the first read */ } }
      } finally { isLookingThrough = false; }
    }
    if (!stillOwner(owner)) throw fail("signedOut");
    return found;
  }
  /** Nothing in a vault, on its way out of it, or on its Safe Addresses: what a delete or a reset needs. */
  async function checkEmpty(vault, owner, whole) {
    vault = vid(vault);
    const found = await lookThrough(vault, owner, whole ? Infinity : currentIndex(vault) + 6);
    if (found.held !== 0n || found.onHold !== 0n || isLeaving(vault)) throw fail("holdsKaspa");
    if (found.onSafe !== 0n) throw fail("safeHoldsKaspa");
    if (await isExpected((address) => isOwn(address, vault))) throw fail("expected");
    if (!stillOwner(owner)) throw fail("signedOut");
    // it held some the last time, and this node says it doesn't: where it went is found first
    if ((balances.get(vault.raw) || 0n) > VAULT_SPECK_SOMPI) await refresh();
    if (!stillOwner(owner)) throw fail("signedOut");
    if ((balances.get(vault.raw) || 0n) > VAULT_SPECK_SOMPI) throw fail("holdsKaspa");
    if (isMissingKaspa(vault)) throw fail("notSeenLeaving");
  }
  async function checkSetupEmpty(setup, owner, whole) {
    for (const vault of vaults.filter((entry) => entry.generation === setup)) {
      try { await checkEmpty(vault, owner, whole); } catch (error) { throw error?.code === "holdsKaspa" || error?.code === "safeHoldsKaspa" ? fail("notEmpty") : error; }
    }
  }
  /** Vault Addresses (owner, 2026-12-16): all of them, in order, and where a vault is on them. */
  async function addressLines(vault) {
    vault = vid(vault);
    const rules = await chain(vault), at = isPlaceKnown(vault) ? currentIndex(vault) : null, usedUp = addressesLeft(vault) === 0;
    return rules.map((rule) => ({ address: rule.address, title: `#${rule.index + 1}`, state: at == null ? null : rule.index < at || usedUp ? "used" : rule.index === at ? "current" : "unused" }));
  }
  /** What each holds, with what's on hold and on its Safe Addresses, as a node has it now. Anything found is the vault's again. */
  async function addressBalances(vault) {
    vault = vid(vault);
    const owner = load();
    if (!owner) throw fail("signedOut");
    const found = await lookThrough(vault, owner), lines = [];
    for (const rule of await chain(vault)) {
      if (found.at.has(rule.holdAddress)) lines.push({ address: rule.holdAddress, title: `#${rule.index + 1}`, state: "onHold" });
      if (found.at.has(rule.safeAddress)) lines.push({ address: rule.safeAddress, title: `#${rule.index + 1}`, state: "safe" });
    }
    if (!stillOwner(owner)) throw fail("signedOut");
    refresh().catch(() => {});
    return { lines, at: found.at };
  }
  /** A vault off this device for good: its marker coin is owed back, and the last of an older setup takes the setup with it. */
  function forgetVault(vault, isLast, safeHolds) {
    vault = vid(vault);
    // Receive, its Safe Addresses: whoever still has one is told it's gone
    for (const rule of (chains.get(vault.raw) || []).slice(0, currentIndex(vault) + 2)) for (const address of [rule.address, rule.holdAddress, rule.safeAddress]) goneAddresses.add(address);
    vaults = vaults.filter((entry) => entry.raw !== vault.raw);
    // a stranger's coin it was offered to take in stays where the stranger put it (K audit 2026-12-21 M2)
    holds = holds.filter((hold) => !(hold.vaultRaw === vault.raw && hold.stray && !hold.end));
    for (const map of [balances, retiredSafe, chains, ownScripts, histories]) map.delete(vault.raw);
    delete current[vault.raw];
    lookUp = Object.fromEntries(Object.entries(lookUp).filter(([key]) => !key.startsWith(`${vault.raw}:`)));
    seenCoins = Object.fromEntries(Object.entries(seenCoins).filter(([, place]) => !place.startsWith(`${vault.raw}:`)));
    unread.delete(vault.raw); missingMarkers.delete(vault.raw); deleted.add(vault.raw); owedMarkers.add(vault.raw);
    if (isLast) { if (safeHolds > 0n) safeFirst.add(vault.generation); else release(vault.generation); }
    save();
  }

  // MARK: Safe Addresses (owner, 2026-12-16: a new one for every withdrawal, all from the one Recovery Phrase)

  /** Every Safe Address of a setup that can hold Kaspa, with its coins, largest first. Throws when no node answered. */
  async function safeCoins(setup, only = null) {
    const owner = account;
    if (!owner || !keysOf(setup)) throw fail("signedOut");
    const placeOf = new Map(), order = [];
    for (const vault of vaults.filter((entry) => entry.generation === setup && (!only || entry.raw === vid(only).raw))) {
      const rules = await chain(vault);
      if (!stillOwner(owner) || !rules.length) throw fail("signedOut");
      for (const rule of rules.slice(0, currentIndex(vault) + 6)) if (!placeOf.has(rule.safeAddress)) { placeOf.set(rule.safeAddress, rule.place); order.push(rule.safeAddress); }
    }
    const coinsAt = new Map();
    for (let start = 0; start < order.length; start += 100) {
      const asked = order.slice(start, start + 100), found = await ownCoins(asked);
      if (!stillOwner(owner)) throw fail("signedOut");
      for (const [address, coins] of groupByAddress(found)) coinsAt.set(address, coins.filter((coin) => coin.amountSompi >= 1_000_000n && !isSpentHere(coinName(coin))));
    }
    return order.flatMap((address) => {
      const coins = coinsAt.get(address);
      return coins && isWorthMoving(coins) ? [{ place: placeOf.get(address), address, coins: [...coins].sort((a, b) => (b.amountSompi > a.amountSompi ? 1 : -1)) }] : [];
    });
  }
  const sumPlaces = (places) => places.reduce((total, place) => total + sumOf(place.coins), 0n);
  async function safeHeld(setup) { if (!keysOf(setup)) return 0n; try { return sumPlaces(await safeCoins(setup)); } catch { return null; } }
  /** The Safe Addresses holding Kaspa, for Timed Vault Details. Null when no node answered. */
  async function safeHoldings() {
    const owner = load();
    if (!owner || !keysOf(generation())) return [];
    let places;
    try { places = await safeCoins(generation()); } catch { return null; }
    const total = sumPlaces(places);
    if (stillOwner(owner) && total !== onSafe) { onSafe = total; save(); }
    return places.map((place) => ({ address: place.address, sompi: sumOf(place.coins) }));
  }
  /** A setup let go of: its keys go from this device and its coins come back (`settleReturns`). */
  function release(setup) {
    if (!account) return;
    owedSetups.add(setup); safeFirst.delete(setup);
    owedMarkers = new Set([...owedMarkers].filter((raw) => new VaultID(raw).generation !== setup));
    forgetKeys(setup);
    if (setup === generation()) {
      setGeneration(setup + 1);
      needsBackup = false; isBackupGone = false; dataSentAt = new Map(); onSafe = 0n;
    }
    backupLooks.delete(setup);
    save();
  }

  // MARK: Starting a withdrawal

  /** The rule to spend from and its coins, without those just spent or the specks anyone can send there. */
  async function source(vault) {
    vault = vid(vault);
    const rules = await chain(vault);
    if (!rules.length) throw fail("signedOut");
    const byAddress = new Map(rules.slice(0, currentIndex(vault) + 2).map((rule) => [rule.address, rule]));
    // only a node answers: never "not enough" for none (audit 2026-12-08-2 L21)
    const coins = (await ripe(await ownCoins([...byAddress.keys()], { free: true }))).filter((coin) => coin.amountSompi >= 1_000_000n && !isSpentHere(coinName(coin)));
    let most = null;
    for (const [address, found] of groupByAddress(coins)) if (byAddress.has(address) && (!most || sumOf(found) > sumOf(most[1]))) most = [address, found];
    return most ? { rule: byAddress.get(most[0]), coins: most[1] } : null;
  }
  /** Whether a withdrawal still on hold, or sent a moment ago, is for one of these places. Throws when no node answered. */
  async function isExpected(isPlace) {
    load();
    for (const hold of holds.filter((entry) => holdIsKnown(entry) && isPlace(entry.to))) {
      if (hold.end) { if (hold.end === "sent" && now() - (hold.endedAt ?? 0) < 2 * MINUTE) return true; continue; }
      if (holdLeavesAt(hold) - now() > -DAY) return true;
      if (await coinOfHold(hold)) return true;
    }
    return false;
  }
  /** The transaction a withdrawal would be, and what it pays the network. `amount` null is everything one send can carry. */
  async function quote(vault, { amount = null, to }) {
    load();
    const root = rootOf();
    if (!root) throw fail("signedOut");
    const found = await source(vault);
    if (!found) throw new TimedVaultsError("notEnough", FAILURES.ruleNotEnough);
    checkRecipient(to, vault);
    const feeRate = await networkRate();
    const spend = found.rule.start({ amount: amount == null ? null : big(amount), to: lower(to), coins: found.coins, root, feeRate });
    return { amount: spend.model.outputs[0].amount, fee: spend.fee, feeRate };
  }
  /** Puts it on hold. Saved before it goes: whatever happens next, K knows where the Kaspa is. */
  async function start(vault, { amount, to, name = null, expectedFee = null, feeRate = null }) {
    vault = vid(vault);
    const owner = load(), root = rootOf();
    if (!owner || !root) throw fail("signedOut");
    const found = await source(vault);
    if (!found) throw new TimedVaultsError("notEnough", FAILURES.ruleNotEnough);
    checkRecipient(to, vault);
    const rate = feeRate ?? await networkRate();
    if (!stillOwner(owner)) throw fail("signedOut");
    const spend = found.rule.start({ amount: amount == null ? null : big(amount), to: lower(to), coins: found.coins, root, feeRate: rate });
    // what the Review showed, or the Review again
    if (expectedFee != null && spend.fee > big(expectedFee)) throw sendFeeChangedError(spend.fee);
    const spent = spend.coins.map(coinName), proof = timedVaultProof(spend.model);
    const hold = holdFrom({
      txId: spend.txId, vaultRaw: vault.raw, index: found.rule.index, address: found.rule.holdAddress, to: lower(to), proof: proof ? hex(proof) : null, name,
      sompi: spend.model.outputs[0].amount, startedAt: now(), isUnsure: true, spent, startedHere: true,
    });
    holds = [...holds.filter((entry) => entry.txId !== hold.txId), hold];
    for (const coin of spent) spentHere.add(coin);
    // out of the vault's balance as it goes on hold, so nothing counts it twice meanwhile (Covenants read the vault plus it)
    const before = balances.get(vault.raw);
    if (before != null) { const left = before - spend.fee - hold.sompi; balances.set(vault.raw, left > 0n ? left : 0n); }
    save();
    // its key is about to be seen: nothing goes there any more, whatever becomes of this
    advance(vault, found.rule.index + 1);
    try { await submit(spend, "Withdrawal put on hold"); } catch (error) {
      if (!isUnknown(error) && stillOwner(owner)) {
        holds = holds.filter((entry) => entry.txId !== hold.txId); for (const coin of spent) spentHere.delete(coin);
        if (before != null) balances.set(vault.raw, before);
        // refused: its Kaspa stays where it is, so the vault does too. Moving on would only spend it to the next address with the same
        // key (K audit 2026-12-20). Kaspa that lands further on moves it up again (`refresh`)
        if ((Number(current[vault.raw]) || 0) === found.rule.index + 1) current[vault.raw] = found.rule.index;
        save();
      }
      throw error;
    }
    if (!stillOwner(owner)) return hold;
    update(hold.txId, { isUnsure: false });
    startLoop();
    changed();
    return { ...hold, isUnsure: false };
  }
  function update(txId, fields) {
    const at = holds.findIndex((hold) => hold.txId === txId);
    if (at < 0) return;
    holds[at] = { ...holds[at], ...(typeof fields === "function" ? fields(holds[at]) : fields) };
    save();
  }

  // MARK: Withdrawals: their coin, their rule, their end

  async function coinOfHold(hold) {
    // no node answered: said so, never "it has already left" (audit 2026-12-08-3 L16)
    const found = await ownCoins([hold.address]);
    return found.find((coin) => coin.transactionId === hold.txId && coin.index === 0) || null;
  }
  async function ruleOf(hold) { const rules = await chain(hold.vaultRaw); return rules[hold.index] || null; }
  const trustedOf = (setup) => { const keys = keysOf(setup); return keys ? addressFromScriptPublicKey(keys.trusted)?.toLowerCase() ?? null : null; };
  const trustedAddress = (vault = null) => { load(); return trustedOf(vault == null ? generation() : vid(vault).generation); };
  function titleOf(hold) {
    if (!holdIsKnown(hold)) return TEXT.unknownRecipient;
    if (hold.name) return hold.name;
    return deps.labelOf?.(hold.to) || `${hold.to.slice(0, 12)}...${hold.to.slice(-6)}`;
  }
  /** Taken by one node: over as far as this device knows. The chain has the last word (audit 2026-12-04 H5). */
  function close(txId, end, endTxId) { update(txId, { pending: end, pendingAt: now(), endTxId, isUnsure: false }); }
  /** What its accepted spend says. */
  function finish(txId, end, endTxId, at) {
    update(txId, { end, endTxId, endedAt: at, pending: null, pendingAt: null, isUnsure: false, spent: null });
    const hold = holds.find((entry) => entry.txId === txId);
    // one this device didn't start and never told of is said however long ago it left (owner, 2026-12-31)
    if (hold && end === "sent" && (now() - at < DAY || (!holdWasStartedHere(hold) && hold.warned !== true && spendsCover(at)))) {
      const here = holdWasStartedHere(hold), amount = vaultAmount(hold.sompi);
      const title = here ? "Your send left" : "A send left your vault";
      const body = here ? `${amount} is on its way to ${titleOf(hold)}.` : `${amount} went to ${titleOf(hold)}. It wasn't started on this device.`;
      // gone before this device ever saw it on hold: told now (audit 2026-12-17 V1)
      notify({ id: `waiting-sent-${txId}`, title, body, ring: !here && hold.warned !== true });
    }
  }
  /** It never landed: its coins are under the rule again. */
  function drop(hold) { holds = holds.filter((entry) => entry.txId !== hold.txId); for (const name of hold.spent || []) spentHere.delete(name); save(); }
  const waiting = () => holds.filter((hold) => !holdOutcome(hold) && hold.goneAt == null && !hold.stray).sort((a, b) => holdLeavesAt(a) - holdLeavesAt(b));
  /** Strangers' coins at hold addresses (`hold.stray`): shown with the withdrawals on the Timed Vaults screen only. */
  const strays = () => holds.filter((hold) => !holdOutcome(hold) && hold.goneAt == null && hold.stray);
  const left = () => holds.filter((hold) => !holdOutcome(hold) && hold.goneAt != null && !hold.stray).sort((a, b) => holdLeavesAt(a) - holdLeavesAt(b));
  const past = () => holds.filter(holdOutcome).sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));

  /** The ones whose wait is over by the network's count. One nobody knows the recipient of can't leave, and one nobody started
   *  here waits for its Send It: it could be a thief's (audit 2026-12-16 BAT-7, 2026-12-17 V1). So does one a stop was tried on
   *  (K audit 2026-12-20 M10). */
  async function letThrough() {
    const owner = account;
    if (isActing || !owner) return;
    const due = waiting().filter((hold) => holdLetsThroughBySelf(hold) && holdIsKnown(hold) && hold.proof && holdLeavesAt(hold) - now() < MINUTE);
    if (!due.length) return;
    const at = await score();
    if (at == null) return;
    for (const hold of due) {
      if (!stillOwner(owner)) return;
      try { await send(hold, owner, at); } catch (error) { log(`letting one through: ${error?.message || error}`); }
    }
  }
  /** False when the network doesn't count its wait as over yet, or another pass is at it. */
  async function send(hold, owner, at) {
    if (!hold.proof || !holdIsKnown(hold)) throw fail("unknownRecipient");
    const rule = await ruleOf(hold);
    if (!rule || !stillOwner(owner)) throw fail("signedOut");
    if (busy.has(hold.txId)) return false;
    const coin = await coinOfHold(hold);
    if (!coin) throw fail("gone");
    const rate = await networkRate();
    if (!stillOwner(owner)) throw fail("signedOut");
    if (!(coin.blockDaaScore > 0n && at > coin.blockDaaScore + rule.waitScore + 5n)) return false;
    if (!holds.some((entry) => entry.txId === hold.txId && !holdOutcome(entry)) || busy.has(hold.txId)) return false;
    busy.add(hold.txId); changed();
    try {
      const txId = await submit(rule.send(coin, hold.to, unhex(hold.proof), { feeRate: rate }), "Withdrawal sent");
      if (stillOwner(owner)) close(hold.txId, "sent", txId);
    } finally { busy.delete(hold.txId); changed(); }
    return true;
  }
  /** Send It, on one whose wait is over that this device didn't start: what to say when it can't go yet. */
  async function sendNow(hold) {
    const owner = load();
    // null is "sent": never for one that didn't go (K audit 2026-12-20)
    if (!owner) return FAILURES.signedOut;
    if (isActing || busy.has(hold.txId)) return FAILURES.busy;
    const at = await score();
    if (at == null) return FAILURES.noNode;
    try { return (await send(hold, owner, at)) ? null : FAILURES.notYet; } catch (error) {
      refresh().catch(() => {});
      return isUnknown(error) ? SEND_OUTCOME_UNKNOWN_MESSAGE : String(error?.message || error);
    }
  }

  // MARK: Reading

  /** What the network says: what each rule holds, and what became of each withdrawal. */
  async function refresh(again = false) {
    const owner = load();
    if (!owner || (!vaults.length && !holds.some((hold) => !hold.end))) return;
    // every rule up to the current one, and a few past it: another device may have gone on
    const ruleAt = new Map(), used = new Set(ruleAddresses);
    for (const vault of vaults) {
      const rules = await chain(vault);
      if (!stillOwner(owner) || !rules.length) return;
      for (const rule of rules.slice(0, currentIndex(vault) + 6)) { ruleAt.set(rule.address, rule); if (rule.index <= currentIndex(vault)) used.add(rule.address); }
    }
    if (used.size !== ruleAddresses.size) { ruleAddresses = used; save(); }
    const open = holds.filter((hold) => !hold.end), holdAddresses = new Set(open.map((hold) => hold.address));
    // where each of those rules puts a withdrawal: one another device, or someone else, started shows on the node by itself
    const holdRuleAt = new Map([...ruleAt.values()].map((rule) => [rule.holdAddress, rule]));
    const asked = [...new Set([...ruleAt.keys(), ...holdAddresses, ...holdRuleAt.keys()])];
    if (!asked.length) return;
    let all;
    try { all = await ownCoins(asked); } catch {
      // the withdrawals waiting to be told cancelled or sent only need a history
      for (const hold of holds.filter((entry) => !entry.end && entry.pending)) { if (!stillOwner(owner)) return; await settle(hold); }
      return;
    }
    if (!stillOwner(owner)) return;
    const askedPlaces = new Set([...ruleAt.values()].map((rule) => `${rule.vault.raw}:${rule.index}`));
    const heldBy = new Map(), coins = {}, stale = [];
    for (const [address, found] of groupByAddress(all)) {
      const rule = ruleAt.get(address);
      if (!rule) continue;
      for (const coin of found) coins[coinName(coin)] = `${rule.vault.raw}:${rule.index}`;
      const real = found.filter((coin) => coin.amountSompi >= 1_000_000n && !isSpentHere(coinName(coin)));
      // specks anyone can send there are nothing: no transaction can move them (audit 2026-12-16 VA-1)
      if (!isWorthMoving(real)) continue;
      heldBy.set(rule.vault.raw, (heldBy.get(rule.vault.raw) || 0n) + sumOf(real));
      if (rule.index > currentIndex(rule.vault)) advance(rule.vault, rule.index);
      stale.push([rule, real]);
    }
    for (const vault of vaults) if (!heldBy.has(vault.raw)) heldBy.set(vault.raw, 0n);
    balances = heldBy;
    // gone, and not by a spend from here: looked up until the spend is found
    for (const [name, place] of Object.entries(seenCoins)) if (!(name in coins) && askedPlaces.has(place) && !spentHere.has(name)) note(`${place}:${name}`);
    seenCoins = { ...Object.fromEntries(Object.entries(seenCoins).filter(([, place]) => !askedPlaces.has(place))), ...coins };
    save();
    const gone = [];
    for (const hold of open) {
      const coin = all.find((entry) => entry.transactionId === hold.txId && entry.index === 0);
      if (!coin) { gone.push(hold); continue; }
      // a stranger's speck an earlier build took for one (audit 2026-12-16 VA-1)
      if (!holdIsKnown(hold) && coin.amountSompi < VAULT_LEAST_HOLD_SOMPI) { drop(hold); continue; }
      // still there two minutes after it was cancelled or let through: it wasn't
      update(hold.txId, (entry) => ({ score: coin.blockDaaScore, sompi: coin.amountSompi, isUnsure: false, goneAt: null, ...(entry.pendingAt && now() - entry.pendingAt > 2 * MINUTE ? { pending: null, pendingAt: null, endTxId: null } : {}) }));
    }
    // the ones whose wait is over go now, before anything slow is read (audit 2026-12-16 BAT-2)
    await letThrough();
    if (!stillOwner(owner)) return;
    for (const hold of gone) {
      // a stranger's coin taken by a Put Back or a cancel: nothing to tell or settle. Seen again, it's listed again (K audit 2026-12-21 M2)
      if (hold.stray) { drop(hold); continue; }
      const now_ = holds.find((entry) => entry.txId === hold.txId) || hold;
      // a node had it and doesn't any more: no history is needed to say it has left
      if (now_.score != null && !now_.pending && now_.goneAt == null) update(hold.txId, { goneAt: now() });
      if (now_.pending || now() - now_.startedAt > MINUTE) {
        // ten minutes on, with every coin it used still under the rule: it never went
        const usedCoins = now_.spent || [];
        if (now_.score == null && !now_.pending && usedCoins.length && now() - now_.startedAt > 10 * MINUTE && usedCoins.every((name) => name in coins)) drop(now_);
        else await settle(holds.find((entry) => entry.txId === hold.txId) || now_);
      }
      if (!stillOwner(owner)) return;
    }
    // spent by another device, or by someone else who has the words: what it started shows here too
    await lookUpSpent(coins);
    if (!stillOwner(owner)) return;
    await noteHolds(groupByAddress(all.filter((coin) => holdRuleAt.has(coin.address))), holdRuleAt);
    if (!stillOwner(owner)) return;
    // nothing where Kaspa should be: another device may be further along than the few rules looked at
    for (const vault of vaults) {
      if (heldBy.get(vault.raw) !== 0n || unread.has(vault.raw) || now() - (followedAt.get(vault.raw) || 0) <= 10 * MINUTE) continue;
      followedAt.set(vault.raw, now());
      await follow(vault, currentIndex(vault), coins);
      if (!stillOwner(owner)) return;
    }
    // and on any full node, with no history to say: every one of its addresses. Soon when Kaspa that was there is gone and where
    // to isn't known, else once an hour (audit 2026-12-17 V2)
    let isFurther = false;
    for (const vault of vaults) {
      if (again || heldBy.get(vault.raw) !== 0n || isLookingThrough || isActing) continue;
      if (now() - (lookedThroughAt.get(vault.raw) || 0) <= (isMissingKaspa(vault) ? MINUTE : HOUR)) continue;
      lookedThroughAt.set(vault.raw, now());
      let found;
      try { found = await contents(await chain(vault)); } catch { continue; }
      if (!stillOwner(owner)) return;
      if (found.last > currentIndex(vault)) { advance(vault, found.last); isFurther = true; }
    }
    if (!stillOwner(owner)) return;
    if (isFurther) return refresh(true);
    for (const [rule, found] of stale) if (rule.index < currentIndex(rule.vault)) await moveOn(rule, found);
    changed();
  }
  /** Kaspa that was in it is gone, not by anything done here, and where it went hasn't been found. */
  const isMissingKaspa = (vault) => Object.keys(lookUp).some((key) => key.startsWith(`${vid(vault).raw}:`) && key.split(":").length === 4);
  const note = (key) => { if (lookUp[key] == null) lookUp[key] = now(); };
  /** On every look for its first five minutes, as a history is a moment behind, then every ten. */
  const isDue = (key) => !lookUpTriedAt.has(key) || now() - (lookUp[key] ?? 0) < 5 * MINUTE || now() - lookUpTriedAt.get(key) > 10 * MINUTE;

  /** Withdrawals on hold the node shows: one K doesn't know is looked up (who it's for is only in the transaction that started
   *  it) and goes on the list either way. */
  async function noteHolds(found, rules) {
    const owner = account;
    for (const [address, coins] of found) {
      const rule = rules.get(address);
      if (!rule) continue;
      // a withdrawal is never this small: a stranger's specks aren't one (audit 2026-12-16 VA-1)
      for (const coin of coins.filter((entry) => entry.index === 0 && entry.amountSompi >= VAULT_LEAST_HOLD_SOMPI)) {
        const txId = lower(coin.transactionId), known = holds.find((hold) => hold.txId === txId);
        if (known && (known.end || known.stray || (holdIsKnown(known) && known.proof))) continue;
        // anyone can send Kaspa to an address that's been on chain: what didn't come from the vault is no withdrawal, and never a
        // permanent "on hold" with the red dot (K audit 2026-12-20). Asked once a launch; a history that can't say keeps it, as before
        let isStray = notHolds.has(txId);
        if (!isStray && !originRead.has(txId)) {
          const tx = await fullTransaction(txId);
          if (!stillOwner(owner)) return;
          if (tx) {
            originRead.add(txId);
            const from = (tx.inputs || []).map((input) => lower(input.previous_outpoint_address)).filter(Boolean);
            if (from.length && from.length === (tx.inputs || []).length && !from.includes(rule.address)) { notHolds.add(txId); isStray = true; }
          }
        }
        // but not left where nothing can move it either: listed quietly, for Put Back or Send to Safe Address (K audit 2026-12-21
        // M2). One an earlier build listed as a withdrawal turns into one
        if (isStray) {
          const listed = holds.find((hold) => hold.txId === txId && !hold.end && !holdWasStartedHere(hold));
          if (listed) update(listed.txId, { stray: true, warned: true });
          else if (!holds.some((hold) => hold.txId === txId)) {
            holds.push(holdFrom({ txId, vaultRaw: rule.vault.raw, index: rule.index, address, to: "", sompi: coin.amountSompi, startedAt: now(), score: coin.blockDaaScore, startedHere: false, warned: true, stray: true }));
            save();
          }
          continue;
        }
        const isOld = unread.has(rule.vault.raw);
        if (now() - (startReadAt.get(txId) || 0) > 10 * MINUTE) {
          startReadAt.set(txId, now());
          await readRule(rule.vault, rule.index, !isOld);
          if (!stillOwner(owner)) return;
        }
        if (holds.some((hold) => hold.txId === txId)) continue;
        // its age by the network's own count, ten a second
        const at = await score();
        if (!stillOwner(owner) || holds.some((hold) => hold.txId === txId)) return;
        const age = at != null && at > coin.blockDaaScore ? Number((at - coin.blockDaaScore) / VAULT_SCORE_PER_SECOND) * 1000 : 0;
        const hold = holdFrom({ txId, vaultRaw: rule.vault.raw, index: rule.index, address, to: "", sompi: coin.amountSompi, startedAt: now() - age, score: coin.blockDaaScore, startedHere: false, warned: isOld ? true : null });
        holds.push(hold);
        advance(rule.vault, rule.index + 1);
        save();
        // not from the vault was left out above (audit 2026-12-17 V4): the alarm
        if (!isOld) warn(hold);
      }
    }
  }
  /** A withdrawal nobody started here: there's time to stop it. */
  function warn(hold) {
    update(hold.txId, { warned: true });
    noteSpends([hold.txId]);
    notify({ id: `waiting-foreign-${hold.txId}`, title: "A send was started", body: `${vaultAmount(hold.sompi)} is on hold for ${titleOf(hold)}, and it wasn't started on this device. Not you? Cancel it in Covenants > Timed Vaults.`, ring: true });
  }

  async function lookUpSpent(coins) {
    const owner = account, namesAt = new Map();
    for (const key of Object.keys(lookUp)) {
      const parts = key.split(":"), raw = Number(parts[0]), index = Number(parts[1]);
      if (parts.length < 2 || !Number.isInteger(raw) || !Number.isInteger(index) || !vaults.some((vault) => vault.raw === raw)) { delete lookUp[key]; continue; }
      const name = parts.length === 4 ? `${parts[2]}:${parts[3]}` : "";
      // back on the node: the one asked before was behind
      if (name && name in coins) delete lookUp[key];
      else if (isDue(key)) namesAt.set(`${raw}:${index}`, [...(namesAt.get(`${raw}:${index}`) || []), { key, name }]);
    }
    for (const key of [...lookUpTriedAt.keys()]) if (lookUp[key] == null) lookUpTriedAt.delete(key);
    for (const [place, entries] of namesAt) {
      const [raw, index] = place.split(":").map(Number), found = await readRule(raw, index, true);
      if (!stillOwner(owner)) return;
      let isNew = false;
      for (const entry of entries) {
        lookUpTriedAt.set(entry.key, now());
        if (found && (!entry.name || found.spent.has(entry.name))) { delete lookUp[entry.key]; isNew = true; }
        // three minutes gone from the node, and no history says where to: said all the same (owner, 2026-12-31)
        else if (entry.name && !isOwnSpend(entry.name) && now() - (lookUp[entry.key] ?? now()) > 3 * MINUTE
          && !holds.some((hold) => hold.vaultRaw === raw && !holdWasStartedHere(hold) && !hold.stray && now() - hold.startedAt < HOUR)) {
          noteSpends([entry.name]);
          warnMoving(raw, entry.name, now());
        }
        // a day, and no spend or no answer: the coin was never really there, or nobody can say
        else if (now() - (lookUp[entry.key] ?? now()) > DAY) delete lookUp[entry.key];
      }
      if (isNew && found?.spent.size) await follow(raw, index + 1, coins);
      if (!stillOwner(owner)) return;
      save();
    }
  }
  /** Along the chain for as long as each rule has been spent from. Something received and not spent that the node doesn't have
   *  was spent a moment ago: looked up again. */
  async function follow(vault, from, coins) {
    const owner = account, raw = vid(vault).raw;
    for (let index = from; index < chainLength; index += 1) {
      const found = await readRule(raw, index, true);
      if (!stillOwner(owner)) return;
      if (!found) { if (index > from) note(`${raw}:${index}`); return; }
      for (const name of found.received) if (!found.spent.has(name) && !spentHere.has(name) && !(name in coins)) note(`${raw}:${index}:${name}`);
      if (!found.spent.size) return;
    }
  }
  /** Kaspa on an address whose key has been shown goes along to the next, with no wait. */
  async function moveOn(rule, coins) {
    const owner = account, root = rootOf();
    if (isActing || isLookingThrough || !owner || !root) return;
    const rate = await networkRate();
    if (!stillOwner(owner) || isActing || isLookingThrough) return;
    // never a coin another refresh or a send is already spending from here (audit 2026-12-07 L20)
    const free = coins.filter((coin) => !coin.isCoinbase && !isSpentHere(coinName(coin)));
    if (sumOf(free) < VAULT_MINIMUM_SOMPI - VAULT_MAX_FEE_SOMPI) return;
    let spend;
    try { spend = rule.move(free, root, { feeRate: rate }); } catch { return; }
    // a failure takes back only the marks this call added (L20)
    const added = spend.coins.map(coinName).filter((name) => !spentHere.has(name));
    try {
      markSpent(spend);
      await submit(spend, "Moved to the vault's next address");
      // Kaspa K itself put there (the move before, or a Put Back) walks on quietly: it didn't "arrive" (K audit 2026-12-20)
      const isOwnWalk = spend.coins.every((coin) => ownWalks.has(coin.transactionId));
      ownWalks.add(spend.txId);
      if (!isOwnWalk) notify({ id: `vault-moved-${spend.txId}`, title: "Moved Within Your Timed Vault", body: `${vaultAmount(spend.model.outputs[0].amount)} arrived at an address your vault had already used, so K moved it to the vault's next one. The network fee was ${vaultAmount(spend.fee)}.` });
    } catch (error) {
      if (stillOwner(owner) && !isUnknown(error)) for (const name of added) spentHere.delete(name);
      log(`moving on: ${error?.message || error}`);
    }
  }
  /** Its Kaspa isn't there any more: where it went. */
  async function settle(hold) {
    const owner = account;
    const found = await history(hold.address, 1_000).catch(() => ({ complete: false, transactions: [] }));
    if (!stillOwner(owner)) return;
    if (!found.complete) return settleByNode(hold, HOUR);
    const rule = await ruleOf(hold);
    if (!stillOwner(owner)) return;
    const spendsIt = (input) => lower(input.previous_outpoint_hash) === hold.txId && Number(input.previous_outpoint_index) === 0;
    const spend = found.transactions.find((tx) => tx.is_accepted !== false && (tx.inputs || []).some(spendsIt));
    if (spend) {
      // each one spent with others pays at its own place (audit 2026-12-17 V7)
      const inputs = spend.inputs || [], at = inputs.findIndex(spendsIt), place = at < 0 ? 0 : Number(inputs[at].index ?? at);
      const outputs = spend.outputs || [], out = outputs.find((output) => Number(output.index) === place) || outputs[0];
      const went = lower(out?.script_public_key_address);
      let end = "sent";
      if (went && went === rule?.safeAddress) end = "cancelled";
      // a Put Back goes to any later rule of the vault (owner, 2026-12-21)
      else if (went && (await chain(hold.vaultRaw)).some((later) => later.index > hold.index && later.address === went)) end = "back";
      else if (went && went !== hold.to && went === trustedOf(new VaultID(hold.vaultRaw).generation)) end = "escaped";
      else if (!holdIsKnown(hold) && went) update(hold.txId, { to: went });
      finish(hold.txId, end, lower(spend.transaction_id), txTime(spend));
    } else if (hold.score == null && found.transactions.length < 1_000 && !found.transactions.some((tx) => lower(tx.transaction_id) === hold.txId) && now() - hold.startedAt > 30 * MINUTE) {
      // it never got there: no node ever showed it either
      drop(hold);
    } else await settleByNode(hold, 10 * MINUTE);
  }
  /** No history says where one that left went (2026-12-17): its Kaspa, less a fee, is looked for at the places the contract
   *  lets it go, on a node. Found at none of them after a while, it left for somebody else. One node's answer alone never
   *  closes it: its absence seen again minutes later (audit 2026-12-17-2). */
  async function settleByNode(hold, wait) {
    if (hold.pending && hold.pendingAt && hold.endTxId && now() - hold.pendingAt > HOUR) return finish(hold.txId, hold.pending, hold.endTxId, hold.pendingAt);
    const goneAt = holds.find((entry) => entry.txId === hold.txId)?.goneAt;
    if (goneAt == null || hold.pending || hold.score == null || now() - goneAt <= MINUTE) return;
    const rule = await ruleOf(hold);
    if (!rule) return;
    const owner = account;
    // who it's for first: that can be the Trusted Address too, and a send to it is a send
    // a Put Back goes to any later rule (owner, 2026-12-21): another device's to where it has the vault, so every later one up to a
    // few past where this device has it (K audit 2026-12-21 L-Vaults)
    const rules = await chain(hold.vaultRaw), reach = Math.max(currentIndex(hold.vaultRaw), rule.index + 1) + 5;
    if (!stillOwner(owner)) return;
    const later = rules.filter((next) => next.index > rule.index && next.index <= reach);
    // each by what its contract lets the fee be: a Put Back or a send up to VAULT_MAX_FEE_SOMPI; the Safe and Trusted Addresses keep
    // 0.05 KAS: either may be a busy wallet, and a wide window there would file someone else's coin as this one
    const places = [[holdIsKnown(hold) ? hold.to : null, "sent", VAULT_MAX_FEE_SOMPI], [rule.safeAddress, "cancelled", 5_000_000n],
      ...later.map((next) => [next.address, "back", VAULT_MAX_FEE_SOMPI]), [trustedOf(new VaultID(hold.vaultRaw).generation), "escaped", 5_000_000n]];
    let coins;
    try { coins = await nodeCoins([...places.map(([address]) => address).filter(Boolean), hold.address]); } catch { return; }
    if (!stillOwner(owner) || !holds.some((entry) => entry.txId === hold.txId && !holdOutcome(entry) && entry.goneAt != null)) return;
    const at = groupByAddress(coins);
    if ((at.get(hold.address) || []).some((coin) => coin.transactionId === hold.txId && coin.index === 0)) { absentSince.delete(hold.txId); return; }
    for (const [address, end, fee] of places) {
      if (!address) continue;
      // less than it was by a fee: never a deposit of the same amount, nor what the withdrawal itself left in the vault
      const coin = (at.get(lower(address)) || []).find((entry) => entry.transactionId !== hold.txId && entry.blockDaaScore >= hold.score && entry.amountSompi < hold.sompi && entry.amountSompi + fee >= hold.sompi);
      if (coin) return finish(hold.txId, end, coin.transactionId, goneAt);
    }
    if (now() - goneAt <= wait) return;
    if (!absentSince.has(hold.txId)) { absentSince.set(hold.txId, now()); return; }
    if (now() - absentSince.get(hold.txId) <= 3 * MINUTE) return;
    absentSince.delete(hold.txId);
    log("one left, and nothing says where to");
    finish(hold.txId, "sent", hold.txId, goneAt);
  }
  /** A start as the history tells it, built again and hashed: null unless its id is the one it's listed under. */
  function startOf(tx) {
    const payload = (() => { try { return unhex(String(tx?.payload || "")); } catch { return null; } })();
    if (!payload || !hex(payload).startsWith(hex(utf8(VAULT_PAYLOAD_PREFIX)))) return null;
    try {
      const model = {
        version: 0, lockTime: 0n, gas: 0n, subnetworkId: new Uint8Array(20), payload,
        inputs: (tx.inputs || []).map((input) => {
          if (input.previous_outpoint_hash == null || input.previous_outpoint_index == null) throw new Error("no outpoint");
          return { txid: unhex(lower(input.previous_outpoint_hash)), index: Number(input.previous_outpoint_index), sequence: big(input.sequence ?? 0), sigOpCount: 1 };
        }),
        outputs: (tx.outputs || []).map((output) => { const script = scriptPublicKeyFromAddress(lower(output.script_public_key_address)); if (!script) throw new Error("no script"); return { amount: big(output.amount), scriptVersion: 0, script }; }),
      };
      return restModelTxIdHex(model) === lower(tx.transaction_id) ? model : null;
    } catch { return null; }
  }
  /** One rule's history: the coins it received and the ones spent from it. The withdrawals it started that this device didn't
   *  are put on the list. Null when it couldn't be read. */
  async function readRule(vault, index, isNews) {
    const owner = account;
    vault = vid(vault);
    const rules = await chain(vault), rule = rules[index];
    if (!owner || !rule) return null;
    const found = await history(rule.address, 2_000).catch(() => ({ complete: false, transactions: [] }));
    if (!stillOwner(owner) || !found.complete) return null;
    const received = new Set(), spent = new Set();
    for (const tx of found.transactions) {
      if (tx.is_accepted === false) continue;
      const txId = lower(tx.transaction_id);
      for (const output of tx.outputs || []) if (lower(output.script_public_key_address) === rule.address) received.add(`${txId}:${Number(output.index) || 0}`);
      const usedHere = (tx.inputs || []).filter((input) => lower(input.previous_outpoint_address) === rule.address);
      if (!usedHere.length) continue;
      for (const input of usedHere) if (input.previous_outpoint_hash != null) spent.add(`${lower(input.previous_outpoint_hash)}:${Number(input.previous_outpoint_index) || 0}`);
      const known = holds.find((hold) => hold.txId === txId);
      if (known && holdIsKnown(known) && known.proof) continue;
      const first = (tx.outputs || []).find((output) => (Number(output.index) || 0) === 0) || (tx.outputs || [])[0];
      if (!first || lower(first.script_public_key_address) !== rule.holdAddress) {
        // moved on, swept or sent to the Trusted Address: no withdrawal to warn about, and nothing done here either (owner, 2026-12-31)
        if (isNews && !isOwnSpend(txId)) { noteSpends([txId]); warnMoving(vault.raw, txId, txTime(tx)); }
        continue;
      }
      // who it's for, believed only when the transaction told here has that very id: the contract checks the same
      const model = startOf(tx), to = model ? timedVaultRecipient(model.payload) : null;
      if (!to) continue;
      const proof = timedVaultProof(model);
      if (known) { update(txId, { to, proof: proof ? hex(proof) : null }); continue; }
      const hold = holdFrom({ txId, vaultRaw: vault.raw, index, address: rule.holdAddress, to, proof: proof ? hex(proof) : null, sompi: big(first.amount), startedAt: txTime(tx), startedHere: false, warned: isNews ? null : true });
      // a history says it began, not whether it's still there (2026-12-17). No answer: taken as there
      let isThere = true;
      try { isThere = (await coinOfHold(hold)) != null; } catch { /* taken as there */ }
      if (!stillOwner(owner)) return null;
      if (holds.some((entry) => entry.txId === txId)) continue;
      if (!isThere) { hold.pending = "sent"; hold.pendingAt = now(); }
      holds.push(hold);
      save();
      // its wait may be over and the Kaspa still there: there's time to stop it (audit 2026-12-17 V1)
      if (!isThere) await settle(hold); else if (isNews) warn(hold);
      if (!stillOwner(owner)) return null;
      // started and taken back again before this device saw it: only one that left is told by `finish`
      if (!isThere && isNews && !isOwnSpend(txId) && holds.find((entry) => entry.txId === txId)?.end !== "sent") { noteSpends([txId]); warnMoving(vault.raw, txId, txTime(tx)); }
    }
    if (spent.size) advance(vault, index + 1);
    return { received, spent };
  }
  /** How far along a vault found again is, and the withdrawals it started, from its addresses' histories. */
  async function discover(vault) {
    const owner = account;
    vault = vid(vault);
    const rules = await chain(vault);
    if (!stillOwner(owner) || !rules.length) return false;
    const done = discovered.get(vault.raw) ?? -1;
    for (let from = Math.floor(Math.max(0, done) / 100) * 100; from < rules.length;) {
      const window = rules.slice(from, from + 100), indexOf = new Map(window.map((rule) => [rule.address, rule.index]));
      const active = await lastActivity([...indexOf.keys()]);
      if (!active || !stillOwner(owner)) return false;
      const usedIndexes = [...active.keys()].map((address) => indexOf.get(lower(address))).filter((index) => index != null).sort((a, b) => a - b);
      for (const index of usedIndexes.filter((entry) => entry > done)) {
        if (!(await readRule(vault, index, false)) || !stillOwner(owner)) return false;
        advance(vault, index);
        discovered.set(vault.raw, index);
      }
      const last = usedIndexes.at(-1);
      if (last == null || last < from + window.length - 20) break;
      from += window.length;
    }
    discovered.delete(vault.raw);
    return true;
  }

  // MARK: One vault's history (owner, 2026-12-15: all its transactions, like any address's)

  /** What a spend of one of K's scripts did, from its inputs' signature scripts (K CovenantReader). */
  function kindOf(tx) {
    for (const input of tx.inputs || []) {
      try {
        const pushes = parsePushes(unhex(String(input.signature_script || "")));
        if (pushes.length < 2) continue;
        const kind = timedVaultMove(pushes.at(-1), pushes.at(-2), tx.payload || "");
        if (kind) return kind;
      } catch { /* not one of ours */ }
    }
    return null;
  }
  function moveOf(tx, own, onHold) {
    const from = (tx.inputs || []).map((input) => lower(input.previous_outpoint_address)).filter((address) => own.has(address));
    const outputs = tx.outputs || [], landed = outputs.filter((output) => own.has(lower(output.script_public_key_address))).reduce((total, output) => total + big(output.amount), 0n);
    if (!from.length) return { tx, kind: "received", sompi: landed };
    const first = big(outputs[0]?.amount), firstTo = lower(outputs[0]?.script_public_key_address) || null;
    switch (kindOf(tx)) {
      case "waitingHeld": { const model = startOf(tx); return { tx, kind: "started", sompi: first, to: model ? timedVaultRecipient(model.payload) : null }; }
      case "waitingSent": return { tx, kind: "sent", sompi: first, to: firstTo };
      case "waitingCancelled": return { tx, kind: from.some((address) => onHold.has(address)) ? "cancelled" : "swept", sompi: first };
      case "waitingEscaped": return { tx, kind: "escaped", sompi: first };
      case "waitingBack": return { tx, kind: "back", sompi: first };
      default: return landed > 0n ? { tx, kind: "moved", sompi: landed } : { tx, kind: "sent", sompi: first, to: firstTo };
    }
  }
  /** Every transaction of one vault, newest first: across all the addresses its chain has used and its withdrawals on hold.
   *  `complete` is false when some couldn't be read. `moves`: `[{ tx, kind: "received"|"started"|"sent"|"cancelled"|"swept"|
   *  "escaped"|"back"|"moved", sompi, to? }]`. */
  async function vaultHistory(vault) {
    vault = vid(vault);
    const owner = load();
    if (!owner) return { moves: [], complete: false };
    const rules = await chain(vault);
    if (!stillOwner(owner) || !rules.length) return { moves: [], complete: false };
    const placeOf = new Map(rules.slice(0, currentIndex(vault) + 2).map((rule) => [rule.address, rule]));
    let complete = true, asked;
    const active = await lastActivity([...placeOf.keys()]);
    if (active) asked = [...active.entries()].sort((a, b) => b[1] - a[1]).map(([address]) => lower(address));
    else asked = [...placeOf.values()].sort((a, b) => b.index - a.index).map((rule) => rule.address);
    if (asked.length > 100) { asked = asked.slice(0, 100); complete = false; }
    const onHold = new Set(holds.filter((hold) => hold.vaultRaw === vault.raw).map((hold) => hold.address)), byId = new Map();
    const readAll = async (addresses) => {
      for (let start = 0; start < addresses.length; start += 4) {
        if (!stillOwner(owner)) return;
        const results = await Promise.all(addresses.slice(start, start + 4).map((address) => history(address, 200).catch(() => ({ complete: false, transactions: [] }))));
        for (const result of results) { if (!result.complete) complete = false; for (const tx of result.transactions) if (tx.is_accepted !== false) byId.set(lower(tx.transaction_id), tx); }
      }
    };
    await readAll([...asked, ...[...onHold].filter((address) => !asked.includes(address))]);
    // withdrawals this device doesn't know of: what each waits at, from its start
    const more = new Set();
    for (const tx of byId.values()) {
      if (!timedVaultRecipient(tx.payload || "")) continue;
      const from = (tx.inputs || []).map((input) => lower(input.previous_outpoint_address)).find((address) => placeOf.has(address));
      const address = from && placeOf.get(from).holdAddress;
      if (address && !onHold.has(address)) more.add(address);
    }
    for (const address of more) onHold.add(address);
    await readAll([...more]);
    if (!stillOwner(owner)) return { moves: [], complete: false };
    const own = new Set([...placeOf.keys(), ...onHold]);
    const moves = [...byId.values()].map((tx) => moveOf(tx, own, onHold)).sort((a, b) => (Number(b.tx.block_time) || Number.MAX_SAFE_INTEGER) - (Number(a.tx.block_time) || Number.MAX_SAFE_INTEGER));
    if (complete || !histories.has(vault.raw)) histories.set(vault.raw, moves);
    return { moves, complete };
  }

  // MARK: Running

  /** On opening K, coming back to it, and while it's open. One tab at a time. `look`: the Timed Vaults screen opened, so with
   *  no setup here the chain is asked now (a vault another device made shows without Scan for Past Vaults). */
  function run({ look = false } = {}) {
    const owner = load();
    if (!owner || !rootOf() || isActing) return Promise.resolve();
    if (look && !setups().size) restoreLook.asked();
    if (running?.owner === owner) return running.task;
    const work = () => { lastRunAt = now(); return runNow(owner).catch((error) => log(`run: ${error?.message || error}`)); };
    const locks = globalThis.navigator?.locks;
    const task = (locks ? locks.request(`kachat-timed-vaults-${owner}`, { ifAvailable: true }, (lock) => (lock ? work() : null)) : work()).finally(() => { if (running?.task === task) running = null; changed(); });
    running = { owner, task };
    return task;
  }
  async function runNow(owner) {
    beginSpends();
    if (Object.keys(unfinished).length) await settleUnfinished();
    if (!stillOwner(owner)) return;
    await checkFunds();
    if (!stillOwner(owner)) return;
    if (owedMarkers.size || owedSetups.size || safeFirst.size) await settleReturns();
    if (!stillOwner(owner)) return;
    // no setup on this device: the account's data coins bring every vault back from the UTXO set alone (owner, 2026-12-15)
    if (!setups().size) {
      if (isComingSoon() || !restoreLook.isDue()) return;
      restoreLook.began();
      try {
        const found = await restoreFromData();
        if (!stillOwner(owner)) return;
        if (!found) restoreLook.foundNone();
        hasLooked = true;
      } catch (error) {
        log(`restore: ${error?.message || error}`);
        if (!stillOwner(owner)) return;
        if (["unreadable", "madeWithNewer"].includes(error?.code)) { hasLooked = true; restoreLook.foundNone(); return; }
        if (restoreLook.triesAgain() && loop) setTimeout(() => { if (account === owner) run(); }, 20_000);
        return;
      }
    } else hasLooked = true;
    if (!stillOwner(owner)) return;
    // with no vault here too: one made on another device shows up by its marker. One missing is said, never paid for by itself
    await checkBackup();
    if (!stillOwner(owner) || (!vaults.length && !holds.some((hold) => !hold.end))) return;
    await refresh();
    // once a launch: Covenants counts it with no screen of its open
    if (!isSafeRead && stillOwner(owner) && (await safeHoldings()) != null) isSafeRead = true;
    for (const vault of vaults.filter(isRetired)) {
      let places;
      try { places = await safeCoins(vault.generation, vault); } catch { break; }
      if (!stillOwner(owner)) return;
      retiredSafe.set(vault.raw, sumPlaces(places));
    }
    if (!stillOwner(owner)) return;
    // the histories last: what a node knows is dealt with whether or not any server has them
    for (const vault of vaults.filter((entry) => unread.has(entry.raw))) {
      if (!(await discover(vault)) || !stillOwner(owner)) break;
      unread.delete(vault.raw);
      save();
    }
    startLoop();
  }
  /** Something is about to happen, or just did: asked every minute instead of every other. */
  const isSoon = () => Object.keys(lookUp).some(isDue) || holds.some((hold) => hold.pending && !hold.end) || waiting().some((hold) => (holdIsKnown(hold) && holdLetsThroughBySelf(hold) && holdLeavesAt(hold) - now() < 90_000) || now() - hold.startedAt < 3 * MINUTE);
  /** On a beat (the loop's, and the Timed Vaults screen's): what's about to matter every beat, else about once a minute counted from
   *  the last run, whatever ran it (K audit 2026-12-21 B8: an odd-minute rule ran every other beat, and the screen every beat). */
  const isDueOnBeat = () => isSoon() || now() - lastRunAt > 55_000;
  /** With anything under a rule, the network is asked every minute or so while K is open and in sight, on the shared beat. */
  function startLoop() {
    if (!loop || timer || !vaults.length) return;
    timer = onForegroundBeat(() => {
      if (!account || lower(deps.account?.()) !== account) { timer?.(); timer = null; return; }
      if (isDueOnBeat()) return run();
    }, { offsetMs: 3000 });
  }
  /** Pulled down: everything is asked for again at once, whenever it last was. */
  async function lookAgain() {
    lookUpTriedAt = new Map(); followedAt = new Map(); startReadAt = new Map(); lookedThroughAt = new Map(); fundsCheckedAt = 0;
    for (const look of backupLooks.values()) look.at = 0;
    await run();
  }

  // MARK: Where Kaspa goes in (K depositAddress)

  /** Where Kaspa goes now: an address whose key nobody has seen, once the vault's backup is on chain (2026-12-17). */
  async function depositAddress(vault) {
    vault = vid(vault);
    const owner = load();
    if (!owner) return { kind: "signedOut" };
    for (let i = 0; i < 60 && running?.owner === owner; i += 1) await sleep(250);
    followedAt.delete(vault.raw);
    await run();
    const rules = await chain(vault);
    if (!stillOwner(owner) || !rules.length) return { kind: "signedOut" };
    // found again from its marker, its withdrawals not read yet: an address whose key was shown is never handed out
    if (!isPlaceKnown(vault)) return { kind: "unreachable" };
    // the last address's key is on chain and nothing follows it (owner, 2026-12-14)
    if (addressesLeft(vault) === 0) return { kind: "usedUp" };
    const isFresh = () => now() - (backupLooks.get(vault.generation)?.at ?? 0) < MINUTE;
    if (isUnsafe(vault) || !backedUp.has(vault.raw) || !isFresh()) {
      // a look already under way is waited for, not taken for none
      for (let i = 0; i < 40 && isMarking; i += 1) await sleep(250);
      if (!stillOwner(owner)) return { kind: "signedOut" };
      const look = backupLooks.get(vault.generation);
      if (look) look.at = 0;
      await checkBackup();
      if (!stillOwner(owner)) return { kind: "signedOut" };
      if (isUnsafe(vault) || backupLooks.get(vault.generation)?.since != null) return { kind: "notBackedUp" };
      // no look could be had just now: said so, never "on its way" (audit 2026-12-17-2)
      if (!backedUp.has(vault.raw) || !isFresh()) return { kind: isFresh() ? "backingUp" : "unreachable" };
    }
    const { address } = rules[currentIndex(vault)];
    // known before anything goes there: its send is never just "Sent"
    if (!ruleAddresses.has(address)) { ruleAddresses.add(address); save(); }
    return { kind: "address", address };
  }
  const isSure = (look) => look.since != null && look.at - look.since > MINUTE;
  const isUnsafe = (vault) => { const look = backupLooks.get(vid(vault).generation); return missingMarkers.has(vid(vault).raw) || Boolean(look && (look.isGone || isSure(look))); };

  // MARK: The backup (owner, 2026-12-15): marker and data coins

  /** Every coin on one setup's marker addresses, open and closed: `[{ slot, closed, coin, vault }]`. */
  async function readMarkers(root, setup) {
    const placeOf = new Map();
    for (let slot = 0; slot < VAULT_MARKER_SLOTS; slot += 1) for (const closed of [false, true]) { const address = vaultMarkerAddress({ root, generation: setup, slot, closed, network }); if (address) placeOf.set(address, { slot, closed }); }
    const found = [];
    for (const [address, coins] of groupByAddress(await nodeCoins([...placeOf.keys()]))) {
      const place = placeOf.get(address);
      if (!place) continue;
      for (const coin of coins.filter(isPlain)) found.push({ ...place, coin, vault: vaultOfMarker({ amount: coin.amountSompi, root, generation: setup, slot: place.slot, closed: place.closed, network }) });
    }
    return found;
  }
  /** One setup's data coins on chain, by their place (`{ index: coins }`), strangers' coins there too. */
  async function readData(root, setup) {
    const indexOf = new Map();
    for (let index = 0; index < VAULT_DATA_COINS; index += 1) { const address = vaultDataAddress({ root, generation: setup, coin: index, network }); if (address) indexOf.set(address, index); }
    const found = {};
    for (const [address, coins] of groupByAddress(await nodeCoins([...indexOf.keys()]))) {
      const usable = coins.filter(isPlain);
      if (indexOf.has(address) && usable.length) found[indexOf.get(address)] = usable;
    }
    return found;
  }
  /** What they say: each place's coins oldest first, the others tried when those say nothing (audit 2026-12-16 V1). */
  function reading(dataCoins, root, setup) {
    const amounts = [];
    for (let index = 0; index < VAULT_DATA_COINS; index += 1) {
      const coins = (dataCoins[index] || []).filter((coin) => isVaultDataAmount(coin.amountSompi)).sort((a, b) => (a.blockDaaScore < b.blockDaaScore ? -1 : a.blockDaaScore > b.blockDaaScore ? 1 : 0));
      amounts.push(coins.slice(0, 16).map((coin) => coin.amountSompi));
    }
    return readVaultData(amounts, root, setup, network);
  }
  const ruleChainOf = (vault, keys, root) => makeChain({ root, vault, recoveryKey: keys.recovery, safeKey: keys.safe, trusted: keys.trusted });
  /** Vaults of a setup this device has that it doesn't know: made on another device, or missed by a node that was behind. On the
   *  list, where their coins are (audit 2026-12-16 VA-3). True when there was one. */
  async function adopt(markers, setup, root) {
    const owner = account, keys = keysOf(setup);
    if (!owner || !keys) return false;
    let isNew = false;
    for (const { vault, isFirst } of vaultMarkerCandidates(markers)) {
      if (vaults.some((entry) => entry.raw === vault.raw) || owedMarkers.has(vault.raw)) continue;
      if (notVaults.has(vault.raw) && now() - notVaults.get(vault.raw) < HOUR) continue;
      const rules = await ruleChainOf(vault, keys, root);
      if (!stillOwner(owner) || !rules.length) throw fail("signedOut");
      const found = await contents(rules);
      if (!stillOwner(owner)) throw fail("signedOut");
      if (vaults.some((entry) => entry.raw === vault.raw)) continue;
      // beside a vault already here, only one with Kaspa in it is believed
      if (found.isEmpty && !(isFirst && !deleted.has(vault.raw) && !vaults.some((entry) => entry.generation === setup && entry.slot === vault.slot))) { notVaults.set(vault.raw, now()); continue; }
      deleted.delete(vault.raw);
      chains.set(vault.raw, rules);
      current[vault.raw] = found.last;
      unread.add(vault.raw);
      vaults = [...vaults, vault].sort(compareVaultIDs);
      save();
      isNew = true;
      log(`found one made elsewhere, at ${found.last}`);
    }
    return isNew;
  }
  /** How long a look at the backup holds. */
  const pause = (look, isInUse) => (look.since != null ? (isSure(look) ? 10 * MINUTE : 0) : look.isSettling ? 0 : isInUse ? 10 * MINUTE : HOUR);
  /** Whether the account's words would bring every vault back: each has its marker on chain, and every setup its data coins.
   *  Anything missing is said (`needsBackup`), never paid for by itself. */
  async function checkBackup() {
    const owner = account, root = rootOf();
    if (isMarking || isActing || !owner || !root) return;
    isMarking = true;
    const older = [];
    try {
      for (const setup of [...setups().keys()].sort((a, b) => a - b)) {
        const before = backupLooks.get(setup);
        if (before && now() - before.at < pause(before, setup === generation())) continue;
        let markers, data;
        try { markers = await readMarkers(root, setup); data = await readData(root, setup); } catch { return; }
        const keys = keysOf(setup);
        if (!stillOwner(owner) || isActing || !keys) return;
        try { await adopt(markers, setup, root); } catch { /* looked at again */ }
        if (!stillOwner(owner) || isActing) return;
        const look = { at: now(), since: null, isGone: false, isSettling: false };
        let missing = false;
        for (const vault of vaults.filter((entry) => entry.generation === setup)) {
          if (markers.some((marker) => marker.vault?.raw === vault.raw)) missingMarkers.delete(vault.raw);
          else if (now() - (markerSentAt.get(vault.raw) || 0) > 10 * MINUTE) { missing = true; missingMarkers.add(vault.raw); } else look.isSettling = true;
        }
        const expected = encodeVaultData(keys, root, setup, network) || [];
        expected.forEach((amount, index) => {
          const there = (data[index] || []).filter((coin) => isVaultDataAmount(coin.amountSompi)), own = there.filter((coin) => coin.amountSompi === amount);
          if (!own.length) { if (now() - (dataSentAt.get(setup * 100 + index) || 0) > 10 * MINUTE) missing = true; else look.isSettling = true; return; }
          const first = own.reduce((least, coin) => (coin.blockDaaScore < least ? coin.blockDaaScore : least), own[0].blockDaaScore);
          // a stranger's coin there before ours, where a restore looks first: out of the way (audit 2026-12-16 V1)
          const ahead = there.filter((coin) => coin.amountSompi !== amount && coin.blockDaaScore <= first && !isSpentHere(coinName(coin)));
          if (ahead.length) older.push({ index, setup, coins: ahead });
        });
        const these = vaults.filter((entry) => entry.generation === setup).map((entry) => entry.raw);
        if (!missing && !look.isSettling) for (const raw of these) backedUp.add(raw); else if (missing) for (const raw of these) backedUp.delete(raw);
        look.isGone = !Object.keys(data).length && missing;
        if (missing) look.since = before?.since ?? now();
        backupLooks.set(setup, look);
      }
      const needs = [...backupLooks.values()].some((look) => isSure(look) && !look.isGone);
      const lookNow = backupLooks.get(generation()), gone = Boolean(lookNow && isSure(lookNow) && lookNow.isGone);
      if (needsBackup !== needs || isBackupGone !== gone) { needsBackup = needs; isBackupGone = gone; changed(); }
      if (!older.length) return;
      const home = await homeForReturns();
      if (!home || !stillOwner(owner) || isActing) return;
      for (const { index, setup, coins } of older) {
        await giveBack(coins, { key: vaultDataKey({ root, generation: setup, coin: index, network }), redeem: vaultDataRedeem({ root, generation: setup, coin: index, network }) }, home);
        if (!stillOwner(owner) || isActing) return;
      }
    } finally { isMarking = false; }
  }
  /** Coins of one of the vault's own KIP-22 addresses back to `home`, quietly. Returns what came back. */
  async function giveBack(coins, { key, redeem }, home) {
    try {
      const spend = buildVaultReturn({ coins, key, redeem, to: home });
      await submit(spend, "Vault backup coin given back");
      markSpent(spend);
      return spend.model.outputs[0].amount;
    } catch (error) { log(`coin not given back: ${error?.message || error}`); return 0n; }
  }
  /** One notice for everything a deleted vault gave back (owner, 2026-12-15). `neverMade`: a setup that stopped halfway. */
  function announceReturned(sompi, { rings = true, neverMade = false } = {}) {
    if (!(sompi > 0n)) return;
    notify({
      id: `vault-returned-${now()}-${Math.random().toString(36).slice(2, 8)}`, title: neverMade ? "Vault Backup" : "Timed Vault Deleted",
      body: neverMade ? `${vaultAmount(sompi)} came back from a Timed Vault you didn't finish making.` : `${vaultAmount(sompi)} came back from your deleted Timed Vault.`, ring: rings,
    });
  }

  // MARK: A setup that stopped halfway (audit 2026-12-16 VA-4)

  async function settleUnfinished() {
    const owner = account, root = rootOf();
    if (isActing || isSettingUp || !owner || !root) return;
    for (const [key, since] of Object.entries(unfinished)) {
      const setup = Number(key);
      if (!Number.isInteger(setup) || setups().has(setup)) { delete unfinished[key]; save(); continue; }
      let data;
      try { data = await readData(root, setup); } catch { continue; }
      const read = reading(data, root, setup);
      if (!stillOwner(owner) || isActing || isSettingUp) return;
      if (read.kind === "keys") { setKeys(read.keys, setup); delete unfinished[key]; save(); } else if (now() - Number(since) > 10 * MINUTE) {
        // what it was paid with isn't there yet
        const fund = vaultFund({ root, generation: setup, network });
        if (fund && (await isFundingComing(fund.address))) continue;
        if (!stillOwner(owner) || isActing || isSettingUp) return;
        giveUp(setup);
      }
    }
  }
  /** Kaspa on the temporary address of a setup that's over (2026-12-17). Once an hour, one question to a node, and it comes back. */
  async function checkFunds() {
    const owner = account, root = rootOf();
    if (isActing || isSettingUp || generation() === 0 || now() - fundsCheckedAt <= HOUR || !owner || !root) return;
    const kept = setups(), setupOf = new Map();
    for (let setup = 0; setup < Math.min(generation(), VAULT_GENERATIONS); setup += 1) {
      if (kept.has(setup) || owedSetups.has(setup) || unfinished[setup] != null) continue;
      const fund = vaultFund({ root, generation: setup, network });
      if (fund) setupOf.set(fund.address, setup);
    }
    if (!setupOf.size) return;
    let coins, at;
    try { coins = await nodeCoins([...setupOf.keys()]); at = await score(); } catch { return; }
    if (at == null || !stillOwner(owner) || isActing || isSettingUp) return;
    fundsCheckedAt = now();
    for (const [address, there] of groupByAddress(coins)) {
      const setup = setupOf.get(address);
      // half an hour old: another device with the same words may be making its backup there right now
      if (setup == null || sumOf(there.filter(isPlain)) <= 3_000_000n || !there.every((coin) => coin.blockDaaScore > 0n && coin.blockDaaScore + 18_000n < at)) continue;
      owedSetups.add(setup); stopped.add(setup); save();
    }
  }
  /** No vault was ever made with it: its coins come back (`settleReturns`), and the next one is another. */
  function giveUp(setup) {
    delete unfinished[setup];
    owedSetups.add(setup); stopped.add(setup);
    if (setup === generation()) setGeneration(setup + 1);
    dataSentAt = new Map();
    save();
  }
  /** What the paying address must hold for a setup to go on: less what a try that stopped left on the temporary address. */
  async function backupNeeds() { return (await leastNeeded()) + (await busyExtra(VAULT_DATA_COINS + 1)); }
  async function leastNeeded() {
    const owner = load(), setup = generation(), root = rootOf();
    if (!owner || !root || unfinished[setup] == null) return VAULT_BACKUP_MOST_SOMPI;
    let data;
    try { data = await readData(root, setup); } catch { return VAULT_BACKUP_MOST_SOMPI; }
    if (!stillOwner(owner)) return VAULT_BACKUP_MOST_SOMPI;
    if (Object.keys(data).length) {
      const read = reading(data, root, setup);
      if (!stillOwner(owner) || unfinished[setup] == null || isActing) return VAULT_BACKUP_MOST_SOMPI;
      if (read.kind === "keys") return VAULT_BACKUP_MOST_SOMPI;
      giveUp(setup);
      run();
      return VAULT_BACKUP_MOST_SOMPI;
    }
    const fund = vaultFund({ root, generation: setup, network });
    try {
      const there = (await held(fund.address)) + (await onItsWay(fund.address));
      return maxBig(VAULT_BACKUP_MOST_SOMPI > there ? VAULT_BACKUP_MOST_SOMPI - there : 0n, VAULT_MARKER_PAYER_SOMPI);
    } catch { return VAULT_BACKUP_MOST_SOMPI; }
  }
  /** Deleted vaults' marker coins, and everything of the setups let go of, back to one address: tried again on every `run` until
   *  none is left on chain. One notice a pass. */
  async function settleReturns() {
    const owner = account, root = rootOf();
    if (isSettling || isActing || !owner || !root) return;
    isSettling = true;
    try {
      // no vault left but Kaspa on the Safe Address: once it's out, the setup goes
      for (const setup of [...safeFirst]) {
        if (setup === generation() || vaults.some((vault) => vault.generation === setup)) safeFirst.delete(setup);
        // only once a node said its Safe Addresses are empty: with its keys not read (yet), `safeHeld` says 0 without asking, and a
        // release would give back the backup of Kaspa still there (K audit 2026-12-20)
        else if (keysOf(setup) && (await safeHeld(setup)) === 0n && stillOwner(owner)) release(setup);
        if (!stillOwner(owner)) return;
      }
      let home = null, returned = 0n, fromStopped = 0n;
      const homeOnce = async () => (home ??= await homeForReturns());
      const giveBackMarker = async (marker, setup) => {
        await homeOnce();
        if (!stillOwner(owner) || !home || isSpentHere(coinName(marker.coin)) || marker.coin.amountSompi <= 3_000_000n) return;
        const place = { root, generation: setup, slot: marker.slot, closed: marker.closed, network };
        returned += await giveBack([marker.coin], { key: vaultMarkerKey(place), redeem: vaultMarkerRedeem(place) }, home);
      };
      for (const setup of new Set([...owedMarkers].map((raw) => new VaultID(raw).generation))) {
        let coins;
        try { coins = await readMarkers(root, setup); } catch { continue; }
        if (!stillOwner(owner)) return;
        for (const raw of [...owedMarkers].filter((entry) => new VaultID(entry).generation === setup)) {
          const own = coins.filter((marker) => marker.vault?.raw === raw);
          // none: back already, unless it was sent or moved a moment ago
          if (!own.length && now() - (markerSentAt.get(raw) || 0) > 10 * MINUTE) owedMarkers.delete(raw);
          for (const marker of own) await giveBackMarker(marker, setup);
          if (!stillOwner(owner)) return;
        }
      }
      for (const setup of [...owedSetups]) {
        let coins, data, onFund;
        const fund = vaultFund({ root, generation: setup, network });
        try { coins = await readMarkers(root, setup); data = await readData(root, setup); onFund = await held(fund.address); } catch { continue; }
        if (!stillOwner(owner)) return;
        // finished after all, on another device: it's a vault's backup, not a try to give back (audit 2026-12-17 V6)
        if (stopped.has(setup)) {
          let isWhole = isVaultDataMostlyThere(data) && coins.some((marker) => marker.vault);
          if (!isWhole && reading(data, root, setup).kind === "keys") isWhole = true;
          if (isWhole) { owedSetups.delete(setup); stopped.delete(setup); restoreLook = vaultLook(now); save(); continue; }
        }
        const isComing = await isFundingComing(fund.address);
        if (!stillOwner(owner)) return;
        const markers = coins.filter((marker) => marker.coin.amountSompi > 3_000_000n);
        // a stranger's speck that can't be moved never keeps it open
        const dataLeft = Object.entries(data).filter(([, there]) => sumOf(there) > 3_000_000n);
        const before = returned;
        if (!markers.length && !dataLeft.length && onFund <= 3_000_000n && !isComing) {
          owedSetups.delete(setup);
          deleted = new Set([...deleted].filter((raw) => new VaultID(raw).generation !== setup));
          continue;
        }
        for (const marker of markers) await giveBackMarker(marker, setup);
        await homeOnce();
        if (!stillOwner(owner) || !home) return;
        let fundCoins = [];
        try { fundCoins = (await nodeCoins([fund.address])).filter((coin) => isPlain(coin) && !isSpentHere(coinName(coin))); } catch { /* next time */ }
        if (sumOf(fundCoins) > 3_000_000n) returned += await giveBack(fundCoins, fund, home);
        for (const [index, there] of dataLeft) {
          const unspent = there.filter((coin) => !isSpentHere(coinName(coin)));
          if (!stillOwner(owner) || !unspent.length) continue;
          const place = { root, generation: setup, coin: Number(index), network };
          returned += await giveBack(unspent, { key: vaultDataKey(place), redeem: vaultDataRedeem(place) }, home);
        }
        if (stopped.has(setup)) { fromStopped += returned - before; returned = before; }
      }
      if (!stillOwner(owner)) return;
      stopped = new Set([...stopped].filter((setup) => owedSetups.has(setup)));
      save();
      announceReturned(returned);
      announceReturned(fromStopped, { neverMade: true });
    } finally { isSettling = false; }
  }

  // MARK: Restoring (owner, 2026-12-15): from the account's words and the UTXO set alone

  /** Scan for Past Vaults (owner, 2026-12-16): looks now. "found" | "nothing" | "returning" | "recent". Throws when no node answered. */
  async function scanForPast() {
    const owner = load();
    if (!owner) throw fail("signedOut");
    if (setups().size) return vaults.length ? "found" : "nothing";
    const found = await restoreFromData();
    if (!stillOwner(owner)) throw fail("signedOut");
    hasLooked = true;
    const result = found ? "found" : await noteUnfinishedSetups();
    if (result === "found" || result === "returning") run();
    return result;
  }
  /** A backup another device stopped paying for halfway (owner, 2026-12-17): its coins come back. Only when asked to scan, and
   *  half an hour after the last of it. */
  async function noteUnfinishedSetups() {
    const owner = account, root = rootOf();
    if (!owner || !root) throw fail("signedOut");
    const setupOf = new Map();
    for (let setup = 0; setup < VAULT_GENERATIONS; setup += 1) {
      if (owedSetups.has(setup) || unfinished[setup] != null) continue;
      for (let coin = 0; coin < 3; coin += 1) { const address = vaultDataAddress({ root, generation: setup, coin, network }); if (address) setupOf.set(address, setup); }
      const fund = vaultFund({ root, generation: setup, network });
      if (fund) setupOf.set(fund.address, setup);
    }
    const there = new Set([...groupByAddress(await nodeCoins([...setupOf.keys()]))].filter(([, coins]) => coins.some(isPlain)).map(([address]) => setupOf.get(address)));
    let isRecent = false;
    if (there.size) {
      const at = await score();
      if (at == null) throw fail("noNode");
      for (const setup of [...there].sort((a, b) => a - b)) {
        const data = await readData(root, setup), markers = await readMarkers(root, setup), fund = vaultFund({ root, generation: setup, network });
        const onFund = (await nodeCoins([fund.address])).filter(isPlain), coins = [...Object.values(data).flat(), ...onFund];
        // a stranger's speck isn't a backup
        if (sumOf(coins) <= 3_000_000n) continue;
        // a vault is only made once all 35 are out: with a marker that names one, or with all of them there, it's never this
        if (markers.some((marker) => marker.vault)) continue;
        if (Object.keys(data).length && reading(data, root, setup).kind !== "incomplete") continue;
        if (isVaultDataMostlyThere(data)) {
          const places = [];
          for (let slot = 0; slot < VAULT_MARKER_SLOTS; slot += 1) for (const closed of [false, true]) places.push(vaultMarkerAddress({ root, generation: setup, slot, closed, network }));
          const activity = await lastActivity(places);
          if (!activity) throw fail("noNode");
          if (activity.size) continue;
        }
        if (!stillOwner(owner) || isActing || isSettingUp) throw fail("signedOut");
        if (!coins.every((coin) => coin.blockDaaScore > 0n && coin.blockDaaScore + 18_000n < at)) { isRecent = true; continue; }
        log(`scan: setup ${setup} was never finished, given back`);
        giveUp(setup);
      }
    }
    if (!stillOwner(owner)) throw fail("signedOut");
    if (stopped.size || Object.keys(unfinished).length) return "returning";
    return isRecent ? "recent" : "nothing";
  }
  /** Every setup whose data coins are all there: its keys and Trusted Address, then the vaults its markers name, each put where
   *  its coins are. The newest is the one in use. False when this account has none; throws when it has some K can't read. */
  async function restoreFromData() {
    const owner = load(), root = rootOf();
    if (!owner || !root) throw fail("signedOut");
    // one read says which setups there are: their first coins (three, as one may be gone)
    const setupOf = new Map();
    for (let setup = 0; setup < VAULT_GENERATIONS; setup += 1) {
      if (owedSetups.has(setup)) continue;
      for (let coin = 0; coin < 3; coin += 1) { const address = vaultDataAddress({ root, generation: setup, coin, network }); if (address) setupOf.set(address, setup); }
    }
    const there = [...new Set([...groupByAddress(await nodeCoins([...setupOf.keys()]))].map(([address]) => setupOf.get(address)))].sort((a, b) => a - b);
    if (!stillOwner(owner) || !there.length) return false;
    const found = new Map(), open = [], places = new Map(), made = new Map();
    let isUnreadable = false;
    for (const setup of there) {
      const data = await readData(root, setup), read = reading(data, root, setup), markers = await readMarkers(root, setup);
      if (!stillOwner(owner)) return false;
      if (read.kind === "newer") throw fail("madeWithNewer");
      if (read.kind === "older") continue;
      if (read.kind !== "keys") {
        // a vault is only made once all of them are out: with one, it's no try given up
        if (isVaultDataMostlyThere(data) && markers.some((marker) => marker.vault)) isUnreadable = true;
        continue;
      }
      found.set(setup, read.keys);
      // every one of them: a stranger's may be listed, empty, but none of the account's own is ever left out
      for (const { vault } of vaultMarkerCandidates(markers)) {
        if (owedMarkers.has(vault.raw)) continue;
        const rules = await ruleChainOf(vault, read.keys, root);
        if (!stillOwner(owner) || !rules.length) throw fail("signedOut");
        const inside = await contents(rules);
        if (!stillOwner(owner)) throw fail("signedOut");
        if (inside.isEmpty && deleted.has(vault.raw)) continue;
        open.push(vault); places.set(vault.raw, inside.last); made.set(vault.raw, rules);
      }
    }
    if (!found.size) { if (isUnreadable) throw fail("unreadable"); return false; }
    // the ones that could be read are kept; that others are there is said, never left out in silence (K audit 2026-12-31)
    if (isUnreadable) notify({ id: "vault-unread-backup", title: "Some Timed Vaults Couldn't Be Read", body: "K found the backup of more Timed Vaults than it could bring back: part of it is missing on the network. If another device still has them, use them from there." });
    for (const [setup, keys] of found) { setKeys(keys, setup); delete unfinished[setup]; }
    setGeneration(Math.max(...found.keys()));
    vaults = [...new Map(open.map((vault) => [vault.raw, vault])).values()].sort(compareVaultIDs);
    for (const vault of open) { deleted.delete(vault.raw); chains.set(vault.raw, made.get(vault.raw)); current[vault.raw] = places.get(vault.raw); unread.add(vault.raw); }
    save();
    return true;
  }

  // MARK: Who pays, and where returns go (owner, 2026-12-15: never the Chatting Address)

  async function ownList() {
    const chatting = lower(deps.account?.());
    const list = (await deps.ownAddresses?.()) || [];
    return list.map((entry) => ({ ...entry, address: lower(entry.address), balanceSompi: big(entry.balanceSompi), isQuantum: isQuantumIndex(Number(entry.index)) })).filter((entry) => entry.address && entry.address !== chatting);
  }
  /** The addresses that can pay a vault's coins in setup: quantum-protected and regular, fullest first. */
  async function backupPayers() { return (await ownList()).sort((a, b) => (b.balanceSompi > a.balanceSompi ? 1 : b.balanceSompi < a.balanceSompi ? -1 : 0)); }
  /** The address picked in setup when it holds at least `needed`, else the one holding the most. */
  async function payerIndex(needed) {
    const list = (await ownList()).filter((entry) => entry.balanceUnknown !== true && entry.balanceSompi >= needed);
    const picked = list.find((entry) => entry.index === setupStore.payer);
    return (picked || list.sort((a, b) => (b.balanceSompi > a.balanceSompi ? 1 : -1))[0])?.index ?? null;
  }
  function rememberPayer(index) { setupStore.payer = index; saveSetups(); }
  /** Where Take Out and the Safe Address's shortcut send Kaspa: a fresh quantum-protected address reserved for this alone, given
   *  again until a withdrawal uses it. Null when none could be checked on chain. `forReturns`: a vault's own coins coming back have
   *  one of their own, as sharing it with a Take Out tied the two together (K audit 2026-12-20). */
  async function freshTakeOutAddress({ forReturns = false } = {}) {
    const owner = load();
    if (!owner) return null;
    const slot = forReturns ? "returns" : "takeOut", saved = setupStore[slot];
    if (saved && scriptPublicKeyFromAddress(saved) && !holds.some((hold) => hold.to === lower(saved)) && deps.isUsedAddress?.(saved) !== true) {
      // a failed read says nothing: never handed out again on it (audit 2026-12-17-2)
      let sompi = null;
      try { sompi = await held(saved); } catch { /* no answer */ }
      if (!stillOwner(owner)) return null;
      if (sompi === 0n) return saved;
    }
    let fresh = null;
    try { fresh = (await deps.freshQuantumAddress?.())?.address || null; } catch { fresh = null; }
    if (!fresh || !stillOwner(owner)) return null;
    setupStore[slot] = lower(fresh);
    saveSetups();
    return setupStore[slot];
  }
  function usedTakeOutAddress(address) {
    if (!account) return;
    const used = ["takeOut", "returns"].filter((slot) => setupStore[slot] && lower(setupStore[slot]) === lower(address));
    for (const slot of used) setupStore[slot] = null;
    if (used.length) saveSetups();
  }
  /** Where a vault's coins go back to: a fresh quantum-protected address when one paid, else the regular address that paid,
   *  else the regular one holding the most. */
  async function homeForReturns(payer = null) {
    const picked = payer ?? setupStore.payer, regular = (await ownList()).filter((entry) => !entry.isQuantum);
    if (picked != null && !isQuantumIndex(picked)) { const paid = regular.find((entry) => entry.index === picked); if (paid) return paid.address; }
    // a payer nobody remembers too: never the fullest regular address, which tied it all together (audit 2026-12-17)
    if (picked == null || isQuantumIndex(picked) || !regular.length) {
      const fresh = await freshTakeOutAddress({ forReturns: true });
      if (fresh) return fresh;
      if (deps.freshQuantumAddress) return null;
    }
    return regular.sort((a, b) => (b.balanceSompi > a.balanceSompi ? 1 : -1))[0]?.address ?? null;
  }
  /** A Trusted Address typed or scanned: its script, or why it won't do (K VaultRecovery.trustedScript). */
  function trustedCheck(address) {
    const typed = lower(address).split("?")[0];
    const script = scriptPublicKeyFromAddress(typed);
    if (!script || !typed.startsWith(ADDRESS_PREFIX)) return { script: null, problem: FAILURES.invalidAddress };
    if (typed === lower(deps.account?.()) || deps.isOwnAddress?.(typed) || isOwnPlace(typed) || deps.inheritanceAddresses?.()?.has?.(typed)) return { script: null, problem: FAILURES.ownTrusted };
    return { script, problem: null };
  }
  /** A new Recovery Phrase: its 12 words and its two public keys. */
  function makeRecovery() {
    const text = deps.newRecoveryWords ? deps.newRecoveryWords() : engine.kaspa.Mnemonic.random(12).phrase;
    const words = (Array.isArray(text) ? text : String(text).trim().split(/\s+/)).map(lower);
    const keys = deps.phraseKey
      ? { recovery: shownOf(deps.phraseKey(words, PHRASE_KEYS.recovery)), safe: shownOf(deps.phraseKey(words, PHRASE_KEYS.safe)) }
      : vaultRecoveryPublicKeys(engine.kaspa, words);
    return keys?.recovery && keys?.safe ? { words, keys } : null;
  }

  // MARK: Actions: everything that goes on chain has its Review first (owner, 2026-12-15)

  const party = (name, address = null, icon = "vault", detail = null) => ({ name, address, icon, detail });
  function newPlan(headline, note, to) {
    return { headline, note, from: [], to, sompi: 0n, fee: 0n, groups: [], steps: [], through: null, isChained: false, paidBy: null, leavesYou: false, fromCanChange: false, recheck: null, onFirst: null, afterFirst: null, onEnd: null, made: null };
  }
  const addSpend = (plan, spend) => { plan.sompi += spend.model.outputs[0]?.amount ?? 0n; plan.fee += spend.fee; };
  /** One transaction already signed: exactly the one the Review showed. */
  /** `stops`: the hold this one stops. Stamped and saved before it goes: refused or unanswered, that hold still never leaves by
   *  itself (K audit 2026-12-20 M10). */
  function step(group, spend, owner, then = null, { stops = null } = {}) {
    return {
      group, async send() {
        if (!stillOwner(owner)) throw fail("signedOut");
        if (stops) update(stops, { stopTriedAt: now() });
        const before = new Set(spentHere);
        markSpent(spend);
        try { const txId = await submit(spend, "Timed Vault"); if (stillOwner(owner)) then?.(txId); return txId; } catch (error) {
          if (stillOwner(owner) && !isUnknown(error)) spentHere = before;
          throw error;
        }
      },
    };
  }
  function beginAction() { isActing = true; changed(); }
  function endAction() {
    isActing = false;
    for (const look of backupLooks.values()) look.at = 0;
    save();
    run();
  }
  const short = (vault) => vaultWaitTitle(vid(vault).wait);

  /** Everything of the backup a node holds now: `[{ id, vault, coins: [{ address, sompi }], sompi }]`. Null when none answered. */
  async function backupEntries() {
    const owner = load(), root = rootOf();
    if (!owner || !root) return null;
    const entries = [], data = [];
    for (const setup of [...setups().keys()].sort((a, b) => b - a)) {
      let markers, there;
      try { markers = await readMarkers(root, setup); there = await readData(root, setup); } catch { return null; }
      if (!stillOwner(owner)) return null;
      for (const vault of vaults.filter((entry) => entry.generation === setup)) {
        const own = markers.filter((marker) => marker.vault?.raw === vault.raw).map((marker) => ({ address: vaultMarkerAddress({ root, generation: setup, slot: marker.slot, closed: marker.closed, network }), sompi: marker.coin.amountSompi }));
        if (own.length) entries.push({ id: String(vault.raw), vault, coins: own });
      }
      const coins = [];
      for (let index = 0; index < VAULT_DATA_COINS; index += 1) for (const coin of there[index] || []) coins.push({ address: vaultDataAddress({ root, generation: setup, coin: index, network }), sompi: coin.amountSompi });
      if (coins.length) data.push({ id: `data${setup}`, vault: null, coins });
    }
    return [...entries, ...data].map((entry) => ({ ...entry, sompi: entry.coins.reduce((total, coin) => total + coin.sompi, 0n) }));
  }
  /** What comes back to `home`, as a plan's steps: the markers (group 0 for `vault`'s own, else 1), the data coins and, when
   *  the setup goes, what's left on its temporary address. */
  async function addReturns(plan, { setup, vault, markers, data, releases, home, owner, root }) {
    const add = (group, coins, keyed) => {
      // a stranger's coin too small to move never stops the rest
      let spend;
      try { spend = buildVaultReturn({ coins, key: keyed.key, redeem: keyed.redeem, to: home }); } catch { return; }
      addSpend(plan, spend);
      plan.steps.push(step(group, spend, owner));
    };
    for (const marker of markers) {
      const place = { root, generation: setup, slot: marker.slot, closed: marker.closed, network }, isOwnMarker = vault != null && marker.vault?.raw === vault.raw;
      add(isOwnMarker ? 0 : 1, [marker.coin], { key: vaultMarkerKey(place), redeem: vaultMarkerRedeem(place) });
      if (isOwnMarker) plan.from = [party(`${short(vault)}: Vault Backup`, vaultMarkerAddress(place), "vault")];
    }
    for (const [index, there] of Object.entries(data).sort((a, b) => Number(a[0]) - Number(b[0]))) {
      const unspent = there.filter((coin) => !isSpentHere(coinName(coin)) && coin.amountSompi > 3_000_000n);
      const place = { root, generation: setup, coin: Number(index), network };
      if (unspent.length) add(1, unspent, { key: vaultDataKey(place), redeem: vaultDataRedeem(place) });
    }
    if (releases) {
      const fund = vaultFund({ root, generation: setup, network });
      const unspent = (await nodeCoins([fund.address])).filter((coin) => isPlain(coin) && !isSpentHere(coinName(coin)));
      if (sumOf(unspent) > 3_000_000n) add(1, unspent, fund);
    }
    // many addresses: named, not listed
    if (plan.steps.length > 1 || (vault == null && plan.steps.length)) plan.from = [party(TEXT.vaultBackup, null, "vault")];
    if (plan.steps.length) plan.paidBy = `When you made your vaults, ${vaultAmount(plan.sompi + plan.fee)} of your Kaspa was put on chain as their backup. ${vaultAmount(plan.fee)} of it pays the network fee, and the rest comes back to you.`;
  }
  /** An empty vault for good: its own backup coin comes back, and nothing K has finds it again. */
  async function planDelete(vault) {
    vault = vid(vault);
    const owner = load(), root = rootOf(), setup = vault.generation;
    if (!owner || !root || !vaults.some((entry) => entry.raw === vault.raw)) throw fail("signedOut");
    // its Safe Addresses go with it: nothing of it is left behind where K no longer looks
    await checkEmpty(vault, owner, true);
    const isLast = setup !== generation() && !vaults.some((entry) => entry.raw !== vault.raw && entry.generation === setup);
    let safeHolds = 0n;
    if (isLast) { const total = await safeHeld(setup); if (total == null || !stillOwner(owner)) throw fail("noNode"); safeHolds = total; }
    const releases = isLast && safeHolds === 0n;
    const markers = (await readMarkers(root, setup)).filter((marker) => (releases || marker.vault?.raw === vault.raw) && marker.coin.amountSompi > 3_000_000n && !isSpentHere(coinName(marker.coin)));
    const data = releases ? await readData(root, setup) : {};
    const home = await homeForReturns();
    if (!home || !stillOwner(owner)) throw fail("noNode");
    let note = "K can't find it again after this, so Kaspa sent to it later is lost. Its backup coin comes back to you.";
    if (isLast) note += `\n\n${safeHolds > 0n ? `Your Recovery Phrase stays, since your Safe Address still holds ${vaultAmount(safeHolds)}.` : "Its backup of about 10 KAS comes back too."}`;
    const plan = newPlan("Delete for Good", note, party(deps.labelOf?.(home) || TEXT.fresh, home, "wallet"));
    plan.groups = ["This vault's backup coin back to you", "Your vault backup back to you"];
    // Kaspa that arrived while the Review was up: its vault isn't deleted under it (audit 2026-12-16 VA-2)
    plan.recheck = () => checkEmpty(vault, owner, false);
    plan.afterFirst = () => { if (stillOwner(owner)) forgetVault(vault, isLast, safeHolds); };
    await addReturns(plan, { setup, vault, markers, data, releases, home, owner, root });
    const total = plan.sompi;
    plan.onEnd = (allSent) => { usedTakeOutAddress(home); if (allSent) announceReturned(total, { rings: false }); return null; };
    return plan;
  }
  /** Every vault of the setup in use, and its Safe Addresses together, as a node has them now. Null when none answered. */
  async function resetPlaces() {
    const owner = load(), setup = generation();
    if (!owner || !keysOf(setup)) return null;
    const places = [];
    let safe = 0n;
    for (const vault of vaults.filter((entry) => entry.generation === setup)) {
      const rules = await chain(vault);
      let found;
      try { found = await contents(rules, currentIndex(vault) + 6); } catch { return null; }
      if (!rules.length || !stillOwner(owner)) return null;
      places.push({ id: String(vault.raw), kind: "vault", title: short(vault), sompi: found.held + found.onHold, isWaiting: found.onHold > 0n || isLeaving(vault) });
      safe += found.onSafe;
    }
    if (setup !== generation()) return null;
    places.push({ id: "safe", kind: "safe", title: TEXT.safeAddress, sompi: safe, isWaiting: false });
    return places.map((place) => ({ ...place, isClear: place.sompi === 0n && !place.isWaiting }));
  }
  /** The setup in use let go of: its vaults deleted for good, its whole backup back, and the next vault starts with a new
   *  Recovery Phrase and Trusted Address. Only with nothing in any vault, waiting to leave one, or on the Safe Address. */
  async function planReset() {
    const owner = load(), setup = generation(), root = rootOf();
    if (!owner || !root || !keysOf(setup)) throw fail("signedOut");
    const found = await readMarkers(root, setup);
    if (!stillOwner(owner)) throw fail("signedOut");
    // one made on another device is never let go of unseen (audit 2026-12-16 VA-3)
    await adopt(found, setup, root);
    await checkSetupEmpty(setup, owner, true);
    const markers = found.filter((marker) => marker.coin.amountSompi > 3_000_000n && !isSpentHere(coinName(marker.coin)));
    const data = await readData(root, setup), home = await homeForReturns();
    if (!home || !stillOwner(owner)) throw fail("noNode");
    const plan = newPlan("Reset Timed Vaults", "You Can't Recover These Vaults After This\nK and your account's words can't find them again. Kaspa sent to one of their addresses later can be lost for good.", party(deps.labelOf?.(home) || TEXT.fresh, home, "wallet"));
    plan.groups = ["", "Your vault backup back to you"];
    await addReturns(plan, { setup, vault: null, markers, data, releases: true, home, owner, root });
    if (!stillOwner(owner) || setup !== generation()) throw fail("signedOut");
    const total = plan.sompi;
    // Kaspa that arrived since: its vault isn't deleted under it
    plan.recheck = async () => { await adopt(await readMarkers(root, setup), setup, root); await checkSetupEmpty(setup, owner, false); };
    plan.afterFirst = () => { if (stillOwner(owner)) forgetSetup(setup); };
    plan.onEnd = (allSent) => { usedTakeOutAddress(home); if (allSent) announceReturned(total, { rings: false }); return "Deleted. Your Recovery Phrase and Trusted Address were reset too: a new vault starts with new ones."; };
    return plan;
  }
  /** Every vault of a setup off this device, and the setup with them; what didn't come back yet does later (`settleReturns`). */
  function forgetSetup(setup) {
    if (!account || !keysOf(setup)) return;
    for (const vault of vaults.filter((entry) => entry.generation === setup)) forgetVault(vault, false, 0n);
    release(setup);
    // one made on another device since is looked for at once
    restoreLook = vaultLook(now);
  }
  /** What an ordinary send pays over the least to go in at the network's rate: at most 0.1 KAS, and only when its address has that left. */
  function extraFee(least, rate, moving, rest) {
    const storage = storageMass([moving + rest], rest > least ? [moving, rest - least] : [moving]);
    const extra = vaultPriced(least, rate, { storage, moving: 1n << 62n, cap: maxBig(least, VAULT_PAYMENT_MOST_FEE_SOMPI) }) - least;
    return rest > least + extra ? extra : 0n;
  }
  const payerAddress = async (index) => (await ownList()).find((entry) => entry.index === index)?.address || null;
  /** A new vault, with keys of its own whatever its wait: its backup coin, paid by the address picked for it (owner, 2026-12-16). */
  async function planCreate(wait, payerIndexPicked) {
    const owner = load(), root = rootOf(), setup = generation();
    if (!owner || !root || !isValidVaultWait(wait) || !keysOf(setup) || isComingSoon()) throw fail("signedOut");
    const coins = await readMarkers(root, setup);
    if (!stillOwner(owner)) throw fail("signedOut");
    // a slot never used here first; one a deleted vault left is as good, its number is new
    const taken = new Set([...coins.map((marker) => marker.slot), ...vaults.filter((vault) => vault.generation === setup).map((vault) => vault.slot)]);
    const before = new Set([...deleted].map((raw) => new VaultID(raw)).filter((vault) => vault.generation === setup).map((vault) => vault.slot));
    const free = [];
    for (let slot = 0; slot < VAULT_MARKER_SLOTS; slot += 1) if (!taken.has(slot)) free.push(slot);
    // the one whose coin got no answer, tried again: the same, never a second beside it (audit 2026-12-16 VA-14)
    const again = vaults.find((vault) => vault.generation === setup && vault.wait === wait && missingMarkers.has(vault.raw)) || null;
    let vault = again;
    while (!vault) {
      const slot = free.find((entry) => !before.has(entry)) ?? free[0];
      if (slot == null) throw fail("tooMany");
      const picked = VaultID.of({ generation: setup, slot, nonce: Math.floor(Math.random() * VAULT_NONCES), wait });
      if (!deleted.has(picked.raw)) vault = picked;
    }
    const address = vaultMarkerAddress({ root, generation: setup, slot: vault.slot, closed: false, network });
    if (coins.some((marker) => marker.vault?.raw === vault.raw)) {
      // it went after all: nothing to pay
      missingMarkers.delete(vault.raw);
      const plan = newPlan("Create a Timed Vault", "", party(`${short(vault)}: Vault Backup`, address, "vault"));
      plan.made = vault;
      return plan;
    }
    const amount = vaultMarkerAmount(vault, root, { network }), payer = await payerAddress(payerIndexPicked);
    if (!payer || payer === owner) throw fail("signedOut");
    const paying = await held(payer);
    if (!(paying > amount + 2_000_000n)) throw fail("notEnough");
    const rate = await networkRate(5);
    if (!stillOwner(owner)) throw fail("signedOut");
    const least = big(await deps.payFee({ fromIndex: payerIndexPicked, to: address, amountSompi: amount }));
    // enough left to be a coin of its own after it too
    const extra = paying - amount > 30_000_000n ? extraFee(least, rate, amount, paying - amount) : 0n, fee = least + extra;
    const plan = newPlan("Create a Timed Vault", "This small coin stays on chain so your account's words can always find this vault. It comes back when you delete the vault.", party(`${short(vault)}: Vault Backup`, address, "vault"));
    plan.from = [party(deps.labelOf?.(payer) || "", payer, "wallet")];
    plan.fromCanChange = true;
    plan.groups = ["This vault's backup coin"];
    plan.sompi = amount; plan.fee = fee; plan.leavesYou = true; plan.made = vault;
    plan.steps = [{
      group: 0, async send() {
        if (!stillOwner(owner)) throw fail("signedOut");
        // on the list before it's paid: K closed in between, `checkBackup` looks whether it went
        if (!again) vaults = [...vaults, vault].sort(compareVaultIDs);
        safeFirst.delete(setup);
        markerSentAt.set(vault.raw, now());
        save();
        try {
          return lower(await deps.paySend({ fromIndex: payerIndexPicked, to: address, amountSompi: amount, extraFeeSompi: extra, expectedFeeSompi: fee, expectedAddress: payer }));
        } catch (error) {
          if (stillOwner(owner)) {
            markerSentAt.delete(vault.raw);
            // no answer: it may be there, so the vault stays and is looked at again, and takes nothing in until it's seen (VA-14)
            if (isUnknown(error)) missingMarkers.add(vault.raw); else if (!again) vaults = vaults.filter((entry) => entry.raw !== vault.raw);
            save();
          }
          throw error;
        }
      },
    }];
    plan.onEnd = () => { chain(vault).catch(() => {}); return null; };
    return plan;
  }
  /** Whether what's on a setup's data addresses is a try nobody finished, whose coins can come back (audit 2026-12-16 VA-6). */
  async function isGivenUp(setup, data, root) {
    const read = reading(data, root, setup), markers = await readMarkers(root, setup);
    if (read.kind === "newer") throw fail("madeWithNewer");
    if (read.kind === "keys") throw fail("foundEarlier");
    if (read.kind === "older") return true;
    if (markers.some((marker) => marker.vault)) { if (isVaultDataMostlyThere(data)) throw fail("unreadable"); return false; }
    if (read.kind !== "incomplete") return false;
    // another device may be at it this minute (audit 2026-12-17 V6): then the next setup is used, and this one left alone
    const at = await score();
    if (at == null) throw fail("noNode");
    return Object.values(data).every((coins) => coins.every((coin) => coin.blockDaaScore > 0n && coin.blockDaaScore + 18_000n < at));
  }
  /** The setup's backup: every data coin of these keys, paid by the address picked through the temporary paying address, before
   *  the first vault can be made. Coins already there for these keys are kept, and so is what the temporary address holds. */
  async function planBackup(keys, payerIndexPicked) {
    const owner = load(), root = rootOf();
    if (!owner || !root || isComingSoon()) throw fail("signedOut");
    // none on this device: never before knowing there are none on chain (2026-12-16)
    if (!setups().size && (await restoreFromData())) {
      hasLooked = true;
      // these very keys: the last try got all of it out, and there's nothing more to pay (audit 2026-12-16 VR-8)
      const now_ = keysOf(generation());
      if (!now_ || encodeVaultSetup(now_) !== encodeVaultSetup(keys)) throw fail("foundEarlier");
    }
    // the first setup free: never one stream over two contents, and nothing linked to what was there
    let setup = generation(), open = null;
    while (!open) {
      if (setup >= VAULT_GENERATIONS) throw fail("noSetupsLeft");
      const expected = encodeVaultData(keys, root, setup, network);
      if (!expected) throw fail("notThisVault");
      const data = await readData(root, setup);
      if (!stillOwner(owner)) throw fail("signedOut");
      let isTaken = owedSetups.has(setup), next = setup + 1;
      if (!isTaken && Object.keys(data).length) {
        // any of it exactly these keys': a try that stopped goes on, whatever a stranger sent there
        const isOurs = expected.some((amount, index) => (data[index] || []).some((coin) => coin.amountSompi === amount));
        if (!isOurs) { isTaken = true; if (await isGivenUp(setup, data, root)) giveUp(setup); if (!stillOwner(owner)) throw fail("signedOut"); }
      } else if (!isTaken && !dataSentAt.size && unfinished[setup] == null) {
        const first = vaultDataAddress({ root, generation: setup, coin: 0, network }), activity = await lastActivity([first]);
        if (activity) isTaken = activity.size > 0;
        else if (!hasGeneration()) { isTaken = true; next = 8 + Math.floor(Math.random() * 16); }
        if (!stillOwner(owner)) throw fail("signedOut");
      }
      if (isTaken) { setup = next; dataSentAt = new Map(); setGeneration(setup); save(); } else open = { expected, data };
    }
    const chosen = setup;
    const plan = await backupPlan([{ setup: chosen, expected: open.expected, there: open.data }], [], payerIndexPicked, owner, root);
    plan.headline = "Back Up Your Vault";
    // before any of it is paid: whatever this stops at is found again, or comes back (audit 2026-12-16 VA-4)
    plan.onFirst = () => { if (stillOwner(owner)) { unfinished[chosen] = now(); save(); } };
    plan.onEnd = (allSent) => {
      if (!stillOwner(owner) || !allSent) return null;
      rememberPayer(payerIndexPicked);
      // kept on this device; on chain as data coins, so the account's words alone bring it back anywhere
      setKeys(keys, chosen); delete unfinished[chosen]; save();
      return null;
    };
    return plan;
  }
  /** What's missing of the backup, sent again: the data coins and markers `checkBackup` didn't find. */
  async function planRepair() {
    const owner = load(), root = rootOf();
    if (!owner || !root) throw fail("signedOut");
    const items = [], markers = [];
    // none of it there any more: reset elsewhere, and never paid for again (`isBackupGone`)
    for (const setup of [...setups().keys()].sort((a, b) => a - b)) {
      if (backupLooks.get(setup)?.isGone) continue;
      const keys = keysOf(setup), expected = keys && encodeVaultData(keys, root, setup, network);
      if (!expected) continue;
      items.push({ setup, expected, there: await readData(root, setup) });
      const there = new Set((await readMarkers(root, setup)).map((marker) => marker.vault?.raw).filter((raw) => raw != null));
      markers.push(...vaults.filter((vault) => vault.generation === setup && !there.has(vault.raw)));
      if (!stillOwner(owner)) throw fail("signedOut");
    }
    const plan = await backupPlan(items, markers, null, owner, root);
    plan.headline = "Back Up Again";
    plan.onEnd = (allSent) => { if (allSent) { needsBackup = false; changed(); } return null; };
    return plan;
  }
  /** Data coins and markers paid from the temporary address, filled first by one ordinary send from the payer. */
  async function backupPlan(items, markers, picked, owner, root) {
    const sends = [];
    for (const item of items) {
      for (let index = 0; index < VAULT_DATA_COINS; index += 1) {
        if ((item.there[index] || []).some((coin) => coin.amountSompi === item.expected[index])) continue;
        sends.push({ outputs: [{ address: vaultDataAddress({ root, generation: item.setup, coin: index, network }), amount: item.expected[index] }], sent: () => { dataSentAt.set(item.setup * 100 + index, now()); save(); } });
      }
    }
    for (const vault of markers) sends.push({ outputs: [{ address: vaultMarkerAddress({ root, generation: vault.generation, slot: vault.slot, closed: false, network }), amount: vaultMarkerAmount(vault, root, { network }) }], sent: () => { markerSentAt.set(vault.raw, now()); save(); } });
    const plan = newPlan("Back Up Your Vault", "About 10 KAS is kept on chain as a backup, so your account's words alone restore your vaults. It comes back when you reset.", party(TEXT.vaultBackup, null, "vault"));
    plan.groups = ["Payment for the backup", "Backup coins"];
    plan.isChained = true;
    plan.leavesYou = true;
    if (!sends.length) return plan;
    const fund = vaultFund({ root, generation: items.at(-1)?.setup ?? generation(), network });
    if (!fund) throw fail("signedOut");
    await pay(sends, fund, plan, picked, owner);
    return plan;
  }
  /** Coins of exact amounts paid from a temporary KIP-22 address, filled first by one ordinary send from the payer (group 0). */
  async function pay(sends, fund, plan, picked, owner) {
    const rate = await networkRate(CHAINED_SECONDS);
    const each = sends.map((send) => vaultPaymentFee({ fund, outputs: send.outputs, feeRate: rate }));
    const fees = each.reduce((total, fee) => total + fee, 0n), coins = sends.reduce((total, send) => total + send.outputs.reduce((sum, output) => sum + big(output.amount), 0n), 0n);
    const needed = coins + fees;
    // a payment for it that went out and isn't there yet counts: never paid twice (audit 2026-12-17 T-A)
    const coming = await onItsWay(fund.address), onFund = await held(fund.address), have = onFund + coming;
    // never one on top of a payment still coming. Short once it's there (fees went up meanwhile), the next try pays the rest
    const short = needed > have && coming === 0n ? maxBig(needed - have, 20_000_000n) : 0n;
    plan.sompi = coins; plan.fee = fees; plan.through = fund.address;
    if (fees > 50_000_000n) plan.note = `The network is busy right now, so the fee is higher than usual. You can wait for a quieter time and pay much less.${plan.note ? `\n\n${plan.note}` : ""}`;
    if (short > 0n) {
      const index = picked ?? (await payerIndex(short + 5_000_000n)), payer = index == null ? null : await payerAddress(index);
      if (index == null || !payer || !stillOwner(owner)) throw fail("notEnough");
      const paying = await held(payer);
      if (!(paying > short)) throw fail("notEnough");
      const least = big(await deps.payFee({ fromIndex: index, to: fund.address, amountSompi: short }));
      const extra = extraFee(least, rate, short, paying - short), fee = least + extra;
      if (!stillOwner(owner)) throw fail("signedOut");
      plan.fee += fee;
      plan.from = [party(deps.labelOf?.(payer) || "", payer, "wallet")];
      plan.fromCanChange = true;
      plan.steps.push({
        group: 0, async send() {
          if (!stillOwner(owner)) throw fail("signedOut");
          const before = fundings[fund.address];
          // kept before it goes: K closed in between still knows there's one
          fundings[fund.address] = { txId: null, sompi: String(short + coming), at: now() };
          save();
          let txId;
          try { txId = lower(await deps.paySend({ fromIndex: index, to: fund.address, amountSompi: short, extraFeeSompi: extra, expectedFeeSompi: fee, expectedAddress: payer })); } catch (error) {
            if (stillOwner(owner)) {
              // no answer: followed by its id, so another address never pays for the same again
              if (isUnknown(error)) fundings[fund.address] = { ...fundings[fund.address], txId: lower(error.txid || error.txId || "") || null };
              else if (before) fundings[fund.address] = before; else delete fundings[fund.address];
              save();
            }
            throw error;
          }
          if (stillOwner(owner)) { fundings[fund.address] = { ...fundings[fund.address], txId }; save(); }
          // the rest is paid from it
          await waitForFunding(fund.address, needed, owner);
          return txId;
        },
      });
    } else if (coming > 0n) {
      const enough = minBig(needed, have), txId = fundings[fund.address]?.txId || "";
      plan.from = [party("Your payment, already on its way", fund.address, "vault")];
      plan.leavesYou = false;
      plan.steps.push({ group: 0, async send() { if (!stillOwner(owner)) throw fail("signedOut"); await waitForFunding(fund.address, enough, owner); return txId; } });
    } else plan.from = [party("What's left of your last try", fund.address, "vault")];
    const change = [];
    sends.forEach((send, at) => {
      plan.steps.push({
        group: 1, async send() {
          if (!stillOwner(owner)) throw fail("signedOut");
          // a node that hasn't seen the one before it yet refuses this one: a moment, then again
          for (let tries = 0; ; tries += 1) {
            try {
              const listed = (await nodeCoins([fund.address], { free: true })).filter((coin) => isPlain(coin) && !isSpentHere(coinName(coin)));
              const known = new Set(listed.map(coinName));
              const spend = buildVaultPayment({ fund, outputs: send.outputs, coins: [...listed, ...change.filter((coin) => !known.has(coinName(coin)) && !isSpentHere(coinName(coin)))], fee: each[at] });
              const txId = await submit(spend, "Vault backup coin");
              markSpent(spend);
              // its change pays for the next one before any node lists it
              if (spend.model.outputs.length > send.outputs.length) change.push({ transactionId: txId, index: send.outputs.length, amountSompi: spend.model.outputs.at(-1).amount, blockDaaScore: 0n, address: fund.address });
              send.sent();
              return txId;
            } catch (error) {
              // no answer says nothing: never a second one beside it
              if (tries >= 7 || isUnknown(error) || !stillOwner(owner)) throw error;
              await sleep(1_500);
            }
          }
        },
      });
    });
  }
  /** What was paid to a temporary address and isn't there yet. 0 once it landed, or when the network doesn't have it any more. */
  async function onItsWay(address) {
    const owner = load(), funding = fundings[address];
    if (!owner || !funding) return 0n;
    const hasLanded = async () => (await nodeCoins([address])).some((coin) => (funding.txId ? coin.transactionId === funding.txId : coin.amountSompi === big(funding.sompi)));
    const forget = () => { if (stillOwner(owner) && fundings[address]?.txId === funding.txId) { delete fundings[address]; save(); } };
    if (await hasLanded()) { forget(); return 0n; }
    if (!stillOwner(owner)) throw fail("signedOut");
    const age = now() - Number(funding.at);
    // no answer, or K closed before it came: still coming for ten minutes (audit 2026-12-17-2)
    if (!funding.txId) { if (age > 10 * MINUTE) { forget(); return 0n; } return big(funding.sompi); }
    if (age < 2 * MINUTE) return big(funding.sompi);
    if (await engine.getMempoolEntry?.(funding.txId)) return big(funding.sompi);
    if (await hasLanded()) { forget(); return 0n; }
    if (age <= 15 * MINUTE) return big(funding.sompi);
    forget();
    return 0n;
  }
  /** Whether one is, as far as anybody can tell: nothing is let go of before it's there. */
  async function isFundingComing(address) {
    if (!fundings[address]) return false;
    try { return (await onItsWay(address)) > 0n || fundings[address] != null; } catch { return true; }
  }
  /** Until the payment is in a block, however busy the network is: ten minutes, then it's said, and a try again goes on waiting. */
  async function waitForFunding(address, needed, owner) {
    for (let i = 0; i < 300; i += 1) {
      if (!stillOwner(owner)) throw fail("signedOut");
      let there = null;
      try { there = await held(address); } catch { /* again */ }
      if (there != null && there >= needed) { delete fundings[address]; save(); return; }
      await sleep(2_000);
    }
    throw fail("stillWaiting");
  }
  /** Everything on a vault's addresses handed out so far, as spends of at most eight coins of one address. */
  async function batches(vault) {
    vault = vid(vault);
    const rules = await chain(vault);
    if (!rules.length) throw fail("signedOut");
    const byAddress = new Map(rules.slice(0, currentIndex(vault) + 2).map((rule) => [rule.address, rule]));
    const coins = (await ripe(await ownCoins([...byAddress.keys()], { free: true }))).filter((coin) => coin.amountSompi >= 1_000_000n && !isSpentHere(coinName(coin)));
    const found = [];
    for (const [address, there] of groupByAddress(coins)) { const rule = byAddress.get(address); if (rule) for (const batch of splitVaultCoins(there)) found.push({ rule, coins: batch }); }
    return found.sort((a, b) => a.rule.index - b.rule.index);
  }
  const vaultParty = (vault, spends) => { const addresses = new Set(spends.map((spend) => spend.rule.address)); return party(short(vault), addresses.size === 1 ? [...addresses][0] : null, "vault"); };
  async function holdContext(hold) {
    const owner = load(), rule = await ruleOf(hold), keys = keysOf(new VaultID(hold.vaultRaw).generation);
    if (!owner || !rule || !keys) throw fail("signedOut");
    return { owner, rule, keys };
  }
  async function liveCoin(hold, owner) {
    const coin = await coinOfHold(hold);
    if (!coin || !stillOwner(owner)) { await refresh(); throw fail("gone"); }
    return coin;
  }
  /** One withdrawal to the Safe Address, signed by the Recovery Phrase typed in (never kept): the account's words can't cancel. */
  async function planCancel(hold, words) {
    const { owner, rule, keys } = await holdContext(hold), key = recoveryKeyFor(words, keys);
    if (!key) throw fail("notThisVault");
    const coin = await liveCoin(hold, owner), spend = rule.cancel(coin, key, { feeRate: await urgentRate() });
    const plan = newPlan("Cancel the Send", `It never reaches ${titleOf(hold)}. It goes to your Safe Address, not back into the vault.`, party(TEXT.safeAddress, rule.safeAddress, "vault"));
    plan.from = [party(TEXT.onHold, hold.address, "hourglass")];
    plan.groups = ["Cancel the withdrawal"];
    addSpend(plan, spend);
    plan.steps = [step(0, spend, owner, (txId) => close(hold.txId, "cancelled", txId), { stops: hold.txId })];
    return plan;
  }
  /** Speed Up (owner, 2026-12-16): one withdrawal to who it was started for, now, signed by the Recovery Phrase typed in. */
  async function planHurry(hold, words) {
    const { owner, rule, keys } = await holdContext(hold);
    if (!hold.proof || !holdIsKnown(hold)) throw fail("unknownRecipient");
    const key = recoveryKeyFor(words, keys);
    if (!key) throw fail("notThisVault");
    const coin = await liveCoin(hold, owner), spend = rule.hurry(coin, hold.to, unhex(hold.proof), key, { feeRate: await urgentRate() });
    const plan = newPlan("Speed Up", "It goes out now instead of waiting, and can't be cancelled after that.", party(titleOf(hold), hold.to, "person"));
    plan.from = [party(TEXT.onHold, hold.address, "hourglass")];
    plan.groups = ["Send it now"];
    addSpend(plan, spend);
    plan.steps = [step(0, spend, owner, (txId) => close(hold.txId, "sent", txId))];
    return plan;
  }
  /** Put Back in Vault (owner, 2026-12-16): one withdrawal back into the vault, signed by the account's words. Straight to the
   *  address the vault is on now (owner, 2026-12-21), never one it already used. */
  async function planBack(hold) {
    const { owner, rule } = await holdContext(hold), root = rootOf();
    if (!root) throw fail("signedOut");
    // the last rule has none after it: Send to Safe Address is its way back (K audit 2026-12-21 L-Vaults)
    if (rule.isLast) throw fail("lastAddress");
    const rules = await chain(hold.vaultRaw), coin = await liveCoin(hold, owner);
    if (!stillOwner(owner) || !rules.length) throw fail("signedOut");
    // how far along the vault is as a node has it, all its addresses: another device may have moved it on, and a Put Back to an
    // address already used lands where its key is on chain (K audit 2026-12-21 L-Vaults). A read that fails falls back to where
    // this device has it: Kaspa landing on a used rule is walked on
    try { await lookThrough(hold.vaultRaw, owner); } catch { /* where this device has it */ }
    if (!stillOwner(owner)) throw fail("signedOut");
    const feeRate = await urgentRate();
    if (!stillOwner(owner)) throw fail("signedOut");
    // where the vault is now, or the one after the hold's if this device hasn't seen it move that far
    const target = rules[Math.max(currentIndex(hold.vaultRaw), rule.index + 1)];
    if (!target) throw fail("lastAddress");
    const spend = rule.back(coin, target, rules, root, { feeRate });
    const plan = newPlan("Put Back in Vault", "It goes back into your vault. Sending it again starts a new wait.", party(short(hold.vaultRaw), target.address, "vault"));
    plan.from = [party(TEXT.onHold, hold.address, "hourglass")];
    plan.groups = ["Back into the vault"];
    addSpend(plan, spend);
    plan.steps = [step(0, spend, owner, (txId) => { ownWalks.add(lower(txId)); close(hold.txId, "back", txId); }, { stops: hold.txId })];
    return plan;
  }
  /** Everything in the vault to the Safe Address, signed by the Recovery Phrase typed in. Withdrawals on hold are cancelled first. */
  async function planSweep(vault, words) {
    vault = vid(vault);
    const owner = load(), keys = keysOf(vault.generation);
    if (!owner || !keys) throw fail("signedOut");
    const key = recoveryKeyFor(words, keys);
    if (!key) throw fail("notThisVault");
    const plan = newPlan("Sweep to Safe Address", "Every withdrawal on hold is cancelled and everything in the vault goes to your Safe Address. Do this if your account's words may have leaked.", party(TEXT.safeAddress, null, "vault"));
    const landing = new Set();
    plan.groups = ["Cancel the withdrawal", "Everything in the vault"];
    await lookThrough(vault, owner);
    const rate = await urgentRate();
    // a stranger's coin there too: nothing is left where only these words could move it (K audit 2026-12-21 M2)
    for (const hold of [...waiting(), ...strays()].filter((entry) => entry.vaultRaw === vault.raw)) {
      const rule = await ruleOf(hold), coin = rule && await coinOfHold(hold);
      if (!rule || !coin || !stillOwner(owner)) continue;
      // too small to move: the rest still goes
      let spend;
      try { spend = rule.cancel(coin, key, { feeRate: rate }); } catch { continue; }
      landing.add(rule.safeAddress);
      addSpend(plan, spend);
      plan.steps.push(step(0, spend, owner, (txId) => close(hold.txId, "cancelled", txId), { stops: hold.txId }));
    }
    if (plan.steps.length) plan.from.push(party(TEXT.onHold, null, "hourglass"));
    const spends = await batches(vault);
    if (!stillOwner(owner)) throw fail("signedOut");
    for (const { rule, coins } of spends) {
      let spend;
      try { spend = rule.recover(coins, key, { feeRate: rate }); } catch { continue; }
      landing.add(rule.safeAddress);
      addSpend(plan, spend);
      // on to the next address, so the next sweep has a Safe Address of its own
      plan.steps.push(step(1, spend, owner, () => advance(vault, rule.index + 1)));
    }
    if (landing.size === 1) plan.to.address = [...landing][0];
    if (spends.length) plan.from.unshift(vaultParty(vault, spends));
    if (!plan.steps.length) throw fail("nothingToMove");
    return plan;
  }
  /** Vaults' Kaspa to their Trusted Address, at once, signed by the account's words. Null: every vault of the setup in use and its
   *  Safe Address (I Lost My Recovery Phrase). One: a vault whose Recovery Phrase was let go of. */
  async function planEscape(only = null) {
    only = only == null ? null : vid(only);
    const owner = load(), root = rootOf(), setup = only ? only.generation : generation(), keys = keysOf(setup);
    if (!owner || !root || !keys) throw fail("signedOut");
    // everything means the ones made on another device too, with what they have on hold (audit 2026-12-16 VA-3)
    if (!only && (await adopt(await readMarkers(root, setup), setup, root))) await refresh();
    if (!stillOwner(owner)) throw fail("signedOut");
    const ids = only ? [only] : vaults.filter((vault) => vault.generation === setup);
    for (const vault of ids) await lookThrough(vault, owner);
    const rate = await urgentRate();
    const plan = newPlan(only ? "Send to Trusted Address" : "Send Everything to Trusted Address",
      only ? "Everything in this vault goes to its Trusted Address now, with no wait." : "Everything in your Timed Vaults goes to your Trusted Address now, with no wait: Kaspa in them, withdrawals waiting to leave, and your Safe Address. Then you can make a new vault.",
      party(TEXT.trustedAddress, trustedOf(setup), "trusted"));
    plan.groups = ["Withdrawals on hold", "Everything in the vault", TEXT.safeAddress];
    for (const hold of [...waiting(), ...strays()].filter((entry) => ids.some((vault) => vault.raw === entry.vaultRaw))) {
      const rule = await ruleOf(hold), coin = rule && await coinOfHold(hold);
      if (!rule || !coin || !stillOwner(owner)) continue;
      let spend;
      try { spend = rule.escapeHold(coin, root, { feeRate: rate }); } catch { continue; }
      addSpend(plan, spend);
      plan.steps.push(step(0, spend, owner, (txId) => close(hold.txId, "escaped", txId), { stops: hold.txId }));
    }
    if (plan.steps.length) plan.from.push(party(TEXT.onHold, null, "hourglass"));
    for (const vault of ids) {
      const spends = await batches(vault);
      if (!stillOwner(owner)) throw fail("signedOut");
      for (const { rule, coins } of spends) {
        let spend;
        try { spend = rule.escape(coins, root, { feeRate: rate }); } catch { continue; }
        addSpend(plan, spend);
        // this rule's key is on chain then: what arrives next goes to the one after it
        plan.steps.push(step(1, spend, owner, () => advance(vault, rule.index + 1)));
      }
      if (spends.length) plan.from.push(vaultParty(vault, spends));
    }
    // one vault's too: nothing else could take Kaspa from a Safe Address whose phrase was let go of (audit 2026-12-16 VR-7)
    for (const place of await safeCoins(setup, only)) {
      for (const batch of splitVaultCoins(place.coins)) {
        let spend;
        try { spend = escapeSafe({ coins: batch, place: place.place, safeKey: keys.safe, trusted: keys.trusted, root, feeRate: rate, network }); } catch { continue; }
        addSpend(plan, spend);
        plan.steps.push(step(2, spend, owner));
      }
      plan.from.push(party(TEXT.safeAddress, place.address, "vault"));
    }
    if (only && !plan.steps.length) throw fail("nothingToMove");
    return plan;
  }
  /** Everything on every Safe Address to `to`, signed with the Recovery Phrase's Safe Address key (typed in, never kept). */
  async function planMoveFromSafe(to, words) {
    const owner = load(), setup = generation(), keys = keysOf(setup), root = rootOf();
    if (!owner || !keys || !root) throw fail("signedOut");
    const key = safeKeyFor(words, keys);
    if (!key) throw fail("notThisVault");
    const destination = lower(to);
    if (!scriptPublicKeyFromAddress(destination)) throw fail("invalidAddress");
    const why = deps.inheritanceRefusal?.(destination) || (isGone(destination) ? FAILURES.deletedVault : null);
    if (why) throw new TimedVaultsError("refused", why);
    // what another device moved further along too, and vaults made there, as an escape does (K audit 2026-12-31)
    if (await adopt(await readMarkers(root, setup), setup, root)) await refresh();
    if (!stillOwner(owner)) throw fail("signedOut");
    for (const vault of vaults.filter((entry) => entry.generation === setup)) await lookThrough(vault, owner);
    const places = await safeCoins(setup);
    if (!stillOwner(owner)) throw fail("signedOut");
    if (!places.length) throw fail("nothingToMove");
    const rate = await networkRate();
    const plan = newPlan("Move from Safe Address", "", party(deps.labelOf?.(destination) || "", destination, "wallet"));
    plan.groups = [TEXT.safeAddress];
    for (const place of places) {
      for (const batch of splitVaultCoins(place.coins)) {
        const spend = spendSafe({ coins: batch, place: place.place, to: destination, safePrivateKey: key, trusted: keys.trusted, root, feeRate: rate, network });
        addSpend(plan, spend);
        plan.steps.push(step(0, spend, owner));
      }
      plan.from.push(party(TEXT.safeAddress, place.address, "vault"));
    }
    plan.onEnd = () => { usedTakeOutAddress(destination); return null; };
    return plan;
  }

  /** A plan's transactions going out, one after another (K VaultRun). `onChange(run)` after each. The run: `{ states:
   *  ["waiting"|"working"|{ sent: txId }|{ failed: message }], isBusy, succeeded, allSent, error, outcome, isUnsure, nothingWent,
   *  isSlow }`. A chained plan stops at its first failure. */
  async function runPlan(plan, onChange = () => {}) {
    const state = { states: plan.steps.map(() => "waiting"), isBusy: true, succeeded: false, allSent: false, error: null, outcome: null, isUnsure: false, nothingWent: false, isSlow: false };
    const tell = () => { try { onChange(state); } catch { /* a screen already gone */ } };
    beginAction();
    tell();
    try {
      try { await plan.recheck?.(); } catch (error) { state.error = String(error?.message || error); state.nothingWent = true; return state; }
      let sent = 0;
      // before anything goes, so what stops halfway is known
      plan.onFirst?.();
      if (!plan.steps.length) plan.afterFirst?.();
      for (let index = 0; index < plan.steps.length; index += 1) {
        state.states[index] = "working"; tell();
        const slow = setTimeout(() => { state.isSlow = true; tell(); }, 8_000);
        try {
          const txId = await plan.steps[index].send();
          state.states[index] = { sent: txId };
          if (sent === 0) plan.afterFirst?.();
          sent += 1;
        } catch (error) {
          const message = isUnknown(error) ? SEND_OUTCOME_UNKNOWN_MESSAGE : String(error?.message || error);
          if (isUnknown(error)) state.isUnsure = true;
          state.nothingWent = error?.code === "stillWaiting" ? false : sent === 0 && !state.isUnsure;
          state.states[index] = { failed: message };
          state.error = message;
          if (plan.isChained) break;
        } finally { clearTimeout(slow); state.isSlow = false; tell(); }
      }
      state.allSent = sent === plan.steps.length;
      if (sent > 0 || !plan.steps.length) state.outcome = plan.onEnd?.(state.allSent) ?? null;
      // some of it out, each on its own: over, and the list says which didn't go
      state.succeeded = state.allSent || (sent > 0 && !plan.isChained);
      return state;
    } finally { state.isBusy = false; endAction(); tell(); }
  }

  return {
    TEXT, FAILURES,
    run, refresh: () => refresh(), lookAgain, isSoon,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** The account left, or was deleted: nothing of it stays to be written back. */
    reset() { if (timer) timer(); timer = null; account = null; clear(); load(); },
    /** Saved in another tab. */
    reload(storageKey) { if (account && (storageKey === vaultsKey(account) || storageKey === setupsKey(account))) { const owner = account; account = null; load(); if (account !== owner) changed(); } },
    vaults: () => { load(); return [...vaults]; }, balance: (vault) => balances.get(vid(vault).raw), onSafe: () => onSafe, isComingSoon,
    waiting: () => { load(); return waiting(); }, left: () => { load(); return left(); }, past: () => { load(); return past(); },
    strays: () => { load(); return strays(); },
    /** Put Back is offered: never on the last rule, which has no address after it (K audit 2026-12-21 L-Vaults). */
    canPutBack: (hold) => hold.index < chainLength - 1,
    isDueOnBeat: () => { load(); return isDueOnBeat(); },
    /** Kaspa on hold to send: the red dot and the banner. */
    onHold: () => { load(); return waiting().length; },
    totalSompi: () => { load(); return [...balances.values()].reduce((total, sompi) => total + sompi, onSafe) + waiting().reduce((total, hold) => total + hold.sompi, 0n); },
    hasKaspaUnderRules: () => { load(); return waiting().length > 0 || vaults.some((vault) => balances.get(vault.raw) !== 0n); },
    titleOf, holdLeavesAt, isBusy: (txId) => busy.has(txId), needsBackup: () => needsBackup, isBackupGone: () => isBackupGone, hasSetup, hasLooked: () => hasLooked,
    generation: () => { load(); return generation(); }, isRetired, retiredSafe: (vault) => retiredSafe.get(vid(vault).raw) || 0n, addressesLeft, knownAddress, currentAddress, isMissingKaspa,
    canAdd: () => { load(); return !isComingSoon() && vaults.filter((vault) => vault.generation === generation()).length < VAULT_MAX_VAULTS; },
    refusal, addresses: () => { load(); return [...ruleAddresses]; }, isVaultAddress, isOwnPlace, isGone, isOwn,
    depositAddress, quote, start, sendNow, history: vaultHistory, knownHistory: (vault) => histories.get(vid(vault).raw) || null, addressLines, addressBalances,
    safeHoldings, backupEntries, resetPlaces, checkBackup, scanForPast, restoreFromData, backupNeeds, backupPayers, freshTakeOutAddress, usedTakeOutAddress,
    trustedAddress, trustedCheck, makeRecovery, setSettingUp: (value) => { isSettingUp = Boolean(value); }, setListShown: (value) => { isListShown = Boolean(value); changed(); }, isListShown: () => isListShown,
    planCreate, planBackup, planRepair, planCancel, planHurry, planBack, planSweep, planEscape, planMoveFromSafe, planDelete, planReset, runPlan, networkRate,
    /** The next moment K could let one through. */
    nextLeavesAt: () => { load(); const next = waiting().find((hold) => holdIsKnown(hold) && holdLetsThroughBySelf(hold)); return next ? holdLeavesAt(next) : null; },
    /** For tests: the chain of a vault. */
    chainOf: chain,
  };
}

// MARK: - Words for a wait (K WaitingPeriodText)

const counted = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;
/** "1 day, 2 hours, 30 minutes"; whole weeks stay weeks (K WaitingPeriodText.length). */
export function vaultWaitLength(seconds) {
  if (seconds >= 604_800 && seconds % 604_800 === 0) return counted(seconds / 604_800, "week");
  const days = Math.floor(seconds / 86_400), hours = Math.floor((seconds % 86_400) / 3600), minutes = Math.floor((seconds % 3600) / 60);
  return [days && counted(days, "day"), hours && counted(hours, "hour"), minutes && counted(minutes, "minute")].filter(Boolean).join(", ") || counted(0, "minute");
}
/** "1 Day" (K WaitingPeriodText.heading). */
export const vaultWaitHeading = (seconds) => vaultWaitLength(seconds).replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
/** A vault's name: "1 Day Wait", "10 Minute Wait", "1 Day, 2 Hours Wait" (K WaitingPeriodText.title). */
export function vaultWaitTitle(seconds) {
  const heading = vaultWaitHeading(seconds), units = heading.split(", ").length;
  return `${units === 1 && heading.endsWith("s") ? heading.slice(0, -1) : heading} Wait`;
}
/** "23 hr, 12 min"; nothing left is "" (K WaitingPeriodText.left). */
export function vaultTimeLeft(until, at = Date.now()) {
  const seconds = (until - at) / 1000;
  if (seconds <= 0) return "";
  const s = Math.max(60, seconds), days = Math.floor(s / 86_400), hours = Math.floor((s % 86_400) / 3600), minutes = Math.floor((s % 3600) / 60);
  if (s >= 86_400) return [days && `${days} ${days === 1 ? "day" : "days"}`, hours && `${hours} hr`].filter(Boolean).join(", ");
  if (s >= 3600) return [hours && `${hours} hr`, minutes && `${minutes} min`].filter(Boolean).join(", ");
  return `${minutes} min`;
}
export { VaultID, IS_TESTNET as TIMED_VAULTS_TESTNET };
