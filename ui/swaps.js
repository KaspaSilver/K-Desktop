// Buy and Sell (K 824a30bb, owner 2026-11-26): the Wallet's Swap and Buy and its Buy/Sell History
// card. Step by step, as K's SwapView goes: Buy Kaspa with Crypto picks the coin ("What do you want to
// pay with?"), then where the Kaspa lands (a fresh address, the default, or one of yours), then the
// order (You Pay / You Get), then ChangeNOW's deposit screen, checked every 10 s while it shows, and
// Purchase / Sale Complete with Add to Portfolio. Code names stay Swap.
// The Wallet's Swap (K 5d9bb760 "swapOther", owner 2026-12-01) is ChangeNOW's order itself: a coin on
// either side, Kaspa always one of them, a flip, then "Where should your Kaspa land?" (or, selling
// Kaspa, From on the order), whose Swap makes the exchange. Buy/Sell History has Select (Select All,
// Delete) and Done, its count on the Wallet card, and a finished swap's details a big Add to
// Portfolio, the full two steps (ui/swap-portfolio.js).
// kUSDT through Trestly's pool, the debit card buy and their Swap and Buy choices are gone since
// Trestly closed (K cf8b57dd, owner 2026-12-07); past Trestly swaps still show in the history.
//
// KAS is always one side of the pair; the other coin comes from the curated ChangeNOW list
// (ui/swap-quote.js). Neither side is sent automatically: whichever coin is given up, the person pays
// it into the ChangeNOW deposit address themselves (shown as a QR, with XRP's destination tag), or
// sends Kaspa from K ("Send KAS from K"). Swapping INTO KAS pays out to a fresh, never-used spending
// address by default. ChangeNOW's answer must be the exchange asked for (payout address, coins,
// amount) before its deposit address shows, and the deposit card is built from that exchange, never
// from the coins picked now (K audit 2026-11-24 #1, #2, #6).
// Swap sits behind ChangeNOW's agreement, asked before it's first used on this account (no quote goes
// out before it). History, agreements and choices are the account's own and reset with it (K audit
// 2026-11-24 #5); history and agreements go when the account is removed.

import "./swaps.css";
import { cycleChanged } from "./cycle-button.js";
import kaspaLogoUrl from "./assets/kaspa-logo.png";
import coinAda from "./assets/coins/coin_ada.png";
import coinBch from "./assets/coins/coin_bch.png";
import coinBnb from "./assets/coins/coin_bnb.png";
import coinBtc from "./assets/coins/coin_btc.png";
import coinDoge from "./assets/coins/coin_doge.png";
import coinEtc from "./assets/coins/coin_etc.png";
import coinEth from "./assets/coins/coin_eth.png";
import coinHype from "./assets/coins/coin_hype.png";
import coinLtc from "./assets/coins/coin_ltc.png";
import coinSol from "./assets/coins/coin_sol.png";
import coinTrx from "./assets/coins/coin_trx.png";
import coinUsdc from "./assets/coins/coin_usdc.png";
import coinUsdt from "./assets/coins/coin_usdt.png";
import coinXmr from "./assets/coins/coin_xmr.png";
import coinXrp from "./assets/coins/coin_xrp.png";
import coinZec from "./assets/coins/coin_zec.png";
import { listPortfolios, addTransactionToPortfolio, portfolioIdsContainingTx } from "./portfolio.js";
// read through the namespace: a portfolio module without them (a test's stub) still links
import * as portfolioModule from "./portfolio.js";
import { WALLET_SWAP_TEXT, sideCoinPick, sideCoinQuestion, deleteSwapsTitle, DELETE_SWAPS_MESSAGE } from "./swap-start.js";
import {
  SWAP_PORTFOLIO_TEXT, swapPortfolioCandidate, swapPortfolioDetails, swapPortfolioRecord,
  swapPortfolioSummary, alreadyInPortfolioText, trimmedDecimal,
  swapHeldUnderAnyKey, swapPortfolioIdsHolding,
} from "./swap-portfolio.js";
import { confirmDialog } from "./dialogs.js";
import { proxiedUrl } from "../engine/endpoints.js";
import {
  KAS, CURATED_COINS, USDC_POLYGON, GROUPED_TICKERS, PINNED_GROUP_TICKERS, SWAP_UNAVAILABLE_TITLE,
  sameCoin, coinByKey, needsMemo, isValidMemo, payoutExtraIdFor, cleanSwapAmount, answerMatches,
  swapStatusName, formatQuotedAmount, createChangeNowClient, createSwapQuoter, rateLine, portfolioPrefill,
  swapSourceTxId, displayTicker, changeNowFromAmountText, recordDepositSend,
  swapAmountText, changeNowFinalAmount,
} from "./swap-quote.js";
import { getEndpoint } from "../engine/endpoints.js";
import { kasTextFromSompi, sompiFromUserText } from "../engine/amounts.js";
import {
  SELL_FROM_TEXT, sellFromChoices, hasValidSellPick, defaultSellPick, saleIsShort, saleMostText,
  saleRefundAddress, sellShortfallText, sellSendSource, kasAmountLabel,
} from "./swap-sell-from.js";
import { ownAddressQuantumTagHtml } from "./send-kaspa-components.js";

// Account-scoped (deps.accountScopedKey): they go with the account.
const HISTORY_KEY = "kachat-swap-history-v1";
/** ChangeNOW's agreement (K SwapAgreementsView; Trestly's was beside it until Trestly closed, K
 *  cf8b57dd). Bump the version when the text changes. */
const AGREEMENT_KEYS = Object.freeze({
  changenow: "kachat-swap-agreement-changenow-v1",
});
/** Before K 5.4: ChangeNOW's terms, one box. The text changed, so it is asked again. */
const LEGACY_AGREED_KEY = "kachat-swap-disclaimer-agreed-v1";

export const CHANGENOW_TERMS_URL = "https://changenow.io/terms-of-use";

/** The agreement (K SwapAgreementsView): a third party K doesn't run. */
const AGREEMENTS = Object.freeze({
  changenow: {
    title: "ChangeNOW",
    subtitle: "Coins on other networks",
    text: "Swaps between Kaspa and coins on other networks (Bitcoin, Ethereum, USDC, USDT and others) are made by ChangeNOW, a third-party exchange. K only asks ChangeNOW for a quote and a deposit address and shows the swap's status; ChangeNOW does the exchange and sends the coins. K isn't responsible for failed, delayed or lost swaps. If one doesn't go through, contact ChangeNOW's support.",
    termsTitle: "Read ChangeNOW's Terms of Use",
    checkbox: "I understand ChangeNOW is a third party, not K, and I agree to ChangeNOW's Terms of Use.",
  },
});

export const SWAP_TEXT = Object.freeze({
  // the payout isn't the address the swap previewed (K e0ecf6ec SwapService.executeSwap)
  payoutUnset: "K couldn't set up the address your Kaspa lands on. Nothing was sent. Try again.",
  answerMismatch: "ChangeNOW's answer doesn't match this swap, so K didn't show its deposit address. Nothing was sent.",
  noDeposit: "ChangeNOW didn't return a deposit address.",
  badTag: "This destination tag isn't valid. It's a whole number, with no letters or spaces.",
  tagHint: "Only if the receiving address needs one, as most exchanges do. Without it, the exchange can't credit your coins.",
  tagRequired: "Required: send with this destination tag (memo), or the deposit can't be credited and may be lost.",
  swapFailed: "Swap failed",
  // K's send of the deposit that the network took without answering (audit 2026-11-29 #2)
  kasSendPendingTitle: "Sent — waiting for ChangeNOW",
  kasSendPendingNote: "The network didn't confirm this send, but it may have gone through. Don't send again: check the status first.",
});

/** Brand art for the coins that have it (iOS swapCoinLogoAssetNames, the same images). */
const COIN_LOGOS = {
  btc: coinBtc, eth: coinEth, sol: coinSol, xrp: coinXrp, bnb: coinBnb, trx: coinTrx, hype: coinHype,
  doge: coinDoge, ltc: coinLtc, ada: coinAda, bch: coinBch, etc: coinEtc, usdc: coinUsdc, usdt: coinUsdt,
  zec: coinZec, xmr: coinXmr,
};

// SF Symbols, drawn as strokes like the rest of the app's icons.
const svg = (paths, cls = "") => `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  swap: svg('<path d="M4 8h15M15 4l4 4-4 4"/><path d="M20 16H5M9 12l-4 4 4 4"/>'),           // arrow.left.arrow.right
  flip: svg('<path d="M8 20V4M4 8l4-4 4 4"/><path d="M16 4v16M12 16l4 4 4-4"/>'),              // arrow.up.arrow.down
  chevronDown: svg('<path d="m6 9 6 6 6-6"/>', "swap-chevron"),
  chevronRight: svg('<path d="m9 6 6 6-6 6"/>'),
  check: svg('<path d="m5 12 5 5L20 7"/>', "swap-check"),
  trash: svg('<path d="M3.5 6.5h17"/><path d="M18.5 6.5V19a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6.5"/><path d="M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/>'),
  plusCircle: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>'),
  safari: svg('<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>'),
  arrowDownCircle: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v9M8.5 13 12 16.5 15.5 13"/>'),
  arrowRightCircle: svg('<circle cx="12" cy="12" r="9.5"/><path d="M7.5 12h9M13 8.5l3.5 3.5-3.5 3.5"/>'),
  chartPie: svg('<path d="M21.18 15.9A10 10 0 1 1 8.1 2.82"/><path d="M22 12A10 10 0 0 0 12 2v10Z"/>'),
  warning: svg('<path d="M12 3.5 2.5 20h19Z"/><path d="M12 10v4.5M12 17.2v.1"/>'),
  doc: svg('<path d="M6.5 3h7.8L18.5 7.2V20a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v4.5h4.5M8.5 12h7M8.5 16h7"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'),
  circle: svg('<circle cx="12" cy="12" r="9"/>'),
  checkCircle: svg('<circle cx="12" cy="12" r="9"/><path d="m8 12.5 3 3 5-6"/>'),
  lock: svg('<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'),
};

let deps = null;
let rootEl = null;
let started = false;

// ---------------------------------------------------------------------------
// State (iOS SwapService)
// ---------------------------------------------------------------------------
let availability = "checking";    // ChangeNOW on this site: "checking" | "on" | "off" | "needs-key"
// A KaChat someone runs for themselves (localhost, Kaspa Quick Start) whose relay has no key of its
// own takes the ChangeNOW API key they paste here ("bring-your-own" from the relay probe). The key
// stays in this browser only and rides on the four swap calls to this KaChat's own relay, which
// passes it to ChangeNOW. A site other people open never asks for one (its relay answers "off").
let ownKeyMode = false;
const PASTED_KEY_STORAGE = "kachat-changenow-own-key-v1";
const PASTED_KEY_HEADER = "x-kachat-changenow-key"; // tools/relay-guard.mjs CHANGENOW_CLIENT_KEY_HEADER
const PASTED_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;
let pastedKeyError = "";
function pastedKey() {
  try { return String(localStorage.getItem(PASTED_KEY_STORAGE) || "").trim(); } catch { return ""; }
}
function savePastedKey(key) {
  try {
    if (key) localStorage.setItem(PASTED_KEY_STORAGE, key);
    else localStorage.removeItem(PASTED_KEY_STORAGE);
  } catch { /* storage blocked: the key then lasts as long as the page */ }
}
let history = [];
let agreements = { changenow: false };
let agreementChecked = false;      // the open agreement's checkbox
// Where the screen is (K SwapView Start + its path): the root page, then the steps after it.
// Roots: "home" (Buy Kaspa, Sell Kaspa, Buy/Sell History), "buy", "sell" (its address first, K
// 09c9e601), "history", and "swapOther": the Wallet's Swap (K 5d9bb760), ChangeNOW's order.
// Steps: { kind: "sellCoin" | "destination" | "form" | "deposit" | "complete", id? }.
let flowStart = "home";
let flowPath = [];
let toChattingStart = false;       // opened to fund the chatting address: bought Kaspa lands there
let payoutToChatting = false;      // the buy's Kaspa lands on the Chatting Address
let destinationChoosing = false;   // Choose an Address on the "where" step
let destinationEntries = null;     // that step's list of your addresses, once read
let coinListState = { query: "", expanded: new Set() };
let depositTimer = null;
// True = KAS is what you send. iOS default false: most people open Swap to acquire KAS.
let kasIsSendSide = false;
let otherCoin = USDC_POLYGON;
let amountText = "";               // "You Send"
let receiveAmountText = "";        // "You Get"
let editedSide = "send";           // which card was typed last; the other is the quote's figure
let payoutAddressText = "";
let payoutExtraIdText = "";        // the payout's tag, for a coin that takes one (XRP)
let toAddressOverrideIndex = null;
let toAddress = "";
const IDLE_ESTIMATE = Object.freeze({ status: "idle", fromAmount: null, toAmount: null, errorMessage: null, rateText: null });
let estimateState = IDLE_ESTIMATE;
// The exchange ChangeNOW created, with the coins it was made for: { transaction, fromCoin, toCoin }.
let createState = { status: "idle", result: null, errorMessage: null };
let estimateTimer = null;
let estimateToken = 0;
// The address a Kaspa sale goes from: { label, address, spendingIndex }, or null (the Chatting
// Address on Sell's step; on the Wallet's Swap, nothing picked yet).
let saleFrom = null;
// A sale's address, picked on Sell's first step, by ChangeNOW exchange id: "Send KAS from K" on its
// deposit screen sends from it (K 09c9e601 sellSourceBySwapId). In memory: a sale reopened after a
// reload asks for the address again. Cleared with the account (audit 2026-11-28 L7).
const sellSourceBySwapId = new Map();
// Sell's address step and the order's From list (K 09c9e601 SwapSellFromStep): the saved list at
// once, then the node's, reused for 20 s (audit 2026-11-28 L12). { owner, chatting, entries, spent, live, at, loading }
let sellFromState = null;
const SELL_FROM_REUSE_MS = 20_000;
// The ChangeNOW exchange the screen is creating (K 46bde0ad SwapService.changeNowSession, audit
// 2026-12-01-3 W1): a create still in flight when Buy/Sell closes,
// the account changes or a newer swap starts only files its exchange into Buy/Sell History. It never
// touches the next swap's state, amounts, picked address or steps.
let changeNowSession = null;
// Which Swap this is (K 5d9bb760 SwapMode): "other" (the Wallet's Swap, a coin on either side), or
// null (the Buy Kaspa with Crypto flow, a chat's funding card).
let swapMode = null;
// Buy/Sell History's Select (K 5d9bb760): no trash per row; Select picks swaps (or all) and
// deletes them together.
let historySelecting = false;
let historySelected = new Set();
// The From address's Kaspa, for "Available" and Max on a sale (K bbb15042): { key, at, kasSompi, maxSompi }
let saleBalances = { key: "", at: 0, kasSompi: null, maxSompi: null };
const SALE_BALANCE_STALE_MS = 30_000;

const client = createChangeNowClient({
  fetchImpl: (url, init) => {
    const key = ownKeyMode ? pastedKey() : "";
    return window.fetch(url, key ? { ...init, headers: { ...(init?.headers || {}), [PASTED_KEY_HEADER]: key } } : init);
  },
  urlFor: (url) => proxiedUrl(url),
});
const quoter = createSwapQuoter(client);

// ---------------------------------------------------------------------------
// Available and Max on a Kaspa sale (K bbb15042 readSaleMax)
// ---------------------------------------------------------------------------
/** Reads the From address's Kaspa when it changed or is stale; redraws once it lands. Another address
 *  never shows the last one's figures meanwhile (audit 2026-11-28 L2): the key holds it. */
function refreshSaleBalances({ force = false } = {}) {
  if (!kasIsSendSide || !deps?.saleBalance) return;
  const target = saleTarget();
  if (!target?.address) return;
  const key = `${account()}|${target.address}`;
  if (!force && saleBalances.key === key && Date.now() - saleBalances.at < SALE_BALANCE_STALE_MS) return;
  const keep = saleBalances.key === key ? saleBalances : { kasSompi: null, maxSompi: null };
  saleBalances = { key, at: Date.now(), kasSompi: keep.kasSompi, maxSompi: keep.maxSompi ?? null };
  const repaint = () => { if (kasIsSendSide && isOrderStep(currentStep())) renderFormLight(); };
  Promise.resolve().then(() => deps.saleBalance(target.address)).then(async (kasSompi) => {
    if (saleBalances.key !== key) return;
    saleBalances = { ...saleBalances, at: Date.now(), kasSompi: kasSompi ?? null };
    repaint();
    // a sale's Max: what one transaction can send from there after its fee (K readSaleMax)
    if (!asksSaleSource() || kasSompi == null) return;
    const maxSompi = kasSompi > 0n ? await Promise.resolve().then(() => deps.saleMax?.(target.address)).catch(() => null) : 0n;
    if (saleBalances.key !== key) return;
    saleBalances = { ...saleBalances, maxSompi: maxSompi ?? null };
    repaint();
  }).catch(() => {});
}
function currentSaleBalances() {
  const target = saleTarget();
  const key = target ? `${account()}|${target.address}` : "";
  return target && saleBalances.key === key ? saleBalances : { kasSompi: null, maxSompi: null };
}

function fromCoin() { return kasIsSendSide ? KAS : otherCoin; }
function toCoin() { return kasIsSendSide ? otherCoin : KAS; }
const esc = (value) => deps.escapeHtml(String(value ?? ""));
const account = () => String(deps?.account?.() || "").trim();

// ---------------------------------------------------------------------------
// Availability: the relay answers /nc-proxy/__swap with "on" when the server has a key.
// ---------------------------------------------------------------------------
function relayRoot() {
  let base = "/";
  try { base = import.meta.env.BASE_URL || "/"; } catch { base = "/"; }
  return `${base}nc-proxy/`;
}
let probing = null;
function probeAvailability() {
  if (probing) return probing;
  probing = (async () => {
    try {
      const response = await window.fetch(`${relayRoot()}__swap`, { cache: "no-store" });
      const body = (await response.text()).trim();
      ownKeyMode = response.ok && body === "bring-your-own";
      availability = response.ok && body === "on" ? "on" : ownKeyMode ? (pastedKey() ? "on" : "needs-key") : "off";
    } catch {
      availability = "off";
    }
    probing = null;
    render();
  })();
  return probing;
}
/** What a failed swap call says. On your own KaChat a refused key is named as such: the way out is
 *  "Use a different key" under the form. */
function swapErrorText(error, fallback, from = null) {
  // too small an amount, as a sentence with its minimum (K bbb15042: "Send at least 8.59 KAS.")
  if (from && error?.leastAmount) return `Send at least ${groupedFigure(formatQuotedAmount(error.leastAmount))} ${from.ticker === "kas" ? "KAS" : from.displayName}.`;
  if (ownKeyMode && (error?.status === 401 || error?.status === 403)) return "ChangeNOW didn't accept your API key. Use a different key below.";
  return error?.message || fallback;
}
/** A call came back "no key here": the screen says so instead of a failed quote. */
function noteUnavailable(error) {
  if (!error?.unavailable) return false;
  // On your own KaChat the relay had no usable key from this page: ask for it again.
  availability = ownKeyMode ? "needs-key" : "off";
  render();
  return true;
}

// ---------------------------------------------------------------------------
// Storage: the account's own (no account, nothing is read or kept).
// ---------------------------------------------------------------------------
function scoped(key) {
  return account() ? deps.accountScopedKey(key) : null;
}
function loadState() {
  const read = (key) => { const k = scoped(key); if (!k) return null; try { return localStorage.getItem(k); } catch { return null; } };
  agreements = { changenow: read(AGREEMENT_KEYS.changenow) === "1" };
  try { const legacy = scoped(LEGACY_AGREED_KEY); if (legacy) localStorage.removeItem(legacy); } catch { /* not stored */ }
  try { history = JSON.parse(read(HISTORY_KEY) || "[]") || []; } catch { history = []; }
  if (!Array.isArray(history)) history = [];
  history.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  renderHistoryCount();
}
function saveHistory() {
  history.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  renderHistoryCount();
  const key = scoped(HISTORY_KEY);
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(history)); } catch { /* storage full or blocked */ }
}
/** How many swaps Buy/Sell History holds, beside its Wallet card's chevron (K 5d9bb760
 *  SwapHistoryCountText, as Your Usernames shows its names): again on every change and account switch. */
function renderHistoryCount() {
  let el = null;
  try { el = document.querySelector("[data-wallet-swap-history-count]"); } catch { el = null; }
  if (el) el.textContent = account() ? String(history.length) : "";
}
/** Buy/Sell History's count, for the Wallet card. */
export function swapHistoryCount() {
  return history.length;
}
function acceptAgreement() {
  agreements = { ...agreements, changenow: true };
  const key = scoped(AGREEMENT_KEYS.changenow);
  if (key) { try { localStorage.setItem(key, "1"); } catch { /* storage blocked: asked again next time */ } }
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
/** iOS statusColor: finished green, failed/refunded red, everything in between orange. */
function statusClass(status) {
  if (status === "finished") return "ok";
  if (status === "failed" || status === "refunded") return "bad";
  return "warn";
}
/** iOS Text(date, style: .date): "October 22, 2026". */
function dateText(ms) {
  return new Date(Number(ms) || Date.now()).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}
function shortMiddle(text) {
  const value = String(text || "");
  return value.length > 20 ? `${value.slice(0, 12)}...${value.slice(-6)}` : value;
}

function coinIcon(coin) {
  if (coin.ticker === "kas") return `<img class="swap-coin-icon" src="${kaspaLogoUrl}" alt="" />`;
  const logo = COIN_LOGOS[coin.ticker];
  if (logo) return `<img class="swap-coin-icon round" src="${logo}" alt="" />`;
  return `<span class="swap-coin-icon text">${esc(coin.ticker.toUpperCase())}</span>`;
}

// ---------------------------------------------------------------------------
// Payout address (iOS refreshToAddress): a preview of the next legacy slot until the swap is real.
// ---------------------------------------------------------------------------
// The fresh slot as checked on chain, for the account and the slot the check started from:
// { key, index } (index null while it's being checked). The preview shows the one the payout takes,
// not merely the next one along (audit 2026-11-29 #4: revealNextSwapAddress skips used slots).
let freshPreview = null;
function refreshToAddress() {
  try {
    if (toAddressOverrideIndex != null) { toAddress = deps.spendingAddressAt(toAddressOverrideIndex) || ""; return; }
    const start = deps.nextFreshSpendingIndex();
    if (start == null) { toAddress = ""; return; }
    const key = `${account()}:${start}`;
    const index = freshPreview?.key === key && freshPreview.index != null ? freshPreview.index : start;
    toAddress = deps.spendingAddressAt(index) || "";
    checkFreshPreview(key);
  } catch { toAddress = ""; }
}
function checkFreshPreview(key) {
  if (!deps.checkedFreshSpendingIndex || freshPreview?.key === key) return;
  const mine = { key, index: null };
  freshPreview = mine;
  Promise.resolve().then(() => deps.checkedFreshSpendingIndex()).then((index) => {
    if (freshPreview !== mine) return;
    // none could be checked: asked again next time (the payout itself refuses meanwhile)
    if (index == null) { freshPreview = null; return; }
    mine.index = index;
    refreshToAddress();
    if (currentStep().kind === "destination" && !destinationChoosing) render();
  }).catch(() => { if (freshPreview === mine) freshPreview = null; });
}

/** Swap selling Kaspa (K bbb15042, owner 2026-12-04): From is picked on the order itself, one of K's
 *  addresses or another wallet, nothing to start with, so Swap goes straight on to the exchange. */
let saleFromAnotherWallet = false;
function asksSaleSource() { return swapMode === "other" && kasIsSendSide; }
function hasSaleSource() { return saleFromAnotherWallet || Boolean(saleFrom); }
/** `target` null: another wallet. */
function setSaleSource(target) {
  clearSwapFailure();
  saleFromAnotherWallet = !target;
  setSaleFrom(target);
  refreshSaleBalances({ force: true });
  rescheduleEstimate();
  render();
}
/** More typed than the From address can send. */
function saleShortNow() {
  if (!asksSaleSource() || saleFromAnotherWallet || !saleFrom) return false;
  const { kasSompi, maxSompi } = currentSaleBalances();
  return saleIsShort({ typedSompi: sompiFromUserText(cleanSwapAmount(amountText)), maxSompi, heldSompi: kasSompi });
}
/** The address a Kaspa sale goes from: the one picked, else on Sell's step the Chatting Address. */
function saleTarget() {
  if (saleFrom) return saleFrom;
  if (asksSaleSource()) return null;
  const chatting = account();
  return chatting ? { label: "Chatting Address", address: chatting, spendingIndex: null } : null;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function currentStep() {
  return flowPath.length ? flowPath[flowPath.length - 1] : { kind: flowStart };
}
/** The order page (You Pay / You Get): the "form" step, or Other Cryptos' first screen (K 5d9bb760
 *  SwapView(start: .swapOther) opens on the order). */
function isOrderStep(step) {
  return step?.kind === "form" || step?.kind === "swapOther";
}
function stepTitle(step) {
  switch (step.kind) {
    case "home": return "Buy/Sell";
    // the Wallet's Swap (K 5d9bb760): every one of its screens is titled Swap
    case "swapOther": return WALLET_SWAP_TEXT.title;
    case "buy": return "Buy Kaspa";
    case "destination": return swapMode === "other" ? WALLET_SWAP_TEXT.title : "Buy Kaspa";
    case "sell": case "sellCoin": return SELL_FROM_TEXT.sellTitle;
    case "history": return "Buy/Sell History";
    case "form":
      if (swapMode) return WALLET_SWAP_TEXT.title;
      return kasIsSendSide ? `Sell Kaspa for ${otherCoin.displayName}` : `Buy Kaspa with ${otherCoin.displayName}`;
    case "deposit": return "Send Payment";
    case "complete": return history.find((x) => x.id === step.id)?.toTicker === "kas" ? "Purchase Complete" : "Sale Complete";
    default: return "Buy/Sell";
  }
}
/** The step's page: back goes one step up (a deposit and a completion have none: Done). */
let renderedStepKey = "";
function render() {
  if (!rootEl || !deps) return;
  const step = currentStep();
  // a step that shows (again) starts without an earlier attempt's failure (K 46bde0ad onAppear
  // clearSwapFailure, M1); a failure made on the step on screen stays until something changes
  const stepKey = `${flowStart}:${flowPath.length}:${step.kind}`;
  if (stepKey !== renderedStepKey) { renderedStepKey = stepKey; clearSwapFailure(); }
  const finished = step.kind === "deposit" || step.kind === "complete";
  // Done at the top right on the Wallet's Swap and on Buy/Sell History, whose Select is at the top
  // left (K 5d9bb760); their first screens have no back arrow: Done is the way out
  const doneOnRoot = flowPath.length === 0 && ["swapOther", "history"].includes(flowStart);
  const canBack = !finished && !doneOnRoot && (flowPath.length > 0 || flowStart !== "home");
  const selectButton = doneOnRoot && flowStart === "history" && history.length
    ? `<button type="button" class="swap-link strong swap-flow-select" data-swap-history-select>${historySelecting ? "Cancel" : "Select"}</button>`
    : "";
  const header = `<div class="kaposts-header swap-flow-header">
      ${canBack ? `<button type="button" class="swap-flow-back" data-swap-back aria-label="Back">${svg('<path d="M15 5 8 12l7 7"/>')}</button>` : ""}
      ${selectButton}
      <h1 class="kaposts-title${isOrderStep(step) ? " swap-form-title" : ""}">${esc(stepTitle(step))}</h1>
      ${(finished && step.kind === "deposit") || doneOnRoot ? `<button type="button" class="swap-link strong swap-flow-done" data-swap-done>Done</button>` : ""}
    </div>`;
  const overlay = isOrderStep(step) && !agreements.changenow ? renderAgreement() : "";
  const fade = cycleChanged("page:swap", `${flowStart}:${flowPath.length}:${step.kind}`) ? " cycle-fade" : "";
  rootEl.innerHTML = `<div class="swap-root">${header}<div class="swap-page${fade}">${renderStep(step)}</div>${overlay}</div>`;
  paintSwapQrs(rootEl);
  if (step.kind === "destination") mountDestinationList(rootEl);
  syncDepositPolling(step);
}
/// Deposit QRs already drawn, by their text (K 01f71184 swapQRCache, smoothness audit L6): the
/// deposit page is drawn again with every 10 s status poll, and each draw made the QR afresh, so it
/// blinked blank until the new one was ready. Made once, then copied in.
const swapQrCache = new Map();
function paintSwapQrs(root) {
  root.querySelectorAll("[data-swap-qr]").forEach((qr) => {
    const text = qr.dataset.swapQr;
    if (!text) return;
    const cached = swapQrCache.get(text);
    if (cached) {
      try {
        qr.width = cached.width;
        qr.height = cached.height;
        if (cached.style.width) qr.style.width = cached.style.width;
        if (cached.style.height) qr.style.height = cached.style.height;
        qr.getContext("2d")?.drawImage(cached, 0, 0);
        return;
      } catch { /* drawn afresh below */ }
    }
    deps.engine.drawQrFor(qr, text, { dark: "#06110f", light: "#ffffff" }).then(() => {
      try {
        const copy = document.createElement("canvas");
        copy.width = qr.width;
        copy.height = qr.height;
        copy.style.width = qr.style.width;
        copy.style.height = qr.style.height;
        copy.getContext("2d")?.drawImage(qr, 0, 0);
        if (swapQrCache.size >= 20) swapQrCache.delete(swapQrCache.keys().next().value);
        swapQrCache.set(text, copy);
      } catch { /* drawn again next time */ }
    }).catch(() => {});
  });
}
function renderStep(step) {
  switch (step.kind) {
    case "home": return renderHome();
    case "buy": return renderCoinChoice("What do you want to pay with?");
    // the address first, then what for (K 09c9e601, owner 2026-11-28)
    case "sell": return renderSellFrom();
    case "sellCoin": return renderCoinChoice(SELL_FROM_TEXT.sellCoinQuestion);
    // the Wallet's Swap (K 5d9bb760): ChangeNOW's order, with a sale's From on it
    case "swapOther": return renderSwapPage();
    case "history": return renderHistory();
    case "destination": return renderDestination();
    case "form": return renderSwapPage();
    case "deposit": return renderDeposit(step.id);
    case "complete": return renderComplete(step.id);
    default: return "";
  }
}

/** Buy/Sell's own first page: Buy Kaspa, Sell Kaspa and Buy/Sell History. */
function renderHome() {
  const row = (attr, title, subtitle, icon) => `<button type="button" class="profile-card swap-home-row" ${attr}>
      <span class="swap-home-icon" aria-hidden="true">${icon}</span>
      <span class="swap-home-copy"><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></span>
      ${ICONS.chevronRight}
    </button>`;
  return `<div class="swap-home">
    ${row('data-swap-start="buy"', "Buy Kaspa", "Pay with another coin, like Bitcoin or USDT.", svg('<path d="M12 5v14M5 12h14"/>'))}
    ${row('data-swap-start="sell"', "Sell Kaspa", "Get another coin for your Kaspa.", svg('<path d="M5 12h14"/>'))}
    ${row('data-swap-start="history"', "Buy/Sell History", "Your orders and where each one is.", svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'))}
  </div>`;
}


/** What to pay with (Buy) or what to get (Sell), K SwapCoinChoiceList: USD Coin and Tether folded by
 *  network, then the rest; search, since the list is long. */
function coinChoiceRows() {
  const query = String(coinListState.query || "").trim().toLowerCase();
  const every = [...PINNED_GROUP_TICKERS.flatMap((t) => CURATED_COINS.filter((c) => c.ticker === t)),
    ...CURATED_COINS.filter((c) => !GROUPED_TICKERS[c.ticker])];
  if (query) {
    return every.filter((c) => c.displayName.toLowerCase().includes(query) || c.ticker.toLowerCase().includes(query))
      .map((coin) => ({ kind: "coin", coin }));
  }
  const rows = [];
  const seen = new Set();
  for (const coin of every) {
    const siblings = every.filter((c) => c.ticker === coin.ticker);
    if (GROUPED_TICKERS[coin.ticker] && siblings.length > 1) {
      if (seen.has(coin.ticker)) continue;
      seen.add(coin.ticker);
      rows.push({ kind: "group", ticker: coin.ticker, count: siblings.length, coin });
      if (coinListState.expanded.has(coin.ticker)) for (const c of siblings) rows.push({ kind: "network", coin: c });
    } else rows.push({ kind: "coin", coin });
  }
  return rows;
}
function coinSymbol(coin) { return coin.ticker.toUpperCase(); }
function renderCoinChoiceList() {
  return coinChoiceRows().map((row) => {
    if (row.kind === "group") {
      const open = coinListState.expanded.has(row.ticker);
      return `<button type="button" class="profile-card swap-choice-row" data-swap-choice-group="${esc(row.ticker)}" aria-expanded="${open}">
          ${coinIcon(row.coin)}<span class="swap-choice-copy"><strong>${esc(GROUPED_TICKERS[row.ticker])}</strong><small>${esc(`${row.ticker.toUpperCase()} on ${row.count} networks`)}</small></span>
          <span class="swap-picker-chevron${open ? " open" : ""}">${ICONS.chevronDown}</span>
        </button>`;
    }
    const coin = row.coin;
    return `<button type="button" class="profile-card swap-choice-row${row.kind === "network" ? " indented" : ""}" data-swap-choice="${esc(`${coin.ticker}:${coin.network}`)}">
        ${coinIcon(coin)}<span class="swap-choice-copy"><strong>${esc(coin.displayName)}</strong><small>${esc(coinSymbol(coin))}</small></span>
        ${ICONS.chevronRight}
      </button>`;
  }).join("");
}
function renderCoinChoice(question) {
  return `<div class="swap-choice">
    <h2 class="swap-step-question">${esc(question)}</h2>
    <input class="field-input swap-search" type="search" data-swap-choice-search placeholder="Search coins" value="${esc(coinListState.query)}" autocomplete="off" />
    <div class="swap-choice-list" data-swap-choice-list>${renderCoinChoiceList()}</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Sell's first step and the order's From list (K 09c9e601 SwapSellFromStep, K bbb15042): which
// address the Kaspa goes from: every address holding Kaspa, the Chatting Address and quantum ones
// too. The saved balances show at once, the node's replace them.
// ---------------------------------------------------------------------------
function applySellFromEntries(st, loaded) {
  if (!loaded) return;
  st.chatting = loaded.chatting || st.chatting;
  st.entries = Array.isArray(loaded.spending) ? loaded.spending : st.entries;
  // which funded quantum addresses had their key revealed, worked out once per list (L12)
  const spent = new Set();
  for (const e of st.entries) {
    if (!e?.address || BigInt(e.balanceSompi || 0) <= 0n) continue;
    try { if (deps.addressChoices?.quantumSpent?.(e.address)) spent.add(e.address); } catch { /* not spent */ }
  }
  st.spent = spent;
}
function sellFromData() {
  const owner = account();
  let st = sellFromState;
  if (!st || st.owner !== owner) {
    st = { owner, chatting: null, entries: [], spent: new Set(), live: false, at: 0, loading: false };
    sellFromState = st;
    let saved = null;
    try { saved = deps.addressChoices?.saved?.() || null; } catch { saved = null; }
    applySellFromEntries(st, saved);
    // the Chatting Address is always there, its balance once known
    if (!st.chatting && owner) st.chatting = { address: owner, balanceSompi: 0n };
  }
  if (!st.loading && (!st.live || Date.now() - st.at > SELL_FROM_REUSE_MS)) loadSellFromLive(st);
  return st;
}
async function loadSellFromLive(st) {
  st.loading = true;
  const onStep = () => sellFromState === st && SELL_FROM_STEPS.has(currentStep().kind);
  const onSheet = () => sellFromState === st && isSheetOpen("sale-source");
  let loaded = null;
  try { loaded = await deps.addressChoices?.live?.(); } catch { loaded = null; }
  if (sellFromState !== st) return;
  applySellFromEntries(st, loaded);
  st.loading = false;
  st.live = true;
  st.at = Date.now();
  if (onStep()) render();
  if (onSheet()) renderSaleSourceSheet();
}
function sellFromRows() {
  const st = sellFromData();
  const choices = sellFromChoices({
    chatting: st.chatting, entries: st.entries,
    quantumSpent: (address) => st.spent.has(address),
  });
  return { st, choices };
}
/** The address picked, the Chatting Address too once picked. */
function setSaleFrom(target) {
  saleFrom = !target ? null : { label: target.label, address: target.address, spendingIndex: target.spendingIndex ?? null };
}
/** Sell's address step. */
const SELL_FROM_STEPS = new Set(["sell"]);
function renderSellFrom() {
  const { st, choices } = sellFromRows();
  // nothing picked yet, or a pick no longer listed: the first address holding Kaspa (K pickDefaultIfNeeded)
  const pick = defaultSellPick({ target: saleTarget(), choices });
  if (pick) setSaleFrom(pick);
  const current = saleTarget()?.address;
  const canContinue = hasValidSellPick({ target: saleTarget(), choices });
  const rows = choices.map((c, i) => {
    const on = c.target.address === current;
    const short = c.target.address.length > 20 ? `${c.target.address.slice(0, 10)}...${c.target.address.slice(-6)}` : c.target.address;
    const tag = c.quantum ? ownAddressQuantumTagHtml({ quantum: true, spent: c.quantum === "revealedWithFunds", funded: true }) : "";
    return `<button type="button" class="profile-card swap-dest-row swap-sell-from-row${on ? " picked" : ""}" data-swap-sell-from="${i}" aria-pressed="${on}">
      <span class="swap-sell-from-main">
        <span class="swap-kusdt-from-mark${on ? " on" : ""}">${on ? ICONS.checkCircle : ICONS.circle}</span>
        <span class="swap-address-copy"><strong>${esc(c.target.label)}</strong>${tag}<small class="mono">${esc(short)}</small></span>
        <span class="swap-sell-from-balances"><strong class="${c.kasSompi > 0n ? "" : "empty"}">${esc(kasAmountLabel(c.kasSompi))}</strong></span>
      </span>
    </button>`;
  }).join("");
  return `<div class="swap-dest swap-sell-from">
    <h2 class="swap-step-question">${esc(SELL_FROM_TEXT.sellQuestion)}</h2>
    <p class="swap-step-note">${esc(SELL_FROM_TEXT.sellNote)}</p>
    ${rows}
    ${st.loading ? `<div class="swap-checking"><span class="kaposts-spinner" aria-hidden="true"></span></div>` : ""}
    <button type="button" class="primary-button swap-continue" data-swap-sell-continue ${canContinue ? "" : "disabled"}>${esc(SELL_FROM_TEXT.continue)}</button>
  </div>`;
}
/** The order's From row, under the Kaspa being paid: the address picked, or another wallet. A click picks. */
function saleSourceRowHtml(busy) {
  const value = saleFromAnotherWallet ? `<strong>${esc(SELL_FROM_TEXT.anotherWallet)}</strong>`
    : saleFrom ? `<strong>${esc(saleFrom.label)}</strong><small class="mono">${esc(`${saleFrom.address.slice(0, 10)}...${saleFrom.address.slice(-6)}`)}</small>`
      : `<strong class="pick">${esc(SELL_FROM_TEXT.choose)}</strong>`;
  return `<button type="button" class="swap-sale-from" data-swap-sale-from${busy ? " disabled" : ""}><span>${esc(SELL_FROM_TEXT.from)}</span><span class="swap-sale-from-value">${value}</span>${ICONS.chevronDown}</button>`;
}
/** What From means for this sale: the address can't cover it, or where a refund goes when the Kaspa comes from
 *  outside K. */
function saleSourceNoteHtml() {
  if (saleShortNow()) {
    const { kasSompi, maxSompi } = currentSaleBalances();
    return `<p class="swap-max-note swap-shortfall">${esc(saleMostText(saleFrom.label, maxSompi ?? kasSompi ?? 0n))}</p>`;
  }
  return saleFromAnotherWallet ? `<p class="swap-max-note">${esc(SELL_FROM_TEXT.anotherWalletNote)}</p>` : "";
}
/** From's list (K SwapSaleSourceSheet): Another Wallet, then every one of K's addresses holding Kaspa, quantum ones
 *  too. */
function renderSaleSourceSheet() {
  const { st, choices } = sellFromRows();
  const held = choices.filter((c) => c.kasSompi > 0n);
  const mark = (on) => `<span class="swap-kusdt-from-mark${on ? " on" : ""}">${on ? ICONS.checkCircle : ICONS.circle}</span>`;
  sheetState["sale-source"] = { targets: held.map((c) => c.target) };
  openSheet("sale-source", `${sheetHeader(SELL_FROM_TEXT.from)}
    <h2 class="swap-step-question">${esc(SELL_FROM_TEXT.sellQuestion)}</h2>
    <div class="swap-dest swap-sell-from">
      <button type="button" class="profile-card swap-dest-row${saleFromAnotherWallet ? " picked" : ""}" data-swap-sale-pick="other">${mark(saleFromAnotherWallet)}<span class="swap-address-copy"><strong>${esc(SELL_FROM_TEXT.anotherWallet)}</strong><small>${esc(SELL_FROM_TEXT.anotherWalletHint)}</small></span></button>
      ${held.map((c, i) => `<button type="button" class="profile-card swap-dest-row swap-sell-from-row${c.target.address === saleFrom?.address ? " picked" : ""}" data-swap-sale-pick="${i}"><span class="swap-sell-from-main">${mark(c.target.address === saleFrom?.address)}<span class="swap-address-copy"><strong>${esc(c.target.label)}</strong>${c.quantum ? ownAddressQuantumTagHtml({ quantum: true, spent: c.quantum === "revealedWithFunds", funded: true }) : ""}<small class="mono">${esc(shortMiddle(c.target.address))}</small></span><span class="swap-sell-from-balances"><strong>${esc(kasAmountLabel(c.kasSompi))}</strong></span></span></button>`).join("")}
      ${st.loading ? `<div class="swap-checking"><span class="kaposts-spinner" aria-hidden="true"></span></div>` : ""}
    </div>`, "swap-sheet-tall");
}
/** The rows the open step shows, for a click (the same list it was drawn from). */
function sellFromChoiceAt(index) {
  if (!SELL_FROM_STEPS.has(currentStep().kind)) return null;
  return sellFromRows().choices[index] || null;
}

/** Buying: "Where should your Kaspa land?" (K SwapDestinationStep): a fresh address (the default:
 *  the purchase stays apart from your username and chats) or one of yours, the Chatting Address too. */
function renderDestination() {
  // The pick as it will be paid (K 46bde0ad, audit 2026-12-01-2 L4): an address chosen before (the
  // Chatting Address too) is Choose an Address with it picked, never Fresh Address shown while the
  // swap pays another
  if (payoutToChatting || toAddressOverrideIndex != null) destinationChoosing = true;
  const picked = destinationPickedAddress();
  const canContinue = !destinationChoosing || Boolean(picked);
  // Swap > Other Cryptos: its button is Swap, making the exchange (K 5d9bb760 executes:)
  const executes = swapMode === "other";
  const busy = executes && createState.status === "creating";
  let body;
  if (destinationChoosing) {
    // K OwnAddressList, as every send's Choose an Address: every address with a balance from the
    // moment it opens (the saved list first, K 09c9e601), mounted once the page is drawn
    if (deps.mountOwnAddressList) {
      body = `<div class="sk-source-list ss-address-list swap-dest-list" data-swap-dest-list role="listbox" aria-label="Your addresses"></div>`;
    } else {
      if (!destinationEntries) loadDestinationEntries();
      const chatting = account();
      const rows = [];
      if (chatting) rows.push(`<button type="button" class="profile-card swap-dest-row${payoutToChatting ? " picked" : ""}" data-swap-dest-chatting>
          <span class="swap-kusdt-from-mark${payoutToChatting ? " on" : ""}">${payoutToChatting ? ICONS.checkCircle : ICONS.circle}</span>
          <span class="swap-address-copy"><strong>Chatting Address</strong><small class="mono">${esc(shortMiddle(chatting))}</small></span>
        </button>`);
      for (const e of destinationEntries || []) {
        const on = !payoutToChatting && toAddressOverrideIndex === e.index;
        rows.push(`<button type="button" class="profile-card swap-dest-row${on ? " picked" : ""}" data-swap-dest-index="${e.index}">
          <span class="swap-kusdt-from-mark${on ? " on" : ""}">${on ? ICONS.checkCircle : ICONS.circle}</span>
          <span class="swap-address-copy"><strong>${esc(e.label)} <b class="${e.used ? "used" : "unused"}">${e.used ? "Used" : "Unused"}</b></strong><small class="mono">${esc(e.shortAddress)}</small><small>${esc(formatQuotedAmount(e.kas))} KAS</small></span>
        </button>`);
      }
      body = destinationEntries ? rows.join("") : `${rows.join("")}<div class="swap-checking"><span class="kaposts-spinner" aria-hidden="true"></span></div>`;
    }
  } else {
    body = `<div class="profile-card swap-dest-fresh">
        <p>A new address that has never been used, so this purchase stays apart from your username and chats.</p>
        ${toAddress ? `<code>${esc(toAddress)}</code>` : ""}
      </div>`;
  }
  // where it lands stays as asked while the exchange is being made (K 46bde0ad, L8)
  return `<div class="swap-dest${busy ? " busy" : ""}">
    <h2 class="swap-step-question">Where should your Kaspa land?</h2>
    <div class="swap-dest-pills">
      <button type="button" class="swap-pill${destinationChoosing ? "" : " selected"}" data-swap-dest-fresh${busy ? " disabled" : ""}>Fresh Address</button>
      <button type="button" class="swap-pill${destinationChoosing ? " selected" : ""}" data-swap-dest-choose${busy ? " disabled" : ""}>Choose an Address</button>
    </div>
    ${body}
    ${executes ? swapFailureNoteHtml() : ""}
    <button type="button" class="primary-button swap-continue" data-swap-continue ${canContinue && !busy ? "" : "disabled"}>${busy ? `<span class="kaposts-spinner small" aria-hidden="true"></span>` : (executes ? WALLET_SWAP_TEXT.title : "Continue")}</button>
  </div>`;
}
/** The address picked under Choose an Address on the "where" step, or null. */
function destinationPickedAddress() {
  if (!destinationChoosing) return null;
  if (payoutToChatting) return account() || null;
  return toAddressOverrideIndex != null ? (toAddress || null) : null;
}
/** Choose an Address' list on the "where" step: mounted after each draw; a pick moves the check and
 *  wakes Continue without drawing the page again. */
function mountDestinationList(root) {
  const list = root?.querySelector?.("[data-swap-dest-list]");
  if (!list || !deps.mountOwnAddressList) return;
  const control = deps.mountOwnAddressList(list, {
    selectedAddress: destinationPickedAddress(),
    onPick: (source) => {
      // the exchange being made pays the address it was asked with (K 46bde0ad, L8)
      if (swapMode === "other" && createState.status === "creating") {
        control?.setSelected?.(destinationPickedAddress());
        return;
      }
      clearSwapFailure();
      if (source?.kind === "chatting") {
        payoutToChatting = true;
        toAddressOverrideIndex = null;
      } else if (source?.kind === "spending" && Number.isInteger(source.index)) {
        payoutToChatting = false;
        toAddressOverrideIndex = source.index;
        refreshToAddress();
      } else return;
      control?.setSelected?.(destinationPickedAddress());
      const go = root.querySelector("[data-swap-continue]");
      if (go) go.disabled = !destinationPickedAddress();
    },
  });
}
async function loadDestinationEntries() {
  const marker = {};
  loadDestinationEntries.marker = marker;
  const entries = await deps.listSpendingAddresses().catch(() => []);
  if (loadDestinationEntries.marker !== marker) return;
  destinationEntries = entries.filter((e) => !e.hidden);
  if (currentStep().kind === "destination") render();
}

/** A ChangeNOW order's deposit (K SwapDepositScreen): what to send and where, the status from
 *  Waiting for payment on, the transaction ID. Drawn from the exchange made, never the coins picked
 *  now (K audit 2026-11-24 #2). */
function depositStatus(swap, to) {
  const status = String(swap.status || "").toLowerCase();
  const problem = ["failed", "refunded", "expired", "verifying"].includes(status);
  const lines = {
    confirming: ["Payment received", "Waiting for it to confirm."],
    exchanging: ["Exchanging", "ChangeNOW is converting your coins."],
    sending: [`Sending your ${to.displayName}`, "Almost done."],
    failed: [swapStatusName(status), "ChangeNOW couldn't finish this order. Check it on ChangeNOW."],
    refunded: [swapStatusName(status), "ChangeNOW sent the coins back."],
    expired: [swapStatusName(status), "Nothing arrived in time. Start a new order."],
    verifying: [swapStatusName(status), "ChangeNOW is checking this order."],
  };
  const [title, detail] = lines[status] || ["Waiting for payment", "Send the amount above. This screen updates by itself."];
  return `<div class="profile-card swap-deposit-status${problem ? " problem" : ""}">
      ${problem ? `<span class="swap-deposit-warn">${ICONS.warning}</span>` : `<span class="kaposts-spinner small" aria-hidden="true"></span>`}
      <span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span>
    </div>`;
}
function coinOf(ticker, network) {
  if (ticker === "kas") return KAS;
  return coinByKey(`${ticker}:${network}`) || { ticker, network, displayName: String(ticker || "").toUpperCase() };
}
function groupedFigure(text) {
  const raw = String(text ?? "");
  const [whole, frac] = raw.split(".");
  if (!/^\d+$/.test(whole || "")) return raw;
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac != null ? `.${frac}` : ""}`;
}
function renderDeposit(id) {
  const swap = history.find((x) => x.id === id);
  if (!swap) return `<div class="swap-checking"><span class="kaposts-spinner" aria-hidden="true"></span></div>`;
  const from = coinOf(swap.fromTicker, swap.fromNetwork);
  const to = coinOf(swap.toTicker, swap.toNetwork);
  const payin = String(swap.payinAddress || "");
  return `<div class="swap-deposit">
    <div class="swap-deposit-head">
      <h2>${esc(`Send ${groupedFigure(swap.fromAmount)} ${from.displayName}`)}</h2>
      <p>${esc(to.ticker === "kas" ? "to buy Kaspa" : `to sell it for ${to.displayName}`)}</p>
    </div>
    ${depositStatus(swap, to)}
    ${payin ? `<button type="button" class="swap-qr-button" data-swap-copy="${esc(payin)}" aria-label="Copy deposit address"><canvas class="swap-qr" data-swap-qr="${esc(payin)}" width="200" height="200"></canvas></button>` : ""}
    <div class="profile-card swap-deposit-card"><small>Deposit Address</small><code>${esc(payin)}</code>
      <button type="button" class="swap-copy-pill" data-swap-copy="${esc(payin)}">${ICONS.copy}<span>Copy Address</span></button></div>
    <div class="profile-card swap-deposit-card"><small>Amount to Send</small><strong class="swap-deposit-amount">${esc(`${groupedFigure(swap.fromAmount)} ${from.displayName}`)}</strong>
      <button type="button" class="swap-copy-pill" data-swap-copy-amount="${esc(swap.fromAmount)}">${ICONS.copy}<span>Copy Amount</span></button></div>
    ${swap.payinExtraId ? depositTagBox(swap.payinExtraId) : ""}
    ${from.ticker === "kas" ? depositSendKasHtml(swap) : ""}
    <div class="profile-card swap-deposit-card"><small>Transaction ID</small><code>${esc(swap.id)}</code>
      <span class="swap-deposit-id-actions">
        <button type="button" class="swap-copy-pill" data-swap-copy-id="${esc(swap.id)}">${ICONS.copy}<span>Copy ID</span></button>
        <a class="swap-link strong" href="https://changenow.io/exchange/txs/${encodeURIComponent(swap.id)}" target="_blank" rel="noopener noreferrer">View on ChangeNOW</a>
      </span></div>
    ${swap.toAmount ? `<p class="swap-step-note centered">${esc(`You get about ${groupedFigure(swap.toAmount)} ${to.displayName}, sent to ${shortMiddle(swap.payoutAddress)}.`)}</p>` : ""}
  </div>`;
}
/** "Send KAS from K", only while the order waits for its deposit and K hasn't sent it; once sent,
 *  the transaction instead (K d88891ea M1: the deposit could be paid twice before ChangeNOW saw it). */
function depositSendKasHtml(swap) {
  // sent, but the network never answered (audit 2026-11-29 #2): its status to check, never the button
  if (swap.kasSendUnconfirmed) {
    const id = String(swap.kasSendTxId || "");
    return `<div class="profile-card swap-deposit-card swap-deposit-pending"><small>${esc(SWAP_TEXT.kasSendPendingTitle)}</small>
      ${id ? `<code>${esc(id)}</code>
      <button type="button" class="swap-copy-pill" data-swap-copy-txid="${esc(id)}">${ICONS.copy}<span>Copy</span></button>` : ""}
      <p class="swap-step-note">${esc(SWAP_TEXT.kasSendPendingNote)}</p>
      <button type="button" class="secondary-button" data-swap-refresh="${esc(swap.id)}">Check Status</button></div>`;
  }
  if (swap.kasSendTxId) {
    return `<div class="profile-card swap-deposit-card"><small>Sent from K</small><code>${esc(swap.kasSendTxId)}</code>
      <button type="button" class="swap-copy-pill" data-swap-copy-txid="${esc(swap.kasSendTxId)}">${ICONS.copy}<span>Copy</span></button></div>`;
  }
  if (!canSendDepositFromK(swap)) return "";
  return `<button type="button" class="primary-button swap-send-kas" data-swap-send-kas="${esc(swap.id)}">Send KAS from K</button>`;
}
/** Kaspa sold from one of K's addresses, not paid yet (K canSendFromK): a sale paid from another wallet has no send
 *  here at all, nor one reopened after K was closed. */
function canSendDepositFromK(swap) {
  return Boolean(swap) && swap.fromTicker === "kas" && !swap.kasSendTxId && !swap.kasSendUnconfirmed && sellSourceBySwapId.has(swap.id)
    && ["new", "waiting"].includes(String(swap.status || "new").toLowerCase()) && sompiFromUserText(String(swap.fromAmount || "")) != null;
}
/** The deposit's Review, on its own: address, amount and From were all settled on the order. */
function sendDepositFromK(id) {
  const swap = history.find((x) => x.id === id);
  // one already sent from K (or maybe sent) is never sent again from here (audit 2026-11-29 #2)
  if (!canSendDepositFromK(swap)) return;
  const note = (what) => {
    const now = history.find((x) => x.id === swap.id);
    if (!recordDepositSend(now, what)) return;
    saveHistory();
    render();
  };
  deps.sendKasTo?.({
    address: swap.payinAddress, amountText: swap.fromAmount,
    // from the address the sale was picked on, locked (K 09c9e601 sellSourceBySwapId)
    source: sellSendSource(sellSourceBySwapId.get(swap.id)),
    // the send is recorded on the swap the moment the node takes it: the button gives way to
    // it (K d88891ea M1), even before the sheet closes (audit 2026-11-29 #2)
    onSubmitted: (txid) => note({ txid }),
    // the network never answered: kept as pending, its status to check, not sent again
    onOutcomeUnknown: (txid) => note({ txid, unconfirmed: true }),
    onClosed: ({ sent, txid } = {}) => { if (sent) note({ txid }); },
  });
}
/** A swap that has ended, one way or another: nothing more to ask ChangeNOW (K d88891ea L18). */
const SWAP_END_STATES = new Set(["finished", "failed", "refunded", "expired"]);
/** Checks ChangeNOW every 10 s while the deposit screen shows; a finished order becomes Complete,
 *  and any other end stops the checks. */
function syncDepositPolling(step) {
  const wanted = step.kind === "deposit" && started && !document.hidden && Boolean(rootEl?.isConnected) && isScreenShown();
  if (!wanted) { if (depositTimer) { window.clearTimeout(depositTimer); depositTimer = null; } return; }
  if (depositTimer) return;
  const id = step.id;
  if (SWAP_END_STATES.has(String(history.find((x) => x.id === id)?.status || "").toLowerCase())) return;
  depositTimer = window.setTimeout(async () => {
    depositTimer = null;
    const status = await refreshSwapStatus(id);
    const now = currentStep();
    if (now.kind !== "deposit" || now.id !== id) return;
    if (String(status || "").toLowerCase() === "finished") flowPath[flowPath.length - 1] = { kind: "complete", id };
    render();
  }, 10_000);
}
function isScreenShown() {
  const screen = rootEl?.closest?.("[data-app-tab-screen]");
  return !screen || !screen.hidden;
}
function renderComplete(id) {
  const swap = history.find((x) => x.id === id);
  const from = swap ? coinOf(swap.fromTicker, swap.fromNetwork) : null;
  const to = swap ? coinOf(swap.toTicker, swap.toNetwork) : null;
  return `<div class="swap-finish">
    <span class="swap-finish-mark" aria-hidden="true">${ICONS.checkCircle}</span>
    <h2>${esc(swap?.toTicker === "kas" ? "Purchase Complete" : "Sale Complete")}</h2>
    ${swap ? `<p>${esc(`You paid ${groupedFigure(swap.fromAmount)} ${from.displayName}`)}${swap.toAmount ? `<br>${esc(`You got about ${groupedFigure(swap.toAmount)} ${to.displayName}`)}` : ""}</p>` : ""}
    ${swap ? (() => {
      // what a portfolio holds now, not what was once added (K 5d9bb760 swapKeysInPortfolios)
      const held = swapHeldInPortfolio(swap.id);
      return `<button type="button" class="primary-button swap-finish-button" data-swap-add-portfolio="${esc(swap.id)}" ${held ? "disabled" : ""}>${esc(held ? SWAP_PORTFOLIO_TEXT.added : SWAP_PORTFOLIO_TEXT.title)}</button>`;
    })() : ""}
    <button type="button" class="secondary-button swap-finish-button" data-swap-done>Done</button>
  </div>`;
}
/** The pair picked on the coin screen (K choosePair): Kaspa is always one side, so which side it's on
 *  sets the direction. Buying goes on to "where", selling straight to the order (its address was
 *  picked first, K 09c9e601). */
function choosePair(coin, kasSends) {
  preparePair(coin, kasSends);
  flowPath.push({ kind: kasSends ? "form" : "destination" });
  rescheduleEstimate();
  render();
}
/** The pair set up without moving on (K preparePair). */
function preparePair(coin, kasSends) {
  if (kasIsSendSide !== kasSends) flipDirection();
  setOtherCoin(coin);
  amountText = "";
  receiveAmountText = "";
  editedSide = "send";
  clearCreatedSwap();
  toAddressOverrideIndex = null;
  payoutToChatting = !kasSends && toChattingStart;
  destinationChoosing = payoutToChatting;
  destinationEntries = null;
  refreshToAddress();
}

/** ChangeNOW's agreement (K SwapAgreementsView, one card): its third party, its terms, one box. */
function renderAgreement() {
  const kind = "changenow";
  const a = AGREEMENTS.changenow;
  const termsUrl = CHANGENOW_TERMS_URL;
  const icon = `<span class="swap-agreement-icon" aria-hidden="true">${ICONS.swap}</span>`;
  return `<div class="swap-disclaimer-overlay">
    <div class="swap-disclaimer-card" role="dialog" aria-modal="true" aria-labelledby="swap-disclaimer-title" data-swap-agreement="${kind}">
      <strong id="swap-disclaimer-title">Before You Swap</strong>
      <p class="swap-disclaimer-lead">This swap uses a service K doesn't run. Read and agree before you continue.</p>
      <div class="swap-agreement-head">${icon}<span><strong>${esc(a.title)}</strong><small>${esc(a.subtitle)}</small></span></div>
      <p class="swap-disclaimer-text">${esc(a.text)}</p>
      <a class="swap-link strong swap-terms-link" href="${esc(termsUrl)}" target="_blank" rel="noopener noreferrer">${ICONS.doc}<span>${esc(a.termsTitle)}</span></a>
      <label class="swap-terms-check">
        <input type="checkbox" data-swap-terms ${agreementChecked ? "checked" : ""} />
        <span>${esc(a.checkbox)}</span>
      </label>
      <div class="swap-disclaimer-actions">
        <button type="button" class="linklike-button muted" data-swap-not-now>Not Now</button>
        <button type="button" class="linklike-button strong" data-swap-agree ${agreementChecked ? "" : "disabled"}>I Agree</button>
      </div>
    </div>
  </div>`;
}


function renderSwapPage() {
  if (availability === "on") return renderSwapForm();
  // ChangeNOW isn't reachable from this site. The Wallet's Swap picks its coin on the order itself
  // (K 5d9bb760): the picker for the other side
  const another = swapMode === "other"
    ? `data-swap-pick-side="${kasIsSendSide ? "get" : "pay"}"`
    : "data-swap-back";
  const other = `<div class="swap-unavailable-actions">
      <button type="button" class="swap-link strong" ${another}>Choose Another Coin</button>
    </div>`;
  if (availability === "needs-key") {
    return `<div class="hub-empty swap-unavailable swap-own-key">
      <span class="swap-unavailable-icon" aria-hidden="true">${ICONS.swap}</span>
      <h3>Add Your ChangeNOW API Key</h3>
      <p>This K runs on your own computer, so ChangeNOW swaps use your own ChangeNOW API key. Create a free ChangeNOW partner account, copy its API key and paste it here. It stays in this browser and goes only to ChangeNOW, through this K.</p>
      <input class="field-input swap-own-key-input" type="password" data-swap-own-key placeholder="ChangeNOW API key" autocomplete="off" autocapitalize="none" spellcheck="false" />
      ${pastedKeyError ? `<p class="field-error">${esc(pastedKeyError)}</p>` : ""}
      <button type="button" class="primary-button" data-swap-own-key-save>Save Key</button>
      <a class="swap-link" href="https://changenow.io/affiliate" target="_blank" rel="noopener noreferrer">Get a ChangeNOW API key</a>
      ${other}
    </div>`;
  }
  if (availability === "checking") return `<div class="swap-checking"><span class="kaposts-spinner" aria-hidden="true"></span></div>`;
  return `<div class="hub-empty swap-unavailable">
      <span class="swap-unavailable-icon" aria-hidden="true">${ICONS.swap}</span>
      <h3>${esc(SWAP_UNAVAILABLE_TITLE)}</h3>
      <p>This site is not connected to ChangeNOW at the moment, so ${esc(otherCoin.displayName)} can't be swapped. Please try again later.</p>
      <button type="button" class="secondary-button" data-swap-retry>Try Again</button>
      ${other}
    </div>`;
}

/** One amount card (iOS swapAmountCard). `quoting` marks the card whose figure is being fetched
 *  for the other card's input: a spinner where the number will land, not an empty field. */
function amountCard({ label, coin, value, field, quoting, editable = true, available = null, max = false, pickSide = null, extra = "", locked = false }) {
  // the coin was picked on its own step (K 824a30bb): no picker here; Swap > Other Cryptos picks
  // the coin on either side here (K 5d9bb760 onCoinTap)
  const badge = pickSide
    ? `<button type="button" class="swap-coin-badge pickable" data-swap-pick-side="${esc(pickSide)}" aria-label="${esc(`${coin.displayName}. ${sideCoinQuestion(pickSide)}`)}">${coinIcon(coin)}<span>${esc(coin.displayName)}</span>${ICONS.chevronDown}</button>`
    : `<span class="swap-coin-badge">${coinIcon(coin)}<span>${esc(coin.displayName)}</span></span>`;
  const input = quoting
    ? `<span class="swap-amount-quoting"><span class="kaposts-spinner small" aria-hidden="true"></span></span>`
    : `<input class="swap-amount-input" type="text" inputmode="decimal" autocomplete="transaction-amount" placeholder="0.00" aria-label="${esc(label)}" data-swap-field="${field}" value="${esc(value)}"${editable && !locked ? "" : " readonly tabindex=\"-1\""} />`;
  const head = available != null
    ? `<div class="swap-card-head"><p class="profile-card-label">${esc(label)}</p><span class="swap-available">Available: ${esc(available)}</span></div>`
    : `<p class="profile-card-label">${esc(label)}</p>`;
  const maxButton = max ? `<button type="button" class="swap-max" data-swap-max>Max</button>` : "";
  return `<div class="profile-card swap-card">${head}<div class="swap-card-row">${input}${maxButton}${badge}</div>${extra}</div>`;
}

function rateText() {
  if (estimateState.status === "success") {
    if (estimateState.rateText) return estimateState.rateText;
    return rateLine({
      fromAmount: estimateState.fromAmount,
      toAmount: estimateState.toAmount,
      fromLabel: kasIsSendSide ? "KAS" : otherCoin.displayName,
      toLabel: kasIsSendSide ? otherCoin.displayName : "KAS",
    });
  }
  if (estimateState.status === "failed") return estimateState.errorMessage || "Unavailable";
  return "N/A";
}

function renderSwapForm() {
  const busy = createState.status === "creating";
  const needsPayout = toCoin().ticker !== "kas";
  // a sale for another coin needs where that coin goes before anything moves on (K 46bde0ad
  // hasPayoutAddress, audit 2026-12-01-2 M1: the next step showed an empty "Receive … at")
  const hasPayout = !needsPayout || Boolean(payoutAddressText.trim());
  const asksFrom = asksSaleSource();
  const canSwap = estimateState.status === "success" && !busy && hasPayout && (!asksFrom || (hasSaleSource() && !saleShortNow()));
  const loading = estimateState.status === "loading";
  // the address a Kaspa sale goes from (K 09c9e601), its Kaspa beside "You Send", and Max (K bbb15042)
  const target = kasIsSendSide ? saleTarget() : null;
  let available = null;
  let canMax = false;
  if (kasIsSendSide) {
    // a sale is checked against the picked address's Kaspa (audit 2026-11-28 L5)
    refreshSaleBalances();
    if (asksFrom && saleFrom) {
      const { kasSompi, maxSompi } = currentSaleBalances();
      available = kasSompi == null ? null : `${kasTextFromSompi(kasSompi)} KAS`;
      canMax = maxSompi != null && maxSompi > 0n;
    }
  }
  // Sell's picked address can't cover it: said in red, not only when Send KAS from K fails (L5)
  // (the Wallet's Swap says it under its own From row)
  const shortfall = kasIsSendSide && swapMode !== "other" ? sellShortfallText({
    kasSends: true, kasSompi: currentSaleBalances().kasSompi,
    typedSompi: sompiFromUserText(cleanSwapAmount(amountText)), label: target?.label,
  }) : null;
  const other = swapMode === "other";
  // the Swap button: the Wallet's Swap into Kaspa asks where it lands next, so no spinner here
  const goLabel = busy && (!other || asksFrom) ? `<span class="kaposts-spinner small" aria-hidden="true"></span>`
    : swapMode ? esc(WALLET_SWAP_TEXT.title) : (kasIsSendSide ? "Sell Kaspa" : "Buy Kaspa");
  return `
    ${amountCard({ label: "You Pay", coin: fromCoin(), value: amountText, field: "send", quoting: editedSide === "get" && loading, available, max: canMax && !(asksFrom && busy), pickSide: other ? "pay" : null, extra: asksFrom ? saleSourceRowHtml(busy) : "", locked: asksFrom && busy })}
    ${asksFrom ? saleSourceNoteHtml() : shortfall ? `<p class="swap-max-note swap-shortfall">${esc(shortfall)}</p>` : ""}
    ${swapMode ? `<div class="swap-flip-row"><button type="button" class="swap-flip" data-swap-flip aria-label="Swap Direction">${ICONS.flip}</button></div>` : ""}
    ${amountCard({ label: "You Get", coin: toCoin(), value: receiveAmountText, field: "get", quoting: editedSide === "send" && loading, pickSide: other ? "get" : null, locked: asksFrom && busy })}
    ${needsPayout ? `<input class="field-input swap-payout-input" type="text" data-swap-payout placeholder="Receive ${esc(toCoin().displayName)} at" value="${esc(payoutAddressText)}" autocomplete="off" autocapitalize="none" spellcheck="false" />` : ""}
    ${needsPayout && needsMemo(toCoin()) ? `<div class="swap-payout-tag">
      <input class="field-input swap-payout-input" type="text" inputmode="numeric" data-swap-payout-tag placeholder="Destination tag (optional)" value="${esc(payoutExtraIdText)}" autocomplete="off" autocapitalize="none" spellcheck="false" />
      <small>${esc(SWAP_TEXT.tagHint)}</small>
    </div>` : ""}
    <div class="profile-card swap-rate-card"><small>Rate</small><span class="${estimateState.status === "failed" ? "bad" : ""}">${esc(rateText())}</span></div>
    ${other && !asksFrom ? "" : swapFailureNoteHtml()}
    <button type="button" class="primary-button swap-go-wide${canSwap ? "" : " disabled"}" data-swap-create ${canSwap ? "" : "disabled"}>${goLabel}</button>
    <a class="swap-powered" href="https://changenow.io/terms-of-use/changenow-terms" target="_blank" rel="noopener noreferrer">Powered by ChangeNOW</a>
    ${ownKeyMode ? `<button type="button" class="swap-link swap-own-key-change" data-swap-own-key-change>Using your own API key · Use a different key</button>` : ""}`;
}

/** ChangeNOW's deposit tag (XRP's destination tag), which the deposit must carry: shown large, with
 *  Copy and why it's required (K audit 2026-11-24 #1). */
function depositTagBox(tag) {
  return `<div class="swap-tag-box" role="note">
    <span class="swap-tag-head">${ICONS.warning}<strong>Destination Tag (Memo)</strong></span>
    <button type="button" class="swap-tag-value" data-swap-copy-tag="${esc(tag)}" aria-label="Copy destination tag">${esc(tag)}</button>
    <p>${esc(SWAP_TEXT.tagRequired)}</p>
    <button type="button" class="swap-link strong swap-tag-copy" data-swap-copy-tag="${esc(tag)}">${ICONS.copy}<span>Copy Destination Tag</span></button>
  </div>`;
}

/** "25 USDT → 1,250.5 KAS": both amounts trimmed and grouped, never eight places of zeros (K
 *  46bde0ad swapAmountText, audit 2026-12-01-2 L39). */
function historyLine(swap) {
  return `${esc(swapAmountText(swap.fromAmount))} ${esc(displayTicker(swap.fromTicker))} → ${esc(swapAmountText(swap.toAmount))} ${esc(displayTicker(swap.toTicker))}`;
}
/** Which service ran it (K b49a021d): past kUSDT swaps went through Trestly's pool on Kaspa (until Trestly
 *  closed, K cf8b57dd). */
function providerName(swap) { return swap.provider === "trestly" ? "Trestly" : "ChangeNOW"; }


/** Whether the network accepted a transaction: true, false (not known to the REST API) or null (no
 *  answer). A past kUSDT swap's Refresh Status asks this, never ChangeNOW (K b49a021d). */
async function transactionAccepted(txId) {
  const base = String(getEndpoint("kaspaApi") || "").trim().replace(/\/+$/, "");
  if (!base || !/^[0-9a-fA-F]{64}$/.test(String(txId || ""))) return null;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), 10_000);
  try {
    const response = await fetch(`${base}/transactions/${encodeURIComponent(txId)}?inputs=false&outputs=false&resolve_previous_outpoints=no`, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller?.signal });
    if (response.status === 404) return false;
    if (response.status !== 200) return null;
    const json = await response.json();
    return json?.is_accepted === true;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Buy/Sell History (K 5d9bb760): rows have no trash; Select (top left) picks swaps, with Select All
 *  and Delete along the bottom (confirmed). A tap opens a swap's details, or while selecting picks it. */
function renderHistory() {
  if (!history.length) return `<div class="swap-history-empty">No swaps yet.</div>`;
  const rows = history.map((swap) => {
    const picked = historySelecting && historySelected.has(swap.id);
    const mark = historySelecting
      ? `<span class="swap-history-mark${picked ? " on" : ""}" aria-hidden="true">${picked ? ICONS.checkCircle : ICONS.circle}</span>`
      : "";
    const action = historySelecting
      ? `data-swap-history-toggle="${esc(swap.id)}" aria-pressed="${picked}"`
      : `data-swap-open="${esc(swap.id)}"`;
    return `
    <div class="swap-history-item${historySelecting ? " selecting" : ""}">
      <button type="button" class="profile-card swap-history-row${picked ? " picked" : ""}" ${action}>
        ${mark}
        <span class="swap-history-copy">
          <strong>${historyLine(swap)}</strong>
          <small>${esc(dateText(swap.createdAt))} · ${esc(providerName(swap))}</small>
        </span>
        <span class="swap-status ${statusClass(swap.status)}">${esc(swapStatusName(swap.status))}</span>
      </button>
    </div>`;
  }).join("");
  const allSelected = historySelected.size === history.length;
  const bar = historySelecting ? `<div class="swap-history-select-bar" role="toolbar" aria-label="Selected swaps">
      <button type="button" class="swap-link strong" data-swap-history-all>${allSelected ? "Deselect All" : "Select All"}</button>
      <button type="button" class="swap-link strong swap-history-delete-selected" data-swap-history-delete ${historySelected.size ? "" : "disabled"}>${ICONS.trash}<span>Delete</span></button>
    </div>` : "";
  return `<div class="swap-history-list">${rows}</div>${bar}`;
}
/** Leaves Select with nothing picked (the last swap deleted, another flow, another account). */
function endHistorySelect() {
  historySelecting = false;
  historySelected = new Set();
}

/** Redraws without touching what is being typed in: the screen is drawn off-page and swapped in
 *  around the focused field, which stays the same element (value, caret, keyboard). Rebuilding
 *  it on every keystroke - and focusing the new copy - made the page jump on phones each time
 *  Safari scrolled the new field into view. */
const FIELD_SELECTORS = { payout: "[data-swap-payout]", "payout-tag": "[data-swap-payout-tag]" };
function focusedFieldName(active) {
  if (!rootEl?.contains(active)) return null;
  if (active.dataset?.swapField) return active.dataset.swapField;
  if (active.matches?.("[data-swap-payout]")) return "payout";
  if (active.matches?.("[data-swap-payout-tag]")) return "payout-tag";
  return null;
}
function renderFormLight() {
  const active = document.activeElement;
  const field = focusedFieldName(active);
  if (!field) { render(); return; }
  const live = rootEl;
  const draft = document.createElement("div");
  rootEl = draft;
  try { render(); } finally { rootEl = live; }
  const twin = draft.querySelector(FIELD_SELECTORS[field] || `[data-swap-field="${field}"]`);
  if (!twin) { render(); return; }
  patchAround(live, draft, active, twin, { root: true });
}
/** Makes `oldNode` match `newNode` except along the path to `keep`, which stays in the page. The
 *  screen root keeps its own attributes: the draft is a bare <div>. */
function patchAround(oldNode, newNode, keep, newKeep, { root = false } = {}) {
  if (!root) syncAttributes(oldNode, newNode, oldNode === keep);
  if (oldNode === keep) return;
  const oldPath = [...oldNode.childNodes].find((n) => n === keep || n.contains?.(keep));
  const newKids = [...newNode.childNodes];
  const newPath = newKids.find((n) => n === newKeep || n.contains?.(newKeep));
  if (!oldPath || !newPath) { oldNode.replaceChildren(...newKids); return; }
  for (const n of [...oldNode.childNodes]) if (n !== oldPath) n.remove();
  const at = newKids.indexOf(newPath);
  for (const n of newKids.slice(0, at)) oldNode.insertBefore(n, oldPath);
  for (const n of newKids.slice(at + 1)) oldNode.appendChild(n);
  patchAround(oldPath, newPath, keep, newKeep);
}
function syncAttributes(oldEl, newEl, isKept) {
  if (oldEl.nodeType !== 1) return;
  for (const { name } of [...oldEl.attributes]) if (!newEl.hasAttribute(name)) oldEl.removeAttribute(name);
  for (const { name, value } of [...newEl.attributes]) {
    if (isKept && name === "value") continue; // the typed text is the field's own
    if (oldEl.getAttribute(name) !== value) oldEl.setAttribute(name, value);
  }
}

// ---------------------------------------------------------------------------
// Choices (iOS SwapService.flipDirection / setOtherCoin / setAmountText ...)
// ---------------------------------------------------------------------------
/** The pair changed, so the quoted side's figure is for a different pair: blank it until the new
 *  quote lands; the typed side stays as the input. */
function clearQuotedAmount() {
  if (editedSide === "send") receiveAmountText = "";
  else amountText = "";
}

/** The created exchange's deposit card goes once the coin, direction or account changes: it
 *  belongs to the exchange made, not to the coins picked now (K audit 2026-11-24 #2). */
function clearCreatedSwap() {
  if (createState.status === "creating") return;
  createState = { status: "idle", result: null, errorMessage: null };
}
/** The last attempt's failure, said on the step that made it (swapFailureNoteHtml), goes once
 *  something is changed or the step shows again: it was about that attempt (K 46bde0ad
 *  SwapService.clearSwapFailure, audit 2026-12-01-2 M1). */
function clearSwapFailure() {
  if (createState.status !== "failed") return;
  createState = { status: "idle", result: null, errorMessage: null };
}
/** Why the swap or exchange asked for on this step didn't go: in red, over the step's own button (K
 *  46bde0ad SwapFailureNote, M1). Nothing when the last attempt didn't fail. */
function swapFailureNoteHtml() {
  if (createState.status !== "failed") return "";
  return `<p class="swap-failure-note" role="alert">${ICONS.warning}<span>${esc(createState.errorMessage || SWAP_TEXT.swapFailed)}</span></p>`;
}

function flipDirection() {
  kasIsSendSide = !kasIsSendSide;
  clearCreatedSwap();
  clearQuotedAmount();
  rescheduleEstimate();
}

function setOtherCoin(coin) {
  if (!coin) return;
  if (!sameCoin(coin, otherCoin)) {
    clearCreatedSwap();
    payoutExtraIdText = "";
    // an address typed for another network isn't one for this coin (K 46bde0ad, audit 2026-12-01-2
    // L5: an Ethereum address stayed for USDT on BNB Smart Chain)
    if (coin.network !== otherCoin.network) payoutAddressText = "";
  }
  otherCoin = coin;
  clearQuotedAmount();
  rescheduleEstimate();
}


// ---------------------------------------------------------------------------
// Live quote (iOS rescheduleEstimate): debounced, re-fires on every relevant change. Nothing goes to
// a third party before its agreement.
// ---------------------------------------------------------------------------
function rescheduleEstimate() {
  if (estimateTimer) window.clearTimeout(estimateTimer);
  const token = ++estimateToken;
  if (!agreements.changenow) {
    estimateState = IDLE_ESTIMATE;
    renderFormLight();
    return;
  }
  const typed = cleanSwapAmount(editedSide === "send" ? amountText : receiveAmountText);
  if (!(Number(typed) > 0)) {
    estimateState = IDLE_ESTIMATE;
    renderFormLight();
    return;
  }
  const from = fromCoin();
  const to = toCoin();
  const side = editedSide;
  // loading at once, not after the pause: an amount never quoted can't be swapped (K f5def5c8)
  estimateState = { ...IDLE_ESTIMATE, status: "loading" };
  renderFormLight();
  estimateTimer = window.setTimeout(async () => {
    if (token !== estimateToken) return;
    try {
      const quote = await quoter.quote({ side, from, to, amountText: typed });
      if (token !== estimateToken) return;
      // Both figures are ChangeNOW's; only the quoted card's text is replaced.
      if (side === "send") receiveAmountText = quote.getText;
      else amountText = quote.sendText;
      estimateState = { ...IDLE_ESTIMATE, status: "success", fromAmount: quote.fromAmount, toAmount: quote.toAmount };
    } catch (error) {
      if (token !== estimateToken) return;
      if (noteUnavailable(error)) return;
      estimateState = { ...IDLE_ESTIMATE, status: "failed", errorMessage: swapErrorText(error, "Unavailable", from) };
    }
    renderFormLight();
  }, 500);
}


// ---------------------------------------------------------------------------
// Create / status (iOS executeSwap, refreshSwapStatusAsync)
// ---------------------------------------------------------------------------
async function executeSwap() {
  if (createState.status === "creating") return;
  if (!agreements.changenow) { render(); return; }
  // `amountText` is what was typed under You Send, or the quote's answer for a typed You Get: the
  // exchange is always created from the send amount (standard flow), so for a You Get target the
  // deposit is the quoted figure and the payout floats with the rate, like any typed send.
  const amountStr = cleanSwapAmount(amountText);
  if (!(Number(amountStr) > 0)) return;
  const from = fromCoin();
  const to = toCoin();
  // the payout's tag, for a coin that may need one (K audit 2026-11-24 #1)
  const extraId = payoutExtraIdFor(to, payoutExtraIdText);
  if (extraId && !isValidMemo(to, extraId)) {
    // said on the step that made it (K 46bde0ad SwapFailureNote, audit 2026-12-01-2 M1)
    createState = { status: "failed", result: null, errorMessage: SWAP_TEXT.badTag };
    render();
    return;
  }
  // the rate of the quote shown, which ChangeNOW's answer is held to (K f5def5c8; Swap waits while a quote is loading,
  // which starts the moment the amount changes)
  const quotedFrom = Number(estimateState?.fromAmount), quotedTo = Number(estimateState?.toAmount), typedAmount = Number(amountStr);
  const quotedRate = estimateState?.status === "success" && quotedFrom > 0 && quotedTo > 0 ? quotedTo / quotedFrom : null;
  // The account the swap is for: a switch while it is being created must not pay out to, or file
  // the swap under, the account switched to.
  const startedOn = account();
  if (!startedOn) return;
  // a sale: its Kaspa goes from the address picked first (Send KAS from K), and ChangeNOW refunds to
  // it when it's a regular one, else to the Chatting Address (audit 2026-11-28 L6). Taken now, as the
  // exchange is asked for: a pick made while ChangeNOW answers changes neither (audit 2026-12-01-2 L8)
  // (none when it's paid from another wallet: the refund goes to the Chatting Address)
  const soldFrom = from.ticker === "kas" && !(asksSaleSource() && saleFromAnotherWallet) ? saleTarget() : null;
  const refundAddress = saleRefundAddress({ fromIsKas: from.ticker === "kas", target: soldFrom, chatting: startedOn, addressAt: (index) => deps.spendingAddressAt(index) });
  const historyKey = deps.accountScopedKey(HISTORY_KEY);
  const sameAccount = () => account() === startedOn;
  // this create's session: Buy/Sell closing, an account switch or a newer swap ends it (W1)
  const session = {};
  changeNowSession = session;
  const mine = () => changeNowSession === session;
  createState = { status: "creating", result: null, errorMessage: null };
  render();
  try {
    let payoutAddress = "";
    if (to.ticker === "kas") {
      // A fresh, never-used spending address (the next legacy slot, iOS 28ecee0), reserved now that
      // the swap is real - unless one was picked on the "where" step (the Chatting Address too).
      if (payoutToChatting) {
        payoutAddress = startedOn;
      } else if (toAddressOverrideIndex != null) {
        payoutAddress = deps.spendingAddressAt(toAddressOverrideIndex) || "";
      } else {
        // exactly the address previewed (K e0ecf6ec): its slot, checked and revealed now; never one
        // worked out again here. One that differs, or none shown, refuses the swap.
        const previewed = String(toAddress || "").trim();
        if (!previewed) throw new Error(SWAP_TEXT.payoutUnset);
        const freshIndex = await deps.revealNextSwapAddress({ expectedAddress: previewed });
        if (!sameAccount()) { if (mine()) changeNowSession = null; return; }
        const revealed = freshIndex != null ? (deps.spendingAddressAt(freshIndex) || "") : "";
        if (!revealed || revealed.toLowerCase() !== previewed.toLowerCase()) throw new Error(SWAP_TEXT.payoutUnset);
        payoutAddress = revealed;
      }
    } else {
      payoutAddress = payoutAddressText.trim();
    }
    // Buy/Sell closed (or a newer swap started) while the address was revealed: ChangeNOW isn't
    // asked, and the state now on screen belongs to whatever swap is open (W1)
    if (!mine()) return;
    if (!payoutAddress) {
      changeNowSession = null;
      createState = { status: "failed", result: null, errorMessage: `Enter an address to receive the ${to.displayName}.` };
      render();
      return;
    }
    const response = await client.create(from, to, amountStr, payoutAddress, extraId, refundAddress);
    const payin = String(response?.payinAddress ?? "").trim();
    // ChangeNOW's answer must be the exchange asked for: its payout address, both coins and the
    // amount. Otherwise its deposit address isn't shown, nor kept (K audit 2026-11-24 #6).
    // and its refund address, and a rate within 2% of the quote shown (K f5def5c8)
    const answeredTo = Number(response?.toAmount), answeredFrom = Number(response?.fromAmount) || typedAmount;
    const rateHolds = !(answeredTo > 0) || quotedRate == null || answeredTo / answeredFrom >= quotedRate * 0.98;
    const matches = Boolean(payin) && answerMatches(response, { from, to, amountText: amountStr, payoutAddress, extraId, refundAddress }) && rateHolds;
    if (!sameAccount()) {
      if (mine()) changeNowSession = null;
      // Created for the account that was open: it goes into that account's history, and the screen
      // (already the other account's) is left alone.
      if (matches) {
        try {
          const stored = JSON.parse(localStorage.getItem(historyKey) || "[]");
          const list = Array.isArray(stored) ? stored : [];
          list.unshift(swapRecord(response, from, to, amountStr, payoutAddress, extraId));
          localStorage.setItem(historyKey, JSON.stringify(list));
        } catch { /* storage full or blocked */ }
      }
      return;
    }
    if (!payin || !matches) {
      // a closed session's failure is said on no screen: there's no exchange to pay (W1)
      if (!mine()) return;
      changeNowSession = null;
      createState = { status: "failed", result: null, errorMessage: payin ? SWAP_TEXT.answerMismatch : SWAP_TEXT.noDeposit };
      render();
      return;
    }
    const transaction = swapRecord(response, from, to, amountStr, payoutAddress, extraId);
    history.unshift(transaction);
    saveHistory();
    // a sale: its Kaspa goes from the address it was asked from (Send KAS from K)
    if (soldFrom?.address) sellSourceBySwapId.set(transaction.id, { ...soldFrom });
    // Buy/Sell closed (or a newer swap started) while ChangeNOW answered: the exchange is in Buy/Sell
    // History, where its deposit can still be paid, and the screen now open keeps its own amounts,
    // picked address and steps (W1)
    if (!mine()) {
      if (currentStep().kind === "history") render();
      return;
    }
    changeNowSession = null;
    createState = { status: "success", result: { transaction, fromCoin: from, toCoin: to }, errorMessage: null };
    amountText = "";
    receiveAmountText = "";
    editedSide = "send";
    estimateState = IDLE_ESTIMATE;
    toAddressOverrideIndex = null;
    payoutToChatting = false;
    // the next "where" step starts on Fresh Address, as a new one does in K (its own `choosing`)
    destinationChoosing = false;
    refreshToAddress();
    // its deposit screen (K: a ChangeNOW exchange made goes on to SwapDepositScreen)
    flowPath.push({ kind: "deposit", id: transaction.id });
    // sold from one of K's addresses: straight on to the swipe that sends it (K bbb15042), once this has shown
    if (soldFrom?.address) window.setTimeout(() => { const now = currentStep(); if (now.kind === "deposit" && now.id === transaction.id && sameAccount()) sendDepositFromK(transaction.id); }, 600);
  } catch (error) {
    if (!mine()) return;
    changeNowSession = null;
    if (!sameAccount()) return; // the other account's screen has nothing to do with it
    if (noteUnavailable(error)) { createState = { status: "idle", result: null, errorMessage: null }; return; }
    // said in red on the step that made it (M1)
    createState = { status: "failed", result: null, errorMessage: swapErrorText(error, SWAP_TEXT.swapFailed, from) };
    // a payout that wasn't the one shown: the preview is worked out again (K refreshToAddress)
    if (error?.message === SWAP_TEXT.payoutUnset) { freshPreview = null; refreshToAddress(); }
  }
  render();
}

/** The history record (iOS SwapTransaction), with ChangeNOW's deposit tag and the payout's. */
export function swapRecord(response, from, to, amountStr, payoutAddress, extraId = null) {
  const payinTag = String(response?.payinExtraId ?? "").trim();
  return {
    id: String(response.id),
    fromTicker: from.ticker, fromNetwork: from.network,
    toTicker: to.ticker, toNetwork: to.network,
    // what ChangeNOW's exchange asks for, not the typed figure (within 1% of it, answerMatches): the
    // deposit screen shows it and Send KAS from K sends it (audit 2026-11-29 #5)
    fromAmount: changeNowFromAmountText(response?.fromAmount, amountStr, from.ticker === "kas" ? 8 : 18),
    toAmount: response.toAmount != null ? String(response.toAmount) : "",
    payinAddress: String(response.payinAddress).trim(),
    payoutAddress,
    status: response.status || "new",
    createdAt: Date.now(),
    kasSendTxId: null,
    addedToPortfolio: false,
    payinExtraId: payinTag || null,
    payoutExtraId: extraId || null,
  };
}


/** Buy/Sell went away (K 5d9bb760 SwapView.onDisappear → SwapService.swapScreenClosed, audit
 *  2026-12-01 M4): a "creating" state goes back to idle, so the next open starts clean, never showing
 *  a spinning button. Called as the screen hides (initSwaps watches it), on Done, and as a new flow
 *  opens. */
export function swapScreenClosed() {
  if (!started) return;
  // a ChangeNOW create still in flight only files its exchange (K 46bde0ad, audit 2026-12-01-3 W1)
  changeNowSession = null;
  if (createState.status === "creating") createState = { status: "idle", result: null, errorMessage: null };
}

/** Fresh status from ChangeNOW (history updated either way); null when it could not be reached. */
async function refreshSwapStatus(id) {
  // A past kUSDT swap asks the network whether its transaction was accepted (K b49a021d).
  const trestly = history.find((s) => s.id === id && s.provider === "trestly");
  if (trestly) {
    const accepted = await transactionAccepted(id);
    if (accepted == null) return null;
    if (accepted && trestly.status !== "finished") { trestly.status = "finished"; saveHistory(); }
    return trestly.status;
  }
  try {
    const response = await client.status(id);
    const status = response?.status || null;
    if (!status) return null;
    const swap = history.find((s) => s.id === id);
    if (swap) {
      // saved only when it moved (K d88891ea L18)
      let moved = swap.status !== status;
      swap.status = status;
      // a finished swap keeps what really moved, not the quote: Add to Portfolio records it (K
      // 46bde0ad, audit 2026-12-01-3 W5)
      if (String(status).toLowerCase() === "finished") {
        const from = changeNowFinalAmount(response?.amountFrom);
        const to = changeNowFinalAmount(response?.amountTo);
        if (from && from !== swap.fromAmount) { swap.fromAmount = from; moved = true; }
        if (to && to !== swap.toAmount) { swap.toAmount = to; moved = true; }
      }
      if (moved) saveHistory();
    }
    return status;
  } catch (error) {
    noteUnavailable(error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sheets: coin picker, address pickers (+ actions), swap details, Add to Portfolio.
// Each is a `.modal-backdrop` with its card as the only child, so on a phone it rises from the
// bottom like every other sheet in the app; `data-close` is the control a drag-down presses.
// ---------------------------------------------------------------------------
const sheetEls = new Map();   // name -> backdrop element
const sheetState = {};        // name -> that sheet's state
function openSheet(name, html, extraClass = "") {
  let el = sheetEls.get(name);
  if (!el) {
    el = document.createElement("div");
    el.className = "modal-backdrop swap-sheet-backdrop";
    el.dataset.swapSheet = name;
    el.innerHTML = `<section class="contact-modal swap-sheet" role="dialog" aria-modal="true" data-swap-sheet-body></section>`;
    el.addEventListener("click", (event) => { if (event.target === el) closeSheet(name); });
    sheetEls.set(name, el);
  }
  // Always the topmost: a sheet opened from another sheet sits above it.
  document.body.appendChild(el);
  const body = el.querySelector("[data-swap-sheet-body]");
  body.className = `contact-modal swap-sheet${extraClass ? ` ${extraClass}` : ""}`;
  body.innerHTML = html;
  el.hidden = false;
  paintSwapQrs(el);
  return el;
}
function isSheetOpen(name) {
  const el = sheetEls.get(name);
  return Boolean(el && !el.hidden && el.isConnected);
}
function closeSheet(name) {
  const el = sheetEls.get(name);
  if (el) el.hidden = true;
  const st = sheetState[name];
  delete sheetState[name];
  void st;
}
function closeAllSheets() {
  for (const name of [...sheetEls.keys()]) closeSheet(name);
}

function sheetHeader(title, { closeLabel = "Cancel" } = {}) {
  return `<div class="swap-sheet-header">
    <button type="button" class="swap-link" data-swap-sheet-close data-close>${esc(closeLabel)}</button>
    <h2>${esc(title)}</h2>
    <span class="swap-sheet-spacer" aria-hidden="true"></span>
  </div>`;
}

// --- Coin picker (iOS SwapCoinPickerView) -----------------------------------------------------
function coinPickerRows() {
  const rows = [];
  const st = sheetState.coin;
  for (const ticker of PINNED_GROUP_TICKERS) {
    const displayName = GROUPED_TICKERS[ticker];
    if (!displayName) continue;
    rows.push({ kind: "group", ticker, displayName });
    if (st.expanded.has(ticker)) for (const coin of CURATED_COINS) if (coin.ticker === ticker) rows.push({ kind: "network", coin });
  }
  for (const coin of CURATED_COINS) if (!GROUPED_TICKERS[coin.ticker]) rows.push({ kind: "coin", coin });
  const query = String(st.query || "").trim().toLowerCase();
  if (!query) return rows;
  return rows.filter((row) => {
    const name = row.kind === "group" ? row.displayName : row.coin.displayName;
    const ticker = row.kind === "group" ? row.ticker : row.coin.ticker;
    return name.toLowerCase().includes(query) || ticker.toLowerCase().includes(query);
  });
}
function renderCoinPicker({ keepSearchFocus = false } = {}) {
  const st = sheetState.coin;
  if (!st) return;
  const list = coinPickerRows().map((row) => {
    if (row.kind === "group") {
      const representative = CURATED_COINS.find((c) => c.ticker === row.ticker);
      const expanded = st.expanded.has(row.ticker);
      return `<button type="button" class="swap-picker-row" data-swap-group="${esc(row.ticker)}" aria-expanded="${expanded}">${coinIcon(representative)}<span class="swap-picker-name">${esc(row.displayName)}</span>${otherCoin.ticker === row.ticker ? ICONS.check : ""}<span class="swap-picker-chevron${expanded ? " open" : ""}">${ICONS.chevronDown}</span></button>`;
    }
    const coin = row.coin;
    return `<button type="button" class="swap-picker-row${row.kind === "network" ? " indented" : ""}" data-swap-coin="${esc(`${coin.ticker}:${coin.network}`)}">${coinIcon(coin)}<span class="swap-picker-name">${esc(coin.displayName)}</span>${sameCoin(coin, otherCoin) ? ICONS.check : ""}</button>`;
  }).join("");
  const el = openSheet("coin", `${sheetHeader("Choose Coin")}
    <input class="field-input swap-search" type="search" data-swap-coin-search placeholder="Search coins" value="${esc(st.query || "")}" autocomplete="off" />
    <div class="swap-picker-list">${list}</div>`, "swap-sheet-tall");
  if (keepSearchFocus) {
    const input = el.querySelector("[data-swap-coin-search]");
    input?.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* not supported */ }
  }
}

// --- The Wallet's Swap and Buy (K 5d9bb760; K cf8b57dd) ---------------------------------------
// Nothing to choose between since Trestly closed: Swap is ChangeNOW's order, Buy is Buy Kaspa with
// Crypto. Each answers what to open (ui/swap-start.js WALLET_SWAP_STARTS) at once, with no sheet.
/** The Wallet's Swap: "other" (WALLET_SWAP_STARTS.other, ChangeNOW's order). */
export function chooseWalletSwap() {
  return Promise.resolve(started ? "other" : null);
}
/** The Wallet's Buy: "buy" (WALLET_SWAP_STARTS.buy, Buy Kaspa with Crypto). Options are ignored. */
export function chooseWalletBuy() {
  return Promise.resolve(started ? "buy" : null);
}

// --- The Wallet's Swap: the coin for a side (K 5d9bb760 coinPickerSide) --------------------------
// Kaspa or any ChangeNOW coin, USD Coin and Tether folded by network.
function openSideCoinPicker(side) {
  if (swapMode !== "other") return;
  sheetState["side-coin"] = { side, query: "", expanded: new Set() };
  renderSideCoinPicker();
}
function sideCoinRows(st) {
  const every = sideCoinList();
  const query = String(st.query || "").trim().toLowerCase();
  if (query) return every.filter((c) => c.displayName.toLowerCase().includes(query) || c.ticker.toLowerCase().includes(query)).map((coin) => ({ kind: "coin", coin }));
  const rows = [];
  const seen = new Set();
  for (const coin of every) {
    const siblings = every.filter((c) => c.ticker === coin.ticker);
    if (GROUPED_TICKERS[coin.ticker] && siblings.length > 1) {
      if (seen.has(coin.ticker)) continue;
      seen.add(coin.ticker);
      rows.push({ kind: "group", ticker: coin.ticker, coin });
      if (st.expanded.has(coin.ticker)) for (const c of siblings) rows.push({ kind: "network", coin: c });
    } else rows.push({ kind: "coin", coin });
  }
  return rows;
}
function renderSideCoinPicker({ keepSearchFocus = false } = {}) {
  const st = sheetState["side-coin"];
  if (!st) return;
  const current = st.side === "pay" ? fromCoin() : toCoin();
  const list = sideCoinRows(st).map((row) => {
    if (row.kind === "group") {
      const open = st.expanded.has(row.ticker);
      return `<button type="button" class="swap-picker-row" data-swap-side-group="${esc(row.ticker)}" aria-expanded="${open}">${coinIcon(row.coin)}<span class="swap-picker-name">${esc(GROUPED_TICKERS[row.ticker])}</span>${current.ticker === row.ticker ? ICONS.check : ""}<span class="swap-picker-chevron${open ? " open" : ""}">${ICONS.chevronDown}</span></button>`;
    }
    const coin = row.coin;
    const key = coin.ticker === "kas" ? "kas" : `${coin.ticker}:${coin.network}`;
    return `<button type="button" class="swap-picker-row${row.kind === "network" ? " indented" : ""}" data-swap-side-coin="${esc(key)}">${coinIcon(coin)}<span class="swap-picker-name">${esc(coin.displayName)}</span>${sameCoin(coin, current) ? ICONS.check : ""}</button>`;
  }).join("");
  const el = openSheet("side-coin", `${sheetHeader("Choose a Coin")}
    <h2 class="swap-step-question">${esc(sideCoinQuestion(st.side))}</h2>
    <input class="field-input swap-search" type="search" data-swap-side-search placeholder="Search coins" value="${esc(st.query || "")}" autocomplete="off" />
    <div class="swap-picker-list">${list}</div>`, "swap-sheet-tall");
  if (keepSearchFocus) {
    const input = el.querySelector("[data-swap-side-search]");
    input?.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* not supported */ }
  }
}
/** A coin picked for one side: Kaspa always one side (K pickCoin). */
function pickSideCoin(coin, side) {
  if (!coin || swapMode !== "other") return;
  const pick = sideCoinPick({ coin, side, kasIsSendSide });
  if (pick.flip) flipDirection();
  if (pick.otherCoin) setOtherCoin(pick.otherCoin);
  render();
}

// --- Address picker (iOS SwapAddressPickerView) ----------------------------------------------
async function openAddressPicker() {
  sheetState.address = { entries: [], loading: true, generating: false };
  renderAddressPicker();
  const entries = await deps.listSpendingAddresses().catch(() => []);
  if (!sheetState.address) return;
  sheetState.address.entries = entries;
  sheetState.address.loading = false;
  renderAddressPicker();
}
function renderAddressPicker() {
  const st = sheetState.address;
  if (!st) return;
  // A swap payout goes to a FRESH address - reusing one publishes the link between this swap and
  // everything that address has done - so used ones are filtered out, not merely marked. The
  // badge stays on each row: "used" comes from a network check that can fail.
  const selectable = st.entries.filter((e) => !e.hidden && !e.used);
  const rows = selectable.map((e) => `<button type="button" class="swap-picker-row address" data-swap-address="${e.index}">
      <span class="swap-address-copy"><small>${esc(e.label)} <b class="${e.used ? "used" : "unused"}">${e.used ? "Used" : "Unused"}</b></small><strong>${esc(e.shortAddress)}</strong></span>
      <span class="swap-address-kas">${esc(formatQuotedAmount(e.kas))} KAS</span>
    </button>`).join("");
  openSheet("address", `${sheetHeader("Choose Address")}
    ${st.loading && !st.entries.length
      ? `<div class="swap-checking"><span class="kaposts-spinner" aria-hidden="true"></span></div>`
      : `<div class="swap-picker-section">
          <button type="button" class="swap-picker-row generate" data-swap-generate-address ${st.generating ? "disabled" : ""}>${ICONS.plusCircle}<span class="swap-picker-name">Generate New Address</span>${st.generating ? `<span class="kaposts-spinner small" aria-hidden="true"></span>` : ""}</button>
        </div>
        <p class="swap-picker-footer">A swap pays out to an address you have not used before, so the payout cannot be tied to your earlier activity. Generate one if none are free.</p>
        <p class="swap-picker-header">Unused Addresses</p>
        <div class="swap-picker-list">${selectable.length ? rows : `<p class="swap-picker-empty">Every address here has been used. Generate a new one above.</p>`}</div>`}`, "swap-sheet-tall");
}
/** Tap an address: look at it first, or take it (iOS addressActionsSheet). */
function openAddressActions(entry) {
  sheetState["address-actions"] = { entry };
  openSheet("address-actions", `<div class="swap-actions-head">
      <strong>${esc(entry.label)}</strong>
      <small>${esc(entry.shortAddress)}</small>
      <button type="button" class="modal-close swap-actions-close" data-swap-sheet-close data-close aria-label="Close">×</button>
    </div>
    <div class="cold-action-rows">
      ${actionRow({ attr: "data-swap-address-explorer", title: "View in Explorer", subtitle: "Check its history before you send a swap to it.", icon: ICONS.safari })}
      ${actionRow({ attr: "data-swap-address-use", title: "Use for This Swap", subtitle: "ChangeNOW pays the swapped KAS out to this address.", icon: ICONS.arrowDownCircle })}
    </div>`);
}
function actionRow({ attr, title, subtitle, icon, warn = false }) {
  return `<button type="button" class="cold-action-row${warn ? " cold-action-row-warn" : ""}" ${attr}>
      <span class="cold-action-icon" aria-hidden="true">${icon}</span>
      <span class="cold-action-copy"><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></span>
    </button>`;
}

// --- Swap details (iOS SwapDetailView) -------------------------------------------------------
function renderSwapDetails(id) {
  const swap = history.find((s) => s.id === id);
  if (!swap) { closeSheet("details"); return; }
  const refreshing = Boolean(sheetState.details?.id === id && sheetState.details.refreshing);
  sheetState.details = { id, refreshing };
  const statusRow = `<p class="swap-details-label">Status</p>
      <div class="swap-details-group swap-details-status"><strong class="swap-status ${statusClass(swap.status)}">${esc(swapStatusName(swap.status))}</strong></div>`;
  // A finished swap's Add to Portfolio, big and first under the swap (K 5d9bb760, owner 2026-12-01:
  // easy to see); "Added to Portfolio" (off) while a portfolio holds it, read as the sheet shows
  const held = swap.status === "finished" && swapHeldInPortfolio(swap.id);
  const portfolioButton = swap.status === "finished"
    ? `<button type="button" class="primary-button swap-details-portfolio${held ? " added" : ""}" data-swap-add-portfolio="${esc(swap.id)}" ${held ? "disabled" : ""}>${held ? ICONS.check : ICONS.chartPie}<span>${esc(held ? SWAP_PORTFOLIO_TEXT.added : SWAP_PORTFOLIO_TEXT.title)}</span></button>`
    : "";
  const refreshButton = `<button type="button" class="swap-details-action" data-swap-refresh="${esc(swap.id)}" ${refreshing ? "disabled" : ""}><span>Refresh Status</span>${refreshing ? `<span class="kaposts-spinner small" aria-hidden="true"></span>` : ""}</button>`;
  // A past kUSDT swap through Trestly's pool on Kaspa (K b49a021d; Trestly closed, K cf8b57dd): the
  // address it traded from, its status and its Kaspa transaction. No deposit address or exchange id.
  if (swap.provider === "trestly") {
    const txUrl = deps.explorerTxUrl?.(swap.id) || "";
    openSheet("details", `${sheetHeader("Swap Details", { closeLabel: "Done" })}
    <div class="swap-details">
      <div class="swap-details-group">
        <div class="swap-details-head">
          <strong>${historyLine(swap)}</strong>
          <small>${esc(dateText(swap.createdAt))}</small>
        </div>
      </div>
      ${portfolioButton}
      <p class="swap-details-label">Swapped Through</p>
      <div class="swap-details-group"><span class="swap-details-text">Trestly's kUSDT pool on Kaspa</span></div>
      <p class="swap-details-label">Address</p>
      <div class="swap-details-group"><button type="button" class="swap-mono-button light" data-swap-copy="${esc(swap.payoutAddress)}">${esc(swap.payoutAddress)}</button></div>
      ${statusRow}
      <p class="swap-details-label">Transaction ID</p>
      <div class="swap-details-group"><button type="button" class="swap-mono-button light" data-swap-copy-txid="${esc(swap.id)}">${esc(swap.id)}</button></div>
      <div class="swap-details-group swap-details-actions">
        ${refreshButton}
        ${txUrl ? `<a class="swap-details-action" href="${esc(txUrl)}" target="_blank" rel="noopener noreferrer">View in Explorer</a>` : ""}
      </div>
    </div>`, "swap-sheet-tall");
    return;
  }
  openSheet("details", `${sheetHeader("Swap Details", { closeLabel: "Done" })}
    <div class="swap-details">
      <div class="swap-details-group">
        <div class="swap-details-head">
          <strong>${historyLine(swap)}</strong>
          <small>${esc(dateText(swap.createdAt))}</small>
        </div>
        <canvas class="swap-qr" data-swap-qr="${esc(swap.payinAddress)}" width="180" height="180"></canvas>
      </div>
      ${portfolioButton}
      <p class="swap-details-label">Deposit Address</p>
      <div class="swap-details-group"><button type="button" class="swap-mono-button light" data-swap-copy="${esc(swap.payinAddress)}">${esc(swap.payinAddress)}</button></div>
      ${swap.payinExtraId ? `<div class="swap-details-group">${depositTagBox(swap.payinExtraId)}</div>` : ""}
      <p class="swap-details-label">Payout Address</p>
      <div class="swap-details-group"><button type="button" class="swap-mono-button light" data-swap-copy="${esc(swap.payoutAddress)}">${esc(swap.payoutAddress)}</button>${swap.payoutExtraId ? `<small class="swap-details-tag">Destination Tag: ${esc(swap.payoutExtraId)}</small>` : ""}</div>
      ${statusRow}
      <p class="swap-details-label">ChangeNOW Exchange ID</p>
      <div class="swap-details-group"><button type="button" class="swap-mono-button light" data-swap-copy-id="${esc(swap.id)}">${esc(swap.id)}</button></div>
      <div class="swap-details-group swap-details-actions">
        ${refreshButton}
        <a class="swap-details-action" href="https://changenow.io/exchange/txs/${encodeURIComponent(swap.id)}" target="_blank" rel="noopener noreferrer">View on ChangeNOW</a>
      </div>
    </div>`, "swap-sheet-tall");
}

// --- Add to Portfolio (K 5d9bb760: the same two steps as a transaction's) ----------------------
// Which portfolio (one already holding the swap flagged while the choice is made), then the type,
// amount, price, date and note to check over (K AddToPortfolioSheet, as Desktop's Cold Storage has
// it). A dollar swap brings its own price when the app counts in dollars; else the day's price.
/** Whether a portfolio of this account holds the swap now: Add to Portfolio turns back on once its
 *  entry is deleted in Portfolio (K 5d9bb760 SwapService.swapKeysInPortfolios). */
function swapHeldInPortfolio(swapId) {
  // under its swap key or one of its Kaspa transactions, added from that address's history (K
  // 46bde0ad SwapService.isInPortfolio, audit 2026-12-01-2 M11)
  return swapHeldUnderAnyKey(history.find((s) => s.id === swapId), portfolioIdsContainingTx);
}

function openAddToPortfolio(swap) {
  let currency = "usd";
  try { currency = portfolioModule.portfolioCurrencyCode?.() || "usd"; } catch { currency = "usd"; }
  const candidate = swapPortfolioCandidate(swap, { currency });
  if (!candidate) { deps.showToast?.(SWAP_PORTFOLIO_TEXT.unreadable); return; }
  sheetState.portfolio = {
    swapId: swap.id, candidate, step: "pick", details: null,
    portfolios: listPortfolios(),
    // with no portfolio, step 1 makes one first (K 5213b7a2): its name to start with
    newName: "Portfolio 1",
    // under the swap's key or its Kaspa transactions' (M11)
    duplicates: swapPortfolioIdsHolding(swap, portfolioIdsContainingTx),
  };
  renderPortfolioSheet();
}
function portfolioNumber(text) {
  try {
    const value = portfolioModule.parsePortfolioNumber ? portfolioModule.parsePortfolioNumber(String(text ?? "")) : Number(String(text ?? "").replace(/,/g, ""));
    return Number.isFinite(value) ? value : null;
  } catch { return null; }
}
function portfolioMoney(value) {
  try { return portfolioModule.formatPortfolioCurrency ? portfolioModule.formatPortfolioCurrency(value) : `${deps.currencySymbol?.() || ""}${Number(value).toFixed(2)}`; } catch { return String(value); }
}
function portfolioTotal(d) {
  const amount = portfolioNumber(d.amount);
  const price = portfolioNumber(d.price);
  return amount == null || price == null ? null : amount * price;
}
function localDateTimeValue(ts) {
  const d = new Date(Number(ts) || Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function renderPortfolioSheet() {
  const st = sheetState.portfolio;
  if (!st) return;
  const close = `<button type="button" class="modal-close swap-actions-close" data-swap-sheet-close data-close aria-label="Close">×</button>`;
  if (st.step === "pick" && !st.portfolios.length) {
    // no portfolio (every one deleted, K 5213b7a2 AddToPortfolioSheet createFirstPortfolio): name
    // one, and the details step opens on it
    const text = portfolioEmptyText();
    const name = String(st.newName ?? "");
    openSheet("portfolio", `<div class="swap-actions-head">
        <strong>${esc(SWAP_PORTFOLIO_TEXT.title)}</strong>
        ${close}
      </div>
      <p class="swap-details-label">${esc(text.createTitle)}</p>
      <div class="portfolio-editor-body swap-portfolio-form">
        <input class="field-input" type="text" maxlength="40" placeholder="${esc(text.nameField)}" aria-label="${esc(text.nameField)}" data-swap-pf-new-name value="${esc(name)}" />
        <p class="field-hint">${esc(text.footer)}</p>
      </div>
      <button type="button" class="primary-button swap-finish-button" data-swap-pf-create ${name.trim() ? "" : "disabled"}>${esc(text.createButton)}</button>`, "swap-sheet-tall");
    return;
  }
  if (st.step === "pick") {
    openSheet("portfolio", `<div class="swap-actions-head">
        <strong>${esc(SWAP_PORTFOLIO_TEXT.title)}</strong>
        ${close}
      </div>
      <p class="swap-details-label">${esc(SWAP_PORTFOLIO_TEXT.whichPortfolio)}</p>
      <div class="cold-action-rows swap-portfolio-rows">
        ${st.portfolios.map((p) => {
          const duplicate = st.duplicates.has(p.id);
          return actionRow({
            attr: `data-swap-portfolio-pick="${esc(p.id)}"`,
            title: p.name,
            subtitle: duplicate ? SWAP_PORTFOLIO_TEXT.alreadyAdded : (p.isActive ? SWAP_PORTFOLIO_TEXT.current : ""),
            icon: duplicate ? ICONS.warning : ICONS.chartPie,
            warn: duplicate,
          });
        }).join("")}
      </div>
      <p class="field-hint swap-portfolio-summary">${esc(swapPortfolioSummary(st.candidate))}</p>`, "swap-sheet-tall");
    return;
  }
  const d = st.details;
  const total = portfolioTotal(d);
  const canConfirm = (portfolioNumber(d.amount) || 0) > 0 && !st.saving;
  openSheet("portfolio", `<div class="swap-actions-head">
      <strong>${esc(SWAP_PORTFOLIO_TEXT.detailsTitle)}</strong>
      ${close}
    </div>
    ${st.duplicates.has(d.portfolioId) ? `<p class="field-hint swap-portfolio-warn">${ICONS.warning}<span>${esc(alreadyInPortfolioText(d.portfolioName))}</span></p>` : ""}
    <div class="portfolio-editor-body swap-portfolio-form">
      <div class="settings-segmented full" role="group" aria-label="Type">
        ${["buy", "sell", "transfer"].map((kind) => `
          <button type="button" class="settings-segmented-option ${d.type === kind ? "active" : ""}" data-swap-pf-type="${kind}">${kind === "buy" ? "Buy" : kind === "sell" ? "Sell" : "Transfer"}</button>`).join("")}
      </div>
      <label class="portfolio-editor-field">
        <span>Amount</span>
        <input type="text" inputmode="decimal" autocomplete="off" placeholder="0" data-swap-pf-amount value="${esc(d.amount)}" />
      </label>
      <label class="portfolio-editor-field">
        <span>Price per KAS${d.priceLoading ? ' <span class="sk-spinner" aria-hidden="true"></span>' : ""}</span>
        <input type="text" inputmode="decimal" autocomplete="off" placeholder="0" data-swap-pf-price value="${esc(d.price)}" />
      </label>
      <div class="portfolio-editor-field swap-portfolio-total" data-swap-pf-total ${total === null ? "hidden" : ""}><span>Total</span><span data-swap-pf-total-value>${esc(total === null ? "" : portfolioMoney(total))}</span></div>
      <label class="portfolio-editor-field">
        <span>Date</span>
        <input type="datetime-local" data-swap-pf-date value="${esc(localDateTimeValue(d.timestamp))}" />
      </label>
      <label class="portfolio-editor-field">
        <span>Note</span>
        <textarea rows="2" maxlength="120" placeholder="Optional" data-swap-pf-notes>${esc(d.notes)}</textarea>
      </label>
      <p class="swap-details-label">${esc(SWAP_PORTFOLIO_TEXT.swapSection)}</p>
      <p class="swap-portfolio-id mono">${esc(st.candidate.shownId)}</p>
      <p class="field-hint">${esc(SWAP_PORTFOLIO_TEXT.sourceNote)}</p>
    </div>
    <div class="modal-actions">
      <button class="secondary-button" type="button" data-swap-pf-back>Back</button>
      <button class="primary-button" type="button" data-swap-pf-confirm ${canConfirm ? "" : "disabled"}>Confirm</button>
    </div>`, "swap-sheet-tall");
}
/** Step 2, everything prefilled; the day's price looked up when the swap brought none. */
/** K 5213b7a2's words for the first step with no portfolio (ui/portfolio.js PORTFOLIO_EMPTY_TEXT). */
function portfolioEmptyText() {
  return portfolioModule.PORTFOLIO_EMPTY_TEXT || {
    createTitle: "Create a Portfolio",
    createButton: "Create Portfolio",
    nameField: "Portfolio Name",
    footer: "You don't have a portfolio yet. Create one to add transactions to it.",
  };
}
/** Create Portfolio on that first step: made, then the details step on it (K 5213b7a2). */
function createFirstPortfolio() {
  const st = sheetState.portfolio;
  if (!st || st.step !== "pick" || st.portfolios.length) return;
  const name = String(st.newName || "").trim();
  if (!name) return;
  let made = null;
  try { made = portfolioModule.createPortfolio?.(name) || null; } catch { made = null; }
  if (!made) return;
  st.portfolios = listPortfolios();
  const swap = history.find((x) => x.id === st.swapId);
  st.duplicates = swap ? swapPortfolioIdsHolding(swap, portfolioIdsContainingTx) : new Set();
  openPortfolioDetails(made.id);
}
function openPortfolioDetails(portfolioId) {
  const st = sheetState.portfolio;
  const portfolio = st?.portfolios.find((p) => p.id === portfolioId);
  if (!portfolio) return;
  st.step = "details";
  st.details = swapPortfolioDetails(st.candidate, portfolio);
  renderPortfolioSheet();
  if (!st.details.priceLoading) return;
  const details = st.details;
  const done = (price) => {
    // never over something typed meanwhile, nor on a sheet that moved on
    if (sheetState.portfolio !== st || st.details !== details) return;
    details.priceLoading = false;
    if (price != null && details.price === "") details.price = trimmedDecimal(Number(price), 6);
    // a field being typed into keeps its place: only the price, its spinner and the total change
    const el = sheetEls.get("portfolio");
    let active = null;
    try { active = document.activeElement; } catch { active = null; }
    if (el && active && el.contains?.(active)) {
      const input = el.querySelector("[data-swap-pf-price]");
      if (input && input !== active) input.value = details.price;
      el.querySelector(".swap-portfolio-form .sk-spinner")?.remove();
      syncPortfolioDetails();
      return;
    }
    renderPortfolioSheet();
  };
  Promise.resolve().then(() => portfolioModule.historicalKasPrice?.(details.timestamp)).then(done, () => done(null));
}
/** The live parts of step 2 as it's typed into: the total and Confirm, not the fields themselves. */
function syncPortfolioDetails() {
  const st = sheetState.portfolio;
  const el = sheetEls.get("portfolio");
  if (!st?.details || !el) return;
  const total = portfolioTotal(st.details);
  const row = el.querySelector("[data-swap-pf-total]");
  if (row) row.hidden = total === null;
  const value = el.querySelector("[data-swap-pf-total-value]");
  if (value) value.textContent = total === null ? "" : portfolioMoney(total);
  const confirm = el.querySelector("[data-swap-pf-confirm]");
  if (confirm) confirm.disabled = !((portfolioNumber(st.details.amount) || 0) > 0) || Boolean(st.saving);
}
function confirmAddToPortfolio() {
  const st = sheetState.portfolio;
  if (!st?.details || st.saving) return;
  const record = swapPortfolioRecord(st.details, st.candidate, (text) => portfolioNumber(text));
  if (!record) return;
  // set on the first tap, so a second before the sheet closes adds nothing
  st.saving = true;
  addTransactionToPortfolio(st.details.portfolioId, record);
  const swap = history.find((s) => s.id === st.swapId);
  if (swap) { swap.addedToPortfolio = true; saveHistory(); }
  const name = st.details.portfolioName || "portfolio";
  closeSheet("portfolio");
  deps.showToast?.(`Added to ${name}`);
  render(); // Purchase / Sale Complete reads Added to Portfolio
}

// ---------------------------------------------------------------------------
// Shared actions
// ---------------------------------------------------------------------------
async function copyAddress(value) {
  try { await deps.copyTextToClipboard(value); deps.showToast?.(deps.addressCopiedToastText(value)); } catch { /* clipboard refused */ }
}
async function copyExchangeId(value) {
  try { await deps.copyTextToClipboard(value); deps.showToast?.("Exchange ID copied"); } catch { /* clipboard refused */ }
}
async function copyTag(value) {
  try { await deps.copyTextToClipboard(value); deps.showToast?.("Destination tag copied"); } catch { /* clipboard refused */ }
}

/** "Not Now" on the agreement: Swap is left. */
function putOffAgreement() {
  agreementChecked = false;
  // the order isn't left waiting behind its agreement: the dock's Buy/Sell starts over
  swapScreenClosed();
  swapMode = null;
  flowPath = [];
  flowStart = "home";
  deps.leaveSwap?.();
  render();
}

// ---------------------------------------------------------------------------
// Public API (ui/app.js)
// ---------------------------------------------------------------------------
/** The screen came up: the payout preview is re-derived, and a site that had no key is asked again. */
export function refreshSwaps() {
  if (!started) return;
  refreshToAddress();
  if (availability !== "on") probeAvailability();
  render();
}

/** Buy Kaspa with this coin picked ("ticker:network"); anything else (a "kusdt" from before) does nothing. */
export function selectSwapCoin(key) {
  if (!started) return;
  const coin = coinByKey(key);
  if (!coin) return;
  // straight on the order for that coin
  flowStart = "buy";
  flowPath = [];
  choosePair(coin, false);
}

/** Another account (or none): nothing of the last one's swap stays on screen or goes into the next
 *  one's requests - its history, agreements, picked addresses, typed payout and tag, quote and
 *  created exchange (K audit 2026-11-24 #5). */
export function resetSwapsForAccount() {
  if (!started) return;
  closeAllSheets();
  // a ChangeNOW create of the last account's only files its exchange there (K 46bde0ad W1)
  changeNowSession = null;
  swapMode = null;
  endHistorySelect();
  loadState();
  agreementChecked = false;
  createState = { status: "idle", result: null, errorMessage: null };
  amountText = "";
  receiveAmountText = "";
  editedSide = "send";
  payoutAddressText = "";
  payoutExtraIdText = "";
  estimateState = IDLE_ESTIMATE;
  estimateToken += 1;
  if (estimateTimer) window.clearTimeout(estimateTimer);
  saleFrom = null;
  saleFromAnotherWallet = false;
  saleBalances = { key: "", at: 0, kasSompi: null, maxSompi: null };
  // a sale's address belongs to the account it was picked on (audit 2026-11-28 L7)
  sellSourceBySwapId.clear();
  sellFromState = null;
  toAddressOverrideIndex = null;
  payoutToChatting = false;
  flowStart = "home";
  flowPath = [];
  refreshToAddress();
  render();
}

/** Opens the flow where the Wallet asked (K SwapView Start): "buy" (Buy Kaspa with Crypto), "sell",
 *  "swapOther" (the Wallet's Swap, ChangeNOW's order; "swap" too), "history" or "home". A start from
 *  before Trestly closed (Buy kUSDT, Swap's kUSDT) opens Buy/Sell's home.
 *  `toChatting`: opened to fund the chatting address, so bought Kaspa is set to land there. */
export function openSwapFlow(start = "home", { toChatting = false } = {}) {
  if (!started) return;
  // whatever the last flow left waiting is let go first (K 5d9bb760: a new SwapView, the old gone)
  swapScreenClosed();
  const asked = start === "swap" ? "swapOther" : start;
  flowStart = ["buy", "sell", "history", "swapOther"].includes(asked) ? asked : "home";
  // the Wallet's Swap (K 5d9bb760 SwapMode): a coin on either side through ChangeNOW
  swapMode = flowStart === "swapOther" ? "other" : null;
  endHistorySelect();
  flowPath = [];
  toChattingStart = Boolean(toChatting);
  coinListState = { query: "", expanded: new Set() };
  clearCreatedSwap();
  // each flow picks its own address (audit 2026-11-29 #1)
  saleFrom = null;
  saleFromAnotherWallet = false;
  // the Wallet's Swap: a coin on either side, Kaspa bought to start with (K: the list's first coin, then KAS)
  if (flowStart === "swapOther") {
    preparePair(firstOtherCoin(), false);
    rescheduleEstimate();
  }
  render();
}
/** The Wallet's Swap's first coin (K SwapCoinChoiceList.everyCoin(includingKaspa: false)): USD Coin's
 *  first network, then Tether's, then the rest. */
function firstOtherCoin() {
  return sideCoinList()[1] || USDC_POLYGON;
}
/** Every coin the Wallet's Swap can put on a side, in the list's order (K everyCoin(includingKaspa:
 *  true)): Kaspa, USD Coin's and Tether's networks, then the rest. */
function sideCoinList() {
  return [KAS, ...PINNED_GROUP_TICKERS.flatMap((t) => CURATED_COINS.filter((c) => c.ticker === t)),
    ...CURATED_COINS.filter((c) => !GROUPED_TICKERS[c.ticker])];
}

export function initSwaps(dependencies) {
  deps = dependencies;
  rootEl = document.querySelector("[data-swaps-root]");
  if (!rootEl) return;
  started = true;
  loadState();
  refreshToAddress();
  probeAvailability();
  // Buy/Sell going out of sight is Swap closing (K 5d9bb760 onDisappear, M4): its tab screen hidden
  const screen = rootEl.closest?.("[data-app-tab-screen]");
  if (screen && typeof MutationObserver === "function") {
    let wasHidden = Boolean(screen.hidden);
    new MutationObserver(() => {
      const hidden = Boolean(screen.hidden);
      if (hidden && !wasHidden) swapScreenClosed();
      wasHidden = hidden;
    }).observe(screen, { attributes: true, attributeFilter: ["hidden"] });
  }

  rootEl.addEventListener("input", (event) => {
    const field = event.target.closest("[data-swap-field]");
    if (field) {
      if (field.readOnly) return;
      // Cleaned as every amount field is: "1,5" is 1.5, never 15 (K audit 2026-11-24 #3).
      const value = cleanSwapAmount(field.value);
      if (field.value !== value) field.value = value;
      // an amount changed: the last attempt's failure was about the old one (K 46bde0ad M1)
      clearSwapFailure();
      if (field.dataset.swapField === "send") {
        // "You Send" typed: the You Get figure is stale until the quote lands.
        amountText = value;
        editedSide = "send";
        receiveAmountText = "";
      } else {
        // "You Get" typed: the quote fills You Send with what that costs.
        receiveAmountText = value;
        editedSide = "get";
        amountText = "";
      }
      rescheduleEstimate();
      return;
    }
    const payout = event.target.closest("[data-swap-payout]");
    if (payout) {
      const had = Boolean(payoutAddressText.trim());
      payoutAddressText = payout.value;
      // Swap wakes once there's somewhere for the coin to go (K 46bde0ad hasPayoutAddress, M1)
      if (had !== Boolean(payoutAddressText.trim())) renderFormLight();
      return;
    }
    const tag = event.target.closest("[data-swap-payout-tag]");
    if (tag) payoutExtraIdText = tag.value;
  });
  rootEl.addEventListener("change", (event) => {
    if (event.target.closest("[data-swap-terms]")) { agreementChecked = event.target.checked; render(); }
  });
  rootEl.addEventListener("click", async (event) => {
    if (event.target.closest("[data-swap-retry]")) { availability = "checking"; render(); probeAvailability(); return; }
    if (event.target.closest("[data-swap-max]")) {
      // Max on a sale: what its From address can send after the network fee (K bbb15042)
      const max = asksSaleSource() ? currentSaleBalances().maxSompi : null;
      if (max == null || max <= 0n) return;
      amountText = kasTextFromSompi(max);
      editedSide = "send";
      receiveAmountText = "";
      const field = rootEl.querySelector('[data-swap-field="send"]');
      if (field) field.value = amountText;
      rescheduleEstimate();
      return;
    }
    if (event.target.closest("[data-swap-own-key-save]")) {
      const key = String(rootEl.querySelector("[data-swap-own-key]")?.value || "").trim();
      if (!PASTED_KEY_RE.test(key)) { pastedKeyError = "That doesn't look like a ChangeNOW API key - copy it again from your ChangeNOW account."; render(); return; }
      pastedKeyError = "";
      savePastedKey(key);
      availability = "on";
      render();
      rescheduleEstimate();
      return;
    }
    if (event.target.closest("[data-swap-own-key-change]")) {
      savePastedKey("");
      pastedKeyError = "";
      availability = "needs-key";
      render();
      return;
    }
    if (event.target.closest("[data-swap-back]")) {
      if (flowPath.length) flowPath.pop();
      else {
        flowStart = "home";
        // Buy/Sell switched off in Settings > Appearance > Kaspa Hub: the flow came from Wallet (or
        // the fund button, a chat's funding card), and Back from its first step goes back there, not
        // to Buy/Sell's own home (audit 2026-11-29, K sectionWithoutHub)
        if (deps.sectionSwitchedOff?.()) deps.leaveSwap?.();
      }
      render();
      return;
    }
    if (event.target.closest("[data-swap-done]")) {
      swapScreenClosed();
      swapMode = null;
      endHistorySelect();
      flowPath = [];
      flowStart = "home";
      deps.leaveSwap?.();
      render();
      return;
    }
    const startButton = event.target.closest("[data-swap-start]");
    if (startButton) { openSwapFlow(startButton.dataset.swapStart); return; }
    const group = event.target.closest("[data-swap-choice-group]");
    if (group) {
      const ticker = group.dataset.swapChoiceGroup;
      if (coinListState.expanded.has(ticker)) coinListState.expanded.delete(ticker); else coinListState.expanded.add(ticker);
      const list = rootEl.querySelector("[data-swap-choice-list]");
      if (list) list.innerHTML = renderCoinChoiceList(); else render();
      return;
    }
    const choice = event.target.closest("[data-swap-choice]");
    if (choice) {
      const coin = coinByKey(choice.dataset.swapChoice);
      if (coin) choosePair(coin, currentStep().kind === "sellCoin");
      return;
    }
    const sellFrom = event.target.closest("[data-swap-sell-from]");
    if (sellFrom) {
      const c = sellFromChoiceAt(Number(sellFrom.dataset.swapSellFrom));
      if (!c || c.blocked) return;
      // another address: the last attempt's failure was about the one before (K 46bde0ad)
      if (c.target.address !== saleTarget()?.address) clearSwapFailure();
      setSaleFrom(c.target);
      render();
      return;
    }
    if (event.target.closest("[data-swap-sell-continue]")) {
      if (!SELL_FROM_STEPS.has(currentStep().kind)) return;
      if (!hasValidSellPick({ target: saleTarget(), choices: sellFromRows().choices })) return;
      coinListState = { query: "", expanded: new Set() };
      flowPath.push({ kind: "sellCoin" });
      render();
      return;
    }
    // the exchange being made pays the address it was asked with (K 46bde0ad, L8)
    const destBusy = swapMode === "other" && currentStep().kind === "destination" && createState.status === "creating";
    if (destBusy && event.target.closest("[data-swap-dest-fresh], [data-swap-dest-choose], [data-swap-dest-chatting], [data-swap-dest-index]")) return;
    if (event.target.closest("[data-swap-dest-fresh]")) {
      clearSwapFailure();
      destinationChoosing = false;
      payoutToChatting = false;
      toAddressOverrideIndex = null;
      refreshToAddress();
      render();
      return;
    }
    if (event.target.closest("[data-swap-dest-choose]")) { destinationChoosing = true; render(); return; }
    if (event.target.closest("[data-swap-dest-chatting]")) {
      payoutToChatting = true;
      toAddressOverrideIndex = null;
      render();
      return;
    }
    const destIndex = event.target.closest("[data-swap-dest-index]");
    if (destIndex) {
      payoutToChatting = false;
      toAddressOverrideIndex = Number(destIndex.dataset.swapDestIndex);
      refreshToAddress();
      render();
      return;
    }
    if (event.target.closest("[data-swap-continue]")) {
      if (destinationChoosing && !payoutToChatting && toAddressOverrideIndex == null) return;
      // Swap > Other Cryptos into Kaspa: where it lands is picked, and its Swap makes the exchange
      // (K 5d9bb760 SwapDestinationStep(executes:))
      if (swapMode === "other" && currentStep().kind === "destination") { executeSwap(); return; }
      flowPath.push({ kind: "form" });
      rescheduleEstimate();
      render();
      return;
    }
    const copyAmount = event.target.closest("[data-swap-copy-amount]");
    if (copyAmount) {
      try { await deps.copyTextToClipboard(copyAmount.dataset.swapCopyAmount); deps.showToast?.("Amount copied"); } catch { /* clipboard refused */ }
      return;
    }
    const copySent = event.target.closest("[data-swap-copy-txid]");
    if (copySent && rootEl.contains(copySent)) {
      try { await deps.copyTextToClipboard(copySent.dataset.swapCopyTxid); deps.showToast?.("Transaction ID copied"); } catch { /* clipboard refused */ }
      return;
    }
    const sendKas = event.target.closest("[data-swap-send-kas]");
    if (sendKas) {
      sendDepositFromK(sendKas.dataset.swapSendKas);
      return;
    }
    const addPortfolio = event.target.closest("[data-swap-add-portfolio]");
    if (addPortfolio && rootEl.contains(addPortfolio)) {
      const swap = history.find((x) => x.id === addPortfolio.dataset.swapAddPortfolio);
      if (swap) openAddToPortfolio(swap);
      return;
    }
    if (event.target.closest("[data-swap-agree]")) {
      if (!agreementChecked) return;
      acceptAgreement();
      agreementChecked = false;
      render();
      rescheduleEstimate();
      return;
    }
    if (event.target.closest("[data-swap-not-now]")) { putOffAgreement(); return; }
    // what's sold, and from where, stays as asked while the exchange is being made
    if (asksSaleSource() && createState.status === "creating" && (event.target.closest("[data-swap-flip]") || event.target.closest("[data-swap-pick-side]"))) return;
    if (event.target.closest("[data-swap-flip]")) { flipDirection(); render(); return; }
    if (event.target.closest("[data-swap-create]")) {
      // Swap > Other Cryptos into Kaspa: where it lands is asked next, and that step's Swap makes the exchange (K
      // 5d9bb760). Selling Kaspa, From is on the order: the exchange is made here (K bbb15042)
      if (asksSaleSource() && (!hasSaleSource() || saleShortNow())) return;
      if (swapMode === "other" && isOrderStep(currentStep()) && !asksSaleSource()) {
        if (estimateState.status !== "success" || !agreements.changenow) return;
        // a coin that pays out elsewhere needs its address first, as the exchange would ask
        if (toCoin().ticker !== "kas" && !payoutAddressText.trim()) {
          deps.showToast?.(`Enter an address to receive the ${toCoin().displayName}.`);
          return;
        }
        flowPath.push({ kind: "destination" });
        render();
        return;
      }
      executeSwap();
      return;
    }
    if (event.target.closest("[data-swap-sale-from]")) { if (createState.status !== "creating") renderSaleSourceSheet(); return; }
    const pickSide = event.target.closest("[data-swap-pick-side]");
    if (pickSide) { openSideCoinPicker(pickSide.dataset.swapPickSide === "get" ? "get" : "pay"); return; }
    if (event.target.closest("[data-swap-pick-coin]")) {
      sheetState.coin = { query: "", expanded: new Set() };
      renderCoinPicker();
      return;
    }
    if (event.target.closest("[data-swap-change-address]")) { openAddressPicker(); return; }
    if (event.target.closest("[data-swap-open-spending]")) { deps.openSpendingAddresses?.(); return; }
    const copyTagButton = event.target.closest("[data-swap-copy-tag]");
    if (copyTagButton) { copyTag(copyTagButton.dataset.swapCopyTag); return; }
    const copy = event.target.closest("[data-swap-copy]");
    if (copy) { copyAddress(copy.dataset.swapCopy); return; }
    const copyId = event.target.closest("[data-swap-copy-id]");
    if (copyId) { copyExchangeId(copyId.dataset.swapCopyId); return; }
    const refresh = event.target.closest("[data-swap-refresh]");
    if (refresh) {
      const status = await refreshSwapStatus(refresh.dataset.swapRefresh);
      deps.showToast?.(status ? `Status: ${swapStatusName(status)}` : "Couldn't reach ChangeNOW - try again");
      render();
      return;
    }
    const open = event.target.closest("[data-swap-open]");
    if (open) { renderSwapDetails(open.dataset.swapOpen); return; }
    // Buy/Sell History's Select (K 5d9bb760)
    if (event.target.closest("[data-swap-history-select]")) {
      const on = !historySelecting;
      endHistorySelect();
      historySelecting = on && history.length > 0;
      render();
      return;
    }
    const toggle = event.target.closest("[data-swap-history-toggle]");
    if (toggle) {
      if (!historySelecting) return;
      const id = toggle.dataset.swapHistoryToggle;
      if (historySelected.has(id)) historySelected.delete(id); else if (history.some((x) => x.id === id)) historySelected.add(id);
      render();
      return;
    }
    if (event.target.closest("[data-swap-history-all]")) {
      if (!historySelecting) return;
      historySelected = historySelected.size === history.length ? new Set() : new Set(history.map((x) => x.id));
      render();
      return;
    }
    if (event.target.closest("[data-swap-history-delete]")) {
      if (!historySelecting) return;
      const ids = new Set([...historySelected].filter((id) => history.some((x) => x.id === id)));
      if (!ids.size) return;
      const owner = account();
      const ok = await confirmDialog({
        title: deleteSwapsTitle(ids.size),
        message: DELETE_SWAPS_MESSAGE,
        confirmLabel: "Delete",
        destructive: true,
      });
      // the account switched while it asked: that account's history isn't this one's
      if (!ok || account() !== owner) return;
      history = history.filter((x) => !ids.has(x.id));
      saveHistory();
      // done selecting; and with the last swap deleted, nothing left to select
      endHistorySelect();
      render();
    }
  });

  document.addEventListener("click", async (event) => {
    const backdrop = event.target.closest?.("[data-swap-sheet]");
    if (!backdrop || backdrop.hidden) return;
    const name = backdrop.dataset.swapSheet;
    if (event.target.closest("[data-swap-sheet-close]")) { closeSheet(name); return; }

    if (name === "sale-source") {
      const pick = event.target.closest("[data-swap-sale-pick]")?.dataset.swapSalePick;
      const target = pick === "other" ? null : sheetState["sale-source"]?.targets[Number(pick)];
      if (pick == null || target === undefined) return;
      closeSheet("sale-source");
      if (asksSaleSource()) setSaleSource(target);
      return;
    }

    if (name === "side-coin") {
      const st = sheetState["side-coin"];
      if (!st) return;
      const group = event.target.closest("[data-swap-side-group]");
      if (group) {
        const ticker = group.dataset.swapSideGroup;
        if (st.expanded.has(ticker)) st.expanded.delete(ticker); else st.expanded.add(ticker);
        renderSideCoinPicker();
        return;
      }
      const row = event.target.closest("[data-swap-side-coin]");
      if (row) {
        const key = row.dataset.swapSideCoin;
        const coin = key === "kas" ? KAS : coinByKey(key);
        const side = st.side;
        closeSheet("side-coin");
        if (coin) pickSideCoin(coin, side);
      }
      return;
    }

    if (name === "coin") {
      const group = event.target.closest("[data-swap-group]");
      if (group && sheetState.coin) {
        const ticker = group.dataset.swapGroup;
        if (sheetState.coin.expanded.has(ticker)) sheetState.coin.expanded.delete(ticker);
        else sheetState.coin.expanded.add(ticker);
        renderCoinPicker();
        return;
      }
      const coinRow = event.target.closest("[data-swap-coin]");
      if (coinRow) {
        const picked = coinByKey(coinRow.dataset.swapCoin);
        closeSheet("coin");
        if (picked) { setOtherCoin(picked); render(); }
      }
      return;
    }

    if (name === "address") {
      const st = sheetState.address;
      if (!st) return;
      if (event.target.closest("[data-swap-generate-address]")) {
        if (st.generating) return;
        st.generating = true;
        renderAddressPicker();
        try { await deps.revealNextSwapAddress(); } catch { /* the toast came from the reveal */ }
        const entries = await deps.listSpendingAddresses().catch(() => st.entries);
        if (sheetState.address !== st) return;
        st.entries = entries;
        st.generating = false;
        renderAddressPicker();
        return;
      }
      const row = event.target.closest("[data-swap-address]");
      if (row) {
        const entry = st.entries.find((e) => e.index === Number(row.dataset.swapAddress));
        if (entry) openAddressActions(entry);
      }
      return;
    }

    if (name === "address-actions") {
      const entry = sheetState["address-actions"]?.entry;
      if (!entry) return;
      if (event.target.closest("[data-swap-address-explorer]")) {
        closeSheet("address-actions");
        window.open(deps.explorerAddressUrl(entry.address), "_blank", "noopener,noreferrer");
        return;
      }
      if (event.target.closest("[data-swap-address-use]")) {
        closeSheet("address-actions");
        closeSheet("address");
        toAddressOverrideIndex = entry.index;
        refreshToAddress();
        render();
      }
      return;
    }

    if (name === "details") {
      const copyTagButton = event.target.closest("[data-swap-copy-tag]");
      if (copyTagButton) { copyTag(copyTagButton.dataset.swapCopyTag); return; }
      const copy = event.target.closest("[data-swap-copy]");
      if (copy) { copyAddress(copy.dataset.swapCopy); return; }
      const copyId = event.target.closest("[data-swap-copy-id]");
      if (copyId) { copyExchangeId(copyId.dataset.swapCopyId); return; }
      const copyTxid = event.target.closest("[data-swap-copy-txid]");
      if (copyTxid) {
        try { await deps.copyTextToClipboard(copyTxid.dataset.swapCopyTxid); deps.showToast?.("Transaction ID copied"); } catch { /* clipboard refused */ }
        return;
      }
      const refresh = event.target.closest("[data-swap-refresh]");
      if (refresh) {
        const st = sheetState.details;
        const isTrestly = history.some((s) => s.id === refresh.dataset.swapRefresh && s.provider === "trestly");
        if (!st || st.refreshing) return;
        st.refreshing = true;
        renderSwapDetails(st.id);
        const status = await refreshSwapStatus(refresh.dataset.swapRefresh);
        if (sheetState.details?.id === st.id && isSheetOpen("details")) {
          sheetState.details.refreshing = false;
          renderSwapDetails(st.id);
        }
        deps.showToast?.(status ? `Status: ${swapStatusName(status)}` : isTrestly ? "Couldn't reach the network - try again" : "Couldn't reach ChangeNOW - try again");
        render();
        return;
      }
      const addTo = event.target.closest("[data-swap-add-portfolio]");
      if (addTo) {
        const swap = history.find((s) => s.id === addTo.dataset.swapAddPortfolio);
        closeSheet("details");
        if (swap) openAddToPortfolio(swap);
      }
      return;
    }

    if (name === "portfolio") {
      const st = sheetState.portfolio;
      if (!st) return;
      const pick = event.target.closest("[data-swap-portfolio-pick]");
      if (pick && st.step === "pick") { openPortfolioDetails(pick.dataset.swapPortfolioPick); return; }
      const type = event.target.closest("[data-swap-pf-type]");
      if (type && st.details) { st.details.type = type.dataset.swapPfType; renderPortfolioSheet(); return; }
      if (event.target.closest("[data-swap-pf-back]")) { st.step = "pick"; st.details = null; renderPortfolioSheet(); return; }
      if (event.target.closest("[data-swap-pf-create]")) { createFirstPortfolio(); return; }
      if (event.target.closest("[data-swap-pf-confirm]")) confirmAddToPortfolio();
    }
  });
  document.addEventListener("input", (event) => {
    const search = event.target.closest?.("[data-swap-coin-search]");
    if (search && sheetState.coin) { sheetState.coin.query = search.value; renderCoinPicker({ keepSearchFocus: true }); }
    const sideSearch = event.target.closest?.("[data-swap-side-search]");
    if (sideSearch && sheetState["side-coin"]) { sheetState["side-coin"].query = sideSearch.value; renderSideCoinPicker({ keepSearchFocus: true }); }
    // Add to Portfolio's details, as typed: the total and Confirm follow, the fields stay
    // the first portfolio's name, as typed: Create Portfolio wakes once there is one (K 5213b7a2)
    if (sheetState.portfolio && !sheetState.portfolio.details && event.target.matches?.("[data-swap-pf-new-name]")) {
      sheetState.portfolio.newName = event.target.value;
      const create = sheetEls.get("portfolio")?.querySelector?.("[data-swap-pf-create]");
      if (create) create.disabled = !String(event.target.value || "").trim();
      return;
    }
    const details = sheetState.portfolio?.details;
    if (!details || !event.target.closest?.("[data-swap-sheet=\"portfolio\"]")) return;
    if (event.target.matches?.("[data-swap-pf-amount]")) details.amount = event.target.value;
    else if (event.target.matches?.("[data-swap-pf-price]")) { details.price = event.target.value; details.priceLoading = false; }
    else if (event.target.matches?.("[data-swap-pf-notes]")) details.notes = event.target.value;
    else if (event.target.matches?.("[data-swap-pf-date]")) {
      const when = new Date(event.target.value).getTime();
      if (Number.isFinite(when)) details.timestamp = when;
    } else return;
    syncPortfolioDetails();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const open = [...sheetEls.entries()].filter(([, el]) => !el.hidden && el.isConnected);
    if (!open.length) return;
    // The topmost one: the last in the page.
    open.sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    closeSheet(open[open.length - 1][0]);
  });

  render();
}
