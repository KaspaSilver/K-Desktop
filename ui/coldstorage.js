// Cold Storage tab — desktop match of iOS's ColdStorageListView + ColdStorageDetailView:
// KasSigner kpub ACCOUNTS (extended public keys), not raw addresses. The list shows each account
// on Manage Addresses' card look (K b49a021d ColdStorageAccountCard): a lock and its name, a red
// trash, its balance and worth, then Copy kpub, kpub QR, Rename (in place) and Alerts On / Off,
// and "Tap to View Addresses"; "Paste kpub" and "Scan" live at the bottom exactly like iOS. No
// kpub is ever shown as text (K b0f0a4e6): it reveals every address of the account, so it is only
// copied or shown as a QR. Opening an account is laid out as Manage Addresses (K b49a021d): the
// full-width Total Balance card, each address on Manage Addresses' address card, Discover
// Addresses and Address Visibility at the top right, and the floating + for a Regular or a
// Quantum-Protected address. Keys never enter the picture — signing (send/compound) stays on the
// KasSigner device.

import { getEndpoint } from "../engine/endpoints.js";
import { NETWORK_ID, KAS_UNIT, lowercasedKaspaAddress } from "../engine/network.js";
import { coinAddressFinder } from "../engine/coin-address.js";
import { sompiFromUserText, kasToSompi, kasTextFromSompi, fiatTextFloorFromSompi, checkedUtxoAnswer } from "../engine/amounts.js";
import { kachatOwnersOfNames } from "./kachat-names-live.js";
import { renderAddressDomainsTab } from "./address-domains-tab.js";
import { cycleBarHtml, cycleChanged } from "./cycle-button.js";
import { userFacingError, alertDialog, confirmDialog, ACTION_TILE_ICONS, DIALOG_PANEL_ICONS } from "./dialogs.js";
// Rename in place on the account and address cards (K b49a021d InlineRename), and swipe left to
// hide an address, as Manage Addresses has both.
import { startInlineRename, inlineRenameActive } from "./inline-rename.js";
import { registerActionMenu, askInPanel } from "./action-menu.js";
import { attachRowSwipes } from "./row-swipe.js";
import { receiveNoteIcon } from "./kusdt-icons.js";
import { drawKasSignerFrame } from "../engine/qr.js";
import jsQR from "jsqr";
import {
  KSPT_MAX_INPUTS, MIN_RELAY_FEE_PER_GRAM, REFERENCE_MASS_FOR_FEE_EDITOR,
  looksLikeKspt, decodeKspt, chunkQrFrames, QrFrameAccumulator,
  calculateMass, calculateFee, fetchQuotedFeeRateSompiPerGram,
  buildUnsignedTransaction, previewAutomaticSelection, estimateMaxAmount,
  compoundInputs, unsignedToKsptBytes, broadcastSigned, isValidKaspaAddress,
  fetchSpendableUtxos, utxoKey, isScriptHashAddress, KCC3_SIG_SCRIPT_LEN, QUANTUM_COMPOUND_NEEDS_FRESH_ADDRESS, storageMass,
} from "./kspt.js";
// KasSigner v1.1's quantum-resistant (KCC-3) addresses (K 961fc05a): records, names, the change pick.
import {
  COLD_QUANTUM_INDEX_BASE, isColdQuantumIndex, normalizeQuantumRecords, unitMarksAsChange, quantumDefaultLabel,
  quantumAddressInput, parseUnitNumber, quantumIndexOf, afterQuantumRemoval, pickFreshQuantumChange,
  ownChangeHistoryAmount, QUANTUM_CHAIN_RECEIVE, QUANTUM_CHAIN_CHANGE,
} from "./cold-quantum.js";
import { quantumSpentFromHistory } from "../engine/quantum.js";
// The card rules (K b49a021d): the sort, Used / Unused, the quantum tag, the toasts.
import {
  sortColdEntries, coldUsageState, coldQuantumTone, coldDiscoverySummary, coldAccountRenameValue,
  coldAlertsToast, coldHideRefusal, mergeColdAccountsById, coldFundedHiddenIndexes, coldShownEntries,
  coldTotalSompi, coldScreenName, coldClipboardStillHolds, coldUsedRecheck, coldActivityReloader,
} from "./cold-cards.js";
import { addressCardKasText, totalCardKasText } from "./wallet-balance.js";
import { closeActiveScanner, scanKaspaAddress, scanQrCode } from "./qr-scan.js";
import { transactionBelongsInHistory } from "../engine/sync.js";
import { historyKind } from "../engine/explorer.js";
import { historyIconHtml } from "./explorer.js";
import { addressHistoryMemory, fetchAddressHistoryResult, loadAddressHistory } from "./address-history.js";
import { fetchAddressActivity, pastTheFloor } from "./spending-discovery.js";
import {
  recipientCardHtml, recipientStatusHtml, amountEntryHtml, layoutAmountEntry, sanitizeAmountText,
  feeControlsHtml, feeSpeedsHtml, resetFeeSection, coinControlSummaryText, refreshRecipientAddressBook, nameNotFoundText,
  createSwipeUpScreen, formatSompiPlain,
} from "./send-kaspa-components.js";
// Cold Storage's send in steps (KaPay 05db583): the shared step pieces and their look.
import {
  keypadHtml, wireKeypad, applyKeypadKey, stepChipHtml, stepQuestionHtml, reviewRowHtml, reviewAddressHtml,
  keypadAmountTextHtml, paintKeypadAmount, HIGH_FEE_SOMPI,
} from "./send-steps.js";
import "./send-steps.css";
import "./coldstorage-steps.css";
import "./coldstorage-cards.css";
// Multisig wallets are listed here and open here; their Send is this flow with one of them as its source
// (K 345a03c3).
import { multisigCardsHtml, multisigButtonHtml, multisigWalletCount, multisigOpens, handleMultisigClick, renderMultisigWallet, multisigWalletShown, openMultisigSetup, openSign, multisigSummaryHtml, multisigReplacesNoteHtml } from "./multisig-screens.js";
import { readMultisigImport } from "./multisig.js";
import { listPortfolios, addTransactionToPortfolio, portfolioIdsHoldingKaspaTx, createPortfolio, PORTFOLIO_EMPTY_TEXT, historicalKasPrice, parsePortfolioNumber, formatPortfolioCurrency } from "./portfolio.js";

const COLD_ACCOUNTS_KEY = "kachat-cold-accounts-v1"; // account-scoped: [{ id, label, kpub, addedAt, maxIndex, labels, hidden }]
const COLD_UTXO_LABELS_KEY = "kachat-cold-utxo-labels-v1"; // account-scoped: { [address]: { [outpointKey]: label } }

let deps = null;
let rootEl = null;
let modalsEl = null;
let accounts = [];
let activeAccountId = null;   // null = list screen
let activeMultisigId = null;  // a multisig wallet's page is up instead
let multisigAddress = null;   // one of its addresses' page over that: { place, address, sompi, name }
let multisigOwn = new Set();  // every address that wallet watches: what stays inside it in a history
// Address Visibility checklist sub-screen (paged whole-row toggles, same tool
// as Manage Spending Addresses) — replaced the old Hidden Addresses list.
let showingVisibility = false;
let visibilityPage = 0;
let visibilityToken = 0;
// Session cache (address → { sompi, used }) so paging back and forth is instant.
const visUsageCache = new Map();
let detailEntries = [];       // [{ index, address, balanceSompi?, everUsed? }] undefined = pending
let detailLoading = false;
let detailBusy = null;        // "generate" | "discover" | "refresh" | null
let detailToken = 0;
let balanceCache = new Map(); // address -> sompi, per opened account

// Per-address screen (iOS ColdStorageAddressTransactionHistoryView)
let activeAddressIndex = null; // non-null = address screen within the open account
let addressTab = "transactions";
/** An address's pages, in the cycle button's order (K ColdStorageAddressTransactionHistoryView). */
const COLD_ADDRESS_PAGES = [["transactions", "History"], ["utxos", "UTXOs"], ["kachat", "Usernames"]];
let addrTxs = { state: "idle", txs: [], error: null };
let addrUtxos = { state: "idle", entries: [], error: null };
let addrToken = 0;
// Addresses of the open account that hold a .kachat name (iOS 881ada6 ownersOfNames, where the
// registry is launched) — drives the "Contains username" row tag and list ordering.
let detailDomainOwning = new Set();
/// The open account's quantum addresses whose key a spend has put on chain (the slashed shield).
let detailQuantumSpent = new Set();
/// Live scan position while discovering (iOS DiscoveryProgress): `{ checkingIndex, foundCount }`,
/// shown under the Total Balance (K b49a021d discoveryStatus).
let detailDiscoveryProgress = null;
/// Each account's balance on the list's card (K b49a021d ColdStorageListView.balances): its
/// addresses summed, the last known at once, then read live. account id -> sompi.
const listBalances = new Map();
let listBalancesToken = 0;
/// The account screen's swipe left to hide (Manage Addresses' machinery, ui/row-swipe.js).
let detailRowSwipes = null;

function nowId() {
  return typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `c-${Date.now()}-${Math.random()}`;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

function normalizeAccount(raw) {
  return {
    id: raw.id || nowId(),
    label: raw.label || "Cold Storage",
    kpub: raw.kpub,
    addedAt: raw.addedAt || 0,
    // Mirrors iOS ColdStorageAccount.maxAddressIndex: addresses 0...maxIndex exist.
    maxIndex: Number.isFinite(raw.maxIndex) ? Math.max(0, Math.floor(raw.maxIndex)) : 0,
    labels: raw.labels && typeof raw.labels === "object" ? raw.labels : {},
    hidden: Array.isArray(raw.hidden) ? raw.hidden : [],
    // Per-account receive notifications (iOS notifyOnReceive); older records read as on.
    receiveNotifications: raw.receiveNotifications !== false,
    // The KasSigner's quantum-resistant (KCC-3, m/22') addresses watched in this account, in the
    // order added, each `{ address, unitIndex, chain, addedAt }` (K 961fc05a
    // ColdStorageAccount.quantumAddresses). A unit never exports a 22' kpub, so each is scanned or
    // pasted from the unit's address screen. They sit at COLD_QUANTUM_INDEX_BASE + position in the
    // account's index space (labels, hidden).
    quantumAddresses: normalizeQuantumRecords(raw.quantumAddresses),
  };
}

/// The stored accounts, normalized, without touching the live list. A record stored without an id
/// keeps the id the live list already gave it (same kpub), so it isn't renamed on every read.
function readStoredAccounts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_ACCOUNTS_KEY)) || "[]") || [];
    return parsed.filter((a) => a?.kpub).map((raw) => normalizeAccount(
      raw.id ? raw : { ...raw, id: accounts.find((a) => a.kpub === raw.kpub)?.id },
    ));
  } catch { return []; }
}

/// Re-reads the stored accounts INTO the live ones, matched by id (audit 2026-11-27): an action
/// holding an account across an await keeps writing into the list that gets saved, instead of a
/// detached copy a background re-read left behind.
function loadState() {
  accounts = mergeColdAccountsById(accounts, readStoredAccounts());
}

function saveState() {
  localStorage.setItem(deps.accountScopedKey(COLD_ACCOUNTS_KEY), JSON.stringify(accounts));
}

function activeAccount() {
  return accounts.find((a) => a.id === activeAccountId) || null;
}

/// The live record for `id`, looked up again right before a write (audit 2026-11-27): an action
/// that awaited (a node read, a confirm, a rename being typed) writes into the account as it is
/// now, or not at all when it was removed meanwhile.
function liveAccount(id) {
  return (id && accounts.find((a) => a.id === id)) || null;
}

/// The open account's live record, but only while `id` is still the open one.
function liveActiveAccount(id) {
  return id && activeAccountId === id ? liveAccount(id) : null;
}

// Per-UTXO labels, keyed "txid:index" and scoped per address — mirrors iOS's
// ColdStorageManager.setUtxoLabel / loadUtxoLabels.
function loadColdUtxoLabelsMap() {
  try { return JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_UTXO_LABELS_KEY)) || "{}") || {}; }
  catch { return {}; }
}

function coldUtxoLabels(address) {
  return loadColdUtxoLabelsMap()[address] || {};
}

function setColdUtxoLabel(address, outpointKey, label) {
  const map = loadColdUtxoLabelsMap();
  const forAddress = { ...(map[address] || {}) };
  const clean = String(label || "").trim();
  if (clean) forAddress[outpointKey] = clean;
  else delete forAddress[outpointKey];
  if (Object.keys(forAddress).length) map[address] = forAddress;
  else delete map[address];
  localStorage.setItem(deps.accountScopedKey(COLD_UTXO_LABELS_KEY), JSON.stringify(map));
}

/** Removes the coin labels of every address `account` derived (0..maxIndex). */
function dropColdUtxoLabelsFor(account) {
  let addresses = [];
  try { addresses = deriveReceiveAddresses(account.kpub, 0, (Number(account.maxIndex) || 0) + 1); } catch { return; }
  const map = loadColdUtxoLabelsMap();
  let changed = false;
  for (const entry of addresses) {
    const address = typeof entry === "string" ? entry : entry?.address;
    if (address && map[address]) { delete map[address]; changed = true; }
  }
  if (!changed) return;
  try { localStorage.setItem(deps.accountScopedKey(COLD_UTXO_LABELS_KEY), JSON.stringify(map)); } catch { /* kept */ }
}

/** Removes the coin labels of `account`'s quantum addresses that no remaining account watches. */
function dropColdQuantumUtxoLabels(account) {
  const kept = new Set(accounts.flatMap((a) => (a.quantumAddresses || []).map((q) => q.address)));
  const map = loadColdUtxoLabelsMap();
  let changed = false;
  for (const { address } of account.quantumAddresses || []) {
    if (kept.has(address) || !map[address]) continue;
    delete map[address];
    changed = true;
  }
  if (!changed) return;
  try { localStorage.setItem(deps.accountScopedKey(COLD_UTXO_LABELS_KEY), JSON.stringify(map)); } catch { /* kept */ }
}

function utxoOutpointKey(outpoint) {
  return `${outpoint?.transactionId || ""}:${outpoint?.index ?? ""}`;
}

// Persisted per-account balance/used cache — stale-while-revalidate: reopening an account
// renders the last-known numbers instantly while the batched refresh runs behind them.
const COLD_CACHE_KEY = "kachat-cold-cache-v1"; // account-scoped: { [accountId]: { balances, used, ts } }

function loadPersistedAccountCache(accountId) {
  try {
    const map = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_CACHE_KEY)) || "{}") || {};
    return map[accountId] || null;
  } catch { return null; }
}

function persistAccountCache(accountId) {
  try {
    const map = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_CACHE_KEY)) || "{}") || {};
    const balances = {};
    const used = {};
    for (const entry of detailEntries) {
      if (entry.balanceSompi !== undefined) balances[entry.address] = entry.balanceSompi;
      if (entry.everUsed !== undefined) used[entry.address] = entry.everUsed;
    }
    map[accountId] = { balances, used, ts: Date.now() };
    localStorage.setItem(deps.accountScopedKey(COLD_CACHE_KEY), JSON.stringify(map));
  } catch { /* cache is best-effort */ }
}

function dropPersistedAccountCache(accountId) {
  try {
    const map = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_CACHE_KEY)) || "{}") || {};
    delete map[accountId];
    localStorage.setItem(deps.accountScopedKey(COLD_CACHE_KEY), JSON.stringify(map));
  } catch { /* cache is best-effort */ }
}

// Where-you-were persistence: refreshing the page reopens the same cold-storage account
// (and address screen) you were looking at, with its data freshly reloaded.
const COLD_SPOT_KEY = "kachat-cold-spot-v1"; // account-scoped: { accountId, addressIndex }

function saveColdSpot(spot) {
  try {
    if (!spot?.accountId) localStorage.removeItem(deps.accountScopedKey(COLD_SPOT_KEY));
    else localStorage.setItem(deps.accountScopedKey(COLD_SPOT_KEY), JSON.stringify(spot));
  } catch { /* best-effort */ }
}

async function restoreColdSpot() {
  let spot = null;
  try { spot = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_SPOT_KEY)) || "null"); }
  catch { return; }
  if (!spot?.accountId || activeAccountId !== null) return;
  if (!accounts.some((a) => a.id === spot.accountId)) { saveColdSpot(null); return; }
  await openAccount(spot.accountId);
  if (spot.addressIndex != null && activeAccountId === spot.accountId) {
    const entry = detailEntries.find((e) => e.index === spot.addressIndex);
    if (entry) openAddressScreen(entry.index);
  }
}

// ---------------------------------------------------------------------------
// kpub helpers
// ---------------------------------------------------------------------------

function validateKpub(kpub) {
  const trimmed = String(kpub || "").trim();
  if (!trimmed) return null;
  try {
    const generator = deps.engine.kaspa.PublicKeyGenerator.fromXPub(trimmed);
    // Prove it derives before accepting it.
    generator.receiveAddressAsStrings(NETWORK_ID, 0, 1);
    return trimmed;
  } catch {
    return null;
  }
}

function deriveReceiveAddresses(kpub, start, end) {
  const generator = deps.engine.kaspa.PublicKeyGenerator.fromXPub(kpub);
  return generator.receiveAddressAsStrings(NETWORK_ID, start, end);
}

function displayLabelFor(account, index) {
  const custom = account.labels?.[index] ?? account.labels?.[String(index)];
  if (custom) return custom;
  if (isColdQuantumIndex(index)) {
    const record = account.quantumAddresses?.[index - COLD_QUANTUM_INDEX_BASE];
    return quantumDefaultLabel(record?.chain, record?.unitIndex);
  }
  return `Address #${index}`;
}

// ---------------------------------------------------------------------------
// Quantum-resistant (KCC-3) addresses (K 961fc05a ColdStorageManager / ColdStorageSendEngine)
// ---------------------------------------------------------------------------

// What is known for good about a quantum address, per wallet: `spent` - a spend put its key on
// chain (the slashed shield; never change); `used` - it took a send's change or a compound, which
// the history API may not show yet. Both only grow.
const COLD_QUANTUM_MARKS_KEY = "kachat-cold-quantum-marks-v1"; // account-scoped: { used: [], spent: [] }

// `owner` (K 5d9bb760, audit 2026-12-01 L3): the account the marks are filed under, the one active
// now by default; a send passes the account it started on.
function loadQuantumMarks(owner = undefined) {
  try {
    const raw = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_QUANTUM_MARKS_KEY, owner)) || "{}") || {};
    return { used: new Set(raw.used || []), spent: new Set(raw.spent || []) };
  } catch { return { used: new Set(), spent: new Set() }; }
}

function markQuantumAddress(kind, address, owner = undefined) {
  const lowered = String(address || "").toLowerCase();
  if (!lowered) return;
  const marks = loadQuantumMarks(owner);
  if (marks[kind].has(lowered)) return;
  marks[kind].add(lowered);
  try {
    localStorage.setItem(deps.accountScopedKey(COLD_QUANTUM_MARKS_KEY, owner), JSON.stringify({ used: [...marks.used], spent: [...marks.spent] }));
  } catch { /* the history says the same, later */ }
}

/// Whether a quantum address has ever SPENT, the one event that puts its key on chain (K
/// ChatService.quantumAddressSpentState, as the hot wallet's): true is marked here for good; false
/// means no spend in its whole history; null when the history can't be read right now - never "not
/// spent" then. Asked afresh each time, as K does (K ad71d70b: checked on every reload): a "not
/// spent" kept for a minute held the tag on an address that had just sent from another wallet.
/** When each quantum address last read as not spent, this page load (K ad477625
 *  quantumNotSpentCheckedAt): reused for 10 minutes. */
const quantumNotSpentCheckedAt = new Map();
export const QUANTUM_NOT_SPENT_REUSE_MS = 10 * 60_000;
async function coldQuantumSpentState(address) {
  const lowered = String(address || "").toLowerCase();
  if (!lowered) return null;
  if (loadQuantumMarks().spent.has(lowered)) return true;
  // A "not spent" answer is reused for 10 minutes: every reload asks, the one after each coin
  // movement too. K's own spends are marked at broadcast and checked above, so only a spend made
  // from another wallet waits (K ad477625).
  const checked = quantumNotSpentCheckedAt.get(lowered);
  if (checked != null && Date.now() - checked < QUANTUM_NOT_SPENT_REUSE_MS) return false;
  const base = String(getEndpoint("kaspaApi") || "https://api.kaspa.org").replace(/\/+$/, "");
  const spent = await quantumSpentFromHistory(lowered, async (offset, limit) => {
    const url = `${base}/addresses/${encodeURIComponent(lowered)}/full-transactions?limit=${limit}&offset=${offset}&resolve_previous_outpoints=light`;
    const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) return null;
    return response.json();
  });
  if (spent === true) markQuantumAddress("spent", lowered);
  if (spent === false) quantumNotSpentCheckedAt.set(lowered, Date.now());
  return spent;
}

/// Whether a quantum address has been used, read fresh (K spendingAddressUsedState with
/// skipSessionCache): a mark answers at once, else its history count. null when it can't be read.
async function coldQuantumUsedState(address) {
  const lowered = String(address || "").toLowerCase();
  const marks = loadQuantumMarks();
  if (marks.used.has(lowered) || marks.spent.has(lowered)) return true;
  return addressHasHistory(lowered);
}

/// Change addresses handed to a request built this session and not released: a second send built
/// before the first one's change shows on chain must not pick the same address (K
/// reservedQuantumChange). Lowercased.
const reservedQuantumChange = new Set();

/** The account and record holding quantum address `address`, if any. */
function quantumRecordFor(address) {
  const lowered = String(address || "").toLowerCase();
  for (const account of accounts) {
    const position = (account.quantumAddresses || []).findIndex((q) => q.address === lowered);
    if (position >= 0) return { account, record: account.quantumAddresses[position], position };
  }
  return null;
}

/** The name a quantum address shows: the person's label, else its default by chain and number. */
function quantumDisplayLabel(address) {
  const found = quantumRecordFor(address);
  if (!found) return "Quantum Address";
  return displayLabelFor(found.account, COLD_QUANTUM_INDEX_BASE + found.position);
}

/// Where a send from quantum address `fromAddress` puts its change, and where Compound moves its
/// coins (K freshQuantumChangeAddress, ui/cold-quantum.js pickFreshQuantumChange): another quantum
/// address of the same account that holds nothing, was never used and never spent, change-chain
/// #0-4 first. Probed fresh, reserved until releaseQuantumChange (or for good once sent). Null when
/// there is none.
async function freshQuantumChangeAddress(fromAddress) {
  const found = quantumRecordFor(fromAddress);
  if (!found) return null;
  // never one the person hid: an address added by mistake (a multisig, a friend's) is hidden, not change (K Extension
  // audit 2026-12-05)
  const hidden = new Set((found.account.hidden || []).map(Number));
  return pickFreshQuantumChange({
    // nor one a multisig wallet watches: the unit can't spend it alone (K f5def5c8)
    records: (found.account.quantumAddresses || []).filter((record, position) => !hidden.has(COLD_QUANTUM_INDEX_BASE + position)
      && !(deps.multisigWatched?.() || []).some((entry) => String(entry.address || "").toLowerCase() === String(record?.address || "").toLowerCase())),
    source: fromAddress,
    reserved: reservedQuantumChange,
    fundedAddresses: async (candidates) => {
      const balances = await fetchBalancesBatch(candidates);
      return new Set(candidates.filter((a) => (balances.get(a) || 0) > 0));
    },
    usedState: coldQuantumUsedState,
    spentState: coldQuantumSpentState,
  });
}

/** Hands back a change address freshQuantumChangeAddress reserved, for a request rebuilt, failed
 *  or abandoned before it went out. */
function releaseQuantumChange(address) {
  if (address) reservedQuantumChange.delete(String(address).toLowerCase());
}

/** A KasSigner KCC-3 address (P2SH) of this network, as typed, scanned or pasted. */
function isColdQuantumAddressText(address) {
  return isValidKaspaAddress(deps.engine, address) && isScriptHashAddress(deps.engine, address);
}

/// Adds a KasSigner KCC-3 address to `account` (K ColdStorageManager.addQuantumAddress). Only a
/// pay-to-script-hash address of this network reads: the text can't say what is behind the hash, so
/// the unit is the one that checks it holds the key, when it signs. Returns an error message, or
/// null when added.
function checkQuantumAddress(account, text) {
  const address = quantumAddressInput(text);
  const refuse = (error) => ({ address: null, error });
  if (!isColdQuantumAddressText(address)) return refuse("That isn't a quantum-resistant address. Scan the KCC-3 address KasSigner shows.");
  if (account.quantumAddresses.some((q) => q.address === address)) return refuse("That address is already in this account.");
  // One address, one account: watched twice, its coins would count in both totals and a send from
  // one could pick it as the other's change.
  const other = accounts.find((a) => a.id !== account.id && (a.quantumAddresses || []).some((q) => q.address === address));
  // a multisig wallet's address is a script too, but the unit can't sign for it here (K audit 2026-12-04 L17)
  const multisig = (deps.multisigWatched?.() || []).find((entry) => entry.address === address);
  if (other || multisig) return refuse(`That address is already in your Cold Storage account “${(other || multisig).label}”.`);
  return { address, error: null };
}
/// Added without its number on the unit: that's optional, in the card's ⋮.
function addQuantumAddress(account, text, label = "") {
  const { address, error } = checkQuantumAddress(account, text);
  if (error) return error;
  account.quantumAddresses.push({ address, unitIndex: null, chain: QUANTUM_CHAIN_RECEIVE, addedAt: Date.now() });
  const index = quantumIndexOf(account.quantumAddresses, address);
  if (index != null && String(label || "").trim()) account.labels[index] = String(label).trim();
  saveState();
  coldWatchedCache.fingerprint = "";
  deps.onWatchedAddressesChanged?.();
  return null;
}

/// Stops watching a quantum address (its coins stay where they are on chain). Labels and hidden
/// flags are kept by index: the ones after it move up a place with their addresses.
function removeQuantumAddress(account, address) {
  const position = account.quantumAddresses.findIndex((q) => q.address === String(address || "").toLowerCase());
  if (position < 0) return;
  account.quantumAddresses.splice(position, 1);
  const moved = afterQuantumRemoval({ labels: account.labels, hidden: account.hidden.map(Number) }, position);
  account.labels = moved.labels;
  account.hidden = moved.hidden;
  saveState();
  coldWatchedCache.fingerprint = "";
  deps.onWatchedAddressesChanged?.();
}

/// The index an edit of this row files under now: a quantum entry's moves when an earlier quantum
/// address stops being watched, and the row may be from before that.
function currentIndexOf(account, entry) {
  return isColdQuantumIndex(entry.index) ? quantumIndexOf(account.quantumAddresses, entry.address) : entry.index;
}

/// A hidden address whose live balance came back above zero is un-hidden for good (audit
/// 2026-11-27): hiding is a display preference, never a way to lose sight of real funds, and
/// Kaspa may land on an address after it was hidden. `entries` are `{ index, address,
/// balanceSompi }` as read; each files under its CURRENT index. True when anything changed.
function unhideFundedAddresses(accountId, entries) {
  const account = liveAccount(accountId);
  if (!account || !account.hidden.length) return false;
  const current = [];
  for (const e of entries) {
    const index = currentIndexOf(account, e);
    if (index !== null && index !== undefined) current.push({ index, balanceSompi: e.balanceSompi });
  }
  const funded = new Set(coldFundedHiddenIndexes(account.hidden, current));
  if (!funded.size) return false;
  account.hidden = account.hidden.filter((i) => !funded.has(Number(i)));
  saveState();
  coldWatchedCache.fingerprint = "";
  deps.onWatchedAddressesChanged?.();
  return true;
}

// The quantum tag on its own line under a card's name, above the balance (K ad71d70b; ui/app.js
// quantumTagHtml, K QuantumProtectionTag; K b49a021d quantumState(for:)): green "Quantum Protected" while a quantum address's key has never been on
// chain; orange "Not Quantum Protected" once a spend revealed it and Kaspa sits on it again; gray
// otherwise, a regular address included. The shield stays in Address Visibility's quantum section.
const COLD_QUANTUM_SHIELD_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2 4 5.3v6.2c0 5 3.4 9.3 8 10.5 4.6-1.2 8-5.5 8-10.5V5.3Z"/></svg>';
function coldQuantumTagHtml(entry) {
  const tone = coldQuantumTone({
    quantum: isColdQuantumIndex(entry.index),
    spent: detailQuantumSpent.has(String(entry.address || "").toLowerCase()),
    funded: (entry.balanceSompi || 0) > 0,
  });
  return `<span class="quantum-tag ${tone}">${tone === "safe" ? "Quantum Protected" : "Not Quantum Protected"}</span>`;
}

async function fetchBalance(address) {
  if (!String(address || "").trim()) return 0; // empty address would 404 as /addresses//…
  const base = String(getEndpoint("kaspaApi") || "https://api.kaspa.org").replace(/\/+$/, "");
  const response = await fetch(`${base}/addresses/${encodeURIComponent(address)}/balance`, {
    headers: { Accept: "application/json" }, cache: "no-store",
  });
  if (!response.ok) throw new Error(`Balance lookup failed (${response.status}).`);
  return Number((await response.json())?.balance) || 0;
}

/** All balances in ONE gRPC round trip (getUtxosByAddresses over the whole set) — the same
 *  batching that makes iOS's ColdStorageManager fast. Returns Map(address -> sompi), with 0
 *  for every queried address that holds nothing. */
async function fetchBalancesBatch(addresses) {
  await deps.engine.connect();
  const response = await deps.engine.withRpc(
    async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses(addresses)),
    { retries: 1, label: "Cold storage balances" }
  );
  const byAddress = new Map(addresses.map((a) => [a, 0]));
  const addressOf = coinAddressFinder(deps.engine.kaspa, addresses);
  for (const entry of response?.entries || []) {
    const address = addressOf(entry);
    if (!byAddress.has(address)) continue;
    byAddress.set(address, byAddress.get(address) + Number(entry.amount ?? entry.entry?.amount ?? 0));
  }
  return byAddress;
}

/** True only when a live read says this address holds nothing. A network error is NOT an empty
 *  balance: hiding then fails closed (iOS ColdStorageManager.setAddressHidden). */
async function addressConfirmedEmpty(address) {
  if (!String(address || "").trim()) return false;
  try {
    const balances = await fetchBalancesBatch([address]);
    return (balances.get(address) || 0) === 0;
  } catch { return false; }
}

/** Bounded-concurrency map: REST endpoints tolerate a few parallel requests fine — it's
 *  full-blast parallelism that risks rate limiting, and strictly-sequential that made the
 *  Used/Unused backfill crawl. */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }));
  return results;
}

// An address counts as "used" if it holds a balance now or has any on-chain
// transaction history — mirrors iOS's everUsed || balance>0.
//
// Tri-state, like iOS ChatService.spendingAddressUsedState (the same `transactions-count` read):
// true / false only from a successful answer, null when the probe failed. A failed probe used to
// read as "never used", which let Generate More hand out an address that had been used and let a
// row claim "Unused" on a rate-limited request.
export async function addressHasHistory(address) {
  if (!String(address || "").trim()) return null; // empty address would 404 as /addresses//…
  try {
    const base = String(getEndpoint("kaspaApi") || "https://api.kaspa.org").replace(/\/+$/, "");
    const url = `${base}/addresses/${encodeURIComponent(address)}/transactions-count`;
    const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const total = Number((await response.json())?.total);
    return Number.isFinite(total) ? total > 0 : null;
  } catch { return null; }
}

// Exact 8-decimal formatting like iOS's formatKasExact.
function fmtKasExact(sompi) {
  return (Number(sompi || 0) / 1e8).toFixed(8);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const LOCK_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.75" y="10.5" width="16.5" height="10" rx="2.4"/><path d="M7.5 10.5V7.125a4.5 4.5 0 0 1 9 0V10.5"/></svg>`;
const BELL_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2ZM10 21h4"/></svg>`;
const PENCIL_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/></svg>`;
const QR_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3z"/></svg>`;
const TRASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1.5 1.5 0 0 0 1.5 1.4h7A1.5 1.5 0 0 0 17 20l1-13M9 7V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2"/></svg>`;
const MERGE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v6a4 4 0 0 0 4 4v6M16 4v6a4 4 0 0 1-4 4"/><path d="m9 17 3 3 3-3"/></svg>`;
const PIE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.18 15.9A10 10 0 1 1 8.1 2.82"/><path d="M22 12A10 10 0 0 0 12 2v10Z"/></svg>`;
const EXTERNAL_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 10.5 13.5"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>`;
const CHECK_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/><path d="M8 12.4l2.6 2.6L16 9.6"/></svg>`;
const CIRCLE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/></svg>`;
const EYE_SLASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A9.9 9.9 0 0 1 12 5c5 0 9 4.5 10 7a15.5 15.5 0 0 1-3.2 4.2"/><path d="M6.5 6.9C4.4 8.3 2.7 10.3 2 12c1 2.5 5 7 10 7a9.7 9.7 0 0 0 4.4-1.05"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>`;

const UTXO_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.5" cy="7.5" r="3.2"/><circle cx="16.5" cy="7.5" r="3.2"/><circle cx="7.5" cy="16.5" r="3.2"/><circle cx="16.5" cy="16.5" r="3.2"/></svg>`;
const CUBE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 20.5 7.5v9L12 21.2 3.5 16.5v-9Z"/><path d="M3.5 7.5 12 12.2l8.5-4.7M12 12.2v9"/></svg>`;
const WARNING_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>`;
const REFRESH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>`;
/// A list's loading state: a spinner, as iOS's ProgressView row, not a "Loading…" line.
// K 961fc05a's quantum rows: "shield", "number", "minus.circle".
const SHIELD_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 19.6 5.7v5.8c0 4.6-3.2 8.3-7.6 9.7-4.4-1.4-7.6-5.1-7.6-9.7V5.7z"/></svg>`;
const HASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 3.5 7.5 20.5M16.5 3.5l-2 17M4 8.5h16.5M3.5 15.5H20"/></svg>`;
const MINUS_CIRCLE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>`;

const COLD_LIST_SPINNER ='<div class="cold-detail-spinner"><span class="initial-sync-spinner" aria-hidden="true"></span></div>';

// Manage Addresses' top-right buttons (index.html data-spending-discover / data-open-spending-visibility).
const DISCOVER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>`;
const VISIBILITY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3.5 6 1.6 1.6L8 4.8M3.5 12l1.6 1.6L8 10.8M3.5 18l1.6 1.6L8 16.8M11 6.2h9.5M11 12.2h9.5M11 18.2h9.5"/></svg>`;
const DOTS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg>`;
const XMARK_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
const PLUS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const VDOTS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>`;
const EYE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const CHEVRON_RIGHT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`;
/// The card buttons' glyphs: Manage Addresses' (ui/app.js ADDRESS_CARD_ICONS), plus the account
/// card's kpub QR and Alerts On / Off (K bell.fill / bell.slash).
const CARD_ICONS = {
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  receive: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  rename: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.9 4.5a2.1 2.1 0 0 1 3 3L8.5 18.9 4 20l1.1-4.5Z"/></svg>',
  qr: QR_ICON,
  bell: BELL_ICON,
  bellSlash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.2 5.9A6 6 0 0 1 18 11v5l2 2H8M6 11v5l-2 2h4M10 21h4M3 3l18 18"/></svg>',
};

function render() {
  if (!rootEl) return;
  // A card's name is being typed: the rename's end repaints (ui/inline-rename.js), so nothing on a
  // timer wipes the field meanwhile.
  if (inlineRenameActive()) return;
  closeAllColdMenus();
  if (activeMultisigId && multisigAddress) { renderAddressScreen(); return; }
  if (activeMultisigId && renderMultisigWallet(rootEl, activeMultisigId, { balanceCardHtml, cardButtonsHtml, worthHtml: (sompi) => cardWorthHtml(sompi, "list") })) return;
  activeMultisigId = null;
  multisigAddress = null;
  const screen = currentColdScreen();
  if (screen === "address") renderAddressScreen();
  else if (screen === "visibility") renderVisibility();
  else if (screen === "detail") renderDetail();
  else renderList();
}

function currentColdScreen() {
  return coldScreenName({ activeAccountId, activeAddressIndex, showingVisibility });
}

/// A price that lands later repaints only if the screen it was drawn for is still up (audit
/// 2026-11-27): an account's card must not paint the account over an address's page or Address
/// Visibility opened meanwhile.
function repaintIfShowing(screen) {
  if (rootEl?.isConnected && currentColdScreen() === screen) render();
}
// One repaint per screen for a price that landed, however many cards asked (app.js keeps each
// waiting function once; audit 2026-11-29 wallet 10).
const priceRepainters = new Map();
function repainterFor(screen) {
  if (!priceRepainters.has(screen)) priceRepainters.set(screen, () => repaintIfShowing(screen));
  return priceRepainters.get(screen);
}

/** A card's amount: exact, with the unit, "0 KAS" when empty (K 01f71184
 *  ManagedAddressCardAmount, not "0.00000000 KAS"), or "--" while it isn't known yet. */
function cardAmountText(sompi) {
  return sompi === undefined || sompi === null ? `-- ${KAS_UNIT}` : addressCardKasText(Number(sompi) / 1e8, KAS_UNIT);
}

/** A card's worth in your currency (mainnet only), as Manage Addresses' cards show it. */
function cardWorthHtml(sompi, screen) {
  if (sompi === undefined || sompi === null) return "";
  const fiat = deps.kasFiatText?.(Number(sompi) / 1e8, repainterFor(screen)) || "";
  return fiat ? `<span class="address-card-worth">${deps.escapeHtml(String(fiat).replace(/^≈\s*/, ""))}</span>` : "";
}

/** A row of card buttons (ui/app.js addressCardButtonsHtml): `{ attr, icon, title, disabled }`. */
function cardButtonsHtml(buttons) {
  return `<span class="address-card-actions">${buttons.map((b) => `<button type="button" class="address-card-action" ${b.attr}${b.disabled ? " disabled" : ""}><span class="address-card-action-circle">${CARD_ICONS[b.icon]}</span><span>${deps.escapeHtml(b.title)}</span></button>`).join("")}</span>`;
}

/// One account on Manage Addresses' card (K b49a021d ColdStorageAccountCard): a lock and its name,
/// the red trash at the top right, its balance (its addresses summed) and worth, then Copy kpub,
/// kpub QR, Rename (in place) and Alerts On / Off, and "Tap to View Addresses". The whole card
/// opens the account; there is no ⋮.
function accountCardHtml(account) {
  const sompi = listBalances.get(account.id);
  const name = deps.escapeHtml(account.label);
  const alertsOn = account.receiveNotifications !== false;
  return `
    <div class="spending-address-row address-card cold-account-card" data-cold-account-card="${account.id}">
      <div class="address-card-body" data-cold-open="${account.id}" role="button" tabindex="0" aria-label="Open ${name}">
        <span class="address-card-head"><span class="cold-card-lock" aria-hidden="true">${LOCK_ICON}</span><strong class="address-card-name">${name}</strong>
          <button type="button" class="cold-card-corner cold-card-trash" data-cold-remove-account="${account.id}" aria-label="Remove Account" title="Remove Account">${TRASH_ICON}</button>
        </span>
        <span class="address-card-amount" data-cold-account-amount="${account.id}">${deps.escapeHtml(cardAmountText(sompi))}</span>
        ${cardWorthHtml(sompi, "list")}
        ${cardButtonsHtml([
          { attr: `data-cold-account-action="copy" data-id="${account.id}"`, icon: "copy", title: "Copy kpub" },
          { attr: `data-cold-account-action="qr" data-id="${account.id}"`, icon: "qr", title: "kpub QR" },
          { attr: `data-cold-account-action="rename" data-id="${account.id}" data-rename-button`, icon: "rename", title: "Rename" },
          { attr: `data-cold-account-action="notify" data-id="${account.id}"`, icon: alertsOn ? "bell" : "bellSlash", title: alertsOn ? "Alerts On" : "Alerts Off" },
        ])}
        <span class="address-card-history">Tap to View Addresses${CHEVRON_RIGHT_ICON}</span>
      </div>
    </div>`;
}

function renderList() {
  rootEl.innerHTML = `
    <div class="kaposts-header">
      <h1 class="kaposts-title">Cold Storage</h1>
    </div>
    ${accounts.length + multisigWalletCount() === 0
      ? `<div class="cold-empty">
           <span class="cold-empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 19.6 5.7v5.8c0 4.6-3.2 8.3-7.6 9.7-4.4-1.4-7.6-5.1-7.6-9.7V5.7z"/><rect class="fill" x="9" y="10.8" width="6" height="4.9" rx=".9"/><path d="M10.2 10.8V9.3a1.8 1.8 0 0 1 3.6 0v1.5"/></svg></span>
           <strong>No Cold Storage Accounts</strong>
           <p>Scan or paste a kpub exported from your KasSigner device to watch its balance.</p>
           <!-- a video about it, on YouTube (K a512e744, owner 2026-12-02) -->
           <a class="cold-empty-video" href="https://youtu.be/eTplBPaoUH8" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m10 8.2 6 3.8-6 3.8Z"/></svg>What is KasSigner?</a>
         </div>`
      : `<div class="cold-account-list">${accounts.map(accountCardHtml).join("")}${multisigCardsHtml((sompi) => cardWorthHtml(sompi, "list"))}</div>`}
    <div class="cold-bottom-actions">
      ${multisigButtonHtml()}
      <button class="primary-button cold-capsule" type="button" data-cold-paste>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75h-6a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184"/></svg>
        Paste kpub
      </button>
      <button class="primary-button cold-capsule" type="button" data-cold-scan>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0 1 3.75 9.375v-4.5ZM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 0 1-1.125-1.125v-4.5ZM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0 1 13.5 9.375v-4.5Z"/><path d="M6.75 6.75h.008v.008H6.75V6.75ZM6.75 16.5h.008v.008H6.75V16.5ZM16.5 6.75h.008v.008H16.5V6.75ZM13.5 13.5h.008v.008H13.5V13.5ZM13.5 19.5h.008v.008H13.5V19.5ZM19.5 13.5h.008v.008H19.5V13.5ZM19.5 19.5h.008v.008H19.5V19.5ZM16.5 16.5h.008v.008H16.5V16.5Z"/></svg>
        Scan
      </button>
    </div>`;
}

/// The account's balance as last read (every address; K b49a021d ColdStorageManager.lastKnownBalance),
/// for its card to show at once while the live read runs. Null before any read.
function lastKnownAccountBalance(account) {
  const balances = loadPersistedAccountCache(account.id)?.balances;
  if (!balances || typeof balances !== "object") return null;
  return Object.values(balances).reduce((sum, sompi) => sum + (Number(sompi) || 0), 0);
}

/// Every account's balance for the list's cards (K b49a021d loadBalances): the last known at once,
/// then each read live (one batched call per account, its quantum addresses too) and kept as the
/// last known for next time. A failed read keeps what the card shows.
async function loadListBalances() {
  if (!deps) return;
  deps.refreshMultisig?.(); // on their own: a multisig wallet reads a hundred addresses and more
  const token = ++listBalancesToken;
  for (const account of accounts) {
    if (listBalances.has(account.id)) continue;
    const known = lastKnownAccountBalance(account);
    if (known !== null) listBalances.set(account.id, known);
  }
  if (!activeAccountId) render();
  for (const account of [...accounts]) {
    let addresses;
    const derivedCount = account.maxIndex + 1;
    try {
      addresses = [
        ...deriveReceiveAddresses(account.kpub, 0, derivedCount),
        ...(account.quantumAddresses || []).map((q) => q.address),
      ];
    } catch { continue; }
    let balances;
    try { balances = await fetchBalancesBatch(addresses); }
    catch { continue; }
    if (token !== listBalancesToken) return;
    if (!liveAccount(account.id)) continue;
    listBalances.set(account.id, [...balances.values()].reduce((sum, sompi) => sum + (Number(sompi) || 0), 0));
    persistListBalances(account.id, balances);
    // a hidden address that has since received Kaspa comes back into view (audit 2026-11-27)
    unhideFundedAddresses(account.id, addresses.map((address, i) => ({
      index: i < derivedCount ? i : COLD_QUANTUM_INDEX_BASE + (i - derivedCount),
      address,
      balanceSompi: balances.get(address),
    })));
    if (!activeAccountId) render();
  }
}

/** The live read of an account's balances, kept in its stale-while-revalidate cache. */
function persistListBalances(accountId, balances) {
  try {
    const map = JSON.parse(localStorage.getItem(deps.accountScopedKey(COLD_CACHE_KEY)) || "{}") || {};
    const previous = map[accountId] || {};
    map[accountId] = { balances: Object.fromEntries(balances), used: previous.used || {}, ts: Date.now() };
    localStorage.setItem(deps.accountScopedKey(COLD_CACHE_KEY), JSON.stringify(map));
  } catch { /* cache is best-effort */ }
}

/// Used for Manage Addresses' sort and tag (K b49a021d isUsed): ever used, holding Kaspa, or
/// holding a username.
function entryIsUsed(entry) {
  return entry.everUsed === true || (entry.balanceSompi || 0) > 0 || detailDomainOwning.has(entry.address);
}

/// One address on Manage Addresses' card (K b49a021d ManagedAddressCard): its name with the quantum
/// tag beside it, the top-right button, the balance large, its worth, Used / Unused / Checking,
/// Contains username, then Copy, Send, Receive and Rename (in place), and "Tap to View History".
/// A regular address's top right hides it at once (eye with a slash; no Send to Chatting Address in
/// Cold Storage); a quantum one keeps the ⋮ for Hide, Edit Address Number and Stop Watching.
function addressCardHtml(account, entry) {
  const i = entry.index;
  const label = deps.escapeHtml(displayLabelFor(account, i));
  const funded = (entry.balanceSompi || 0) > 0;
  // Used / Unused only on an empty address: one holding a balance is plainly used (K 3ec67648).
  // Unknown is "Checking", never a possibly-wrong "Unused" (iOS unknownUsedAddresses).
  const usage = coldUsageState({ balanceSompi: entry.balanceSompi, everUsed: entry.everUsed, ownsUsername: detailDomainOwning.has(entry.address) });
  const corner = isColdQuantumIndex(i)
    ? `<span class="spending-address-row-menu-wrap"><button type="button" class="spending-row-menu-btn" data-cold-addr-menu-toggle="${i}" aria-haspopup="dialog" aria-label="More for ${label}">${VDOTS_ICON}</button></span>`
    : `<button type="button" class="cold-card-corner cold-card-hide" data-cold-addr-hide="${i}" aria-label="Hide Address" title="Hide Address">${EYE_SLASH_ICON}</button>`;
  return `
    <div class="spending-address-row address-card cold-address-card" data-cold-address-row="${i}">
      <div class="address-card-body" data-cold-addr-open="${i}" role="button" tabindex="0" aria-label="Open ${label}">
        <span class="address-card-head"><strong class="address-card-name">${label}</strong>${corner}</span>
        ${coldQuantumTagHtml(entry)}
        <span class="address-card-amount" data-cold-balance-cell="${i}">${deps.escapeHtml(entry.balanceSompi === undefined ? `… ${KAS_UNIT}` : cardAmountText(entry.balanceSompi))}</span>
        ${cardWorthHtml(entry.balanceSompi, "detail")}
        ${funded ? "" : `<span class="address-card-usage ${usage}" data-cold-usage-cell="${i}">${usage === "used" ? "Used" : usage === "unused" ? "Unused" : "Checking"}</span>`}
        ${detailDomainOwning.has(entry.address) ? '<span class="spending-address-domain-tag">Contains username</span>' : ""}
        ${cardButtonsHtml([
          { attr: `data-cold-card-action="copy" data-index="${i}"`, icon: "copy", title: "Copy" },
          { attr: `data-cold-card-action="send" data-index="${i}"`, icon: "send", title: "Send", disabled: !funded },
          { attr: `data-cold-card-action="receive" data-index="${i}"`, icon: "receive", title: "Receive" },
          { attr: `data-cold-card-action="rename" data-index="${i}" data-rename-button`, icon: "rename", title: "Rename" },
        ])}
        <span class="address-card-history">Tap to View History${CHEVRON_RIGHT_ICON}</span>
      </div>
    </div>`;
}

/// The balance card at the top of an address's page (K 428a797b: Cold Storage's total uses iOS's
/// shared KaspaAddressBalanceCard; K b0f0a4e6: an address's page too): the label, the amount
/// large, and its worth in your currency on mainnet; a price that lands later redraws the page.
/// An address's page puts the full address on it (K b49a021d: it isn't on the account's cards).
function balanceCardHtml(label, sompi, screen = "detail", address = "") {
  // null while unknown (coldTotalSompi, audit 2026-11-29 wallet 2): "--", and no worth
  const known = sompi !== null && sompi !== undefined;
  const fiat = known ? deps.kasFiatText?.(Number(sompi || 0) / 1e8, repainterFor(screen)) || "" : "";
  return `<div class="address-balance-card">
        <p class="address-balance-card-label">${deps.escapeHtml(label)}</p>
        ${address ? `<code class="address-balance-card-address">${deps.escapeHtml(address)}</code>` : ""}
        <p class="address-balance-card-amount">${known ? totalCardKasText(BigInt(sompi || 0), KAS_UNIT) : `-- ${KAS_UNIT}`}</p>
        ${fiat ? `<p class="address-balance-card-detail">${deps.escapeHtml(fiat)}</p>` : ""}
      </div>`;
}

/// While Discover Addresses runs: how far it is, under the Total Balance (K b49a021d discoveryStatus).
function discoverStatusInnerHtml() {
  const progress = detailDiscoveryProgress || { checkingIndex: 0, foundCount: 0 };
  return `<span class="sk-spinner" aria-hidden="true"></span>
      <strong>Checking address #${progress.checkingIndex}</strong>
      <span class="cold-discover-found">${progress.foundCount === 0 ? "No addresses with a balance or username yet" : `${progress.foundCount} found so far`}</span>`;
}

function renderDetail() {
  if (inlineRenameActive()) return;
  const account = activeAccount();
  if (!account) { activeAccountId = null; renderList(); return; }
  // A hidden address holding Kaspa is shown and counted (audit 2026-11-27): hiding is never a way
  // to lose sight of real funds. loadDetail un-hides it for good once its live balance is in.
  const visible = coldShownEntries(detailEntries, account.hidden);
  const totalSompi = coldTotalSompi(detailEntries);
  const sorted = sortColdEntries(visible, entryIsUsed, isColdQuantumIndex);
  const discovering = detailBusy === "discover";

  rootEl.innerHTML = `
    <div class="kaposts-thread-header cold-detail-header">
      <button class="kaposts-icon-button" type="button" data-cold-back aria-label="Back">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/></svg>
      </button>
      <strong>${deps.escapeHtml(account.label)}</strong>
      <!-- Top right as on Manage Addresses (K b49a021d): Address Visibility, and Discover Addresses
           beside it (K pulls the list down for it; Desktop has no pull). The account's own actions
           (kpub, rename, alerts, remove) are on its card on the list, not in here. -->
      <div class="manage-address-toolbar">
        <button type="button" class="manage-address-icon-button" data-cold-discover aria-label="Discover Addresses" title="Discover Addresses"${detailBusy ? " disabled" : ""}${discovering ? ' aria-busy="true"' : ""}>${DISCOVER_ICON}</button>
        <button type="button" class="manage-address-icon-button" data-cold-open-visibility aria-label="Address Visibility" title="Address Visibility">${VISIBILITY_ICON}</button>
      </div>
    </div>
    <!-- Full width, as Manage Addresses shows its total; no kpub on screen (K b0f0a4e6). -->
    ${balanceCardHtml("Total Balance", totalSompi)}
    ${discovering ? `<div class="cold-discover-status" data-cold-discover-status role="status">${discoverStatusInnerHtml()}</div>` : ""}
    <div class="cold-address-list">
      ${detailLoading && detailEntries.length === 0
        ? '<div class="cold-detail-spinner"><span class="initial-sync-spinner" aria-hidden="true"></span></div>'
        : sorted.length === 0
          ? '<p class="cold-detail-note">No addresses discovered yet.</p>'
          : sorted.map((e) => addressCardHtml(account, e)).join("")}
    </div>
    <!-- Manage Addresses' floating + (K b49a021d newAddressButton): a Regular or a Quantum-Protected
         address. Off while Generate or Discover runs. -->
    <button type="button" class="spending-actions-fab cold-actions-fab" data-cold-new-address aria-label="New Address" title="New Address"${detailBusy ? ' disabled aria-busy="true"' : ""}>
      ${detailBusy === "generate" ? '<span class="sk-spinner" aria-hidden="true"></span>' : PLUS_ICON}
    </button>`;
  detailRowSwipes?.refresh();
}

/// The floating + (K e36493c5, owner 2026-12-03; a sheet before): the next unused address of the kpub, or a
/// quantum-protected one scanned from the unit (KasSigner never exports its quantum kpub, since it would show
/// every key those addresses hide).
registerActionMenu("[data-cold-new-address]", {
  label: "New Address", width: 312,
  items: () => (activeAccount() && !detailBusy ? [
    { id: "regular", title: "Regular Address", hint: "Reveals the next unused address in this account.", showsHint: true, icon: PLUS_ICON, action() { runAddressAction("generate"); } },
    { id: "quantum", title: "Quantum-Protected Address", hint: "Scan a KCC-3 address from KasSigner's address screen.", showsHint: true, icon: SHIELD_ICON, action: addQuantumByCamera },
  ] : []),
});
/// The camera at once, a wrong code saying why over it, then its name (K e36493c5 ColdQuantumAddressAddSheet; a
/// form before). Its number on the unit is in the card's ⋮.
async function addQuantumByCamera() {
  const account = activeAccount();
  if (!account) return;
  const mine = (id) => liveActiveAccount(id) && activeAddressIndex === null && !showingVisibility;
  const scanned = await scanQrCode({
    title: "Add Quantum Address", hint: "Scan the KCC-3 address QR on your KasSigner", manualTitle: "Enter it manually",
    manualLabel: "Quantum-resistant address", manualPlaceholder: "kaspa:p...", mono: true, normalize: quantumAddressInput,
    validate: (value) => checkQuantumAddress(liveAccount(account.id) || account, value).error,
  });
  if (!scanned || !mine(account.id)) return;
  const name = await promptModal({
    title: "Name This Address", message: scanned, label: "Name", placeholder: quantumDefaultLabel(QUANTUM_CHAIN_RECEIVE, null), submitLabel: "Add", required: false,
  });
  const live = name === null ? null : liveAccount(account.id);
  if (!live) return;
  const error = addQuantumAddress(live, scanned, name);
  if (error) { alertDialog({ title: "Couldn't Add It", message: error }); return; }
  deps.showToast?.("Quantum-resistant address added.");
  if (mine(account.id)) loadDetail();
}
/// A quantum address card's ⋮: a wrong number (or a change address given as a receive one) makes the unit refuse
/// the request, so it can be put right or cleared. One added by mistake goes from the account; its coins stay.
registerActionMenu("[data-cold-addr-menu-toggle]", {
  label: "Address Actions", placement: "card",
  items(button) {
    const index = Number(button.dataset.coldAddrMenuToggle);
    const entry = detailEntries.find((e) => e.index === index);
    if (!entry) return [];
    const item = (id, title, hint, icon, extra = {}) => ({ id, title, hint, showsHint: true, icon, action() { handleAddressAction(id, index); }, ...extra });
    return [
      item("edit-number", "Edit Address Number", "The number and chain KasSigner shows for this address.", HASH_ICON),
      item("hide", "Hide Address", (entry.balanceSompi || 0) > 0 ? "An address holding Kaspa stays on the list." : "Removes it from this list. Re-enable it in Address Visibility.", EYE_SLASH_ICON),
      item("stop-watching", "Stop Watching", "Removes this quantum address from the account. Scan it again to add it back.", MINUS_CIRCLE_ICON, { startsGroup: true, destructive: true }),
    ];
  },
});
/// An address's page: its options in the panel under them (K AddressOptions). No private key: that stays on the unit.
registerActionMenu("[data-cold-page-options]", {
  label: "Address Actions", placement: "card",
  items: () => {
    const entry = addressOnScreen();
    return entry ? deps.addressPageOptions(entry.address, { publicKey: !multisigAddress && !isColdQuantumIndex(entry.index) }) : [];
  },
});
/// A card's red trash: its question and Remove in the panel beside it (K e36493c5 ColdStorageRemoveButton).
registerActionMenu("[data-cold-remove-account]", {
  label: "Remove", placement: "card",
  // which account, then what removing does (audit 2026-12-05-2 L19)
  question: (button) => {
    const label = liveAccount(button.dataset.coldRemoveAccount)?.label || "";
    const what = "This only removes it from K's watch list. It has no effect on the KasSigner device or any funds it holds.";
    return { title: "Remove Cold Storage Account?", note: label ? `${label}\n\n${what}` : what };
  },
  items: (button) => [
    { id: "remove", title: "Remove", icon: TRASH_ICON, destructive: true, action() { removeAccount(button.dataset.coldRemoveAccount); } },
    { id: "cancel", title: "Cancel", icon: XMARK_ICON, action() {} },
  ],
});

/// Which sheet is open: `{ kind: "quantum-number" | "transaction" | ... }`, or null. Held so the
/// sheet can redraw itself without clobbering a different one.
let coldSheet = null;

function coldSheetRow({ attr, title, subtitle, icon, warn = false, disabled = false }) {
  return `
    <button type="button" class="cold-action-row${warn ? " cold-action-row-warn" : ""}" ${attr} ${disabled ? "disabled" : ""}>
      <span class="cold-action-icon" aria-hidden="true">${icon}</span>
      <span class="cold-action-copy">
        <strong>${title}</strong>
        <small>${subtitle}</small>
      </span>
    </button>`;
}

function renderColdSheet() {
  if (!coldSheet) return;
  if (coldSheet.kind === "portfolio-pick") return renderColdPortfolioPicker();
  if (coldSheet.kind === "portfolio-create") return renderColdPortfolioCreate();
  if (coldSheet.kind === "portfolio-details") return renderColdPortfolioDetails();
  if (coldSheet.kind === "quantum-number") return renderColdQuantumSheet();
}

/// Step 1 - which portfolio (iOS `AddToPortfolioSheet`, `.choosePortfolio`).
///
/// A portfolio that already holds this transaction is flagged HERE, while the choice is still
/// being made, rather than after picking - adding it twice double-counts it in every figure the
/// portfolio derives. The summary line under the rows says what is about to be recorded, so the
/// choice is made with the transaction in view.
function renderColdPortfolioPicker() {
  const body = modalsEl?.querySelector("[data-cold-actions-body]");
  if (!body) return;
  const duplicates = coldSheet.duplicates || new Set();
  body.innerHTML = `
    <div class="modal-head">
      <div><h2>Add to Portfolio</h2></div>
      <button class="modal-close" type="button" data-cold-actions-close aria-label="Close">×</button>
    </div>
    <p class="cold-sheet-section">Which portfolio?</p>
    <div class="cold-action-rows">
      ${coldSheet.portfolios.map((portfolio) => coldSheetRow({
        attr: `data-cold-portfolio-pick="${deps.escapeHtml(portfolio.id)}"`,
        title: deps.escapeHtml(portfolio.name),
        subtitle: duplicates.has(portfolio.id)
          ? `${WARNING_ICON}Already added`
          : (portfolio.isActive ? "Current" : ""),
        icon: PIE_ICON,
        warn: duplicates.has(portfolio.id),
      })).join("")}
    </div>
    <p class="field-hint cold-actions-summary">${deps.escapeHtml(coldTxSummaryLine(coldSheet.tx))}</p>`;
}

/// Step 1 with no portfolio (every one deleted, K 5213b7a2 AddToPortfolioSheet createFirstPortfolio):
/// name one, and the details step opens on it.
function renderColdPortfolioCreate() {
  const body = modalsEl?.querySelector("[data-cold-actions-body]");
  if (!body) return;
  const name = String(coldSheet.newName ?? "");
  body.innerHTML = `
    <div class="modal-head">
      <div><h2>Add to Portfolio</h2></div>
      <button class="modal-close" type="button" data-cold-actions-close aria-label="Close">×</button>
    </div>
    <p class="cold-sheet-section">${deps.escapeHtml(PORTFOLIO_EMPTY_TEXT.createTitle)}</p>
    <div class="portfolio-editor-body cold-portfolio-form">
      <input class="field-input" type="text" maxlength="40" placeholder="${deps.escapeHtml(PORTFOLIO_EMPTY_TEXT.nameField)}" aria-label="${deps.escapeHtml(PORTFOLIO_EMPTY_TEXT.nameField)}" data-cold-pf-new-name value="${deps.escapeHtml(name)}" />
      <p class="field-hint">${deps.escapeHtml(PORTFOLIO_EMPTY_TEXT.footer)}</p>
    </div>
    <div class="modal-actions">
      <button class="primary-button" type="button" data-cold-pf-create ${name.trim() ? "" : "disabled"}>${deps.escapeHtml(PORTFOLIO_EMPTY_TEXT.createButton)}</button>
    </div>`;
}

/// iOS AddToPortfolioSheet.summaryLine: "Sent 1,234.5 KAS on Oct 16, 2026, 3:04 PM".
function coldTxSummaryLine(tx) {
  const direction = tx.outgoing ? "Sent" : "Received";
  const when = new Date(tx.blockTime ? Number(tx.blockTime) : Date.now());
  const kas = (Number(tx.amountSompi) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 4 });
  return `${direction} ${kas} ${KAS_UNIT} on ${when.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

/// iOS AddToPortfolioSheet.trimmed: fixed decimals with trailing zeros dropped down to two.
function trimmedDecimal(value, maxDecimals = 8) {
  let text = Number(value || 0).toFixed(maxDecimals);
  while (text.endsWith("0") && (text.split(".")[1]?.length || 0) > 2) text = text.slice(0, -1);
  return text;
}

/// Amount and price as typed: either separator (the field is grouped as you type).
function coldPortfolioNumber(text) {
  const value = parsePortfolioNumber(String(text ?? ""));
  return Number.isFinite(value) ? value : null;
}

/// "Total" shows once both amount and price read as numbers (iOS totalValue).
function coldPortfolioTotal(d) {
  const amount = coldPortfolioNumber(d.amount);
  const priceValue = coldPortfolioNumber(d.price);
  return amount === null || priceValue === null ? null : amount * priceValue;
}

function toDatetimeLocalValue(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/// Step 2 - what actually gets recorded, editable first (iOS `.editDetails`).
///
/// Every field is prefilled and every field is editable, because only the reader knows what the
/// transaction really was: money leaving the address looks like a sale and money arriving like a
/// buy, but a transfer between your own addresses is neither.
function renderColdPortfolioDetails() {
  const body = modalsEl?.querySelector("[data-cold-actions-body]");
  if (!body) return;
  const d = coldSheet.details;
  const total = coldPortfolioTotal(d);
  const canConfirm = (coldPortfolioNumber(d.amount) || 0) > 0;
  body.innerHTML = `
    <div class="modal-head">
      <div><h2>Transaction Details</h2></div>
      <button class="modal-close" type="button" data-cold-actions-close aria-label="Close">×</button>
    </div>
    ${coldSheet.duplicates?.has(d.portfolioId)
      ? `<p class="field-hint cold-portfolio-warn">${WARNING_ICON}This transaction is already in ${deps.escapeHtml(d.portfolioName)}. Adding it again will double-count it.</p>`
      : ""}
    <div class="portfolio-editor-body cold-portfolio-form">
      <div class="settings-segmented full" role="group" aria-label="Type">
        ${["buy", "sell", "transfer"].map((kind) => `
          <button type="button" class="settings-segmented-option ${d.type === kind ? "active" : ""}" data-cold-pf-type="${kind}">
            ${kind === "buy" ? "Buy" : kind === "sell" ? "Sell" : "Transfer"}
          </button>`).join("")}
      </div>
      <label class="portfolio-editor-field">
        <span>Amount</span>
        <input type="text" inputmode="decimal" autocomplete="off" placeholder="0" data-cold-pf-amount value="${deps.escapeHtml(String(d.amount))}" />
      </label>
      <label class="portfolio-editor-field">
        <span>Price per KAS${d.priceLoading ? ' <span class="sk-spinner" aria-hidden="true"></span>' : ""}</span>
        <input type="text" inputmode="decimal" autocomplete="off" placeholder="0" data-cold-pf-price value="${deps.escapeHtml(String(d.price ?? ""))}" />
      </label>
      <div class="portfolio-editor-field cold-portfolio-total" ${total === null ? "hidden" : ""}><span>Total</span><span>${deps.escapeHtml(formatPortfolioCurrency(total || 0))}</span></div>
      <label class="portfolio-editor-field">
        <span>Date</span>
        <input type="datetime-local" data-cold-pf-date value="${deps.escapeHtml(d.dateLocal)}" />
      </label>
      <label class="portfolio-editor-field">
        <span>Note</span>
        <textarea rows="1" maxlength="120" placeholder="Optional" data-cold-pf-notes>${deps.escapeHtml(d.notes || "")}</textarea>
      </label>
      <p class="cold-sheet-section">Transaction</p>
      <p class="cold-sheet-txid">${deps.escapeHtml(coldSheet.tx.txId)}</p>
      <p class="field-hint">Recorded with the row, so this transaction is recognised if you add it again.</p>
    </div>
    <div class="modal-actions">
      <button class="secondary-button" type="button" data-cold-pf-back>Back</button>
      <button class="primary-button" type="button" data-cold-pf-confirm ${canConfirm ? "" : "disabled"}>Confirm</button>
    </div>`;
}

/// Moves to step 2 with everything prefilled, and starts the historical price lookup.
function openColdPortfolioDetails(portfolioId) {
  const portfolio = coldSheet.portfolios.find((p) => p.id === portfolioId);
  if (!portfolio) return;
  const tx = coldSheet.tx;
  const when = tx.blockTime ? Number(tx.blockTime) : Date.now();
  coldSheet = {
    ...coldSheet,
    kind: "portfolio-details",
    details: {
      portfolioId,
      portfolioName: portfolio.name,
      // Money leaving the address is a sale, money arriving a buy. Both editable.
      type: tx.outgoing ? "sell" : "buy",
      amount: trimmedDecimal(Number(tx.amountSompi) / 1e8),
      price: "",
      priceLoading: true,
      timestamp: when,
      dateLocal: toDatetimeLocalValue(when),
      // its transaction ID, as an imported entry has it (K bbb15042)
      notes: tx.txId,
    },
  };
  renderColdSheet();
  historicalKasPrice(when).then((price) => {
    // Never overwrite something already typed - the lookup can land late.
    if (coldSheet?.kind !== "portfolio-details" || coldSheet.details.price !== "") return;
    coldSheet.details.priceLoading = false;
    if (price != null) coldSheet.details.price = trimmedDecimal(Number(price), 6);
    renderColdSheet();
  }).catch(() => {
    if (coldSheet?.kind !== "portfolio-details") return;
    coldSheet.details.priceLoading = false;
    renderColdSheet();
  });
}

/// Records it, priced at what it was worth when it happened.
function confirmColdPortfolioAdd() {
  const d = coldSheet?.details;
  const tx = coldSheet?.tx;
  const amount = coldPortfolioNumber(d?.amount);
  if (!d || !tx || !(amount > 0)) return;
  addTransactionToPortfolio(d.portfolioId, {
    type: d.type,
    amountKas: amount,
    fiatValue: coldPortfolioTotal(d) ?? 0,
    timestamp: d.timestamp,
    notes: d.notes?.trim() ? d.notes.trim() : null,
    sourceTxId: tx.txId,
    sourceAddress: coldSheet.sourceAddress || addressOnScreen()?.address || null,
  });
  closeColdActionsSheet();
  // iOS PortfolioAddedCapsule: "Added to <portfolio>".
  deps.showToast?.(`Added to ${d.portfolioName}`);
}



/// Edit Address Number (K ColdQuantumAddressNumberSheet): which of the unit's KCC-3 chains it is on, and its
/// number there, optional. Typed values live in `coldSheet.form`, so a redraw (the chain picked) keeps them.
function renderColdQuantumSheet() {
  const body = modalsEl?.querySelector("[data-cold-actions-body]");
  if (!body || !coldSheet?.form) return;
  const esc = deps.escapeHtml;
  const form = coldSheet.form;
  const chainOption = (value, label) => `<button type="button" class="settings-segmented-option${form.chain === value ? " active" : ""}" role="radio" aria-checked="${form.chain === value}" data-cold-q-chain="${value}">${label}</button>`;
  body.innerHTML = `
    <div class="modal-head">
      <div><h2>Edit Address Number</h2></div>
      <button class="modal-close" type="button" data-cold-actions-close aria-label="Close">×</button>
    </div>
    <form class="cold-quantum-form" data-cold-q-form novalidate>
      <p class="cold-quantum-address-text">${esc(form.address)}</p>
      <p class="cold-quantum-section">Address Number on KasSigner</p>
      <div class="settings-segmented full" role="radiogroup" aria-label="Chain">
        ${chainOption(QUANTUM_CHAIN_RECEIVE, "Receive Address")}${chainOption(QUANTUM_CHAIN_CHANGE, "Change Address")}
      </div>
      <label class="field-label">
        <span>Number</span>
        <input class="field-input" data-cold-q-number type="text" inputmode="numeric" placeholder="Optional" autocomplete="off" value="${esc(form.number)}" />
      </label>
      <p class="field-hint">The number KasSigner shows for this address, and whether it is a receive or a change address. With it the unit finds the key at once when signing; without it the unit searches for it. KasSigner marks change sent to its change addresses #0 to #4 as change; any other address it shows as a payment.</p>
      ${form.error ? `<p class="field-error">${esc(form.error)}</p>` : ""}
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-cold-actions-close>Cancel</button>
        <button class="primary-button" type="submit" data-cold-q-save>Save</button>
      </div>
    </form>`;
}

/// Save in the quantum sheet.
function saveColdQuantumSheet() {
  const account = activeAccount();
  const form = coldSheet?.form;
  if (!account || !form) return;
  const number = parseUnitNumber(form.number);
  if (!number.ok) { form.error = number.message; renderColdQuantumSheet(); return; }
  // Edit Address Number: the stored record, by address (the row may be from before an earlier edit)
  const record = account.quantumAddresses.find((q) => q.address === String(form.address).toLowerCase());
  if (record) {
    record.unitIndex = number.value;
    record.chain = form.chain === QUANTUM_CHAIN_CHANGE ? QUANTUM_CHAIN_CHANGE : QUANTUM_CHAIN_RECEIVE;
    saveState();
  }
  closeColdActionsSheet();
  render();
}

/// A tapped transaction's actions (iOS TransactionActionsSheet, the panel since K 4b37172c): what it
/// was and its id under the question, Open in Explorer, Add to Portfolio when it moved money for the
/// address, and Cancel.
async function askTransactionActions({ tx, sourceAddress = null }) {
  const when = tx.blockTime ? new Date(Number(tx.blockTime)).toLocaleString() : null;
  const summary = tx.amountSompi != null
    ? `${tx.outgoing ? "Sent" : "Received"} ${fmtKasExact(tx.amountSompi)} ${KAS_UNIT}${when ? ` on ${when}` : ""}`
    : (when || "");
  const choice = await askInPanel({
    title: "Transaction",
    note: [summary, tx.txId].filter(Boolean).join("\n"),
    choices: [
      { id: "explorer", title: "Open in Explorer", hint: "Opens this transaction on the block explorer.", showsHint: true, icon: DIALOG_PANEL_ICONS.globe },
      ...(tx.amountSompi != null
        ? [{ id: "portfolio", title: "Add to Portfolio", hint: "Records it as a buy or a sell in a portfolio of your choosing.", showsHint: true, icon: DIALOG_PANEL_ICONS.pie }]
        : []),
      { id: "cancel", title: "Cancel", icon: DIALOG_PANEL_ICONS.xmark, startsGroup: true },
    ],
  });
  if (choice === "explorer") window.open(deps.explorerTxUrl(tx.txId), "_blank", "noopener");
  else if (choice === "portfolio") startAddToPortfolio(tx, sourceAddress);
}

/// Add to Portfolio's first step: which portfolio, or a new one when there's none.
function startAddToPortfolio(tx, sourceAddress) {
  const portfolios = listPortfolios();
  // its txid, and the Buy/Sell History swap it was part of (K 46bde0ad, audit 2026-12-01-2 M11)
  const duplicates = portfolioIdsHoldingKaspaTx(tx.txId);
  // No portfolio (every one deleted): the first step creates one (K 5213b7a2).
  if (!portfolios.length) {
    openColdSheet({ kind: "portfolio-create", tx, portfolios, duplicates, sourceAddress: sourceAddress || null, newName: "Portfolio 1" });
    return;
  }
  // Always the choice first, even with one portfolio (iOS AddToPortfolioSheet .choosePortfolio).
  openColdSheet({ kind: "portfolio-pick", tx, portfolios, duplicates, sourceAddress: sourceAddress || null });
}

function openColdSheet(spec) {
  // a transaction's actions are the app's panel (K 4b37172c transactionActionsPanel; a sheet before)
  if (spec?.kind === "transaction") { askTransactionActions(spec); return; }
  const modal = modalsEl?.querySelector("[data-cold-actions-modal]");
  if (!modal) return;
  coldSheet = spec;
  renderColdSheet();
  modal.hidden = false;
}

/// The transaction sheet for any address screen (chatting address, spending addresses): Open in
/// Explorer, and Add to Portfolio when the transaction moved money for `sourceAddress`. The
/// portfolio row records that address, so the cold-storage entry lookup is not used for it.
export function openTransactionActionsSheet({ txId, outgoing = false, amountSompi = null, blockTime = null, sourceAddress = null }) {
  if (!txId) return;
  openColdSheet({
    kind: "transaction",
    tx: { txId, outgoing: Boolean(outgoing), amountSompi: amountSompi != null ? Number(amountSompi) : null, blockTime: blockTime != null ? Number(blockTime) : null },
    sourceAddress: sourceAddress || null,
  });
}

function closeColdActionsSheet() {
  const modal = modalsEl?.querySelector("[data-cold-actions-modal]");
  if (modal) modal.hidden = true;
  coldSheet = null;
}

// --- Address Visibility checklist (port of the spending-chain screen): a paged list of
// EVERY derivable address with a whole-row check toggle. Pages past maxIndex derive
// future indices on the fly — checking one reveals exactly it (intermediates stay
// hidden so the main list doesn't flood). Funded rows stay visible. ------------------

const COLD_VIS_PAGE_SIZE = 50;

/// Fills in a whole page's badges at once: one bulk activity call and one batched balance call
/// for fifty addresses, instead of a balance request and a history request EACH.
///
/// A failed probe caches nothing. The old version swallowed the error, treated the address as
/// having no balance and no history, and cached that - so one rate-limited request left a row
/// reading "Unused" for the rest of the session, which is worse than saying nothing: it is the
/// answer someone uses to decide an address is safe to hide. Unresolved rows keep the neutral "…"
/// and are asked again the next time the page is drawn.
async function coldVisUsageForPage(addresses, balanceByAddress) {
  const unknown = addresses.filter((a) => !visUsageCache.has(a));
  if (!unknown.length) return;

  // Balances first: an address holding something is "used" whatever its history says.
  const balances = new Map(unknown.map((a) => [a, balanceByAddress.get(a)]));
  const needBalance = unknown.filter((a) => balances.get(a) === undefined);
  if (needBalance.length) {
    try {
      const fetched = await fetchBalancesBatch(needBalance);
      for (const [address, sompi] of fetched) balances.set(address, sompi);
    } catch { /* leave them undefined - unresolved, not zero */ }
  }

  const activity = await fetchActiveAddresses(unknown).catch(() => null);
  for (const address of unknown) {
    const sompi = balances.get(address);
    if (sompi === undefined) continue;          // balance unknown - say nothing
    if (sompi > 0) { visUsageCache.set(address, { sompi, used: true }); continue; }
    if (!activity) continue;                    // usage unknown - say nothing
    visUsageCache.set(address, { sompi: 0, used: activity.has(address) });
  }
}

function renderVisibility() {
  const account = activeAccount();
  if (!account) { activeAccountId = null; renderList(); return; }
  const hiddenSet = new Set(account.hidden.map(Number));
  const start = visibilityPage * COLD_VIS_PAGE_SIZE;
  const end = start + COLD_VIS_PAGE_SIZE - 1;
  let addresses = [];
  try { addresses = deriveReceiveAddresses(account.kpub, start, end + 1); }
  catch { addresses = []; }
  const balanceByIndex = new Map(detailEntries.map((e) => [e.index, e.balanceSompi]));

  const rowsHtml = addresses.map((address, i) => {
    const index = start + i;
    const isVisible = index <= account.maxIndex && !hiddenSet.has(index);
    const customLabel = (account.labels?.[index] ?? account.labels?.[String(index)] ?? "").toString().trim();
    const checkSvg = isVisible
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path class="spending-vis-check" d="m7.5 12.5 3 3 6-6.5"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/></svg>';
    return `
      <div class="spending-visibility-row${isVisible ? "" : " off"}" data-cold-vis-row="${index}" data-address="${deps.escapeHtml(address)}">
        <button type="button" class="spending-visibility-toggle${isVisible ? " on" : ""}" aria-pressed="${isVisible}" aria-label="Toggle visibility of address #${index}">${checkSvg}</button>
        <div class="spending-visibility-info">
          <div class="spending-visibility-head">
            <span class="spending-address-index">#${index}</span>
            ${customLabel ? `<span class="spending-visibility-label">${deps.escapeHtml(customLabel)}</span>` : ""}
            <span class="spending-address-usage spending-visibility-usage" data-cold-vis-usage="${index}">…</span>
          </div>
          <span class="spending-address-value">${deps.escapeHtml(`${address.slice(0, 16)}…${address.slice(-6)}`)}</span>
        </div>
      </div>`;
  }).join("");

  // The account's scanned quantum-resistant addresses, their own section on the first page, apart
  // from the kpub's pager (K 961fc05a ColdStorageAddressVisibilityView).
  const quantumRecords = account.quantumAddresses || [];
  const quantumRowsHtml = visibilityPage === 0 ? quantumRecords.map((record, position) => {
    const index = COLD_QUANTUM_INDEX_BASE + position;
    const isVisible = !hiddenSet.has(index);
    const entry = detailEntries.find((e) => e.index === index);
    const funded = (entry?.balanceSompi || 0) > 0;
    const customLabel = (account.labels?.[index] ?? account.labels?.[String(index)] ?? "").toString().trim();
    const usage = entry?.balanceSompi === undefined ? "…"
      : funded ? `${(entry.balanceSompi / 1e8).toFixed(4)} ${KAS_UNIT}`
      : entry.everUsed === undefined ? "…" : entry.everUsed ? "Used" : "Unused";
    const usageClass = funded || entry?.everUsed === true ? " used" : entry?.everUsed === false ? " unused" : "";
    const checkSvg = isVisible
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path class="spending-vis-check" d="m7.5 12.5 3 3 6-6.5"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/></svg>';
    return `
      <div class="spending-visibility-row${isVisible ? "" : " off"}" data-cold-vis-qrow="${deps.escapeHtml(record.address)}">
        <button type="button" class="spending-visibility-toggle${isVisible ? " on" : ""}${funded ? " locked" : ""}" aria-pressed="${isVisible}" aria-label="Toggle visibility of ${deps.escapeHtml(quantumDefaultLabel(record.chain, record.unitIndex))}">${checkSvg}</button>
        <div class="spending-visibility-info">
          <div class="spending-visibility-head">
            <span class="quantum-shield safe" aria-hidden="true">${COLD_QUANTUM_SHIELD_SVG}</span>
            <span class="spending-address-index">${deps.escapeHtml(quantumDefaultLabel(record.chain, record.unitIndex))}</span>
            ${customLabel ? `<span class="spending-visibility-label">${deps.escapeHtml(customLabel)}</span>` : ""}
            <span class="spending-address-usage spending-visibility-usage${usageClass}">${deps.escapeHtml(usage)}</span>
          </div>
          <span class="spending-address-value">${deps.escapeHtml(`${record.address.slice(0, 16)}…${record.address.slice(-6)}`)}</span>
        </div>
      </div>`;
  }).join("") : "";

  rootEl.innerHTML = `
    <div class="kaposts-thread-header cold-detail-header">
      <button class="kaposts-icon-button" type="button" data-cold-vis-done aria-label="Back">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/></svg>
      </button>
      <strong>Address Visibility</strong>
      <button class="chatting-address-back spending-visibility-done" type="button" data-cold-vis-done>Done</button>
    </div>
    <div class="manage-address-list spending-visibility-list cold-visibility-list">
      ${quantumRowsHtml ? `<p class="cold-visibility-section">Quantum-Resistant Addresses</p>${quantumRowsHtml}<p class="cold-visibility-section">Addresses</p>` : ""}
      ${rowsHtml || '<p class="cold-detail-note">Could not derive addresses for this kpub.</p>'}
    </div>
    <div class="manage-address-actions spending-visibility-pager">
      <button class="spending-visibility-page-btn" type="button" data-cold-vis-prev aria-label="Previous page" ${visibilityPage === 0 ? "disabled" : ""}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 8 12l7 7"/></svg>
      </button>
      <span class="spending-visibility-range">#${start} - #${end}</span>
      <button class="spending-visibility-page-btn" type="button" data-cold-vis-next aria-label="Next page">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>
    </div>`;

  // Usage fill: funded rows show their balance, the rest Used/Unused. Two requests for the whole
  // page rather than two per address.
  const token = ++visibilityToken;
  (async () => {
    const balanceByAddress = new Map(addresses.map((address, i) => [address, balanceByIndex.get(start + i)]));
    await coldVisUsageForPage(addresses, balanceByAddress);
    if (token !== visibilityToken) return;
    addresses.forEach((address, i) => {
      const usage = visUsageCache.get(address);
      // No answer means no claim: the row keeps its "…" rather than asserting "Unused".
      if (!usage) return;
      const cell = rootEl?.querySelector(`[data-cold-vis-usage="${start + i}"]`);
      if (!cell) return;
      if (usage.sompi > 0) {
        cell.textContent = `${(usage.sompi / 1e8).toFixed(4)} ${KAS_UNIT}`;
        cell.classList.add("used");
      } else {
        cell.textContent = usage.used ? "Used" : "Unused";
        cell.classList.add(usage.used ? "used" : "unused");
      }
      // Funded rows cannot be hidden, so their toggle is dimmed - the same cue iOS gives, said
      // before the tap rather than by a toast after it.
      if (usage.sompi > 0) {
        rootEl?.querySelector(`[data-cold-vis-row="${start + i}"] .spending-visibility-toggle`)?.classList.add("locked");
      }
    });
  })();
}

/// A quantum row of Address Visibility (K 961fc05a): its hidden flag at its CURRENT index (an earlier
/// one may have stopped being watched since the page was drawn). Funded rows don't toggle; hiding
/// needs a live zero-balance answer, as every other row's.
async function toggleQuantumVisibility(address) {
  let account = activeAccount();
  if (!account) return;
  const index = quantumIndexOf(account.quantumAddresses, address);
  if (index === null) return;
  if ((detailEntries.find((e) => e.address === address)?.balanceSompi || 0) > 0) return;
  const hiddenSet = new Set(account.hidden.map(Number));
  if (!hiddenSet.has(index)) {
    if (!(await addressConfirmedEmpty(address))) return;
    // the account as it is now (a background re-read may have refreshed it meanwhile)
    account = liveActiveAccount(account.id);
    if (!account || !showingVisibility) return;
    const now = quantumIndexOf(account.quantumAddresses, address);
    if (now === null) return;
    const latest = new Set(account.hidden.map(Number));
    latest.add(now);
    account.hidden = [...latest];
  } else {
    hiddenSet.delete(index);
    account.hidden = [...hiddenSet];
  }
  saveState();
  coldWatchedCache.fingerprint = "";
  renderVisibility();
  deps.onWatchedAddressesChanged?.();
}

async function toggleVisibilityRow(index, address) {
  let account = activeAccount();
  if (!account) return;
  // Funded rows don't toggle (iOS ColdStorageAddressVisibilityView.toggle) - the row says so by
  // its dimmed check, so a click on one simply does nothing.
  const knownSompi = detailEntries.find((e) => e.index === index)?.balanceSompi;
  const cachedSompi = visUsageCache.get(address)?.sompi;
  if ((knownSompi || 0) > 0 || (cachedSompi || 0) > 0) return;
  const hiddenSet = new Set(account.hidden.map(Number));
  const isVisible = index <= account.maxIndex && !hiddenSet.has(index);
  if (isVisible) {
    // Hiding is a display preference, never a way to lose sight of real funds: it needs a live
    // zero-balance answer (iOS ColdStorageManager.setAddressHidden), and fails closed.
    if (!(await addressConfirmedEmpty(address))) return;
    account = liveActiveAccount(account.id);
    if (!account || !showingVisibility) return;
    // Re-read: another row may have been toggled while the balance was being asked.
    const latest = new Set(account.hidden.map(Number));
    latest.add(index);
    account.hidden = [...latest];
    saveState();
    renderVisibility();
    deps.onWatchedAddressesChanged?.();
    return;
  } else if (index <= account.maxIndex) {
    hiddenSet.delete(index);
  } else {
    // Revealing a future index extends the chain to cover it, keeping the
    // intermediate indices hidden so they don't flood the main list.
    for (let i = account.maxIndex + 1; i < index; i++) hiddenSet.add(i);
    hiddenSet.delete(index);
    account.maxIndex = index;
  }
  account.hidden = [...hiddenSet];
  saveState();
  renderVisibility();
  deps.onWatchedAddressesChanged?.();
}

// --- Per-address screen (matches iOS ColdStorageAddressTransactionHistoryView:
// centered balance, "Transaction History | UTXOs" segmented tabs, Receive/Send
// capsules pinned at the bottom, globe -> explorer in the header). -------------

function addressTxRowsHtml(entry) {
  if (addrTxs.state === "loading" && !addrTxs.txs.length) return COLD_LIST_SPINNER;
  if (addrTxs.state === "error") return `<div class="manage-address-empty cold-txs-failed"><span>Could not load transactions.</span><button type="button" class="cold-inline-link" data-cold-txs-retry>Try Again</button></div>`;
  if (!addrTxs.txs.length) return '<div class="manage-address-empty">No transactions yet.</div>';
  // This account's addresses, for telling change to its own addresses apart from what was sent
  // (K 961fc05a: a quantum send's change goes to a fresh quantum address of the account).
  const own = multisigAddress ? multisigOwn : new Set(detailEntries.map((e) => String(e.address || "").toLowerCase()));
  // Some pages landed, some did not: said above the rows rather than letting a short list read as
  // the whole history (K historyIncomplete, 9e6d97bf keeps the last list read on a failed read).
  const partial = addrTxs.incomplete
    ? '<div class="manage-address-empty utxo-load-failed manage-address-history-partial"><span>Some transactions could not be loaded.</span><button type="button" class="cold-inline-link" data-cold-txs-retry>Try Again</button></div>'
    : "";
  return partial + addrTxs.txs.map((tx) => {
    let info = deps.txDirectionForAddress(tx, entry.address);
    let moved = false;
    if (info?.isOutgoing === true) {
      const ownChange = ownChangeHistoryAmount(tx, entry.address, own);
      if (ownChange) {
        moved = ownChange.moved;
        info = { isOutgoing: true, amountSompi: ownChange.amountSompi };
      }
    }
    const outgoing = info?.isOutgoing === true;
    const dirClass = moved ? "moved" : outgoing ? "outgoing" : "incoming";
    const row = historyKind(tx, { isOutgoing: info ? outgoing : null, moved, network: NETWORK_ID });
    return `
      <button type="button" class="manage-address-row" data-cold-tx="${deps.escapeHtml(tx.transaction_id || "")}"
        data-cold-tx-out="${outgoing && !moved ? "1" : "0"}"${info && !moved ? ` data-cold-tx-amount="${Number(info.amountSompi)}"` : ""}${tx.block_time ? ` data-cold-tx-time="${Number(tx.block_time)}"` : ""}>
        <span class="manage-address-row-icon ${row.tone}">${historyIconHtml(row)}</span>
        <span class="manage-address-row-meta">
          <strong>${row.title}</strong>
          <span class="manage-address-row-txid">${deps.escapeHtml(tx.transaction_id || "")}</span>
          ${tx.block_time ? `<span class="manage-address-row-time">${deps.escapeHtml(new Date(Number(tx.block_time)).toLocaleString())}</span>` : ""}
        </span>
        <span class="manage-address-row-trailing">
          ${info ? `<span class="manage-address-row-amounts"><span class="manage-address-row-amount ${dirClass}">${moved ? "" : outgoing ? "-" : "+"}${fmtKasExact(Number(info.amountSompi))} ${KAS_UNIT}</span>${deps.transactionFeeText?.(tx) ? `<span class="manage-address-row-fee">${deps.escapeHtml(deps.transactionFeeText(tx))}</span>` : ""}</span>` : ""}
          <span class="manage-address-row-open" aria-hidden="true">${EXTERNAL_ICON}</span>
        </span>
      </button>`;
  }).join("");
}

function addressUtxoRowsHtml(entry) {
  if (addrUtxos.state === "loading" && !addrUtxos.entries.length) return COLD_LIST_SPINNER;
  // An outage is not an empty address (iOS UtxoLoadFailureRow): the list keeps what it had, and
  // only an empty one says the coins could not be read.
  if (!addrUtxos.entries.length) {
    return addrUtxos.state === "error"
      ? utxoLoadFailureHtml(addrUtxos.error, "data-cold-utxos-retry")
      : '<div class="manage-address-empty">No UTXOs.</div>';
  }
  const labels = coldUtxoLabels(entry.address);
  // Compound row above the list when >1 UTXO, matching iOS's UTXOs-tab section. Compound on a
  // quantum address moves its coins to another quantum address of the account (the merge puts its
  // key on chain), so it's offered only when the account has another (K 961fc05a canCompound).
  const quantum = !multisigAddress && isColdQuantumIndex(entry.index);
  // (a multisig's coins are merged by a send)
  const canCompound = !multisigAddress && (!quantum || (activeAccount()?.quantumAddresses?.length || 0) > 1);
  const compoundRow = addrUtxos.entries.length > 1 && canCompound
    ? `<button type="button" class="cold-compound-row" data-cold-compound>
         ${MERGE_ICON}
         Compound UTXOs
       </button>
       <p class="cold-compound-note">${quantum
         ? "Combines all UTXOs at this address into one at an unused quantum-resistant address of this account, since this puts this address's key on chain."
         : "Combines all UTXOs at this address into a single one, to reduce the number of inputs a future send needs."}</p>`
    : "";
  // iOS utxoRow: icon, then the label, the amount and the outpoint stacked; "Coinbase" and the
  // rename pencil at the end.
  return compoundRow + addrUtxos.entries.map((utxo) => {
    const key = utxoOutpointKey(utxo.outpoint || {});
    const label = labels[key];
    return `
      <div class="manage-address-utxo-row cold-utxo-row">
        <span class="cold-utxo-icon" aria-hidden="true">${utxo.isCoinbase ? CUBE_ICON : UTXO_ICON}</span>
        <div class="manage-address-utxo-meta">
          ${label ? `<span class="manage-address-utxo-label">${deps.escapeHtml(label)}</span>` : ""}
          <span class="cold-utxo-amount">${fmtKasExact(Number(utxo.amount || 0))} ${KAS_UNIT}</span>
          <span class="manage-address-utxo-outpoint">${deps.escapeHtml(key)}</span>
        </div>
        ${utxo.isCoinbase ? '<span class="cold-coinbase-tag">Coinbase</span>' : ""}
        <button type="button" class="cold-inline-icon" data-cold-utxo-rename="${deps.escapeHtml(key)}" aria-label="Rename UTXO">${PENCIL_ICON}</button>
      </div>`;
  }).join("");
}

/// iOS UtxoLoadFailureRow: the node could not be asked, said in place of "no coins".
function utxoLoadFailureHtml(detail, retryAttr) {
  return `
    <div class="cold-utxo-failure" role="alert">
      <strong>${WARNING_ICON}Couldn't load the coins at this address</strong>
      ${detail ? `<span>${deps.escapeHtml(detail)}</span>` : ""}
      <button type="button" class="cold-inline-link" ${retryAttr}>Try Again</button>
    </div>`;
}

/** The address whose page is up: the open account's, or one of a multisig wallet's (K e36493c5
 *  ColdStorageAddressTransactionHistoryView(multisigWallet:)), which has no public key and no Compound. */
function addressOnScreen() {
  if (multisigAddress) return { index: null, address: multisigAddress.address, balanceSompi: multisigAddress.sompi == null ? undefined : Number(multisigAddress.sompi) };
  return detailEntries.find((e) => e.index === activeAddressIndex);
}
const addressOnScreenName = () => (multisigAddress ? multisigAddress.name : displayLabelFor(activeAccount(), activeAddressIndex));
function renderAddressScreen() {
  const account = multisigAddress || activeAccount();
  const entry = addressOnScreen();
  if (!account || !entry) { activeAddressIndex = null; renderDetail(); return; }
  const balanceSompi = addrUtxos.state === "ready"
    ? addrUtxos.entries.reduce((sum, u) => sum + Number(u.amount || 0), 0)
    : (entry.balanceSompi || 0);
  rootEl.innerHTML = `
    <div class="kaposts-thread-header cold-detail-header">
      <button class="kaposts-icon-button" type="button" data-cold-addr-back aria-label="Back">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/></svg>
      </button>
      <strong>${deps.escapeHtml(addressOnScreenName())}</strong>
      <!-- Stands in for iOS's pull to refresh on the History and UTXOs lists. -->
      <button class="kaposts-icon-button cold-globe-link" type="button" data-cold-addr-refresh aria-label="Refresh" title="Refresh">${REFRESH_ICON}</button>
      <button class="kaposts-icon-button cold-globe-link" type="button" data-cold-page-options aria-label="Address Actions" title="Address Actions">${DOTS_ICON}</button>
    </div>
    <!-- The same balance card as a Manage Addresses address's page (K b0f0a4e6): its name, its
         balance large, its worth in your currency, and the full address (K b49a021d). -->
    ${balanceCardHtml(addressOnScreenName(), balanceSompi, "address", entry.address)}
    <!-- History / UTXOs / Usernames on the cycle button (K 518fdc8c PageCycleBar), each click fading
         to the next page. -->
    ${cycleBarHtml({ name: "cold-address", options: COLD_ADDRESS_PAGES, value: addressTab, attrs: "data-cold-tab" })}
    <div class="manage-address-list cold-address-panel${cycleChanged("page:cold-address", addressTab) ? " cycle-fade" : ""}">
      ${addressTab === "transactions" ? addressTxRowsHtml(entry) : addressTab === "utxos" ? addressUtxoRowsHtml(entry) : "<div data-cold-kachat-names></div>"}
    </div>`;
  // No Send / Receive bar (K b49a021d): they're on the address's card on the account screen.
  // The Usernames tab: this address's own .kachat names (K 518fdc8c: .kachat only), live where the
  // registry is launched (iOS 881ada6). A name opens read-only here - a KasSigner address signs on
  // its device.
  if (addressTab === "kachat") {
    const namesEl = rootEl.querySelector("[data-cold-kachat-names]");
    if (namesEl) renderAddressDomainsTab(namesEl, entry.address);
  }
}

/** One of the open multisig wallet's addresses: `{ place, address, sompi, name }`. */
function openMultisigAddress(item) {
  multisigAddress = item;
  multisigOwn = new Set([item.address]);
  deps.multisigOwnAddresses?.(activeMultisigId).then((all) => { if (multisigAddress === item) { multisigOwn = all; render(); } }).catch(() => {});
  showAddressScreen(addressOnScreen());
  if (rootEl) rootEl.scrollTop = 0;
}
function openAddressScreen(index) {
  const account = activeAccount();
  const entry = detailEntries.find((e) => e.index === index);
  if (!account || !entry) return;
  activeAddressIndex = index;
  saveColdSpot({ accountId: activeAccountId, addressIndex: index });
  showAddressScreen(entry);
}
function showAddressScreen(entry) {
  addressTab = "transactions";
  // the last list read for this address, drawn at once while a fresh read runs (K 9e6d97bf)
  const remembered = addressHistoryMemory.transactions(entry.address, deps.engine?.address);
  addrTxs = remembered ? { state: "ready", txs: remembered, error: null } : { state: "loading", txs: [], error: null };
  addrUtxos = { state: "loading", entries: [], error: null };
  const token = ++addrToken;
  render();

  // Transactions and UTXOs load concurrently; each re-renders on arrival.
  loadAddrTxs(entry, token);
  loadAddrUtxos(entry, token);
}

/// The address screen's History (iOS loadTransactions). A refresh keeps the rows on screen while
/// it asks again. Up to 200, a page retried on a backoff with a timeout; a read that fails with
/// nothing keeps what's shown (the last list read), saying some could not be loaded; a whole read is
/// kept as the address's last list (K 9e6d97bf AddressHistoryMemory, ui/address-history.js).
async function loadAddrTxs(entry, token) {
  const owner = deps.engine?.address;
  const shown = addrTxs.txs || [];
  const loaded = await loadAddressHistory({
    shown,
    read: (pageSize, maxTransactions) => fetchAddressHistoryResult(entry.address, { baseUrl: getEndpoint("kaspaApi"), pageSize, maxTransactions }),
    // block rewards the chain never accepted paid nothing: not history (iOS d194a38)
    belongs: transactionBelongsInHistory,
    isCurrent: () => addrToken === token,
  }).catch(() => null);
  if (addrToken !== token) return;
  if (loaded?.remember) addressHistoryMemory.store(loaded.transactions, entry.address, owner);
  const txs = loaded ? loaded.transactions : shown;
  const complete = Boolean(loaded?.complete);
  addrTxs = !complete && !txs.length
    ? { state: "error", txs: [], error: "Could not load transactions." }
    : { state: "ready", txs, error: null, incomplete: !complete };
  render();
}

/// The address screen's UTXOs (iOS loadUtxos): a failure keeps what the list had.
async function loadAddrUtxos(entry, token) {
  try {
    const balance = await deps.engine.balanceForAddress(entry.address);
    if (addrToken !== token) return;
    addrUtxos = { state: "ready", entries: balance.entries || [], error: null };
    // Keep the account detail's cached balance in sync with what the node reports.
    const fresh = Number(balance.totalSompi ?? 0);
    entry.balanceSompi = fresh;
    balanceCache.set(entry.address, fresh);
  } catch (error) {
    if (addrToken !== token) return;
    addrUtxos = { state: "error", entries: addrUtxos.entries || [], error: userFacingError(error) };
  }
  render();
}

/// The refresh control on the address screen: both lists again, without blanking them first.
function refreshAddressScreen() {
  const entry = addressOnScreen();
  if (!entry) return;
  const token = ++addrToken;
  addrTxs = { ...addrTxs, state: addrTxs.txs.length ? addrTxs.state : "loading" };
  addrUtxos = { ...addrUtxos, state: addrUtxos.entries.length ? addrUtxos.state : "loading" };
  render();
  loadAddrTxs(entry, token);
  loadAddrUtxos(entry, token);
}

// ---------------------------------------------------------------------------
// KSPT send flow (iOS ColdSendFlowView, KaPay 05db583): the steps every send has, one question a
// screen - To ("Who are you sending to?"), the Amount on the app's own keypad ("To" / "From Cold
// Storage" chips), then the Review (the amount, To / From / Total, the fee with Edit opening the
// fee editor, Coin Control) ending in Build Unsigned Transaction. Then Sign with KasSigner (the
// animated KSPT QR; Scan Signed Transaction opens the scanner and closing it returns to the QR)
// and the signed screen: "Signed by KasSigner", the summary, and swipe up to send - the BlockDAG,
// then Sent, or Failed with Try Again (still signed, so it goes out again without signing again).
// Compound opens on the review. The signed transaction is checked against what was sent for
// signing as it goes out (kspt.js broadcastSigned).
//
// The step screens re-render into [data-cold-send-body] with send-steps.js's markup and classes;
// the signed screen is its own card ([data-cold-send-signed]), a createSwipeUpScreen that keeps its
// DOM. The keypad is one element, wired once, moved into whichever step shows it.
// ---------------------------------------------------------------------------

let send = null;              // null = closed; see openSendFlow for the state shape
let sendFrameTimer = null;    // animated-QR auto-advance
let sendScanStream = null;    // webcam MediaStream while scanning the signed response
let sendScanRunning = false;
let sendPreviewTimer = null;
let sendResolveToken = 0;
let sendSwipe = null;         // the signed screen's swipe up (createSwipeUpScreen)
let sendKeypadEl = null;      // the keypad the Amount and fee editor steps share
let sendShownStep = null;     // the step on screen, for which way the next one slides in

const TIER_MULTIPLIER = { normal: 1n, fast: 2n, priority: 5n };
// The order screens slide in by: a later one comes in from the right, an earlier from the left.
const SEND_STEP_ORDER = ["to", "amount", "review", "fee", "coincontrol", "qr", "scanning", "signed", "failed"];
// The steps before Build, where the fee preview still matters.
const SEND_FORM_STEPS = new Set(["to", "amount", "review", "fee", "coincontrol"]);
const STEP_BACK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5.5 8.5 12l6.5 6.5"/></svg>';
const SEAL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="cold-send-seal" d="M12 2.4l2.3 1.7 2.8-.2 1 2.7 2.4 1.6-.8 2.7.8 2.7-2.4 1.6-1 2.7-2.8-.2L12 21.6l-2.3-1.7-2.8.2-1-2.7-2.4-1.6.8-2.7-.8-2.7 2.4-1.6 1-2.7 2.8.2z"/><path class="cold-send-seal-check" d="m8.4 12.2 2.5 2.5 4.7-4.9"/></svg>';

function fmtKasBig(sompi) {
  const value = BigInt(sompi ?? 0);
  const s = value.toString().padStart(9, "0");
  return `${s.slice(0, -8) || "0"}.${s.slice(-8)}`;
}

/** The typed amount as KAS, converting from fiat when that's the active unit — null while
 *  empty/invalid, or (fiat mode) while there's no live price to convert with. */
function sendAmountKas() {
  const raw = Number.parseFloat(send?.amountText || "");
  if (!Number.isFinite(raw) || raw <= 0) return null;
  if (send.amountUnit === "fiat") {
    const pinned = sendPinnedKasText();
    if (pinned != null) return Number(pinned);
    if (!send.price || send.price <= 0) return null;
    return raw / send.price;
  }
  return raw;
}

/** A unit switch only changes what's shown, never the amount (as Send Kaspa's sendKaspaKasPin, iOS
 *  3942a5b7 kasText; audit 2026-11-29 #6): the KAS typed before switching to a currency - or Max's
 *  exact sompi - is what's sent, and what comes back on the switch back, while the currency figure
 *  shown is still the one put there. `send.kasPin`: { shown, kas }. */
function sendPinnedKasText() {
  const pin = send?.kasPin;
  return pin && send.amountUnit === "fiat" && String(send.amountText || "") === pin.shown ? pin.kas : null;
}

// KAS through the one exact parser (engine/amounts.js, iOS IOS-010): "1,5" is 1.5, never 1, and
// nothing past the supply. A currency amount is converted at the live price, to whole sompi.
function sendAmountSompi() {
  if (send?.amountUnit !== "fiat") {
    const sompi = sompiFromUserText(String(send?.amountText || ""));
    return sompi != null && sompi > 0n ? sompi : null;
  }
  const pinned = sendPinnedKasText();
  if (pinned != null) {
    const sompi = sompiFromUserText(pinned);
    return sompi != null && sompi > 0n ? sompi : null;
  }
  const kas = sendAmountKas();
  const sompi = kas === null ? null : kasToSompi(kas);
  return sompi != null && sompi > 0n ? sompi : null;
}

/** Live value of whichever unit ISN'T being typed (iOS conversionLabelText):
 *  "≈ $1.23" while typing KAS, "≈ 12.34 KAS" while typing fiat. */
function sendConversionText() {
  const kas = sendAmountKas();
  if (kas === null) return null;
  if (send.amountUnit === "fiat") return `≈ ${kas.toLocaleString(undefined, { maximumFractionDigits: 8 })} ${KAS_UNIT}`;
  if (!send.price || send.price <= 0) return null;
  return `≈ ${deps.formatFiatValue(kas, send.price)}`;
}

function sendEffectiveAddress() {
  return send.resolvedAddress || send.toInput.trim();
}

function sendHasValidRecipient() {
  if (send.resolvedAddress) return true;
  return send.validAddress && !send.resolvingName;
}

/** More than the address being sent from holds (iOS exceedsBalance). */
function sendExceedsBalance() {
  const amount = sendAmountSompi();
  return amount !== null && amount > send.availableSompi;
}

/** Reference mass: fixed 1-input/2-output guess until the input count is known; the
 *  compound flow's fixed UTXO set uses its exact count (iOS referenceMass). */
function sendReferenceMass() {
  // A quantum source's inputs carry the 101-byte signature script and its outputs P2SH scripts
  // (K 961fc05a): priced as such, or the fee shown would read short of the one built.
  if (send.isQuantumSource) return calculateMass(Math.max(send.manualUtxoKeys?.length || 0, 1), [35, 35], 0, 1, KCC3_SIG_SCRIPT_LEN);
  if (send.multisig) return send.multisig.referenceMass;
  if (send.manualUtxoKeys?.length) return manualPricedMass(calculateMass(send.manualUtxoKeys.length, [34, 34], 0));
  return REFERENCE_MASS_FOR_FEE_EDITOR;
}

/** Coin control's mass as the build prices it (kspt.js repricedForStorage): the larger of compute and storage mass, so a small
 *  send from a big coin is shown its real fee (K audit 2026-12-21 M1). The change is estimated at the base rate's fee. */
function manualPricedMass(compute) {
  const amount = sendAmountSompi();
  const byKey = new Map((send.coinControlUtxos || []).map((u) => [utxoKey(u), u]));
  const coins = send.manualUtxoKeys.map((key) => byKey.get(key));
  if (amount === null || coins.some((coin) => !coin)) return compute;
  const total = coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
  const fee = calculateFee(compute, sendBaseFeeRate());
  const change = total > amount + fee ? total - amount - fee : 0n;
  const storage = storageMass(coins.map((coin) => BigInt(coin.amountSompi)), change > 0n ? [amount, change] : [amount]);
  return storage > compute ? storage : compute;
}

function sendBaseFeeRate() {
  return send.liveFeeRate ?? MIN_RELAY_FEE_PER_GRAM;
}

function sendDefaultFee() {
  return calculateFee(sendReferenceMass(), sendBaseFeeRate());
}

function sendExtraFee() {
  // a custom fee is a per-gram rate (K bf7867f7, audit 2026-12-07 H1): what was typed for the coins shown, and the same
  // rate for however many coins the send ends up spending
  if (send.customFeeRate !== null) {
    const fee = calculateFee(sendReferenceMass(), send.customFeeRate), base = sendDefaultFee();
    return fee > base ? fee - base : 0n;
  }
  return sendDefaultFee() * (TIER_MULTIPLIER[send.feeTier] - 1n);
}

/** The live preview (automatic selection only) takes priority over the reference-mass
 *  guess — it reflects the real input count this amount+fee needs. */
function sendEffectiveFee() {
  if (!send.manualUtxoKeys && send.preview) return send.preview.feeSompi;
  return sendDefaultFee() + sendExtraFee();
}

/** Always an explicit rate (never null) so the fee shown and the fee built with are the
 *  same number — iOS feeRateOverride. */
function sendFeeRateOverride() {
  if (send.customFeeRate !== null) return send.customFeeRate > sendBaseFeeRate() ? send.customFeeRate : sendBaseFeeRate();
  if (send.feeTier === "normal") return sendBaseFeeRate();
  const mass = sendReferenceMass();
  const fee = sendDefaultFee() + sendExtraFee();
  return (fee + mass - 1n) / mass; // ceil division
}

function sendScreenTitle() {
  return send?.multisig ? "Send from Multisig" : send?.isCompound ? "Compound UTXOs" : "Send from Cold Storage";
}

/** The fee typed in the fee editor, as sompi (null while there is none). */
function sendFeeDraftSompi() {
  const sompi = sompiFromUserText(String(send?.feeDraft || ""));
  return sompi != null && sompi > 0n ? sompi : null;
}

/** Whether a step's Continue can be pressed (iOS SendStepScreen canContinue). */
function sendCanContinue(step) {
  if (!send) return false;
  switch (step) {
    case "to": return sendHasValidRecipient();
    case "amount": return sendHasValidRecipient() && sendAmountSompi() !== null && !sendExceedsBalance() && !send.estimatingMax;
    case "review": if (send.multisig) return Boolean(send.builtMultisig) && !send.building;
      return sendHasValidRecipient() && sendAmountSompi() !== null && !send.building && !send.estimatingMax;
    case "fee": return sendFeeDraftSompi() !== null;
    case "coincontrol": return !send.coinControlLoading;
    default: return true;
  }
}

/** Where a step's Back goes (null: a first step, which has Cancel at the bottom instead). */
function sendBackTarget(step) {
  if (step === "amount") return "to";
  if (step === "review") return send?.isCompound ? null : "amount";
  if (step === "qr") return "review";
  return null;
}

function sendAvailableSompi(entry) {
  // The address page's coins, only when it's this address's page (a card's Send comes from the list).
  if (addrUtxos.state === "ready" && entry.index != null && entry.index === activeAddressIndex) {
    try { return addrUtxos.entries.reduce((sum, u) => sum + BigInt(u.amount ?? 0), 0n); } catch { /* the listed balance */ }
  }
  try { return BigInt(entry.balanceSompi || 0); } catch { return 0n; }
}

/// `index`: the address sending - the open address page's (Compound), or a card's Send (K b49a021d).
/// `multisig`: a multisig wallet sends instead, `{ id, label, balanceSompi, referenceMass, maxAmount({ address, rate }),
/// build({ address, amount, rate }), keep(transaction, name) }` (K 345a03c3 MultisigSendView): the Review is of the
/// transaction itself, built as it opens, and Continue keeps it and goes on to collecting signatures.
async function openSendFlow({ compound = false, index = activeAddressIndex, multisig = null } = {}) {
  const entry = multisig ? { index: null, address: multisig.label, balanceSompi: multisig.balanceSompi } : detailEntries.find((e) => e.index === index);
  if (!entry) return;
  // A KasSigner quantum-resistant (KCC-3) address (K 961fc05a): every coin goes, the change (or a
  // compound) goes to another quantum address of the account, and the request is KSPT 0x06.
  const isQuantumSource = !multisig && isColdQuantumIndex(entry.index) && isScriptHashAddress(deps.engine, entry.address);
  // Compound into the address itself; a quantum address compounds into a fresh one instead, picked
  // once the sheet is up (setupSendCompound).
  const compoundsIntoItself = compound && !isQuantumSource;
  resetFeeSection("cold-send");
  send = {
    // "to" | "amount" | "review" | "fee" | "coincontrol" | "qr" | "scanning" | "signed" | "failed"
    step: compound ? "review" : "to",
    isCompound: compound,
    isQuantumSource,
    multisig,
    builtMultisig: null, // { transaction, name }: what the Review shows, whatever is typed meanwhile
    multisigToken: 0,
    maxFailed: false,
    // The quantum address this flow reserved for its change (or, compounding a quantum address, as
    // the destination), handed back if the send never goes out.
    reservedChange: null,
    fromAddress: entry.address,
    // What the address screen shows: its UTXOs' total once loaded, else the listed balance. The
    // Amount step says when the amount is more than this.
    availableSompi: sendAvailableSompi(entry),
    toInput: compoundsIntoItself ? entry.address : "",
    resolvedAddress: null,
    resolvedDomain: null,
    nameError: null,
    resolvingName: false,
    validAddress: compoundsIntoItself,
    amountText: "",
    amountUnit: "kas", // "kas" | "fiat" — which unit the amount field is typed in
    price: null,       // live KAS price in the user's selected currency
    // True while the amount is an untouched Max: a fee or coin control change works it out again.
    maxMode: false,
    maxAgain: false,
    feeTier: "normal",
    customFeeRate: null,
    feeDraft: "",      // the fee editor's typed fee
    liveFeeRate: null,
    preview: null,
    manualUtxoKeys: null,
    // Coin Control (iOS CoinControlView): the address's spendable set, loaded on demand when the
    // picker is opened, and the keys ticked in it. `manualUtxoKeys` stays the one thing the build
    // reads, so a manual selection and compound's fixed set travel the same path.
    coinControlUtxos: null,
    coinControlLoading: false,
    coinControlSelection: [],
    compoundHasMore: false,
    estimatingMax: false,
    building: false,
    error: null,
    unsigned: null,
    // What was built: the amount and recipient the QR, the signed screen and Sent show.
    builtAmountSompi: null,
    builtRecipient: null,
    frames: [],
    frameIndex: 0,
    playing: true,
    scanProgress: null,
    // The scanned signed transaction, kept so a failed broadcast can go out again unsigned-again.
    decoded: null,
    broadcasting: false,
    broadcastError: null,
    sent: false,
    txId: null,
  };
  sendShownStep = null;
  sendSwipe?.reset();
  const modal = modalsEl.querySelector("[data-cold-send-modal]");
  if (modal) modal.hidden = false;
  renderSendFlow();
  const flow = send;

  // Fetched once and reused everywhere the fee needs computing (review preview, QR screen,
  // real build) so all three show the same number — iOS liveFeeRateSompiPerGram.
  fetchQuotedFeeRateSompiPerGram().then((rate) => {
    if (send !== flow) return;
    flow.liveFeeRate = rate;
    scheduleSendPreview();
    if (flow.step === "review") renderSendFlow();
    else if (flow.step === "fee") paintSendFeeEditor();
  });

  // Live KAS price for the fiat toggle + conversion hint (best-effort — the flow works
  // KAS-only without it, the toggle just explains the price is unavailable).
  deps.fetchKasPrice?.().then((price) => {
    if (send !== flow) return;
    flow.price = Number(price) || null;
    updateSendConversionHint();
  }).catch(() => { /* KAS-only is fine */ });

  if (compound) await setupSendCompound();
}

/** Compound UTXOs: the largest set one KasSigner transaction can hold, then Max for exactly it
 *  (iOS setupCompoundInputs). */
async function setupSendCompound() {
  const flow = send;
  if (!flow) return;
  if (flow.isQuantumSource && !flow.reservedChange) {
    // Compounding reveals the key, so the merged coin must not stay here: it goes to an unused
    // quantum address of the account, reserved now and kept for the flow (K 961fc05a).
    const fresh = await freshQuantumChangeAddress(flow.fromAddress);
    if (send !== flow) { releaseQuantumChange(fresh); return; }
    if (!fresh) {
      flow.step = "failed";
      flow.error = QUANTUM_COMPOUND_NEEDS_FRESH_ADDRESS;
      renderSendFlow();
      return;
    }
    flow.reservedChange = fresh;
    flow.toInput = fresh;
    flow.validAddress = true;
  }
  try {
    const { utxoKeys, hasMore } = await compoundInputs({ engine: deps.engine, fromAddress: flow.fromAddress });
    if (send !== flow) return;
    flow.manualUtxoKeys = utxoKeys;
    flow.compoundHasMore = hasMore;
    await sendSetMax();
  } catch (error) {
    if (send !== flow) return;
    flow.step = "failed";
    flow.error = error.message;
    renderSendFlow();
  }
}

function closeSendFlow() {
  stopSendFrameTimer();
  stopSendScan();
  closeActiveScanner(); // a recipient scan opened from this sheet must not outlive it
  if (sendPreviewTimer) { clearTimeout(sendPreviewTimer); sendPreviewTimer = null; }
  // Closed before the send went out: the change address goes back to the pool (K 961fc05a).
  if (send && !send.sent) releaseQuantumChange(send.reservedChange);
  send = null;
  sendShownStep = null;
  sendSwipe?.reset();
  const modal = modalsEl?.querySelector("[data-cold-send-modal]");
  if (modal) modal.hidden = true;
}

/** Done on Sent: close, and open the address again so its balance, history and UTXOs refresh; sent
 *  from a card, the account's list reads its balances again. */
function finishSendFlow() {
  const reopenIndex = activeAddressIndex;
  closeSendFlow();
  if (reopenIndex !== null) openAddressScreen(reopenIndex);
  else if (activeAccountId && !showingVisibility) loadDetail();
}

function goSendStep(step) {
  if (!send) return;
  send.step = step;
  renderSendFlow();
}

function scheduleSendPreview() {
  if (sendPreviewTimer) clearTimeout(sendPreviewTimer);
  if (!send) return;
  send.preview = null;
  const amountSompi = sendAmountSompi();
  if (send.multisig) { if (send.step === "review") buildMultisigReview(); return; }
  if (send.manualUtxoKeys || amountSompi === null) return;
  const rate = sendFeeRateOverride();
  const flow = send;
  sendPreviewTimer = window.setTimeout(async () => {
    if (send !== flow) return;
    const preview = await previewAutomaticSelection({
      engine: deps.engine, fromAddress: flow.fromAddress, amountSompi, feeRateSompiPerGram: rate,
      toAddress: sendEffectiveAddress() || null,
    });
    if (send !== flow || !SEND_FORM_STEPS.has(flow.step)) return;
    if (sendAmountSompi() !== amountSompi) return; // superseded by newer input
    // ...or by a fee change (a speed, a typed fee) while it was out: the build passes this
    // preview's coins straight through, so a set picked for the old rate would show the old fee
    // and could fail the build as "insufficient" at the new one.
    if (sendFeeRateOverride() !== rate || flow.manualUtxoKeys) return;
    flow.preview = preview;
    // Only the review shows the fee; re-rendering another step would take a field's focus.
    if (flow.step === "review") renderSendFlow();
  }, 400);
}

/** The fee or the coins changed: the preview again, and a Max amount worked out again. */
function afterSendFeeChange() {
  scheduleSendPreview();
  if (send?.maxMode) sendSetMax({ refill: true });
}

function handleSendRecipientInput(raw) {
  if (!send) return;
  send.toInput = raw;
  send.resolvedAddress = null;
  send.resolvedDomain = null;
  send.nameError = null;
  send.resolvingName = false;
  // a compact QR code's upper-case address reads in lower case (iOS 5.3)
  const trimmed = lowercasedKaspaAddress(raw.trim());
  const token = ++sendResolveToken;

  if (!trimmed) {
    send.validAddress = false;
    renderSendStatusOnly();
    return;
  }
  if (trimmed.startsWith("kaspa:") || trimmed.startsWith("kaspatest:")) {
    send.validAddress = isValidKaspaAddress(deps.engine, trimmed);
    renderSendStatusOnly();
    return;
  }
  send.validAddress = false;
  if (deps.engine.looksLikeName?.(trimmed)) {
    send.resolvingName = true;
    renderSendStatusOnly();
    window.setTimeout(async () => {
      if (!send || token !== sendResolveToken) return;
      try {
        // A .kachat username (K 518fdc8c: the only name service).
        const { results, resolution } = await deps.engine.lookUpName(trimmed);
        if (!send || token !== sendResolveToken) return;
        if (resolution) {
          send.resolvedAddress = resolution.ownerAddress;
          send.resolvedDomain = resolution.domain;
        } else {
          send.nameError = nameNotFoundText(trimmed, results);
        }
      } catch {
        if (!send || token !== sendResolveToken) return;
        send.nameError = nameNotFoundText(trimmed);
      }
      send.resolvingName = false;
      renderSendStatusOnly();
    }, 300);
  } else {
    renderSendStatusOnly();
  }
}

/** Max (iOS setMaxAmount). `refill`: the fee or coins changed under a Max amount, so it is worked
 *  out again - after the one already running, if one is. */
async function sendSetMax({ refill = false } = {}) {
  if (!send || !sendHasValidRecipient()) return;
  if (send.estimatingMax) { if (refill) send.maxAgain = true; return; }
  const flow = send;
  flow.estimatingMax = true;
  renderSendFlow();
  try {
    flow.maxFailed = false;
    const maxSompi = flow.multisig ? await flow.multisig.maxAmount({ address: sendEffectiveAddress(), rate: sendFeeRateOverride() }) : await estimateMaxAmount({
      engine: deps.engine,
      fromAddress: flow.fromAddress,
      feeRateOverride: sendFeeRateOverride(),
      manualUtxoKeys: flow.manualUtxoKeys,
      toAddress: sendEffectiveAddress() || null,
    });
    if (send !== flow) return;
    // Reflect Max into whichever unit is currently being typed (iOS setMaxKas). A currency amount
    // is rounded DOWN, so it never converts back to more than Max (audit DSK-042); the KAS is the
    // exact sompi as text, never through a float (audit 2026-11-29 #6), and pinned under a
    // currency figure, so Max sends exactly Max.
    const maxKasText = kasTextFromSompi(maxSompi);
    const fiatMax = flow.amountUnit === "fiat" && flow.price > 0;
    flow.amountText = fiatMax
      ? fiatTextFloorFromSompi(maxSompi, flow.price, (deps.currencyCode?.() || "") === "BTC" ? 8 : 2)
      : maxKasText;
    flow.kasPin = fiatMax ? { shown: flow.amountText, kas: maxKasText } : null;
    flow.maxMode = true;
  } catch {
    if (send !== flow) return;
    // the old amount may be over what's there at the new fee: none, said why, and the next fee or coin change asks again
    // (K 03fbc59c)
    flow.maxFailed = true;
    flow.amountText = "";
    flow.kasPin = null;
    flow.maxMode = true;
    if (flow.step === "review") deps.showToast?.(MAX_FAILED_TEXT, { style: "error" });
  }
  if (send !== flow) return;
  flow.estimatingMax = false;
  if (flow.maxAgain) {
    flow.maxAgain = false;
    sendSetMax({ refill: true });
    return;
  }
  scheduleSendPreview();
  renderSendFlow();
}

/// Opens the picker, loading the address's spendable set on first use.
///
/// Seeded from whatever is already selected, so reopening it shows the current choice rather than
/// starting blank - and the set is re-fetched each time, because a UTXO spent elsewhere since the
/// last look must not still be tickable.
async function openCoinControl() {
  if (!send) return;
  const flow = send;
  flow.step = "coincontrol";
  flow.coinControlLoading = true;
  flow.coinControlSelection = flow.manualUtxoKeys ? [...flow.manualUtxoKeys] : [];
  flow.coinControlError = null;
  renderSendFlow();
  let utxos = [];
  try {
    utxos = await fetchSpendableUtxos(deps.engine, flow.fromAddress);
  } catch (error) {
    if (send !== flow) return;
    // Said in place of "no coins" (iOS CoinControlView.loadError): an outage must never read as
    // an empty address when the coins here are about to be spent.
    flow.coinControlError = userFacingError(error);
  }
  if (send !== flow || flow.step !== "coincontrol") return;
  // In the node's order, as iOS lists them.
  flow.coinControlUtxos = [...utxos];
  // Drop anything that has been spent since the selection was made, rather than carrying a key
  // the build would fail on.
  const live = new Set(flow.coinControlUtxos.map(utxoKey));
  flow.coinControlSelection = flow.coinControlSelection.filter((k) => live.has(k));
  flow.coinControlLoading = false;
  renderSendFlow();
}

/// Confirms the picker. An empty selection means AUTOMATIC, not "spend nothing" - the same
/// nil-means-automatic contract iOS passes back from CoinControlView.
function commitCoinControl() {
  if (!send) return;
  send.manualUtxoKeys = send.coinControlSelection.length ? [...send.coinControlSelection] : null;
  send.step = "review";
  // The fee depends on the input count, and the automatic preview is only meaningful without a
  // manual set, so both have to be recomputed rather than left showing the previous answer.
  afterSendFeeChange();
  renderSendFlow();
}

/** The review's fee Edit (iOS onEditFee): the fee editor, holding the fee shown now. */
function openSendFeeEditor() {
  if (!send || send.building) return;
  send.feeDraft = formatSompiPlain(sendEffectiveFee());
  goSendStep("fee");
}

/** Confirm in the fee editor: the typed total, never under the network's minimum (iOS feeStep). */
function confirmSendFee() {
  if (!send) return;
  const typed = sendFeeDraftSompi();
  if (typed === null) return;
  // As a per-gram rate over the mass the shown fee was priced at: the automatic preview's own (its fee at the rate it was
  // built with), else the reference. The typed total over a one-coin mass was charged once per coin, and every Confirm
  // made it bigger (K bf7867f7, audit 2026-12-07 H1).
  const rate = sendFeeRateOverride();
  const previewMass = !send.manualUtxoKeys && send.preview && rate > 0n ? send.preview.feeSompi / rate : 0n;
  const mass = previewMass > 0n ? previewMass : sendReferenceMass();
  const asked = (typed + mass - 1n) / mass;
  send.customFeeRate = asked > sendBaseFeeRate() ? asked : sendBaseFeeRate();
  send.step = "review";
  afterSendFeeChange();
  renderSendFlow();
}

/** The multisig Review's transaction, made as the step opens and again when the fee speed changes. Nothing is
 *  signed, sent or used up. */
async function buildMultisigReview() {
  const flow = send;
  if (!flow?.multisig || flow.estimatingMax) return;
  const token = ++flow.multisigToken;
  const amount = sendAmountSompi(), address = sendEffectiveAddress(), name = flow.resolvedDomain || null;
  flow.builtMultisig = null;
  flow.error = null;
  flow.building = true;
  renderSendFlow();
  const current = () => send === flow && flow.multisigToken === token && flow.step === "review";
  try {
    const transaction = await flow.multisig.build({ address, amount, rate: sendFeeRateOverride() });
    if (current()) flow.builtMultisig = { transaction, name };
  } catch (error) { if (current()) flow.error = userFacingError(error); }
  if (!current()) return;
  flow.building = false;
  renderSendFlow();
}

/** Past 1 KAS, "Use a High Fee?" (K highFeeQuestion): true to go on. One question at a time per flow. */
async function agreesToFee(flow, feeSompi) {
  if (!(feeSompi > HIGH_FEE_SOMPI)) return true;
  flow.askingHighFee = true;
  try {
    return Boolean(await confirmDialog({ title: "Use a High Fee?", message: "This is much more than the network needs.", confirmLabel: "Use It", cancelLabel: "Cancel" }));
  } finally { flow.askingHighFee = false; }
}

async function sendBuild() {
  if (send?.multisig) {
    const { multisig, builtMultisig } = send, flow = send;
    if (!builtMultisig || send.building || send.askingHighFee) return;
    // past 1 KAS it asks first (K 1c54aa68 MultisigSendView)
    if (!(await agreesToFee(flow, builtMultisig.transaction.fee)) || send !== flow || flow.builtMultisig !== builtMultisig) return;
    const spend = multisig.keep(builtMultisig.transaction, builtMultisig.name);
    closeSendFlow();
    openSign(spend.id);
    return;
  }
  const amountSompi = sendAmountSompi();
  if (!send || send.building || send.askingHighFee || !sendHasValidRecipient() || amountSompi === null) return;
  const flow = send;
  // a fee past 1 KAS asks "Use a High Fee?" before the KasSigner is handed anything to sign (K audit 2026-12-10-2 M1)
  const shownFee = sendEffectiveFee();
  if (!(await agreesToFee(flow, shownFee)) || send !== flow || flow.building) return;
  const agreedFee = shownFee > HIGH_FEE_SOMPI ? shownFee : 0n;
  const toAddress = sendEffectiveAddress();
  flow.building = true;
  flow.error = null;
  renderSendFlow();
  // A quantum source's change goes to a fresh quantum address of the account: this spend makes the
  // source's key public, and the build refuses change back to it. A rebuild hands the earlier pick
  // back and chooses again; a quantum compound's destination was reserved when it opened and stays
  // (K 961fc05a buildTransaction).
  const quantum = quantumRecordFor(flow.fromAddress);
  const pickChange = flow.isQuantumSource && !flow.isCompound;
  let changeAddress = null;
  try {
    if (pickChange) {
      releaseQuantumChange(flow.reservedChange);
      flow.reservedChange = null;
      changeAddress = await freshQuantumChangeAddress(flow.fromAddress);
      if (send !== flow) { releaseQuantumChange(changeAddress); return; }
      flow.reservedChange = changeAddress;
    }
    // Real coin control (compound's fixed set) wins; else a fresh automatic preview's
    // exact set passes through so the shown fee and the built fee are the same number.
    const unsigned = await buildUnsignedTransaction({
      engine: deps.engine,
      fromAddress: flow.fromAddress,
      toAddress,
      amountSompi,
      feeRateOverride: sendFeeRateOverride(),
      manualUtxoKeys: flow.manualUtxoKeys ?? flow.preview?.utxoKeys ?? null,
      // the preview's keys, not a coin-control pick: re-chosen if they miss the coin to lead with
      previewed: !flow.manualUtxoKeys && Boolean(flow.preview?.utxoKeys),
      changeAddress,
      quantumUnitIndex: flow.isQuantumSource ? (quantum?.record?.unitIndex ?? null) : null,
      quantumUnitChain: quantum?.record?.chain ?? QUANTUM_CHAIN_RECEIVE,
    });
    if (send !== flow) { if (pickChange) releaseQuantumChange(changeAddress); return; }
    // No change after all (a Max send): the address isn't taken.
    if (pickChange && changeAddress && !unsigned.changeAddress) {
      releaseQuantumChange(changeAddress);
      flow.reservedChange = null;
    }
    // a Compound moves nothing out of the account (a quantum one to a new address of it): its coins
    // don't steer the next pick after an unknown outcome (K 46bde0ad movesMoneyOut, L3)
    if (flow.isCompound) unsigned.movesMoneyOut = false;
    // the Review's fee is an estimate: a built one past 1 KAS larger than the one said yes to asks before the KasSigner sees it
    // (K audit 2026-12-21 M1)
    if (unsigned.feeSompi > HIGH_FEE_SOMPI && unsigned.feeSompi > agreedFee) {
      flow.building = false;
      renderSendFlow();
      if (!(await agreesToFee(flow, unsigned.feeSompi)) || send !== flow) return;
      if (flow.building || flow.step !== "review") return;
    }
    flow.unsigned = unsigned;
    flow.frames = chunkQrFrames(unsignedToKsptBytes(unsigned));
    flow.frameIndex = 0;
    flow.playing = true;
    // what the transaction really sends (KaPay 5848fb0): a Max or a fee folded into the amount can
    // make it differ from what was typed, and the review and receipt show this one
    const builtOut = unsigned?.outputs?.[0]?.valueSompi;
    flow.builtAmountSompi = builtOut != null ? BigInt(builtOut) : amountSompi;
    flow.builtRecipient = { address: toAddress, name: flow.resolvedDomain || null };
    flow.decoded = null;
    flow.building = false;
    flow.step = "qr";
    renderSendFlow();
    startSendFrameTimer();
  } catch (error) {
    // A build that fails goes to the failed screen with Try Again (iOS buildTransaction).
    if (pickChange) {
      releaseQuantumChange(changeAddress);
      if (send === flow) flow.reservedChange = null;
    }
    if (send !== flow) return;
    flow.building = false;
    flow.step = "failed";
    flow.error = error.message;
    renderSendFlow();
  }
}

// --- Animated QR display (iOS AnimatedQRDisplayView: 2.5s auto-advance, matching
// KasSee's own displayKsptQr — a scanning camera needs real time per frame) --------

function startSendFrameTimer() {
  stopSendFrameTimer();
  if (!send || send.frames.length <= 1) { drawSendFrame(); return; }
  drawSendFrame();
  sendFrameTimer = window.setInterval(() => {
    if (!send || send.step !== "qr" || !send.playing) return;
    send.frameIndex = (send.frameIndex + 1) % send.frames.length;
    drawSendFrame();
  }, 2500);
}

function stopSendFrameTimer() {
  if (sendFrameTimer) { clearInterval(sendFrameTimer); sendFrameTimer = null; }
}

async function drawSendFrame() {
  if (!send || send.step !== "qr") return;
  const canvas = modalsEl?.querySelector("[data-cold-send-qr-canvas]");
  if (!canvas) return;
  const frame = send.frames[send.frameIndex];
  if (!frame) return;
  try {
    // Error correction "L", version 1-6 only (iOS ByteModeQRCode) - what KasSigner reads.
    await drawKasSignerFrame(canvas, frame);
  } catch (error) {
    deps.appendEngineLog?.(`KSPT QR failed: ${error.message}`);
  }
  canvas.style.width = "280px";
  canvas.style.height = "280px";
  modalsEl.querySelectorAll("[data-cold-send-frame-dot]").forEach((dot, i) => {
    dot.classList.toggle("active", i === send.frameIndex);
  });
  const counter = modalsEl.querySelector("[data-cold-send-frame-counter]");
  if (counter) counter.textContent = `Frame ${send.frameIndex + 1} / ${send.frames.length}`;
  const playBtn = modalsEl.querySelector("[data-cold-send-frame-play]");
  if (playBtn) playBtn.textContent = send.playing ? "⏸" : "▶";
}

/** Back on the QR (the scanner closed, or Back from the signed screen), its frames running again. */
function returnToSendQr() {
  if (!send?.unsigned) return;
  stopSendScan();
  send.cameraDenied = false;
  send.decoded = null;
  send.step = "qr";
  renderSendFlow();
  startSendFrameTimer();
}

// --- Signed-response scanning: webcam + jsQR (BarcodeDetector only returns strings,
// which corrupts the binary signature bytes — jsQR's binaryData preserves them) -----

async function startSendScan() {
  if (!send) return;
  stopSendFrameTimer();
  send.step = "scanning";
  send.scanProgress = null;
  send.cameraDenied = false;
  renderSendFlow();
  const video = modalsEl.querySelector("[data-cold-send-scan-video]");
  if (!video) return;
  try {
    sendScanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  } catch {
    if (!send || send.step !== "scanning") return;
    send.cameraDenied = true;
    renderSendFlow();
    return;
  }
  // Closed (or back on the QR) while the camera was being asked for: let it go at once.
  if (!send || send.step !== "scanning" || !video.isConnected) { stopSendScan(); return; }
  video.srcObject = sendScanStream;
  sendScanRunning = true;

  const accumulator = new QrFrameAccumulator(looksLikeKspt);
  const grab = document.createElement("canvas");
  const ctx = grab.getContext("2d", { willReadFrequently: true });

  const tick = () => {
    if (!sendScanRunning || !send || send.step !== "scanning") return;
    if (video.readyState >= 2 && video.videoWidth > 0) {
      grab.width = video.videoWidth;
      grab.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      const image = ctx.getImageData(0, 0, grab.width, grab.height);
      const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
      if (code?.binaryData?.length) {
        const complete = accumulator.addFrame(new Uint8Array(code.binaryData));
        const progress = accumulator.progress;
        if (progress && (send.scanProgress?.received !== progress.received || send.scanProgress?.total !== progress.total)) {
          send.scanProgress = { ...progress, indices: accumulator.receivedFrameIndices };
          renderSendScanProgress();
        } else if (!progress && send.scanProgress) {
          // A v1.1 set that failed its digest check starts over: the count goes back to the
          // prompt and fills again (K 961fc05a MultiFrameQRScannerView).
          send.scanProgress = null;
          renderSendScanProgress();
        }
        if (complete) {
          stopSendScan();
          handleSignedResponse(complete);
          return;
        }
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function stopSendScan() {
  sendScanRunning = false;
  sendScanStream?.getTracks().forEach((track) => track.stop());
  sendScanStream = null;
}

/** The signed transaction scanned back (iOS handleScannedSignedResponse): decoded, then the signed
 *  screen with swipe up to send. Nothing goes out until the swipe. */
function handleSignedResponse(bytes) {
  if (!send) return;
  let decoded;
  try {
    decoded = decodeKspt(bytes);
    // The unsigned QR scanned back is not "Signed by KasSigner".
    if (!decoded.signed) throw new Error("The scanned transaction isn't signed.");
  } catch (error) {
    send.step = "failed";
    send.error = error.message;
    renderSendFlow();
    return;
  }
  send.decoded = decoded;
  send.broadcastError = null;
  send.broadcasting = false;
  send.sent = false;
  send.txId = null;
  sendSwipe?.reset();
  send.step = "signed";
  renderSendFlow();
}

/** The swipe let go (iOS broadcast): the signed transaction goes out - checked against what was
 *  sent for signing first. A failure leaves it signed: Try Again sends the same one again. */
async function sendBroadcast() {
  const flow = send;
  if (!flow?.decoded || !flow.unsigned || flow.broadcasting || flow.sent) return;
  flow.broadcasting = true;
  flow.broadcastError = null;
  sendSwipe?.setBusy(true);
  // the account this send started on: its marks go there even if the account changed while the
  // broadcast was out (K 5d9bb760 markQuantumAddressSpent(_:owner:), audit 2026-12-01 L3)
  const owner = deps.engine?.address || undefined;
  try {
    const txId = await broadcastSigned({ engine: deps.engine, unsigned: flow.unsigned, decoded: flow.decoded });
    if (flow.unsigned.isQuantumSource) {
      // The quantum address that took the change (or the compound) is used from now on, whatever
      // the history API says until it indexes the transaction; it stays reserved for the session.
      // The source's key is on chain now: its shield is slashed and it is never change again.
      markQuantumAddress("used", flow.isCompound ? flow.reservedChange : flow.unsigned.changeAddress, owner);
      markQuantumAddress("spent", flow.fromAddress, owner);
      // the open screen's tag only while it still shows that account
      if ((deps.engine?.address || undefined) === owner) detailQuantumSpent.add(String(flow.fromAddress).toLowerCase());
    }
    flow.sent = true;
    if (send !== flow) return;
    flow.txId = txId;
    flow.broadcasting = false;
    sendSwipe?.setSent({
      txid: txId,
      amountSompi: flow.isCompound ? null : flow.builtAmountSompi,
      recipient: flow.isCompound ? null : sendBuiltRecipientText(),
      explorerUrl: txId ? deps.explorerTxUrl(txId) : null,
    });
    sendSwipe?.setBusy(false);
    sendSwipe?.setEnabled(false);
  } catch (error) {
    if (send !== flow) return;
    flow.broadcasting = false;
    flow.broadcastError = error?.message || String(error || "");
    sendSwipe?.setBusy(false);
  }
}

/** Who the built transaction pays: the name it resolved from, else the address. */
function sendBuiltRecipientText() {
  return send?.builtRecipient?.name || send?.builtRecipient?.address || null;
}

// --- Send flow rendering ----------------------------------------------------

// The shared recipient card's status line (send-kaspa-components, iOS SendRecipientCard).
function sendRecipientStatusHtml() {
  return recipientStatusHtml({
    input: send.toInput,
    resolving: send.resolvingName,
    error: send.nameError,
    resolvedAddress: send.resolvedAddress,
    resolvedName: send.resolvedDomain,
    valid: send.validAddress,
    // the card (sendRecipientCardHtml) shows the name and address: no "Resolved: …" again (K 01f71184)
    cardShown: Boolean(deps.addressCardHtml),
  });
}

/** Who the address resolves to (iOS ac0ef19): the create-chat card, in the recipient card. */
function sendRecipientCardHtml() {
  const trimmed = send.toInput.trim();
  if (!trimmed || send.resolvingName || send.nameError) return "";
  const address = send.resolvedAddress || (send.validAddress ? trimmed : null);
  if (!address) return "";
  return deps.addressCardHtml?.(address, { domain: send.resolvedDomain, onLoaded: () => renderSendStatusOnly() }) || "";
}

/** The other unit's code while there's nothing to convert (iOS KaspaAmountEntry). */
function sendConversionLabel() {
  return sendConversionText() || (send.amountUnit === "fiat" ? KAS_UNIT : (deps.currencyCode?.() || "USD"));
}

/** In-place update of the amount entry's switch ("≈ …") and size — runs on every keystroke, so
 *  no full re-render (that would drop the input's focus/caret). */
function updateSendConversionHint() {
  if (!send) return;
  const toggle = modalsEl?.querySelector("[data-cold-send-unit]");
  if (toggle) toggle.hidden = !(send.price > 0);
  const hint = modalsEl?.querySelector("[data-cold-send-conversion]");
  if (hint) hint.textContent = sendConversionLabel();
  layoutAmountEntry(modalsEl?.querySelector("[data-cold-send-amount]"), modalsEl?.querySelector("[data-cold-send-unit-code]"));
}

const MAX_FAILED_TEXT = "Couldn't work out the most you can send. Check your connection and try again.";
/** Under the amount: more than the address holds, else what it holds (iOS footnote). */
function paintSendAmountNote() {
  const note = modalsEl?.querySelector("[data-cold-send-amount-note]");
  if (!note || !send) return;
  const exceeds = sendExceedsBalance();
  note.textContent = send.maxFailed ? MAX_FAILED_TEXT : exceeds
    ? "This is more than the address you're sending from holds."
    : `Available: ${fmtKasBig(send.availableSompi)} ${KAS_UNIT}`;
  note.classList.toggle("error", exceeds || send.maxFailed);
}

function paintSendContinue() {
  const button = modalsEl?.querySelector("[data-cold-send-body] [data-cold-send-continue]");
  if (button && send) button.disabled = !sendCanContinue(send.step);
}

/** The fee editor's number and what it says under it (iOS SendFeeEditorScreen): the network's
 *  minimum, and a warning past ten times it. */
function paintSendFeeEditor() {
  if (!send || send.step !== "fee") return;
  paintKeypadAmount(modalsEl?.querySelector("[data-cold-send-fee-amount]"), send.feeDraft, KAS_UNIT);
  const note = modalsEl?.querySelector("[data-cold-send-fee-note]");
  if (note) {
    const typed = sendFeeDraftSompi();
    const minimum = sendDefaultFee();
    const high = typed !== null && minimum > 0n && typed > minimum * 10n;
    const minimumText = `The network needs at least ${formatSompiPlain(minimum)} ${KAS_UNIT}. A lower fee is raised to that.`;
    note.textContent = high ? `This is much more than the network needs. ${minimumText}` : minimumText;
    note.classList.toggle("warn", high);
  }
  paintSendContinue();
}

function renderSendStatusOnly() {
  if (!send) return;
  const holder = modalsEl?.querySelector("[data-cold-send-status]");
  if (holder) holder.innerHTML = sendRecipientStatusHtml();
  const cardHost = modalsEl?.querySelector("[data-cold-send-resolution]");
  if (cardHost) cardHost.innerHTML = sendRecipientCardHtml();
  // The saved contact name for what the recipient resolved to (iOS 00767a4).
  if (!send.isCompound) refreshRecipientAddressBook(modalsEl, "cold-send", send.resolvedAddress || send.toInput.trim());
  const maxBtn = modalsEl?.querySelector("[data-cold-send-max]");
  if (maxBtn && !send.estimatingMax) maxBtn.disabled = !(send.validAddress || send.resolvedAddress);
  updateSendConversionHint();
  paintSendAmountNote();
  paintSendContinue();
  scheduleSendPreview();
}

function renderSendScanProgress() {
  const el = modalsEl?.querySelector("[data-cold-send-scan-progress]");
  if (!el || !send) return;
  // iOS MultiFrameQRScannerView: one line until a frame lands, then the dots and "R / T frames".
  if (!send.scanProgress?.total) { el.innerHTML = `<p class="cold-send-scan-hint">Point camera at the KasSigner screen</p>`; return; }
  const { received, total, indices } = send.scanProgress;
  el.innerHTML = `<span class="cold-send-scan-dots">${Array.from({ length: total }, (_, i) =>
      `<span class="${indices?.has(i) ? "got" : ""}"></span>`).join("")}</span>
    <p class="cold-send-scan-count">${received} / ${total} frames</p>`;
}

/**
 * One step screen in send-steps.js's markup (iOS SendStepScreen): the header (Back, the title and
 * Cancel; a first step only the title), the body, and the bar - Continue, beside Cancel on a first
 * step. `cancelAttr` is the bottom Cancel's action (closing the send unless a step says otherwise);
 * `continueTitle: null` leaves Continue out.
 */
function sendStepScreenHtml({ step, title, bodyHtml, className = "", continueTitle = "Continue", cancelAttr = "data-cold-send-close", cancelTitle = "Cancel" }) {
  const back = sendBackTarget(step) != null;
  const esc = deps.escapeHtml;
  return `
    <section class="ss-step${back ? "" : " ss-first"}${className ? ` ${className}` : ""}" data-cold-send-step="${esc(step)}">
      <header class="ss-head">
        ${back ? `<button type="button" class="ss-back" data-cold-send-back aria-label="Back">${STEP_BACK_ICON}</button>` : ""}
        <h2 class="ss-title">${esc(title)}</h2>
        ${back ? `<button type="button" class="ss-cancel" data-cold-send-close>Cancel</button>` : ""}
      </header>
      <div class="ss-body">${bodyHtml}</div>
      <div class="ss-bar">
        ${back ? "" : `<button type="button" class="ss-bar-cancel" ${cancelAttr}>${esc(cancelTitle)}</button>`}
        ${continueTitle == null ? "" : `<button type="button" class="ss-continue" data-cold-send-continue ${sendCanContinue(step) ? "" : "disabled"}>${esc(continueTitle)}</button>`}
      </div>
    </section>`;
}

/** "You're sending" / "Consolidating" over the big amount (iOS review). */
function sendReviewAmountHtml(amountSompi) {
  const eyebrow = `<span class="ss-review-eyebrow">${send.isCompound ? "Consolidating" : "You're sending"}</span>`;
  if (amountSompi == null) return `<div class="ss-review-amount">${eyebrow}<span class="sk-spinner" aria-hidden="true"></span></div>`;
  return `<div class="ss-review-amount">${eyebrow}<strong class="ss-review-big">${deps.escapeHtml(`${formatSompiPlain(amountSompi)} ${KAS_UNIT}`)}</strong></div>`;
}

/// The Review's To and From (K 46bde0ad SendReviewParty, owner 2026-12-01): the picture, the name and
/// the full address, both sides alike; a compound into itself keeps its one line.
function sendReviewPartyRowHtml(options) {
  if (typeof deps.reviewPartyHtml === "function") return deps.reviewPartyHtml(options);
  return reviewRowHtml(options.label, reviewAddressHtml({ name: options.name || options.fallbackName || null, address: options.address || "" }));
}
function sendToRowHtml(recipient) {
  if (send.isCompound && !send.isQuantumSource) return reviewRowHtml("To", sendToRowValueHtml(recipient));
  if (send.isCompound && !recipient?.address) return reviewRowHtml("To", sendToRowValueHtml(recipient));
  const name = recipient?.name || (send.isQuantumSource && quantumRecordFor(recipient?.address) ? quantumDisplayLabel(recipient.address) : null);
  return sendReviewPartyRowHtml({ label: "To", address: recipient?.address || "", name, isRecipient: true });
}
function sendFromRowHtml() {
  return sendReviewPartyRowHtml({ label: "From", address: send.fromAddress || "", fallbackName: "Cold Storage" });
}

function sendToRowValueHtml(recipient) {
  // A quantum address compounds into a fresh quantum address of the account, named (K 961fc05a).
  if (send.isCompound && !send.isQuantumSource) return deps.escapeHtml("This address (consolidating)");
  if (send.isCompound && !recipient?.address) return '<span class="sk-spinner" aria-hidden="true"></span>';
  const name = recipient?.name || (send.isQuantumSource && quantumRecordFor(recipient?.address) ? quantumDisplayLabel(recipient.address) : null);
  return reviewAddressHtml({ name, address: recipient?.address || "" });
}

/// What is different about a send from a quantum-resistant address (K 961fc05a quantumSendNote): the
/// unit must know KCC-3, every coin goes (this spend puts the address's key on chain), and where the
/// change goes - named here, since KasSigner marks it as change only for its change addresses #0-4.
function sendQuantumNoteHtml(unsigned) {
  const esc = deps.escapeHtml;
  // A quantum compound's only output is the fresh address it moves to.
  const ownOutput = send.isCompound ? send.reservedChange : unsigned.changeAddress;
  const found = ownOutput ? quantumRecordFor(ownOutput) : null;
  const marked = unitMarksAsChange(found?.record);
  return `
    <div class="sk-card cold-quantum-note">
      <p class="cold-quantum-note-line">${SHIELD_ICON}<span>Needs KasSigner v1.1 or later, which signs quantum-resistant (KCC-3) addresses.</span></p>
      ${unsigned.coinsLeftBehind > 0
        ? `<p class="cold-quantum-note-line warn">${WARNING_ICON}<span>This address holds more coins than one transaction can spend: ${unsigned.coinsLeftBehind} stay behind the key this send puts on chain. Send them on in another transaction right after.</span></p>`
        : ""}
      ${ownOutput
        ? `<div class="cold-quantum-note-line"><span class="cold-quantum-note-turn" aria-hidden="true">↩</span><span>
             ${send.isCompound ? "The coins move to your quantum address:" : "The change goes to your quantum address:"}
             <strong class="cold-quantum-note-name">${esc(quantumDisplayLabel(ownOutput))}</strong>
             <code class="cold-quantum-note-address">${esc(`${ownOutput.slice(0, 14)}...${ownOutput.slice(-8)}`)}</code>
             ${marked
               ? "<span>KasSigner shows this output as change.</span>"
               : '<span class="cold-quantum-note-warn">KasSigner will show this output as an ordinary payment, not as change: check it is this address before you sign.</span>'}
           </span></div>`
        : ""}
    </div>
    ${Number.isInteger(unsigned.quantumUnitIndex)
      // The request names the address's number on the unit. A wrong one (or the wrong chain) makes
      // the unit refuse it; this shows the same transaction again with no number, and the unit
      // searches its quantum addresses itself.
      ? `<button type="button" class="secondary-button cold-quantum-no-number" data-cold-send-no-number>Sign Without the Address Number</button>
         <p class="sk-caption cold-send-center">If KasSigner refuses this request, the address number may be wrong. Without it, the unit looks for the address itself. Edit Address Number puts it right for next time.</p>`
      : ""}`;
}

/** To, From, the fee and the total, as built (iOS summaryCard). */
function sendSummaryCardHtml() {
  const fee = BigInt(send.unsigned?.feeSompi ?? 0);
  const amount = send.builtAmountSompi;
  return `
    <div class="sk-card ss-review-card">
      ${sendToRowHtml(send.builtRecipient)}
      ${sendFromRowHtml()}
      ${reviewRowHtml("Network Fee", deps.escapeHtml(`${formatSompiPlain(fee)} ${KAS_UNIT}`))}
      ${amount != null ? reviewRowHtml("Total", `<strong>${deps.escapeHtml(`${formatSompiPlain(amount + fee)} ${KAS_UNIT}`)}</strong>`) : ""}
    </div>`;
}

function sendStepHtml() {
  const esc = deps.escapeHtml;
  const title = sendScreenTitle();
  switch (send.step) {
    case "to":
      return sendStepScreenHtml({
        step: "to", title,
        bodyHtml: `
          ${stepQuestionHtml("Who are you sending to?")}
          ${recipientCardHtml({
            prefix: "cold-send",
            value: send.toInput,
            lockedAddress: send.isCompound ? send.fromAddress : null,
            valid: Boolean(send.toInput.trim()) && sendHasValidRecipient(),
            statusHtml: send.isCompound ? "" : sendRecipientStatusHtml(),
            cardHtml: send.isCompound ? "" : sendRecipientCardHtml(),
            savedNameAddress: send.resolvedAddress || send.toInput.trim(),
          })}`,
      });

    case "amount": {
      const unitCode = deps.currencyCode?.() || "USD";
      return sendStepScreenHtml({
        step: "amount", title, className: "ss-amount-step", continueTitle: "Review",
        bodyHtml: `
          <div class="ss-chips">
            ${stepChipHtml({ label: "To", value: send.resolvedDomain || sendEffectiveAddress(), isAddress: !send.resolvedDomain })}
            ${stepChipHtml({ label: "From", value: send.multisig?.label || "Cold Storage" })}
          </div>
          <div class="ss-keypad-stage">
            ${amountEntryHtml({
              prefix: "cold-send",
              value: send.amountText,
              unitText: send.amountUnit === "kas" ? KAS_UNIT : unitCode,
              conversionText: sendConversionLabel(),
              showToggle: send.price > 0,
              maxDisabled: !(send.validAddress || send.resolvedAddress),
              maxBusy: send.estimatingMax,
              ariaLabel: send.amountUnit === "kas" ? `Amount (${KAS_UNIT})` : `Amount (${unitCode})`,
            })}
            <p class="ss-footnote" data-cold-send-amount-note></p>
          </div>
          <div data-cold-send-keypad-slot></div>`,
      });
    }

    case "review": {
      if (send.multisig) {
        const made = send.builtMultisig;
        return sendStepScreenHtml({
          step: "review", title: "Review", continueTitle: send.building ? "Building the transaction…" : "Sign with KasSigner",
          bodyHtml: `
            <div class="ss-review-stack">
              ${made ? multisigSummaryHtml(made.transaction, { walletLabel: send.multisig.label, recipientName: made.name }) + multisigReplacesNoteHtml(made.transaction, send.multisig.id) : send.error ? "" : '<div class="msig-building"><span class="sk-spinner" aria-hidden="true"></span></div>'}
              ${send.error ? `<p class="field-error sk-error">${esc(send.error)}</p>` : ""}
              ${feeSpeedsHtml({ prefix: "cold-send", tier: send.feeTier })}
            </div>`,
        });
      }
      const amount = sendAmountSompi();
      const fee = sendEffectiveFee();
      const total = amount != null
        ? `<strong>${esc(`~${formatSompiPlain(amount + fee)} ${KAS_UNIT}`)}</strong>`
        : '<span class="ss-review-address">—</span>';
      return sendStepScreenHtml({
        step: "review",
        title: send.isCompound ? "Compound UTXOs" : "Review",
        // A tap, not a swipe: this only builds the transaction for KasSigner to sign.
        continueTitle: send.building ? "Building the transaction…" : "Build Unsigned Transaction",
        bodyHtml: `
          <div class="ss-review-stack">
            ${sendReviewAmountHtml(amount)}
            <div class="sk-card ss-review-card">
              ${sendToRowHtml({ name: send.resolvedDomain, address: sendEffectiveAddress() })}
              ${sendFromRowHtml()}
              ${reviewRowHtml("Total", total)}
            </div>
            ${send.isCompound ? `<p class="sk-caption cold-send-center">${send.isQuantumSource
              ? "Moves all of this address's coins into one, at an unused quantum-resistant address of this account: this transaction puts this address's key on chain."
              : send.compoundHasMore
              ? `This address has more than ${KSPT_MAX_INPUTS} UTXOs. KasSigner can sign at most ${KSPT_MAX_INPUTS} inputs per transaction, so this merges the largest ${KSPT_MAX_INPUTS} into one. Run Compound again afterward to keep combining the rest.`
              : "Merges all of this address's UTXOs into a single one, so future sends need fewer inputs."}</p>` : ""}
            ${feeControlsHtml({
              prefix: "cold-send",
              feeText: `~${formatSompiPlain(fee)} ${KAS_UNIT}`,
              tier: send.customFeeRate !== null ? null : send.feeTier,
              // Compound manages its own input set (the largest KasSigner can sign at once). A
              // quantum source spends every coin (none may stay behind its revealed key), so there
              // is nothing to pick there either (K 961fc05a).
              showCoinControl: !send.isCompound && !send.isQuantumSource,
              coinSummary: coinControlSummaryText(send.manualUtxoKeys?.length || 0),
              editPill: true, short: true,
            })}
            ${send.error ? `<p class="field-error sk-error">${esc(send.error)}</p>` : ""}
          </div>`,
      });
    }

    case "fee":
      // iOS SendFeeEditorScreen (send-steps.js createFeeEditorStep): Cancel goes back to the review.
      return sendStepScreenHtml({
        step: "fee", title: "Network Fee", className: "ss-fee-step", continueTitle: "Confirm",
        cancelAttr: "data-cold-send-fee-cancel",
        bodyHtml: `
          <h3 class="ss-question ss-center">Set your network fee</h3>
          <div class="ss-keypad-stage">
            ${keypadAmountTextHtml({ typed: send.feeDraft, unit: KAS_UNIT, attr: "cold-send-fee-amount" })}
            <p class="ss-footnote" data-cold-send-fee-note>&nbsp;</p>
          </div>
          <div data-cold-send-keypad-slot></div>`,
      });

    case "coincontrol": {
      const labels = coldUtxoLabels(send.fromAddress);
      const selected = new Set(send.coinControlSelection);
      const utxos = send.coinControlUtxos || [];
      const selectedTotal = utxos
        .filter((u) => selected.has(utxoKey(u)))
        .reduce((sum, u) => sum + BigInt(u.amountSompi), 0n);
      return sendStepScreenHtml({
        step: "coincontrol", title: "UTXO Selection", className: "cold-send-coin-step",
        continueTitle: selected.size ? "Confirm Selection" : "Use Automatic Selection",
        // Cancel leaves the existing selection alone - a way out of the picker, not a reset.
        cancelAttr: "data-cold-coincontrol-cancel",
        bodyHtml: send.coinControlLoading
          ? COLD_LIST_SPINNER
          : utxos.length === 0
            ? (send.coinControlError
              ? utxoLoadFailureHtml(send.coinControlError, "data-cold-coincontrol-retry")
              : `<p class="field-hint">No UTXOs found at this address.</p>`)
            : `
          <div class="cold-coincontrol-actions">
            <button type="button" class="cold-inline-link" data-cold-coincontrol-all>Select All</button>
            <button type="button" class="cold-inline-link" data-cold-coincontrol-none>Automatic (Clear Selection)</button>
          </div>
          <div class="cold-coincontrol-list">
            ${utxos.map((utxo) => {
              const key = utxoKey(utxo);
              const isOn = selected.has(key);
              const label = labels[key];
              return `
              <button type="button" class="cold-coincontrol-row${isOn ? " selected" : ""}" data-cold-coincontrol-toggle="${esc(key)}">
                <span class="cold-coincontrol-check" aria-hidden="true">${isOn ? CHECK_ICON : CIRCLE_ICON}</span>
                <span class="cold-coincontrol-copy">
                  ${label ? `<span class="cold-coincontrol-label">${esc(label)}</span>` : ""}
                  <span class="cold-coincontrol-amount">${fmtKasExact(utxo.amountSompi)} ${KAS_UNIT}</span>
                  <span class="cold-coincontrol-outpoint">${esc(String(utxo.transactionId).slice(0, 10))}...:${utxo.index}</span>
                </span>
              </button>`;
            }).join("")}
          </div>
          ${selected.size ? `<p class="field-hint cold-coincontrol-total">Selected: ${fmtKasExact(selectedTotal)} ${KAS_UNIT} (${selected.size} UTXO${selected.size === 1 ? "" : "s"})</p>` : ""}`,
      });
    }

    case "qr":
      // Sign with KasSigner (iOS qrStep): the animated QR on its own white card (a camera needs
      // the contrast in dark mode too), its frame controls, what KasSigner will show, the summary.
      return sendStepScreenHtml({
        step: "qr", title: "Sign with KasSigner", className: "cold-send-qr-step", continueTitle: "Scan Signed Transaction",
        bodyHtml: `
          ${stepQuestionHtml("Scan this on your KasSigner")}
          <div class="cold-send-qr-panel">
            <div class="cold-qr-frame"><canvas width="480" height="480" data-cold-send-qr-canvas></canvas></div>
            ${send.frames.length > 1 ? `
              <div class="cold-send-frame-dots">${send.frames.map((_, i) =>
                `<span data-cold-send-frame-dot class="${i === send.frameIndex ? "active" : ""}"></span>`).join("")}</div>
              <div class="cold-send-frame-controls">
                <button type="button" data-cold-send-frame-prev aria-label="Previous frame">⏮</button>
                <button type="button" data-cold-send-frame-play aria-label="Play/pause">${send.playing ? "⏸" : "▶"}</button>
                <button type="button" data-cold-send-frame-next aria-label="Next frame">⏭</button>
              </div>
              <p class="cold-send-frame-counter" data-cold-send-frame-counter>Frame ${send.frameIndex + 1} / ${send.frames.length}</p>` : ""}
          </div>
          <p class="cold-send-footnote">KasSigner shows what it is signing. Check it matches, sign, then scan the signed transaction it shows.</p>
          ${sendSummaryCardHtml()}
          ${send.unsigned?.isQuantumSource ? sendQuantumNoteHtml(send.unsigned) : ""}`,
      });

    case "scanning":
      // iOS MultiFrameQRScannerView, over the QR: its Cancel goes back to the QR. Without a camera
      // it says so here, as iOS does, rather than dropping back with a toast.
      return sendStepScreenHtml({
        step: "scanning", title: "Scan Signed Transaction", className: "cold-send-scan-step", continueTitle: null,
        cancelAttr: "data-cold-send-cancel-scan",
        bodyHtml: send.cameraDenied
          ? `
          <div class="cold-send-camera-denied">
            <span class="cold-send-camera-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.1l1.3-2h6.2l1.3 2h2.1A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5Z"/><circle cx="12" cy="12.8" r="3.4"/></svg></span>
            <p class="cold-send-result-title">Camera Access Required</p>
            <p class="field-hint cold-send-fail-message">Please enable camera access in Settings to scan the signed transaction.</p>
          </div>`
          : `
          <div class="cold-send-scan-wrap">
            <div class="cold-send-scan-frame">
              <video data-cold-send-scan-video autoplay playsinline muted></video>
              <div class="cold-scan-target" aria-hidden="true">
                <span></span><span></span><span></span><span></span>
              </div>
            </div>
            <div class="cold-send-scan-progress" data-cold-send-scan-progress></div>
          </div>`,
      });

    case "failed":
    default:
      // Building failed, the compound inputs couldn't be read, or the scan wasn't a signed
      // transaction (iOS failedView): what went wrong, and Try Again back on the review as it was.
      return sendStepScreenHtml({
        step: "failed", title, className: "cold-send-failed-step", continueTitle: "Try Again",
        bodyHtml: `
          <div class="cold-send-failed">
            <div class="cold-send-result-icon bad">✕</div>
            <p class="cold-send-result-title">Something Went Wrong</p>
            <p class="field-hint cold-send-fail-message">${esc(send.error || "")}</p>
          </div>`,
      });
  }
}

/** The signed screen's content (iOS signedStep): the badge, the amount and the summary. Its
 *  header, bar and the sending screen are the swipe-up's own. */
function renderSendSigned() {
  const body = modalsEl?.querySelector("[data-cold-send-signed-body]");
  if (!body || !send) return;
  body.innerHTML = `
    <div class="cold-send-signed-badge">${SEAL_ICON}<span>Signed by KasSigner</span></div>
    ${sendReviewAmountHtml(send.builtAmountSompi)}
    ${sendSummaryCardHtml()}
    <p class="cold-send-footnote">Nothing can change now: this is the transaction KasSigner signed.</p>`;
  sendSwipe?.setScreenTitle(sendScreenTitle());
  sendSwipe?.setBarTitle(send.isCompound ? "Swipe up to Consolidate" : "Swipe up to Send");
  sendSwipe?.setBack(() => returnToSendQr());
  sendSwipe?.setEnabled(Boolean(send.decoded) && !send.broadcasting && !send.sent);
}

/** Slides a screen in from the side it comes from (iOS move(edge:) transitions). */
function slideSendScreenIn(el, from) {
  if (!el || !from) return;
  el.classList.remove("cold-send-in-right", "cold-send-in-left");
  void el.offsetWidth;
  el.classList.add(`cold-send-in-${from}`);
  el.addEventListener("animationend", () => el.classList.remove(`cold-send-in-${from}`), { once: true });
}

function renderSendFlow() {
  const layer = modalsEl?.querySelector("[data-cold-send-body]");
  const signedCard = modalsEl?.querySelector("[data-cold-send-signed]");
  if (!layer || !send) return;
  const previous = sendShownStep;
  const fresh = previous !== send.step;
  sendShownStep = send.step;
  const from = previous && fresh
    ? (SEND_STEP_ORDER.indexOf(send.step) >= SEND_STEP_ORDER.indexOf(previous) ? "right" : "left")
    : null;

  if (send.step === "signed") {
    layer.hidden = true;
    if (signedCard) {
      signedCard.hidden = false;
      renderSendSigned();
      slideSendScreenIn(signedCard, from);
    }
    return;
  }
  if (signedCard) signedCard.hidden = true;
  layer.hidden = false;
  // The same step drawn again (a coin ticked, Max worked out) keeps where it was scrolled to.
  const scrolled = fresh ? 0 : (layer.querySelector(".ss-body")?.scrollTop || 0);
  layer.innerHTML = sendStepHtml();
  if (scrolled) { const body = layer.querySelector(".ss-body"); if (body) body.scrollTop = scrolled; }
  slideSendScreenIn(layer.querySelector(".ss-step"), from);

  // The Amount and fee editor share one keypad, wired once (send-steps.js wireKeypad).
  const slot = layer.querySelector("[data-cold-send-keypad-slot]");
  if (slot && sendKeypadEl) slot.replaceWith(sendKeypadEl);

  if (send.step === "to") {
    if (fresh) layer.querySelector("[data-cold-send-recipient]")?.focus({ preventScroll: true });
  } else if (send.step === "amount") {
    // The keypad stands in for a phone's keyboard, which would cover the screen; a desktop's
    // keyboard still types into the field (or into the keypad while nothing has focus).
    const input = layer.querySelector("[data-cold-send-amount]");
    if (input && window.matchMedia?.("(pointer: coarse)").matches) {
      input.readOnly = true;
      input.inputMode = "none";
    }
    updateSendConversionHint();
    paintSendAmountNote();
  } else if (send.step === "fee") {
    paintSendFeeEditor();
  } else if (send.step === "qr") {
    drawSendFrame();
  } else if (send.step === "scanning") {
    renderSendScanProgress();
  }
  paintSendContinue();
}

/** A keypad press, on the Amount or the fee editor (iOS KaspaKeypad). False: nothing changed. */
function handleSendKeypadKey(key) {
  if (!send) return false;
  if (send.step === "amount") {
    if (send.estimatingMax) return false;
    // Digits and one point: 8 decimals for KAS, 2 for a currency (8 for BTC) - the shared rule.
    const decimals = send.amountUnit === "fiat" && (deps.currencyCode?.() || "") !== "BTC" ? 2 : 8;
    const next = applyKeypadKey(key, send.amountText, decimals);
    if (next === send.amountText) return false;
    const input = modalsEl?.querySelector("[data-cold-send-amount]");
    if (input) {
      // Through the field's own input handler, so it is sanitized and painted like typing.
      input.value = next;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      send.amountText = next;
      send.maxMode = false;
      renderSendStatusOnly();
    }
    return true;
  }
  if (send.step === "fee") {
    const next = applyKeypadKey(key, send.feeDraft, 8);
    if (next === send.feeDraft) return false;
    send.feeDraft = next;
    paintSendFeeEditor();
    return true;
  }
  return false;
}

/** What Continue does on each step. */
function continueSendStep() {
  if (!send || !sendCanContinue(send.step)) return;
  switch (send.step) {
    case "to": goSendStep("amount"); break;
    case "amount": goSendStep("review"); if (send.multisig) buildMultisigReview(); break;
    case "review": sendBuild(); break;
    case "fee": confirmSendFee(); break;
    case "coincontrol": commitCoinControl(); break;
    case "qr": startSendScan(); break;
    case "failed": retrySendFlow(); break;
    default: break;
  }
}

/** Try Again after a failure: back on the review as it was (iOS step = .form); a compound whose
 *  inputs never loaded asks for them again. */
function retrySendFlow() {
  if (!send) return;
  send.error = null;
  send.building = false;
  send.step = "review";
  renderSendFlow();
  if (send.isCompound && !send.manualUtxoKeys) setupSendCompound();
}

function closeAllColdMenus() {
  if (!rootEl) return;
  rootEl.querySelectorAll(".spending-row-menu").forEach((m) => { m.hidden = true; });
  rootEl.querySelectorAll("[aria-haspopup]").forEach((b) => b.setAttribute("aria-expanded", "false"));
}

// ---------------------------------------------------------------------------
// Modals (persistent — live outside rootEl so re-renders can't destroy them)
// ---------------------------------------------------------------------------

let inputModalResolve = null;
let confirmModalResolve = null;

function buildModals() {
  modalsEl = document.createElement("div");
  modalsEl.innerHTML = `
    <div class="modal-backdrop" data-cold-input-modal hidden>
      <form class="contact-modal create-account-modal" data-cold-input-form>
        <div class="modal-header">
          <div><p class="modal-kicker" data-cold-input-kicker></p><h2 data-cold-input-title></h2></div>
          <button class="modal-close" type="button" data-cold-input-cancel aria-label="Close">×</button>
        </div>
        <p class="field-hint" data-cold-input-message hidden></p>
        <label class="field-label">
          <span data-cold-input-label></span>
          <input class="field-input" data-cold-input-field type="text" maxlength="200" autocomplete="off" spellcheck="false" />
        </label>
        <p class="field-hint" data-cold-input-footer hidden></p>
        <div class="modal-actions">
          <button class="secondary-button" type="button" data-cold-input-cancel>Cancel</button>
          <button class="primary-button" type="submit" data-cold-input-submit>Save</button>
        </div>
      </form>
    </div>
    <div class="modal-backdrop" data-cold-confirm-modal hidden>
      <form class="contact-modal create-account-modal" data-cold-confirm-form>
        <div class="modal-header">
          <div><h2 data-cold-confirm-title></h2></div>
          <button class="modal-close" type="button" data-cold-confirm-cancel aria-label="Close">×</button>
        </div>
        <p class="field-hint" data-cold-confirm-message></p>
        <div class="modal-actions">
          <button class="secondary-button" type="button" data-cold-confirm-cancel>Cancel</button>
          <button class="primary-button cold-danger-button" type="submit" data-cold-confirm-ok>Remove</button>
        </div>
      </form>
    </div>
    <div class="modal-backdrop" data-cold-qr-modal hidden>
      <div class="cold-qr-card" role="dialog" aria-modal="true">
        <div class="cold-qr-head">
          <strong data-cold-qr-title></strong>
          <button class="modal-close cold-qr-close" type="button" data-cold-qr-close aria-label="Close">×</button>
        </div>
        <div class="cold-qr-frame"><canvas width="480" height="480" data-cold-qr-canvas></canvas></div>
        <p class="cold-qr-address" data-cold-qr-address></p>
        <p class="cold-qr-note" data-cold-qr-note hidden></p>
        <p class="qr-tap-hint dark">Tap anywhere to copy</p>
      </div>
    </div>
    <!-- The kpub QR (K b49a021d ColdStorageKpubQRView, "Watch This Account"), laid out as every
         receive screen: the title, the account's name, the QR on a white card, what it means. Never
         the kpub as text; a click anywhere copies it. -->
    <div class="chatting-address-screen cold-kpub-screen" data-cold-kpub-screen hidden role="dialog" aria-modal="true" aria-label="Watch This Account">
      <div class="chatting-address-card">
        <header class="chatting-address-header">
          <button class="chatting-address-back spending-visibility-done" type="button" data-cold-kpub-close>Close</button>
          <span class="chatting-address-balance cold-kpub-title"><span class="cold-kpub-title-icon" aria-hidden="true">${LOCK_ICON}</span><span>Watch This Account</span></span>
          <span class="chatting-address-header-spacer" aria-hidden="true"></span>
        </header>
        <div class="chatting-address-body cold-kpub-body">
          <p class="cold-kpub-name" data-cold-kpub-name></p>
          <div class="chatting-address-qr-frame"><canvas width="512" height="512" data-cold-kpub-canvas></canvas></div>
          <p class="receive-privacy"><span class="receive-note cold-kpub-eye"><span class="receive-note-icon">${EYE_ICON}</span><span>Watch-only. This cannot spend, but it reveals every address in this account.</span></span></p>
          <p class="qr-tap-hint dark">Click anywhere to copy</p>
          <div class="receive-notes">
            <span class="receive-note" data-kind="allowed"><span class="receive-note-icon">${receiveNoteIcon("allowed")}</span><span>Scan it into another device to watch this account there.</span></span>
            <span class="receive-note" data-kind="warning"><span class="receive-note-icon">${receiveNoteIcon("warning")}</span><span>Whoever scans it sees every address, balance and payment of this account. Show it only to devices you trust.</span></span>
          </div>
        </div>
      </div>
    </div>
    <div class="modal-backdrop" data-cold-actions-modal hidden>
      <div class="contact-modal cold-actions-modal" role="dialog" aria-modal="true" aria-label="Address Actions" data-cold-actions-body></div>
    </div>
    <div class="modal-backdrop" data-cold-send-modal hidden>
      <div class="contact-modal cold-send-modal ss-host" role="dialog" aria-modal="true" aria-label="Cold Storage send">
        <!-- The step screens (re-rendered per step), and the signed screen: a swipe-up that keeps its DOM. -->
        <div class="ss-layer cold-send-layer" data-cold-send-body></div>
        <div class="cold-send-signed" data-cold-send-signed hidden><div class="ss-review-stack" data-cold-send-signed-body></div></div>
      </div>
    </div>
`;
  document.body.appendChild(modalsEl);

  const inputModal = modalsEl.querySelector("[data-cold-input-modal]");
  const inputForm = modalsEl.querySelector("[data-cold-input-form]");
  const inputField = modalsEl.querySelector("[data-cold-input-field]");
  inputForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = inputField.value;
    if (inputForm.dataset.required === "1" && !value.trim()) return;
    finishInputModal(value);
  });
  modalsEl.querySelectorAll("[data-cold-input-cancel]").forEach((b) => b.addEventListener("click", () => finishInputModal(null)));
  inputModal.addEventListener("mousedown", (event) => { if (event.target === inputModal) finishInputModal(null); });

  const confirmModal = modalsEl.querySelector("[data-cold-confirm-modal]");
  modalsEl.querySelector("[data-cold-confirm-form]").addEventListener("submit", (event) => {
    event.preventDefault();
    finishConfirmModal(true);
  });
  modalsEl.querySelectorAll("[data-cold-confirm-cancel]").forEach((b) => b.addEventListener("click", () => finishConfirmModal(false)));
  confirmModal.addEventListener("mousedown", (event) => { if (event.target === confirmModal) finishConfirmModal(false); });

  const actionsModal = modalsEl.querySelector("[data-cold-actions-modal]");
  actionsModal.addEventListener("mousedown", (event) => { if (event.target === actionsModal) closeColdActionsSheet(); });
  // Typed values live in `coldSheet.details`, not only in the DOM: switching Buy/Sell re-renders
  // the step, and anything held only in an input would be wiped by that.
  // The quantum sheet's fields (K 961fc05a), kept in `coldSheet.form` and updated in place.
  actionsModal.addEventListener("submit", (event) => {
    if (!event.target.matches("[data-cold-q-form]")) return;
    event.preventDefault();
    saveColdQuantumSheet();
  });
  actionsModal.addEventListener("input", (event) => {
    if (coldSheet?.form && coldSheet.kind === "quantum-number") {
      if (event.target.matches("[data-cold-q-number]")) coldSheet.form.number = event.target.value;
      return;
    }
    if (coldSheet?.kind === "portfolio-create" && event.target.matches("[data-cold-pf-new-name]")) {
      coldSheet.newName = event.target.value;
      const create = actionsModal.querySelector("[data-cold-pf-create]");
      if (create) create.disabled = !coldSheet.newName.trim();
      return;
    }
    if (coldSheet?.kind !== "portfolio-details") return;
    const target = event.target;
    if (target.matches("[data-cold-pf-amount]")) coldSheet.details.amount = target.value;
    else if (target.matches("[data-cold-pf-price]")) { coldSheet.details.price = target.value; coldSheet.details.priceLoading = false; }
    else if (target.matches("[data-cold-pf-notes]")) coldSheet.details.notes = target.value;
    else if (target.matches("[data-cold-pf-date]")) {
      const parsed = target.value ? new Date(target.value).getTime() : NaN;
      if (Number.isFinite(parsed)) { coldSheet.details.timestamp = parsed; coldSheet.details.dateLocal = target.value; }
      return;
    } else return;
    // Total and Confirm both follow amount and price, refreshed in place rather than by
    // re-rendering the field being typed into.
    const total = coldPortfolioTotal(coldSheet.details);
    const totalRow = actionsModal.querySelector(".cold-portfolio-total");
    if (totalRow) {
      totalRow.hidden = total === null;
      totalRow.querySelector("span:last-child").textContent = formatPortfolioCurrency(total || 0);
    }
    const confirm = actionsModal.querySelector("[data-cold-pf-confirm]");
    if (confirm) confirm.disabled = !((coldPortfolioNumber(coldSheet.details.amount) || 0) > 0);
  });

  actionsModal.addEventListener("click", (event) => {
    if (event.target.closest("[data-cold-actions-close]")) { closeColdActionsSheet(); return; }
    // The rows themselves are handled by the root delegate, which the modal is NOT inside - it
    // lives in modalsEl, on document.body - so forward them.
    if (event.target.closest("[data-cold-pf-create]") && coldSheet?.kind === "portfolio-create") {
      const made = String(coldSheet.newName || "").trim() ? createPortfolio(coldSheet.newName) : null;
      if (!made) return;
      coldSheet.portfolios = listPortfolios();
      coldSheet.duplicates = portfolioIdsHoldingKaspaTx(coldSheet.tx.txId);
      openColdPortfolioDetails(made.id);
      return;
    }
    const portfolioPick = event.target.closest("[data-cold-portfolio-pick]");
    if (portfolioPick) { openColdPortfolioDetails(portfolioPick.dataset.coldPortfolioPick); return; }
    const pfType = event.target.closest("[data-cold-pf-type]");
    if (pfType) { coldSheet.details.type = pfType.dataset.coldPfType; renderColdSheet(); return; }
    if (event.target.closest("[data-cold-pf-back]")) { coldSheet.kind = "portfolio-pick"; renderColdSheet(); return; }
    if (event.target.closest("[data-cold-pf-confirm]")) { confirmColdPortfolioAdd(); return; }
    // --- Edit Address Number (K 961fc05a) ---
    const chainPick = event.target.closest("[data-cold-q-chain]");
    if (chainPick && coldSheet?.form) {
      coldSheet.form.chain = Number(chainPick.dataset.coldQChain) === QUANTUM_CHAIN_CHANGE ? QUANTUM_CHAIN_CHANGE : QUANTUM_CHAIN_RECEIVE;
      renderColdQuantumSheet();
      return;
    }
  });

  const qrModal = modalsEl.querySelector("[data-cold-qr-modal]");
  modalsEl.querySelector("[data-cold-qr-close]").addEventListener("click", closeQrModal);
  qrModal.addEventListener("mousedown", (event) => { if (event.target === qrModal) closeQrModal(); });
  // Tap anywhere on the card, not only the button (iOS ColdStorageAddressQRView). The close
  // button keeps its own job.
  modalsEl.querySelector(".cold-qr-card")?.addEventListener("click", (event) => {
    if (event.target.closest("[data-cold-qr-close]")) return;
    const payload = qrModal.dataset.payload;
    if (!payload) return;
    navigator.clipboard?.writeText(payload);
    deps.showToast?.(qrModal.dataset.copyToast || "Copied to clipboard.");
  });

  // The kpub QR: Close, or a click anywhere else on the card copies the kpub (30 s on the clipboard).
  const kpubScreen = modalsEl.querySelector("[data-cold-kpub-screen]");
  modalsEl.querySelector("[data-cold-kpub-close]").addEventListener("click", closeKpubQrScreen);
  kpubScreen.addEventListener("mousedown", (event) => { if (event.target === kpubScreen) closeKpubQrScreen(); });
  kpubScreen.querySelector(".chatting-address-card").addEventListener("click", (event) => {
    if (event.target.closest("[data-cold-kpub-close]")) return;
    const account = accounts.find((a) => a.id === kpubScreen.dataset.accountId);
    if (account) copyKpub(account.kpub);
  });

  // --- KSPT send flow (delegated — the step screens re-render; the signed screen is the swipe-up's) ---
  const sendBody = modalsEl.querySelector("[data-cold-send-body]");
  // The keypad the Amount and the fee editor share: one element, wired once, moved into the step
  // that shows it (wireKeypad also types a desktop keyboard's digits into it).
  const keypadHolder = document.createElement("div");
  keypadHolder.innerHTML = keypadHtml();
  sendKeypadEl = keypadHolder.firstElementChild;
  wireKeypad(sendKeypadEl, handleSendKeypadKey);
  // Signed by KasSigner, then swipe up to send (iOS SwipeUpToSendScrollView): the BlockDAG, then
  // Sent with Done, or Failed with Try Again - back on this screen, still signed.
  sendSwipe = createSwipeUpScreen(modalsEl.querySelector("[data-cold-send-signed]"), {
    screenTitle: "Send from Cold Storage",
    barTitle: "Swipe up to Send",
    kasUnit: KAS_UNIT,
    getPreview: () => ({
      amountSompi: send?.builtAmountSompi ?? null,
      recipient: send?.isCompound ? null : sendBuiltRecipientText(),
    }),
    getFailureMessage: () => send?.broadcastError || null,
    onCancel: () => closeSendFlow(),
    onDone: () => finishSendFlow(),
    onAction: () => { sendBroadcast(); },
  });

  sendBody.addEventListener("click", async (event) => {
    if (!send) return;
    if (event.target.closest("[data-cold-send-close]")) { closeSendFlow(); return; }
    if (event.target.closest("[data-cold-send-back]")) {
      if (send.building) return;
      const target = sendBackTarget(send.step);
      if (!target) return;
      if (send.step === "qr") stopSendFrameTimer();
      goSendStep(target);
      return;
    }
    if (event.target.closest("[data-cold-send-continue]:not([disabled])")) { continueSendStep(); return; }
    if (event.target.closest("[data-cold-send-paste]")) {
      try {
        const text = (await navigator.clipboard.readText())?.trim();
        if (text && send) {
          const input = sendBody.querySelector("[data-cold-send-recipient]");
          if (input) input.value = text;
          handleSendRecipientInput(text);
        }
      } catch { deps.showToast?.("Clipboard unavailable. Paste into the field directly."); }
      return;
    }
    // Camera scan for the recipient, matching iOS ColdStorageView's "Scan QR" button. The
    // scanner strips a `kaspa:addr?amount=...` query, and the result goes through the same
    // handler the field and Paste use, so name resolution and validation still run.
    if (event.target.closest("[data-cold-send-scan]")) {
      let scanned = null;
      try {
        scanned = await scanKaspaAddress();
      } catch {
        deps.showToast?.("The QR scanner could not be opened. Paste or type the address instead.");
        return;
      }
      // The send sheet may have closed or moved on while the scanner was up.
      if (!scanned || !send || send.step !== "to") return;
      const input = sendBody.querySelector("[data-cold-send-recipient]");
      if (input) input.value = scanned;
      handleSendRecipientInput(scanned);
      return;
    }
    // The recipient card's Contacts button (iOS 00767a4): pick a saved address.
    if (event.target.closest("[data-cold-send-address-book]")) {
      const entry = await deps.pickAddressBookEntry?.();
      if (!entry?.address || !send || send.step !== "to" || send.isCompound) return;
      const input = sendBody.querySelector("[data-cold-send-recipient]");
      if (input) input.value = entry.address;
      handleSendRecipientInput(entry.address);
      return;
    }
    if (event.target.closest("[data-cold-send-max]")) { sendSetMax(); return; }

    // --- Coin Control -------------------------------------------------------
    if (event.target.closest("[data-cold-send-coin-toggle]")) { if (!send.building) openCoinControl(); return; }
    if (event.target.closest("[data-cold-coincontrol-cancel]")) {
      // Cancel leaves the existing selection alone - it is a way out of the picker, not a reset.
      goSendStep("review");
      return;
    }
    if (event.target.closest("[data-cold-coincontrol-all]")) {
      send.coinControlSelection = (send.coinControlUtxos || []).map(utxoKey);
      renderSendFlow();
      return;
    }
    if (event.target.closest("[data-cold-coincontrol-none]")) {
      send.coinControlSelection = [];
      renderSendFlow();
      return;
    }
    const ccToggle = event.target.closest("[data-cold-coincontrol-toggle]");
    if (ccToggle) {
      const key = ccToggle.dataset.coldCoincontrolToggle;
      send.coinControlSelection = send.coinControlSelection.includes(key)
        ? send.coinControlSelection.filter((k) => k !== key)
        : [...send.coinControlSelection, key];
      renderSendFlow();
      return;
    }
    if (event.target.closest("[data-cold-coincontrol-retry]")) { openCoinControl(); return; }
    if (event.target.closest("[data-cold-send-unit]")) {
      if (!send.price || send.price <= 0) { deps.showToast?.("KAS price unavailable right now."); return; }
      // Convert the currently-typed value into the new unit so it stays equivalent (iOS
      // toggleMode carries the number over instead of clearing the field).
      // The KAS itself is pinned, never sent through a float (audit 2026-11-29 #6, as Send Kaspa's
      // sendKaspaKasPin): the KAS typed goes under the currency figure, and comes back exactly.
      const kas = sendAmountKas();
      const wasKas = send.amountUnit === "kas";
      const typedSompi = wasKas ? sompiFromUserText(String(send.amountText || "")) : null;
      const kasText = wasKas ? (typedSompi != null && typedSompi > 0n ? kasTextFromSompi(typedSompi) : null) : sendPinnedKasText();
      send.amountUnit = wasKas ? "fiat" : "kas";
      if (kas !== null) {
        if (wasKas) {
          send.amountText = (kas * send.price).toFixed((deps.currencyCode?.() || "") === "BTC" ? 8 : 2);
          send.kasPin = kasText != null ? { shown: send.amountText, kas: kasText } : null;
        } else {
          const sompi = kasToSompi(kas);
          send.amountText = kasText ?? (sompi != null ? kasTextFromSompi(sompi) : "");
          send.kasPin = null;
        }
      }
      // Converted, it is no longer exactly Max - unless the exact KAS went across with it.
      if (kas === null || kasText == null) send.maxMode = false;
      renderSendFlow();
      return;
    }
    // --- The review's fee: the speed, and Edit opening the fee editor --------
    const tier = event.target.closest("[data-cold-send-fee]");
    if (tier) {
      if (send.building) return;
      send.feeTier = tier.dataset.coldSendFee;
      send.customFeeRate = null;
      afterSendFeeChange();
      renderSendFlow();
      return;
    }
    if (event.target.closest("[data-cold-send-fee-edit]")) { openSendFeeEditor(); return; }
    if (event.target.closest("[data-cold-send-fee-cancel]")) { goSendStep("review"); return; }
    // Closing the scanner goes back to the QR (iOS isScanningSignedResponse's setter).
    if (event.target.closest("[data-cold-send-cancel-scan]")) { returnToSendQr(); return; }
    if (event.target.closest("[data-cold-send-frame-prev]")) {
      send.frameIndex = (send.frameIndex - 1 + send.frames.length) % send.frames.length;
      drawSendFrame();
      return;
    }
    if (event.target.closest("[data-cold-send-frame-next]")) {
      send.frameIndex = (send.frameIndex + 1) % send.frames.length;
      drawSendFrame();
      return;
    }
    if (event.target.closest("[data-cold-send-frame-play]")) { send.playing = !send.playing; drawSendFrame(); return; }
    // Sign Without the Address Number (K 961fc05a signWithoutNumberButton): the same transaction,
    // its 0x06 request with no KCC-3 hint, so the unit searches its quantum addresses itself.
    if (event.target.closest("[data-cold-send-no-number]")) {
      if (send.step !== "qr" || !send.unsigned?.isQuantumSource) return;
      try {
        const withoutHint = { ...send.unsigned, quantumUnitIndex: null };
        send.frames = chunkQrFrames(unsignedToKsptBytes(withoutHint));
        send.unsigned = withoutHint;
        send.frameIndex = 0;
        send.playing = true;
        renderSendFlow();
        startSendFrameTimer();
      } catch (error) {
        stopSendFrameTimer();
        send.step = "failed";
        send.error = error.message;
        renderSendFlow();
      }
      return;
    }
  });
  sendBody.addEventListener("input", (event) => {
    if (!send) return;
    if (event.target.matches("[data-cold-send-recipient]")) handleSendRecipientInput(event.target.value);
    else if (event.target.matches("[data-cold-send-amount]")) {
      // Digits and one point: 8 decimals for KAS, 2 for a currency (8 for BTC) - the shared rule.
      const decimals = send.amountUnit === "fiat" && (deps.currencyCode?.() || "") !== "BTC" ? 2 : 8;
      const sanitized = sanitizeAmountText(event.target.value, decimals);
      if (sanitized !== event.target.value) event.target.value = sanitized;
      // Typing over a Max amount makes it an amount of the person's own (iOS onKeyTyped).
      if (sanitized !== send.amountText) { send.maxMode = false; send.maxFailed = false; }
      send.amountText = sanitized;
      renderSendStatusOnly();
    }
  });
  // Enter goes on, as Continue does, from the recipient and the amount fields.
  sendBody.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || !send) return;
    if (!event.target.matches("[data-cold-send-recipient], [data-cold-send-amount]")) return;
    event.preventDefault();
    continueSendStep();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (send) {
      // The fee editor, Coin Control and the scanner are over the review or the QR: Escape goes
      // back to it, as closing that sheet does on iOS. Anywhere else it closes the send.
      if (send.step === "fee" || send.step === "coincontrol") { goSendStep("review"); return; }
      if (send.step === "scanning") { returnToSendQr(); return; }
      closeSendFlow();
      return;
    }
    if (!qrModal.hidden) { closeQrModal(); return; }
    if (!kpubScreen.hidden) { closeKpubQrScreen(); return; }
    if (!inputModal.hidden) { finishInputModal(null); return; }
    if (!confirmModal.hidden) { finishConfirmModal(false); return; }
    // The shared QR scanner handles its own Escape (in the capture phase, so this
    // listener never even sees it while the viewfinder is up).
  });
}

// Shows the shared one-field modal (import name / rename / kpub entry) and resolves
// with the entered string, or null on cancel.
function promptModal({ kicker, title, message, label, placeholder = "", initial = "", submitLabel = "Save", mono = false, required = true }) {
  finishInputModal(null); // close any stale instance first
  const modal = modalsEl.querySelector("[data-cold-input-modal]");
  const form = modalsEl.querySelector("[data-cold-input-form]");
  const field = modalsEl.querySelector("[data-cold-input-field]");
  // iOS sheets carry a title only; a kicker shows only where one is passed.
  const kickerEl = modalsEl.querySelector("[data-cold-input-kicker]");
  kickerEl.textContent = kicker || "";
  kickerEl.hidden = !kicker;
  modalsEl.querySelector("[data-cold-input-title]").textContent = title;
  const messageEl = modalsEl.querySelector("[data-cold-input-message]");
  messageEl.hidden = !message;
  messageEl.textContent = message || "";
  modalsEl.querySelector("[data-cold-input-label]").textContent = label;
  modalsEl.querySelector("[data-cold-input-submit]").textContent = submitLabel;
  field.placeholder = placeholder;
  field.value = initial;
  field.classList.toggle("cold-mono-input", mono);
  form.dataset.required = required ? "1" : "0";
  modal.hidden = false;
  field.focus();
  field.select();
  return new Promise((resolve) => { inputModalResolve = resolve; });
}

function finishInputModal(value) {
  const modal = modalsEl?.querySelector("[data-cold-input-modal]");
  if (modal) modal.hidden = true;
  const resolve = inputModalResolve;
  inputModalResolve = null;
  resolve?.(value);
}

function confirmModal({ title, message, okLabel = "Remove" }) {
  finishConfirmModal(false);
  modalsEl.querySelector("[data-cold-confirm-title]").textContent = title;
  modalsEl.querySelector("[data-cold-confirm-message]").textContent = message;
  modalsEl.querySelector("[data-cold-confirm-ok]").textContent = okLabel;
  modalsEl.querySelector("[data-cold-confirm-modal]").hidden = false;
  return new Promise((resolve) => { confirmModalResolve = resolve; });
}

function finishConfirmModal(value) {
  const modal = modalsEl?.querySelector("[data-cold-confirm-modal]");
  if (modal) modal.hidden = true;
  const resolve = confirmModalResolve;
  confirmModalResolve = null;
  resolve?.(value);
}

// White-background QR sheet for one address, matching iOS's ColdStorageAddressQRView.
function openQrModal(account, entry) {
  return presentQr({
    title: displayLabelFor(account, entry.index),
    payload: entry.address,
    copyToast: deps.addressCopiedToastText ? deps.addressCopiedToastText(entry.address) : "Address copied to clipboard.",
  });
}

/// A kpub stays on the clipboard for 30 seconds (K 428a797b ColdStorageClipboard): it can't
/// spend, but it hands over every address the account will ever use, so it isn't left there for
/// whatever is pasted next. Cleared the way a copied private key is (ui/app.js) - but only while
/// the clipboard still holds this kpub (audit 2026-11-27): whatever was copied since stays, and a
/// clipboard that can't be read is left alone rather than wiped.
let kpubClipboardTimer = null;
function copyKpub(kpub) {
  navigator.clipboard?.writeText(kpub).catch(() => {});
  deps.showToast?.("kpub copied. Clipboard will clear in 30s.");
  if (kpubClipboardTimer) window.clearTimeout(kpubClipboardTimer);
  kpubClipboardTimer = window.setTimeout(async () => {
    kpubClipboardTimer = null;
    let current = null;
    try { current = await navigator.clipboard?.readText?.(); } catch { current = null; }
    if (!coldClipboardStillHolds(current, kpub)) return;
    navigator.clipboard?.writeText(" ").catch(() => {});
  }, 30_000);
}

/// The account's extended public key as a QR, so another device can watch this account by
/// scanning it (K b49a021d ColdStorageKpubQRView, "Watch This Account"), laid out as every receive
/// screen. No kpub text: a kpub cannot spend, but handing one over hands over every address the
/// account will ever use, which the notes under it say.
async function openKpubQrModal(account) {
  const screen = modalsEl.querySelector("[data-cold-kpub-screen]");
  const canvas = modalsEl.querySelector("[data-cold-kpub-canvas]");
  if (!screen || !canvas) return;
  modalsEl.querySelector("[data-cold-kpub-name]").textContent = account.label;
  screen.dataset.accountId = account.id;
  screen.hidden = false;
  canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  // "L" where the address QR uses "M" (iOS ColdStorageKpubQRView.generateQR): a kpub is several
  // times longer, and "M" pushes it into a denser symbol that scans worse on screen.
  try { await deps.engine.drawQrFor(canvas, account.kpub, { dark: "#06110f", light: "#ffffff", errorCorrectionLevel: "L" }); }
  catch (error) { deps.appendEngineLog?.(`Cold kpub QR failed: ${error.message}`); }
}

function closeKpubQrScreen() {
  const screen = modalsEl?.querySelector("[data-cold-kpub-screen]");
  if (!screen) return;
  screen.hidden = true;
  delete screen.dataset.accountId;
}

/// The address QR's presenter (iOS ColdStorageAddressQRView).
async function presentQr({ title, payload, copyToast, note, errorCorrectionLevel = "M" }) {
  const modal = modalsEl.querySelector("[data-cold-qr-modal]");
  const canvas = modalsEl.querySelector("[data-cold-qr-canvas]");
  const noteEl = modalsEl.querySelector("[data-cold-qr-note]");
  modalsEl.querySelector("[data-cold-qr-title]").textContent = title;
  modalsEl.querySelector("[data-cold-qr-address]").textContent = payload;
  noteEl.textContent = note || "";
  noteEl.hidden = !note;
  modal.dataset.payload = payload;
  modal.dataset.copyToast = copyToast;
  modal.hidden = false;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  try { await deps.engine.drawQrFor(canvas, payload, { dark: "#06110f", light: "#ffffff", errorCorrectionLevel }); }
  catch (error) { deps.appendEngineLog?.(`Cold QR failed: ${error.message}`); }
  // QRCode.toCanvas writes an inline style sized to its render width (512px), which
  // overrides the stylesheet and overflows the card — pin the display size back down.
  canvas.style.width = "240px";
  canvas.style.height = "240px";
}

function closeQrModal() {
  const modal = modalsEl?.querySelector("[data-cold-qr-modal]");
  if (modal) modal.hidden = true;
}

// ---------------------------------------------------------------------------
// Detail loading
// ---------------------------------------------------------------------------

async function openAccount(id) {
  activeAccountId = id;
  showingVisibility = false;
  visibilityPage = 0;
  detailEntries = [];
  balanceCache = new Map();
  saveColdSpot({ accountId: id, addressIndex: null });
  // No automatic discover on open: as on iOS, Discover Addresses is the reader's to run.
  await loadDetail();
}

async function loadDetail({ useCache = true } = {}) {
  const account = activeAccount();
  if (!account) return;
  const token = ++detailToken;
  if (!useCache) balanceCache = new Map();

  let derived = [];
  try { derived = deriveReceiveAddresses(account.kpub, 0, account.maxIndex + 1); }
  catch (error) { deps.showToast?.(userFacingError(error)); return; }

  // Seed from the session cache and the persisted per-account cache, so a reopened
  // account paints last-known balances/badges immediately instead of a wall of "…".
  const previous = new Map(detailEntries.map((e) => [e.address, e]));
  const persisted = useCache ? loadPersistedAccountCache(account.id) : null;
  const seeded = (index, address) => ({
    index,
    address,
    balanceSompi: useCache ? (balanceCache.get(address) ?? persisted?.balances?.[address]) : undefined,
    everUsed: useCache ? (previous.get(address)?.everUsed ?? persisted?.used?.[address]) : undefined,
  });
  // The quantum addresses added by scan, after the regular ones, at base + their place in the
  // order added (K 961fc05a ColdStorageManager.getAddressList).
  const quantum = (account.quantumAddresses || []).map((q) => q.address);
  detailEntries = [
    ...derived.map((address, index) => seeded(index, address)),
    ...quantum.map((address, position) => seeded(COLD_QUANTUM_INDEX_BASE + position, address)),
  ];
  const all = [...derived, ...quantum];
  // the balances shown before this read: a row whose balance moves is asked about Used again
  const balanceBefore = new Map(detailEntries.map((e) => [e.address, e.balanceSompi]));
  detailLoading = true;
  render();

  // Which quantum addresses have SENT something out, putting their key on chain: they read Not
  // Quantum Protected (K ad71d70b refreshQuantumSpent, owner 2026-11-30). Receiving, or being Used,
  // never counts; only an input spending from the address does. Local marks (sends from here, marked
  // at broadcast) show at once, the chain's history answers for the rest on every reload (the one
  // after coins move too), asked one at a time behind the list; a mark is never taken back.
  for (const address of quantum) {
    if (loadQuantumMarks().spent.has(address)) detailQuantumSpent.add(address);
  }
  const toCheck = quantum.filter((address) => !detailQuantumSpent.has(address));
  if (toCheck.length) {
    (async () => {
      for (const address of toCheck) {
        const spent = await coldQuantumSpentState(address);
        if (detailToken !== token) return;
        if (spent === true) { detailQuantumSpent.add(address); render(); }
      }
    })();
  }

  // All balances in one batched gRPC call (the same thing that makes iOS fast). The old
  // per-address REST loop survives only as the fallback for when the node pool is down.
  try {
    const balances = await fetchBalancesBatch(all);
    if (detailToken !== token) return;
    for (const entry of detailEntries) {
      entry.balanceSompi = balances.get(entry.address) ?? 0;
      balanceCache.set(entry.address, entry.balanceSompi);
    }
  } catch {
    for (const entry of detailEntries) {
      if (entry.balanceSompi !== undefined) continue;
      if (detailToken !== token) return;
      // A failed lookup keeps the last known figure (or the dash) rather than printing 0 KAS.
      try { entry.balanceSompi = await fetchBalance(entry.address); }
      catch { entry.balanceSompi = balanceCache.get(entry.address); }
      if (entry.balanceSompi === undefined) continue;
      balanceCache.set(entry.address, entry.balanceSompi);
      const cell = rootEl?.querySelector(`[data-cold-balance-cell="${entry.index}"]`);
      if (cell) cell.textContent = cardAmountText(entry.balanceSompi);
    }
  }
  if (detailToken !== token) return;
  detailLoading = false;
  // a hidden address that has since received Kaspa comes back into view (audit 2026-11-27)
  unhideFundedAddresses(account.id, detailEntries);
  render(); // applies the funded-first sort + summary total now that balances are in
  persistAccountCache(account.id);

  // Contains-username tags: the .kachat names these addresses hold (iOS 881ada6; empty where the
  // registry isn't launched), applied after the rows are already visible — a re-render then also
  // promotes tagged rows in the sort.
  (async () => {
    const owning = new Set(await kachatOwnersOfNames(derived));
    if (detailToken !== token) return;
    const changed = owning.size !== detailDomainOwning.size || [...owning].some((a) => !detailDomainOwning.has(a));
    detailDomainOwning = owning;
    if (changed) render();
  })();

  // Used/Unused for the zero-balance addresses. ONE request for the whole list: that is what
  // `POST /addresses/active` answers, and it is the same question this used to ask one address at
  // a time through `full-transactions?limit=1` - four in flight at a time, which still crawled on
  // a big account. Falls back to the per-address requests only where the bulk route is absent.
  // The earlier answers carry over (no used-but-empty row drops into Unused); a row never asked, or
  // whose last check failed, or whose balance moved since, is asked; one that held coins before was
  // used (K 01f71184 C1 / L1).
  const { heldBefore, toProbe: pending } = coldUsedRecheck(detailEntries, balanceBefore);
  // A failed probe (null) leaves the row's "Checking" up rather than claiming "Unused" (iOS
  // unknownUsedAddresses).
  let usageChanged = false;
  const markUsed = (entry, used) => {
    if (used === null || used === undefined) return;
    entry.everUsed = used;
    usageChanged = true;
    const cell = rootEl?.querySelector(`[data-cold-usage-cell="${entry.index}"]`);
    if (!cell) return;
    const state = coldUsageState({ balanceSompi: entry.balanceSompi, everUsed: used, ownsUsername: detailDomainOwning.has(entry.address) });
    cell.className = `address-card-usage ${state}`;
    cell.textContent = state === "used" ? "Used" : state === "unused" ? "Unused" : "Checking";
  };
  for (const entry of heldBefore) markUsed(entry, true);
  let bulkActive = null;
  if (pending.length) {
    try { bulkActive = await fetchActiveAddresses(pending.map((e) => e.address)); }
    catch { bulkActive = null; }
  }
  if (detailToken !== token) return;
  if (bulkActive) {
    for (const entry of pending) markUsed(entry, bulkActive.has(entry.address));
  } else {
    await mapWithConcurrency(pending, 4, async (entry) => {
      if (detailToken !== token) return;
      const used = await addressHasHistory(entry.address);
      if (detailToken !== token) return;
      markUsed(entry, used);
    });
  }
  if (detailToken !== token) return;
  persistAccountCache(account.id);
  // Used ones go below the unused ones (Manage Addresses' order), so the answers re-sort the list.
  if (usageChanged) render();
}

/// How deep a discover looks. The whole window is asked about in ONE request, so depth costs
/// almost nothing - unlike the gap-limit walk this replaces, where every extra index was another
/// round trip and the scan therefore had to give up early.
const DISCOVER_DEPTH = 1000;
/// Username ownership is one registry lookup per address, so it is only probed this far in - and
/// only for addresses the chain says were actually touched, which is a handful rather than all.
const NAME_PROBE_DEPTH = 200;
/// The fallback sweep (iOS ColdStorageManager): addresses per balance request, how many misses in a
/// row end it once past the floor, and the hard stop so it always terminates.
const SWEEP_BATCH = 100;
const SWEEP_GAP_LIMIT = 60;
const SWEEP_MAX_INDEX = 5000;

/// Which of these addresses the chain has ever seen: a Map of address -> lastTxBlockTime (0 when active with no
/// timestamp), or null when the server doesn't serve `POST /addresses/active` or a request failed, which is the signal
/// to fall back to the balance sweep. As many at a time as the server's allowance is fine with (K 9eb1c52b).
export function fetchActiveAddresses(addresses) {
  return fetchAddressActivity(addresses, { baseUrl: getEndpoint("kaspaApi") || "https://api.kaspa.org" });
}

/// Finds every address in this account worth showing, and raises maxIndex to cover them.
///
/// ## Why this is not a gap-limit walk any more
///
/// It was: derive a window, check it, stop at the first window with nothing in it. Two problems,
/// and they pull in opposite directions. It was SLOW - the used/unused answer came from one
/// `full-transactions` request per address, so a 512-index scan was hundreds of round trips, tens
/// of seconds of them. And it was INCOMPLETE - stopping at the first empty window means a balance
/// sitting past a gap is unreachable, with nothing in the UI to say so. That was reported: a
/// funded address at index 291 that discovery would never find.
///
/// `POST /addresses/active` answers "was this address ever used" for a whole list at once, which
/// removes the reason to walk at all. The entire window goes out in two requests, the chain says
/// which handful of addresses were ever touched, and only those cost anything further: balances
/// come from one batched UTXO call, and the username lookup - one per address - is asked only about
/// addresses the chain already says are real. A balance or a username cannot exist on an address
/// that has never been touched, so
/// nothing is lost by that filter.
// A balance read that failed found nothing for sure (K f5def5c8): what it covered is left as it was, the sweep stops, and the
// caller says the scan didn't finish rather than "nothing found".
let coldDiscoveryBalancesUnavailable = false;
async function discoverAddresses(account, onProgress = null) {
  coldDiscoveryBalancesUnavailable = false;
  const report = (checkingIndex, foundCount) => { try { onProgress?.({ checkingIndex, foundCount }); } catch { /* UI only */ } };
  let addresses;
  try { addresses = deriveReceiveAddresses(account.kpub, 0, DISCOVER_DEPTH); }
  catch { return 0; }
  if (activeAccountId !== account.id) return 0;
  report(0, 0);

  // remembered as Wallet's scan is, or two looks used up the server's allowance (K 38e3570e, audit 2026-12-28 M12)
  let active = null, isFromMemory = false;
  try { const said = await deps.everUsed(addresses); active = said?.used || null; isFromMemory = Boolean(said?.isFromMemory); }
  catch { active = null; }
  if (activeAccountId !== account.id) return 0;

  let lastMatchIndex = -1;
  const matchedIndices = new Set();
  // on past the floor while its last addresses are used ones, as Wallet's scan (K 734f65fe)
  let stoppedEarly = false;
  if (active) {
    ({ stoppedEarly } = await pastTheFloor({
      end: DISCOVER_DEPTH, max: SWEEP_MAX_INDEX, step: 2 * SWEEP_BATCH,
      endsUsed: () => addresses.slice(-SWEEP_GAP_LIMIT).some((address) => active.has(address)),
      look: async (from, to) => {
        if (activeAccountId !== account.id) return false;
        report(from, 0);
        const part = deriveReceiveAddresses(account.kpub, from, to);
        const said = part.length ? await deps.everUsed(part) : null;
        if (!said?.used) return false;
        addresses = [...addresses, ...part];
        active = new Set([...active, ...said.used]);
        isFromMemory = isFromMemory || Boolean(said.isFromMemory);
        return true;
      },
    }));
    if (activeAccountId !== account.id) return 0;
  }

  if (active) {
    // "never used" remembered from an earlier look: a node says what has landed since
    const landed = new Map();
    if (isFromMemory) {
      try { for (const coin of await deps.engine.coinsOn(addresses)) landed.set(coin.address, (landed.get(coin.address) || 0) + Number(coin.sompi)); }
      catch { coldDiscoveryBalancesUnavailable = true; }
      if (activeAccountId !== account.id) return 0;
    }
    const touched = addresses
      .map((address, index) => ({ address, index }))
      .filter(({ address }) => active.has(address) || landed.has(address));

    // Balances for the touched addresses only - one batched call over a handful rather than over
    // the whole window. A balance that cannot be read is not evidence of an empty one.
    let funded = new Set();
    if (touched.length && !coldDiscoveryBalancesUnavailable) {
      try {
        const balances = isFromMemory ? new Map(touched.map((t) => [t.address, landed.get(t.address) || 0])) : await fetchBalancesBatch(touched.map((t) => t.address));
        for (const [address, sompi] of balances) {
          balanceCache.set(address, sompi);
          if (sompi > 0) funded.add(address);
        }
      } catch { funded = new Set(); coldDiscoveryBalancesUnavailable = true; }
    }
    if (activeAccountId !== account.id) return 0;
    report(touched.length ? touched[touched.length - 1].index : 0, funded.size);

    // Usernames, only for touched, unfunded addresses inside the probe depth.
    // none when the balances couldn't be read: a name found then would hide the unread ones before it
    const nameCandidates = coldDiscoveryBalancesUnavailable ? [] : touched.filter(({ index, address }) => index < NAME_PROBE_DEPTH && !funded.has(address));
    const ownsDomain = new Set();
    if (nameCandidates.length) {
      // A .kachat name counts (K NameServicesClient.ownsAnyName).
      try {
        const owners = await deps.engine.addressesOwningAnyName(nameCandidates.map((c) => c.address));
        for (const address of owners) ownsDomain.add(address);
      } catch { /* tags are a nicety; a balance is what actually matters here */ }
    }

    // An address is worth surfacing when it HOLDS something - a balance or a username. Having merely
    // been used once and emptied is what the Used badge is for, not what this list is for.
    for (const { index, address } of touched) {
      if (funded.has(address) || ownsDomain.has(address)) {
        matchedIndices.add(index);
        lastMatchIndex = Math.max(lastMatchIndex, index);
      }
    }
  } else {
    // The configured REST server does not serve /addresses/active, or could not be reached: the
    // batched sweep iOS falls back to. A floor of DISCOVER_DEPTH whatever the gaps, then on while
    // it keeps finding (60 misses in a row stop it), never past SWEEP_MAX_INDEX.
    let consecutiveMisses = 0;
    let index = 0;
    while (index < SWEEP_MAX_INDEX) {
      if (index >= DISCOVER_DEPTH && consecutiveMisses >= SWEEP_GAP_LIMIT) break;
      if (activeAccountId !== account.id) return 0;
      const upper = Math.min(index + SWEEP_BATCH, SWEEP_MAX_INDEX);
      report(index, matchedIndices.size);
      let derived;
      try { derived = deriveReceiveAddresses(account.kpub, index, upper); }
      catch { break; }
      if (!derived.length) break;

      let balances;
      try { balances = await fetchBalancesBatch(derived); }
      catch { coldDiscoveryBalancesUnavailable = true; break; } // balances unavailable: stop rather than read an outage as empty
      if (activeAccountId !== account.id) return 0;
      for (const [address, sompi] of balances) balanceCache.set(address, sompi);

      // Usernames only this far in (one registry lookup per address), for the unfunded ones.
      const nameCandidates = derived.filter((address, i) => index + i < NAME_PROBE_DEPTH && !((balances.get(address) || 0) > 0));
      let owners = new Set();
      if (nameCandidates.length) {
        try { owners = new Set(await deps.engine.addressesOwningAnyName(nameCandidates)); }
        catch { owners = new Set(); }
      }
      if (activeAccountId !== account.id) return 0;

      derived.forEach((address, i) => {
        if ((balances.get(address) || 0) > 0 || owners.has(address)) {
          lastMatchIndex = index + i;
          matchedIndices.add(index + i);
          consecutiveMisses = 0;
        } else {
          consecutiveMisses += 1;
        }
      });
      index += derived.length;
    }
  }

  // it stopped before the used addresses did: said, never "nothing found"
  if (stoppedEarly) coldDiscoveryBalancesUnavailable = true;
  // Raising the bound is not enough on its own. Rows default to VISIBLE unless explicitly hidden,
  // so a match at index 291 would raise the bound to 292 and fill this account's list with 291
  // empty rows. Anything the scan MATCHED is un-hidden instead: a previously-hidden address that
  // now holds a balance would otherwise be found and dropped straight back out of the list.
  //
  // Strict `>` against the STORED bound, and a half-open range - the shape iOS uses.
  // Written into the account as it is NOW (audit 2026-11-27): the scan awaited the node for a
  // while, and a background re-read or a removal may have happened meanwhile.
  const live = liveAccount(account.id);
  if (!live) return 0;
  const previousMax = live.maxIndex;
  const hiddenSet = new Set(live.hidden.map(Number));
  if (lastMatchIndex > previousMax) {
    for (let i = previousMax + 1; i < lastMatchIndex; i++) {
      if (!matchedIndices.has(i)) hiddenSet.add(i);
    }
    live.maxIndex = lastMatchIndex + 1;
  }
  for (const index of matchedIndices) hiddenSet.delete(index);
  live.hidden = [...hiddenSet];
  saveState();
  coldWatchedCache.fingerprint = "";
  // The COUNT of addresses worth showing - not the bound.
  return matchedIndices.size;
}

// ---------------------------------------------------------------------------
// Import flow
// ---------------------------------------------------------------------------

/** A whole multisig wallet's descriptor scanned or pasted where a kpub goes: added as one (K openMultisig). */
function beginMultisigImport(text) {
  if (!multisigOpens()) return false;
  let read = null;
  try { read = readMultisigImport(String(text || "")); } catch { return false; }
  if (read.kind !== "group") return false;
  openMultisigSetup({ group: read.group });
  return true;
}
/** A multisig key: the unit signs for it only in its multisig wallet, so an account made with it couldn't be spent from
 *  (K audit 2026-12-04 M18). One K hasn't seen looks the same as the right one: the naming step says which code. */
const MULTISIG_KPUB = "That's a multisig key. Kaspa sent to an account made with it couldn't be spent. On KasSigner, choose kpub as QR.";
/** Whether a key is one K already watches as a single-key account. */
export function isColdKpub(kpub) { return accounts.some((account) => account.kpub === kpub); }
/** A multisig wallet's page, or the list (null). */
export function openMultisigWallet(id) {
  if (id) { activeAccountId = null; activeAddressIndex = null; showingVisibility = false; detailToken += 1; addrToken += 1; saveColdSpot(null); }
  activeMultisigId = id || null;
  multisigAddress = null;
  multisigWalletShown(activeMultisigId);
  render();
  if (rootEl) rootEl.scrollTop = 0;
  if (!id) loadListBalances();
}
/** Send from a multisig wallet: this screen's steps, with it as the source (openSendFlow's `multisig`). */
export function openMultisigSend(multisig) { openSendFlow({ multisig }); }
/** Something about a multisig wallet changed: its card or its page is drawn again. */
export function repaintMultisig() { if (deps && rootEl?.isConnected && (activeMultisigId || !activeAccountId) && !inlineRenameActive()) render(); }
/** The address QR, for a multisig wallet's receive address. */
export function presentColdQr(options) { return presentQr(options); }

async function beginImport(kpubRaw) {
  if (beginMultisigImport(kpubRaw)) return;
  const kpub = validateKpub(kpubRaw);
  if (!kpub) {
    // iOS ColdStorageListView: an "Import Failed" alert with ColdStorageError.invalidKpub's text.
    await alertDialog({ title: "Import Failed", message: "That doesn't look like a valid Kaspa extended public key (kpub)." });
    return;
  }
  if (deps.isMultisigKpub?.(kpub)) { await alertDialog({ title: "Import Failed", message: MULTISIG_KPUB }); return; }
  // Always the naming step, defaulted to the next "Cold Storage N". A kpub already watched keeps
  // its account and takes the new name (iOS ColdStorageManager.importAccount).
  const label = await promptModal({
    title: "Name This Account",
    // the two kpubs look the same, and an account made with the multisig one can't be spent from
    message: "Give this account a name so you can recognize it. It has to be the code from kpub as QR on your KasSigner, not kpub Multisig QR.",
    label: "Name",
    initial: `Cold Storage ${accounts.length + 1}`,
    submitLabel: "Import",
  });
  if (!label?.trim()) return;
  const existing = accounts.find((a) => a.kpub === kpub);
  if (existing) existing.label = label.trim();
  else accounts.push(normalizeAccount({ id: nowId(), label: label.trim(), kpub, addedAt: Date.now() }));
  saveState();
  render();
  loadListBalances();
}

/// Paste kpub takes what's on the clipboard at once (K b0f0a4e6): a valid kpub goes straight to
/// naming the account, anything else is a toast. Only a browser that won't read the clipboard
/// (no permission, no support) still gets the field to paste into.
async function pasteImport() {
  let clip = null;
  try { clip = (await navigator.clipboard.readText())?.trim() ?? ""; } catch { clip = null; }
  if (clip !== null) {
    if (beginMultisigImport(clip)) return;
    if (clip && validateKpub(clip)) { beginImport(clip); return; }
    deps.showToast?.("Not a valid kpub");
    return;
  }
  const input = await promptModal({
    title: "Enter kpub",
    message: "Paste the kpub exported from your KasSigner device. It contains no private key material.",
    label: "kpub",
    placeholder: "kpub...",
    initial: "",
    submitLabel: "Next",
    mono: true,
  });
  if (input) beginImport(input);
}

// --- kpub QR scanning -------------------------------------------------------
// Runs on the shared scanner in ui/qr-scan.js (jsQR frame decode, so it works in
// every browser, and it degrades to a typed kpub where the camera is unavailable).
// Any code closes the scanner, and one that isn't a kpub gets the same "Import Failed" as a
// pasted one (iOS QRScannerView -> beginImport).

async function startScan() {
  const value = await scanQrCode({
    title: "Scan a kpub",
    hint: "Line the kpub QR code up inside the square",
    manualTitle: "Enter the kpub",
    manualLabel: "kpub",
    manualPlaceholder: "kpub...",
    manualHint: "Paste the kpub exported from your KasSigner device. It contains no private key material.",
    mono: true,
  });
  if (value) beginImport(value);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/// An account card's buttons (K b49a021d ColdStorageAccountCard): Copy kpub, kpub QR, Rename (in
/// place) and Alerts On / Off.
async function handleAccountMenuAction(action, id) {
  const account = accounts.find((a) => a.id === id);
  if (!account) return;
  if (action === "copy") {
    copyKpub(account.kpub);
  } else if (action === "qr") {
    await openKpubQrModal(account);
  } else if (action === "notify") {
    // Stored with the account, per wallet; older records read as on (iOS ba352a2). This account's
    // receives alone.
    account.receiveNotifications = account.receiveNotifications === false;
    saveState();
    coldWatchedCache.fingerprint = "";
    render();
    deps.showToast?.(coldAlertsToast(account.receiveNotifications !== false));
    // the closed-app push list follows the switch (K 428a797b)
    deps.onWatchedAddressesChanged?.();
  } else if (action === "rename") {
    renameAccountInPlace(account);
  }
}

/// Rename on an account card, in place (K b49a021d): the name becomes a field, each keystroke saved;
/// an empty name keeps the old one.
function renameAccountInPlace(account) {
  const card = rootEl?.querySelector(`[data-cold-account-card="${CSS.escape(account.id)}"]`);
  startInlineRename(card, {
    key: `cold-account:${account.id}`,
    current: account.label,
    placeholder: account.label,
    onChange: (text) => {
      // the account as it is now: the name is typed over time, across background re-reads
      const live = liveAccount(account.id);
      const name = coldAccountRenameValue(text);
      if (!live || !name || name === live.label) return;
      live.label = name;
      saveState();
      // the notifications name the account (listColdWatchedAddresses)
      coldWatchedCache.fingerprint = "";
    },
    onDone: () => render(),
  });
}

async function handleAddressAction(action, index) {
  const account = activeAccount();
  const entry = detailEntries.find((e) => e.index === index);
  if (!account || !entry) return;
  if (action === "copy") {
    navigator.clipboard?.writeText(entry.address);
    deps.showToast?.(deps.addressCopiedToastText ? deps.addressCopiedToastText(entry.address) : "Address copied to clipboard.");
  } else if (action === "qr") {
    openQrModal(account, entry);
  } else if (action === "hide") {
    // An address holding Kaspa stays on the list (K b49a021d hideAddress). The card's balance may be
    // stale, so hiding asks the node again and fails closed: an error or a balance refuses it (iOS
    // setAddressHidden).
    const refusal = coldHideRefusal(entry.balanceSompi);
    if (refusal) { deps.showToast?.(refusal); return; }
    if (!(await addressConfirmedEmpty(entry.address))) {
      deps.showToast?.("This address can't be hidden right now.");
      return;
    }
    const live = liveActiveAccount(account.id);
    if (!live) return;
    // a quantum row files under its index now (K 961fc05a currentIndex)
    const at = currentIndexOf(live, entry);
    if (at === null) return;
    if (!live.hidden.map(Number).includes(at)) live.hidden.push(at);
    saveState();
    coldWatchedCache.fingerprint = "";
    // Updated in place - the row just leaves the list; nothing else needs fetching again.
    render();
    deps.showToast?.("Address hidden. Re-enable it in Address Visibility.");
  } else if (action === "rename") {
    // In place (K b49a021d), as Manage Addresses: the card's name becomes a field starting from the
    // address's own label, each keystroke saved; empty goes back to the default name.
    const card = rootEl?.querySelector(`[data-cold-address-row="${index}"]`);
    startInlineRename(card, {
      key: `cold:${account.id}:${entry.address}`,
      current: String(account.labels?.[index] ?? account.labels?.[String(index)] ?? ""),
      placeholder: isColdQuantumIndex(index)
        ? quantumDefaultLabel(account.quantumAddresses?.[index - COLD_QUANTUM_INDEX_BASE]?.chain, account.quantumAddresses?.[index - COLD_QUANTUM_INDEX_BASE]?.unitIndex)
        : `Address #${index}`,
      onChange: (text) => {
        // the account as it is now: the name is typed over time, across background re-reads
        const live = liveActiveAccount(account.id);
        if (!live) return;
        // a quantum row files under its index now (K 961fc05a currentIndex)
        const at = currentIndexOf(live, entry);
        if (at === null) return;
        const trimmed = String(text || "").trim();
        if (trimmed) live.labels[at] = trimmed;
        else { delete live.labels[at]; delete live.labels[String(at)]; }
        saveState();
      },
      onDone: () => render(),
    });
  } else if (action === "edit-number" && isColdQuantumIndex(index)) {
    // Edit Address Number (K ColdQuantumAddressNumberSheet): the stored record, not the row.
    const record = account.quantumAddresses.find((q) => q.address === String(entry.address).toLowerCase());
    if (!record) return;
    openColdSheet({
      kind: "quantum-number",
      form: { address: record.address, number: Number.isInteger(record.unitIndex) ? String(record.unitIndex) : "", chain: record.chain, error: null },
    });
  } else if (action === "stop-watching" && isColdQuantumIndex(index)) {
    // With coins on it, only after saying so: they stay on chain, on the unit (K 961fc05a). A balance
    // the read couldn't learn may be coins: asked first too (K e0ecf6ec).
    const balanceUnknown = entry.balanceSompi === null || entry.balanceSompi === undefined;
    if (balanceUnknown || (entry.balanceSompi || 0) > 0) {
      const confirmed = await confirmModal({
        title: "Stop Watching This Address?",
        message: balanceUnknown
          ? "K couldn't read this address's balance just now. Any Kaspa on it stays on chain at this address, on your KasSigner; K only stops showing it. Scan the address again from KasSigner to watch it again."
          : `Its ${fmtKasExact(entry.balanceSompi)} ${KAS_UNIT} stay on chain at this address, on your KasSigner; K only stops showing them. Scan the address again from KasSigner to watch it again.`,
        okLabel: "Stop Watching",
      });
      if (!confirmed) return;
    }
    const live = liveActiveAccount(account.id);
    if (!live) return;
    removeQuantumAddress(live, entry.address);
    if (activeAddressIndex !== null) activeAddressIndex = null;
    detailEntries = detailEntries.filter((e) => e.address !== entry.address);
    render();
    loadDetail();
  }
}

async function runAddressAction(kind) {
  const account = activeAccount();
  if (!account || detailBusy) return;
  detailBusy = kind;
  render();
  try {
    if (kind === "generate") {
      // Recycling-aware, mirroring the spending chain's Generate: pick the LOWEST index
      // that is truly unused (zero balance, no on-chain history), un-hiding it if the
      // checklist had hidden it — only when every index is spoken for does the chain
      // extend by one.
      // The candidate must be HIDDEN as well as unused. Without that check the lowest unused
      // index, once revealed, satisfies every test again on the next press - so Generate kept
      // picking the same row that was already on the list and appeared to do nothing at all.
      // `detailEntries` only holds the VISIBLE rows, so the hidden ones have to be derived here.
      const hiddenSet = new Set(account.hidden.map(Number));
      let pick = null;
      const hiddenIndices = [...hiddenSet].filter((i) => i <= account.maxIndex).sort((a, b) => a - b);
      for (const index of hiddenIndices) {
        let address;
        try { address = deriveReceiveAddresses(account.kpub, index, index + 1)[0]; }
        catch { continue; }
        if (!address) continue;
        // Recycle only on a CONFIRMED-unused answer: a failed probe skips the index, because
        // extending the chain is always safe and recycling an unknown one is not.
        let balance = balanceCache.get(address);
        if (balance === undefined) {
          try { balance = await fetchBalance(address); }
          catch { continue; }
          balanceCache.set(address, balance);
        }
        if (activeAccountId !== account.id) return;
        if ((balance || 0) > 0) continue;
        // Recycle only on a CONFIRMED-unused probe (iOS lowestUnusedAddress): true is used, and
        // null - the probe failed - skips the index too.
        const used = await addressHasHistory(address);
        if (activeAccountId !== account.id) return;
        if (used !== false) continue;
        pick = index;
        break;
      }
      // Written into the account as it is NOW (audit 2026-11-27): the probes awaited the node, and a
      // background re-read may have refreshed it, another row been hidden, or it been removed.
      const live = liveActiveAccount(account.id);
      if (!live) return;
      if (pick === null) {
        live.maxIndex += 1;
        pick = live.maxIndex;
      }
      const latestHidden = new Set(live.hidden.map(Number));
      latestHidden.delete(pick);
      live.hidden = [...latestHidden];
      saveState();
      coldWatchedCache.fingerprint = "";
      await loadDetail();
      deps.showToast?.(`Address #${pick} is ready.`);
    } else if (kind === "discover") {
      // K b49a021d (a pull on the list there; a button at the top right here): the count shows under
      // the Total Balance while it runs, and the result as a toast.
      detailDiscoveryProgress = { checkingIndex: 0, foundCount: 0 };
      render();
      const found = await discoverAddresses(account, (progress) => {
        if (activeAccountId !== account.id) return;
        detailDiscoveryProgress = progress;
        const status = rootEl?.querySelector("[data-cold-discover-status]");
        if (status) status.innerHTML = discoverStatusInnerHtml();
      });
      detailDiscoveryProgress = null;
      if (activeAccountId !== account.id) return;
      await loadDetail();
      // The COUNT of addresses holding a balance or a username (iOS discoverAddresses' summary); never "none found" when
      // the balances couldn't be read (K f5def5c8)
      deps.showToast?.(coldDiscoveryBalancesUnavailable ? "Please check your network connection and try again." : coldDiscoverySummary(found));
    } else if (kind === "refresh") {
      await loadDetail({ useCache: false });
    }
  } finally {
    if (activeAccountId === account.id) {
      detailBusy = null;
      render();
    }
  }
}

/// The account card's trash (K b49a021d): asks first, then removes the account from K's watch list.
/// The trash's Remove, answered in its panel.
function removeAccount(id) {
  const live = liveAccount(id);
  if (!live) return;
  accounts = accounts.filter((a) => a.id !== live.id);
  saveState();
  dropPersistedAccountCache(live.id);
  listBalances.delete(live.id);
  // its coin labels go too (KaPay 5848fb0) - unless another account here watches the same key
  if (!accounts.some((a) => a.kpub === live.kpub)) dropColdUtxoLabelsFor(live);
  // a quantum address's coin labels go with the last account watching it (K 961fc05a)
  dropColdQuantumUtxoLabels(live);
  coldWatchedCache.fingerprint = "";
  deps.onWatchedAddressesChanged?.();
  if (activeAccountId === live.id) {
    saveColdSpot(null);
    activeAccountId = null;
    activeAddressIndex = null;
  }
  render();
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

// Every address (0..maxIndex) of every imported cold-storage account for the
// active wallet, with its owning account's label — consumed by app.js's
// Address Activity notifier (watched set + notification wording). Reads
// persisted state directly so it works even before the Cold Storage tab has
// been opened. Cached by account fingerprint (kpub derivation isn't free).
const coldWatchedCache = { fingerprint: "", list: [] };
/// Opens the Cold Storage account that owns `address`, for a notification click to land
/// somewhere useful. Returns false when no account owns it, so the caller can fall back.
export function openColdAccountForAddress(address) {
  if (!deps) return false;
  loadState();
  const target = String(address || "").trim();
  if (!target) return false;
  for (const account of accounts) {
    if ((account.quantumAddresses || []).some((q) => q.address === target.toLowerCase())) {
      openAccount(account.id);
      return true;
    }
    try {
      const derived = deriveReceiveAddresses(account.kpub, 0, account.maxIndex + 1);
      if (!derived.includes(target)) continue;
      openAccount(account.id);
      return true;
    } catch { /* a bad kpub owns nothing */ }
  }
  return false;
}

/// Opens a watched Cold Storage address on its History tab (iOS 13046ad
/// ColdStorageAddressTransactionHistoryView, for a tapped "Received" notification). The caller
/// puts the Cold Storage tab up first. Resolves false when no account owns the address.
export async function openColdAddressHistory(address) {
  if (!deps) return false;
  loadState();
  const target = String(address || "").trim();
  if (!target) return false;
  // a multisig wallet's: its page
  const multisig = (deps.multisigWatched?.() || []).find((entry) => entry.address === target);
  if (multisig) { openMultisigWallet(multisig.walletId); return true; }
  if (activeMultisigId) openMultisigWallet(null);
  for (const account of accounts) {
    let derived = [];
    try { derived = deriveReceiveAddresses(account.kpub, 0, account.maxIndex + 1); } catch { derived = []; }
    // a quantum address added by scan sits at base + its place (K 961fc05a)
    const index = derived.includes(target) ? derived.indexOf(target) : quantumIndexOf(account.quantumAddresses, target);
    if (index === null || index < 0) continue;
    // A screen left open on another address must not repaint as this account's address.
    activeAddressIndex = null;
    const opening = openAccount(account.id);
    // loadDetail fills detailEntries before its first await, so the address screen opens now
    // rather than after every balance lands; an account still being discovered gets it after.
    if (!detailEntries.some((e) => e.index === index)) await opening;
    if (activeAccountId !== account.id || activeAddressIndex !== null) return true; // moved on meanwhile
    await openAddressScreen(index);
    return true;
  }
  return false;
}

/** Every Cold Storage address, its accounts' and its multisig wallets' (`walletId`), those last: a list with a
 *  limit keeps the everyday ones. */
export function listColdWatchedAddresses() {
  if (!deps) return [];
  const multisig = deps.multisigWatched?.() || [];
  const own = listAccountAddresses();
  return multisig.length ? [...own, ...multisig] : own;
}
function listAccountAddresses() {
  // Read into a local (audit 2026-11-27): app.js asks every 30-60 s, and replacing the live
  // accounts here left any action holding one (Discover, Generate, a rename, a confirm) saving
  // into a detached copy or quietly giving up.
  const stored = readStoredAccounts();
  const fingerprint = `${deps.engine?.address || ""}|${stored.map((a) => `${a.id}:${a.maxIndex}:${a.hidden.join(".")}:${(a.quantumAddresses || []).map((q) => q.address).join("+")}`).join(",")}`;
  if (coldWatchedCache.fingerprint === fingerprint) return coldWatchedCache.list;
  const list = [];
  for (const account of stored) {
    // `hidden`: still ours (the self-send check), but only the addresses on screen notify
    // (K 428a797b AddressActivityNotifier watches the visible ones).
    const hidden = new Set(account.hidden.map(Number));
    try {
      const addresses = deriveReceiveAddresses(account.kpub, 0, account.maxIndex + 1);
      addresses.forEach((address, index) => list.push({ address, index, label: account.label, notify: account.receiveNotifications !== false, hidden: hidden.has(index) }));
    } catch { /* a bad kpub just contributes nothing */ }
    // the KasSigner quantum addresses added by scan, after the derived ones (K 961fc05a): watched
    // for Received KAS like the rest
    (account.quantumAddresses || []).forEach((q, position) => {
      const index = COLD_QUANTUM_INDEX_BASE + position;
      list.push({ address: q.address, index, label: account.label, notify: account.receiveNotifications !== false, hidden: hidden.has(index) });
    });
  }
  coldWatchedCache.fingerprint = fingerprint;
  coldWatchedCache.list = list;
  return list;
}

/** How many Cold Storage accounts are watched, for Wallet's square. */
export function coldStorageAccountCount() {
  return accounts.length + multisigWalletCount();
}

/** Coin labels of addresses nothing here watches any more (a multisig wallet's, once it's removed). */
export function dropColdUtxoLabelsOf(addresses) {
  const map = loadColdUtxoLabelsMap();
  if (!addresses.some((address) => map[address])) return;
  for (const address of addresses) delete map[address];
  try { localStorage.setItem(deps.accountScopedKey(COLD_UTXO_LABELS_KEY), JSON.stringify(map)); } catch { /* kept */ }
}

export function refreshColdStorage() {
  if (activeMultisigId) { multisigWalletShown(activeMultisigId); render(); return; }
  if (activeAccountId && detailEntries.length === 0) loadDetail();
  else if (!activeAccountId) loadListBalances(); // paints the list, then the live balances
  else render();
}

/// An own address's balance moved (iOS .ownAddressActivity / .ownAddressUtxoActivity, which the
/// detail screen listens to): the open account reloads its balances, so funds show without a
/// manual refresh. Cached figures paint first, so the list does not blank.
export function refreshColdStorageOnActivity() {
  if (deps && activeMultisigId && rootEl?.isConnected) { multisigReloadAfterActivity(); return; }
  if (!deps || !activeAccountId || showingVisibility || detailBusy) return;
  coldReloadAfterActivity();
}
const multisigReloadAfterActivity = coldActivityReloader(async () => { if (activeMultisigId) multisigWalletShown(activeMultisigId); });
/// One reload a second after the last notice, never cutting short one in progress (K 01f71184 C4).
const coldReloadAfterActivity = coldActivityReloader(async () => {
  if (!deps || !activeAccountId || showingVisibility || detailBusy) return;
  await loadDetail();
});

export function resetColdStorageForAccount() {
  closeActiveScanner();
  closeSendFlow();
  finishInputModal(null);
  finishConfirmModal(false);
  closeQrModal();
  closeKpubQrScreen();
  activeAccountId = null;
  activeMultisigId = null;
  multisigAddress = null;
  activeAddressIndex = null;
  showingVisibility = false;
  detailEntries = [];
  // the spent marks only grow while an account shows; another account reads its own (K ad71d70b)
  detailQuantumSpent = new Set();
  detailBusy = null;
  detailDiscoveryProgress = null;
  detailToken += 1;
  addrToken += 1;
  listBalances.clear();
  loadState();
  render();
  loadListBalances();
}

export function initColdStorage(dependencies) {
  deps = dependencies;
  rootEl = document.querySelector("[data-cold-root]");
  loadState();
  buildModals();

  rootEl?.addEventListener("click", async (event) => {
    if (handleMultisigClick(event, { root: rootEl, open: openMultisigWallet, openAddress: openMultisigAddress, repaint: () => render() })) return;
    // --- the account cards' buttons (K b49a021d ColdStorageAccountCard) ---
    const accountAction = event.target.closest("[data-cold-account-action]");
    if (accountAction) {
      closeAllColdMenus();
      handleAccountMenuAction(accountAction.dataset.coldAccountAction, accountAction.dataset.id);
      return;
    }
    // --- the address cards' buttons (K b49a021d ManagedAddressCard) ---
    const hideButton = event.target.closest("[data-cold-addr-hide]");
    if (hideButton) { handleAddressAction("hide", Number(hideButton.dataset.coldAddrHide)); return; }
    const cardAction = event.target.closest("[data-cold-card-action]");
    if (cardAction) {
      if (cardAction.disabled) return;
      const index = Number(cardAction.dataset.index);
      const kind = cardAction.dataset.coldCardAction;
      if (kind === "send") openSendFlow({ compound: false, index });
      else if (kind === "receive") {
        const account = activeAccount();
        const entry = detailEntries.find((e) => e.index === index);
        if (account && entry) openQrModal(account, entry);
      } else handleAddressAction(kind, index);
      return;
    }
    if (event.target.closest("[data-cold-discover]")) { runAddressAction("discover"); return; }

    // --- navigation + simple buttons ---
    const open = event.target.closest("[data-cold-open]");
    if (open) { openAccount(open.dataset.coldOpen); return; }
    if (event.target.closest("[data-cold-back]")) {
      detailToken += 1;
      addrToken += 1;
      activeAccountId = null;
      activeAddressIndex = null;
      showingVisibility = false;
      detailEntries = [];
      detailBusy = null;
      detailDiscoveryProgress = null;
      saveColdSpot(null);
      render();
      // the cards' balances: the last known at once, then live
      loadListBalances();
      return;
    }
    if (event.target.closest("[data-cold-open-visibility]")) {
      showingVisibility = true;
      visibilityPage = 0;
      // Every open starts from live data: any action since the last visit (generate,
      // discover, a send landing, a compound) may have changed balances/usage.
      visUsageCache.clear();
      render();
      return;
    }
    if (event.target.closest("[data-cold-vis-done]")) {
      showingVisibility = false;
      // loadDetail re-renders instantly from cached balances, so the edits (including a
      // maxIndex the pager may have extended) show the moment Done is clicked.
      loadDetail();
      return;
    }
    if (event.target.closest("[data-cold-vis-prev]")) {
      if (visibilityPage > 0) { visibilityPage -= 1; renderVisibility(); }
      return;
    }
    if (event.target.closest("[data-cold-vis-next]")) {
      visibilityPage += 1;
      renderVisibility();
      return;
    }
    const visQRow = event.target.closest("[data-cold-vis-qrow]");
    if (visQRow) { toggleQuantumVisibility(visQRow.dataset.coldVisQrow || ""); return; }
    const visRow = event.target.closest("[data-cold-vis-row]");
    if (visRow) {
      toggleVisibilityRow(Number(visRow.dataset.coldVisRow), visRow.dataset.address || "");
      return;
    }
    if (event.target.closest("[data-cold-txs-retry]") || event.target.closest("[data-cold-utxos-retry]") || event.target.closest("[data-cold-addr-refresh]")) {
      if (activeAddressIndex !== null) refreshAddressScreen();
      return;
    }
    if (event.target.closest("[data-cold-paste]")) { pasteImport(); return; }
    if (event.target.closest("[data-cold-scan]")) { startScan(); return; }
    const addrOpen = event.target.closest("[data-cold-addr-open]");
    if (addrOpen) { openAddressScreen(Number(addrOpen.dataset.coldAddrOpen)); return; }

    // --- per-address screen ---
    if (event.target.closest("[data-cold-addr-back]")) {
      addrToken += 1;
      if (multisigAddress) { multisigAddress = null; render(); return; }
      activeAddressIndex = null;
      saveColdSpot({ accountId: activeAccountId, addressIndex: null });
      render();
      return;
    }
    const tab = event.target.closest("[data-cold-tab]");
    if (tab) { addressTab = COLD_ADDRESS_PAGES.some(([id]) => id === tab.dataset.cycleNext) ? tab.dataset.cycleNext : "transactions"; render(); return; }
    if (event.target.closest("[data-cold-compound]")) { openSendFlow({ compound: true }); return; }
    const txRow = event.target.closest("[data-cold-tx]");
    if (txRow) {
      const txId = txRow.dataset.coldTx;
      if (!txId) return;
      openColdSheet({
        kind: "transaction",
        tx: {
          txId,
          outgoing: txRow.dataset.coldTxOut === "1",
          amountSompi: txRow.dataset.coldTxAmount ? Number(txRow.dataset.coldTxAmount) : null,
          blockTime: txRow.dataset.coldTxTime ? Number(txRow.dataset.coldTxTime) : null,
        },
      });
      return;
    }
    const utxoRename = event.target.closest("[data-cold-utxo-rename]");
    if (utxoRename) {
      const entry = addressOnScreen();
      if (!entry) return;
      const key = utxoRename.dataset.coldUtxoRename;
      const current = coldUtxoLabels(entry.address)[key] || "";
      // iOS RenameSheet: "Rename UTXO" over the outpoint, a Name that cannot be saved blank.
      const label = await promptModal({
        title: "Rename UTXO",
        message: key,
        label: "Name",
        initial: current,
      });
      if (label === null) return;
      setColdUtxoLabel(entry.address, key, label);
      render();
    }
  });

  // A card's body is a button for the keyboard too: Enter or Space opens it (its own buttons and
  // the rename field keep their keys).
  rootEl?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (!event.target.matches?.(".address-card-body[data-cold-open], .address-card-body[data-cold-addr-open], .address-card-body[data-msig-open], .address-card-body[data-msig-address]")) return;
    event.preventDefault();
    event.target.click();
  });

  // Swipe left to hide an address (K b49a021d, as Manage Addresses): touch only; an address
  // holding Kaspa refuses with a toast.
  if (rootEl) {
    detailRowSwipes = attachRowSwipes(rootEl, {
      rowAttr: "data-cold-address-row",
      enabled: () => Boolean(activeAccountId) && activeAddressIndex === null && !showingVisibility && !inlineRenameActive(),
      actionsFor: () => ({ left: [{ id: "hide", title: "Hide", icon: "eyeSlash", tint: "orange" }], right: [], fullLeft: true }),
      iconFor: (key) => ACTION_TILE_ICONS[key] || "",
      onAction(id) { handleAddressAction("hide", Number(id)); },
    });
  }

  // Click anywhere outside an open menu closes it.
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".spending-address-row-menu-wrap") && !event.target.closest(".cold-actions-wrap")) {
      closeAllColdMenus();
    }
  });

  render();
  // After a refresh, reopen the account/address screen that was on-screen before it —
  // openAccount/openAddressScreen refetch everything, so the restored spot is fresh.
  restoreColdSpot();
  loadListBalances();
}
