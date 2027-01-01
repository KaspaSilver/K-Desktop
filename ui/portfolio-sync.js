// Portfolios in Nextcloud Automatic Sync (NEXTCLOUD_SYNC.md §5 "Portfolios", iOS 11f1548
// PortfolioSync / PortfolioLedgerStore.stamped). No DOM and no imports, so
// tools/test-portfolio-sync.mjs runs it under node; ui/portfolio.js owns the storage.
//
// The archive carries four optional top-level keys (older archives omit them):
//   - portfolios             [{ id, name, sortOrder, createdAt, updatedAt? }]
//   - portfolioTransactions  [{ id, type, amountSompi, fiatValue, fiatCurrency?, timestamp, notes?,
//                               portfolioId, sourceAddress?, sourceTxId?, updatedAt? }]
//   - portfolioFees          [{ txId, portfolioId, sourceAddress, amountSompi, timestamp, fiatValue?,
//                               fiatCurrency? }]
// fiatCurrency (audit 2026-11-29 wallet 7): the currency fiatValue is in, a lowercase code ("usd").
// Older files and iOS leave it out; a row without one is taken as in the currency the app counts
// in when it arrives (ui/portfolio.js stamps it then, once). Each row is shown and edited in its
// own currency; totals that would add two currencies together show "—" instead (K e0ecf6ec).
//   - portfolioDeleted       [{ kind: "portfolio" | "transaction", id, deletedAt }]
// Dates are whole-second ISO 8601 (Swift's .iso8601 rejects fractions); portfolio ids are UUIDs,
// written uppercase as iOS's uuidString is, because iOS matches portfolio tombstones by that string.
//
// In here a "sync" is { portfolios, transactions, fees, tombstones } in the archive's field names
// with every date in ms; toArchive / fromArchive convert at the file's edge, fromDesktop / toDesktop
// at the store's (Desktop keeps rows inside their portfolio, in KAS, and orders by array position).

/** Kaspa's whole supply: no Portfolio amount is ever more (KaPay 5848fb0). */
export const PORTFOLIO_MAX_KAS = 29_000_000_000;

export const PORTFOLIO_SEED_NAME = "Portfolio 1";

/** With no portfolio (every one deleted, K 5213b7a2, owner 2026-12-01): Portfolio's + and Add to
 *  Portfolio's first step ask for one first, in K's words. */
export const PORTFOLIO_EMPTY_TEXT = Object.freeze({
  createTitle: "Create a Portfolio",
  createButton: "Create Portfolio",
  nameField: "Portfolio Name",
  footer: "You don't have a portfolio yet. Create one to add transactions to it.",
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TX_TYPES = new Set(["buy", "sell", "transfer"]);

export function isPortfolioUuid(value) {
  return UUID_RE.test(String(value ?? "").trim());
}

/** A new id, uppercase like iOS's `UUID().uuidString`. */
export function newPortfolioUuid() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().toUpperCase(); } catch { /* fall through */ }
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = "4";
  hex[16] = "89ab"[Math.floor(Math.random() * 4)];
  const s = hex.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`.toUpperCase();
}

/** A row's stored currency (audit 2026-11-29 wallet 7): a lowercase code, or null when the row
 *  predates it or carries something else. */
export function portfolioFiatCurrency(value) {
  const code = String(value ?? "").trim().toLowerCase();
  return /^[a-z]{3,5}$/.test(code) ? code : null;
}

/** True when `row`'s value can be added to figures in `currency` (K e0ecf6ec fiatIsIn): the same
 *  currency, or none yet (a row saved before it, stamped on load - so only ever a moment). */
export function portfolioFiatIsIn(row, currency) {
  const own = portfolioFiatCurrency(row?.fiatCurrency);
  return own === null || own === portfolioFiatCurrency(currency);
}

/** K e0ecf6ec hasFiatCurrencyMismatch: true when a buy or sell's value is in another currency than
 *  `currency`, so Total Invested, Total P&L and its percent, Avg. Buy Price and the realized P&L
 *  would add two currencies together - they show "—" instead. Transfers are left out (counted
 *  nowhere), and so are rows whose price is still loading (`isPending(row)`): they count 0 and the
 *  backfill prices them in the app currency. */
export function portfolioFiatCurrencyMismatch(transactions, currency, isPending = () => false) {
  return (transactions || []).some((tx) => Boolean(tx) && tx.type !== "transfer" && !isPending(tx) && !portfolioFiatIsIn(tx, currency));
}

/** K e0ecf6ec feeSummary.fiatCurrencyMismatch: a priced fee in another currency than `currency`,
 *  so the fees total isn't one figure. An unpriced fee has no currency yet. */
export function portfolioFeeFiatMismatch(fee, currency) {
  return fee?.fiatValue !== null && fee?.fiatValue !== undefined && !portfolioFiatIsIn(fee, currency);
}

/** Every row without a currency gets `code` (in place): the store's rows (portfolios' transactions)
 *  and the priced fees (an unpriced one gets its currency when it's priced). True when any
 *  changed. The migration for rows saved before fiatCurrency, and for rows arriving without one. */
export function stampPortfolioFiatCurrency(portfolios = [], fees = [], code) {
  const currency = portfolioFiatCurrency(code);
  if (!currency) return false;
  let changed = false;
  for (const p of portfolios || []) {
    for (const t of p?.transactions || []) {
      if (!t || portfolioFiatCurrency(t.fiatCurrency)) continue;
      t.fiatCurrency = currency;
      changed = true;
    }
  }
  for (const f of fees || []) {
    if (!f || portfolioFiatCurrency(f.fiatCurrency) || f.fiatValue === null || f.fiatValue === undefined) continue;
    f.fiatCurrency = currency;
    changed = true;
  }
  return changed;
}

/** A portfolio id as it is compared and written: an uppercase UUID, or "" when it isn't one. */
function portfolioIdOf(value) {
  const raw = String(value ?? "").trim();
  return UUID_RE.test(raw) ? raw.toUpperCase() : "";
}

/** Whole-second ISO 8601. */
export function portfolioSyncIso(ms) {
  const date = new Date(Number(ms));
  return `${date.toISOString().slice(0, 19)}Z`;
}

/** An archive or stored date to ms: ISO 8601 (with or without fractions), ms or seconds since
 *  1970, or Swift's seconds since 2001 (a date encoded without the iso strategy). NaN when none. */
function timeOf(value) {
  if (value === null || value === undefined || value === "") return NaN;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return NaN;
    if (value >= 1e12) return value;
    if (value >= 1e9) return value * 1000;
    return Math.round((value + 978307200) * 1000);
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : NaN;
}

function optionalTime(value) {
  const ms = timeOf(value);
  return Number.isFinite(ms) ? ms : null;
}

function optionalText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text ? text : null;
}

// ---------------------------------------------------------------------------------------------
// One item, cleaned into the sync shape (null when it can't be read)
// ---------------------------------------------------------------------------------------------

function cleanPortfolio(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = portfolioIdOf(raw.id);
  const createdAt = timeOf(raw.createdAt);
  if (!id || !Number.isFinite(createdAt)) return null;
  return {
    id,
    name: String(raw.name ?? ""),
    sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Math.trunc(Number(raw.sortOrder)) : 0,
    createdAt,
    updatedAt: optionalTime(raw.updatedAt),
  };
}

/** A UUID worked out from a row id that isn't one (an older or foreign file): the same id always
 *  gives the same UUID, so syncing it again matches the row instead of adding a copy, and nothing
 *  but a UUID reaches the page's attributes (audit 2026-11-29 wallet 8). */
export function uuidForRowId(raw) {
  const text = String(raw ?? "");
  // cyrb128: four 32-bit lanes from the text
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("").split("");
  hex[12] = "4";
  hex[16] = "89ab"[parseInt(hex[16], 16) & 3];
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`.toUpperCase();
}

function cleanTransaction(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawId = String(raw.id ?? "").trim();
  // a row id is a UUID as portfolio ids are; any other id gets a stable UUID instead of being dropped
  const id = !rawId ? "" : UUID_RE.test(rawId) ? rawId : uuidForRowId(rawId);
  const portfolioId = portfolioIdOf(raw.portfolioId);
  const type = String(raw.type ?? "");
  const timestamp = timeOf(raw.timestamp);
  const amountSompi = Number(raw.amountSompi);
  if (!id || !portfolioId || !TX_TYPES.has(type) || !Number.isFinite(timestamp) || !Number.isFinite(amountSompi)) return null;
  const fiatValue = Number(raw.fiatValue);
  return {
    id,
    type,
    amountSompi: Math.round(amountSompi),
    fiatValue: Number.isFinite(fiatValue) ? fiatValue : 0,
    // only when known: a row without one reads as before
    ...(portfolioFiatCurrency(raw.fiatCurrency) ? { fiatCurrency: portfolioFiatCurrency(raw.fiatCurrency) } : {}),
    timestamp,
    notes: optionalText(raw.notes),
    portfolioId,
    sourceAddress: optionalText(raw.sourceAddress),
    sourceTxId: optionalText(raw.sourceTxId),
    updatedAt: optionalTime(raw.updatedAt),
  };
}

function cleanFee(raw) {
  if (!raw || typeof raw !== "object") return null;
  const txId = String(raw.txId ?? "").trim();
  const portfolioId = portfolioIdOf(raw.portfolioId);
  const timestamp = timeOf(raw.timestamp);
  const amountSompi = Number(raw.amountSompi);
  if (!txId || !portfolioId || !Number.isFinite(timestamp) || !Number.isFinite(amountSompi)) return null;
  const fiatValue = raw.fiatValue === null || raw.fiatValue === undefined ? NaN : Number(raw.fiatValue);
  return {
    txId,
    portfolioId,
    sourceAddress: String(raw.sourceAddress ?? ""),
    amountSompi: Math.round(amountSompi),
    timestamp,
    fiatValue: Number.isFinite(fiatValue) ? fiatValue : null,
    ...(Number.isFinite(fiatValue) && portfolioFiatCurrency(raw.fiatCurrency) ? { fiatCurrency: portfolioFiatCurrency(raw.fiatCurrency) } : {}),
  };
}

function cleanTombstone(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = String(raw.kind ?? "");
  if (kind !== "portfolio" && kind !== "transaction") return null;
  const id = kind === "portfolio" ? portfolioIdOf(raw.id) : String(raw.id ?? "").trim();
  const deletedAt = timeOf(raw.deletedAt);
  if (!id || !Number.isFinite(deletedAt)) return null;
  return { kind, id, deletedAt };
}

function cleanList(list, clean) {
  return (Array.isArray(list) ? list : []).map(clean).filter(Boolean);
}

/** The fee's identity (iOS PortfolioFeeRecord.id): one fee per transaction per portfolio. */
export function portfolioFeeKey(fee) {
  return `${fee.portfolioId}:${fee.txId}`;
}

// ---------------------------------------------------------------------------------------------
// Archive edge
// ---------------------------------------------------------------------------------------------

/** The archive's four keys (a whole archive object is fine) as a sync. Unreadable items are
 *  skipped one by one. */
export function portfolioSyncFromArchive(archive) {
  return {
    portfolios: cleanList(archive?.portfolios, cleanPortfolio),
    transactions: cleanList(archive?.portfolioTransactions, cleanTransaction),
    fees: cleanList(archive?.portfolioFees, cleanFee),
    tombstones: cleanList(archive?.portfolioDeleted, cleanTombstone),
  };
}

/** A sync as the archive's four keys, each left out when empty (iOS writes nil then). Optional
 *  fields are left out when unset, as Swift's encoder does. */
export function portfolioSyncToArchive(sync) {
  const portfolios = sync.portfolios.map((p) => ({
    id: p.id,
    name: p.name,
    sortOrder: p.sortOrder,
    createdAt: portfolioSyncIso(p.createdAt),
    ...(p.updatedAt !== null ? { updatedAt: portfolioSyncIso(p.updatedAt) } : {}),
  }));
  const portfolioTransactions = sync.transactions.map((t) => ({
    id: t.id,
    type: t.type,
    amountSompi: t.amountSompi,
    fiatValue: t.fiatValue,
    ...(t.fiatCurrency ? { fiatCurrency: t.fiatCurrency } : {}),
    timestamp: portfolioSyncIso(t.timestamp),
    ...(t.notes !== null ? { notes: t.notes } : {}),
    portfolioId: t.portfolioId,
    ...(t.sourceAddress !== null ? { sourceAddress: t.sourceAddress } : {}),
    ...(t.sourceTxId !== null ? { sourceTxId: t.sourceTxId } : {}),
    ...(t.updatedAt !== null ? { updatedAt: portfolioSyncIso(t.updatedAt) } : {}),
  }));
  const portfolioFees = sync.fees.map((f) => ({
    txId: f.txId,
    portfolioId: f.portfolioId,
    sourceAddress: f.sourceAddress,
    amountSompi: f.amountSompi,
    timestamp: portfolioSyncIso(f.timestamp),
    ...(f.fiatValue !== null ? { fiatValue: f.fiatValue } : {}),
    ...(f.fiatValue !== null && f.fiatCurrency ? { fiatCurrency: f.fiatCurrency } : {}),
  }));
  const portfolioDeleted = sync.tombstones.map((t) => ({ kind: t.kind, id: t.id, deletedAt: portfolioSyncIso(t.deletedAt) }));
  return {
    ...(portfolios.length ? { portfolios } : {}),
    ...(portfolioTransactions.length ? { portfolioTransactions } : {}),
    ...(portfolioFees.length ? { portfolioFees } : {}),
    ...(portfolioDeleted.length ? { portfolioDeleted } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// One portfolio's file on Nextcloud (KaPay 953b255 PortfolioBackupFile): JSON named after the
// portfolio, holding it with its transactions and fees, every deletion the account knows of, and
// the owning account. ui/nextcloud.js seals it in the contacts' envelope before it uploads. Dates are Swift's default encoding, seconds since 2001, which KaPay's decoder
// requires. Version 1 was the one file holding every portfolio, with no `type` or owner.
// ---------------------------------------------------------------------------------------------

export const PORTFOLIO_FILE_TYPE = "kapay-portfolio";
export const PORTFOLIO_FILE_VERSION = 2;
const SWIFT_EPOCH_S = 978307200;
const swiftDate = (ms) => Number(ms) / 1000 - SWIFT_EPOCH_S;

function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys(value[key])]));
}

/** `sync` as the file KaPay decodes. Optional fields are left out when unset, as Swift's encoder does. */
export function portfolioBackupFileJson(sync, walletAddress, now = Date.now()) {
  return JSON.stringify(sortedKeys({
    version: PORTFOLIO_FILE_VERSION,
    type: PORTFOLIO_FILE_TYPE,
    walletAddress,
    exportedAt: swiftDate(now),
    portfolios: sync.portfolios.map((p) => ({
      id: p.id, name: p.name, sortOrder: p.sortOrder, createdAt: swiftDate(p.createdAt),
      ...(p.updatedAt !== null ? { updatedAt: swiftDate(p.updatedAt) } : {}),
    })),
    transactions: sync.transactions.map((t) => ({
      id: t.id, type: t.type, amountSompi: t.amountSompi, fiatValue: t.fiatValue, timestamp: swiftDate(t.timestamp), portfolioId: t.portfolioId,
      ...(t.notes !== null ? { notes: t.notes } : {}),
      ...(t.fiatCurrency ? { fiatCurrency: t.fiatCurrency } : {}),
      ...(t.sourceAddress !== null ? { sourceAddress: t.sourceAddress } : {}),
      ...(t.sourceTxId !== null ? { sourceTxId: t.sourceTxId } : {}),
      ...(t.updatedAt !== null ? { updatedAt: swiftDate(t.updatedAt) } : {}),
    })),
    fees: sync.fees.map((f) => ({
      txId: f.txId, portfolioId: f.portfolioId, sourceAddress: f.sourceAddress, amountSompi: f.amountSompi, timestamp: swiftDate(f.timestamp),
      ...(f.fiatValue !== null ? { fiatValue: f.fiatValue } : {}),
      ...(f.fiatValue !== null && f.fiatCurrency ? { fiatCurrency: f.fiatCurrency } : {}),
    })),
    tombstones: sync.tombstones.map((t) => ({ kind: t.kind, id: t.id, deletedAt: swiftDate(t.deletedAt) })),
  }), null, 2);
}

/** A Portfolio file's `{ version, type, walletAddress, sync }`, or null for any other file. */
export function parsePortfolioBackupFile(text) {
  let file = null;
  try { file = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch { return null; }
  if (!file || typeof file !== "object" || !Number.isInteger(file.version)
    || !Array.isArray(file.portfolios) || !Array.isArray(file.transactions) || !Array.isArray(file.fees) || !Array.isArray(file.tombstones)) return null;
  return {
    version: file.version,
    type: file.type ?? null,
    walletAddress: typeof file.walletAddress === "string" ? file.walletAddress : null,
    sync: {
      portfolios: cleanList(file.portfolios, cleanPortfolio),
      transactions: cleanList(file.transactions, cleanTransaction),
      fees: cleanList(file.fees, cleanFee),
      tombstones: cleanList(file.tombstones, cleanTombstone),
    },
  };
}

/** Whether a parsed file is this account's. Another account's file is never read or written over. */
export function isOwnPortfolioFile(parsed, walletAddress) {
  return Boolean(parsed) && parsed.type === PORTFOLIO_FILE_TYPE && parsed.version <= PORTFOLIO_FILE_VERSION
    && String(parsed.walletAddress || "").toLowerCase() === String(walletAddress || "").toLowerCase();
}

// Contacts and chat files, which can be large and are never portfolios.
const NOT_PORTFOLIO_FILES = new Set([
  "kachat-contacts.json", "kachat-backup.json", "kachat-backup-desktop.json",
  "kapay contacts.json", "kapay address book.json", "kachat wallet address book.json",
]);
export const PORTFOLIO_FILE_MAX_BYTES = 50_000_000;
export function isPortfolioFileCandidate(name, { size = 0, isDirectory = false } = {}) {
  const lower = String(name || "").toLowerCase();
  if (isDirectory || !lower.endsWith(".json") || Number(size || 0) > PORTFOLIO_FILE_MAX_BYTES) return false;
  return !NOT_PORTFOLIO_FILES.has(lower) && !lower.startsWith("kapay contacts ");
}

/** Each portfolio's file name: its own name, with a number only where another file already has that
 *  name. The same portfolios get the same names on every device. `taken`: lowercased names of
 *  everything else in the folder. `sanitize`: how the upload stores a name. Returns id -> name. */
export function portfolioFileNames(portfolios, taken, sanitize = (name) => name) {
  const used = new Set(taken);
  const names = new Map();
  const ordered = [...portfolios].sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const portfolio of ordered) {
    const trimmed = String(portfolio.name ?? "").trim();
    const named = trimmed ? sanitize(Array.from(trimmed).slice(0, 60).join("")) : "Portfolio";
    // "KaPay Contacts" and anything after it is refused with every number, so no number would end this.
    const base = isPortfolioFileCandidate(`${named} 2.json`) ? named : "Portfolio";
    let candidate = `${base}.json`;
    for (let number = 2; used.has(candidate.toLowerCase()) || !isPortfolioFileCandidate(candidate); number += 1) {
      candidate = `${base} ${number}.json`;
    }
    used.add(candidate.toLowerCase());
    names.set(portfolio.id, candidate);
  }
  return names;
}

/** `sync` narrowed to one portfolio: its transactions and fees, and every deletion. */
export function portfolioSyncFor(sync, portfolioId) {
  return {
    portfolios: sync.portfolios.filter((p) => p.id === portfolioId),
    transactions: sync.transactions.filter((t) => t.portfolioId === portfolioId),
    fees: sync.fees.filter((f) => f.portfolioId === portfolioId),
    tombstones: sync.tombstones,
  };
}

// ---------------------------------------------------------------------------------------------
// Desktop store edge: [{ id, name, createdAt, updatedAt?, transactions: [{ id, type, amountKas,
// fiatValue, timestamp, notes, sourceAddress?, sourceTxId?, updatedAt? }] }], ms dates, array order
// ---------------------------------------------------------------------------------------------

export function portfolioSyncFromDesktop(portfolios = [], fees = [], tombstones = []) {
  const list = Array.isArray(portfolios) ? portfolios : [];
  const synced = [];
  const transactions = [];
  list.forEach((p, index) => {
    const portfolio = cleanPortfolio({ ...p, sortOrder: index });
    if (!portfolio) return;
    synced.push(portfolio);
    for (const tx of Array.isArray(p.transactions) ? p.transactions : []) {
      const row = cleanTransaction({ ...tx, amountSompi: Math.round((Number(tx?.amountKas) || 0) * 1e8), portfolioId: portfolio.id });
      if (row) transactions.push(row);
    }
  });
  return {
    portfolios: synced,
    transactions,
    fees: cleanList(fees, cleanFee),
    tombstones: cleanList(tombstones, cleanTombstone),
  };
}

/** A sync back in the store's shape: `{ portfolios, fees, tombstones }`, rows inside their
 *  portfolio in the sync's order, fees as their records, every date in ms. */
export function portfolioSyncToDesktop(sync) {
  const rowsByPortfolio = new Map();
  for (const t of sync.transactions) {
    if (!rowsByPortfolio.has(t.portfolioId)) rowsByPortfolio.set(t.portfolioId, []);
    rowsByPortfolio.get(t.portfolioId).push({
      id: t.id,
      type: t.type,
      amountKas: t.amountSompi / 1e8,
      fiatValue: t.fiatValue,
      ...(t.fiatCurrency ? { fiatCurrency: t.fiatCurrency } : {}),
      timestamp: t.timestamp,
      notes: t.notes,
      sourceAddress: t.sourceAddress,
      sourceTxId: t.sourceTxId,
      ...(t.updatedAt !== null ? { updatedAt: t.updatedAt } : {}),
    });
  }
  return {
    portfolios: sync.portfolios.map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      ...(p.updatedAt !== null ? { updatedAt: p.updatedAt } : {}),
      transactions: rowsByPortfolio.get(p.id) || [],
    })),
    fees: sync.fees.map((f) => ({ ...f })),
    tombstones: sync.tombstones.map((t) => ({ ...t })),
  };
}

// ---------------------------------------------------------------------------------------------
// Rules (iOS PortfolioSync)
// ---------------------------------------------------------------------------------------------

/** A wallet's untouched seed: "Portfolio 1", never edited, holding nothing. Every install makes
 *  its own (each with its own id), so seeds never sync. */
export function isPristinePortfolioSeed(p, transactions = [], fees = []) {
  return (p.updatedAt === null || p.updatedAt === undefined) && p.name === PORTFOLIO_SEED_NAME
    && !transactions.some((t) => t.portfolioId === p.id) && !fees.some((f) => f.portfolioId === p.id);
}

/** What this device uploads: everything but a pristine seed. */
export function portfolioSyncForArchive(sync) {
  return { ...sync, portfolios: sync.portfolios.filter((p) => !isPristinePortfolioSeed(p, sync.transactions, sync.fees)) };
}

/**
 * What this device keeps on Nextcloud: like portfolioSyncForArchive, but when deletions are left
 * and the pristine seed is all there is, the seed's file is uploaded to carry them (Nextcloud has
 * no tombstone file of its own: every portfolio file carries every deletion). Without a carrier the
 * deleted portfolio's file would go and no other device would ever hear of the deletion. Other
 * devices fold the seed into their own (foldPortfolioEquivalents). KaPay iOS drops the seed here
 * too; Desktop differs on purpose.
 */
export function portfolioSyncForUpload(sync) {
  const kept = portfolioSyncForArchive(sync);
  if (kept.portfolios.length || !sync.tombstones.length) return kept;
  return { ...kept, portfolios: sync.portfolios.slice(0, 1) };
}

export function isPortfolioSyncEmpty(sync) {
  return !sync.portfolios.length && !sync.transactions.length && !sync.fees.length && !sync.tombstones.length;
}

function compareStrings(a, b) {
  return a < b ? -1 : (a > b ? 1 : 0);
}

/** Every side's tombstones, the newest per item. */
export function mergePortfolioTombstones(sides) {
  const newest = new Map();
  for (const side of sides) {
    for (const t of side || []) {
      const key = `${t.kind}:${t.id}`;
      const have = newest.get(key);
      if (have && have.deletedAt >= t.deletedAt) continue;
      newest.set(key, t);
    }
  }
  return [...newest.values()].sort((a, b) => compareStrings(a.kind, b.kind) || compareStrings(a.id, b.id));
}

/**
 * Folds what two devices each made on their own before sync existed (iOS 54788da
 * PortfolioSync.foldEquivalents, IOS-073): portfolios with the same name and no `updatedAt`
 * become one (the oldest stays; a createdAt tie keeps the smaller id, so either order folds the
 * same way), their rows and fees move with them, and a row whose (portfolio, sourceAddress, sourceTxId) is
 * already there from the same address - the same imported transaction - is kept once (the newest edit, ties by the
 * smaller id: the same choice on every device, so the copies don't trade places).
 */
export function foldPortfolioEquivalents(sides) {
  const keep = new Map();
  for (const p of sides.flatMap((s) => s.portfolios)) {
    if (p.updatedAt !== null && p.updatedAt !== undefined) continue;
    const have = keep.get(p.name);
    if (have && (have.createdAt < p.createdAt || (have.createdAt === p.createdAt && compareStrings(have.id, p.id) <= 0))) continue;
    keep.set(p.name, p);
  }
  const remap = new Map();
  for (const p of sides.flatMap((s) => s.portfolios)) {
    if (p.updatedAt !== null && p.updatedAt !== undefined) continue;
    const canonical = keep.get(p.name);
    if (canonical && canonical.id !== p.id) remap.set(p.id, canonical.id);
  }
  const target = (id) => remap.get(id) ?? id;
  // by address too: one transaction that touched two imported addresses is a row of each, as the importer keeps them
  const rowKey = (portfolioId, t) => `${portfolioId}:${String(t.sourceAddress || "").toLowerCase()}:${t.sourceTxId}`;
  const winner = new Map();
  for (const t of sides.flatMap((s) => s.transactions)) {
    if (!t.sourceTxId) continue;
    const key = rowKey(target(t.portfolioId), t);
    const have = winner.get(key);
    const a = have ? (have.updatedAt ?? -Infinity) : 0;
    const b = t.updatedAt ?? -Infinity;
    if (!have || b > a || (b === a && compareStrings(t.id, have.id) < 0)) winner.set(key, t);
  }
  return sides.map((side) => ({
    ...side,
    portfolios: side.portfolios.filter((p) => !remap.has(p.id)),
    transactions: side.transactions.flatMap((t) => {
      const moved = remap.has(t.portfolioId) ? { ...t, portfolioId: target(t.portfolioId) } : t;
      if (!moved.sourceTxId) return [moved];
      return winner.get(rowKey(moved.portfolioId, moved)) === t ? [moved] : [];
    }),
    fees: side.fees.map((f) => (remap.has(f.portfolioId) ? { ...f, portfolioId: target(f.portfolioId) } : f)),
  }));
}

/**
 * iOS PortfolioSync.merge: what two devices made before sync is folded first
 * (foldPortfolioEquivalents, iOS 54788da); then per item the newest `updatedAt` wins (a portfolio without one counts
 * as its createdAt, a row without one as the oldest possible; a tie keeps the earlier side),
 * unless a tombstone at or after it deletes it. A row or fee lives only while its portfolio does;
 * a priced fee beats an unpriced one. A pristine seed stays only while nothing else is there.
 * The list is ordered by sortOrder (ties by createdAt) and renumbered 0..n-1.
 */
export function mergePortfolioSync(sides) {
  sides = foldPortfolioEquivalents(sides);
  const tombstones = mergePortfolioTombstones(sides.map((s) => s.tombstones));
  const gone = new Map(tombstones.map((t) => [`${t.kind}:${t.id}`, t.deletedAt]));

  const portfolios = new Map();
  for (const p of sides.flatMap((s) => s.portfolios)) {
    const stamp = p.updatedAt ?? p.createdAt;
    const have = portfolios.get(p.id);
    if (have && (have.updatedAt ?? have.createdAt) >= stamp) continue;
    portfolios.set(p.id, p);
  }
  for (const [id, p] of portfolios) {
    const deletedAt = gone.get(`portfolio:${id}`);
    if (deletedAt !== undefined && deletedAt >= (p.updatedAt ?? p.createdAt)) portfolios.delete(id);
  }

  const transactions = new Map();
  for (const t of sides.flatMap((s) => s.transactions)) {
    const stamp = t.updatedAt ?? -Infinity;
    const have = transactions.get(t.id);
    if (have && (have.updatedAt ?? -Infinity) >= stamp) continue;
    transactions.set(t.id, t);
  }
  for (const [id, t] of transactions) {
    const deletedAt = gone.get(`transaction:${id}`);
    if (!portfolios.has(t.portfolioId) || (deletedAt !== undefined && deletedAt >= (t.updatedAt ?? -Infinity))) {
      transactions.delete(id);
    }
  }

  const fees = new Map();
  for (const f of sides.flatMap((s) => s.fees)) {
    if (!portfolios.has(f.portfolioId)) continue;
    const key = portfolioFeeKey(f);
    const have = fees.get(key);
    // A priced copy beats an unpriced one; otherwise either (they are the same fee).
    if (have && (have.fiatValue !== null || f.fiatValue === null)) continue;
    fees.set(key, f);
  }

  const txList = [...transactions.values()];
  const feeList = [...fees.values()];
  let list = [...portfolios.values()];
  if (list.some((p) => !isPristinePortfolioSeed(p, txList, feeList))) {
    list = list.filter((p) => !isPristinePortfolioSeed(p, txList, feeList));
  }
  list.sort((a, b) => (a.sortOrder === b.sortOrder ? a.createdAt - b.createdAt : a.sortOrder - b.sortOrder));
  return {
    portfolios: list.map((p, index) => ({ ...p, sortOrder: index })),
    transactions: txList.sort((a, b) => (a.timestamp === b.timestamp ? compareStrings(a.id, b.id) : a.timestamp - b.timestamp)),
    fees: feeList.sort((a, b) => compareStrings(portfolioFeeKey(a), portfolioFeeKey(b))),
    tombstones,
  };
}

/** Whether `merged` (this device's sync `local` merged with another copy) changes anything here, so
 *  it's applied. An empty list counts (K 5213b7a2): every portfolio deleted, on this device or the
 *  other, is a real state now, never refused. Compared in the merge's own order, so a copy that
 *  adds nothing writes nothing. */
export function portfolioSyncApplyable(local, merged) {
  return JSON.stringify(merged) !== JSON.stringify(mergePortfolioSync([local]));
}

/** The shared file's two sides' portfolio keys merged, in the archive's shape; the empty ones
 *  left out (iOS mergeArchivePortfolios). Local first, so a tie keeps this device's copy. */
export function mergePortfolioArchives(local, remote) {
  const merged = mergePortfolioSync([portfolioSyncFromArchive(local), portfolioSyncFromArchive(remote)]);
  return portfolioSyncToArchive(portfolioSyncForArchive(merged));
}

// ---------------------------------------------------------------------------------------------
// Stamping (iOS PortfolioLedgerStore.stamped), on the store's shape
// ---------------------------------------------------------------------------------------------

function portfolioFingerprint(p, index) {
  return JSON.stringify([String(p?.name ?? ""), Number(p?.createdAt) || 0, index]);
}

function rowFingerprint(t, portfolioId) {
  return JSON.stringify([
    String(t?.type ?? ""), Number(t?.amountKas) || 0, Number(t?.fiatValue) || 0, Number(t?.timestamp) || 0,
    t?.notes ?? null, t?.sourceAddress ?? null, t?.sourceTxId ?? null, portfolioId,
    // a value moved to another currency is an edit; a row that never had one isn't (the migration
    // only adds it)
    ...(t?.fiatCurrency ? [portfolioFiatCurrency(t.fiatCurrency)] : []),
  ]);
}

/**
 * Compares the list as it is about to be saved with the list as last saved: every portfolio
 * added, renamed or moved and every row added, edited or moved to another portfolio gets
 * `updatedAt = now` (in place); anything gone comes back as a tombstone. A row that only moved
 * between portfolios is not a deletion.
 */
export function stampPortfolioChanges(previous, current, now) {
  const before = new Map();
  const rowsBefore = new Map();
  (previous || []).forEach((p, index) => {
    before.set(p.id, portfolioFingerprint(p, index));
    for (const t of p.transactions || []) rowsBefore.set(t.id, rowFingerprint(t, p.id));
  });
  let stamped = false;
  const ids = new Set();
  const rowIds = new Set();
  (current || []).forEach((p, index) => {
    ids.add(p.id);
    if (before.get(p.id) !== portfolioFingerprint(p, index)) { p.updatedAt = now; stamped = true; }
    for (const t of p.transactions || []) {
      rowIds.add(t.id);
      if (rowsBefore.get(t.id) !== rowFingerprint(t, p.id)) { t.updatedAt = now; stamped = true; }
    }
  });
  const tombstones = [
    ...[...before.keys()].filter((id) => !ids.has(id)).map((id) => ({ kind: "portfolio", id, deletedAt: now })),
    ...[...rowsBefore.keys()].filter((id) => !rowIds.has(id)).map((id) => ({ kind: "transaction", id, deletedAt: now })),
  ];
  return { changed: stamped || tombstones.length > 0, tombstones };
}

// ---------------------------------------------------------------------------------------------
// CSV import/export (CoinMarketCap "Transaction History" format, iOS PortfolioViewModel 59593af)
// ---------------------------------------------------------------------------------------------
//
// Column order matches CoinMarketCap's export exactly:
// `Date (UTC±H:MM),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes`, so a
// CoinMarketCap file imports unmodified. An export from here adds one last column, `Portfolio`,
// with the portfolio's name on every row, so an import puts the rows back into the portfolio of
// that name. Here rather than in ui/portfolio.js so tools/test-portfolio-csv.mjs runs it under
// node; it works on Desktop's own store shape ({ activeId, portfolios: [{ id, name, createdAt,
// updatedAt?, transactions: [...] }] }, rows in KAS).

export const PORTFOLIO_CSV_COLUMN = "Portfolio";
/** The last column of an export from here (K e0ecf6ec currencyColumn): each row's currency code
 *  ("EUR"), so rows keep their currency through a re-import. Read by name. */
export const PORTFOLIO_CSV_CURRENCY_COLUMN = "Currency";
/** After it, where an imported row came from: the address and its transaction (K f5def5c8
 *  sourceAddressColumn / sourceTxIdColumn). Read by name, and optional: without them a restored
 *  file's rows lost their source, and Add Kaspa Address then imported every one of those
 *  transactions a second time. */
export const PORTFOLIO_CSV_SOURCE_ADDRESS_COLUMN = "Source Address";
export const PORTFOLIO_CSV_SOURCE_TX_COLUMN = "Source Transaction";
const csvHeader = (code) => `Date (UTC+0:00),Token,Type,Price (${code}),Amount,Total value (${code}),Fee,Fee Currency,Notes,${PORTFOLIO_CSV_COLUMN},${PORTFOLIO_CSV_CURRENCY_COLUMN},${PORTFOLIO_CSV_SOURCE_ADDRESS_COLUMN},${PORTFOLIO_CSV_SOURCE_TX_COLUMN}`;

/** The currency a CSV header's money columns name - "Total value (EUR)", as CoinMarketCap writes
 *  it (K e0ecf6ec headerCurrency) - lowercased, when `known(code)` takes it; else null. */
function csvHeaderCurrency(headerFields, known) {
  for (const field of headerFields || []) {
    const text = String(field);
    if (!/value|price/i.test(text)) continue;
    const match = /\(([^()]*)\)\s*$/.exec(text);
    const code = portfolioFiatCurrency(match?.[1]);
    if (code && known(code)) return code;
  }
  return null;
}

/** Splits a CSV document into records of fields (RFC 4180, iOS parseCsvRecords): commas and
 *  line breaks inside double quotes belong to the field, "" inside quotes is one literal quote,
 *  and a line break outside quotes - LF, CRLF or CR - ends the record. Blank lines yield no
 *  record. Whole records rather than lines, because a note can hold line breaks, which the
 *  export writes inside its quotes - splitting the file on every newline first cut such a row
 *  in two. */
export function parsePortfolioCsvRecords(content) {
  const text = String(content ?? "");
  const records = [];
  let fields = [];
  let current = "";
  let inQuotes = false;
  const endRecord = () => {
    fields.push(current);
    if (!(fields.length === 1 && !fields[0].trim())) records.push(fields);
    fields = [];
    current = "";
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { current += '"'; i += 1; }
        else inQuotes = false;
      } else {
        current += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      fields.push(current);
      current = "";
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i += 1; // CRLF is one line ending
      endRecord();
    } else {
      current += c;
    }
  }
  if (current || fields.length) endRecord();
  return records;
}

/** CoinMarketCap writes thousands separators ("10,597.25"). */
function parseLenientDouble(raw) {
  const value = Number(String(raw ?? "").trim().replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

/** CoinMarketCap bakes the exporter's UTC offset into the date column header, e.g.
 *  "Date (UTC-4:00)" — parsed once so every row's timestamp is interpreted correctly. */
function parseHeaderUtcOffsetMinutes(header) {
  const match = /UTC([+-]?\d+):(\d+)/i.exec(header || "");
  if (!match) return 0;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  // no zone is further off than that (K 734f65fe): an absurd one put every row in another year
  if (!(Math.abs(hours) <= 18) || !(minutes >= 0 && minutes <= 59)) return 0;
  const sign = hours < 0 || match[1].startsWith("-") ? -1 : 1;
  return sign * (Math.abs(hours) * 60 + minutes);
}

const csvQuoted = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

/** One portfolio's rows as the CSV text, oldest first, its name, its currency, then its source
 *  address and transaction (K f5def5c8) in the last columns. Each row is written in the currency it was recorded in (K e0ecf6ec exportCsv): its own
 *  code as its Fee Currency and in the last column, a row without one in `currency` (the app's).
 *  The header names the rows' currency when they share one, else the app's (the header said USD
 *  whatever the figures were in). */
export function portfolioCsvText(portfolio, { currency = "usd" } = {}) {
  const app = portfolioFiatCurrency(currency) || "usd";
  const rows = [...(portfolio?.transactions || [])].sort((a, b) => a.timestamp - b.timestamp);
  const pad = (n) => String(n).padStart(2, "0");
  const lines = [];
  const codes = new Set();
  for (const tx of rows) {
    const d = new Date(tx.timestamp);
    const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    const amount = Number(tx.amountKas) || 0;
    const fiat = Number(tx.fiatValue) || 0;
    const code = (portfolioFiatCurrency(tx.fiatCurrency) || app).toUpperCase();
    codes.add(code);
    const perKas = amount !== 0 ? fiat / amount : 0;
    const kind = tx?.type === "sell" || tx?.type === "transfer" ? tx.type : "buy";
    // then where it came from, quoted, quotes doubled (K f5def5c8)
    lines.push(`"${date}","KAS","${kind}","${perKas}","${amount}","${fiat}","0.00","${code}",${csvQuoted(tx.notes)},${csvQuoted(portfolio?.name)},"${code}",${csvQuoted(tx.sourceAddress)},${csvQuoted(tx.sourceTxId)}\n`);
  }
  const headerCode = codes.size === 1 ? [...codes][0] : app.toUpperCase();
  return `${csvHeader(headerCode)}\n${lines.join("")}`;
}

/** Desktop's untouched seed (rows live inside their portfolio here). */
function isPristineDesktopSeed(p, fees) {
  return isPristinePortfolioSeed(p, (p.transactions || []).map(() => ({ portfolioId: p.id })), fees);
}

/**
 * Reads a CSV into `state` (in place). A row naming its source address and transaction replaces
 * the row the portfolio it goes into already had from them; else a row of the same type and amount
 * in the same second replaces that row (same id, new data; each old row at most once, K f5def5c8),
 * so re-importing an export updates the ledger instead of piling up copies. Rows
 * of the same file never replace each other. A fee in USD is folded into the total:
 * added for buys, subtracted for sells.
 *
 * Which portfolio (iOS importCsv / resolveImportPortfolio): a row's `Portfolio` column names it.
 * The portfolio of that name is used (any case), else the untouched "Portfolio 1" takes the name,
 * else a new one is made - unless the account is at `maxPortfolios`, when the active portfolio
 * gets the rows. A row with no name (a CoinMarketCap file, or an export from before the column)
 * goes into the active portfolio. The first portfolio imported into becomes the active one.
 *
 * Returns { count, portfolioIds, portfolioNames } - the portfolios in file order.
 */
export function importPortfolioCsv(state, content, { fees = [], maxPortfolios = 5, newId = newPortfolioUuid, now = Date.now(), currency = null, knownCurrency = (code) => Boolean(portfolioFiatCurrency(code)) } = {}) {
  const empty = { count: 0, portfolioIds: [], portfolioNames: [] };
  const active = state?.portfolios?.find((p) => p.id === state.activeId);
  if (!active) return empty;
  const records = parsePortfolioCsvRecords(content);
  if (!records.length) return empty;
  const headerFields = records.shift();
  const offsetMinutes = parseHeaderUtcOffsetMinutes(headerFields.join(","));
  const nameColumnIndex = headerFields.findIndex((f) => String(f).trim().toLowerCase() === PORTFOLIO_CSV_COLUMN.toLowerCase());
  const nameColumn = nameColumnIndex >= 0 ? nameColumnIndex : null;
  // Which currency the money columns are in (K e0ecf6ec): a row's Currency column (exports from
  // here), else what the header names ("Total value (USD)"), else the app's, `currency`. Each row
  // is stamped with it, so it's never read as another currency later.
  const currencyColumnIndex = headerFields.findIndex((f) => String(f).trim().toLowerCase() === PORTFOLIO_CSV_CURRENCY_COLUMN.toLowerCase());
  const currencyColumn = currencyColumnIndex >= 0 ? currencyColumnIndex : null;
  const fileCurrency = csvHeaderCurrency(headerFields, knownCurrency) || portfolioFiatCurrency(currency);
  // Where each row came from (K f5def5c8): the Source Address and Source Transaction columns, by
  // name in any case, when the file has them; a file without them imports as before.
  const columnNamed = (name) => {
    const index = headerFields.findIndex((f) => String(f).trim().toLowerCase() === name.toLowerCase());
    return index >= 0 ? index : null;
  };
  const sourceAddressColumn = columnNamed(PORTFOLIO_CSV_SOURCE_ADDRESS_COLUMN);
  const sourceTxColumn = columnNamed(PORTFOLIO_CSV_SOURCE_TX_COLUMN);
  const fieldAt = (fields, index) => {
    if (index === null || fields.length <= index) return null;
    const value = String(fields[index]).trim();
    return value || null;
  };
  const rowCurrency = (fields) => {
    const own = currencyColumn !== null && fields.length > currencyColumn ? portfolioFiatCurrency(fields[currencyColumn]) : null;
    return own && knownCurrency(own) ? own : fileCurrency;
  };

  const resolve = (name) => {
    const wanted = name.toLowerCase();
    const existing = state.portfolios.find((p) => String(p.name ?? "").trim().toLowerCase() === wanted);
    if (existing) return existing;
    if (state.portfolios.length === 1 && isPristineDesktopSeed(state.portfolios[0], fees)) {
      state.portfolios[0].name = name;
      return state.portfolios[0];
    }
    if (state.portfolios.length >= maxPortfolios) return null;
    // Added without switching to it; the import picks the active portfolio at the end.
    const created = { id: newId(), name, createdAt: now, transactions: [] };
    state.portfolios.push(created);
    return created;
  };
  // Per named portfolio, where its rows go; resolved once per name.
  const targetByName = new Map();
  const target = (fields) => {
    if (nameColumn === null || fields.length <= nameColumn) return active;
    const name = String(fields[nameColumn]).trim();
    if (!name) return active;
    const key = name.toLowerCase();
    if (!targetByName.has(key)) targetByName.set(key, resolve(name) || active);
    return targetByName.get(key);
  };

  // The export writes whole seconds, so rows match on the second: a row added with
  // milliseconds (address import, Add to Portfolio) is found again when its export comes back -
  // of the same type and amount (K f5def5c8): another transaction in the same second (an on-chain
  // row) is left alone, and keeps its source. A row naming its source transaction replaces the row
  // from that address and transaction instead.
  const second = (timestamp) => Math.floor(timestamp / 1000);
  const sompiOf = (kas) => Math.round((Number(kas) || 0) * 1e8);
  const kindOf = (tx) => (tx?.type === "sell" || tx?.type === "transfer" ? tx.type : "buy");
  const sourceKey = (address, txId) => `${String(address || "").toLowerCase()}|${txId}`;
  // portfolio id -> { bySecond: Map(second -> indexes of the rows that were there before the
  // import, oldest first), bySource: Map(address|txId -> index), replaced }. Only those rows can be
  // replaced, each once: a buy and a sell entered in the same minute are two rows of the file, not
  // one replacing the other.
  const indexByTimestamp = new Map();
  const indexFor = (portfolio) => {
    if (!indexByTimestamp.has(portfolio.id)) {
      const bySecond = new Map();
      const bySource = new Map();
      (portfolio.transactions || [])
        .map((tx, i) => ({ tx, i }))
        .sort((a, b) => a.tx.timestamp - b.tx.timestamp || a.i - b.i)
        .forEach(({ tx, i }) => {
          const key = second(tx.timestamp);
          if (!bySecond.has(key)) bySecond.set(key, []);
          bySecond.get(key).push(i);
          if (tx.sourceTxId) bySource.set(sourceKey(tx.sourceAddress, tx.sourceTxId), i);
        });
      indexByTimestamp.set(portfolio.id, { bySecond, bySource, replaced: new Set() });
    }
    return indexByTimestamp.get(portfolio.id);
  };

  let count = 0;
  const targets = [];
  for (const fields of records) {
    if (fields.length < 6) continue;
    if (String(fields[1]).trim().toUpperCase() !== "KAS") continue;
    const typeRaw = String(fields[2]).trim().toLowerCase();
    // CoinMarketCap writes "Transfer In" / "Transfer Out"; both are a transfer here.
    const type = typeRaw === "buy" || typeRaw === "sell" ? typeRaw : typeRaw.startsWith("transfer") ? "transfer" : null;
    if (!type) continue;
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(fields[0]).trim());
    if (!dateMatch) continue;
    const [, y, mo, d, h, mi, s] = dateMatch.map(Number);
    const timestamp = Date.UTC(y, mo - 1, d, h, mi, s) - offsetMinutes * 60_000;
    const kas = parseLenientDouble(fields[4]);
    // no more than all the Kaspa there is (KaPay 5848fb0): an absurd figure showed as Infinity
    if (kas !== null && Math.abs(kas) > PORTFOLIO_MAX_KAS) continue;
    const totalValue = parseLenientDouble(fields[5]);
    if (kas === null || totalValue === null) continue;

    let fiatValue = totalValue;
    const fiatCurrency = rowCurrency(fields);
    // a fee in the row's own currency folds in; any other can't be added to it
    if (fields.length > 7 && String(fields[7]).trim().toUpperCase() === (fiatCurrency || "usd").toUpperCase()) {
      const fee = parseLenientDouble(fields[6]);
      if (fee !== null) {
        if (type === "buy") fiatValue += fee;
        else if (type === "sell") fiatValue = Math.max(fiatValue - fee, 0);
        // transfer: no fee - it counts for nothing anyway.
      }
    }
    const notes = fields.length > 8 && fields[8] && ![nameColumn, currencyColumn, sourceAddressColumn, sourceTxColumn].includes(8) ? fields[8] : null;
    const stamp = fiatCurrency ? { fiatCurrency } : {};
    const fileSourceAddress = fieldAt(fields, sourceAddressColumn);
    const fileSourceTxId = fieldAt(fields, sourceTxColumn);
    const portfolio = target(fields);
    if (!targets.includes(portfolio)) targets.push(portfolio);
    portfolio.transactions ||= [];
    const index = indexFor(portfolio);
    let existingIndex;
    if (fileSourceTxId) {
      const bySource = index.bySource.get(sourceKey(fileSourceAddress, fileSourceTxId));
      if (bySource !== undefined && !index.replaced.has(bySource)) existingIndex = bySource;
    }
    if (existingIndex === undefined) {
      existingIndex = (index.bySecond.get(second(timestamp)) || []).find((i) => !index.replaced.has(i)
        && kindOf(portfolio.transactions[i]) === type
        && sompiOf(portfolio.transactions[i].amountKas) === sompiOf(kas));
    }
    if (existingIndex !== undefined) {
      index.replaced.add(existingIndex);
      const existing = portfolio.transactions[existingIndex];
      // Same second: the row keeps its own milliseconds, and its source - the file's when it had none.
      const sourceAddress = existing.sourceAddress || fileSourceAddress;
      const sourceTxId = existing.sourceTxId || fileSourceTxId;
      portfolio.transactions[existingIndex] = {
        ...existing, type, amountKas: kas, fiatValue, ...stamp, timestamp: existing.timestamp, notes,
        ...(sourceAddress ? { sourceAddress } : {}), ...(sourceTxId ? { sourceTxId } : {}),
      };
    } else {
      portfolio.transactions.push({
        id: newId(), type, amountKas: kas, fiatValue, ...stamp, timestamp, notes,
        ...(fileSourceAddress ? { sourceAddress: fileSourceAddress } : {}), ...(fileSourceTxId ? { sourceTxId: fileSourceTxId } : {}),
      });
    }
    count += 1;
  }
  // Show where the rows went.
  if (count > 0 && targets.length) state.activeId = targets[0].id;
  return { count, portfolioIds: targets.map((p) => p.id), portfolioNames: targets.map((p) => p.name) };
}

/** The toast after a CSV import (iOS importMessage): how many rows, and into which portfolios. */
export function portfolioCsvImportMessage(result) {
  const count = result?.count || 0;
  if (count <= 0) return "Import failed. Check the CSV format";
  const rows = count === 1 ? "1 transaction" : `${count} transactions`;
  const names = result.portfolioNames || [];
  return names.length ? `Imported ${rows} into ${names.join(", ")}` : `Imported ${rows}`;
}
