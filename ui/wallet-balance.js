import { kasExact8Text, kasTextFromSompi, groupedAmountText, usesCommaDecimal } from "../engine/amounts.js";

// The Wallet tab's numbers (iOS bfe9f022 WalletView), without a DOM, for
// tools/test-wallet-balance.mjs. Amounts are BigInt sompi, null while unknown. Unknown is never 0:
// a read that failed shows as a dash, not as an empty wallet.

/** Both parts or nothing: a total missing one of them would read as the whole balance. */
export function walletTotalSompi(chattingSompi, spendingSompi) {
  if (chattingSompi == null || spendingSompi == null) return null;
  return BigInt(chattingSompi) + BigInt(spendingSompi);
}

/**
 * The spending total after a read. `readSompi` is null when the read failed, and that leaves the
 * previous total in place: a few seconds stale reads better than a figure that vanishes because
 * one request timed out.
 */
export function spendingTotalAfterRead(previousSompi, readSompi) {
  return readSompi ?? previousSompi ?? null;
}

/** One batched read's per-address balances added up (Numbers from the node's answer). */
export function sumBalancesSompi(balances) {
  let sompi = 0n;
  for (const value of balances) sompi += BigInt(Math.round(Number(value) || 0));
  return sompi;
}

/** Manage Addresses' Total Balance card (audit 2026-11-29 wallet 2): Chatting, Spending and Total
 *  in BigInt sompi. `entrySompis`: every revealed spending address's balance, null (or undefined)
 *  while unknown. One unknown address makes Spending unknown, and either part unknown makes the
 *  Total unknown: a partial sum would read as the whole wallet. No addresses at all is 0. */
export function addressListTotals(chattingSompi, entrySompis = []) {
  let spending = 0n;
  for (const value of entrySompis) {
    if (value == null) { spending = null; break; }
    try { spending += BigInt(value); } catch { spending = null; break; }
  }
  const chatting = chattingSompi == null ? null : BigInt(chattingSompi);
  return { chatting, spending, total: walletTotalSompi(chatting, spending) };
}

/** `format` for a known amount, the dash for an unknown one. */
export function walletAmountText(sompi, format) {
  return sompi == null ? "--" : format(sompi);
}

/** Currencies written without minor units (audit 2026-11-29 wallet 9): "¥1,235", never "¥1,234.56".
 *  K's list word for word (K e0ecf6ec CurrencyFormat.currencyMinorUnits): of the currencies the app
 *  offers (Settings > Currency, the same as K's AppCurrency), the yen, won and rupiah. */
export const ZERO_DECIMAL_CURRENCIES = Object.freeze(new Set(["jpy", "krw", "idr"]));

/** The places a fixed fiat figure gets in `currency`: none for a zero-decimal one, else `decimals`. */
export function fiatDecimalsFor(currency, decimals = 2) {
  return ZERO_DECIMAL_CURRENCIES.has(String(currency || "").toLowerCase()) ? 0 : decimals;
}

/** A fiat figure to the cent ("$0.14", "$1,234.50"; 8 places for bitcoin), as K's Wallet card and
 *  address cards show it (K 01f71184 formatFiatAmount's default: the Wallet card had "$0.1399"
 *  beside "$0.14" on Manage Addresses). "" for a value that isn't a number. `currency`: a
 *  zero-decimal one is whole units ("¥15"). A value that rounds to nothing has no minus sign. */
export function fiatFixedText(value, symbol, { decimals = 2, locale = undefined, currency = "" } = {}) {
  const v = Number(value);
  if (!Number.isFinite(v)) return "";
  decimals = fiatDecimalsFor(currency, decimals);
  const text = Math.abs(v).toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${v < 0 && text.replace(/[^1-9]/g, "") ? "-" : ""}${symbol}${text}`;
}

/** How this browser writes numbers, read once (as ui/grouped-amount.js does): "1,234.5", or
 *  "1 234,5" where "," is the decimal point (K KaspaAmountEntry.grouped). */
const CARD_STYLE = { commaDecimal: usesCommaDecimal(typeof navigator !== "undefined" ? navigator.language : undefined) };

/** An address card's balance (K 01f71184 ManagedAddressCardAmount): all eight decimals, grouped the
 *  way this browser writes numbers ("1,234.50000000 KAS", K KaspaUnit.groupedExact), exact (BigInt,
 *  never a Double's %.8f), but an empty address reads "0 KAS", not "0.00000000 KAS"; "-- KAS" while
 *  it isn't known. `kas` is a KAS number or text. */
export function addressCardKasText(kas, unit = "KAS", style = CARD_STYLE) {
  if (kas === null || kas === undefined || kas === "") return `-- ${unit}`;
  const exact = kasExact8Text(kas);
  if (exact === "--") return `-- ${unit}`;
  return `${/^0\.0+$/.test(exact) ? "0" : groupedAmountText(exact, style)} ${unit}`;
}

/** A Total Balance card (K 5.6 KaspaAddressBalanceCard, 47463893: KaspaUnit.groupedAmount): trailing zeros dropped,
 *  grouped ("1,234.5 KAS", "0 KAS"), as its Chatting / Spending parts; "-- KAS" while unknown. BigInt sompi. */
export function totalCardKasText(sompi, unit = "KAS", style = CARD_STYLE) {
  if (sompi == null) return `-- ${unit}`;
  return `${groupedAmountText(kasTextFromSompi(sompi), style)} ${unit}`;
}

/** The Total Balance card's Chatting / Spending parts (K KaspaUnit.groupedAmount): trailing zeros
 *  dropped, grouped ("1,234.5 KAS", "0 KAS"); "--" while unknown. BigInt sompi. */
export function totalPartKasText(sompi, unit = "KAS", style = CARD_STYLE) {
  if (sompi == null) return "--";
  return `${groupedAmountText(kasTextFromSompi(sompi), style)} ${unit}`;
}

/** A card's balance text back to KAS (its worth line is drawn from it): NaN when it isn't one. */
export function kasFromCardText(text, style = CARD_STYLE) {
  const value = String(text ?? "");
  if (!/[0-9]/.test(value) || value.trim().startsWith("--")) return NaN;
  const digits = value.replace(/[^0-9.,]/g, "");
  return Number(style.commaDecimal ? digits.replace(/\./g, "").replace(",", ".") : digits.replace(/,/g, ""));
}
