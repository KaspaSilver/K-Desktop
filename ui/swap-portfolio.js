// Add to Portfolio for a swap (K 5d9bb760, owner 2026-12-01): the same two steps as a transaction's
// (K AddToPortfolioSheet with SwapService.portfolioCandidate, as Desktop's Cold Storage has them):
// which portfolio, then the type, amount, price, date and note to check over. A dollar swap brings
// its own price when the app counts in dollars, else the day's price is looked up. Buy/Sell
// History's big Add to Portfolio reads whether a portfolio holds the swap now, so an entry deleted
// in Portfolio can be added again (K SwapService.swapKeysInPortfolios).
// Pure, so tools/test-ios-5d9bb760-swap.mjs runs it in plain node; ui/swaps.js draws the sheet.

import { portfolioPrefill, swapSourceTxId } from "./swap-quote.js";
import { swapKaspaTxIds } from "./portfolio-swap-keys.js";

export const SWAP_PORTFOLIO_TEXT = Object.freeze({
  title: "Add to Portfolio",
  added: "Added to Portfolio",
  whichPortfolio: "Which portfolio?",
  // K's words, as K has them (AddToPortfolioSheet: the same sheet as a transaction's)
  detailsTitle: "Transaction Details",
  swapSection: "Swap",
  sourceNote: "Recorded with the row, so this transaction is recognised if you add it again.",
  alreadyAdded: "Already added",
  current: "Current",
  unreadable: "Couldn't read this swap's amounts",
});

/** The swap as Add to Portfolio's two steps take it (K SwapService.portfolioCandidate), or null when
 *  its amounts can't be read. `currency`: the app's (lower case). Your own address on the Kaspa side:
 *  where bought Kaspa landed, or (Trestly) the address that traded; a ChangeNOW sale's pay-in
 *  address is ChangeNOW's, so none. */
export function swapPortfolioCandidate(swap, { currency = "usd" } = {}) {
  const prefill = portfolioPrefill(swap);
  if (!prefill || !(prefill.amountKas > 0)) return null;
  const kasReceived = swap.toTicker === "kas";
  const address = kasReceived ? String(swap.payoutAddress || "") : (swap.provider === "trestly" ? String(swap.payinAddress || "") : "");
  const pricePerKas = prefill.fiatCurrency && prefill.fiatCurrency === String(currency || "").toLowerCase() && prefill.fiatValue > 0
    ? prefill.fiatValue / prefill.amountKas
    : null;
  return {
    swapId: String(swap.id),
    // what the Swap section shows: ChangeNOW's exchange id, or the Trestly trade's Kaspa txid
    shownId: String(swap.id),
    sourceTxId: swapSourceTxId(swap.id),
    address,
    amountKas: prefill.amountKas,
    type: prefill.type,
    timestamp: prefill.timestamp,
    pricePerKas,
    notes: prefill.notes,
  };
}

/** Whether a portfolio of this account holds the swap now (`idsContaining(sourceTxId)` answers the
 *  portfolios holding that key, ui/portfolio.js portfolioIdsContainingTx). */
export function swapInPortfolio(swapId, idsContaining) {
  try { return (idsContaining?.(swapSourceTxId(swapId))?.size || 0) > 0; } catch { return false; }
}

/** Every key a portfolio may hold this swap under: its swap key (`changenow:<id>`), then its Kaspa
 *  transactions (K 46bde0ad SwapService.kaspaTxIds, audit 2026-12-01-2 M11: a Trestly trade's id is
 *  its Kaspa txid, a ChangeNOW sale K paid has its deposit's; ui/portfolio-swap-keys.js). */
export function swapPortfolioKeys(swap) {
  return [swapSourceTxId(swap.id), ...swapKaspaTxIds(swap)];
}

/** The portfolios holding the swap under any of its keys (`idsContaining(key)`: ui/portfolio.js
 *  portfolioIdsContainingTx): Add to Portfolio's duplicate flag (M11). */
export function swapPortfolioIdsHolding(swap, idsContaining) {
  const ids = new Set();
  if (!swap) return ids;
  for (const key of swapPortfolioKeys(swap)) {
    try { for (const id of idsContaining?.(key) || []) ids.add(id); } catch { /* none under that key */ }
  }
  return ids;
}

/** Whether a portfolio holds the swap now, under its swap key or one of its Kaspa transactions
 *  (K 46bde0ad SwapService.isInPortfolio, M11): Buy/Sell History's and Purchase Complete's Add to
 *  Portfolio stay off either way. */
export function swapHeldUnderAnyKey(swap, idsContaining) {
  return swapPortfolioIdsHolding(swap, idsContaining).size > 0;
}

/** K AddToPortfolioSheet.trimmed: fixed decimals with trailing zeros dropped down to two. */
export function trimmedDecimal(value, maxDecimals = 8) {
  let text = Number(value || 0).toFixed(maxDecimals);
  while (text.endsWith("0") && (text.split(".")[1]?.length || 0) > 2) text = text.slice(0, -1);
  return text;
}

/** The details step's starting values (K AddToPortfolioSheet.prefill). `priceLoading`: the day's
 *  price is still to be looked up (none came with the swap). */
export function swapPortfolioDetails(candidate, portfolio) {
  return {
    portfolioId: portfolio.id,
    portfolioName: portfolio.name,
    type: candidate.type === "sell" ? "sell" : "buy",
    amount: trimmedDecimal(candidate.amountKas),
    price: candidate.pricePerKas != null ? trimmedDecimal(candidate.pricePerKas, 6) : "",
    priceLoading: candidate.pricePerKas == null,
    timestamp: Number(candidate.timestamp) || Date.now(),
    notes: candidate.notes || "",
  };
}

/** What Confirm records (ui/portfolio.js addTransactionToPortfolio), or null while the amount isn't
 *  a positive number. `parse`: the portfolio's own reader of typed numbers. Priced in the app's
 *  currency, as the price was looked up in it or brought in it. */
export function swapPortfolioRecord(details, candidate, parse = Number) {
  const read = (text) => { const v = parse(String(text ?? "")); return Number.isFinite(v) ? v : null; };
  const amount = read(details?.amount);
  if (!details || !candidate || !(amount > 0)) return null;
  const price = read(details.price);
  const notes = String(details.notes || "").trim();
  return {
    type: details.type,
    amountKas: amount,
    fiatValue: price == null ? 0 : amount * price,
    timestamp: details.timestamp,
    notes: notes || null,
    sourceTxId: candidate.sourceTxId,
    sourceAddress: candidate.address || null,
  };
}

/** What is about to be recorded, under the portfolios (K AddToPortfolioSheet.summaryLine): "Received
 *  1,234.5 KAS on Dec 1, 2026, 3:04 PM"; a sale is Sent. */
export function swapPortfolioSummary(candidate, { unit = "KAS", locale = undefined } = {}) {
  const direction = candidate.type === "sell" ? "Sent" : "Received";
  const kas = Number(candidate.amountKas || 0).toLocaleString("en-US", { maximumFractionDigits: 4 });
  const when = new Date(Number(candidate.timestamp) || Date.now())
    .toLocaleString(locale, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return `${direction} ${kas} ${unit} on ${when}`;
}

/** "This transaction is already in <portfolio>. Adding it again will double-count it." */
export function alreadyInPortfolioText(name) {
  return `This transaction is already in ${name || "this portfolio"}. Adding it again will double-count it.`;
}
