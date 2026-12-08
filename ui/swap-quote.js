// ChangeNOW Swap: the coins, the API client and the quote logic (iOS SwapModels.swift,
// ChangeNowAPIClient.swift and SwapService's live quote, as they were at f94db5a^ with 4b9da6a and
// 2eebb70), brought up to K 5.4 (518fdc8c): kUSDT as a coin (Trestly's pool, not ChangeNOW), XRP
// destination tags, the answer checked against the request, cleaned amounts, status names. No DOM
// here, so tools/test-swap-quote.mjs and tools/test-swap-k54.mjs run it against a mocked ChangeNOW.
//
// The client never holds or sends an API key. Every call goes to the same-origin relay
// (tools/relay-guard.mjs), which attaches the server's key to exactly these four calls and drops
// any key header a page sends.

import { sanitizeAmountInput } from "../engine/amounts.js";

export const CHANGENOW_BASE = "https://api.changenow.io";

// ---------------------------------------------------------------------------
// Coins (iOS SwapModels.SwapCoin). KAS is always one side of the pair. Every (ticker, network)
// pair was checked against ChangeNOW's live /v2/exchange/currencies list on iOS; getting one
// wrong would send a payout to the wrong chain, so none of this is guessed.
// ---------------------------------------------------------------------------
export const KAS = Object.freeze({ ticker: "kas", network: "kas", displayName: "Kaspa" });
export const CURATED_COINS = Object.freeze([
  { ticker: "btc", network: "btc", displayName: "Bitcoin" },
  { ticker: "eth", network: "eth", displayName: "Ethereum" },
  { ticker: "sol", network: "sol", displayName: "Solana" },
  { ticker: "xrp", network: "xrp", displayName: "XRP" },
  { ticker: "bnb", network: "bsc", displayName: "BNB (BNB Smart Chain)" },
  { ticker: "trx", network: "trx", displayName: "TRON" },
  { ticker: "hype", network: "hyperevm", displayName: "Hyperliquid" },
  { ticker: "doge", network: "doge", displayName: "Dogecoin" },
  { ticker: "ltc", network: "ltc", displayName: "Litecoin" },
  { ticker: "zec", network: "zec", displayName: "Zcash" },
  { ticker: "xmr", network: "xmr", displayName: "Monero" },
  { ticker: "ada", network: "ada", displayName: "Cardano" },
  { ticker: "bch", network: "bch", displayName: "Bitcoin Cash" },
  { ticker: "etc", network: "etc", displayName: "Ethereum Classic" },
  { ticker: "usdt", network: "eth", displayName: "Tether (ERC20)" },
  { ticker: "usdt", network: "trx", displayName: "Tether (TRC20)" },
  { ticker: "usdt", network: "bsc", displayName: "Tether (BNB Smart Chain)" },
  { ticker: "usdt", network: "sol", displayName: "Tether (Solana)" },
  { ticker: "usdt", network: "matic", displayName: "Tether (Polygon)" },
  { ticker: "usdt", network: "arbitrum", displayName: "Tether (Arbitrum)" },
  { ticker: "usdt", network: "op", displayName: "Tether (Optimism)" },
  { ticker: "usdc", network: "matic", displayName: "USDC Coin (Polygon)" },
  { ticker: "usdc", network: "eth", displayName: "USDC Coin (Ethereum)" },
  { ticker: "usdc", network: "sol", displayName: "USDC Coin (Solana)" },
  { ticker: "usdc", network: "bsc", displayName: "USDC Coin (BNB Smart Chain)" },
  { ticker: "usdc", network: "algo", displayName: "USDC Coin (Algorand)" },
  { ticker: "usdc", network: "op", displayName: "USDC Coin (Optimism)" },
  { ticker: "usdc", network: "arbitrum", displayName: "USDC Coin (Arbitrum)" },
  { ticker: "usdc", network: "base", displayName: "USDC Coin (Base)" },
  { ticker: "usdc", network: "sui", displayName: "USDC Coin (Sui)" },
].map((coin) => Object.freeze(coin)));
/** iOS SwapService.otherCoin's default: USDC on Polygon (ChangeNOW's network code is "matic"). */
export const USDC_POLYGON = CURATED_COINS.find((c) => c.ticker === "usdc" && c.network === "matic");
/** Tickers with more than one network: one row in the picker that expands in place. */
export const GROUPED_TICKERS = Object.freeze({ usdt: "Tether", usdc: "USD Coin" });
/** USDC and USDT pinned as the picker's first two rows, in that order. */
export const PINNED_GROUP_TICKERS = Object.freeze(["usdc", "usdt"]);

/** kUSDT on Kaspa (K 5.4 `SwapCoin.kusdt`): swapped natively through Trestly's pool
 *  (engine/kusdt-trade.js), never through ChangeNOW, which doesn't list it. First in the picker. */
export const KUSDT_COIN = Object.freeze({ ticker: "kusdt", network: "kaspa-trestly", displayName: "kUSDT (Kaspa)" });

export function sameCoin(a, b) {
  return Boolean(a && b && a.ticker === b.ticker && a.network === b.network);
}

/** Swapped through Trestly's pool on Kaspa rather than ChangeNOW. */
export function isTrestlyCoin(coin) {
  return sameCoin(coin, KUSDT_COIN);
}

/** Every coin the picker can give back, by "ticker:network" (kUSDT included). */
export function coinByKey(key) {
  const [ticker, network] = String(key || "").split(":");
  if (ticker === KUSDT_COIN.ticker && network === KUSDT_COIN.network) return KUSDT_COIN;
  return CURATED_COINS.find((c) => c.ticker === ticker && c.network === network) || null;
}

// ---------------------------------------------------------------------------
// Tags (K audit 2026-11-24 #1): XRP's addresses are shared (ChangeNOW's deposit address, an
// exchange's) and tell payments apart by a destination tag sent with them. ChangeNOW's deposit for
// it comes with `payinExtraId`, which the deposit must carry, and a payout to an exchange may need
// one (`extraId`).
// ---------------------------------------------------------------------------

/** A coin whose payments carry a tag (iOS SwapCoin.needsMemo): XRP. */
export function needsMemo(coin) {
  return Boolean(coin && coin.ticker === "xrp" && coin.network === "xrp");
}

/** A payout tag K can send for this coin (iOS SwapCoin.isValidMemo): empty is fine (none); XRP's
 *  destination tag is a whole number below 2^32; any other memo is at most 100 characters. */
export function isValidMemo(coin, text) {
  const memo = String(text ?? "").trim();
  if (!memo) return true;
  if (needsMemo(coin)) return memo.length <= 10 && /^[0-9]+$/.test(memo) && BigInt(memo) <= 4_294_967_295n;
  return memo.length <= 100;
}

/** The payout tag to send for `coin`: the typed one trimmed, or null (none, or a coin without tags). */
export function payoutExtraIdFor(coin, text) {
  if (!needsMemo(coin)) return null;
  const memo = String(text ?? "").trim();
  return memo || null;
}

// ---------------------------------------------------------------------------
// Typed amounts (K audit 2026-11-24 #3): cleaned as every amount field is (engine/amounts.js
// sanitizeAmountInput): "1,5" is 1.5, never 15.
// ---------------------------------------------------------------------------

/** Digits and one decimal point, "," read as "." and at most `maxDecimals` decimals (8; kUSDT 6). */
export function cleanSwapAmount(text, maxDecimals = 8) {
  return sanitizeAmountInput(text, maxDecimals);
}

/** A decimal amount as an exact integer of 10^-`places` units (BigInt), or null. Takes ChangeNOW's
 *  numbers too, written however JSON gave them ("0.00123", 1e-7, "1.5E+3"); digits past `places`
 *  are cut. */
export function scaledAmount(value, places = 8) {
  if (value == null || value === "") return null;
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value).trim();
  const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m || (!m[1] && !m[2])) return null;
  let digits = `${m[1] || ""}${m[2] || ""}`;
  let point = (m[1] || "").length + (m[3] ? Number(m[3]) : 0);
  if (!Number.isFinite(point) || Math.abs(point) > 60) return null;
  if (point < 0) { digits = "0".repeat(-point) + digits; point = 0; }
  if (digits.length < point) digits = digits.padEnd(point, "0");
  const whole = digits.slice(0, point) || "0";
  const frac = digits.slice(point).padEnd(places, "0").slice(0, places);
  return BigInt(whole) * 10n ** BigInt(places) + BigInt(frac || "0");
}

// ---------------------------------------------------------------------------
// ChangeNOW's answer (K audit 2026-11-24 #6)
// ---------------------------------------------------------------------------

/**
 * Whether ChangeNOW created the exchange K asked for (iOS SwapService.answerMatches): the same
 * payout address (letter case aside: some networks write addresses either way) - which must be in
 * the answer -, the same coins on the same networks where it names them, a send amount within 1%
 * of the one asked (exact, in 10^-8 units), and the payout tag if it echoes one. Until it matches,
 * its deposit address isn't shown.
 */
export function answerMatches(response, { from, to, amountText, payoutAddress, extraId = null, refundAddress = null }) {
  const trimmed = (v) => (v == null ? "" : String(v).trim());
  const same = (answered, asked) => {
    const a = trimmed(answered);
    return !a || a.toLowerCase() === String(asked).toLowerCase();
  };
  const payout = trimmed(response?.payoutAddress);
  if (!payout || payout.toLowerCase() !== trimmed(payoutAddress).toLowerCase()) return false;
  if (!same(response.fromCurrency, from.ticker) || !same(response.toCurrency, to.ticker)) return false;
  if (!same(response.fromNetwork, from.network) || !same(response.toNetwork, to.network)) return false;
  if (response.fromAmount != null && response.fromAmount !== "") {
    const sent = scaledAmount(response.fromAmount);
    const asked = scaledAmount(amountText);
    if (sent == null || asked == null) return false;
    const diff = sent > asked ? sent - asked : asked - sent;
    if (diff * 100n > asked) return false;
  }
  // the refund address it echoes, if any, must be ours (K f5def5c8)
  const refund = trimmed(response.refundAddress);
  if (refundAddress && refund && refund.toLowerCase() !== trimmed(refundAddress).toLowerCase()) return false;
  const echoed = trimmed(response.payoutExtraId);
  if (extraId && echoed && echoed !== String(extraId)) return false;
  return true;
}

/** What the deposit asks for (audit 2026-11-29 #5): ChangeNOW's own `fromAmount` (answerMatches
 *  lets it differ from the typed one by up to 1%), as plain decimal text, rounded UP to `places`
 *  (8 for Kaspa: a send can't carry less than a sompi, and less would underpay); the typed amount
 *  when ChangeNOW names none or one that can't be read. */
export function changeNowFromAmountText(answered, typed, places = 18) {
  const fallback = String(typed ?? "");
  const exact = scaledAmount(answered, 40);
  if (exact == null || exact <= 0n) return fallback;
  const unit = 10n ** BigInt(40 - places);
  const v = (exact + unit - 1n) / unit;
  const scale = 10n ** BigInt(places);
  const frac = places > 0 ? (v % scale).toString().padStart(places, "0").replace(/0+$/, "") : "";
  return `${v / scale}${frac ? `.${frac}` : ""}`;
}

/** K's send of a swap's deposit, recorded on it (audit 2026-11-29 #2): the moment the node takes it
 *  (its txid), or as pending (`unconfirmed`, its txid if known) when the network never answered.
 *  Either way "Send KAS from K" gives way to it. True when the record changed. */
export function recordDepositSend(swap, { txid = null, unconfirmed = false } = {}) {
  if (!swap) return false;
  if (unconfirmed) {
    if (swap.kasSendTxId && !swap.kasSendUnconfirmed) return false; // already known sent
    swap.kasSendTxId = txid || swap.kasSendTxId || null;
    swap.kasSendUnconfirmed = true;
    return true;
  }
  if (swap.kasSendTxId && !swap.kasSendUnconfirmed && (!txid || swap.kasSendTxId === txid)) return false;
  swap.kasSendTxId = txid || "sent";
  delete swap.kasSendUnconfirmed;
  return true;
}

/** ChangeNOW's status in words (K audit 2026-11-24 #35). */
export function swapStatusName(status) {
  const names = {
    new: "New", waiting: "Waiting", confirming: "Confirming", exchanging: "Exchanging", sending: "Sending",
    finished: "Finished", failed: "Failed", refunded: "Refunded", verifying: "Verifying", expired: "Expired",
  };
  const key = String(status || "").toLowerCase();
  if (names[key]) return names[key];
  return key.replace(/(^|[\s_-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase()) || "New";
}

/** A ticker as people read it: "kUSDT", else upper case ("KAS", "USDC") (K b49a021d). */
export function displayTicker(ticker) {
  const t = String(ticker || "");
  return t.toLowerCase() === "kusdt" ? "kUSDT" : t.toUpperCase();
}

/** A kUSDT swap through Trestly's pool, as a Buy/Sell History entry (K b49a021d recordKusdtSwap):
 *  its Kaspa txid is its id, both addresses the one it traded from, the amounts as people type them,
 *  "finished" once the network accepted it, "sending" while it may still land. Null without a txid. */
export function kusdtSwapHistoryEntry({ txid, bought, confirmed, kasText, kusdtText, address, now = Date.now() }) {
  if (typeof txid !== "string" || !txid) return null;
  return {
    id: txid,
    fromTicker: bought ? "kas" : "kusdt", fromNetwork: "kaspa",
    toTicker: bought ? "kusdt" : "kas", toNetwork: "kaspa",
    fromAmount: bought ? kasText : kusdtText, toAmount: bought ? kusdtText : kasText,
    payinAddress: address, payoutAddress: address,
    status: confirmed ? "finished" : "sending",
    createdAt: now,
    kasSendTxId: txid,
    addedToPortfolio: false,
    provider: "trestly",
  };
}

/** Plain decimal text for a quoted amount: up to 8 places, trailing zeros trimmed, never scientific
 *  notation (iOS SwapService.formatQuotedAmount). Shown in the card and, for a "You Get" quote,
 *  sent back to ChangeNOW as the send amount the exchange is created with. */
export function formatQuotedAmount(value) {
  let text = Number(value).toFixed(8);
  while (text.endsWith("0")) text = text.slice(0, -1);
  if (text.endsWith(".")) text = text.slice(0, -1);
  return text;
}

/** "1234567.5" as "1,234,567.5": the whole part grouped, the decimals as they are. */
function groupedDecimal(text) {
  const [whole, frac] = String(text).split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac != null ? `.${frac}` : ""}`;
}

/** A saved swap amount ("12.50000000", "0.26") as people read it (K 46bde0ad swapAmountText, audit
 *  2026-12-01-2 L39: history rows, details and the rate were always eight places): no trailing
 *  zeros, up to eight places, grouped. Text that isn't a plain number is shown as it is. */
export function swapAmountText(text) {
  const raw = String(text ?? "");
  const plain = raw.trim();
  if (!plain || !/^[0-9.]+$/.test(plain)) return raw;
  const value = Number(plain);
  if (!Number.isFinite(value)) return raw;
  const dot = plain.indexOf(".");
  // already short enough: as typed (a KAS amount keeps its exact sompi), only trimmed
  if (dot >= 0 && plain.length - dot - 1 <= 8) {
    let trimmed = plain;
    while (trimmed.endsWith("0")) trimmed = trimmed.slice(0, -1);
    if (trimmed.endsWith(".")) trimmed = trimmed.slice(0, -1);
    return groupedDecimal(trimmed || "0");
  }
  if (dot < 0) return groupedDecimal(plain);
  return groupedDecimal(formatQuotedAmount(value));
}

/** ChangeNOW's actual amount (`amountFrom` / `amountTo` of exchange/by-id) as the history stores it:
 *  plain digits, up to eight places, no grouping or exponent (K 46bde0ad SwapService.amountText,
 *  audit 2026-12-01-3 W5). Lenient as K's ChangeNowNumber: a number or a numeric string; null for
 *  anything else, or for nothing above zero, so an odd value never replaces the quote's. */
export function changeNowFinalAmount(value) {
  if (value == null || typeof value === "boolean") return null;
  const n = typeof value === "number" ? value : (/^\s*[0-9.eE+-]+\s*$/.test(String(value)) ? Number(String(value).trim()) : NaN);
  if (!Number.isFinite(n) || n <= 0) return null;
  const text = formatQuotedAmount(n);
  return text === "0" ? null : text;
}

/** Rounds up at the eighth place, so a payout errs toward the target, not under it. */
function ceil8(value) {
  return Math.ceil(value * 100_000_000) / 100_000_000;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** What the swap screen shows when this site has no ChangeNOW key (the relay's 503). */
export const SWAP_UNAVAILABLE_TITLE = "Swap is not available right now";

export class SwapUnavailableError extends Error {
  constructor() {
    super(`${SWAP_UNAVAILABLE_TITLE}.`);
    this.name = "SwapUnavailableError";
    this.unavailable = true;
  }
}

/** The minimum in ChangeNOW's refusal of too small an amount, or null (K bbb15042 changeNowMessage). */
export function leastAmountIn(body) {
  try {
    const answer = JSON.parse(String(body || ""));
    const least = Number(answer?.error === "deposit_too_small" ? answer.payload?.range?.minAmount : NaN);
    return Number.isFinite(least) && least > 0 ? least : null;
  } catch { return null; }
}
/** iOS ChangeNowError.httpError: ChangeNOW's 4xx bodies carry the real reason, so the first 300
 *  characters of the body go into the message rather than a bare status code. */
export class ChangeNowError extends Error {
  constructor(status, body = "") {
    const text = String(body || "").slice(0, 300);
    super(text ? `ChangeNOW error (${status}): ${text}` : `ChangeNOW error (${status}).`);
    this.name = "ChangeNowError";
    this.status = status;
    this.leastAmount = leastAmountIn(text);
  }
}

// ---------------------------------------------------------------------------
// ChangeNOW v2 client (iOS ChangeNowAPIClient)
// ---------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {function} options.fetchImpl  (url, init) => Promise<Response>
 * @param {function} [options.urlFor]   (absoluteChangeNowUrl) => the URL actually fetched (the relay)
 * @param {number}   [options.timeoutMs] per request (iOS: 20 s, so a quote fails fast enough to retry)
 */
export function createChangeNowClient({ fetchImpl, urlFor = (url) => url, timeoutMs = 20_000 } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("createChangeNowClient needs fetchImpl");

  async function request(path, { query = null, method = "GET", body = null } = {}) {
    const url = new URL(`${CHANGENOW_BASE}${path}`);
    if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      // Never a key header: the relay adds the server's, and only to these calls.
      const headers = { Accept: "application/json" };
      if (body) headers["Content-Type"] = "application/json";
      const response = await fetchImpl(urlFor(url.toString()), {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: controller?.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        if (response.status === 503 && String(response.headers?.get?.("x-kachat-swap") || "") === "unavailable") {
          throw new SwapUnavailableError();
        }
        // The relay's own per-client swap limit (tools/relay-guard.mjs), not ChangeNOW's.
        if (response.status === 429 && text.trim() === "Too many swap requests") {
          throw new Error("Too many swap requests. Try again in a minute.");
        }
        throw new ChangeNowError(response.status, text);
      }
      return text ? JSON.parse(text) : {};
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("The request timed out.");
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const pair = (from, to) => ({
    fromCurrency: from.ticker, fromNetwork: from.network, toCurrency: to.ticker, toNetwork: to.network,
  });

  return {
    /** A live quote: how much `to` a given `fromAmount` converts to right now. */
    estimate: (from, to, fromAmount) => request("/v2/exchange/estimated-amount", {
      query: { ...pair(from, to), fromAmount, flow: "standard" },
    }),
    /** The smallest `fromAmount` ChangeNOW takes for this pair on the standard flow. */
    minAmount: async (from, to) => {
      const response = await request("/v2/exchange/min-amount", { query: { ...pair(from, to), flow: "standard" } });
      const min = Number(response?.minAmount);
      if (!Number.isFinite(min)) throw new Error("ChangeNOW did not return a minimum for this pair.");
      return min;
    },
    /** Opens an exchange; its payinAddress is where the "from" coin has to arrive. `extraId` is the
     *  payout's tag (XRP's destination tag, ChangeNOW v2's `extraId`), left out of the body when
     *  there is none (K audit 2026-11-24 #1). `refundAddress`: where ChangeNOW refunds a failed
     *  Kaspa sale, one of the account's regular addresses (K 09c9e601, audit 2026-11-28 L6), left
     *  out when there is none. */
    create: (from, to, fromAmount, address, extraId = null, refundAddress = null) => request("/v2/exchange", {
      method: "POST",
      body: {
        ...pair(from, to), fromAmount, address, ...(extraId ? { extraId: String(extraId) } : {}),
        ...(refundAddress ? { refundAddress: String(refundAddress) } : {}), flow: "standard",
      },
    }),
    /** Status of an exchange created earlier. */
    status: (id) => request("/v2/exchange/by-id", { query: { id } }),
  };
}

// ---------------------------------------------------------------------------
// Quotes (iOS SwapService.rescheduleEstimate / linearQuote / reverseQuote)
// ---------------------------------------------------------------------------

/**
 * Both directions of the live quote.
 *
 * "You Send" typed: one direct quote; its toAmount fills "You Get".
 * "You Get" typed: ChangeNOW has no reverse quote on the standard flow ("unsupported now in
 * standard flow"), but a standard-flow quote is a straight line in the send amount (the rate after
 * the deposit fee, the withdrawal fee off the top). The pair's line is pinned from the minimum and
 * two direct quotes at 2x and 20x it (cached a minute), solved for the target, and the answer
 * confirmed with a real direct quote at that amount - its toAmount is what ChangeNOW itself says
 * lands. One refinement when the confirmation is more than 0.2% off. A target the pair's minimum
 * cannot reach fails with what the minimum gets instead.
 */
export function createSwapQuoter(client, { now = () => Date.now(), ttlMs = 60_000 } = {}) {
  const lines = new Map(); // "from>to" -> { slope, intercept, minFrom, fetchedAt }

  async function linearQuote(from, to) {
    const key = `${from.ticker}/${from.network}>${to.ticker}/${to.network}`;
    const cached = lines.get(key);
    if (cached && now() - cached.fetchedAt < ttlMs) return cached;
    const minFrom = await client.minAmount(from, to);
    // Two probes well inside the accepted range, a decade apart so fee rounding cannot tilt the slope.
    const lowFrom = minFrom * 2;
    const highFrom = minFrom * 20;
    const [low, high] = await Promise.all([
      client.estimate(from, to, formatQuotedAmount(lowFrom)),
      client.estimate(from, to, formatQuotedAmount(highFrom)),
    ]);
    const lowX = Number(low?.fromAmount ?? lowFrom);
    const highX = Number(high?.fromAmount ?? highFrom);
    const slope = (Number(high?.toAmount) - Number(low?.toAmount)) / (highX - lowX);
    if (!(slope > 0) || !Number.isFinite(slope)) throw new Error("ChangeNOW returned an unusable rate for this pair");
    const line = { slope, intercept: Number(low.toAmount) - slope * lowX, minFrom, fetchedAt: now() };
    lines.set(key, line);
    return line;
  }

  async function reverseQuote(from, to, target) {
    const line = await linearQuote(from, to);
    let sendAmount = ceil8((target - line.intercept) / line.slope);
    if (!(sendAmount >= line.minFrom)) {
      const minTo = line.slope * line.minFrom + line.intercept;
      throw new Error(`Minimum you can get is about ${formatQuotedAmount(minTo)} ${to.displayName}`);
    }
    let confirmed = await client.estimate(from, to, formatQuotedAmount(sendAmount));
    if (Math.abs(Number(confirmed?.toAmount) - target) / target > 0.002) {
      sendAmount += (target - Number(confirmed.toAmount)) / line.slope;
      sendAmount = Math.max(line.minFrom, ceil8(sendAmount));
      confirmed = await client.estimate(from, to, formatQuotedAmount(sendAmount));
    }
    return confirmed;
  }

  /**
   * One quote for what the person typed. `side` is "send" (typed under You Send) or "get" (typed
   * under You Get). Resolves { fromAmount, toAmount, sendText, getText }: both figures are
   * ChangeNOW's, and the typed card's text comes back as it was typed.
   */
  async function quote({ side, from, to, amountText }) {
    const typed = String(amountText ?? "").trim();
    const amount = Number(typed);
    if (!typed || !Number.isFinite(amount) || amount <= 0) throw new Error("Enter an amount");
    const response = side === "get"
      ? await reverseQuote(from, to, amount)
      : await client.estimate(from, to, typed);
    const fromAmount = Number(response?.fromAmount ?? (side === "get" ? NaN : amount));
    const toAmount = Number(response?.toAmount);
    if (!Number.isFinite(fromAmount) || !Number.isFinite(toAmount)) throw new Error("ChangeNOW returned an unusable rate for this pair");
    return {
      fromAmount,
      toAmount,
      sendText: side === "get" ? formatQuotedAmount(fromAmount) : typed,
      getText: side === "get" ? typed : formatQuotedAmount(toAmount),
    };
  }

  return { quote, reverseQuote, linearQuote, clearCache: () => lines.clear() };
}

/** The rate line under the cards (iOS rateText): "1 X ≈ 0.12345678 Y", from the quote itself;
 *  trailing zeros trimmed and grouped (K 46bde0ad, audit 2026-12-01-2 L39: it was always eight
 *  places). */
export function rateLine({ fromAmount, toAmount, fromLabel, toLabel }) {
  if (!(Number(fromAmount) > 0)) return "N/A";
  return `1 ${fromLabel} ≈ ${swapAmountText(formatQuotedAmount(Number(toAmount) / Number(fromAmount)))} ${toLabel}`;
}

/** What a finished swap adds to a portfolio (iOS SwapService.portfolioPrefill): a buy when KAS came
 *  in, a sell when it went out, the other coin's amount as its value. Null when the amounts can't
 *  be read. */
export function portfolioPrefill(swap) {
  const kasReceived = swap?.toTicker === "kas";
  const kasText = kasReceived ? swap?.toAmount : swap?.fromAmount;
  const otherText = kasReceived ? swap?.fromAmount : swap?.toAmount;
  const amountKas = kasText === "" || kasText == null ? NaN : Number(kasText);
  const otherAmount = otherText === "" || otherText == null ? NaN : Number(otherText);
  if (!Number.isFinite(amountKas) || !Number.isFinite(otherAmount)) return null;
  // A dollar stablecoin's amount is US dollars; any other coin's (BTC, ETH...) is no price at all:
  // that entry goes in unpriced, and Portfolio's backfill prices it by its date (K e0ecf6ec
  // SwapService.portfolioPrefill: it used to record the coin's amount as money).
  const dollar = isDollarTicker(kasReceived ? swap?.fromTicker : swap?.toTicker);
  return {
    type: kasReceived ? "buy" : "sell",
    amountKas,
    fiatValue: dollar ? otherAmount : 0,
    fiatCurrency: dollar ? "usd" : null,
    timestamp: Number(swap.createdAt) || Date.now(),
    notes: swap?.provider === "trestly" ? `kUSDT swap (Trestly) ${swap.id}` : `ChangeNOW swap ${swap.id}`,
  };
}

/** Tickers whose amount is a US dollar figure (K e0ecf6ec isDollarTicker): kUSDT, DAI and ChangeNOW's
 *  USDT / USDC on any network. */
export function isDollarTicker(ticker) {
  const t = String(ticker || "").toLowerCase();
  return t === "kusdt" || t === "dai" || t.startsWith("usdt") || t.startsWith("usdc");
}

/** The key a ChangeNOW swap is recorded under in a portfolio (iOS PortfolioViewModel.swapSourceTxId):
 *  namespaced so it can never collide with a Kaspa txid. */
export function swapSourceTxId(swapId) {
  return `changenow:${swapId}`;
}
