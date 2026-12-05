// Portfolio tab — desktop port of iOS 4.0's single continuous portfolio page: Robinhood-style
// portfolio picker cards (multi-portfolio, per account, today's change per card), iOS summary
// card (Holdings / Current Value / Total Invested / Total P&L / Avg. Buy Price), scrubbable
// KAS price chart with range selector, ledger-replayed Value Over Time chart, and a full
// buy/sell transaction ledger with an edit sheet, CoinMarketCap-compatible CSV import/export,
// and on-chain Kaspa address import. Charts are hand-drawn SVG — no chart library, matching
// the app's zero-dependency approach.

import {
  fetchKasPrice,
  fetchKasPriceHistory,
  baseDaysFor,
  cutPoints,
  yearToDateDays,
  CHART_PAIRS,
  fetchMarketPairHistory,
  dividePoints,
  peekKasPrice,
  peekKasPriceHistory,
  peekDailyPrices,
  fetchKasMarketStats,
  peekKasMarketStats,
  resolveDailyPrices,
  resolveDailyPriceSingle,
  isBeyondPriceHistory,
  utcDayKey,
  PRICE_REQUEST_SPACING_MS,
} from "../engine/prices.js";
import { getEndpoint } from "../engine/endpoints.js";
import { ADDRESS_PREFIX, ADDRESS_HRP, KAS_UNIT, isValidKaspaAddress } from "../engine/network.js";
import { looksLikeName, notFoundMessage } from "../engine/name-services.js";
import { closeActiveScanner, scanKaspaAddress } from "./qr-scan.js";
import { saveFile } from "./save-file.js";
import { transactionBelongsInHistory } from "../engine/sync.js";
import { isNextcloudConnected, uploadToKaChatFolder, downloadNextcloudText, openNextcloudFilePicker, notePortfolioChanged } from "./nextcloud.js";
import {
  PORTFOLIO_SEED_NAME, isPortfolioUuid, newPortfolioUuid, stampPortfolioChanges, mergePortfolioTombstones,
  mergePortfolioSync, portfolioSyncFromDesktop, portfolioSyncToDesktop, portfolioSyncFromArchive,
  portfolioSyncToArchive, portfolioSyncForArchive, portfolioSyncForUpload, isPortfolioSyncEmpty,
  portfolioCsvText, importPortfolioCsv, portfolioCsvImportMessage, PORTFOLIO_MAX_KAS,
  portfolioFiatCurrency, stampPortfolioFiatCurrency, portfolioFiatCurrencyMismatch, portfolioFeeFiatMismatch,
  PORTFOLIO_EMPTY_TEXT, portfolioSyncApplyable,
} from "./portfolio-sync.js";
import { readStoredSwapHistory, kaspaTxIdsHeldAsSwaps, portfolioKeysForKaspaTxId } from "./portfolio-swap-keys.js";
// Imported, not a string path: Vite only rewrites and emits assets it can SEE, and a path inside
// a template literal is invisible to it - which left this 404ing on the built site.
import kaspaLogoUrl from "./assets/kaspa-logo.png";
import { fiatDecimalsFor } from "./wallet-balance.js";
import "./portfolio-actions.css";
import { registerActionMenu, showActionMenu } from "./action-menu.js";
import { trendCardHtml } from "./trend-card.js";

const PORTFOLIO_KEY = "kachat-portfolios-v1"; // account-scoped: { activeId, portfolios: [{id, name, transactions: [...] }] }
// Network fees the portfolios' imported addresses paid (iOS PortfolioFeeRecord), stored per
// account BESIDE the ledger: [{ txId, portfolioId, sourceAddress, amountSompi, timestamp,
// fiatValue }] - fiatValue null until that day's price is known (the backfill fills it in).
const FEES_KEY = "kachat-portfolio-fees-v1";
// Portfolios and rows deleted on this account, [{ kind: "portfolio" | "transaction", id, deletedAt }]
// (ms), carried in an exported chat archive so importing one never brings them back (iOS 11f1548).
const TOMBSTONES_KEY = "kachat-portfolio-tombstones-v1";
const MAX_PORTFOLIOS = 5;
// Mirrors iOS PortfolioAddressImporter.priceUnavailableNote — rows the import couldn't price
// synchronously carry this note, show a warning icon, and are filled in by the background price
// backfill (the user can also set a price by hand via the edit sheet).
const PRICE_PENDING_NOTE = "Price loading, will fill in automatically";
// Sentinel written by builds before the background backfill existed. Still recognized so rows
// imported by an older version keep their warning icon and get backfilled too — same two-
// generation scheme as iOS's priceUnavailableNote / legacyPriceUnavailableNote.
const LEGACY_PRICE_UNAVAILABLE_NOTE = "Price unavailable — set manually";
// A day more than a year back, which the free price source no longer answers for: it stops waiting, and says so (K
// Extension audit 2026-12-05). Not a pending marker, so the backfill leaves it be.
const PRICE_TOO_OLD_NOTE = "No price for this day: set it by hand";

/** True when `notes` marks a row whose price is still pending (either sentinel generation), alone or after the
 *  row's transaction ID. */
function isPricePending(notes) {
  const text = String(notes || "");
  return text.endsWith(PRICE_PENDING_NOTE) || text.endsWith(LEGACY_PRICE_UNAVAILABLE_NOTE);
}
/** An entry from an address has its transaction ID as its note (K bbb15042, owner 2026-12-04), followed by the
 *  marker while its price is still loading. */
function importedNote(txId, pricePending) {
  return pricePending ? (txId ? `${txId} · ${PRICE_PENDING_NOTE}` : PRICE_PENDING_NOTE) : txId || null;
}
/** A note once the price is in: the marker gone, what came before it kept. */
function settledNote(notes) {
  let text = String(notes || "");
  for (const marker of [PRICE_PENDING_NOTE, LEGACY_PRICE_UNAVAILABLE_NOTE]) if (text.endsWith(marker)) text = text.slice(0, -marker.length);
  return text.replace(/^[·\s]+|[·\s]+$/g, "") || null;
}

// YTD is the days since 1 January, read when the buttons are drawn so it is right after midnight.
function ranges() {
  return [
    { days: 1, label: "1D" },
    { days: 7, label: "1W" },
    { days: 30, label: "1M" },
    { days: 90, label: "3M" },
    { days: yearToDateDays(), label: "YTD" },
    { days: 365, label: "1Y" },
    { days: 0, label: "All" },
  ];
}
// What the chart was last compared against (K 7e0a520b): bitcoin to start with, or VOO, gold or silver, picked in the
// panel beside the big number; a click on the number goes to it and back. Persisted on this device.
const CHART_PAIR_KEY = "kachat-portfolio-chart-pair";
let chartPair = (() => { try { const v = localStorage.getItem(CHART_PAIR_KEY); return CHART_PAIRS[v] ? v : "bitcoin"; } catch { return "bitcoin"; } })();
let pairActive = false;            // the big number is showing the pair right now
let pairSeries = null;             // { pair, baseDays, kas: [[ms, v]], latest } for the current base
let pairLoading = false;

let deps = null;
let rootEl = null;
// Kaspa's price chart, a screen of Wallet's (K a512e744: it left Portfolio); shown while `priceShown`.
let priceRootEl = null;
let priceShown = false;
let modalsEl = null;
let state = { activeId: null, portfolios: [] };
let fees = [];             // every portfolio's PortfolioFeeRecords for this account (FEES_KEY)
let tombstones = [];       // this account's deleted portfolios and rows (TOMBSTONES_KEY)
// This account has saved a portfolio list before (K 5213b7a2 hasSavedPortfolioList): an empty one
// is then every portfolio deleted, never seeded again.
let hasSavedList = false;
// The list as last saved (a deep copy: rows are edited in place), so a save can tell what changed
// (stamped) and what went (a tombstone) - iOS savedPortfolios / savedTransactions (11f1548).
let savedPortfolios = [];
let price = null;         // { price, change24h, currency, fetchedAt }
let history = [];          // [[ts, fiat]] for the selected range — resolved every render
let sevenDayHistory = [];  // fixed 7d window for per-card "today's change" (independent of range)
let valuePoints = [];      // ledger replay of `history` — rebuilt every render
// Session cache of fetched ranges for the CURRENT currency, so switching ranges (or coming back
// to one) repaints instantly instead of blanking while the network catches up. Cleared whenever
// the selected currency changes. Mirrors iOS PortfolioViewModel.priceHistoryCache.
let historyByRange = {};
let historyCurrency = null;
let rangeDays = 1; // iOS PortfolioViewModel.priceRangeDays starts on 1D
let loading = false;
let editingTx = null;      // null = closed; { id, currency } editing; { id: null, currency } adding
// null = closed; otherwise { busy, progress, input, resolving, resolvedAddress, resolvedDomain,
// notFound } — the username resolution state for the Add Kaspa Address sheet.
let addressImport = null;
// The running background price backfill loop's token (null: none). An account switch clears it,
// which retires that loop, so the next account's loop starts at once instead of waiting it out.
let priceBackfillTimer = null;
// "main" | "value" — which screen is showing. Kaspa's price chart is Wallet's (priceRootEl). The hashrate screen and its card left for
// the Explorer's Hashrate chart, Mining Estimate included (K 961fc05a, owner 2026-11-25).
let view = "main";

// Thousands grouping for a number being typed (iOS DecimalInputFormat): a six-figure amount
// arrives as "1200000" and has to be counted by eye. Regrouped after every keystroke, handed
// back ungrouped to whatever computes with it; the fraction is left exactly as typed.
const DECIMAL_SEPARATORS = (() => {
  try {
    const parts = new Intl.NumberFormat(undefined).formatToParts(1234.5);
    return {
      group: parts.find((p) => p.type === "group")?.value || ",",
      decimal: parts.find((p) => p.type === "decimal")?.value || ".",
    };
  } catch { return { group: ",", decimal: "." }; }
})();
function groupDecimalInput(text) {
  const { group, decimal } = DECIMAL_SEPARATORS;
  const normalized = String(text ?? "").split(group).join("");
  const idx = normalized.indexOf(decimal);
  const whole = idx >= 0 ? normalized.slice(0, idx) : normalized;
  const fraction = idx >= 0 ? normalized.slice(idx + 1) : null;
  const digits = whole.replace(/\D/g, "");
  if (!digits) return normalized;
  let formatted;
  try { formatted = BigInt(digits).toLocaleString(undefined); } catch { formatted = digits; }
  if (fraction !== null) return `${formatted}${decimal}${fraction}`;
  return normalized.endsWith(decimal) ? `${formatted}${decimal}` : formatted;
}
// A canonical "1234.5" (toFixed output) in the locale's grouped form.
function groupedFromCanonical(text) {
  return groupDecimalInput(String(text ?? "").replace(".", DECIMAL_SEPARATORS.decimal));
}
function decimalInputValue(text) {
  const { group, decimal } = DECIMAL_SEPARATORS;
  const bare = String(text ?? "").split(group).join("").replace(decimal, ".").replace(",", ".");
  const n = Number(bare);
  return Number.isFinite(n) ? n : null;
}
// Rewrites the field grouped while keeping the caret on the same digit.
function regroupField(input) {
  const before = input.value;
  const caret = input.selectionStart ?? before.length;
  const digitsBefore = before.slice(0, caret).replace(/[^\d]/g, "").length;
  const after = groupDecimalInput(before);
  if (after === before) return;
  input.value = after;
  let pos = 0, seen = 0;
  while (pos < after.length && seen < digitsBefore) { if (/\d/.test(after[pos])) seen += 1; pos += 1; }
  try { input.setSelectionRange(pos, pos); } catch {}
}
/// The converter's two fields. Only the one being TYPED IN is authoritative - the other is
/// derived - so a rounded value can never be fed back through the rate and drift (iOS
/// KasConverterCard keeps the same rule).
/// The order being edited, which is NOT the live one until Done - the same reason Customize Dock
/// edits a draft: committing on every arrow press would re-render the cards underneath the sheet.
let reorderDraft = [];
/// Which card's settings overlay is open, and which step of it.
let cardModalId = null;
let cardModalMode = "menu"; // "menu" | "rename" | "delete"
/// Multi-select over the transaction list (iOS's EditMode on PortfolioTransactionsView).
///
/// Deleting one transaction has always been a row-level x. Deleting the forty rows a bad CSV
/// import left behind was forty confirmations, which is why iOS grew a Select mode and why this
/// one exists.
let selecting = false;
let selectedTxIds = new Set();

function exitSelectMode() {
  selecting = false;
  selectedTxIds.clear();
}

/// Repaint just the two header controls that count. Toggling a row full-renders otherwise, which
/// throws away the scroll position on a long list - the exact list where this mode earns its keep.
function refreshSelectionUi() {
  const total = rootEl ? rootEl.querySelectorAll("[data-portfolio-tx-select]").length : 0;
  const all = rootEl?.querySelector("[data-portfolio-select-all]");
  const del = rootEl?.querySelector("[data-portfolio-delete-selected]");
  if (all) {
    const allPicked = total > 0 && selectedTxIds.size === total;
    all.innerHTML = allPicked ? CHECK_FILLED_SVG : CHECK_OUTLINE_SVG;
    all.setAttribute("aria-label", allPicked ? "Deselect all" : "Select all");
    all.title = allPicked ? "Deselect all" : "Select all";
  }
  if (del) {
    const count = del.querySelector("[data-portfolio-delete-count]");
    if (count) count.textContent = selectedTxIds.size ? String(selectedTxIds.size) : "";
    del.disabled = selectedTxIds.size === 0;
  }
}
let converterKas = "1";
let converterFiat = "";

// ---------------------------------------------------------------------------
// Selected currency
// ---------------------------------------------------------------------------
// The preference itself lives in ui/app.js (Settings > Appearance > Currency), which owns the
// picker, persists the choice under this key and fires `kachat:currency-changed` on every change.
// Portfolio is handed `currencyCode`/`currencySymbol` accessors and prefers them; the direct
// key read and the symbol table below stay as the fallback for wiring that predates them
// (app.js's own CURRENCIES table is not exported).
const CURRENCY_PREF_KEY = "kachat-currency-v1";
const CURRENCY_SYMBOLS = {
  usd: "$", eur: "€", gbp: "£", jpy: "¥", cny: "CN¥", aud: "A$", cad: "C$", chf: "CHF ",
  hkd: "HK$", inr: "₹", krw: "₩", sgd: "S$", nzd: "NZ$", mxn: "MX$", brl: "R$", rub: "₽",
  try: "₺", zar: "R", idr: "Rp", btc: "₿",
};

function currencyCode() {
  const fromDeps = deps?.currencyCode?.();
  if (fromDeps && CURRENCY_SYMBOLS[String(fromDeps).toLowerCase()]) return String(fromDeps).toLowerCase();
  try {
    const stored = String(localStorage.getItem(CURRENCY_PREF_KEY) || "").toLowerCase();
    if (CURRENCY_SYMBOLS[stored]) return stored;
  } catch { /* private mode */ }
  return "usd";
}

function currencySymbol() {
  return deps?.currencySymbol?.() || CURRENCY_SYMBOLS[currencyCode()] || "$";
}

// Each stored value keeps the currency it was recorded in (K e0ecf6ec, audit 2026-11-29 wallet 7)
// and is shown, edited and exported in it. Totals that would add two currencies together show "—"
// with "Some entries are in another currency." (MIXED_CURRENCY_NOTE); nothing is converted.
const MIXED_CURRENCY_NOTE = "Some entries are in another currency.";
const MIXED_CURRENCY_DASH = "—";
/// Under Value Over Time's figures while any row's price is still loading (K f5def5c8).
const PRICES_LOADING_NOTE = "Some prices are still loading.";
/** The currency a row's (or fee's) value is in: its own, else the app's (a row saved before it
 *  carried one is stamped on load). */
function rowCurrencyOf(row) {
  return portfolioFiatCurrency(row?.fiatCurrency) || currencyCode();
}
/** A row's value for its line, in the currency it was recorded in (K e0ecf6ec). */
function rowFiatText(row) {
  if (amountsHidden) return MASKED_AMOUNT;
  return currencyText(Number(row?.fiatValue) || 0, rowCurrencyOf(row));
}
/** K e0ecf6ec hasFiatCurrencyMismatch over `transactions` against the app currency. */
function hasFiatCurrencyMismatch(transactions) {
  return portfolioFiatCurrencyMismatch(transactions, currencyCode(), (tx) => isPricePending(tx.notes));
}


/** A new portfolio or row id: an uppercase UUID, as iOS writes them (the backup matches portfolio
 *  deletions by that string). */
function nowId() {
  return newPortfolioUuid();
}

// ---------------------------------------------------------------------------
// Persistence (per account)
// ---------------------------------------------------------------------------

function loadState() {
  loadFees();
  loadTombstones();
  state = { activeId: null, portfolios: [] };
  hasSavedList = false;
  try {
    const parsed = JSON.parse(localStorage.getItem(deps.accountScopedKey(PORTFOLIO_KEY)) || "null");
    // An empty saved list is real: every portfolio was deleted (K 5213b7a2, owner 2026-12-01).
    if (Array.isArray(parsed?.portfolios)) {
      state = { ...parsed, activeId: parsed.activeId ?? null, portfolios: parsed.portfolios };
      hasSavedList = true;
    }
  } catch { /* fall through */ }
  if (migrateForSync()) writeState();
  // rows saved before each value carried its currency are in the one counted in now (audit
  // 2026-11-29 wallet 7); not an edit, so nothing is stamped
  if (stampPortfolioFiatCurrency(state.portfolios, fees, currencyCode())) {
    writeState();
    try { localStorage.setItem(deps.accountScopedKey(FEES_KEY), JSON.stringify(fees)); } catch { /* quota */ }
  }
  savedPortfolios = snapshotPortfolios();
  fillTransactionIdNotesOnce();
}

/** Entries imported from an address before their note held the transaction ID get it, once (K bbb15042
 *  fillTransactionIdNotesOnce): only where the note is empty, or still the price marker. */
const TXID_NOTES_KEY = "kachat-portfolio-txid-notes-v1";
function fillTransactionIdNotesOnce() {
  if (!hasSavedList) return;
  const key = deps.accountScopedKey(TXID_NOTES_KEY);
  try { if (localStorage.getItem(key)) return; } catch { return; }
  let changed = false;
  for (const portfolio of state.portfolios) {
    for (const tx of portfolio.transactions || []) {
      if (!tx.sourceAddress || !/^[0-9a-f]{64}$/i.test(String(tx.sourceTxId || "")) || settledNote(tx.notes)) continue;
      tx.notes = importedNote(tx.sourceTxId, isPricePending(tx.notes));
      changed = true;
    }
  }
  if (changed) saveState();
  try { localStorage.setItem(key, "1"); } catch { /* quota: tried again next time, and finds nothing to do */ }
}

/** Once per stored list, before sync reads it (iOS 11f1548): every portfolio gets a createdAt and
 *  an uppercase UUID id (fees and the active id follow it), every row a UUID id. Not an edit, so
 *  nothing is stamped. True when anything changed. */
function migrateForSync() {
  let changed = false;
  const renamed = new Map();
  const now = Date.now();
  for (const portfolio of state.portfolios) {
    const raw = String(portfolio.id ?? "");
    const id = isPortfolioUuid(raw) ? raw.toUpperCase() : nowId();
    if (id !== raw) { renamed.set(raw, id); portfolio.id = id; changed = true; }
    if (!Number.isFinite(Number(portfolio.createdAt)) || Number(portfolio.createdAt) <= 0) { portfolio.createdAt = now; changed = true; }
    for (const tx of portfolio.transactions || []) {
      if (!isPortfolioUuid(tx.id)) { tx.id = nowId(); changed = true; }
    }
  }
  if (renamed.has(String(state.activeId ?? ""))) state.activeId = renamed.get(String(state.activeId));
  let feesChanged = false;
  for (const fee of fees) {
    const raw = String(fee.portfolioId ?? "");
    const id = renamed.get(raw) || (isPortfolioUuid(raw) ? raw.toUpperCase() : raw);
    if (id !== raw) { fee.portfolioId = id; feesChanged = true; }
  }
  if (feesChanged) { try { localStorage.setItem(deps.accountScopedKey(FEES_KEY), JSON.stringify(fees)); } catch { /* quota */ } }
  return changed;
}

function snapshotPortfolios() {
  return JSON.parse(JSON.stringify(state.portfolios));
}

function writeState() {
  localStorage.setItem(deps.accountScopedKey(PORTFOLIO_KEY), JSON.stringify(state));
  hasSavedList = true;
}

/// Saves the list: anything added, renamed, moved or edited is stamped and anything gone is recorded
/// as deleted (iOS 11f1548 PortfolioManager/PortfolioViewModel.persist). Picking the active portfolio
/// changes nothing here.
function saveState() {
  // a row added without a currency (a CSV import) is in the one counted in now
  stampPortfolioFiatCurrency(state.portfolios, [], currencyCode());
  const now = Date.now();
  const result = stampPortfolioChanges(savedPortfolios, state.portfolios, now);
  if (result.tombstones.length) {
    tombstones = mergePortfolioTombstones([tombstones, result.tombstones]);
    saveTombstones();
  }
  writeState();
  savedPortfolios = snapshotPortfolios();
  notePortfolioChanged();
}

function loadTombstones() {
  try {
    const parsed = JSON.parse(localStorage.getItem(deps.accountScopedKey(TOMBSTONES_KEY)) || "null");
    tombstones = Array.isArray(parsed) ? parsed : [];
  } catch { tombstones = []; }
}

function saveTombstones() {
  try { localStorage.setItem(deps.accountScopedKey(TOMBSTONES_KEY), JSON.stringify(tombstones)); } catch { /* quota */ }
}

function loadFees() {
  try {
    const parsed = JSON.parse(localStorage.getItem(deps.accountScopedKey(FEES_KEY)) || "null");
    fees = Array.isArray(parsed) ? parsed : [];
  } catch { fees = []; }
}

function saveFees() {
  stampPortfolioFiatCurrency([], fees, currencyCode());
  try { localStorage.setItem(deps.accountScopedKey(FEES_KEY), JSON.stringify(fees)); } catch { /* quota */ }
  notePortfolioChanged();
}

/// A deleted portfolio's fees go with it (iOS forgetPortfolio). Its rows already do: they live
/// inside the portfolio object, which is dropped from `state` before it is saved.
function forgetPortfolioFees(portfolioId) {
  const before = fees.length;
  fees = fees.filter((fee) => fee.portfolioId !== portfolioId);
  if (fees.length !== before) saveFees();
}

/** Seeds "Portfolio 1" only for a wallet that never saved a portfolio list (K 5213b7a2
 *  PortfolioManager.setCurrentWallet with PortfolioLedgerStore.hasSavedPortfolioList): an empty
 *  saved list means the person deleted every portfolio (owner, 2026-12-01), and it stays empty
 *  until they make one. Then points the active id at a portfolio that exists, or at none. */
function ensureDefaultPortfolio() {
  if (state.portfolios.length === 0 && !hasSavedList) seedPortfolio();
  fixActiveId();
}

/** "Portfolio 1" into an empty list, whatever was saved before (K seedDefaultPortfolioIfEmpty): a
 *  CSV import still makes one. The seed is written as is, never stamped: untouched, it stays out of
 *  the backup and gives way to the real list when one arrives (iOS 11f1548). */
function seedPortfolio() {
  if (state.portfolios.length) return;
  const p = { id: nowId(), name: PORTFOLIO_SEED_NAME, createdAt: Date.now(), transactions: [] };
  state.portfolios.push(p);
  state.activeId = p.id;
  writeState();
  savedPortfolios = snapshotPortfolios();
}

function fixActiveId() {
  if (!state.portfolios.length) { state.activeId = null; return; }
  if (!state.portfolios.some((p) => p.id === state.activeId)) state.activeId = state.portfolios[0].id;
}

/** The portfolio shown, or null when this account has none (every one deleted). */
function activePortfolio() {
  ensureDefaultPortfolio();
  return state.portfolios.find((p) => p.id === state.activeId) || null;
}

/** A new portfolio, made the active one (K PortfolioManager.addPortfolio): a blank name is
 *  "Portfolio <n>". Null when there are already MAX_PORTFOLIOS. */
function addPortfolio(name) {
  if (state.portfolios.length >= MAX_PORTFOLIOS) return null;
  const trimmed = String(name ?? "").trim();
  const p = { id: nowId(), name: trimmed || `Portfolio ${state.portfolios.length + 1}`, createdAt: Date.now(), transactions: [] };
  state.portfolios.push(p);
  state.activeId = p.id;
  exitSelectMode();
  saveState();
  return p;
}

// ---------------------------------------------------------------------------
// Pure math — direct ports of PortfolioViewModel's static functions
// ---------------------------------------------------------------------------

function computeSummary(transactions, priceUsd) {
  let holdingsKas = 0;
  let totalInvested = 0;
  let totalProceeds = 0;
  let totalBoughtKas = 0;
  let pendingPriceCount = 0;
  for (const tx of transactions) {
    const amount = Number(tx.amountKas) || 0;
    const fiat = Number(tx.fiatValue) || 0;
    // A transfer is your own KAS changing address: a record only, counted nowhere (iOS 7423330).
    if (tx.type === "transfer") continue;
    // A row whose price is still loading holds 0 for its money: it's in the holdings, but not in
    // what was paid or the average, and the figures built on them read "—" until it lands
    // (`pendingPriceCount`). Counted at 0, an import under CoinGecko's rate limit showed its whole
    // value as profit (K f5def5c8).
    const pending = isPricePending(tx.notes);
    if (pending) pendingPriceCount += 1;
    if (tx.type === "sell") {
      holdingsKas -= amount;
      if (!pending) totalProceeds += fiat;
    } else {
      holdingsKas += amount;
      if (pending) continue;
      totalInvested += fiat;
      totalBoughtKas += amount;
    }
  }
  const currentValue = holdingsKas * (priceUsd || 0);
  const totalPL = (currentValue + totalProceeds) - totalInvested;
  const totalPLPercent = totalInvested > 0 ? (totalPL / totalInvested) * 100 : 0;
  const averageBuyPriceUsd = totalBoughtKas > 0 ? totalInvested / totalBoughtKas : null;
  // a buy or sell in another currency: Invested, P&L, its percent and Avg. Buy Price would add two
  // currencies together, so they show "—"; Holdings and Current Value don't depend on it (K e0ecf6ec)
  const fiatCurrencyMismatch = hasFiatCurrencyMismatch(transactions);
  return { holdingsKas, totalInvested, totalProceeds, currentValue, totalPL, totalPLPercent, averageBuyPriceUsd, fiatCurrencyMismatch, pendingPriceCount };
}

/** Replays the ledger against each price point to get holdings *as of that moment* — a
 *  buy/sell partway through the window changes the curve's shape from that point on, not
 *  retroactively. A transaction exactly at a point's timestamp counts as included. */
function computeValueHistory(transactions, pricePoints) {
  if (!pricePoints?.length) return [];
  const sorted = [...transactions].sort((a, b) => a.timestamp - b.timestamp);
  let holdings = 0;
  let txIndex = 0;
  return pricePoints.map(([ts, p]) => {
    while (txIndex < sorted.length && sorted[txIndex].timestamp <= ts) {
      const tx = sorted[txIndex];
      if (tx.type !== "transfer") holdings += (tx.type === "sell" ? -1 : 1) * (Number(tx.amountKas) || 0);
      txIndex += 1;
    }
    return [ts, holdings * p];
  });
}

/** Sompi as an integer, so FIFO lots subtract exactly rather than drifting in float KAS. */
function toSompi(amountKas) {
  return Math.round((Number(amountKas) || 0) * 1e8);
}

/** FIFO realized profit and loss for the sells dated in `year` (iOS computeRealizedPL). Every
 *  buy, from any year, is a lot; each sell, from any year, takes from the oldest lots first - so
 *  a sale this year is matched against whatever was still held - but only this year's sells add
 *  to the result. Same timestamp: the buy goes first. A sell larger than the lots left counts the
 *  rest at zero cost (`uncoveredKas`). Transfers are skipped: their cost stays with the KAS. */
function computeRealizedPL(transactions, year) {
  const result = { year, proceeds: 0, costBasis: 0, sellCount: 0, uncoveredKas: 0, pendingPriceCount: 0, amount: 0, fiatCurrencyMismatch: false };
  const lots = [];
  let lotStart = 0;
  let uncoveredSompi = 0;
  const ordered = [...transactions].sort((a, b) => {
    if (a.timestamp === b.timestamp) return (a.type === "buy" && b.type === "sell") ? -1 : (a.type === "sell" && b.type === "buy") ? 1 : 0;
    return a.timestamp - b.timestamp;
  });
  for (const tx of ordered) {
    const sompi = toSompi(tx.amountKas);
    const fiat = Number(tx.fiatValue) || 0;
    const pending = isPricePending(tx.notes);
    if (tx.type === "buy") {
      if (sompi <= 0) continue;
      lots.push({ sompi, costPerSompi: fiat / sompi });
      if (pending) result.pendingPriceCount += 1;
    } else if (tx.type === "sell") {
      let remaining = sompi;
      let cost = 0;
      while (remaining > 0 && lotStart < lots.length) {
        const take = Math.min(remaining, lots[lotStart].sompi);
        cost += take * lots[lotStart].costPerSompi;
        lots[lotStart].sompi -= take;
        remaining -= take;
        if (lots[lotStart].sompi === 0) lotStart += 1;
      }
      if (new Date(tx.timestamp).getFullYear() !== year) continue;
      result.proceeds += fiat;
      result.costBasis += cost;
      result.sellCount += 1;
      uncoveredSompi += Math.max(remaining, 0);
      if (pending) result.pendingPriceCount += 1;
    }
    // transfer: your own KAS changing address - not a sale, and its cost stays with it.
  }
  result.uncoveredKas = uncoveredSompi / 1e8;
  result.amount = result.proceeds - result.costBasis;
  // a buy or sell in another currency: the sums would mix the two, so the card shows "—" (K e0ecf6ec)
  result.fiatCurrencyMismatch = hasFiatCurrencyMismatch(transactions);
  return result;
}

/** The Fees Spent card's numbers for one portfolio (iOS feeSummary). */
function computeFeeSummary(portfolioId) {
  const summary = { totalKas: 0, totalFiat: 0, count: 0, unpricedCount: 0, fiatCurrencyMismatch: false };
  const currency = currencyCode();
  for (const fee of fees) {
    if (fee.portfolioId !== portfolioId) continue;
    summary.totalKas += (Number(fee.amountSompi) || 0) / 1e8;
    summary.count += 1;
    if (Number.isFinite(fee.fiatValue)) {
      summary.totalFiat += fee.fiatValue;
      // a priced fee in another currency: the total isn't one figure, so it shows "—" (K e0ecf6ec)
      if (portfolioFeeFiatMismatch(fee, currency)) summary.fiatCurrencyMismatch = true;
    } else {
      summary.unpricedCount += 1;
    }
  }
  return summary;
}

/** Real today-only $ and % change: latest value sample minus the sample closest to (but not
 *  after) 24h before it. Null when no sample exists that far back (e.g. created today). */
function computeTodayChange(points) {
  if (!points?.length) return null;
  const [latestTs, latestValue] = points[points.length - 1];
  const dayAgo = latestTs - 86_400_000;
  let base = null;
  for (const point of points) {
    if (point[0] <= dayAgo) base = point;
    else break;
  }
  // from nothing there is no percentage (K 345a03c3, audit 2026-12-03 L19)
  if (!base || !(base[1] > 0)) return null;
  const amount = latestValue - base[1];
  const percent = (amount / base[1]) * 100;
  return { amount, percent };
}

// ---------------------------------------------------------------------------
// Formatting — in the selected currency (iOS PortfolioFormat)
// ---------------------------------------------------------------------------

// iOS PortfolioFormat.currency: symbol prefix (built by hand rather than via an ISO-4217 currency
// formatter, whose behavior for a non-ISO code like BTC isn't worth relying on), 2 decimals.
// The eye in the header masks every amount on the Portfolio - picker cards, the Value square,
// transaction rows, the Value Over Time screen and its readouts - as dots; the KAS price and
// percentages stay. Persisted on this device (iOS 9aa23bb).
const HIDE_AMOUNTS_KEY = "kachat-portfolio-hide-amounts";
let amountsHidden = false;
try { amountsHidden = localStorage.getItem(HIDE_AMOUNTS_KEY) === "1"; } catch { amountsHidden = false; }
function setAmountsHidden(hidden) {
  amountsHidden = Boolean(hidden);
  try { localStorage.setItem(HIDE_AMOUNTS_KEY, amountsHidden ? "1" : "0"); } catch { /* fine */ }
  // The toolbar balance above Portfolio masks with it (app.js renderToolbarBalance).
  try { document.dispatchEvent(new CustomEvent("kachat:portfolio-amounts-hidden")); } catch { /* fine */ }
}
/** Whether Portfolio's eye is on - the toolbar balance over Portfolio masks with it. */
export function portfolioAmountsHidden() {
  return amountsHidden;
}
const MASKED_AMOUNT = "••••••";

/** The symbol for a currency code; the app's own accessor for the selected one. */
function symbolFor(code) {
  if (code === "btc") return "₿";
  if (code === currencyCode()) return currencySymbol();
  return CURRENCY_SYMBOLS[code] || `${String(code || "").toUpperCase()} `;
}

/// iOS PortfolioFormat.bitcoin: a bitcoin amount in full - eight decimals at the least (a satoshi
/// is the smallest unit), and more for a figure as small as one KAS in bitcoin, so at least four
/// digits of it show rather than a row of zeros. Rounded to two places it read ₿0.00 for everything.
function fmtBitcoin(value) {
  const v = Number(value) || 0;
  const magnitude = Math.abs(v);
  let decimals = 8;
  if (magnitude > 0 && magnitude < 0.0001) decimals = Math.min(12, Math.max(8, Math.ceil(-Math.log10(magnitude)) + 3));
  const text = magnitude.toFixed(decimals);
  // the sign after rounding: no "-₿0.00000000" (K e0ecf6ec)
  const sign = v < 0 && /[1-9]/.test(text) ? "-" : "";
  return `${sign}₿${text}`;
}

/** `value` as `currencyText` writes it, for a figure's colour and its "+": what rounds to nothing
 *  is neither a gain nor a loss (K e0ecf6ec PortfolioFormat.displayed). */
function displayedFiat(value, code = currencyCode()) {
  const v = Number(value) || 0;
  if (code === "btc") {
    const magnitude = Math.abs(v);
    const decimals = magnitude > 0 && magnitude < 0.0001 ? Math.min(12, Math.max(8, Math.ceil(-Math.log10(magnitude)) + 3)) : 8;
    return roundedForDisplay(v, decimals);
  }
  return roundedForDisplay(v, fiatDecimalsFor(code, 2));
}
/** `value` rounded to `decimals` places with no negative zero (K e0ecf6ec roundedForDisplay). */
function roundedForDisplay(value, decimals) {
  const v = Number(value);
  if (!Number.isFinite(v)) return v;
  const factor = 10 ** Math.max(0, decimals);
  // half away from zero, as Swift's rounded() (Math.round takes -12.5 to -12)
  const rounded = (Math.sign(v) * Math.round(Math.abs(v) * factor)) / factor;
  return Number.isFinite(rounded) ? (rounded === 0 ? 0 : rounded) : v;
}
/** A percent to one place, never "-0.0" (K e0ecf6ec PortfolioView.percent). */
function percentText(value) {
  return roundedForDisplay(Number(value) || 0, 1).toFixed(1);
}

/// iOS PortfolioFormat.currency: symbol prefix, 2 grouped decimals - bitcoin in full.
//  A zero-decimal currency (JPY, KRW, IDR...) in whole units, and a value that rounds to nothing
//  has no minus sign ("$0.00", never "-$0.00"), as ui/wallet-balance.js fiatFixedText (audit
//  2026-11-29 wallet 9).
function currencyText(value, code = currencyCode()) {
  if (code === "btc") return fmtBitcoin(value);
  const v = Number(value) || 0;
  const decimals = fiatDecimalsFor(code, 2);
  const magnitude = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const sign = v < 0 && /[1-9]/.test(magnitude) ? "-" : "";
  return `${sign}${symbolFor(code)}${magnitude}`;
}

function fmtFiat(value) {
  if (amountsHidden) return MASKED_AMOUNT;
  return currencyText(value);
}

/** An amount in the selected currency, never masked - for screens outside Portfolio (Add to
 *  Portfolio's Total), which iOS formats with the same PortfolioFormat.currency. */
export function formatPortfolioCurrency(value) {
  return currencyText(value);
}

// iOS PortfolioFormat.compactCurrency: $2.4B rather than every digit of a market cap - two
// decimals under 10, one under 100, none above. Never masked: it is Kaspa's figure, not yours.
function fmtCompactFiat(value) {
  const v = Number(value) || 0;
  const magnitude = Math.abs(v);
  const units = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
  let scaled = magnitude;
  let suffix = "";
  for (const [size, unit] of units) {
    if (magnitude >= size) { scaled = magnitude / size; suffix = unit; break; }
  }
  // a zero-decimal currency's figure under a thousand is whole (K e0ecf6ec)
  const decimals = !suffix && fiatDecimalsFor(currencyCode(), 2) === 0 ? 0 : scaled < 10 ? 2 : scaled < 100 ? 1 : 0;
  const text = scaled.toFixed(decimals);
  // the sign after rounding, so nothing reads "-$0.00"
  return `${v < 0 && /[1-9]/.test(text) ? "-" : ""}${symbolFor(currencyCode())}${text}${suffix}`;
}

// iOS PortfolioFormat.price: 5 decimals under a unit, else the currency's own - a zero-decimal one
// (yen, won, rupiah) keeps two under 100, so ¥15.23 isn't ¥15 (K e0ecf6ec) - bitcoin in full. The
// sign after rounding.
function fmtPrice(value, code = currencyCode()) {
  if (code === "btc") return fmtBitcoin(value);
  const v = Number(value) || 0;
  const magnitude = Math.abs(v);
  const minor = fiatDecimalsFor(code, 2);
  const decimals = magnitude < 1 ? 5 : minor === 0 && magnitude < 100 ? 2 : minor;
  const rounded = roundedForDisplay(v, decimals);
  return `${rounded < 0 ? "-" : ""}${symbolFor(code)}${Math.abs(rounded).toFixed(decimals)}`;
}

function fmtKas(value) {
  if (amountsHidden) return `${MASKED_AMOUNT} ${KAS_UNIT}`;
  return `${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${KAS_UNIT}`;
}

function fmtDate(ts) {
  return new Date(ts).toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

// ---------------------------------------------------------------------------
// Charts (plain SVG polyline + HTML crosshair overlay for scrubbing)
// ---------------------------------------------------------------------------

/** yFractions[i] = distance from the wrapper's top as a 0..1 fraction, for the crosshair dot.
 *  Uses the same 10px top/bottom padding as bigChartSvg so the dot tracks the drawn line. */
function chartGeometry(points, height) {
  const values = points.map((p) => p[1]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 10;
  const usable = height - pad * 2;
  return values.map((v) => (pad + (1 - (v - min) / span) * usable) / height);
}

/** Full-screen chart (area fill + horizontal gridlines + polyline) plus an HTML x-axis label
 *  row - reads like a real price/value graph rather than a bare sparkline. Scrub overlay + the
 *  data-portfolio-chart hook are shared with attachScrub(). Intraday spans (<= ~2d) label the
 *  x-axis with hours; longer spans with month/day, so 1D labels don't crowd. */
function bigChartSvg(points, { height = 240, stroke = "var(--kaspa)", chart = null, lineWidth = 2, hideValues = false } = {}) {
  if (!points || points.length < 2) return `<div class="portfolio-chart-empty">No data yet</div>`;
  const width = 560;
  const values = points.map((p) => p[1]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 10;
  const usable = height - pad * 2;
  const step = width / (points.length - 1);
  const yFor = (v) => pad + (1 - (v - min) / span) * usable;
  const coords = points.map((p, i) => `${(i * step).toFixed(1)},${yFor(p[1]).toFixed(1)}`);
  const area = `0,${height} ${coords.join(" ")} ${width},${height}`;
  const gridCount = 4;
  const gridLines = Array.from({ length: gridCount + 1 }, (_, i) => {
    const y = (pad + (usable * i) / gridCount).toFixed(1);
    return `<line class="portfolio-grid-line" x1="0" y1="${y}" x2="${width}" y2="${y}"/>`;
  }).join("");
  const scrubAttr = chart ? ` data-portfolio-chart="${chart}"` : "";
  const intraday = (points[points.length - 1][0] - points[0][0]) <= 2 * 86_400_000;
  const labelCount = 4;
  const xLabels = Array.from({ length: labelCount }, (_, i) => {
    const idx = Math.round((i / (labelCount - 1)) * (points.length - 1));
    const ts = points[idx][0];
    const text = intraday
      ? new Date(ts).toLocaleTimeString(undefined, { hour: "numeric" })
      : new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return `<span>${text}</span>`;
  }).join("");
  // Value labels down the leading edge at the gridlines (iOS chartYAxis, four-ish ticks): three
  // significant digits, so a bitcoin-scale series does not round every tick to the same figure.
  // None with the eye on.
  const yLabels = hideValues ? "" : Array.from({ length: gridCount + 1 }, (_, i) => {
    const value = max - (span * i) / gridCount;
    const top = ((pad + (usable * i) / gridCount) / height) * 100;
    return `<span style="top:${top.toFixed(2)}%">${value.toLocaleString(undefined, { maximumSignificantDigits: 3 })}</span>`;
  }).join("");
  return `
    <div class="portfolio-bigchart">
      <div class="portfolio-chart-wrap portfolio-chart-wrap-big"${scrubAttr} style="height:${height}px">
        ${yLabels ? `<div class="portfolio-yaxis" aria-hidden="true">${yLabels}</div>` : ""}
        <svg class="portfolio-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
          ${gridLines}
          <polygon class="portfolio-chart-area" points="${area}" fill="${stroke}"/>
          <polyline points="${coords.join(" ")}" fill="none" stroke="${stroke}" stroke-width="${lineWidth}" stroke-linejoin="round" stroke-linecap="round"/>
        </svg>
        ${chart ? `<div class="portfolio-scrub-line" hidden></div><div class="portfolio-scrub-dot" hidden style="background:${stroke}"></div>` : ""}
      </div>
      <div class="portfolio-xaxis">${xLabels}</div>
    </div>`;
}


/** Hover-to-scrub, matching iOS SparklineChart's drag crosshair: a vertical line + dot track
 *  the pointer, and the associated readout labels update live. Direct DOM updates only — no
 *  re-render per pointer event. */
function attachScrub(wrap, points, onScrub, onEnd, onSpan = null) {
  if (!wrap || !points || points.length < 2) return;
  const line = wrap.querySelector(".portfolio-scrub-line");
  const dot = wrap.querySelector(".portfolio-scrub-dot");
  const fractions = chartGeometry(points, wrap.clientHeight || 130);
  // A span (the stretch shaded green or red, both ends marked, the header reading the dates and
  // the return across it): with a mouse, press and drag along the line, and it stays until the
  // pointer leaves the chart. On a touch screen it is two fingers, the span between them, as on
  // iOS; one finger only ever scrubs, and lifting every finger ends the readout.
  let span = null;
  if (onSpan) {
    span = document.createElement("div");
    span.className = "portfolio-scrub-span";
    span.hidden = true;
    wrap.append(span);
  }
  let anchor = null;   // index where the press began
  let frozen = false;  // the button came up: keep the span until the pointer leaves

  const touches = new Map(); // pointerId -> clientX of each finger on the chart
  const indexAt = (event) => {
    const rect = wrap.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
    const index = Math.round((x / (rect.width || 1)) * (points.length - 1));
    return { rect, clamped: Math.min(Math.max(index, 0), points.length - 1) };
  };
  const showSpan = (a, b, rect) => {
    if (!span) return;
    const from = Math.min(a, b), to = Math.max(a, b);
    const left = (from / (points.length - 1)) * rect.width;
    const right = (to / (points.length - 1)) * rect.width;
    const gain = points[to][1] >= points[from][1];
    span.hidden = false;
    span.style.left = `${left}px`;
    span.style.width = `${Math.max(2, right - left)}px`;
    span.classList.toggle("loss", !gain);
    if (line) line.hidden = true;
    if (dot) { dot.hidden = false; dot.style.left = `${right}px`; dot.style.top = `${fractions[to] * rect.height}px`; }
    onSpan(points[from], points[to]);
  };
  // Two fingers down: the span between them (the first two, whichever lifted last stays).
  const touchSpan = () => {
    const [x1, x2] = [...touches.values()];
    const a = indexAt({ clientX: x1 });
    const b = indexAt({ clientX: x2 });
    if (onSpan && a.clamped !== b.clamped) { showSpan(a.clamped, b.clamped, a.rect); return true; }
    return false;
  };
  const move = (event) => {
    if (event.pointerType === "touch") {
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, event.clientX);
      if (touches.size >= 2 && touchSpan()) return;
      if (touches.size >= 2) event = { clientX: [...touches.values()][0] };
      // One finger: plain scrubbing, never a span.
      const { rect, clamped } = indexAt(event);
      const px = (clamped / (points.length - 1)) * rect.width;
      const py = fractions[clamped] * rect.height;
      if (span) span.hidden = true;
      if (line) { line.hidden = false; line.style.left = `${px}px`; }
      if (dot) { dot.hidden = false; dot.style.left = `${px}px`; dot.style.top = `${py}px`; }
      onScrub(points[clamped]);
      return;
    }
    if (frozen) return;
    const { rect, clamped } = indexAt(event);
    if (anchor != null && onSpan && (event.buttons & 1) && clamped !== anchor) { showSpan(anchor, clamped, rect); return; }
    const px = (clamped / (points.length - 1)) * rect.width;
    const py = fractions[clamped] * rect.height;
    if (span) span.hidden = true;
    if (line) { line.hidden = false; line.style.left = `${px}px`; }
    if (dot) { dot.hidden = false; dot.style.left = `${px}px`; dot.style.top = `${py}px`; }
    onScrub(points[clamped]);
  };
  const down = (event) => {
    if (event.pointerType === "touch") {
      touches.set(event.pointerId, event.clientX);
      move(event);
      return;
    }
    frozen = false;
    anchor = indexAt(event).clamped;
    move(event);
  };
  const up = (event) => {
    if (event?.pointerType === "touch") {
      touches.delete(event.pointerId);
      // A finger lifted off a two-finger span: back to scrubbing under the one left.
      if (touches.size) { const [[id, x]] = [...touches]; move({ pointerType: "touch", pointerId: id, clientX: x }); }
      else leave();
      return;
    }
    if (span && !span.hidden) frozen = true;
    anchor = null;
  };
  const leave = (event) => {
    // A finger's pointerleave follows its own pointerup (handled there); one still down keeps going.
    if (event?.pointerType === "touch") return;
    touches.clear();
    frozen = false;
    anchor = null;
    if (span) span.hidden = true;
    if (line) line.hidden = true;
    if (dot) dot.hidden = true;
    onEnd();
  };
  wrap.addEventListener("pointermove", move);
  wrap.addEventListener("pointerdown", down);
  wrap.addEventListener("pointerup", up);
  wrap.addEventListener("pointercancel", up);
  wrap.addEventListener("pointerleave", leave);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function pickerCard(portfolio) {
  const isActive = portfolio.id === state.activeId;
  const summary = computeSummary(portfolio.transactions || [], price?.price || 0);
  const change = computeTodayChange(computeValueHistory(portfolio.transactions || [], sevenDayHistory));
  const positive = (change?.amount ?? 0) >= 0;
  return `
    <div class="portfolio-card${isActive ? " active" : ""}" data-portfolio-select="${deps.escapeHtml(portfolio.id)}" role="button" tabindex="0">
      <div class="portfolio-card-top">
        <span class="portfolio-card-name">${deps.escapeHtml(portfolio.name)}</span>
        <button class="portfolio-card-menu-btn" type="button" data-portfolio-card-menu="${deps.escapeHtml(portfolio.id)}" aria-label="Edit ${deps.escapeHtml(portfolio.name)}" title="Edit ${deps.escapeHtml(portfolio.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button>
      </div>
      <div class="portfolio-card-value">${price ? fmtFiat(summary.currentValue) : "--"}</div>
      ${change
        ? `<div class="portfolio-card-change ${positive ? "gain" : "loss"}">${positive ? "↑" : "↓"} ${Math.abs(change.percent).toFixed(2)}%</div>`
        : `<div class="portfolio-card-change muted">--</div>`}

    </div>`;
}

/** "buy" | "sell" | "transfer" - anything unrecognised reads as a buy, as it always has. */
function txKind(tx) {
  return tx?.type === "sell" || tx?.type === "transfer" ? tx.type : "buy";
}
// Icon, colour class and title per type (iOS icon/color/title(for:)): a transfer is a two-way
// arrow in the accent colour.
const TX_KIND_ICON = { buy: "↓", sell: "↑", transfer: "⇄" };
const TX_KIND_TITLE = { buy: "Buy", sell: "Sell", transfer: "Transfer" };

/** A transaction ID is told apart by both its ends, so it's cut in the middle (K truncationMode(.middle)). */
function noteHtml(tx) {
  const id = String(tx.sourceTxId || "");
  const notes = String(tx.notes);
  return deps.escapeHtml(id.length === 64 && notes.startsWith(id) ? `${id.slice(0, 10)}…${id.slice(-10)}${notes.slice(id.length)}` : notes);
}
/** `preview`: the row as the move sheet shows it - no click target, no delete, no selection. */
function transactionRowHtml(tx, { preview = false } = {}) {
  const kind = txKind(tx);
  const needsPrice = isPricePending(tx.notes);
  const selectingRow = selecting && !preview;
  const picked = selectingRow && selectedTxIds.has(tx.id);
  // In select mode the row toggles instead of opening the editor, and the row-level delete goes
  // away: two ways to delete on one row, one of them ignoring the selection, is a trap.
  // escaped: a row id comes from the store or a synced file (audit 2026-11-29 wallet 8)
  const txId = deps.escapeHtml(String(tx.id ?? ""));
  const attr = preview ? "" : selecting ? `data-portfolio-tx-select="${txId}"` : `data-portfolio-tx-edit="${txId}"`;
  return `
    <div class="portfolio-tx-row${selectingRow ? " selecting" : ""}${picked ? " picked" : ""}" ${attr} ${preview ? "" : `role="button" tabindex="0"`} ${selectingRow ? `aria-pressed="${picked}"` : ""}>
      ${selectingRow ? `<span class="portfolio-tx-check${picked ? " on" : ""}" aria-hidden="true">${picked ? "✓" : ""}</span>` : ""}
      <span class="portfolio-tx-icon ${kind}">${TX_KIND_ICON[kind]}</span>
      <div class="portfolio-tx-main">
        <span class="portfolio-tx-type ${kind}">${TX_KIND_TITLE[kind]}${needsPrice ? ' <span class="portfolio-tx-warn" title="Price still loading, tap to set manually" aria-label="Price still loading, tap to set manually">⚠</span>' : ""}</span>
        <span class="portfolio-tx-date">${fmtDate(tx.timestamp)}</span>
        ${tx.notes ? `<span class="portfolio-tx-notes">${noteHtml(tx)}</span>` : ""}
      </div>
      <div class="portfolio-tx-amounts">
        <span class="portfolio-tx-amount">${fmtKas(tx.amountKas)}</span>
        <span class="portfolio-tx-fiat">${rowFiatText(tx)}</span>
      </div>
      ${selecting || preview ? "" : `<button class="portfolio-tx-delete" type="button" data-portfolio-tx-delete="${txId}" aria-label="Delete transaction">×</button>`}
    </div>`;
}

const TREND_UP_ICON = '<svg viewBox="0 0 24 24"><path d="M3.5 17 9 11l4 4 7.5-8"/><path d="M15.500 7h5v5"/></svg>';
/** The portfolio's value over time, the whole width; it opens the full chart (K a512e744 valueCard).
 *  Kaspa's price moved to the Wallet tab (owner, 2026-12-02). */
function valueCardHtml(summary) {
  return trendCardHtml({
    attrs: 'data-portfolio-open="value"',
    icon: TREND_UP_ICON,
    title: "Value",
    // worth nothing is only said with a price (K 345a03c3, audit 2026-12-03 M21)
    value: price || amountsHidden ? fmtFiat(summary.currentValue) : "--",
    changePercent: rangeChange(valuePoints)?.percent ?? null,
    rangeLabel: rangeLabel(),
    points: valuePoints,
    placeholder: "Not enough history yet. Check back after a few days of activity.",
  });
}

/// The card settings overlay: rename, reorder and delete all happen HERE rather than each opening
/// its own thing (iOS `PressedPortfolio`).
///
/// It replaces a dropdown that lived INSIDE the card, which the card then clipped - the menu came
/// out looking broken because half of it was behind the card's own edge. An overlay has no such
/// box to escape from. Rename is a step of it too, rather than a `window.prompt`: a browser dialog
/// looks like the website is asking, not the app.
function renderCardModal() {
  const body = modalsEl?.querySelector("[data-portfolio-card-body]");
  const portfolio = state.portfolios.find((p) => p.id === cardModalId);
  if (!body || !portfolio) return;
  // nothing to reorder with one card; the last one can still be deleted (K 5213b7a2)
  const hasOthers = state.portfolios.length > 1;
  const head = (title) => `
    <div class="modal-header">
      <div><h2>${deps.escapeHtml(title)}</h2></div>
      <button class="modal-close" type="button" data-portfolio-card-close aria-label="Close">×</button>
    </div>`;

  if (cardModalMode === "rename") {
    // iOS PortfolioActionsSheet .rename: "Rename", a Portfolio Name field, Save off while blank.
    body.innerHTML = `
      ${head("Rename")}
      <div class="portfolio-editor-body">
        <input class="field-input" type="text" maxlength="40" placeholder="Portfolio Name" aria-label="Portfolio Name" data-portfolio-card-name value="${deps.escapeHtml(portfolio.name)}" />
        <p class="field-hint">Only the name changes. Transactions stay where they are.</p>
      </div>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-portfolio-card-back>Back</button>
        <button class="primary-button" type="button" data-portfolio-card-rename-save ${portfolio.name.trim() ? "" : "disabled"}>Save</button>
      </div>`;
    body.querySelector("[data-portfolio-card-name]")?.focus();
    return;
  }

  if (cardModalMode === "delete") {
    // iOS .confirmDelete: "Delete Portfolio", one destructive "Delete 'Name'", the footer below.
    body.innerHTML = `
      ${head("Delete Portfolio")}
      <div class="cold-action-rows">
        <button type="button" class="cold-action-row cold-action-row-danger" data-portfolio-card-delete-confirm>
          <span class="cold-action-copy"><strong>Delete '${deps.escapeHtml(portfolio.name)}'</strong></span>
        </button>
      </div>
      <p class="field-hint">'${deps.escapeHtml(portfolio.name)}' and its transactions will be deleted. This can't be undone.</p>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-portfolio-card-back>Back</button>
      </div>`;
    return;
  }

  body.innerHTML = `
    ${head(portfolio.name)}
    <div class="cold-action-rows">
      <button type="button" class="cold-action-row" data-portfolio-card-mode="rename">
        <span class="cold-action-copy"><strong>Rename</strong></span>
      </button>
      ${hasOthers ? `
      <button type="button" class="cold-action-row" data-portfolio-card-mode="reorder">
        <span class="cold-action-copy"><strong>Reorder Portfolios</strong></span>
      </button>` : ""}
      <button type="button" class="cold-action-row cold-action-row-danger" data-portfolio-card-mode="delete">
        <span class="cold-action-copy"><strong>Delete '${deps.escapeHtml(portfolio.name)}'</strong></span>
      </button>
    </div>`;
}

/// Hold a transaction (or right-click it): move it to another portfolio (iOS b438f2d). The row
/// itself sits on top, on a frosted card, so it's clear what is moving; a portfolio that already
/// holds the same on-chain transaction is offered but disabled, since moving it there would
/// count it twice. The record moves as-is - same id, same source - so a later "Add to Portfolio"
/// of the same transaction still recognises it wherever it now lives.
let movingTxId = null;
function openMoveSheet(txId) {
  const tx = (activePortfolio()?.transactions || []).find((t) => t.id === txId);
  if (!tx || !modalsEl) return;
  movingTxId = txId;
  renderMoveSheet();
  modalsEl.querySelector("[data-portfolio-move-modal]").hidden = false;
}

function closeMoveSheet() {
  movingTxId = null;
  const modal = modalsEl?.querySelector("[data-portfolio-move-modal]");
  if (modal) modal.hidden = true;
}

function renderMoveSheet() {
  const body = modalsEl?.querySelector("[data-portfolio-move-body]");
  const source = activePortfolio();
  const tx = (source?.transactions || []).find((t) => t.id === movingTxId);
  if (!body || !tx) return;
  const others = state.portfolios.filter((p) => p.id !== source.id);
  const alreadyHolding = portfolioIdsContainingTx(tx.sourceTxId || "");
  body.innerHTML = `
    <div class="modal-header">
      <div><p class="modal-kicker">Portfolio</p><h2>Move to Portfolio</h2></div>
      <button class="modal-close" type="button" data-portfolio-move-close aria-label="Close">×</button>
    </div>
    <div class="portfolio-move-card">${transactionRowHtml(tx, { preview: true })}</div>
    ${others.length === 0
      ? `<p class="field-hint portfolio-move-empty">Create another portfolio first, then you can move transactions into it.</p>`
      : `<div class="cold-action-rows">
          ${others.map((p) => {
            const duplicate = alreadyHolding.has(p.id);
            return `
              <button type="button" class="cold-action-row" data-portfolio-move-to="${deps.escapeHtml(p.id)}" ${duplicate ? "disabled" : ""}>
                <span class="cold-action-copy"><strong>${deps.escapeHtml(p.name)}</strong><small>${duplicate ? "Already has this transaction." : "Move this transaction here."}</small></span>
              </button>`;
          }).join("")}
        </div>`}`;
}

function moveTransaction(txId, destinationId) {
  const source = activePortfolio();
  const destination = state.portfolios.find((p) => p.id === destinationId);
  const index = (source?.transactions || []).findIndex((t) => t.id === txId);
  if (!source || !destination || destination.id === source.id || index < 0) return;
  const [tx] = source.transactions.splice(index, 1);
  (destination.transactions ||= []).push(tx);
  selectedTxIds.delete(txId);
  saveState();
  closeMoveSheet();
  render();
  deps.showToast?.(`Moved to ${destination.name}.`);
}

/// An in-app confirm. Every native `window.confirm` reads as "localhost says", which is the
/// BROWSER asking rather than the app - and on a page people are trusting with money that is
/// exactly the wrong voice. Resolves true when the destructive button is pressed.
let confirmResolve = null;
function confirmOverlay({ title, message, confirmLabel = "Delete", destructive = true }) {
  return new Promise((resolve) => {
    const body = modalsEl?.querySelector("[data-portfolio-confirm-body]");
    if (!body) { resolve(false); return; }
    confirmResolve = resolve;
    body.innerHTML = `
      <div class="modal-header">
        <div><p class="modal-kicker">Portfolio</p><h2>${deps.escapeHtml(title)}</h2></div>
        <button class="modal-close" type="button" data-portfolio-confirm-cancel aria-label="Close">×</button>
      </div>
      <p class="field-hint">${deps.escapeHtml(message)}</p>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-portfolio-confirm-cancel>Cancel</button>
        <button class="primary-button${destructive ? " danger" : ""}" type="button" data-portfolio-confirm-ok>${deps.escapeHtml(confirmLabel)}</button>
      </div>`;
    modalsEl.querySelector("[data-portfolio-confirm-modal]").hidden = false;
  });
}

function settleConfirm(result) {
  const modal = modalsEl?.querySelector("[data-portfolio-confirm-modal]");
  if (modal) modal.hidden = true;
  const resolve = confirmResolve;
  confirmResolve = null;
  resolve?.(result);
}

/// Naming a new portfolio, in the app rather than in a browser prompt.
let namePromptResolve = null;
/// iOS portfolioNameSheet: one "Portfolio Name" field, and the confirm button stays off while it
/// is blank.
function namePromptOverlay({ title, placeholder = "Portfolio Name", initial = "", confirmLabel = "Create", hint = "" }) {
  return new Promise((resolve) => {
    const body = modalsEl?.querySelector("[data-portfolio-name-body]");
    if (!body) { resolve(null); return; }
    namePromptResolve = resolve;
    body.innerHTML = `
      <div class="modal-header">
        <div><h2>${deps.escapeHtml(title)}</h2></div>
        <button class="modal-close" type="button" data-portfolio-name-cancel aria-label="Close">×</button>
      </div>
      <div class="portfolio-editor-body">
        <input class="field-input" type="text" maxlength="40" placeholder="${deps.escapeHtml(placeholder)}" aria-label="${deps.escapeHtml(placeholder)}" data-portfolio-name-input data-portfolio-name-required value="${deps.escapeHtml(initial)}" />
        ${hint ? `<p class="field-hint">${deps.escapeHtml(hint)}</p>` : ""}
      </div>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-portfolio-name-cancel>Cancel</button>
        <button class="primary-button" type="button" data-portfolio-name-ok ${String(initial).trim() ? "" : "disabled"}>${deps.escapeHtml(confirmLabel)}</button>
      </div>`;
    modalsEl.querySelector("[data-portfolio-name-modal]").hidden = false;
    const input = body.querySelector("[data-portfolio-name-input]");
    input?.focus();
    input?.select();
  });
}

function settleNamePrompt(value) {
  const modal = modalsEl?.querySelector("[data-portfolio-name-modal]");
  if (modal) modal.hidden = true;
  const resolve = namePromptResolve;
  namePromptResolve = null;
  resolve?.(value);
}

/** The +'s first step with no portfolio (K 5213b7a2): "Create a Portfolio", its name prefilled,
 *  then the + sheet opens on the new one. Cancel leaves the list empty. */
async function createFirstPortfolio() {
  const name = await namePromptOverlay({
    title: PORTFOLIO_EMPTY_TEXT.createTitle,
    initial: PORTFOLIO_SEED_NAME,
    confirmLabel: "Create",
    hint: PORTFOLIO_EMPTY_TEXT.footer,
  });
  if (!name?.trim()) return;
  const made = addPortfolio(name);
  render();
  // then the +'s choices open on it, from the button as redrawn (K actionsRequest)
  if (made) window.setTimeout(() => showActionMenu(document.querySelector("[data-portfolio-actions]")), 0);
}

/** The wallet's own chatting address, when one is loaded. */
function chattingAddress() {
  const address = String(deps?.engine?.address || "").trim();
  return address.startsWith(ADDRESS_PREFIX) ? address : null;
}

/** Every address of the account but `address` itself, lowercased (K f5def5c8 importAddress's
 *  ownAddresses), so change sent to one of them isn't recorded as a sale: the spending addresses
 *  (hidden and quantum too) and the chatting address (`deps.ownAddresses`), and, for a Cold Storage
 *  address, its account's (`deps.coldWatchedAddresses`, Cold Storage's watched list). */
function accountOwnAddresses(address) {
  const self = String(address || "").trim().toLowerCase();
  const own = new Set();
  const add = (value) => { const text = String(value || "").trim().toLowerCase(); if (text) own.add(text); };
  let listed = [];
  try { listed = [...(deps?.ownAddresses?.() || [])]; } catch { listed = []; }
  for (const value of listed) add(value);
  add(chattingAddress());
  let cold = [];
  try { cold = deps?.coldWatchedAddresses?.() || []; } catch { cold = []; }
  for (const value of coldAccountAddressesContaining(cold, self)) add(value);
  own.delete(self);
  return own;
}

/** The addresses of the Cold Storage account holding `address` (lowercased), from Cold Storage's
 *  watched list (K f5def5c8 ColdStorageManager.accountAddresses(containing:)); empty for an address
 *  no Cold Storage account holds. The list gives each account's derived addresses from index 0 up,
 *  then its quantum ones above them, account after account, with the multisig wallets' (a
 *  `walletId`) last: an account starts where the label changes or the index stops climbing.
 *  Multisig wallets aren't an account's own (K counts its spending, chatting and cold accounts). */
function coldAccountAddressesContaining(entries, address) {
  const groups = [];
  let current = null;
  let lastIndex = -Infinity;
  let lastLabel;
  for (const entry of entries || []) {
    if (!entry?.address || entry.walletId) continue;
    const index = Number(entry.index);
    if (!current || !(index > lastIndex) || entry.label !== lastLabel) {
      current = [];
      groups.push(current);
    }
    current.push(String(entry.address).toLowerCase());
    lastIndex = index;
    lastLabel = entry.label;
  }
  return groups.find((group) => group.includes(address)) || [];
}

function openAddressImport() {
  addressImport = {
    busy: false, progress: "", input: "",
    resolving: false, resolvedAddress: null, resolvedDomain: null, notFound: false,
  };
  nameResolveSeq += 1; // abandon any lookup left over from a previous open
  modalsEl.querySelector("[data-portfolio-import-address]").value = "";
  setImportProgress("");
  syncImportModal();
  modalsEl.querySelector("[data-portfolio-import-modal]").hidden = false;
}

// The floating +'s choices (K db9dc228 actionItems, owner 2026-12-02; a full sheet before): every way to
// add to, import into or export this portfolio rises out of it (ui/action-menu.js).
const ACTION_ICON = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const PORTFOLIO_ACTION_ICONS = {
  // SF Symbols pencil, arrow.left.arrow.right, square.and.arrow.down/up,
  // icloud.and.arrow.down/up - the iOS rows' images.
  pencil: ACTION_ICON('<path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  arrows: ACTION_ICON('<path d="M4 8h15m0 0-3.5-3.5M19 8l-3.5 3.5"/><path d="M20 16H5m0 0 3.5-3.5M5 16l3.5 3.5"/>'),
  fileIn: ACTION_ICON('<path d="M12 4v10"/><path d="m8 10 4 4 4-4"/><path d="M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/>'),
  fileOut: ACTION_ICON('<path d="M12 15V4"/><path d="m8 8 4-4 4 4"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/>'),
  cloudIn: ACTION_ICON('<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.8 8.6 4.2 4.2 0 0 1 17.5 17"/><path d="M12 11v9"/><path d="m9 17 3 3 3-3"/>'),
  cloudOut: ACTION_ICON('<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.8 8.6 4.2 4.2 0 0 1 17.5 17"/><path d="M12 20v-9"/><path d="m9 14 3-3 3 3"/>'),
};
const FAB_PLUS_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;

export function portfolioActionItems() {
  const item = (id, icon, title, hint, action, startsGroup = false) => ({ id, icon: PORTFOLIO_ACTION_ICONS[icon], title, hint, action, startsGroup });
  return [
    item("tx", "pencil", "Add Transaction", "Record a buy or a sell by hand.", () => openTxEditor(null)),
    // your own chatting address too, with the button on that screen (K 1de489f0, owner 2026-12-03)
    item("address", "arrows", "Add Kaspa Address", "Track an address's balance as part of this portfolio.", () => openAddressImport()),
    item("import", "fileIn", "Import CSV", "Read transactions in from a file.", () => modalsEl.querySelector("[data-portfolio-csv-input]")?.click(), true),
    item("export", "fileOut", "Export CSV", "Write this portfolio's transactions out to a file.", () => exportCsv()),
    // With a Nextcloud account connected (iOS aa5d783).
    ...(isNextcloudConnected() ? [
      item("nc-import", "cloudIn", "Import from Nextcloud", "Pick a CSV file from your Nextcloud.", () => importFromNextcloud()),
      item("nc-export", "cloudOut", "Export to Nextcloud", "Save the CSV to the K folder in your Nextcloud.", () => exportToNextcloud()),
    ] : []),
  ];
}
/** With no portfolio (every one deleted), the + asks for one first, then its choices open on it (K
 *  5213b7a2 createFirstPortfolioSheet). True when it did. */
export function portfolioActionsIntercept() {
  if (state.portfolios.length) return false;
  createFirstPortfolio();
  return true;
}
registerActionMenu("[data-portfolio-actions]", { label: "Add, import or export", width: 272, items: portfolioActionItems, intercept: portfolioActionsIntercept });

/// One stat: label on the left, value on the right, with a divider between rows (iOS `statRow`).
/// A two-column grid squeezed four figures into two lines and left the reader matching labels to
/// values by position.
function statRowHtml(label, value, valueClass = "") {
  return `
    <div class="portfolio-stat-row">
      <span class="portfolio-stat-label">${label}</span>
      <span class="portfolio-stat-value ${valueClass}">${value}</span>
    </div>`;
}

/// The change over the SELECTED range, not always 24h (iOS `priceRangeChange`): the badge beside
/// the price has to answer the question the chart under it is asking. A 1Y chart with a 24h badge
/// invites reading the year's move as a day's.
/** Digits in any script read as ASCII digits (KaPay 5848fb0): an Arabic-Indic or Devanagari "5"
 *  used to be deleted, so a number typed in those digits read as nothing. The Arabic decimal and
 *  thousands marks become "." and ",". Unicode lays decimal digits out in runs of ten, each starting
 *  at its zero, so a digit's value is how far it sits from the start of its run, mod ten. */
const isDecimalDigit = (code) => /\p{Nd}/u.test(String.fromCodePoint(code));
function asciiDigits(text) {
  return String(text ?? "")
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .replace(/\p{Nd}/gu, (d) => {
      const code = d.codePointAt(0);
      if (code >= 0x30 && code <= 0x39) return d;
      let start = code;
      while (start > 0 && isDecimalDigit(start - 1)) start -= 1;
      return String((code - start) % 10);
    });
}
/** Reads a number the way a person pasted or typed it (iOS 266131a): "1,234.56" (grouping
 *  commas), "1.234,56" or "1,5" (decimal-comma locales), "$ 9.60", " 12 ". Null when empty. */
export function parsePortfolioNumber(text) {
  let cleaned = asciiDigits(text).replace(/[^0-9,.\-]/g, "");
  if (!cleaned) return null;
  const commas = (cleaned.match(/,/g) || []).length;
  const dots = (cleaned.match(/\./g) || []).length;
  if (commas > 0 && dots > 0) {
    // Both present: whichever comes last is the decimal mark, the other is grouping.
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    else cleaned = cleaned.replace(/,/g, "");
  } else if (commas > 0) {
    // One comma followed by anything but exactly three digits is a decimal comma ("1,5").
    const parts = cleaned.split(",");
    // "0,123" and "1,5" are decimals; so is any lone comma for a decimal-comma locale. Only
    // "1,234" from a decimal-point locale reads as grouping.
    const decimalComma = parts[1].length !== 3 || DECIMAL_SEPARATORS.decimal === "," || /^-?0*$/.test(parts[0]);
    if (commas === 1 && parts.length === 2 && decimalComma) cleaned = cleaned.replace(",", ".");
    else cleaned = cleaned.replace(/,/g, "");
  } else if (dots > 1) {
    cleaned = cleaned.replace(/\./g, ""); // "1.234.567" - dots as grouping
  }
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function rangeChange(series) {
  if (!series || series.length < 2) return null;
  const first = series[0][1];
  const last = series[series.length - 1][1];
  // from nothing there is no percentage: "0.00%" with an up arrow said nothing had changed (K 345a03c3 L19)
  if (!Number.isFinite(first) || !Number.isFinite(last) || !(first > 0)) return null;
  const amount = last - first;
  return { amount, percent: (amount / first) * 100 };
}

/// How the selected range is named beside that figure (iOS `priceRangeLabel`).
function rangeLabel() {
  if (rangeDays === 1) return "24h";
  return ranges().find((r) => r.days === rangeDays)?.label || `${rangeDays}d`;
}
/** KAS in the pair for the current base: bitcoin from CoinGecko's own series, VOO / gold /
 *  silver by dividing KAS by the pair's price at each point (Yahoo, in dollars). */
let pairLoadToken = 0;
async function loadPairSeries() {
  const unit = pairUnit();
  if (!unit) return;
  const base = baseDaysFor(rangeDays);
  const pair = unit.kind === "currency" ? `currency:${unit.code}` : unit.pair;
  if (pairSeries?.pair === pair && pairSeries.baseDays === base) return;
  // A newer request (range or pair changed while this one was in flight) wins.
  const token = ++pairLoadToken;
  pairLoading = true;
  try {
    let kas = [];
    let latest = null;
    if (unit.kind === "currency") {
      // Bitcoin from CoinGecko's own series - or dollars, when the app counts in bitcoin.
      kas = await fetchKasPriceHistory(base, { currency: unit.code });
      latest = kas.length ? kas[kas.length - 1][1] : null;
    } else {
      // Yahoo quotes the pair in dollars, so KAS is taken in dollars too (iOS PortfolioViewModel).
      const [pairResult, kasBase] = await Promise.all([fetchMarketPairHistory(unit.pair, base), fetchKasPriceHistory(base, { currency: "usd" })]);
      kas = dividePoints(kasBase, pairResult.points);
      const kasUsd = kasBase.length ? kasBase[kasBase.length - 1][1] : null;
      latest = pairResult.latest && kasUsd > 0 ? kasUsd / pairResult.latest : (kas.length ? kas[kas.length - 1][1] : null);
    }
    if (token !== pairLoadToken) return;
    pairSeries = { pair, baseDays: base, kas, latest };
  } catch { if (token === pairLoadToken) pairSeries = null; }
  finally { if (token === pairLoadToken) pairLoading = false; }
}
function pairHistory() {
  if (!pairActive || !pairSeries?.kas?.length) return null;
  const unit = pairUnit();
  const pair = unit?.kind === "currency" ? `currency:${unit.code}` : unit?.pair;
  if (!unit || pairSeries.pair !== pair || pairSeries.baseDays !== baseDaysFor(rangeDays)) return null;
  return rangeDays === 0 ? pairSeries.kas : cutPoints(pairSeries.kas, rangeDays);
}
/// What a flip shows (iOS PortfolioViewModel.alternateUnit): the pair last picked in the panel -
/// bitcoin, or US dollars when the app already counts in bitcoin - VOO, gold or silver.
function pairUnit() {
  if (chartPair === "bitcoin") return { kind: "currency", code: currencyCode() === "btc" ? "usd" : "btc" };
  return { kind: "pair", pair: chartPair };
}
/** The code the chart counts in (iOS ChartUnit.code), for the chip beside the big number. */
function chartUnitCode() {
  const unit = pairActive ? pairUnit() : null;
  if (!unit) return currencyCode().toUpperCase();
  return unit.kind === "currency" ? unit.code.toUpperCase() : CHART_PAIRS[unit.pair].code;
}
/// iOS PortfolioFormat.price(_:unit:) / amount(_:unit:) for the flipped chart: a currency (bitcoin
/// in full) or shares / ounces with at least four decimals, more for a tiny figure.
function fmtPairAmount(value, { perKas = false } = {}) {
  if (amountsHidden && !perKas) return MASKED_AMOUNT;
  const unit = pairUnit();
  if (!unit) return perKas ? fmtPrice(value) : currencyText(value);
  if (unit.kind === "currency") return perKas ? fmtPrice(value, unit.code) : currencyText(value, unit.code);
  const v = Number(value) || 0;
  const magnitude = Math.abs(v);
  let decimals = 4;
  if (magnitude > 0 && magnitude < 0.001) decimals = Math.min(12, Math.max(4, Math.ceil(-Math.log10(magnitude)) + 3));
  const suffix = unit.pair === "voo" ? " VOO" : " oz";
  return `${v < 0 ? "-" : ""}${magnitude.toFixed(decimals)}${suffix}`;
}
const PAIR_ICONS = {
  dollar: '<svg viewBox="0 0 24 24"><path d="M12 3v18M16.5 7.5c-.8-1.3-2.5-2-4.5-2-2.6 0-4.2 1.3-4.2 3.1 0 4.3 8.9 2.3 8.9 6.9 0 1.9-1.8 3.1-4.7 3.1-2.2 0-3.9-.8-4.8-2.2"/></svg>',
  bitcoin: '<svg viewBox="0 0 24 24"><path d="M7.5 5.5h6a3 3 0 0 1 0 6h-6m0 0h7a3.2 3.2 0 0 1 0 6.5h-7m0-12.5v12.5M10 3.5v2m3 0v-2m-3 15v2m3 0v-2"/></svg>',
  banknote: '<svg viewBox="0 0 24 24"><rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/></svg>',
  chart: '<svg viewBox="0 0 24 24"><path d="M3.5 3.5v17h17"/><path d="m7 15.5 4-4.5 3 3 6-7"/></svg>',
  metal: '<svg viewBox="0 0 24 24"><path d="m4 19 2.5-6h11L20 19Z"/><path d="m8.5 13 1.8-5h3.4l1.8 5"/></svg>',
};
/** The app's currency's name ("US Dollar"). */
const currencyName = () => deps?.currencyName?.() || currencyCode().toUpperCase();
/** A pair's row in the panel (K ChartPair.name/hint/icon): an app that counts in bitcoin compares against dollars. */
function pairRow(id) {
  const btc = currencyCode() === "btc";
  if (id === "bitcoin") return { title: btc ? "US Dollar" : "Bitcoin", hint: btc ? "" : CHART_PAIRS.bitcoin.subtitle, icon: btc ? PAIR_ICONS.dollar : PAIR_ICONS.bitcoin };
  return { title: CHART_PAIRS[id].title, hint: CHART_PAIRS[id].subtitle, icon: id === "voo" ? PAIR_ICONS.chart : PAIR_ICONS.metal };
}
/// Beside the big number (K 7e0a520b ChartCurrencyChip; a gear and a sheet of switches before): a click opens the panel
/// with the app's currency, bitcoin, VOO, gold and silver; the one shown is ticked.
registerActionMenu("[data-portfolio-compare]", {
  label: "Compare Against", placement: "title", width: 280,
  items: () => [
    { id: "currency", title: currencyName(), icon: currencyCode() === "btc" ? PAIR_ICONS.bitcoin : PAIR_ICONS.banknote, checked: !pairActive, action: () => showChartIn(null) },
    ...Object.keys(CHART_PAIRS).map((id) => { const row = pairRow(id); return { id, title: row.title, hint: row.hint, showsHint: Boolean(row.hint), icon: row.icon, checked: pairActive && chartPair === id, action: () => showChartIn(id) }; }),
  ],
});

/// Picked in the panel (K PortfolioViewModel.showChart(in:)): the chart in that pair, or null for the app's own currency.
function showChartIn(pair) {
  if (!pair) { if (pairActive) { pairActive = false; render(); } return; }
  pairActive = true;
  if (pair !== chartPair) {
    chartPair = pair;
    try { localStorage.setItem(CHART_PAIR_KEY, chartPair); } catch { /* fine */ }
    pairSeries = null;
  }
  loadPairSeries().then(() => render()).catch(() => {});
  render();
}

/** The converter opens reading "1 KAS = …" with the fiat side filled (iOS recomputes on appear). */
function converterFiatOnOpen() {
  if (converterFiat) return converterFiat;
  const amount = decimalInputValue(converterKas);
  const rate = price?.price;
  if (!Number.isFinite(amount) || amount <= 0 || !(rate > 0)) return "";
  converterFiat = converterFormat(amount * rate);
  return converterFiat;
}

function rangeButtonsHtml() {
  return ranges().map((r) => `<button class="portfolio-range${r.days === rangeDays ? " active" : ""}" type="button" data-portfolio-range="${r.days}">${r.label}</button>`).join("");
}

/// Reordering, offered from a card's own menu the way iOS offers it - one screen where the order
/// is edited and committed, rather than dragging the cards themselves.
///
/// Dragging the cards in place would fight the tap that SELECTS a portfolio, which is the thing
/// people do with them constantly. Moving the job into a list makes both gestures unambiguous.
function renderReorderModal() {
  const body = modalsEl?.querySelector("[data-portfolio-reorder-body]");
  if (!body) return;
  body.innerHTML = `
    <div class="modal-header">
      <div><h2>Reorder</h2></div>
      <button class="modal-close" type="button" data-portfolio-reorder-close aria-label="Close">×</button>
    </div>
    <div class="portfolio-reorder-list">
      ${reorderDraft.map((p, i) => `
        <div class="portfolio-reorder-row">
          <span class="portfolio-reorder-name">${deps.escapeHtml(p.name)}</span>
          <span class="portfolio-reorder-value">${deps.escapeHtml(reorderValueText(p.id))}</span>
          <span class="portfolio-reorder-buttons">
            <button type="button" data-portfolio-move="up" data-index="${i}" ${i === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
            <button type="button" data-portfolio-move="down" data-index="${i}" ${i === reorderDraft.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
          </span>
        </div>`).join("")}
    </div>
    <p class="field-hint">Move a portfolio up or down to change the order its card appears in.</p>
    <div class="modal-actions">
      <button class="secondary-button" type="button" data-portfolio-reorder-close>Cancel</button>
      <button class="primary-button" type="button" data-portfolio-reorder-save>Done</button>
    </div>`;
}

/// What each row of the reorder list shows beside the name (iOS reorderList: the card's value).
function reorderValueText(id) {
  const portfolio = state.portfolios.find((p) => p.id === id);
  if (!portfolio || !price) return "--";
  return fmtFiat(computeSummary(portfolio.transactions || [], price.price || 0).currentValue);
}

/// Rank and market cap (iOS `marketStatsCard`), from the same keyless CoinGecko source the price
/// already comes from. Absent until the call lands, rather than showing a placeholder figure.
function marketStatsHtml() {
  const stats = peekKasMarketStats(deps.currencyCode?.().toLowerCase() || "usd");
  if (!stats) return "";
  return `
    <div class="profile-card portfolio-summary">
      ${stats.rank ? statRowHtml("Rank", `#${stats.rank}`) : ""}
      ${statRowHtml("Market Cap", fmtCompactFiat(stats.marketCap))}
    </div>`;
}




const CHECK_OUTLINE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/><path d="m8 12.4 2.6 2.6L16 9.6"/></svg>`;
const CHECK_FILLED_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m8 12.4 2.6 2.6L16 9.6" stroke="var(--on-accent, #000)"/></svg>`;
const TRASH_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1.5 1.5 0 0 0 1.5 1.4h7A1.5 1.5 0 0 0 17 20l1-13M9 7V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2"/></svg>`;
const REALIZED_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m9 12 2 2 4-4"/></svg>`;
const FUEL_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 22h12"/><path d="M4 9h10"/><path d="M14 22V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v18"/><path d="M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0V9.83a2 2 0 0 0-.59-1.42L18 5"/></svg>`;

/** Fees are fractions of a KAS - up to eight places, so a month of messages doesn't read 0. */
function fmtFeeKas(value) {
  return `${(Number(value) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 })} ${KAS_UNIT}`;
}

/// Two cards under the squares, for the active portfolio (iOS 61eff0f):
/// - Realized P&L <year>: this calendar year's sells against the cost of the KAS they sold,
///   oldest buys first (FIFO, computeRealizedPL). Masked with the eye.
/// - Fees Spent: network fees the portfolio's imported addresses paid, in KAS and in the app
///   currency at each day's price. Fed by Add Kaspa Address.
function insightCardsHtml(portfolio) {
  const pl = computeRealizedPL(portfolio?.transactions || [], new Date().getFullYear());
  const notes = [];
  if (pl.sellCount === 0) {
    notes.push("No sells yet this year.");
  } else {
    notes.push(`Sells: ${pl.sellCount}. Oldest buys first (FIFO).`);
    if (pl.uncoveredKas > 0) {
      notes.push(`${amountsHidden ? MASKED_AMOUNT : fmtKas(pl.uncoveredKas)} sold with no buy on record, counted at zero cost.`);
    }
  }
  if (pl.pendingPriceCount > 0) notes.push("Some prices are still loading.");
  // buys or sells in another currency can't be netted against this one (K e0ecf6ec)
  const plMixed = pl.fiatCurrencyMismatch && pl.sellCount > 0;
  if (plMixed) notes.push(MIXED_CURRENCY_NOTE);
  // "+" and the colour only for what is still a gain or a loss once rounded (K e0ecf6ec)
  const plShown = displayedFiat(pl.amount);
  const plText = amountsHidden ? MASKED_AMOUNT : plMixed ? MIXED_CURRENCY_DASH : `${plShown > 0 ? "+" : ""}${fmtFiat(pl.amount)}`;
  const plClass = amountsHidden || plMixed || pl.sellCount === 0 || plShown === 0 ? "" : (plShown > 0 ? "gain" : "loss");

  const fee = computeFeeSummary(portfolio?.id ?? null);
  const feeBody = fee.count === 0
    ? `<span class="portfolio-hashrate-value">--</span>
       <span class="portfolio-insight-note">Add your chatting address with + to count the network fees it has paid.</span>`
    : `<span class="portfolio-hashrate-value">${amountsHidden ? MASKED_AMOUNT : fmtFeeKas(fee.totalKas)}</span>
       <span class="portfolio-insight-sub">${amountsHidden ? MASKED_AMOUNT : fee.fiatCurrencyMismatch ? MIXED_CURRENCY_DASH : currencyText(fee.totalFiat)}</span>
       <span class="portfolio-insight-note">${fee.unpricedCount > 0
         ? `Transactions: ${fee.count}. Some prices are still loading.`
         : `Transactions: ${fee.count}, at each day's price.`}${fee.fiatCurrencyMismatch ? ` ${MIXED_CURRENCY_NOTE}` : ""}</span>`;

  return `
    <div class="portfolio-insights">
      <div class="portfolio-hashrate-card portfolio-insight-card">
        <span class="portfolio-hashrate-ico" aria-hidden="true">${REALIZED_SVG}</span>
        <span class="portfolio-hashrate-copy">
          <span class="portfolio-hashrate-label">Realized P&amp;L ${pl.year}</span>
          <span class="portfolio-hashrate-value ${plClass}">${plText}</span>
          <span class="portfolio-insight-note">${notes.map((n) => deps.escapeHtml(n)).join(" ")}</span>
        </span>
      </div>
      <div class="portfolio-hashrate-card portfolio-insight-card">
        <span class="portfolio-hashrate-ico" aria-hidden="true">${FUEL_SVG}</span>
        <span class="portfolio-hashrate-copy">
          <span class="portfolio-hashrate-label">Fees Spent</span>
          ${feeBody}
        </span>
      </div>
    </div>`;
}

/// A chart screen's top bar: back and the screen's title (iOS navigationTitle). The price chart's way back is the
/// bar's, to Wallet (ui/app.js screenHome).
function screenHeaderHtml(title, { back = true } = {}) {
  return `
    <div class="portfolio-screen-header">
      ${back ? '<button class="portfolio-back-btn" type="button" data-portfolio-back aria-label="Back">‹ Portfolio</button>' : '<span class="portfolio-screen-header-spacer" aria-hidden="true"></span>'}
      <strong class="portfolio-screen-title">${deps.escapeHtml(title)}</strong>
      <span class="portfolio-screen-header-spacer" aria-hidden="true"></span>
    </div>`;
}

/// K ChartCurrencyChip (7e0a520b): beside the big number, what it and the chart count in. A click opens the panel of
/// what to compare against; lit while it shows one.
function chartChipHtml() {
  return `<button type="button" class="portfolio-unit-chip${pairActive ? " flipped" : ""}" data-portfolio-compare data-action-menu-button aria-haspopup="menu" aria-label="Compare Against" title="Compare Against">${deps.escapeHtml(chartUnitCode())}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>`;
}

/// The two lines a selected span reads above the big number (iOS ChartRangeSummary): the dates,
/// then the return across it. Hidden until a span is dragged out.
function rangeSummarySlotHtml() {
  return `<div class="portfolio-range-summary" data-portfolio-range-summary hidden></div>`;
}

/// While a chart is loading its series (iOS ProgressView), rather than an empty frame.
function chartSpinnerHtml(height) {
  return `<div class="portfolio-chart-loading" style="height:${height}px"><span class="initial-sync-spinner" aria-hidden="true"></span></div>`;
}



/// iOS KasConverterCard.format: eight decimals - Kaspa's own precision - with the trailing zeros
/// dropped down to two, grouped.
function converterFormat(value) {
  let text = (Number(value) || 0).toFixed(8);
  while (text.endsWith("0") && (text.split(".")[1]?.length || 0) > 2) text = text.slice(0, -1);
  return groupedFromCanonical(text);
}

/// The price screen's big number: the chart's own latest point, in whatever the chart counts in.
function priceBigNumber(inPair) {
  if (pairActive && pairUnit()) return inPair ? fmtPairAmount(pairSeries.latest ?? inPair[inPair.length - 1][1], { perKas: true }) : "--";
  return price ? fmtPrice(price.price) : "--";
}

// Full-screen KAS price chart screen (iOS KasPriceChartScreen).
function priceViewHtml() {
  const inPair = pairHistory();
  const series = pairActive && pairUnit() ? (inPair || []) : history;
  // Read off the series the chart is drawing, for whichever range button is selected (iOS
  // chartPriceRangeChange). Percent only.
  const ranged = rangeChange(series);
  const pPos = (ranged?.amount ?? 0) >= 0;
  const symbol = currencyCode() === "btc" ? "₿" : currencySymbol();
  return `
    ${screenHeaderHtml("KAS Price", { back: false })}
    <div class="profile-card">
      <div class="portfolio-detail-head">
        <img src="${kaspaLogoUrl}" alt="" class="portfolio-detail-logo"/>
        <span class="portfolio-detail-name">Kaspa</span>
      </div>
      <div class="portfolio-detail-date" data-portfolio-price-date hidden></div>
      ${rangeSummarySlotHtml()}
      <div class="portfolio-detail-price-row">
        <span class="portfolio-detail-price portfolio-pair-flip" data-portfolio-pair-flip role="button" tabindex="0" data-portfolio-price-value>${deps.escapeHtml(priceBigNumber(inPair))}</span>
        ${chartChipHtml()}
      </div>
      ${ranged ? `<div class="portfolio-detail-change ${pPos ? "gain" : "loss"}" data-portfolio-price-24h>
          <span>${pPos ? "↑" : "↓"} ${Math.abs(ranged.percent).toFixed(2)}%</span>
          <span class="portfolio-detail-change-range">${deps.escapeHtml(rangeLabel())}</span>
        </div>` : ""}
      ${series.length >= 2 ? bigChartSvg(series, { height: 260, chart: "price" }) : chartSpinnerHtml(260)}
      <div class="portfolio-ranges portfolio-ranges-wide">
        ${rangeButtonsHtml()}
      </div>
    </div>
    <div class="profile-card">
      <p class="portfolio-card-heading">Converter</p>
      <div class="portfolio-converter">
        <label class="portfolio-converter-row">
          <span>KAS</span>
          <input type="text" inputmode="decimal" placeholder="0" data-portfolio-conv-kas value="${deps.escapeHtml(converterKas)}" />
          <em>KAS</em>
        </label>
        <label class="portfolio-converter-row">
          <span>${deps.escapeHtml(currencyCode().toUpperCase())}</span>
          <input type="text" inputmode="decimal" placeholder="0" data-portfolio-conv-fiat value="${deps.escapeHtml(converterFiatOnOpen())}" />
          <em>${deps.escapeHtml(symbol)}</em>
        </label>
      </div>
      <p class="field-hint">${price?.price > 0 ? `1 KAS = ${deps.escapeHtml(symbol)}${deps.escapeHtml(converterFormat(price.price))}` : "Waiting for a price..."}</p>
    </div>

    ${marketStatsHtml()}`;
}

// Value-over-time stats (iOS statsCard): in the app currency, every amount masked by the eye.
//  Rows in another currency (K e0ecf6ec): the figures built from what was paid would add two
//  currencies together, so they read "—" with a note under them; Holdings and Current Value stay.
function valueStatsHtml(summary) {
  const mixed = Boolean(summary.fiatCurrencyMismatch);
  // without a price there is no value and no profit or loss, not $0.00 and a full loss (K 345a03c3 M21)
  const noPrice = !price;
  // Rows still waiting for their price: what was paid isn't known yet, so neither is the profit.
  // A dash, never the whole value as profit (K f5def5c8).
  const pending = (Number(summary.pendingPriceCount) || 0) > 0;
  const plUnknown = mixed || noPrice || pending;
  const plText = plUnknown ? MIXED_CURRENCY_DASH : amountsHidden
    ? `${percentText(summary.totalPLPercent)}%`
    : `${currencyText(summary.totalPL)} (${percentText(summary.totalPLPercent)}%)`;
  const plShown = displayedFiat(summary.totalPL);
  return `
    <div class="profile-card portfolio-summary">
      ${statRowHtml("Holdings", fmtKas(summary.holdingsKas))}
      ${statRowHtml("Current Value", noPrice ? MIXED_CURRENCY_DASH : fmtFiat(summary.currentValue))}
      ${statRowHtml("Total Invested", mixed || pending ? MIXED_CURRENCY_DASH : fmtFiat(summary.totalInvested))}
      ${statRowHtml("Total P&amp;L", plText, plUnknown || plShown === 0 ? "" : plShown > 0 ? "gain" : "loss")}
      ${summary.averageBuyPriceUsd !== null ? statRowHtml("Avg. Buy Price", mixed ? MIXED_CURRENCY_DASH : fmtPrice(summary.averageBuyPriceUsd)) : ""}
      ${mixed ? `<div class="portfolio-stat-row"><span class="portfolio-insight-note">${MIXED_CURRENCY_NOTE}</span></div>` : ""}
      ${pending ? `<div class="portfolio-stat-row"><span class="portfolio-insight-note">${PRICES_LOADING_NOTE}</span></div>` : ""}
    </div>`;
}

/** All runs from the first transaction to today (iOS 00a2b88), not from Gate's listing. */
function cutValueToFirstTransaction(points, scoped) {
  if (rangeDays !== 0 || !scoped.length) return points;
  const firstTx = Math.min(...scoped.map((t) => Number(t.timestamp) || Infinity)) - 86_400_000;
  return Number.isFinite(firstTx) ? points.filter((p) => p[0] >= firstTx) : points;
}

/// The value screen's amounts in whatever the chart counts in (iOS chartMoney), masked by the eye.
function chartMoney(value) {
  if (amountsHidden) return MASKED_AMOUNT;
  return pairActive && pairUnit() ? fmtPairAmount(value) : currencyText(value);
}

// Full-screen Value Over Time chart screen (iOS PortfolioValueChartScreen).
function valueViewHtml(summary) {
  // In a pair, the value is replayed over KAS-in-the-pair, so the amount reads in bitcoin,
  // shares or ounces and the percent is the move against the pair across the range.
  const flipped = pairActive && pairUnit();
  const baseValuePoints = valuePoints;
  if (flipped) {
    const scoped = activePortfolio()?.transactions || [];
    const inPair = pairHistory();
    valuePoints = inPair && scoped.length ? cutValueToFirstTransaction(computeValueHistory(scoped, inPair), scoped) : [];
  }
  const latest = flipped
    ? (pairSeries?.latest != null && pairHistory() ? summary.holdingsKas * pairSeries.latest : null)
    : price ? summary.currentValue : null;
  // The move across the SELECTED range: the amount and the percent (only the percent with the
  // eye on).
  const ranged = rangeChange(valuePoints);
  const up = ranged ? ranged.amount >= 0 : true;
  return `
    ${screenHeaderHtml("Value Over Time")}
    <div class="profile-card">
      <p class="portfolio-detail-name portfolio-value-title">Portfolio Value</p>
      <div class="portfolio-detail-date" data-portfolio-value-date hidden></div>
      ${rangeSummarySlotHtml()}
      <div class="portfolio-detail-price-row">
        <span class="portfolio-detail-price portfolio-pair-flip" data-portfolio-pair-flip role="button" tabindex="0" data-portfolio-value-readout>${latest === null ? "--" : deps.escapeHtml(chartMoney(latest))}</span>
        ${chartChipHtml()}
      </div>
      ${ranged ? `
        <div class="portfolio-detail-change ${up ? "gain" : "loss"}" data-portfolio-value-change>
          <span>${up ? "↗" : "↘"} ${amountsHidden
            ? `${Math.abs(ranged.percent).toFixed(2)}%`
            : `${deps.escapeHtml(chartMoney(Math.abs(ranged.amount)))} (${Math.abs(ranged.percent).toFixed(2)}%)`}</span>
          <span class="portfolio-detail-change-range">${deps.escapeHtml(rangeLabel())}</span>
        </div>` : ""}
      ${valuePoints.length >= 2
        ? bigChartSvg(valuePoints, { height: 240, stroke: "var(--kaspa-ink)", chart: "value", lineWidth: 3, hideValues: amountsHidden })
        : flipped && baseValuePoints.length >= 2
          ? chartSpinnerHtml(240)
          : `<div class="portfolio-chart-empty" style="height:240px">Not enough history yet - check back after a few days of activity.</div>`}
      <div class="portfolio-ranges portfolio-ranges-wide">
        ${rangeButtonsHtml()}
      </div>
    </div>
    ${valueStatsHtml(summary)}`;
}

function render() {
  if (!rootEl) return;
  // null with every portfolio deleted (K 5213b7a2): the screen shows no portfolio and nothing in it
  const portfolio = activePortfolio();
  const scoped = portfolio?.transactions || [];
  // Resolved per render (session cache, else the persisted copy for this exact range) so a
  // refresh in flight never blanks the chart and a range switch repaints instantly.
  history = historyForRange(rangeDays);
  sevenDayHistory = historyForRange(7);
  const summary = computeSummary(scoped, price?.price || 0);
  // none with nothing bought yet: not a flat line of zeros
  valuePoints = scoped.length ? cutValueToFirstTransaction(computeValueHistory(scoped, history), scoped) : [];

  if (priceShown && priceRootEl) {
    priceRootEl.innerHTML = priceViewHtml();
    wirePriceScrubbing();
  }
  renderWalletPriceCard();
  deps.onRender?.();
  if (view === "value") {
    rootEl.innerHTML = valueViewHtml(summary);
    wireValueScrubbing();
    return;
  }

  const transactions = [...scoped].sort((a, b) => b.timestamp - a.timestamp);
  const allPicked = transactions.length > 0 && selectedTxIds.size === transactions.length;
  rootEl.innerHTML = `
    <div class="kaposts-header">
      <h1 class="kaposts-title">Portfolio</h1>
      <div class="kaposts-header-actions">
        <button class="kaposts-icon-button${amountsHidden ? " active" : ""}" type="button" data-portfolio-eye title="${amountsHidden ? "Show amounts" : "Hide amounts"}" aria-label="${amountsHidden ? "Show amounts" : "Hide amounts"}">
          ${amountsHidden
            ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10.9 10.9 0 0 1 12 5c5 0 9 4 10 7a11.8 11.8 0 0 1-2.6 3.9M6.6 6.6C4.4 8 2.9 10 2 12c1 3 5 7 10 7a9.7 9.7 0 0 0 3.4-.6"/></svg>`
            : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12c1-3 5-7 10-7s9 4 10 7c-1 3-5 7-10 7S3 15 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`}
        </button>
        <button class="kaposts-icon-button" type="button" data-portfolio-refresh title="Refresh">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>
        </button>
      </div>
    </div>

    <div class="portfolio-cards">
      ${state.portfolios.map(pickerCard).join("")}
      ${state.portfolios.length < MAX_PORTFOLIOS ? `
        <button class="portfolio-card portfolio-card-add" type="button" data-portfolio-add>
          <span class="portfolio-card-add-plus">+</span>
          <span>Add</span>
        </button>` : ""}
    </div>

    ${valueCardHtml(summary)}

    ${insightCardsHtml(portfolio)}

    <div class="profile-card">
      <!-- iOS PortfolioTransactionsView's section header: Select, or while selecting the select-all
           check, the trash with its count, and Done. Adding, importing and exporting are under the
           floating + (iOS 59593af). -->
      <div class="portfolio-tx-header">
        <p class="portfolio-card-heading">Transactions</p>
        <div class="portfolio-tx-header-actions">
          ${selecting ? `
            <button class="portfolio-tx-icon-btn" type="button" data-portfolio-select-all aria-label="${allPicked ? "Deselect all" : "Select all"}" title="${allPicked ? "Deselect all" : "Select all"}">${allPicked ? CHECK_FILLED_SVG : CHECK_OUTLINE_SVG}</button>
            <button class="portfolio-tx-icon-btn portfolio-select-delete" type="button" data-portfolio-delete-selected aria-label="Delete selected" title="Delete selected" ${selectedTxIds.size === 0 ? "disabled" : ""}>${TRASH_SVG}<span data-portfolio-delete-count>${selectedTxIds.size || ""}</span></button>
            <button class="cold-inline-link" type="button" data-portfolio-select-toggle>Done</button>` : `
            <button class="cold-inline-link" type="button" data-portfolio-select-toggle ${transactions.length === 0 ? "disabled" : ""}>Select</button>`}
        </div>
      </div>
      ${transactions.length === 0
        ? `<div class="portfolio-chart-empty portfolio-empty-state"><strong>No Transactions Yet</strong><span>Add a buy or sell to start tracking your portfolio</span></div>`
        : transactions.map(transactionRowHtml).join("")}
    </div>
    ${loading ? `<div class="portfolio-chart-empty">Refreshing…</div>` : ""}
    <!-- The floating glass + (iOS 59593af actionsButton; Contacts' + here), hidden while
         selecting. Fixed to the window, so the screen keeps room to scroll the last row out from
         under it (ui/portfolio-actions.css). -->
    ${selecting ? "" : `<button class="new-chat-fab ab-fab portfolio-fab" type="button" data-portfolio-actions data-action-menu-button aria-haspopup="menu" aria-label="Add, import or export" title="Add, import or export">${FAB_PLUS_SVG}</button>`}`;
}

/// iOS ChartRangeSummary: the span's two dates ("Oct 1, 2026 → Oct 9, 2026", times when both
/// ends are the same day), then the return across it.
function rangeSummaryHtml(a, b, valueText) {
  const sameDay = new Date(a[0]).toDateString() === new Date(b[0]).toDateString();
  const dateOf = (ts) => new Date(ts).toLocaleString(undefined, sameDay
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", year: "numeric" });
  const delta = b[1] - a[1];
  const up = delta >= 0;
  const percent = a[1] !== 0 ? (delta / Math.abs(a[1])) * 100 : null;
  return `
    <div class="portfolio-range-dates">${deps.escapeHtml(dateOf(a[0]))} → ${deps.escapeHtml(dateOf(b[0]))}</div>
    <div class="portfolio-range-change ${up ? "gain" : "loss"}">${up ? "↗" : "↘"}${percent !== null ? ` <strong>${Math.abs(percent).toFixed(2)}%</strong>` : ""} (${up ? "+" : "-"}${deps.escapeHtml(valueText(Math.abs(delta)))})</div>`;
}

/// One chart screen's live readout: a scrubbed point puts its date and value up and hides the
/// range's change; a dragged span shows its summary above the big number instead (iOS
/// KasPriceChartScreen / PortfolioValueChartScreen headers).
function wireChartReadout({ root = rootEl, chart, points, dateAttr, valueAttr, changeAttr, current, valueText, dateOptions }) {
  const wrap = root.querySelector(`[data-portfolio-chart="${chart}"]`);
  const el = (attr) => (attr ? root.querySelector(`[${attr}]`) : null);
  const summary = () => root.querySelector("[data-portfolio-range-summary]");
  const reset = () => {
    const date = el(dateAttr), value = el(valueAttr), change = el(changeAttr), span = summary();
    if (date) date.hidden = true;
    if (span) span.hidden = true;
    if (value) value.textContent = current();
    if (change) change.style.visibility = "";
  };
  attachScrub(wrap, points, ([ts, v]) => {
    const date = el(dateAttr), value = el(valueAttr), change = el(changeAttr), span = summary();
    if (span) span.hidden = true;
    if (date) { date.hidden = false; date.textContent = new Date(ts).toLocaleString(undefined, dateOptions); }
    if (value) value.textContent = valueText(v);
    // Hidden rather than removed: the range's change under a past value would read as that
    // point's own move, and collapsing the row would shift the chart under the pointer.
    if (change) change.style.visibility = "hidden";
  }, reset, (a, b) => {
    const date = el(dateAttr), value = el(valueAttr), change = el(changeAttr), span = summary();
    if (date) date.hidden = true;
    if (value) value.textContent = current();
    if (change) change.style.visibility = "hidden";
    if (span) { span.hidden = false; span.innerHTML = rangeSummaryHtml(a, b, valueText); }
  });
}

function wirePriceScrubbing() {
  // The chart, the big number and the scrub read the same series, so they can never disagree.
  const inPair = pairHistory();
  const flipped = pairActive && pairUnit();
  wireChartReadout({
    root: priceRootEl,
    chart: "price",
    points: flipped ? (inPair || []) : history,
    dateAttr: "data-portfolio-price-date",
    valueAttr: "data-portfolio-price-value",
    changeAttr: "data-portfolio-price-24h",
    current: () => priceBigNumber(inPair),
    valueText: (v) => (flipped ? fmtPairAmount(v, { perKas: true }) : fmtPrice(v)),
    dateOptions: { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" },
  });
}
function wireValueScrubbing() {
  const shown = rootEl.querySelector("[data-portfolio-value-readout]")?.textContent || "--";
  wireChartReadout({
    chart: "value",
    points: valuePoints,
    dateAttr: "data-portfolio-value-date",
    valueAttr: "data-portfolio-value-readout",
    changeAttr: "data-portfolio-value-change",
    current: () => shown,
    valueText: chartMoney,
    dateOptions: { month: "short", day: "numeric", year: "numeric" },
  });
}

// --- Wallet's part (K a512e744): the price card, the full chart it opens, and Portfolio's figure ---

/** Kaspa's price on the Wallet tab: its figure, the move over the range its chart is on, and the line. */
function renderWalletPriceCard() {
  const host = document.querySelector("[data-wallet-price]");
  if (!host) return;
  const ranged = rangeChange(history)?.percent ?? null;
  const html = trendCardHtml({
    attrs: "data-wallet-price-open",
    icon: `<img src="${kaspaLogoUrl}" alt="" width="36" height="36"/>`,
    title: "Kaspa Price",
    value: price ? fmtPrice(price.price) : "--",
    // the live 24 h figure where that's the range: the line can be a quarter of an hour behind it (K 345a03c3 M20)
    changePercent: (rangeDays === 1 ? price?.change24h : null) ?? ranged ?? price?.change24h ?? null,
    rangeLabel: history.length >= 2 ? rangeLabel() : "24h",
    points: history,
  });
  if (host.dataset.painted === html) return;
  host.dataset.painted = html;
  host.innerHTML = html;
}
/** When the line last landed, not when it was last asked for: one that failed is asked for again. */
let walletChartAt = 0;
/** The Wallet tab coming up: the price again when it's old, and the line too when it's a quarter of an
 *  hour old. What's drawn stays until the new one lands. */
export function refreshWalletPrice() {
  if (!rootEl) return;
  render();
  const stale = !history.length || Date.now() - walletChartAt > 15 * 60_000;
  if (stale) { refreshData(); return; }
  const currency = currencyCode();
  fetchKasPrice({ currency }).then((result) => {
    if (!result || currencyCode() !== currency || result.fetchedAt === price?.fetchedAt) return;
    price = result;
    render();
  }).catch(() => {});
}
/** The full price chart on screen, or gone. */
export function showKasPrice(on) {
  if (priceShown === Boolean(on)) return;
  priceShown = Boolean(on);
  if (!priceShown) { if (priceRootEl) priceRootEl.replaceChildren(); return; }
  render();
  refreshData();
  // best-effort: the screen stands without these figures
  fetchKasMarketStats({ currency: deps.currencyCode?.().toLowerCase() || "usd" })
    .then(() => { if (priceShown) render(); }).catch(() => {});
}
/** What every portfolio is worth together, for Wallet's square: dots while the eye hides amounts,
 *  nothing with no portfolio or no price yet. */
export function portfoliosTotalText() {
  if (!state.portfolios.length || !price) return "";
  return fmtFiat(computeSummary(combinedPortfolioRows(state.portfolios), price.price).currentValue);
}

/** Every portfolio's rows for Wallet's figure, a transaction counted once (K f5def5c8
 *  combinedCurrentValue): a row from the same address and transaction, of the same type, counts
 *  once however many portfolios hold it - one address imported into two portfolios is the same
 *  Kaspa, which the plain sum of each portfolio's value counted twice. Rows typed by hand (no
 *  source transaction) always count. */
function combinedPortfolioRows(portfolios) {
  const seen = new Set();
  const rows = [];
  for (const portfolio of portfolios || []) {
    for (const tx of portfolio?.transactions || []) {
      if (!tx?.sourceTxId) { rows.push(tx); continue; }
      const key = `${tx.type}|${String(tx.sourceAddress || "").toLowerCase()}|${tx.sourceTxId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(tx);
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Transaction editor modal (iOS PortfolioTransactionEditor)
// ---------------------------------------------------------------------------

function toDatetimeLocal(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function trimmedNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return n.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}
function setEditorType(type) {
  modalsEl.querySelector("[data-portfolio-editor-type]").value = type;
  modalsEl.querySelectorAll("[data-portfolio-editor-type-option]").forEach((b) => b.classList.toggle("active", b.dataset.portfolioEditorTypeOption === type));
  // A transfer needs only its amount: no fee, and a footer saying what it means (iOS 7423330).
  const isTransfer = type === "transfer";
  const feeField = modalsEl.querySelector("[data-portfolio-editor-fee-field]");
  if (feeField) feeField.hidden = isTransfer;
  const note = modalsEl.querySelector("[data-portfolio-editor-transfer-note]");
  if (note) note.hidden = !isTransfer;
  updateEditorHint();
}
function openTxEditor(txId) {
  const portfolio = activePortfolio();
  if (!portfolio) return;
  const tx = txId ? (portfolio.transactions || []).find((t) => t.id === txId) : null;
  // an existing row in its own currency (its price is shown and saved in it), else the app's
  // (K e0ecf6ec PortfolioTransactionEditor.currency)
  const editCurrency = tx ? rowCurrencyOf(tx) : currencyCode();
  editingTx = { id: tx?.id || null, currency: editCurrency };
  const backdrop = modalsEl.querySelector("[data-portfolio-editor-modal]");
  modalsEl.querySelector("[data-portfolio-editor-title]").textContent = tx ? "Edit Transaction" : "Add Transaction";
  modalsEl.querySelector("[data-portfolio-editor-amount]").value = tx && tx.amountKas > 0 ? trimmedNumber(tx.amountKas) : "";
  // A new transaction is prefilled with the live price - recording a trade that just happened
  // needs no lookup - and stays editable for backdated entries (iOS).
  modalsEl.querySelector("[data-portfolio-editor-price]").value = tx && tx.amountKas > 0
    ? trimmedNumber((Number(tx.fiatValue) || 0) / tx.amountKas)
    : (price?.price > 0 ? trimmedNumber(price.price) : "");
  modalsEl.querySelector("[data-portfolio-editor-fee]").value = "";
  modalsEl.querySelector("[data-portfolio-editor-date]").value = toDatetimeLocal(tx?.timestamp ?? Date.now());
  const notes = settledNote(tx?.notes) || "";
  modalsEl.querySelector("[data-portfolio-editor-notes]").value = notes;
  modalsEl.querySelectorAll("[data-portfolio-editor-symbol]").forEach((el) => { el.textContent = symbolFor(editCurrency); });
  modalsEl.querySelector("[data-portfolio-editor-delete]").hidden = !tx;
  modalsEl.querySelector("[data-portfolio-editor-save]").textContent = tx ? "Save" : "Add";
  setEditorType(tx ? txKind(tx) : "buy");
  backdrop.hidden = false;
}

function closeTxEditor() {
  editingTx = null;
  modalsEl.querySelector("[data-portfolio-editor-modal]").hidden = true;
}

/** Quantity, price per coin and fee, as iOS records them; the ledger stores the total. */
function editorValues() {
  const num = (sel) => parsePortfolioNumber(modalsEl.querySelector(sel)?.value) ?? 0;
  const quantity = num("[data-portfolio-editor-amount]");
  const pricePerCoin = num("[data-portfolio-editor-price]");
  const fee = num("[data-portfolio-editor-fee]") || 0;
  const rawType = modalsEl.querySelector("[data-portfolio-editor-type]")?.value;
  const type = rawType === "sell" || rawType === "transfer" ? rawType : "buy";
  // A transfer only needs its amount: it has no price that counts for anything.
  // no more than all the Kaspa there is (KaPay 5848fb0)
  const valid = quantity > 0 && quantity <= PORTFOLIO_MAX_KAS && (type === "transfer" || pricePerCoin > 0);
  const base = quantity > 0 && pricePerCoin > 0 ? quantity * pricePerCoin : null;
  // A transfer's total is what the KAS was worth when it moved - a note on the row, counted nowhere.
  const total = base === null ? null : type === "buy" ? base + fee : type === "sell" ? base - fee : base;
  return { quantity, pricePerCoin, fee, type, valid, total };
}
function updateEditorHint() {
  const v = editorValues();
  const label = modalsEl.querySelector("[data-portfolio-editor-total-label]");
  const total = modalsEl.querySelector("[data-portfolio-editor-total]");
  const save = modalsEl.querySelector("[data-portfolio-editor-save]");
  if (label) label.textContent = v.type === "buy" ? "Total Spent" : v.type === "sell" ? "Total Received" : "Value at the Time";
  // Not masked by the eye - it is the figure being typed (iOS editor's Total).
  if (total) total.textContent = currencyText(v.total ?? 0, editingTx?.currency || currencyCode());
  if (save) save.disabled = !v.valid;
}

function saveTxEditor() {
  const v = editorValues();
  if (!v.valid) return;
  const amount = v.quantity;
  const type = v.type;
  // A transfer with no price is still a complete record.
  const fiatValue = v.total ?? 0;
  const dateRaw = modalsEl.querySelector("[data-portfolio-editor-date]")?.value;
  const timestamp = dateRaw ? new Date(dateRaw).getTime() : Date.now();
  const notes = modalsEl.querySelector("[data-portfolio-editor-notes]")?.value?.trim() || null;
  const fiatCurrency = editingTx?.currency || currencyCode();

  const portfolio = activePortfolio();
  if (!portfolio) { closeTxEditor(); render(); return; }
  portfolio.transactions ||= [];
  if (editingTx?.id) {
    const index = portfolio.transactions.findIndex((t) => t.id === editingTx.id);
    if (index >= 0) {
      // Preserve on-chain provenance fields; a manual edit clears the needs-price warning.
      const existing = portfolio.transactions[index];
      portfolio.transactions[index] = { ...existing, type, amountKas: amount, fiatValue, fiatCurrency, timestamp, notes };
    }
  } else {
    portfolio.transactions.push({ id: nowId(), type, amountKas: amount, fiatValue, fiatCurrency, timestamp, notes });
  }
  saveState();
  closeTxEditor();
  render();
}

// ---------------------------------------------------------------------------
// CSV import/export (CoinMarketCap "Transaction History" format — matches iOS)
// ---------------------------------------------------------------------------

/** The export as { filename, csv }, or null (with the toast said) when there is nothing to export. */
function buildCsvExport() {
  const portfolio = activePortfolio();
  if (!(portfolio?.transactions || []).length) { deps.showToast?.("Nothing to export yet. Add a transaction first"); return null; }
  return { filename: `${portfolioExportBaseName(portfolio)}.csv`, csv: portfolioCsvText(portfolio, { currency: currencyCode() }) };
}

/** The export's file name: the name the portfolio has in the app ("Long Term.csv"), so each portfolio
 *  has its own file, recognizable in Downloads and Nextcloud; "Portfolio" when it has none (KaPay
 *  953b255). Characters a file name can't hold are dropped, and it stops at 60 characters. */
function portfolioExportBaseName(portfolio) {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(portfolio?.name ?? "").replace(/[/\\:?*"<>|\u0000-\u001f\u007f-\u009f]/g, "").trim();
  return cleaned ? Array.from(cleaned).slice(0, 60).join("") : "Portfolio";
}

async function exportCsv() {
  const built = buildCsvExport();
  if (!built) return;
  try {
    await saveFile(built.filename, "text/csv", built.csv);
  } catch {
    deps.showToast?.("Export failed. Couldn't write the CSV file");
  }
}

/** Same CSV as Export CSV, uploaded into the K folder of the connected Nextcloud. */
async function exportToNextcloud() {
  const built = buildCsvExport();
  if (!built) return;
  try {
    const path = await uploadToKaChatFolder(new Blob([built.csv], { type: "text/csv" }), built.filename, "text/csv", { keepSpaces: true });
    deps.showToast?.(`Saved to ${path} in Nextcloud.`);
  } catch (error) {
    deps.showToast?.(`Export to Nextcloud failed: ${error?.message || "unknown error"}`);
  }
}

/** The picked file goes through the same import as a file from disk. */
function importFromNextcloud() {
  openNextcloudFilePicker({
    allowedExtensions: ["csv", "txt"],
    onPicked: async (file) => {
      let result;
      try { result = importCsvText(await downloadNextcloudText(file.path)); }
      catch (error) { deps.showToast?.(`Import from Nextcloud failed: ${error?.message || "unknown error"}`, { style: "error" }); return; }
      showImportToast(result);
    },
  });
}

/** Reads a CSV in (importPortfolioCsv in ui/portfolio-sync.js): each row goes to the portfolio its
 *  `Portfolio` column names - found by name, made, or the untouched "Portfolio 1" renamed - and
 *  rows without one to the active portfolio, which then becomes the first portfolio imported into.
 *  { count, portfolioNames }. */
function importCsvText(content) {
  // a CSV import still makes one when every portfolio was deleted (K 5213b7a2
  // ensureActivePortfolio(seedIfNone: true)): its "Portfolio 1", renamed to the file's portfolio
  ensureDefaultPortfolio();
  seedPortfolio();
  const before = state.activeId;
  // the rows' currency: their Currency column, the header's, else the app's (K e0ecf6ec)
  const result = importPortfolioCsv(state, content, {
    fees, maxPortfolios: MAX_PORTFOLIOS, newId: nowId,
    currency: currencyCode(), knownCurrency: (code) => Object.prototype.hasOwnProperty.call(CURRENCY_SYMBOLS, code),
  });
  if (result.count > 0) {
    if (state.activeId !== before) exitSelectMode();
    saveState();
    render();
    // A re-imported export can carry rows whose price was still loading when it was written -
    // price them by their date like any other.
    startPriceBackfillIfNeeded();
  }
  return result;
}

/** The import's toast, in iOS's error style when nothing came in. */
function showImportToast(result) {
  deps.showToast?.(portfolioCsvImportMessage(result), result.count > 0 ? undefined : { style: "error" });
}

// ---------------------------------------------------------------------------
// On-chain address import (iOS PortfolioAddressImporter): every received tx becomes a buy,
// every sent tx a sell, priced at that day's historical KAS price.
// ---------------------------------------------------------------------------

const IMPORT_MAX_TRANSACTIONS = 10_000;
/** More Kaspa than there is: a server's nonsense, not a ledger row (K audit 2026-12-04 L19). */
const IMPOSSIBLE_SOMPI = 3_000_000_000_000_000_000n;

/** Which way `tx` went for `address`, and how much, for a ledger row (K f5def5c8
 *  PortfolioAddressImporter.direction(of:for:ownAddresses:)): the account's own addresses
 *  (`ownAddresses`, lowercased) count as change - an output to one of them is neither the payment
 *  nor a sale, and a send whose only other outputs went to them is a move, and null. Without this,
 *  a send that paid its change to a fresh address (a quantum source, or one it emptied) recorded
 *  that change, usually the smallest output, as the sale: 990 KAS sent, a sell of 9.99. */
function txDirectionForAddress(tx, address, ownAddresses = new Set()) {
  const inputs = tx.inputs || [];
  const outputs = tx.outputs || [];
  const self = String(address || "").toLowerCase();
  const weAreSender = inputs.some((input) => String(input.previous_outpoint_address || "").toLowerCase() === self);
  let totalToUs = 0n;
  let totalToOthers = 0n;
  let recipientAmount = 0n;
  let haveRecipient = false;
  for (const output of outputs) {
    const outAddress = String(output.script_public_key_address || "").toLowerCase();
    const amount = BigInt(output.amount || 0);
    if (!outAddress) continue;
    if (outAddress === self) {
      totalToUs += amount;
    } else if (ownAddresses.has(outAddress)) {
      continue;
    } else {
      totalToOthers += amount;
      if (!haveRecipient || amount < recipientAmount) { recipientAmount = amount; haveRecipient = true; }
    }
  }
  if (weAreSender && totalToOthers > 0n) return { isOutgoing: true, amountSompi: haveRecipient ? recipientAmount : totalToOthers };
  if (!weAreSender && totalToUs > 0n) return { isOutgoing: false, amountSompi: totalToUs };
  return null;
}

/** The network fee `address` paid on `tx`, in sompi (iOS feeSompi(of:paidBy:)): everything its
 *  inputs spent minus everything its outputs paid out. Only for a transaction `address` sent -
 *  one of its coins is an input - and only when every input's amount is known (the REST API
 *  resolves them with resolve_previous_outpoints), since a missing amount would make any
 *  difference a guess. Null otherwise, or when nothing was paid. The whole fee goes to
 *  `address`: KaChat's sends spend one address's coins. */
function feeSompiPaidBy(tx, address) {
  const inputs = tx.inputs || [];
  if (!inputs.some((input) => input.previous_outpoint_address === address)) return null;
  let spent = 0n;
  for (const input of inputs) {
    const amount = input.previous_outpoint_amount;
    if (amount === null || amount === undefined || amount === "") return null;
    try { spent += BigInt(amount); } catch { return null; }
  }
  let paidOut = 0n;
  for (const output of tx.outputs || []) {
    try { paidOut += BigInt(output.amount || 0); } catch { return null; }
  }
  if (spent <= paidOut || spent - paidOut > IMPOSSIBLE_SOMPI) return null;
  return Number(spent - paidOut);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setImportProgress(text) {
  if (addressImport) addressImport.progress = text;
  const el = modalsEl.querySelector("[data-portfolio-import-progress]");
  if (el) el.textContent = text || "";
}

// --- address field: raw address or a .kachat username (iOS PortfolioAddAddressView, K 518fdc8c) ---

function looksLikeRawAddress(input) {
  const lower = String(input || "").toLowerCase();
  return lower.startsWith("kaspa:") || lower.startsWith("kaspatest:");
}

/// A checksum-valid address of the running network (iOS KaspaAddress.isValid).
function isValidRawAddress(input) {
  const text = String(input || "").trim();
  return text.toLowerCase().startsWith(`${ADDRESS_HRP}:`) && isValidKaspaAddress(text);
}

function shortenAddress(address) {
  return address.length > 26 ? `${address.slice(0, 16)}...${address.slice(-8)}` : address;
}

/** What Import actually runs against: the resolved owner of a typed username, else the raw input. */
function importEffectiveAddress() {
  return addressImport?.resolvedAddress || addressImport?.input || "";
}

function canImportAddress() {
  if (!addressImport || addressImport.busy) return false;
  if (addressImport.resolvedAddress) return true;
  return isValidRawAddress(addressImport.input);
}

/** Under-field status line + button states — port of iOS's `validationStatus`: nothing while
 *  empty or mid-resolution, "Resolves to ..." for a resolved username, a quiet "No username found",
 *  or the raw address's valid/invalid affordance. */
function syncImportModal() {
  if (!modalsEl) return;
  const startBtn = modalsEl.querySelector("[data-portfolio-import-start]");
  const pasteBtn = modalsEl.querySelector("[data-portfolio-import-paste]");
  const scanBtn = modalsEl.querySelector("[data-portfolio-import-scan]");
  const status = modalsEl.querySelector("[data-portfolio-import-status]");
  if (startBtn) startBtn.disabled = !canImportAddress();
  if (pasteBtn) pasteBtn.disabled = Boolean(addressImport?.busy);
  if (scanBtn) scanBtn.disabled = Boolean(addressImport?.busy);
  const ownBtn = modalsEl.querySelector("[data-portfolio-import-own]");
  if (ownBtn) {
    const own = chattingAddress();
    ownBtn.hidden = !own || String(addressImport?.input || "").trim() === own;
    ownBtn.disabled = Boolean(addressImport?.busy);
  }
  if (!status) return;

  const input = addressImport?.input || "";
  status.style.color = "";
  // Who the address resolves to (iOS ac0ef19): the create-chat card under the status.
  let cardHost = modalsEl.querySelector("[data-portfolio-import-card]");
  // iOS order: the field, who it resolves to, then the status line.
  if (!cardHost) { cardHost = document.createElement("div"); cardHost.dataset.portfolioImportCard = ""; status.insertAdjacentElement("beforebegin", cardHost); }
  const showCard = (address, domain) => { cardHost.innerHTML = address ? (deps.addressCardHtml?.(address, { domain, onLoaded: () => syncImportModal() }) || "") : ""; };
  showCard(null);
  if (addressImport?.resolving) { status.textContent = "Looking up username..."; return; }
  if (!input) { status.textContent = ""; return; }
  if (addressImport.resolvedAddress) {
    status.textContent = `Resolved: ${addressImport.resolvedDomain || ""} ${shortenAddress(addressImport.resolvedAddress)}`;
    status.style.color = "var(--ios-green)";
    showCard(addressImport.resolvedAddress, addressImport.resolvedDomain);
    return;
  }
  if (addressImport.notFound) { status.textContent = notFoundMessage(input, addressImport.nameResolutions || []); return; }
  if (looksLikeRawAddress(input)) {
    const valid = isValidRawAddress(input);
    status.textContent = valid ? "Valid address" : "Invalid address format";
    status.style.color = valid ? "var(--ios-green)" : "var(--ios-red)";
    if (valid) showCard(input, null);
    return;
  }
  status.textContent = "";
}

// Bumped on every keystroke so an in-flight lookup for older input can't land on newer input.
let nameResolveSeq = 0;

function handleImportInputChange(raw) {
  if (!addressImport || addressImport.busy) return;
  const trimmed = String(raw || "").trim();
  addressImport.input = trimmed;
  addressImport.resolvedAddress = null;
  addressImport.resolvedDomain = null;
  addressImport.notFound = false;
  addressImport.resolving = false;
  addressImport.nameResolutions = [];
  const seq = (nameResolveSeq += 1);

  if (trimmed && !looksLikeRawAddress(trimmed) && looksLikeName(trimmed)) {
    addressImport.resolving = true;
    resolveImportDomain(trimmed, seq);
  }
  syncImportModal();
}

/** Clipboard fill for the address field — the desktop equivalent of iOS's Paste button. Setting
 *  the field's value programmatically fires no `input` event, so the change is fed through by
 *  hand (mirroring iOS, where assigning `addressText` triggers `handleInputChange`). */
async function pasteIntoImportField() {
  if (!addressImport || addressImport.busy) return;
  let text = "";
  try {
    text = String((await navigator.clipboard.readText()) || "").trim();
  } catch {
    setImportProgress("Couldn't read the clipboard. Paste into the field with Cmd+V instead.");
    return;
  }
  if (!text) return;
  // Strip URI query params (kaspa:addr?amount=...) so only the address itself lands in the
  // field — same normalization iOS's scan/paste handler applies.
  if (looksLikeRawAddress(text)) text = text.split("?")[0];
  fillImportField(text);
}

/** Camera scan for the address field, the desktop equivalent of iOS's Scan button
 *  (PortfolioTransactionsView's `showQRScanner` / `handleScannedQRCode`). The scanner
 *  already strips a `kaspa:addr?amount=...` query, and the result is fed through the
 *  SAME path the Paste button uses, so name resolution and validation still run. */
async function scanIntoImportField() {
  if (!addressImport || addressImport.busy) return;
  let scanned = null;
  try {
    scanned = await scanKaspaAddress();
  } catch {
    setImportProgress("The QR scanner could not be opened. Paste or type the address instead.");
    return;
  }
  // The sheet may have been closed while the scanner was up.
  if (!scanned || !addressImport || addressImport.busy) return;
  fillImportField(scanned);
}

/** Programmatic field fill: setting `value` fires no `input` event, so the change is fed
 *  through by hand (mirroring iOS, where assigning `addressText` triggers `handleInputChange`). */
function fillImportField(text) {
  const field = modalsEl.querySelector("[data-portfolio-import-address]");
  if (field) field.value = text;
  setImportProgress("");
  handleImportInputChange(text);
}

/** Debounced forward resolution — the same 300ms wait-then-check-input-unchanged pattern iOS
 *  uses, so mid-typing keystrokes never each fire a name lookup. */
async function resolveImportDomain(domain, seq) {
  await sleep(300);
  if (seq !== nameResolveSeq || addressImport?.input !== domain) return;

  // .kachat only (K 518fdc8c): the same resolution as sends and new chats. The answer is kept for
  // the not-found message.
  let resolution = null;
  let results = [];
  try {
    ({ results, resolution } = await deps.engine.lookUpName(domain));
  } catch { resolution = null; }

  // Input may have moved on while the lookup was in flight — a stale answer must not overwrite
  // the state for what's in the field now.
  if (seq !== nameResolveSeq || addressImport?.input !== domain) return;
  addressImport.nameResolutions = results || [];
  addressImport.resolvedAddress = resolution?.ownerAddress || null;
  addressImport.resolvedDomain = resolution?.domain || null;
  addressImport.notFound = !resolution;
  addressImport.resolving = false;
  syncImportModal();
}

/** Backoff schedule for a failing history page: retry the SAME offset with growing pauses before
 *  declaring the fetch incomplete, instead of aborting the whole import on the first hiccup.
 *  Port of PortfolioAddressImporter.pageRetryDelaysSeconds. */
const PAGE_RETRY_DELAYS_MS = [0, 1000, 3000, 8000];
const IMPORT_PAGE_SIZE = 200;

/** Same endpoint and paging as before, but a failing page retries the SAME offset on a growing
 *  backoff — and when the retries are exhausted, whatever was fetched so far is returned (marked
 *  incomplete) so the import can still save the rows it has. A 429 on page 4 used to discard
 *  pages 1 through 3 entirely. Port of PortfolioAddressImporter.fetchTransactionsResumable. */
async function fetchTransactionsResumable(address, onProgress) {
  const base = String(getEndpoint("kaspaApi") || "https://api.kaspa.org").replace(/\/+$/, "");
  const all = [];
  let offset = 0;

  while (all.length < IMPORT_MAX_TRANSACTIONS) {
    const url = `${base}/addresses/${encodeURIComponent(address)}/full-transactions`
      + `?limit=${IMPORT_PAGE_SIZE}&offset=${offset}&resolve_previous_outpoints=light`;

    let page = null;
    for (let attempt = 0; attempt < PAGE_RETRY_DELAYS_MS.length; attempt += 1) {
      if (PAGE_RETRY_DELAYS_MS[attempt] > 0) await sleep(PAGE_RETRY_DELAYS_MS[attempt]);
      try {
        const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
        if (!response.ok) continue;
        const json = await response.json();
        if (!Array.isArray(json)) continue;
        page = json;
        break;
      } catch { /* network hiccup — the next attempt waits longer */ }
    }

    if (page === null) return { transactions: all, complete: false };
    if (!page.length) break;
    // a block reward the chain never accepted paid nothing: not a ledger row (the page's full
    // count still decides whether there is another page) - iOS d194a38
    all.push(...page.filter(transactionBelongsInHistory));
    onProgress(`Fetching transactions… (${all.length})`);
    if (page.length < IMPORT_PAGE_SIZE) break;
    offset += IMPORT_PAGE_SIZE;
  }

  // more history than this: what's here goes in, and it isn't called all of it (K audit 2026-12-04 L18)
  return { transactions: all.slice(0, IMPORT_MAX_TRANSACTIONS), complete: all.length < IMPORT_MAX_TRANSACTIONS };
}

/** Imports `address`'s on-chain history into the active portfolio. The rows are SAVED FIRST —
 *  with whatever prices the persistent day cache already knows — and everything still unpriced
 *  is handed to the background backfill, so a CoinGecko rate limit can never cost the user the
 *  ledger data itself. Mirrors iOS: PortfolioAddressImporter.importAddress returns rows and
 *  PortfolioViewModel.importAddress persists them before kicking off startPriceBackfillIfNeeded. */
/// Ends an address import the way iOS does (AddPortfolioAddressSheet.startImport): the sheet
/// closes, then one toast says how it went.
function finishAddressImport(message) {
  if (addressImport) addressImport.busy = false;
  closeAddressImportSheet();
  if (message) deps.showToast?.(message);
}

function closeAddressImportSheet() {
  addressImport = null;
  nameResolveSeq += 1; // any in-flight name lookup belongs to a sheet that's gone
  closeActiveScanner(); // and so does any camera it opened
  const modal = modalsEl?.querySelector("[data-portfolio-import-modal]");
  if (modal) modal.hidden = true;
}

async function runAddressImport(addressRaw) {
  const address = String(addressRaw || "").trim();
  // Usernames never reach this check: the field resolves them to an address before Import is
  // enabled.
  if (!isValidRawAddress(address)) {
    finishAddressImport("That doesn't look like a valid Kaspa address.");
    return;
  }
  // no portfolio to import into (every one deleted; the + asks for one first) - K's noActivePortfolio
  const startedIn = activePortfolio();
  if (!startedIn) {
    finishAddressImport("No active portfolio to import into.");
    return;
  }
  addressImport.busy = true;
  syncImportModal();

  try {
    // The portfolio the import started in, which is also where its rows and fees land.
    const targetPortfolioId = startedIn.id;
    // The account it started in: the fetch takes a while, and an account switch meanwhile reloads
    // `state` with the other account's portfolios, which must not get this address's history.
    const accountKey = deps.accountScopedKey(PORTFOLIO_KEY);
    const sheet = addressImport;

    // Every address of the account, so change to one of them isn't recorded as a sale (K f5def5c8),
    // read for the account that started the import.
    const lowered = address.toLowerCase();
    const ownAddresses = accountOwnAddresses(address);

    setImportProgress("Fetching transactions…");
    const historyResult = await fetchTransactionsResumable(address, setImportProgress);
    if (deps.accountScopedKey(PORTFOLIO_KEY) !== accountKey) {
      if (addressImport === sheet) finishAddressImport("Import stopped: the account changed. Nothing was imported.");
      return;
    }

    // Re-importing the same address only adds transactions this portfolio doesn't hold yet: another one holding
    // them doesn't keep them out of here (K audit 2026-12-04 M20). Read after the fetch, so rows another import of
    // this address saved meanwhile count too.
    const existingTxIds = new Set();
    for (const tx of state.portfolios.find((p) => p.id === targetPortfolioId)?.transactions || []) {
      if (tx.sourceAddress === address && tx.sourceTxId) existingTxIds.add(tx.sourceTxId);
    }
    // A swap added from Buy/Sell History is in the portfolio under its swap key, not its Kaspa
    // txid: its Kaspa transaction (a Trestly trade, a ChangeNOW sale K paid) isn't imported again as
    // a plain buy or sell (K 46bde0ad, audit 2026-12-01-3 W2), as Add to Portfolio already checks.
    const targetKeys = new Set();
    for (const tx of state.portfolios.find((p) => p.id === targetPortfolioId)?.transactions || []) {
      if (tx.sourceTxId) targetKeys.add(tx.sourceTxId);
    }
    for (const id of kaspaTxIdsHeldAsSwaps(targetKeys, storedSwapHistory())) existingTxIds.add(id);
    // Fees are deduped per portfolio by txid (iOS existingFeeTxIds).
    const existingFeeTxIds = new Set(fees.filter((f) => f.portfolioId === targetPortfolioId).map((f) => f.txId));
    // Those of the account's addresses this portfolio already follows (K f5def5c8
    // trackedOwnSources): Kaspa arriving only from them was counted when it first came in, so it's
    // a transfer here.
    const trackedOwnSources = new Set(
      [
        ...(state.portfolios.find((p) => p.id === targetPortfolioId)?.transactions || []).map((tx) => tx.sourceAddress),
        ...fees.filter((f) => f.portfolioId === targetPortfolioId).map((f) => f.sourceAddress),
      ].map((value) => String(value || "").toLowerCase()).filter((value) => ownAddresses.has(value)),
    );

    const candidates = [];
    const feeCandidates = [];
    // Transactions this address sent whose every input is one of the account's own addresses: what
    // reached another of them is a move, not new money (K f5def5c8 ownMoveTxIds).
    const ownMoveTxIds = new Set();
    for (const tx of historyResult.transactions) {
      const txId = tx.transaction_id;
      const blockTime = Number(tx.block_time);
      const inputAddresses = (tx.inputs || []).map((input) => String(input.previous_outpoint_address || "").toLowerCase());
      const allInputsOwn = inputAddresses.length > 0 && inputAddresses.every((value) => value === lowered || ownAddresses.has(value));
      if (txId && allInputsOwn && inputAddresses.includes(lowered)) ownMoveTxIds.add(txId);
      // Fees first and on their own terms: a message to yourself has no buy or sell in it
      // (no direction) but it still paid a fee.
      if (txId && !existingFeeTxIds.has(txId) && Number.isFinite(blockTime) && blockTime > 0) {
        const feeSompi = feeSompiPaidBy(tx, address);
        if (feeSompi !== null) {
          feeCandidates.push({ txId, sompi: feeSompi, timestamp: blockTime, day: utcDayKey(blockTime) });
          existingFeeTxIds.add(txId);
        }
      }
      if (!txId || existingTxIds.has(txId) || !Number.isFinite(blockTime) || blockTime <= 0) continue;
      const direction = txDirectionForAddress(tx, address, ownAddresses);
      if (!direction || direction.amountSompi > IMPOSSIBLE_SOMPI) continue;
      // Arriving only from the account's own addresses, one of which this portfolio already
      // follows: that address's row left it out as change, and its cost is already in here.
      // Recorded, but as a transfer, so it isn't counted twice (K f5def5c8).
      const type = direction.isOutgoing ? "sell"
        : allInputsOwn && inputAddresses.some((value) => trackedOwnSources.has(value)) ? "transfer"
        : "buy";
      candidates.push({
        txId,
        type,
        amountKas: Number(direction.amountSompi) / 1e8,
        timestamp: blockTime,
        day: utcDayKey(blockTime),
      });
    }
    // This address moved Kaspa to another of the account's addresses this portfolio already
    // follows, imported first as a buy: that buy is a transfer now, since this address's own buys
    // already count that Kaspa and its row leaves the move out. Not for a transaction this address
    // already had a row for: an older import recorded its change as a sale, which that buy still
    // balances (K f5def5c8).
    const ownMoves = [...ownMoveTxIds].filter((id) => !existingTxIds.has(id));
    let relabeled = 0;
    if (ownMoves.length) {
      const moves = new Set(ownMoves);
      for (const row of state.portfolios.find((p) => p.id === targetPortfolioId)?.transactions || []) {
        const source = String(row.sourceAddress || "").toLowerCase();
        if (row.type !== "buy" || !row.sourceTxId || !moves.has(row.sourceTxId)
          || !source || source === lowered || !ownAddresses.has(source)) continue;
        row.type = "transfer";
        relabeled += 1;
      }
    }
    if (!candidates.length && !feeCandidates.length) {
      if (relabeled) { saveState(); render(); }
      finishAddressImport(historyResult.complete
        ? "No new transactions found for this address."
        : "Couldn't fetch this address's transactions. Check your connection and try again.");
      return;
    }

    // Prices the day cache already holds are applied for free (no network call at all); every
    // other row lands with the pending sentinel and is filled in by the backfill below. Fees are
    // priced in the same batch as the rows.
    const currency = currencyCode();
    const uniqueDays = [...new Set([...candidates.map((c) => c.day), ...feeCandidates.map((c) => c.day)])];
    const priceByDay = peekDailyPrices(uniqueDays, currency);

    // The portfolio the import started in - unless it was deleted meanwhile.
    const portfolio = state.portfolios.find((p) => p.id === targetPortfolioId) || activePortfolio();
    if (!portfolio) {
      finishAddressImport("No active portfolio to import into.");
      return;
    }
    portfolio.transactions ||= [];
    let missingPriceCount = 0;
    for (const c of candidates) {
      const dayPrice = priceByDay[c.day];
      const priced = Number.isFinite(dayPrice);
      if (!priced) missingPriceCount += 1;
      portfolio.transactions.push({
        id: nowId(),
        type: c.type,
        amountKas: c.amountKas,
        fiatValue: priced ? c.amountKas * dayPrice : 0,
        fiatCurrency: currency,
        timestamp: c.timestamp,
        notes: importedNote(c.txId, !priced),
        sourceAddress: address,
        sourceTxId: c.txId,
      });
    }
    for (const c of feeCandidates) {
      const dayPrice = priceByDay[c.day];
      fees.push({
        txId: c.txId,
        portfolioId: portfolio.id,
        sourceAddress: address,
        amountSompi: c.sompi,
        timestamp: c.timestamp,
        fiatValue: Number.isFinite(dayPrice) ? (c.sompi / 1e8) * dayPrice : null,
        ...(Number.isFinite(dayPrice) ? { fiatCurrency: currency } : {}),
      });
    }
    // Saved BEFORE any pricing network call — this is the whole point: the ledger survives a
    // mid-import rate limit, whatever CoinGecko does next.
    saveState();
    if (feeCandidates.length) saveFees();
    render();

    // iOS PortfolioTransactionsView's import toast, in its order.
    finishAddressImport(
      `Imported ${candidates.length} transaction${candidates.length === 1 ? "" : "s"}`
      + (feeCandidates.length ? `. Network fees counted: ${feeCandidates.length}` : "")
      + (missingPriceCount ? `. Prices for ${missingPriceCount} are still loading and will fill in automatically` : "")
      + (historyResult.complete ? "" : ". Some history couldn't be fetched, re-add this address later to import the rest"),
    );
    startPriceBackfillIfNeeded();
  } catch {
    finishAddressImport("Import failed.");
  } finally {
    if (addressImport) { addressImport.busy = false; syncImportModal(); }
  }
}

// ---------------------------------------------------------------------------
// Background price backfill (iOS PortfolioViewModel.startPriceBackfillIfNeeded)
// ---------------------------------------------------------------------------

/** Any row still waiting on its price - from an address import, or a CSV re-import of one (which
 *  carries the marker but not the on-chain source). Only the date is needed (iOS 98f5009). */
function pendingPriceRows() {
  const rows = [];
  for (const p of state.portfolios) {
    for (const tx of p.transactions || []) {
      if (isPricePending(tx.notes)) rows.push(tx);
    }
  }
  return rows;
}

/** Fee records whose day's price is not known yet. */
function pendingPriceFees() {
  return fees.filter((fee) => !Number.isFinite(fee.fiatValue));
}

function hasPendingPrices() {
  return pendingPriceRows().length > 0 || pendingPriceFees().length > 0;
}

/** Prices auto-imported rows the import itself couldn't price. Runs a few passes on a growing
 *  backoff — each pass retries the batched range call first (cheap: cache + at most one request)
 *  and then walks the leftover days through the paced per-day fallback, saving every price the
 *  moment it lands so rows fill in incrementally rather than all-or-nothing. One loop at a time;
 *  re-triggering while it runs is a no-op (the running loop picks up any newly imported rows on
 *  its next pass). */
function startPriceBackfillIfNeeded() {
  if (priceBackfillTimer || !hasPendingPrices()) return;
  const accountKey = deps.accountScopedKey(PORTFOLIO_KEY);
  const token = {};
  priceBackfillTimer = token;
  // An account switch reloaded `state` out from under this loop — its rows are gone. The token
  // also catches a switch away and back while it slept.
  const stillCurrent = () => priceBackfillTimer === token && deps.accountScopedKey(PORTFOLIO_KEY) === accountKey;
  (async () => {
    for (const delay of [0, 30_000, 120_000, 300_000]) {
      if (delay > 0) await sleep(delay);
      if (!stillCurrent() || !hasPendingPrices()) break;
      await runPriceBackfillPass(stillCurrent);
    }
    if (priceBackfillTimer === token) priceBackfillTimer = null;
  })().catch(() => { if (priceBackfillTimer === token) priceBackfillTimer = null; });
}

/** Retires the running loop: it belonged to the account before a switch. */
function cancelPriceBackfill() {
  priceBackfillTimer = null;
}

async function runPriceBackfillPass(stillCurrent) {
  const currency = currencyCode();
  const pending = pendingPriceRows();
  const pendingFees = pendingPriceFees();
  if (!pending.length && !pendingFees.length) return;
  const days = [...new Set([
    ...pending.map((tx) => utcDayKey(tx.timestamp)),
    ...pendingFees.map((fee) => utcDayKey(fee.timestamp)),
  ])];

  const prices = await resolveDailyPrices(days, currency);
  // Days the batched range couldn't cover (older than CoinGecko's keyless 365-day window, or
  // the range call failed): paced per-day fallback, newest first, capped per pass so one pass
  // stays bounded — the rest wait for the next pass.
  const missing = days.filter((day) => prices[day] === undefined).sort().reverse().slice(0, 30);
  for (const day of missing) {
    if (!stillCurrent()) return;
    const value = await resolveDailyPriceSingle(day, currency);
    if (value !== null) prices[day] = value;
    await sleep(PRICE_REQUEST_SPACING_MS);
  }

  if (!stillCurrent()) return;
  let changed = false;
  for (const p of state.portfolios) {
    for (const tx of p.transactions || []) {
      if (!isPricePending(tx.notes)) continue;
      const dayPrice = prices[utcDayKey(tx.timestamp)];
      if (!Number.isFinite(dayPrice) && isBeyondPriceHistory(utcDayKey(tx.timestamp))) {
        const settled = settledNote(tx.notes);
        tx.notes = settled ? `${settled} · ${PRICE_TOO_OLD_NOTE}` : PRICE_TOO_OLD_NOTE;
        changed = true;
        continue;
      }
      if (!Number.isFinite(dayPrice)) continue;
      tx.fiatValue = (Number(tx.amountKas) || 0) * dayPrice;
      tx.fiatCurrency = currency;
      tx.notes = settledNote(tx.notes);
      changed = true;
    }
  }
  if (changed) saveState();
  let feesChanged = false;
  for (const fee of fees) {
    if (Number.isFinite(fee.fiatValue)) continue;
    const dayPrice = prices[utcDayKey(fee.timestamp)];
    if (!Number.isFinite(dayPrice)) continue;
    fee.fiatValue = ((Number(fee.amountSompi) || 0) / 1e8) * dayPrice;
    fee.fiatCurrency = currency;
    feesChanged = true;
  }
  if (feesChanged) saveFees();
  if (changed || feesChanged) render();
}

// ---------------------------------------------------------------------------
// Modals (transaction editor + address import) — live outside rootEl so render() can't wipe them
// ---------------------------------------------------------------------------

function buildModals() {
  modalsEl = document.createElement("div");
  modalsEl.innerHTML = `
    <div class="modal-backdrop" data-portfolio-editor-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Transaction">
        <div class="modal-header">
          <div><p class="modal-kicker">Portfolio</p><h2 data-portfolio-editor-title>Add Transaction</h2></div>
          <button class="modal-close" type="button" data-portfolio-editor-close aria-label="Close">×</button>
        </div>
        <div class="portfolio-editor-body">
          <div class="settings-segmented full" role="group" aria-label="Type">
            <button type="button" class="settings-segmented-option active" data-portfolio-editor-type-option="buy">Buy</button>
            <button type="button" class="settings-segmented-option" data-portfolio-editor-type-option="sell">Sell</button>
            <button type="button" class="settings-segmented-option" data-portfolio-editor-type-option="transfer">Transfer</button>
          </div>
          <p class="field-hint" data-portfolio-editor-transfer-note hidden>KAS moved between your own addresses - sent away and brought back, or wallet to wallet. It doesn't change your holdings, cost or profit.</p>
          <input type="hidden" data-portfolio-editor-type value="buy" />
          <label class="portfolio-editor-field">
            <span>Quantity</span>
            <span class="portfolio-editor-unit-row"><input type="text" inputmode="decimal" placeholder="0.00" data-portfolio-editor-amount /><em>${KAS_UNIT}</em></span>
          </label>
          <label class="portfolio-editor-field">
            <span>Price Per Coin</span>
            <span class="portfolio-editor-unit-row"><em data-portfolio-editor-symbol>$</em><input type="text" inputmode="decimal" placeholder="0.00" data-portfolio-editor-price /></span>
          </label>
          <label class="portfolio-editor-field" data-portfolio-editor-fee-field>
            <span>Fee (optional)</span>
            <span class="portfolio-editor-unit-row"><em data-portfolio-editor-symbol>$</em><input type="text" inputmode="decimal" placeholder="0.00" data-portfolio-editor-fee /></span>
          </label>
          <label class="portfolio-editor-field">
            <span>Date</span>
            <input type="datetime-local" data-portfolio-editor-date />
          </label>
          <label class="portfolio-editor-field">
            <span>Notes (optional)</span>
            <textarea rows="2" maxlength="120" placeholder="Notes (optional)" data-portfolio-editor-notes></textarea>
          </label>
          <div class="portfolio-editor-field portfolio-editor-total"><span data-portfolio-editor-total-label>Total Spent</span><strong data-portfolio-editor-total>$0.00</strong></div>
          <button class="danger-button subtle full" type="button" data-portfolio-editor-delete hidden>Delete Transaction</button>
        </div>
        <div class="modal-actions portfolio-editor-actions">
          <button class="secondary-button" type="button" data-portfolio-editor-close>Cancel</button>
          <button class="primary-button" type="button" data-portfolio-editor-save disabled>Add</button>
        </div>
      </div>
    </div>

    <div class="modal-backdrop" data-portfolio-confirm-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Confirm" data-portfolio-confirm-body></div>
    </div>

    <div class="modal-backdrop" data-portfolio-name-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Name" data-portfolio-name-body></div>
    </div>


    <div class="modal-backdrop" data-portfolio-card-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Portfolio options" data-portfolio-card-body></div>
    </div>

    <div class="modal-backdrop" data-portfolio-move-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Move to Portfolio" data-portfolio-move-body></div>
    </div>

    <div class="modal-backdrop" data-portfolio-reorder-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Reorder Portfolios" data-portfolio-reorder-body></div>
    </div>

    <div class="modal-backdrop" data-portfolio-import-modal hidden>
      <div class="contact-modal portfolio-editor-modal" role="dialog" aria-modal="true" aria-label="Add Kaspa Address">
        <div class="modal-header">
          <div><h2>Add Kaspa Address</h2></div>
          <button class="modal-close" type="button" data-portfolio-import-close aria-label="Close">×</button>
        </div>
        <div class="portfolio-editor-body">
          <input class="field-input portfolio-import-address" type="text" placeholder="kaspa:qr... or username" aria-label="Kaspa address or username" data-portfolio-import-address spellcheck="false" autocomplete="off" autocapitalize="off" />
          <p class="portfolio-editor-hint" data-portfolio-import-status></p>
          <div class="portfolio-import-buttons">
            <button class="cold-inline-link" type="button" data-portfolio-import-paste>Paste</button>
            <button class="cold-inline-link" type="button" data-portfolio-import-scan>Scan QR</button>
            <button class="cold-inline-link" type="button" data-portfolio-import-own>Use My Chatting Address</button>
          </div>
          <p class="portfolio-import-note">Enter a Kaspa address or a username like @alice. Every received transaction on this address becomes a buy, every sent transaction becomes a sell, priced at that day's historical KAS price. Re-adding the same address later only imports transactions found since the last import.</p>
          <p class="portfolio-import-progress" data-portfolio-import-progress></p>
        </div>
        <div class="modal-actions">
          <button class="primary-button" type="button" data-portfolio-import-start>Import</button>
        </div>
      </div>
    </div>

    <input type="file" accept=".csv,.txt,text/csv,text/plain" data-portfolio-csv-input hidden />`;
  document.body.appendChild(modalsEl);

  modalsEl.addEventListener("click", async (event) => {
    if (event.target.closest("[data-portfolio-confirm-cancel]")) { settleConfirm(false); return; }
    if (event.target.closest("[data-portfolio-confirm-ok]")) { settleConfirm(true); return; }
    if (event.target.closest("[data-portfolio-name-cancel]")) { settleNamePrompt(null); return; }
    if (event.target.closest("[data-portfolio-name-ok]")) {
      settleNamePrompt(String(modalsEl.querySelector("[data-portfolio-name-input]")?.value || ""));
      return;
    }

    // --- Move to Portfolio sheet ---
    if (event.target.closest("[data-portfolio-move-close]")) { closeMoveSheet(); return; }
    const moveTo = event.target.closest("[data-portfolio-move-to]");
    if (moveTo) {
      if (!moveTo.disabled && movingTxId) moveTransaction(movingTxId, moveTo.dataset.portfolioMoveTo);
      return;
    }

    // --- Card settings overlay ---
    if (event.target.closest("[data-portfolio-card-close]")) {
      modalsEl.querySelector("[data-portfolio-card-modal]").hidden = true;
      cardModalId = null;
      return;
    }
    if (event.target.closest("[data-portfolio-card-back]")) { cardModalMode = "menu"; renderCardModal(); return; }
    const cardMode = event.target.closest("[data-portfolio-card-mode]");
    if (cardMode) {
      const mode = cardMode.dataset.portfolioCardMode;
      if (mode === "reorder") {
        // Reordering is about the whole set rather than this one card, so it hands over to its
        // own sheet instead of living as a step here.
        modalsEl.querySelector("[data-portfolio-card-modal]").hidden = true;
        reorderDraft = state.portfolios.map((p) => ({ id: p.id, name: p.name }));
        renderReorderModal();
        modalsEl.querySelector("[data-portfolio-reorder-modal]").hidden = false;
        return;
      }
      cardModalMode = mode;
      renderCardModal();
      return;
    }
    if (event.target.closest("[data-portfolio-card-rename-save]")) {
      const input = modalsEl.querySelector("[data-portfolio-card-name]");
      const name = String(input?.value || "").trim();
      const portfolio = state.portfolios.find((p) => p.id === cardModalId);
      if (portfolio && name) { portfolio.name = name; saveState(); }
      modalsEl.querySelector("[data-portfolio-card-modal]").hidden = true;
      cardModalId = null;
      render();
      return;
    }
    if (event.target.closest("[data-portfolio-card-delete-confirm]")) {
      const portfolio = state.portfolios.find((p) => p.id === cardModalId);
      // The last one can go too (K 5213b7a2, owner 2026-12-01): the list is then empty, saved as
      // such (never seeded again), its deletion recorded so a synced copy can't bring it back, and
      // Portfolio's + asks for a new one first.
      if (portfolio) {
        state.portfolios = state.portfolios.filter((p) => p.id !== portfolio.id);
        if (state.activeId === portfolio.id) { state.activeId = state.portfolios[0]?.id ?? null; exitSelectMode(); }
        saveState();
        forgetPortfolioFees(portfolio.id);
      }
      modalsEl.querySelector("[data-portfolio-card-modal]").hidden = true;
      cardModalId = null;
      render();
      return;
    }

    // --- Reorder ---
    if (event.target.closest("[data-portfolio-reorder-close]")) {
      modalsEl.querySelector("[data-portfolio-reorder-modal]").hidden = true;
      return;
    }
    const move = event.target.closest("[data-portfolio-move]");
    if (move) {
      const from = Number(move.dataset.index);
      const to = move.dataset.portfolioMove === "up" ? from - 1 : from + 1;
      if (to < 0 || to >= reorderDraft.length) return;
      [reorderDraft[from], reorderDraft[to]] = [reorderDraft[to], reorderDraft[from]];
      renderReorderModal();
      return;
    }
    if (event.target.closest("[data-portfolio-reorder-save]")) {
      // Reordered by id, so a portfolio added or removed while the sheet was open cannot be
      // dropped: anything not named in the draft keeps its place at the end.
      const order = reorderDraft.map((p) => p.id);
      const byId = new Map(state.portfolios.map((p) => [p.id, p]));
      const reordered = order.map((id) => byId.get(id)).filter(Boolean);
      for (const portfolio of state.portfolios) if (!order.includes(portfolio.id)) reordered.push(portfolio);
      state.portfolios = reordered;
      saveState();
      modalsEl.querySelector("[data-portfolio-reorder-modal]").hidden = true;
      render();
      return;
    }
    if (event.target.closest("[data-portfolio-editor-close]")) { closeTxEditor(); return; }
    if (event.target.closest("[data-portfolio-editor-save]")) { saveTxEditor(); return; }
    const typeOption = event.target.closest("[data-portfolio-editor-type-option]");
    if (typeOption) { setEditorType(typeOption.dataset.portfolioEditorTypeOption); return; }
    if (event.target.closest("[data-portfolio-editor-delete]")) {
      if (editingTx?.id && await confirmOverlay({ title: "Delete Transaction?", message: "This can't be undone." })) {
        const portfolio = activePortfolio();
        if (portfolio) portfolio.transactions = (portfolio.transactions || []).filter((t) => t.id !== editingTx?.id);
        saveState();
        closeTxEditor();
        render();
      }
      return;
    }
    if (event.target.closest("[data-portfolio-import-close]")) {
      if (!addressImport?.busy) closeAddressImportSheet();
      return;
    }
    if (event.target.closest("[data-portfolio-import-paste]")) {
      pasteIntoImportField();
      return;
    }
    if (event.target.closest("[data-portfolio-import-scan]")) {
      scanIntoImportField();
      return;
    }
    // the address this account spends from: its buys and sells, and every network fee it paid
    if (event.target.closest("[data-portfolio-import-own]")) {
      const own = chattingAddress();
      if (own && addressImport && !addressImport.busy) fillImportField(own);
      return;
    }
    if (event.target.closest("[data-portfolio-import-start]")) {
      // Runs against the RESOLVED address when a username was typed, not the name text.
      if (canImportAddress()) runAddressImport(importEffectiveAddress());
    }
  });

  modalsEl.addEventListener("input", (event) => {
    // A name can't be saved blank (iOS disables Create / Save while the field is empty).
    if (event.target.matches("[data-portfolio-name-input]")) {
      const ok = modalsEl.querySelector("[data-portfolio-name-ok]");
      if (ok) ok.disabled = !event.target.value.trim();
    }
    if (event.target.matches("[data-portfolio-card-name]")) {
      const save = modalsEl.querySelector("[data-portfolio-card-rename-save]");
      if (save) save.disabled = !event.target.value.trim();
    }
    if (event.target.closest("[data-portfolio-editor-amount], [data-portfolio-editor-price], [data-portfolio-editor-fee]")) updateEditorHint();
    if (event.target.closest("[data-portfolio-import-address]")) handleImportInputChange(event.target.value);
  });

  modalsEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.closest("[data-portfolio-import-address]")) {
      event.preventDefault();
      if (canImportAddress()) runAddressImport(importEffectiveAddress());
    }
  });

  modalsEl.querySelector("[data-portfolio-csv-input]").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    let result;
    try { result = importCsvText(await file.text()); }
    catch { deps.showToast?.("Import failed. Check the CSV format", { style: "error" }); return; }
    showImportToast(result);
  });
}

// ---------------------------------------------------------------------------
// Data refresh
// ---------------------------------------------------------------------------

/** Best data already on hand for a range, so every render paints something instead of blanking:
 *  this session's fetch first, else the persisted copy for THAT range (even past its 10-minute
 *  TTL — a 3-month curve from an hour ago is still the right shape, and it beats showing another
 *  range's curve). Port of iOS's stale-while-refresh per-range painting. */
const SEVEN_DAY_RETRY_MS = [1500, 6000, 15000, 40000];
// The spot price used to be fetched once, with nothing persisted and no retry, and CoinGecko's
// keyless tier throttles the launch burst often enough that the Portfolio showed a dash until a
// manual refresh. The last price paints from disk (peekKasPrice); a failed fetch retries here.
let spotPriceRetryTimer = null;
function scheduleSpotPriceRetry(currency, attempt) {
  if (spotPriceRetryTimer || attempt >= SEVEN_DAY_RETRY_MS.length) return;
  spotPriceRetryTimer = window.setTimeout(async () => {
    spotPriceRetryTimer = null;
    if (currencyCode() !== currency || price) return;
    try {
      const result = await fetchKasPrice({ force: true, currency });
      if (currencyCode() !== currency) return;
      if (result) { price = result; render(); return; }
    } catch { /* still throttled */ }
    scheduleSpotPriceRetry(currency, attempt + 1);
  }, SEVEN_DAY_RETRY_MS[attempt]);
}
let sevenDayRetryTimer = null;
function scheduleSevenDayRetry(currency, attempt) {
  if (sevenDayRetryTimer || attempt >= SEVEN_DAY_RETRY_MS.length) return;
  sevenDayRetryTimer = window.setTimeout(async () => {
    sevenDayRetryTimer = null;
    if (currencyCode() !== currency || historyForRange(7).length) return;
    try {
      const points = await fetchKasPriceHistory(7, { currency, force: true });
      if (currencyCode() !== currency) return;
      if (points?.length) { historyByRange[7] = points; if (view === "main") render(); return; }
    } catch { /* still throttled */ }
    scheduleSevenDayRetry(currency, attempt + 1);
  }, SEVEN_DAY_RETRY_MS[attempt]);
}

/** A chart whose first load failed spun until you left and came back (K 345a03c3, audit 2026-12-03 L20). */
let chartRetryTimer = null;
function scheduleChartRetry(currency, attempt) {
  if (chartRetryTimer || attempt >= SEVEN_DAY_RETRY_MS.length) return;
  chartRetryTimer = window.setTimeout(async () => {
    chartRetryTimer = null;
    const days = rangeDays;
    if (currencyCode() !== currency || historyForRange(days).length) return;
    const base = baseDaysFor(days);
    try {
      const points = await fetchKasPriceHistory(base, { currency, force: true });
      if (currencyCode() !== currency) return;
      if (points?.length) {
        historyByRange[base] = points;
        if (base !== days) historyByRange[days] = cutPoints(points, days);
        walletChartAt = Date.now();
        render();
        return;
      }
    } catch { /* still throttled */ }
    scheduleChartRetry(currency, attempt + 1);
  }, SEVEN_DAY_RETRY_MS[attempt]);
}

function historyForRange(days) {
  const session = historyByRange[days];
  if (session?.length) return session;
  const base = baseDaysFor(days);
  if (base !== days && historyByRange[base]?.length) return cutPoints(historyByRange[base], days);
  const persisted = peekKasPriceHistory(days, currencyCode())?.points;
  if (persisted?.length) return persisted;
  const persistedBase = base !== days ? peekKasPriceHistory(base, currencyCode())?.points : null;
  return persistedBase?.length ? cutPoints(persistedBase, days) : [];
}

/** Drops every cached curve when the selected currency changes — EUR numbers must never be
 *  painted from the USD cache. Mirrors iOS handleSettingsChanged -> refreshPrice(). */
function syncCurrencyState() {
  const currency = currencyCode();
  if (historyCurrency === currency) return false;
  historyCurrency = currency;
  historyByRange = {};
  attemptedRanges = new Set();
  price = peekKasPrice(currency);
  return true;
}

// Ranges this session has already tried to fetch for the current currency — stops the
// "range changed while we were fetching" catch-up below from looping forever on a range whose
// fetch keeps failing.
let attemptedRanges = new Set();

async function refreshData({ force = false } = {}) {
  if (loading) return;
  syncCurrencyState();
  if (force) attemptedRanges = new Set();
  const currency = historyCurrency;
  // Capture the range this refresh is fetching — a range tap mid-refresh must not mis-key the
  // cache write or repaint the new range with the old range's data.
  const days = rangeDays;
  attemptedRanges.add(days);
  loading = true;
  render(); // paints from cache immediately; the fetch below only ever upgrades it
  try {
    // Three base fetches cover every button (iOS 39adefe): the range is a local cut of its base.
    const base = baseDaysFor(days);
    const [priceResult, historyResult, ninetyResult] = await Promise.all([
      fetchKasPrice({ force, currency }),
      fetchKasPriceHistory(base, { currency, force }),
      base === 90 ? null : fetchKasPriceHistory(90, { currency, force }),
    ]);
    // A currency switch while this was in flight makes every result stale — drop it.
    if (currencyCode() !== currency) return;
    if (priceResult) price = priceResult;
    if (historyResult?.length) walletChartAt = Date.now();
    if (historyResult?.length) { historyByRange[base] = historyResult; if (base !== days) historyByRange[days] = cutPoints(historyResult, days); }
    if (base !== 90 && ninetyResult?.length) historyByRange[90] = ninetyResult;
    // The cards' seven-day window comes out of the 90-day base.
    if (historyByRange[90]?.length) historyByRange[7] = cutPoints(historyByRange[90], 7);
    if (pairActive) await loadPairSeries();
    // The Value card's 24h figure comes from the fixed 7-day curve. When that curve is still
    // empty - the launch burst tripped CoinGecko's keyless 429 and nothing is persisted yet -
    // the card said "not available yet" until the next launch. Retry it on a growing backoff
    // (iOS fa55d76): 1.5s, 6s, 15s, 40s, one in flight, dropped if the currency moves.
    if (!historyForRange(7).length) scheduleSevenDayRetry(currency, 0);
    if (!price) scheduleSpotPriceRetry(currency, 0);
    if (!historyForRange(days).length) scheduleChartRetry(currency, 0);
  } finally {
    loading = false;
    render();
    // The user switched range or currency while this fetch was in flight, which made that tap's
    // own refreshData a no-op — go fetch what they're actually looking at now. Converges: a
    // currency switch resets attemptedRanges, and every pass records the range it tried.
    const currencyMoved = currencyCode() !== currency;
    const rangeUnfetched = rangeDays !== days && !historyByRange[rangeDays]?.length && !attemptedRanges.has(rangeDays);
    if (currencyMoved || rangeUnfetched) refreshData({ force: currencyMoved });
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Chat archive export (NEXTCLOUD_SYNC.md §5 "Portfolios", iOS 11f1548)
// ---------------------------------------------------------------------------

/** This account's portfolios as the sync model sees them. */
function currentPortfolioSync() {
  return portfolioSyncFromDesktop(state.portfolios, fees, tombstones);
}

/** What an exported archive carries for this account: the archive's optional `portfolios`,
 *  `portfolioTransactions`, `portfolioFees` and `portfolioDeleted` keys, empty ones left out.
 *  An untouched "Portfolio 1" seed is never uploaded. */
export function portfolioArchive() {
  if (!deps) return {};
  return portfolioSyncToArchive(portfolioSyncForArchive(currentPortfolioSync()));
}

/** A restore: merges the archive's portfolios into this account's (per item the newest edit or
 *  deletion wins) and reloads. The caller has already refused a foreign wallet's archive. The
 *  active portfolio is this device's own and stays put when it survives. True when applied. */
export function importPortfolioArchive(archive) {
  if (!deps) return false;
  return importPortfolioSync(portfolioSyncFromArchive(archive));
}

/** What this account keeps on Nextcloud: everything but an untouched "Portfolio 1" seed - unless
 *  the seed is needed to carry deletions (portfolioSyncForUpload). */
export function portfolioBackupSync() {
  if (!deps) return null;
  return mergePortfolioSync([portfolioSyncForUpload(currentPortfolioSync())]);
}

/** Merges `incoming` in (per item the newest edit or deletion wins) and reloads. True when anything
 *  changed. */
export function importPortfolioSync(incoming) {
  if (!deps || isPortfolioSyncEmpty(incoming)) return false;
  const local = currentPortfolioSync();
  const merged = mergePortfolioSync([local, incoming]);
  // Compared in the merge's own order, so an archive that adds nothing writes nothing. An empty
  // list is applied too (K 5213b7a2): a deletion of the last portfolio, here or on the other copy.
  if (!portfolioSyncApplyable(local, merged)) return false;
  const next = portfolioSyncToDesktop(merged);
  state.portfolios = next.portfolios;
  if (!state.portfolios.some((p) => p.id === state.activeId)) { state.activeId = state.portfolios[0]?.id ?? null; exitSelectMode(); }
  fees = next.fees;
  tombstones = next.tombstones;
  // a row from a file without currencies (older ones, iOS) is in the one counted in now
  stampPortfolioFiatCurrency(state.portfolios, fees, currencyCode());
  // Written as is: a restore came FROM the backup, so nothing is stamped or marked to upload.
  writeState();
  try { localStorage.setItem(deps.accountScopedKey(FEES_KEY), JSON.stringify(fees)); } catch { /* quota */ }
  saveTombstones();
  savedPortfolios = snapshotPortfolios();
  render();
  startPriceBackfillIfNeeded();
  return true;
}

/** For a chooser's "Add to Portfolio" (Cold Storage): the available portfolios (id + name). Empty
 *  when every portfolio was deleted (K 5213b7a2): the chooser's first step then creates one. */
export function listPortfolios() {
  if (!deps) return [];
  ensureDefaultPortfolio();
  return state.portfolios.map((p) => ({ id: p.id, name: p.name, isActive: p.id === state.activeId }));
}

/** Add to Portfolio's first step with no portfolio (K 5213b7a2 AddToPortfolioSheet
 *  createFirstPortfolio): makes one, active, and returns { id, name }; null when it can't. */
export function createPortfolio(name) {
  if (!deps) return null;
  const made = addPortfolio(name);
  if (!made) return null;
  render();
  return { id: made.id, name: made.name };
}

export { PORTFOLIO_EMPTY_TEXT };

/** This account's Buy/Sell History, as saved (ui/swaps.js keeps it): [] without one. */
function storedSwapHistory() {
  try { return readStoredSwapHistory((key) => localStorage.getItem(deps.accountScopedKey(key))); } catch { return []; }
}

/** Which portfolios already hold a Kaspa transaction from an address's history: under its txid, or
 *  as the swap it was part of, added from Buy/Sell History under the swap's key (a Trestly trade
 *  with this txid, a ChangeNOW sale whose deposit K paid with it) - K 46bde0ad AddToPortfolioSheet
 *  allDuplicateKeys with SwapService.portfolioKeys(forKaspaTxId:) (audit 2026-12-01-2 M11). */
export function portfolioIdsHoldingKaspaTx(txId) {
  const keys = [String(txId || "").trim(), ...portfolioKeysForKaspaTxId(txId, storedSwapHistory())];
  const ids = new Set();
  for (const key of new Set(keys.filter(Boolean))) for (const id of portfolioIdsContainingTx(key)) ids.add(id);
  return ids;
}

/** The currency the portfolio counts in now ("usd", "eur"...): Buy/Sell History's Add to Portfolio
 *  uses a dollar swap's own price only when it's dollars (K 5d9bb760 AddToPortfolioSheet.prefill). */
export function portfolioCurrencyCode() {
  return currencyCode();
}

/// Which portfolios already hold this on-chain transaction, so a chooser can flag a duplicate
/// while the choice is still being made rather than silently double-counting it (iOS
/// `portfolioIdsContaining(sourceTxId:)`).
export function portfolioIdsContainingTx(sourceTxId) {
  if (!deps) return new Set();
  ensureDefaultPortfolio();
  const target = String(sourceTxId || "").trim();
  if (!target) return new Set();
  const ids = new Set();
  for (const portfolio of state.portfolios) {
    if ((portfolio.transactions || []).some((tx) => tx.sourceTxId === target)) ids.add(portfolio.id);
  }
  return ids;
}

/// The KAS price on a given day in the reader's currency, for pricing a transaction at what it
/// was worth WHEN IT HAPPENED. Today's number on a transaction from last year silently misstates
/// every figure the portfolio derives from it.
export async function historicalKasPrice(timestamp) {
  try { return await resolveDailyPriceSingle(utcDayKey(timestamp), currencyCode()); }
  catch { return null; }
}

/** Appends a transaction to a specific portfolio (used by Cold Storage's Add to Portfolio).
 *  `pricePending`: it has no value yet (a swap for a coin that isn't money, K e0ecf6ec): it goes
 *  in at 0 with the pending marker, and the backfill prices it by its date. */
export function addTransactionToPortfolio(portfolioId, {
  type, amountKas, fiatValue = null, notes = null,
  timestamp = null, sourceTxId = null, sourceAddress = null, fiatCurrency = null, pricePending = false,
} = {}) {
  const portfolio = state.portfolios.find((p) => p.id === portfolioId) || activePortfolio();
  // no portfolio at all (every one deleted): nothing to add it to (Add to Portfolio makes one first)
  if (!portfolio) return false;
  if (!(Math.abs(Number(amountKas) || 0) <= PORTFOLIO_MAX_KAS)) return false;
  (portfolio.transactions ||= []).push({
    id: nowId(),
    type: type === "sell" || type === "transfer" ? type : "buy",
    amountKas: Number(amountKas) || 0,
    fiatValue: pricePending ? 0 : Number(fiatValue) || 0,
    // the caller priced it in the currency counted in now (historicalKasPrice), or names its own
    // (a dollar stablecoin's swap: "usd"); a pending one is priced in the app's
    fiatCurrency: (!pricePending && portfolioFiatCurrency(fiatCurrency)) || currencyCode(),
    notes: importedNote(notes, pricePending),
    // The time it HAPPENED, not the time it was recorded - a chart replayed over the ledger puts
    // the transaction on the wrong day otherwise.
    timestamp: Number(timestamp) || Date.now(),
    // Recorded so a later add of the same transaction is recognised rather than double-counted.
    sourceTxId: sourceTxId || null,
    sourceAddress: sourceAddress || null,
  });
  saveState();
  render();
  if (pricePending) startPriceBackfillIfNeeded();
  return true;
}

export function refreshPortfolio() {
  ensureDefaultPortfolio();
  // Comes back where it was left (K 428a797b: Kaspa Hub keeps opened sections alive), Price or
  // Value included; an account switch is what starts it on the main screen again.
  render();
  refreshData();
  // Rows left unpriced by an import the browser was closed during (or by an older build with no
  // backfill at all) resume pricing here — same trigger point as iOS's setCurrentWallet.
  startPriceBackfillIfNeeded();
}

export function resetPortfolioForAccount() {
  closeActiveScanner(); // an account switch must never leave a camera running
  closeMoveSheet();     // its row belonged to the previous account
  view = "main";
  cancelPriceBackfill(); // the previous account's loop may be sleeping; this account's starts below
  loadState();
  ensureDefaultPortfolio();
  render();
  startPriceBackfillIfNeeded();
}

function closeCardMenus(except = null) {
  rootEl.querySelectorAll("[data-portfolio-card-actions]").forEach((el) => {
    if (el.dataset.portfolioCardActions !== except) el.hidden = true;
  });
}

export function initPortfolio(dependencies) {
  deps = dependencies;
  rootEl = document.querySelector("[data-portfolio-root]");
  priceRootEl = document.querySelector("[data-kas-price-root]");
  // The two screens share what's clicked and typed on them: ranges, the pair, the converter.
  const onBoth = (type, handler) => { for (const root of [rootEl, priceRootEl]) root?.addEventListener(type, handler); };
  loadState();
  ensureDefaultPortfolio();
  buildModals();
  syncCurrencyState(); // the last price known paints at once
  // Coming back to K on the Wallet tab: yesterday's line stayed beside today's price (K 345a03c3 M20).
  const onWallet = () => document.body.dataset.appTab === "wallet";
  document.addEventListener("visibilitychange", () => { if (!document.hidden && onWallet()) refreshWalletPrice(); });
  if (onWallet()) window.setTimeout(refreshWalletPrice, 0);

  // The converter's numbers sit at the right of wide fields, so a click usually lands left of the
  // text and the caret started before the number ("|1"). Editing starts at the end instead (iOS
  // c130dc1 KasConverterCard). After the click has placed its caret, and only if the field still
  // has focus.
  onBoth("focusin", (event) => {
    const target = event.target;
    if (!target?.matches?.("[data-portfolio-conv-kas], [data-portfolio-conv-fiat]")) return;
    window.setTimeout(() => {
      if (document.activeElement !== target) return;
      const end = String(target.value || "").length;
      try { target.setSelectionRange(end, end); } catch { /* not a text field */ }
    }, 0);
  });

  // The converter writes into module state and refreshes only the DERIVED figure. Re-rendering the whole screen on each keystroke would take the caret with it.
  onBoth("input", (event) => {
    const target = event.target;
    if (target.matches("[data-portfolio-conv-kas]") || target.matches("[data-portfolio-conv-fiat]")) {
      const typingKas = target.matches("[data-portfolio-conv-kas]");
      const rate = price?.price;
      regroupField(target);
      const amount = decimalInputValue(target.value);
      const other = event.currentTarget.querySelector(typingKas ? "[data-portfolio-conv-fiat]" : "[data-portfolio-conv-kas]");
      if (typingKas) converterKas = target.value; else converterFiat = target.value;
      // Only the field being typed in is authoritative; the other is derived. Writing a rounded
      // value back through the rate is how a converter drifts.
      if (!Number.isFinite(amount) || amount <= 0 || !rate || rate <= 0) {
        if (other) other.value = "";
        if (typingKas) converterFiat = ""; else converterKas = "";
        return;
      }
      const derived = typingKas ? amount * rate : amount / rate;
      const text = converterFormat(derived);
      if (other) other.value = text;
      if (typingKas) converterFiat = text; else converterKas = text;
      return;
    }
  });

  document.addEventListener("click", (event) => {
    // Any click outside the portfolio pane's menus closes them.
    if (!rootEl || rootEl.contains(event.target)) return;
    closeCardMenus();
  });

  // Settings > Appearance > Currency lives in ui/app.js, which fires this after persisting
  // the new choice. A currency switch while Portfolio is open must not merely reformat the
  // existing (wrong-currency) numbers, so every cached curve is dropped and refetched — iOS
  // does exactly this in PortfolioViewModel.handleSettingsChanged.
  document.addEventListener("kachat:currency-changed", () => {
    syncCurrencyState();
    // Bitcoin flips to dollars when the app itself counts in bitcoin (iOS alternateUnit), so the
    // pair's series has to follow the currency too.
    pairSeries = null;
    if (pairActive && pairUnit()) loadPairSeries().then(() => render()).catch(() => {});
    render();
    refreshData({ force: true });
  });

  onBoth("click", async (event) => {
    const cardMenu = event.target.closest("[data-portfolio-card-menu]");
    if (cardMenu) {
      cardModalId = cardMenu.dataset.portfolioCardMenu;
      cardModalMode = "menu";
      renderCardModal();
      modalsEl.querySelector("[data-portfolio-card-modal]").hidden = false;
      return;
    }

    if (event.target.closest("[data-portfolio-add]")) {
      if (state.portfolios.length >= MAX_PORTFOLIOS) return;
      const name = await namePromptOverlay({ title: "New Portfolio", confirmLabel: "Create" });
      if (name?.trim()) { addPortfolio(name); render(); }
      return;
    }

    const select = event.target.closest("[data-portfolio-select]");
    if (select) { state.activeId = select.dataset.portfolioSelect; exitSelectMode(); saveState(); render(); return; }

    const openSquare = event.target.closest("[data-portfolio-open]");
    if (openSquare) {
      exitSelectMode();
      view = openSquare.dataset.portfolioOpen;
      render();
      return;
    }

    if (event.target.closest("[data-portfolio-back]")) { view = "main"; render(); return; }

    const flip = event.target.closest("[data-portfolio-pair-flip]");
    if (flip && pairUnit()) {
      pairActive = !pairActive;
      if (pairActive) loadPairSeries().then(() => render()).catch(() => {});
      render();
      return;
    }
    const range = event.target.closest("[data-portfolio-range]");
    if (range) {
      rangeDays = Number(range.dataset.portfolioRange) || 0;
      render();       // repaints the tapped range from cache right away, even mid-refresh
      refreshData();  // no-op while a refresh is in flight; that one finishes into its own range
      if (pairActive && pairUnit()) loadPairSeries().then(() => render()).catch(() => {});
      return;
    }

    if (event.target.closest("[data-portfolio-refresh]")) { refreshData({ force: true }); return; }

    if (event.target.closest("[data-portfolio-eye]")) {
      setAmountsHidden(!amountsHidden);
      render();
      return;
    }
    if (event.target.closest("[data-portfolio-select-toggle]")) {
      if (selecting) exitSelectMode(); else selecting = true;
      render();
      return;
    }
    if (event.target.closest("[data-portfolio-select-all]")) {
      const ids = [...rootEl.querySelectorAll("[data-portfolio-tx-select]")].map((el) => el.dataset.portfolioTxSelect);
      // One button for both directions, like iOS: when everything is already picked the only
      // thing left to want is to unpick it.
      if (selectedTxIds.size === ids.length) selectedTxIds.clear();
      else selectedTxIds = new Set(ids);
      render();
      return;
    }
    if (event.target.closest("[data-portfolio-delete-selected]")) {
      const count = selectedTxIds.size;
      if (count === 0) return;
      if (await confirmOverlay({
        title: `Delete ${count} Transaction${count === 1 ? "" : "s"}?`,
        message: "This can't be undone.",
      })) {
        const portfolio = activePortfolio();
        if (portfolio) portfolio.transactions = (portfolio.transactions || []).filter((t) => !selectedTxIds.has(t.id));
        exitSelectMode();
        saveState(); render();
      }
      return;
    }
    const txSelect = event.target.closest("[data-portfolio-tx-select]");
    if (txSelect) {
      const id = txSelect.dataset.portfolioTxSelect;
      const on = !selectedTxIds.has(id);
      if (on) selectedTxIds.add(id); else selectedTxIds.delete(id);
      txSelect.classList.toggle("picked", on);
      txSelect.setAttribute("aria-pressed", String(on));
      const box = txSelect.querySelector(".portfolio-tx-check");
      if (box) { box.classList.toggle("on", on); box.textContent = on ? "\u2713" : ""; }
      refreshSelectionUi();
      return;
    }

    const txDelete = event.target.closest("[data-portfolio-tx-delete]");
    if (txDelete) {
      if (await confirmOverlay({ title: "Delete Transaction?", message: "This can't be undone." })) {
        const portfolio = activePortfolio();
        if (portfolio) portfolio.transactions = (portfolio.transactions || []).filter((t) => t.id !== txDelete.dataset.portfolioTxDelete);
        saveState(); render();
      }
      return;
    }

    const txEdit = event.target.closest("[data-portfolio-tx-edit]");
    if (txEdit) {
      // The click that ends a long press already opened the move sheet - it must not also open
      // the editor underneath it.
      if (suppressTxClick) { suppressTxClick = false; return; }
      openTxEditor(txEdit.dataset.portfolioTxEdit);
      return;
    }

    closeCardMenus();
  });

  // Hold a transaction row (~0.45s, iOS's minimumDuration) or right-click it: move it to another
  // portfolio. Only on rows that open the editor - in Select mode the row belongs to selection,
  // and neither gesture is attached (iOS TapToEdit). A press that drifts is a scroll, not a hold.
  let holdTimer = 0;
  let holdStart = null;
  let suppressTxClick = false;
  const cancelHold = () => { if (holdTimer) { window.clearTimeout(holdTimer); holdTimer = 0; } holdStart = null; };
  rootEl?.addEventListener("pointerdown", (event) => {
    cancelHold();
    suppressTxClick = false;
    if (event.button !== 0) return;
    const row = event.target.closest("[data-portfolio-tx-edit]");
    if (!row || event.target.closest("[data-portfolio-tx-delete]")) return;
    const txId = row.dataset.portfolioTxEdit;
    holdStart = { x: event.clientX, y: event.clientY };
    holdTimer = window.setTimeout(() => {
      holdTimer = 0;
      holdStart = null;
      suppressTxClick = true;
      openMoveSheet(txId);
    }, 450);
  });
  rootEl?.addEventListener("pointermove", (event) => {
    if (!holdStart) return;
    if (Math.abs(event.clientX - holdStart.x) > 8 || Math.abs(event.clientY - holdStart.y) > 8) cancelHold();
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach((type) => rootEl?.addEventListener(type, cancelHold));
  rootEl?.addEventListener("contextmenu", (event) => {
    const row = event.target.closest("[data-portfolio-tx-edit]");
    if (!row) return;
    event.preventDefault();
    cancelHold();
    openMoveSheet(row.dataset.portfolioTxEdit);
  });

  render();
}
