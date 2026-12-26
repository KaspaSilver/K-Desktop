// K iOS 5d9bb760 (Wallet: Send, Receive, Swap, Buy; Buy/Sell History's tools; audit 2026-12-01
// M3, M4, L4, L5, L7, L8), the Swap and Buy part, on Desktop. Pure logic from ui/swap-start.js and
// ui/swap-portfolio.js, the flow in ui/swaps.js run against stubs (nothing reaches a network, no
// exchange is made), and the wiring in ui/app.js and index.html read as text. Covers:
//   - the Wallet's row is Send, Receive, Swap, Buy (Buy on the right), each asking first in a
//     full-height step sheet: Swap "What do you want to swap?" (Kaspa with kUSDT, Kaspa with Other
//     Cryptos), Buy "What do you want to buy?" (the two debit card rows; on testnet the mainnet-only
//     line), in K's words;
//   - Swap > kUSDT: "Which address do you want to swap with?", then the order titled Swap with the
//     flip; Swap > Other Cryptos: the order first, a coin picker on either side with Kaspa always one
//     of them, the flip, then "Where should your Kaspa land?" / "Where are you selling from?" whose
//     button is Swap; Done at the top right, no back arrow on their first screens;
//   - Buy/Sell History: its count on the Wallet card, Select (Select All / Deselect All, Delete,
//     confirmed, one or many), Done at the top right, no trash per row;
//   - a finished swap's details: a big Add to Portfolio first, "Added to Portfolio" (off) while a
//     portfolio holds it, back on once that entry is gone; Add to Portfolio's two steps;
//   - M4: closing Swap declines its kUSDT approval (swapScreenClosed); L8: kUSDT amounts keep 6
//     decimals.
// Desktop has no in-app card purchase (Trestly's page opens in a new tab) and no site wallet, so
// L5's order hold and L7's Permit, Sign and Connect sheets have no counterpart here; M3 was already
// refused in engine/kusdt-trade.js (refuseCoinsInUse).
// Run from the repo root:
//
//   node tools/test-ios-5d9bb760-swap.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const read = (...p) => readFileSync(join(repo, ...p), "utf8");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// --- Pure rules ---------------------------------------------------------------------------------
const ST = await import("../ui/swap-start.js");
const SF = await import("../ui/swap-sell-from.js");

await check("K's words: Swap's and Buy's sheets", () => {
  assert.equal(ST.WALLET_SWAP_TEXT.title, "Swap");
  assert.equal(ST.WALLET_SWAP_TEXT.question, "What do you want to swap?");
  assert.deepEqual(ST.walletSwapChoices().map((c) => [c.id, c.title, c.subtitle, c.icon]), [
    ["kusdt", "Kaspa with kUSDT", "Swap between Kaspa and kUSDT, right on one of your addresses.", "kusdt"],
    ["other", "Kaspa with Other Cryptos", "Swap between Kaspa and Bitcoin, Ethereum, USDT and more.", "kaspa"],
  ]);
  assert.equal(ST.WALLET_BUY_TEXT.title, "Buy");
  assert.equal(ST.WALLET_BUY_TEXT.question, "What do you want to buy?");
  assert.deepEqual(ST.walletBuyChoices(true).map((c) => [c.id, c.title, c.subtitle, c.icon]), [
    ["kaspaCard", "Buy Kaspa with Debit Card", "Pay by card. It lands as kUSDT, then you buy Kaspa with it.", "kaspa"],
    ["kusdtCard", "Buy kUSDT with Debit Card", "Pay by card. The kUSDT lands on one of your addresses.", "kusdt"],
  ]);
  assert.deepEqual(ST.walletBuyChoices(false), [], "testnet: nothing to pick");
  assert.equal(ST.walletBuyNote(false), "Buying with a debit card is only available on mainnet.");
  assert.equal(ST.walletBuyNote(true), "");
  assert.deepEqual({ ...ST.WALLET_SWAP_STARTS }, { kusdt: "swapKusdt", other: "swapOther" });
  assert.equal(SF.SELL_FROM_TEXT.kusdtSwapQuestion, "Which address do you want to swap with?");
  assert.equal(SF.SELL_FROM_TEXT.kusdtSwapNote, "Your Kaspa and kUSDT both come from and land on this address.");
  assert.equal(ST.sideCoinQuestion("pay"), "What do you want to pay with?");
  assert.equal(ST.sideCoinQuestion("get"), "What do you want to get?");
  assert.equal(ST.deleteSwapsTitle(1), "Delete this swap?");
  assert.equal(ST.deleteSwapsTitle(3), "Delete 3 Swaps?");
  assert.equal(ST.DELETE_SWAPS_MESSAGE, "This only removes it from your local history - it doesn't affect the actual exchange.");
});

await check("Other Cryptos: Kaspa is always one side (K pickCoin)", () => {
  const btc = { ticker: "btc", network: "btc" };
  const kas = { ticker: "kas", network: "kas" };
  // buying Kaspa (Kaspa is You Get): another coin to pay with stays; Kaspa picked to pay turns it round
  assert.deepEqual(ST.sideCoinPick({ coin: btc, side: "pay", kasIsSendSide: false }), { flip: false, otherCoin: btc });
  assert.deepEqual(ST.sideCoinPick({ coin: kas, side: "pay", kasIsSendSide: false }), { flip: true, otherCoin: null });
  assert.deepEqual(ST.sideCoinPick({ coin: kas, side: "get", kasIsSendSide: false }), { flip: false, otherCoin: null });
  // a coin picked on Kaspa's side moves Kaspa to the other
  assert.deepEqual(ST.sideCoinPick({ coin: btc, side: "get", kasIsSendSide: false }), { flip: true, otherCoin: btc });
  assert.deepEqual(ST.sideCoinPick({ coin: btc, side: "pay", kasIsSendSide: true }), { flip: true, otherCoin: btc });
});

// --- Add to Portfolio's two steps (ui/swap-portfolio.js) -------------------------------------------
const P = await import("../ui/swap-portfolio.js");
await check("the swap as Add to Portfolio takes it (K SwapService.portfolioCandidate)", () => {
  const usdtBuy = { id: "cn1", fromTicker: "usdttrc20", toTicker: "kas", fromAmount: "25", toAmount: "250", createdAt: 7, payoutAddress: "kaspa:qpay", payinAddress: "TXdeposit", provider: "changenow" };
  const c = P.swapPortfolioCandidate(usdtBuy, { currency: "usd" });
  assert.equal(c.type, "buy");
  assert.equal(c.amountKas, 250);
  assert.equal(c.pricePerKas, 0.1, "a dollar swap brings its price when the app counts in dollars");
  assert.equal(c.sourceTxId, "changenow:cn1", "the key the swap screens always used");
  assert.equal(c.address, "kaspa:qpay", "bought Kaspa: where it landed");
  assert.equal(c.notes, "ChangeNOW swap cn1");
  assert.equal(P.swapPortfolioCandidate(usdtBuy, { currency: "eur" }).pricePerKas, null, "else the day's price");
  const btcSale = { id: "cn2", fromTicker: "kas", toTicker: "btc", fromAmount: "100", toAmount: "0.001", createdAt: 7, payoutAddress: "bc1q", payinAddress: "kaspa:qchangenow", provider: "changenow" };
  const sale = P.swapPortfolioCandidate(btcSale, { currency: "usd" });
  assert.equal(sale.type, "sell");
  assert.equal(sale.pricePerKas, null, "BTC isn't money");
  assert.equal(sale.address, "", "a ChangeNOW sale's pay-in address is ChangeNOW's");
  const trestly = { id: "a".repeat(64), fromTicker: "kas", toTicker: "kusdt", fromAmount: "10", toAmount: "1.2", createdAt: 7, payoutAddress: "kaspa:qa1", payinAddress: "kaspa:qa1", provider: "trestly" };
  assert.equal(P.swapPortfolioCandidate(trestly).address, "kaspa:qa1", "Trestly: the address that traded");
  assert.equal(P.swapPortfolioCandidate({ id: "x", fromTicker: "kas", toTicker: "btc", fromAmount: "", toAmount: "1" }), null);
});
await check("the details step, and what Confirm records", () => {
  const c = P.swapPortfolioCandidate({ id: "cn1", fromTicker: "usdc", toTicker: "kas", fromAmount: "30", toAmount: "300", createdAt: 1_700_000_000_000, payoutAddress: "kaspa:qpay" });
  const d = P.swapPortfolioDetails(c, { id: "p1", name: "Main" });
  assert.deepEqual([d.portfolioId, d.type, d.amount, d.price, d.priceLoading, d.notes], ["p1", "buy", "300.00", "0.10", false, "ChangeNOW swap cn1"]);
  const r = P.swapPortfolioRecord({ ...d, price: "0.2", notes: "  " }, c);
  assert.deepEqual(r, { type: "buy", amountKas: 300, fiatValue: 60, timestamp: 1_700_000_000_000, notes: null, sourceTxId: "changenow:cn1", sourceAddress: "kaspa:qpay" });
  assert.equal(P.swapPortfolioRecord({ ...d, amount: "0" }, c), null, "no Confirm at 0");
  assert.equal(P.swapPortfolioRecord({ ...d, price: "" }, c).fiatValue, 0, "no price: nothing made up");
  const unpriced = P.swapPortfolioDetails(P.swapPortfolioCandidate({ id: "y", fromTicker: "btc", toTicker: "kas", fromAmount: "0.01", toAmount: "9000" }), { id: "p1", name: "Main" });
  assert.equal(unpriced.price, "");
  assert.equal(unpriced.priceLoading, true, "the day's price is looked up");
  assert.match(P.swapPortfolioSummary(c), /^Received 300 KAS on /);
  assert.equal(P.alreadyInPortfolioText("Main"), "This transaction is already in Main. Adding it again will double-count it.");
  assert.equal(P.SWAP_PORTFOLIO_TEXT.detailsTitle, "Transaction Details");
  assert.equal(P.SWAP_PORTFOLIO_TEXT.sourceNote, "Recorded with the row, so this transaction is recognised if you add it again.");
});
await check("held in a portfolio now, not once added (K swapKeysInPortfolios)", () => {
  assert.equal(P.swapInPortfolio("cn1", (key) => new Set(key === "changenow:cn1" ? ["p1"] : [])), true);
  assert.equal(P.swapInPortfolio("cn1", () => new Set()), false, "its entry deleted: on again");
});

// --- The flow (ui/swaps.js) against stubs -----------------------------------------------------------
const KAS = 100_000_000n;
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.window = { setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: (id) => clearTimeout(id), open: () => {} };
const handlers = {};
const docHandlers = {};
const root = { innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [], addEventListener: (type, fn) => { handlers[type] = fn; } };
const countEl = { hidden: true };
const sheets = [];
const makeSheet = () => {
  const body = { className: "", innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
  const el = { dataset: {}, hidden: false, isConnected: true, className: "", innerHTML: "", addEventListener: () => {}, querySelector: (sel) => (sel === "[data-swap-sheet-body]" ? body : null), querySelectorAll: () => [], contains: () => false, body };
  sheets.push(el);
  return el;
};
const sheet = (name) => sheets.find((s) => s.dataset.swapSheet === name);
globalThis.document = {
  activeElement: null,
  querySelector: (sel) => (sel === "[data-swaps-root]" ? root : sel === "[data-wallet-swap-history]" ? countEl : null),
  addEventListener: (type, fn) => { docHandlers[type] = fn; },
  createElement: () => makeSheet(),
  body: { appendChild: () => {} },
};
const calls = [];
window.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || "GET", body: init.body });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => "" }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (String(url).includes("__swap")) return reply("on");
  // a quote: 1 of anything is 10 of the other
  if (String(url).includes("estimated-amount")) {
    const from = Number(new URL(decodeURIComponent(String(url).replace(/^\/nc-proxy\//, ""))).searchParams.get("fromAmount"));
    return reply({ fromAmount: from, toAmount: from * 10 });
  }
  if (init.method === "POST" && String(url).includes("exchange")) {
    const asked = JSON.parse(init.body);
    return reply({ id: `ex-${calls.length}`, payinAddress: "kaspa:qdeposit", payoutAddress: asked.address, fromCurrency: asked.fromCurrency, toCurrency: asked.toCurrency, fromAmount: asked.fromAmount, toAmount: Number(asked.fromAmount) * 9.9, status: "waiting" });
  }
  return reply({});
};
let held = new Set();
let confirmAnswer = true;
const confirms = [];
const added = [];
const dataModule = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
globalThis.__swapTest = {
  confirm: async (o) => { confirms.push(o); return confirmAnswer; },
  held: (key) => (held.has(key) ? new Set(["p1"]) : new Set()),
  add: (id, rec) => { added.push({ id, rec }); },
};
const STUBS = {
  "./portfolio.js": dataModule(`export const listPortfolios = () => [{ id: "p1", name: "Main", isActive: true }];
    export const addTransactionToPortfolio = (id, rec) => globalThis.__swapTest.add(id, rec);
    export const portfolioIdsContainingTx = (key) => globalThis.__swapTest.held(key);
    export const portfolioCurrencyCode = () => "usd";
    export const historicalKasPrice = async () => 0.05;
    export const parsePortfolioNumber = (t) => (String(t).trim() === "" ? null : Number(String(t).replace(/,/g, "")));
    export const formatPortfolioCurrency = (v) => "$" + Number(v).toFixed(2);`),
  "./dialogs.js": dataModule(`export const confirmDialog = (o) => globalThis.__swapTest.confirm(o);`),
  "../engine/endpoints.js": dataModule(`export const proxiedUrl = (url) => "/nc-proxy/" + encodeURIComponent(url); export const getEndpoint = () => "";`),
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/ui\/swaps\.js$/.test(context.parentURL || "") && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
    if (/\.(css|png)$/.test(specifier)) return { url: dataModule(`export default "asset";`), shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

let account = "kaspa:qchat";
const agreed = (kind) => `kachat-account-data-v1:${account}:kachat-swap-agreement-${kind}-v1`;
store.set(agreed("changenow"), "1");
store.set(agreed("trestly"), "1");
const historyKey = () => `kachat-account-data-v1:${account}:kachat-swap-history-v1`;
const finished = { id: "cn1", fromTicker: "usdttrc20", fromNetwork: "trx", toTicker: "kas", toNetwork: "kas", fromAmount: "25", toAmount: "250", payinAddress: "TXdeposit", payoutAddress: "kaspa:qa5", status: "finished", createdAt: 3, provider: "changenow" };
const waiting = { ...finished, id: "cn2", status: "waiting", createdAt: 2 };
const sale = { ...finished, id: "cn3", fromTicker: "kas", fromNetwork: "kas", toTicker: "btc", toNetwork: "btc", fromAmount: "100", toAmount: "0.001", createdAt: 1 };
store.set(historyKey(), JSON.stringify([finished, waiting, sale]));
const listed = {
  chatting: { address: "kaspa:qchat", balanceSompi: 5n * KAS },
  spending: [{ index: 1, address: "kaspa:qa1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false }],
};
const sent = [];
const deps = {
  engine: { drawQrFor: async () => {} },
  escapeHtml: (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  accountScopedKey: (key) => `kachat-account-data-v1:${account}:${key}`,
  nextFreshSpendingIndex: () => 5,
  spendingAddressAt: (index) => `kaspa:qa${index}`,
  revealNextSwapAddress: async () => 5,
  listSpendingAddresses: async () => [],
  showToast: () => {},
  currencySymbol: () => "$",
  copyTextToClipboard: async () => {},
  explorerTxUrl: () => "",
  account: () => account,
  leaveSwap: () => {},
  sectionSwitchedOff: () => true,
  sendKasTo: (what) => { sent.push(what); },
  cardBuyOffered: () => true,
  addressChoices: {
    saved: () => listed,
    live: async () => listed,
    kusdtUnitsOf: () => 0n,
    refreshKusdt: async () => {},
    quantumSpent: () => false,
  },
  kusdt: {
    balancesOf: async () => ({ kasSompi: 10n * KAS, units: 0n }),
    saleMax: async () => 950_000_000n,
    fromChoices: async () => [{ label: "Chatting Address", address: "kaspa:qchat", spendingIndex: null, units: 0n }],
    holdingsState: () => ({ known: true, failed: false }),
  },
};
const swaps = await import("../ui/swaps.js");
swaps.initSwaps(deps);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
await settle();
const el = (attrs, sheetEl = null) => ({
  closest: (sel) => {
    if (sel === "[data-swap-sheet]") return sheetEl;
    const m = /^\[([^\]=]+)\]$/.exec(sel);
    if (!m || !(m[1] in attrs)) return null;
    const node = attrs[m[1]];
    node.dataset ??= {};
    return node;
  },
  matches: () => false,
});
const click = async (attr, dataset = {}) => { await handlers.click({ target: el({ [attr]: { dataset } }) }); await settle(); };
const sheetClick = async (name, attr, dataset = {}) => { await docHandlers.click({ target: el({ [attr]: { dataset } }, sheet(name)) }); await settle(); };
const title = () => /<h1 class="kaposts-title[^"]*">([^<]*)<\/h1>/.exec(root.innerHTML)?.[1];

await check("the Wallet card's count: what Buy/Sell History holds", () => {
  assert.equal(countEl.hidden, false);
  assert.equal(swaps.swapHistoryCount(), 3);
});

await check("Swap's sheet: full height, its question, two choices, Cancel; a pick answers it", async () => {
  const answer = swaps.chooseWalletSwap();
  const html = sheet("step-choice").body.innerHTML;
  assert.match(sheet("step-choice").body.className, /swap-step-sheet/);
  assert.match(html, /<h2>Swap<\/h2>/);
  assert.match(html, /What do you want to swap\?/);
  assert.match(html, /data-swap-step-pick="kusdt"[\s\S]*?<strong>Kaspa with kUSDT<\/strong><small>Swap between Kaspa and kUSDT, right on one of your addresses\.<\/small>/);
  assert.match(html, /data-swap-step-pick="other"[\s\S]*?<strong>Kaspa with Other Cryptos<\/strong>/);
  assert.match(html, /data-swap-sheet-close data-close>Cancel<\/button>/);
  await sheetClick("step-choice", "data-swap-step-pick", { swapStepPick: "other" });
  assert.equal(await answer, "other");
  assert.equal(sheet("step-choice").hidden, true);
  const cancelled = swaps.chooseWalletSwap();
  await sheetClick("step-choice", "data-swap-sheet-close");
  assert.equal(await cancelled, null, "Cancel picks nothing");
});
await check("Buy's sheet: the two card rows on mainnet; on testnet why there's nothing", async () => {
  let answer = swaps.chooseWalletBuy({ cardOffered: true });
  let html = sheet("step-choice").body.innerHTML;
  assert.match(html, /What do you want to buy\?/);
  assert.match(html, /data-swap-step-pick="kaspaCard"[\s\S]*?Buy Kaspa with Debit Card[\s\S]*?data-swap-step-pick="kusdtCard"[\s\S]*?Buy kUSDT with Debit Card/);
  assert.doesNotMatch(html, /Buy Kaspa with Crypto|only available on mainnet/);
  await sheetClick("step-choice", "data-swap-step-pick", { swapStepPick: "kusdtCard" });
  assert.equal(await answer, "kusdtCard");
  answer = swaps.chooseWalletBuy({ cardOffered: false });
  html = sheet("step-choice").body.innerHTML;
  assert.doesNotMatch(html, /data-swap-step-pick=/);
  assert.match(html, /Buying with a debit card is only available on mainnet\./);
  await sheetClick("step-choice", "data-swap-step-pick", { swapStepPick: "kaspaCard" });
  assert.equal(sheet("step-choice").hidden, false, "a row that isn't there can't be picked");
  swaps.resetSwapsForAccount(); // closes it, answering nothing
  assert.equal(await answer, null);
});

await check("Swap > kUSDT: the address first, then the order titled Swap with the flip", async () => {
  swaps.openSwapFlow("swapKusdt");
  await settle();
  assert.equal(title(), "Swap");
  assert.match(root.innerHTML, /Which address do you want to swap with\?/);
  assert.match(root.innerHTML, /Your Kaspa and kUSDT both come from and land on this address\./);
  assert.match(root.innerHTML, /data-swap-done>Done<\/button>/, "Done at the top right");
  assert.doesNotMatch(root.innerHTML, /data-swap-back/, "no back arrow: Done is the way out");
  await click("data-swap-sell-continue");
  assert.equal(title(), "Swap");
  assert.match(root.innerHTML, /data-swap-flip aria-label="Swap Direction"/);
  assert.match(root.innerHTML, /You Pay[\s\S]*?Kaspa[\s\S]*?You Get[\s\S]*?kUSDT/);
  assert.doesNotMatch(root.innerHTML, /data-swap-pick-side/, "kUSDT's coins are fixed");
  assert.match(root.innerHTML, /data-swap-create[^>]*>Swap<\/button>/);
  await click("data-swap-flip");
  assert.match(root.innerHTML, /You Pay[\s\S]*?kUSDT[\s\S]*?You Get[\s\S]*?Kaspa/, "flipped: kUSDT for Kaspa");
  await click("data-swap-back");
  assert.match(root.innerHTML, /Which address do you want to swap with\?/);
});

await check("Swap > Other Cryptos: the order first, a coin on either side, Kaspa always one of them", async () => {
  swaps.openSwapFlow("swapOther");
  await settle();
  assert.equal(title(), "Swap");
  assert.match(root.innerHTML, /data-swap-done>Done<\/button>/);
  assert.match(root.innerHTML, /data-swap-pick-side="pay"[\s\S]*?USDC Coin[\s\S]*?data-swap-flip[\s\S]*?data-swap-pick-side="get"[\s\S]*?Kaspa/, "USD Coin for Kaspa to start");
  await click("data-swap-pick-side", { swapPickSide: "pay" });
  let picker = sheet("side-coin").body.innerHTML;
  assert.match(picker, /What do you want to pay with\?/);
  assert.match(picker, /Choose a Coin/);
  assert.match(picker, /data-swap-side-coin="kas"/, "Kaspa can be picked");
  assert.doesNotMatch(picker, /kUSDT|data-swap-side-coin="kusdt/, "kUSDT is its own Swap");
  await sheetClick("side-coin", "data-swap-side-coin", { swapSideCoin: "btc:btc" });
  assert.match(root.innerHTML, /data-swap-pick-side="pay"[\s\S]*?Bitcoin[\s\S]*?data-swap-pick-side="get"[\s\S]*?Kaspa/);
  // Kaspa picked to pay: it moves there, Bitcoin to the other side
  await click("data-swap-pick-side", { swapPickSide: "pay" });
  await sheetClick("side-coin", "data-swap-side-coin", { swapSideCoin: "kas" });
  assert.match(root.innerHTML, /data-swap-pick-side="pay"[\s\S]*?Kaspa[\s\S]*?data-swap-pick-side="get"[\s\S]*?Bitcoin/);
  assert.doesNotMatch(root.innerHTML, /swap-shortfall/, "the address a sale goes from is picked after the order");
  await click("data-swap-flip");
  assert.match(root.innerHTML, /data-swap-pick-side="pay"[\s\S]*?Bitcoin[\s\S]*?data-swap-pick-side="get"[\s\S]*?Kaspa/);
  assert.ok(!calls.some((c) => c.method === "POST"), "no exchange made");
});

await check("Other Cryptos' Swap asks where the Kaspa lands; a sale's From is on the order, whose Swap makes the exchange (K bbb15042)", async () => {
  const type = async (value) => {
    await handlers.input({ target: el({ "data-swap-field": { dataset: { swapField: "send" }, value, readOnly: false } }) });
    await settle();
  };
  // into Kaspa: the "where" step, titled Swap, whose Swap makes the exchange
  swaps.openSwapFlow("swapOther");
  await settle();
  await click("data-swap-create");
  assert.match(root.innerHTML, /data-swap-pick-side/, "no quote yet: Swap stays on the order");
  await type("25");
  assert.match(root.innerHTML, /data-swap-create >Swap<\/button>|data-swap-create>Swap<\/button>/, "quoted: Swap is on");
  await click("data-swap-create");
  assert.equal(title(), "Swap");
  assert.match(root.innerHTML, /Where should your Kaspa land\?/);
  assert.match(root.innerHTML, /data-swap-continue >Swap<\/button>|data-swap-continue>Swap<\/button>/);
  assert.ok(!calls.some((c) => c.method === "POST"), "nothing made until its Swap");
  await click("data-swap-continue");
  assert.ok(calls.some((c) => c.method === "POST" && c.url.includes("exchange")), "the exchange is asked for from the step");
  calls.length = 0;
  // out of Kaspa: From is a row under You Pay, with nothing picked to start with
  swaps.openSwapFlow("swapOther");
  await settle();
  await click("data-swap-pick-side", { swapPickSide: "pay" });
  await sheetClick("side-coin", "data-swap-side-coin", { swapSideCoin: "kas" });
  assert.match(root.innerHTML, /data-swap-sale-from[\s\S]*Choose an Address/);
  assert.doesNotMatch(root.innerHTML, /data-swap-max/);
  await type("3");
  await handlers.input({ target: el({ "data-swap-payout": { dataset: {}, value: "0x52908400098527886E0F7030069857D2E4169EE7" } }) });
  await settle();
  assert.match(root.innerHTML, /data-swap-create disabled/, "From isn't settled");
  await click("data-swap-create");
  assert.ok(!calls.some((c) => c.method === "POST"));
  await click("data-swap-sale-from");
  const list = sheet("sale-source").body.innerHTML;
  assert.match(list, /Where are you selling from\?[\s\S]*Another Wallet[\s\S]*Chatting Address[\s\S]*Address #2/);
  // another wallet: K offers no send, and says where a refund goes
  await sheetClick("sale-source", "data-swap-sale-pick", { swapSalePick: "other" });
  assert.match(root.innerHTML, /<strong>Another Wallet<\/strong>[\s\S]*it goes to your Chatting Address\./);
  assert.match(root.innerHTML, /data-swap-create >Swap|data-swap-create>Swap/);
  // one of K's addresses: Available, Max (after the fee), and more than it is refused
  await click("data-swap-sale-from");
  await sheetClick("sale-source", "data-swap-sale-pick", { swapSalePick: "1" });
  await settle();
  assert.match(root.innerHTML, /Available: 10 KAS/);
  assert.match(root.innerHTML, /data-swap-max/);
  await type("9.9");
  assert.match(root.innerHTML, /The most Address #2 can send is 9\.5 KAS, after the network fee\./);
  assert.match(root.innerHTML, /data-swap-create disabled/);
  await click("data-swap-max");
  assert.match(root.innerHTML, /value="9\.5"/);
  sent.length = 0;
  await click("data-swap-create");
  await settle();
  const made = calls.find((c) => c.method === "POST" && c.url.includes("exchange"));
  assert.ok(made, "made from the order itself");
  assert.equal(JSON.parse(made.body).refundAddress, "kaspa:qa1");
  // its Review opens by itself, from that address
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].source.address, "kaspa:qa1");
  assert.equal(Number(sent[0].amountText), 9.5);
});

await check("Buy/Sell History: Select (top left), Done (top right), no trash; Select All, Delete", async () => {
  swaps.openSwapFlow("history");
  await settle();
  let html = root.innerHTML;
  assert.equal(title(), "Buy/Sell History");
  assert.match(html, /data-swap-history-select>Select<\/button>[\s\S]*?<h1[\s\S]*?data-swap-done>Done<\/button>/);
  assert.doesNotMatch(html, /data-swap-delete|swap-history-delete"|data-swap-back/);
  await click("data-swap-history-select");
  html = root.innerHTML;
  assert.match(html, /data-swap-history-select>Cancel<\/button>/);
  assert.match(html, /data-swap-history-toggle="cn1"/);
  assert.match(html, /data-swap-history-all>Select All<\/button>/);
  assert.match(html, /data-swap-history-delete disabled/, "Delete waits for a pick");
  await click("data-swap-history-toggle", { swapHistoryToggle: "cn2" });
  assert.match(root.innerHTML, /data-swap-history-delete >|data-swap-history-delete>/);
  await click("data-swap-history-all");
  assert.match(root.innerHTML, /Deselect All/);
  await click("data-swap-history-all");
  assert.match(root.innerHTML, /Select All/);
  await click("data-swap-history-toggle", { swapHistoryToggle: "cn2" });
  confirmAnswer = false;
  await click("data-swap-history-delete");
  assert.equal(confirms.at(-1).title, "Delete this swap?");
  const before = swaps.swapHistoryCount(); // with the sale and the purchase made above
  assert.equal(before, 5, "declined: nothing deleted");
  confirmAnswer = true;
  await click("data-swap-history-toggle", { swapHistoryToggle: "cn3" });
  await click("data-swap-history-delete");
  assert.equal(confirms.at(-1).title, "Delete 2 Swaps?");
  assert.equal(confirms.at(-1).message, "This only removes it from your local history - it doesn't affect the actual exchange.");
  assert.equal(swaps.swapHistoryCount(), before - 2);
  assert.equal(countEl.hidden, before - 2 === 0, "the Wallet's clock shows only with a trade in it (K 0cfb9cd4)");
  assert.deepEqual(JSON.parse(store.get(historyKey())).map((s) => s.id).filter((id) => id.startsWith("cn")), ["cn1"]);
  assert.match(root.innerHTML, /data-swap-history-select>Select<\/button>/, "done selecting");
});

await check("a finished swap's details: a big Add to Portfolio first; off while a portfolio holds it", async () => {
  held = new Set();
  await click("data-swap-open", { swapOpen: "cn1" });
  let html = sheet("details").body.innerHTML;
  const button = html.indexOf("swap-details-portfolio");
  assert.ok(button > 0 && button < html.indexOf("Deposit Address"), "first under the swap");
  assert.match(html, /data-swap-add-portfolio="cn1" >[\s\S]*?<span>Add to Portfolio<\/span>/);
  assert.doesNotMatch(html.slice(html.indexOf("Status")), /data-swap-add-portfolio/, "no longer by the status");
  held = new Set(["changenow:cn1"]);
  await click("data-swap-open", { swapOpen: "cn1" });
  html = sheet("details").body.innerHTML;
  assert.match(html, /data-swap-add-portfolio="cn1" disabled>[\s\S]*?<span>Added to Portfolio<\/span>/);
  held = new Set(); // its entry deleted in Portfolio
  await click("data-swap-open", { swapOpen: "cn1" });
  assert.match(sheet("details").body.innerHTML, /<span>Add to Portfolio<\/span>/, "on again");
});

await check("Add to Portfolio: which portfolio, then the details to check; Confirm records it", async () => {
  added.length = 0;
  await sheetClick("details", "data-swap-add-portfolio", { swapAddPortfolio: "cn1" });
  let html = sheet("portfolio").body.innerHTML;
  assert.match(html, /<strong>Add to Portfolio<\/strong>/);
  assert.match(html, /Which portfolio\?/);
  assert.match(html, /data-swap-portfolio-pick="p1"[\s\S]*?Main[\s\S]*?Current/);
  assert.match(html, /Received 250 KAS on /);
  await sheetClick("portfolio", "data-swap-portfolio-pick", { swapPortfolioPick: "p1" });
  html = sheet("portfolio").body.innerHTML;
  assert.match(html, /<strong>Transaction Details<\/strong>/);
  assert.match(html, /data-swap-pf-type="buy">Buy/);
  assert.match(html, /data-swap-pf-amount value="250\.00"/);
  assert.match(html, /data-swap-pf-price value="0\.10"/, "USDT for Kaspa: its own price, in dollars");
  assert.match(html, /ChangeNOW swap cn1<\/textarea>/);
  assert.match(html, /Recorded with the row, so this transaction is recognised if you add it again\./);
  await sheetClick("portfolio", "data-swap-pf-back");
  assert.match(sheet("portfolio").body.innerHTML, /Which portfolio\?/, "Back to the portfolios");
  await sheetClick("portfolio", "data-swap-portfolio-pick", { swapPortfolioPick: "p1" });
  await sheetClick("portfolio", "data-swap-pf-confirm");
  assert.equal(added.length, 1);
  assert.equal(added[0].id, "p1");
  assert.deepEqual({ ...added[0].rec, timestamp: 0 }, { type: "buy", amountKas: 250, fiatValue: 25, timestamp: 0, notes: "ChangeNOW swap cn1", sourceTxId: "changenow:cn1", sourceAddress: "kaspa:qa5" });
  assert.equal(sheet("portfolio").hidden, true);
});

await check("Add to Portfolio for an unpriced swap: the day's price is looked up", async () => {
  store.set(historyKey(), JSON.stringify([{ ...finished, id: "cn9", fromTicker: "btc", fromNetwork: "btc", fromAmount: "0.01", toAmount: "9000" }]));
  swaps.resetSwapsForAccount();
  swaps.openSwapFlow("history");
  await settle();
  await click("data-swap-open", { swapOpen: "cn9" });
  await sheetClick("details", "data-swap-add-portfolio", { swapAddPortfolio: "cn9" });
  await sheetClick("portfolio", "data-swap-portfolio-pick", { swapPortfolioPick: "p1" });
  await settle();
  assert.match(sheet("portfolio").body.innerHTML, /data-swap-pf-price value="0\.05"/);
});

await check("M4: closing Swap declines its kUSDT approval and lets a 'creating' state go", () => {
  const src = read("ui", "swaps.js");
  assert.equal(typeof swaps.swapScreenClosed, "function");
  // (and, since K 46bde0ad W1, a ChangeNOW create still in flight only files its exchange)
  assert.match(src, /export function swapScreenClosed\(\) \{\n\s+if \(!started\) return;\n\s+endKusdtSession\(\);\n(?:\s+\/\/[^\n]*\n)*\s+changeNowSession = null;\n\s+if \(createState\.status === "creating"\) createState = \{ status: "idle", result: null, errorMessage: null \};\n\}/);
  assert.match(src, /function endKusdtSession\(\) \{\n\s+kusdtSession = null;\n\s+answerApproval\(false\);\n\}/);
  // the trade's own session: a closed Swap is never shown the approval, and the run stops
  assert.match(src, /if \(session !== kusdtSession\) return Promise\.resolve\(false\);/);
  assert.match(src, /isClosed: \(\) => !started \|\| account\(\) !== startedOn \|\| !mine\(\),/);
  // the screen hiding is Swap closing; Done, Not Now, a new flow and an account switch too
  assert.match(src, /if \(hidden && !wasHidden\) swapScreenClosed\(\);/);
  assert.match(src, /observe\(screen, \{ attributes: true, attributeFilter: \["hidden"\] \}\)/);
  assert.match(src, /if \(event\.target\.closest\("\[data-swap-done\]"\)\) \{\n\s+swapScreenClosed\(\);/);
  assert.match(src, /export function openSwapFlow[^\n]*\n\s+if \(!started\) return;\n[^\n]*\n\s+swapScreenClosed\(\);/);
  assert.match(src, /export function resetSwapsForAccount\(\) \{\n\s+if \(!started\) return;\n\s+closeAllSheets\(\);\n[^\n]*\n\s+endKusdtSession\(\);/);
});
await check("L8: a kUSDT amount keeps 6 decimals, typed or carried over", () => {
  const src = read("ui", "swaps.js");
  assert.match(src, /function decimalsFor\(coin\) \{ return isTrestlyCoin\(coin\) \? 6 : 8; \}/);
  assert.match(src, /const value = cleanSwapAmount\(field\.value, decimalsFor\(coin\)\);/);
  assert.match(src, /const cut = cleanSwapAmount\(amountText, decimalsFor\(fromCoin\(\)\)\);\n\s+if \(cut !== amountText\) amountText = cut;/);
});

// --- The wiring (ui/app.js, index.html) ------------------------------------------------------------
const app = read("ui", "app.js");
const html = read("index.html");
await check("the Wallet's actions, out of Transact (K a512e744): Send, Receive, Request Payment, Swap, Buy; no Sell", () => {
  const items = app.slice(app.indexOf("function walletActionItems()"), app.indexOf("registerActionMenu(\"[data-wallet-transact]\""));
  assert.deepEqual([...items.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]), ["Send", "Receive", "Request Payment", "Swap", "Buy with Debit Card"]);
  assert.doesNotMatch(html + app, /data-wallet-sell|wallet-actions/);
  // the clock at Wallet's top left since K 63daa3ed (a square with its count before)
  assert.match(html, /data-wallet-swap-history hidden aria-label="Buy\/Sell History"/);
});
await check("app.js: Swap and Buy ask first, then open what was picked", () => {
  assert.match(app, /import \{ initSwaps, refreshSwaps, resetSwapsForAccount, selectSwapCoin, openSwapFlow, chooseCardBuyAddress, chooseWalletSwap, chooseWalletBuy, chooseWalletReceive, chooseWalletReceiveKaspa \} from "\.\/swaps\.js";/);
  assert.match(app, /pick = await chooseWalletSwap\(\);[\s\S]{0,120}if \(!pick \|\| engine\.address !== owner \|\| !WALLET_SWAP_STARTS\[pick\]\) return;\n\s+openBuySell\(WALLET_SWAP_STARTS\[pick\]\);/);
  assert.match(app, /pick = await chooseWalletBuy\(\{ cardOffered: debitCardBuyOffered\(\) \}\);/);
  assert.match(app, /if \(pick === "kaspaCard"\) openDebitCardBuy\(\{\}\);\n\s+else if \(pick === "kusdtCard"\) openDebitCardBuy\(\{ kusdtOnly: true \}\);/);
  // the funding cards keep Buy Kaspa with Crypto, with no Buy kUSDT row
  const start = app.indexOf("async function openBuyKaspa(");
  const buy = app.slice(start, app.indexOf("\n}\n", start));
  assert.match(buy, /title: "Buy Kaspa with Crypto"/);
  assert.doesNotMatch(buy, /offersKusdt|id: "kusdt"/);
});

if (failures.length) {
  console.error(`test-ios-5d9bb760-swap: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log(`test-ios-5d9bb760-swap: ${passed} passed`);
