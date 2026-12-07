// Swap as of K 5.4 (518fdc8c), with ChangeNOW and the page mocked: nothing here reaches
// api.changenow.io or a Kaspa node, and no key is real. Covers:
//   - comma decimals: "1,5" is 1.5 everywhere, never 15 (K audit 2026-11-24 #3);
//   - ChangeNOW's answer checked against the request, a missing payout address refused (#6);
//   - XRP destination tags: the payout tag's rules, `extraId` in the request only when given, the
//     deposit tag shown as required with Copy and kept in the swap record (#1);
//   - per-account history and agreements, and nothing kept without an account (#5);
//   - the coin list matches K's SwapCoin.curated.
// (kUSDT through Trestly's pool, its agreement and its approval gate went with Trestly, K cf8b57dd.)
// Run from the repo root:
//
//   node tools/test-swap-k54.mjs

import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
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

// --- The page (for ui/swaps.js) ---------------------------------------------------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.window = {
  setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
  clearTimeout: (id) => clearTimeout(id),
  open: () => {},
};
const handlers = {};
const root = {
  innerHTML: "",
  contains: () => false,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: (type, fn) => { handlers[type] = fn; },
};
globalThis.document = {
  activeElement: null,
  querySelector: (sel) => (sel === "[data-swaps-root]" ? root : null),
  addEventListener: () => {},
};

const calls = [];
let createAnswer = null;
window.fetch = async (url, init = {}) => {
  const text = String(url);
  calls.push({ url: text, method: init.method || "GET", body: init.body || null });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => "" }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (text.includes("__swap")) return reply("on");
  // a quote for the amount asked (K f5def5c8: a quote for another amount is asked again)
  if (text.includes("estimated-amount")) { const asked = Number((/fromAmount=([\d.]+)/.exec(text) || [])[1]); return reply({ fromAmount: asked > 0 ? asked : 1.5, toAmount: (asked > 0 ? asked : 1.5) * 1.5 }); }
  if (init.method === "POST") return reply(createAnswer(JSON.parse(init.body)));
  return reply({});
};

const dataModule = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS = {
  "./portfolio.js": dataModule(`export const listPortfolios = () => []; export const addTransactionToPortfolio = () => {}; export const portfolioIdsContainingTx = () => new Set();`),
  "./dialogs.js": dataModule(`export const confirmDialog = async () => true;`),
  "../engine/endpoints.js": dataModule(`export const proxiedUrl = (url) => "/nc-proxy/" + encodeURIComponent(url); export const getEndpoint = () => "";`),
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/ui\/swaps\.js$/.test(context.parentURL || "") && STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
    if (/\.(css|png)$/.test(specifier)) return { url: dataModule(`export default "asset";`), shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const Q = await import("../ui/swap-quote.js");
const AM = await import("../engine/amounts.js");
const XRP = Q.CURATED_COINS.find((c) => c.ticker === "xrp");

// ---------------------------------------------------------------------------------------------------
// 1. Comma decimals
// ---------------------------------------------------------------------------------------------------
await check("comma decimals: \"1,5\" is 1.5, never 15", () => {
  assert.equal(Q.cleanSwapAmount("1,5"), "1.5");
  assert.equal(Q.cleanSwapAmount("0,123456789"), "0.12345678", "8 places at most");
  assert.equal(Q.cleanSwapAmount("1,2,3"), "1.23", "one decimal point only");
  assert.equal(Q.cleanSwapAmount("١٫٥"), "1.5", "Arabic digits and separator");
  // ui/swaps.js cleans as it reads the field (no `.replace(",", ".")` of a single comma)
  const swapsSource = read("ui", "swaps.js");
  assert.match(swapsSource, /const value = cleanSwapAmount\(field\.value\);/);
  assert.doesNotMatch(swapsSource, /\.replace\(",", "\."\)/);
});

await check("exact amounts: ChangeNOW's numbers as 10^-8 units, however JSON wrote them", () => {
  assert.equal(Q.scaledAmount("1.5"), 150_000_000n);
  assert.equal(Q.scaledAmount(1e-7), 10n);
  assert.equal(Q.scaledAmount("1.5E+3"), 150_000_000_000n);
  assert.equal(Q.scaledAmount(0.1 + 0.2), 30_000_000n, "cut at 8 places, no float drift into the comparison");
  assert.equal(Q.scaledAmount("abc"), null);
  assert.equal(Q.scaledAmount(""), null);
});

// ---------------------------------------------------------------------------------------------------
// 2. ChangeNOW's answer
// ---------------------------------------------------------------------------------------------------
await check("ChangeNOW's answer must be the exchange asked for; no payout address is refused", () => {
  const ask = { from: XRP, to: Q.KAS, amountText: "100", payoutAddress: "kaspa:qpayout", extraId: null };
  const good = { id: "x", payinAddress: "rDeposit", payoutAddress: "kaspa:qpayout", fromCurrency: "xrp", toCurrency: "kas", fromNetwork: "xrp", toNetwork: "kas", fromAmount: 100 };
  assert.equal(Q.answerMatches(good, ask), true);
  assert.equal(Q.answerMatches({ ...good, payoutAddress: "KASPA:QPAYOUT" }, ask), true, "letter case aside");
  assert.equal(Q.answerMatches({ ...good, payoutAddress: undefined }, ask), false, "no payout address: refused");
  assert.equal(Q.answerMatches({ ...good, payoutAddress: "" }, ask), false, "empty payout address: refused");
  assert.equal(Q.answerMatches({ ...good, payoutAddress: "kaspa:qsomeoneelse" }, ask), false, "another payout address");
  assert.equal(Q.answerMatches({ ...good, toCurrency: "btc" }, ask), false, "another coin");
  assert.equal(Q.answerMatches({ ...good, fromNetwork: "eth" }, ask), false, "another network");
  assert.equal(Q.answerMatches({ ...good, fromCurrency: undefined, toNetwork: null }, ask), true, "fields it leaves out aren't held against it");
  assert.equal(Q.answerMatches({ ...good, fromAmount: 100.99 }, ask), true, "within 1%");
  assert.equal(Q.answerMatches({ ...good, fromAmount: 101.01 }, ask), false, "more than 1% over");
  assert.equal(Q.answerMatches({ ...good, fromAmount: 98.9 }, ask), false, "more than 1% under");
  assert.equal(Q.answerMatches({ ...good, fromAmount: "abc" }, ask), false, "an unreadable amount");
  assert.equal(Q.answerMatches({ ...good, payoutExtraId: "999" }, { ...ask, extraId: "123" }), false, "another payout tag echoed");
  assert.equal(Q.answerMatches({ ...good, payoutExtraId: "123" }, { ...ask, extraId: "123" }), true);
});

// ---------------------------------------------------------------------------------------------------
// 3. XRP tags
// ---------------------------------------------------------------------------------------------------
await check("XRP: needs a tag; the payout tag is a whole number below 2^32", () => {
  assert.equal(Q.needsMemo(XRP), true);
  for (const coin of [Q.KAS, ...Q.CURATED_COINS.filter((c) => c.ticker !== "xrp")]) assert.equal(Q.needsMemo(coin), false, coin.displayName);
  assert.equal(Q.isValidMemo(XRP, ""), true, "none is fine");
  assert.equal(Q.isValidMemo(XRP, " 123 "), true);
  assert.equal(Q.isValidMemo(XRP, "4294967295"), true);
  assert.equal(Q.isValidMemo(XRP, "4294967296"), false, "2^32");
  assert.equal(Q.isValidMemo(XRP, "12a"), false);
  assert.equal(Q.isValidMemo(XRP, "-1"), false);
  assert.equal(Q.isValidMemo(XRP, "1.5"), false);
  assert.equal(Q.payoutExtraIdFor(XRP, " 77 "), "77");
  assert.equal(Q.payoutExtraIdFor(XRP, "  "), null);
  assert.equal(Q.payoutExtraIdFor(Q.KAS, "77"), null, "only for a coin that takes one");
});

await check("XRP: extraId goes in the create request only when given", async () => {
  const bodies = [];
  const client = Q.createChangeNowClient({
    fetchImpl: async (url, init) => { bodies.push(JSON.parse(init.body || "{}")); return { ok: true, status: 200, headers: { get: () => "" }, text: async () => "{}" }; },
  });
  await client.create(Q.KAS, XRP, "10", "rPayout", "42");
  await client.create(Q.KAS, XRP, "10", "rPayout");
  assert.equal(bodies[0].extraId, "42");
  assert.ok(!("extraId" in bodies[1]), "no tag, no field");
});

// ---------------------------------------------------------------------------------------------------
// The screen (ui/swaps.js) against the mocked ChangeNOW
// ---------------------------------------------------------------------------------------------------
let account = "kaspa:qalice";
const addressesOf = { "kaspa:qalice": ["kaspa:qalice-0", "kaspa:qalice-1"], "kaspa:qbob": ["kaspa:qbob-0", "kaspa:qbob-1"] };
const toasts = [];
const deps = {
  engine: { drawQrFor: async () => {} },
  escapeHtml: (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  accountScopedKey: (key) => (account ? `kachat-account-data-v1:${account}:${key}` : key),
  nextFreshSpendingIndex: () => 1,
  spendingAddressAt: (index) => addressesOf[account]?.[index] || "",
  revealNextSwapAddress: async () => 1,
  showToast: (t) => toasts.push(t),
  currencySymbol: () => "$",
  copyTextToClipboard: async () => {},
  account: () => account,
  // Sell's address step (K 09c9e601): the Chatting Address and one funded address
  addressChoices: (() => {
    const list = () => ({
      chatting: { address: account, balanceSompi: 0n },
      spending: [{ index: 0, address: addressesOf[account]?.[0], label: "Address #1", balanceSompi: 500_000_000n, hidden: false }],
    });
    return { saved: list, live: async () => list(), quantumSpent: () => false };
  })(),
};
const HISTORY = (who) => `kachat-account-data-v1:${who}:kachat-swap-history-v1`;
const AGREED = (who, kind = "changenow") => `kachat-account-data-v1:${who}:kachat-swap-agreement-${kind}-v1`;
store.set(AGREED("kaspa:qalice"), "1");

const swaps = await import("../ui/swaps.js");
swaps.initSwaps(deps);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
await settle();
const el = (attrs) => ({ closest: (sel) => { const m = /^\[([^\]=]+)\]$/.exec(sel); if (!m || !(m[1] in attrs)) return null; const node = attrs[m[1]]; node.dataset ??= {}; return node; } });
const typeInto = async (field, value) => {
  const target = { value, dataset: { swapField: field }, readOnly: false };
  handlers.input({ target: el({ "data-swap-field": target }) });
  await settle();
  return target;
};
const typePayout = (value) => handlers.input({ target: el({ "data-swap-payout": { value } }) });
const typeTag = (value) => handlers.input({ target: el({ "data-swap-payout-tag": { value } }) });
const click = async (attr) => { handlers.click({ target: el({ [attr]: {} }) }); await settle(); };
const historyOf = (who) => JSON.parse(store.get(HISTORY(who)) || "[]");
const posts = () => calls.filter((c) => c.method === "POST");

await check("the field is cleaned as it's typed: 1,5 reaches ChangeNOW as 1.5", async () => {
  swaps.selectSwapCoin("xrp:xrp");
  const field = await typeInto("send", "1,5");
  assert.equal(field.value, "1.5", "the field shows the cleaned figure");
  await settle();
  const quote = calls.filter((c) => c.url.includes("estimated-amount")).pop();
  assert.ok(quote && decodeURIComponent(quote.url).includes("fromAmount=1.5"), "quoted for 1.5");
  assert.ok(!decodeURIComponent(quote.url).includes("fromAmount=15"), "never 15");
});

await check("XRP -> KAS: the deposit tag shows as required, with Copy, and is kept with the swap", async () => {
  createAnswer = (body) => ({ id: "ex-xrp", payinAddress: "rChangeNowShared", payinExtraId: " 987654 ", payoutAddress: body.address, fromCurrency: "xrp", toCurrency: "kas", fromAmount: Number(body.fromAmount), toAmount: 2.25, status: "waiting" });
  await typeInto("send", "1,5");
  await settle();
  await click("data-swap-create");
  await settle();
  const html = root.innerHTML;
  // its own deposit screen since K 824a30bb
  assert.match(html, /Send 1\.5 XRP/);
  assert.match(html, /to buy Kaspa/);
  assert.match(html, /Amount to Send[\s\S]*1\.5 XRP/);
  assert.match(html, /Destination Tag \(Memo\)/);
  assert.match(html, /data-swap-copy-tag="987654"/);
  assert.match(html, /Copy Destination Tag/);
  assert.match(html, /Required: send with this destination tag \(memo\), or the deposit can(?:'|&#39;)t be credited and may be lost\./);
  const record = historyOf("kaspa:qalice").find((s) => s.id === "ex-xrp");
  assert.equal(record?.payinExtraId, "987654", "the tag is in the swap record");
  assert.equal(record?.fromAmount, "1.5");
  assert.equal(record?.payoutAddress, "kaspa:qalice-1");
});

await check("KAS -> XRP: a payout tag field; a bad tag is refused before ChangeNOW; a good one goes as extraId", async () => {
  // Sell Kaspa: where from first (K 09c9e601, the Chatting Address picked), then XRP: the order
  // (K 824a30bb, no flip)
  swaps.openSwapFlow("sell");
  assert.match(root.innerHTML, /Where are you selling from\?/);
  await click("data-swap-sell-continue");
  assert.match(root.innerHTML, /What do you want for your Kaspa\?/);
  handlers.click({ target: el({ "data-swap-choice": { dataset: { swapChoice: "xrp:xrp" } } }) });
  await settle();
  assert.doesNotMatch(root.innerHTML, /rChangeNowShared/, "a new order never shows the old deposit");
  assert.match(root.innerHTML, /Sell Kaspa for XRP/);
  assert.match(root.innerHTML, /data-swap-payout-tag/);
  assert.match(root.innerHTML, /Destination tag \(optional\)/);
  typePayout("rMyExchange");
  typeTag("12x");
  await typeInto("send", "10");
  const before = posts().length;
  await click("data-swap-create");
  assert.equal(posts().length, before, "nothing asked of ChangeNOW for a bad tag");
  // said in red over the Swap button since K 46bde0ad (SwapFailureNote, audit 2026-12-01-2 M1)
  assert.match(root.innerHTML, /class="swap-failure-note" role="alert">[\s\S]*?This destination tag isn&#39;t valid\./);
  typeTag("4242");
  createAnswer = (body) => ({ id: "ex-kas-xrp", payinAddress: "kaspa:qdeposit", payoutAddress: body.address, payoutExtraId: body.extraId, fromAmount: 10, toAmount: 15, status: "new" });
  await typeInto("send", "10");
  await click("data-swap-create");
  await settle();
  const body = JSON.parse(posts().pop().body);
  assert.equal(body.extraId, "4242");
  assert.equal(body.address, "rMyExchange");
  const record = historyOf("kaspa:qalice").find((s) => s.id === "ex-kas-xrp");
  assert.equal(record?.payoutExtraId, "4242");
  assert.match(root.innerHTML, /to sell it for XRP/);
  assert.match(root.innerHTML, /data-swap-send-kas="ex-kas-xrp"/, "Kaspa in: Send KAS from K");
});

await check("an answer that doesn't match is refused: no deposit address shows, nothing is filed", async () => {
  // a new order (the last one ended on its deposit screen)
  swaps.openSwapFlow("sell");
  await click("data-swap-sell-continue");
  handlers.click({ target: el({ "data-swap-choice": { dataset: { swapChoice: "xrp:xrp" } } }) });
  await settle();
  typePayout("rMyExchange");
  createAnswer = () => ({ id: "ex-bad", payinAddress: "kaspa:qbaddeposit", payoutAddress: "rSomeoneElse", fromAmount: 10, toAmount: 5, status: "new" });
  await typeInto("send", "10");
  await click("data-swap-create");
  await settle();
  assert.doesNotMatch(root.innerHTML, /qbaddeposit/);
  assert.ok(!historyOf("kaspa:qalice").some((s) => s.id === "ex-bad"));
  // on the order, in red (K 46bde0ad SwapFailureNote, M1)
  assert.ok(root.innerHTML.includes(swaps.SWAP_TEXT.answerMismatch.replace(/'/g, "&#39;")));
  assert.match(root.innerHTML, /class="swap-failure-note"/);
});

// ---------------------------------------------------------------------------------------------------
// 4. Per account
// ---------------------------------------------------------------------------------------------------
await check("history and agreements are per account; another account starts clean and is asked again", async () => {
  assert.ok(historyOf("kaspa:qalice").length >= 2);
  account = "kaspa:qbob";
  swaps.resetSwapsForAccount();
  // Buy Kaspa with XRP: where it lands, then the order, where the agreement is asked
  swaps.selectSwapCoin("xrp:xrp");
  await click("data-swap-continue");
  assert.equal(historyOf("kaspa:qbob").length, 0);
  assert.doesNotMatch(root.innerHTML, /rChangeNowShared|kaspa:qalice/, "nothing of the other account on screen");
  assert.match(root.innerHTML, /Before You Swap/, "ChangeNOW's agreement asked on this account");
  assert.match(root.innerHTML, /data-swap-agreement="changenow"/);
  const quotesBefore = calls.filter((c) => c.url.includes("estimated-amount")).length;
  await typeInto("send", "5");
  await settle();
  assert.equal(calls.filter((c) => c.url.includes("estimated-amount")).length, quotesBefore, "no quote before the agreement");
  // the keys are account-scoped, so removing the account (every key under its prefix) takes them
  const keys = [...store.keys()].filter((k) => k.includes("kachat-swap"));
  assert.ok(keys.every((k) => k.startsWith("kachat-account-data-v1:kaspa:q")), keys.join(", "));
  // no account: nothing read or kept under a bare key
  account = "";
  swaps.resetSwapsForAccount();
  assert.ok(![...store.keys()].some((k) => k === "kachat-swap-history-v1"));
  account = "kaspa:qalice";
  swaps.resetSwapsForAccount();
});

// ---------------------------------------------------------------------------------------------------
// 7. Coins, text
// ---------------------------------------------------------------------------------------------------
await check("the coin list is K's SwapCoin.curated, in order, with no kUSDT; every logo is there", () => {
  const curated = [
    "btc:btc", "eth:eth", "sol:sol", "xrp:xrp", "bnb:bsc", "trx:trx", "hype:hyperevm", "doge:doge", "ltc:ltc", "zec:zec", "xmr:xmr", "ada:ada", "bch:bch", "etc:etc",
    "usdt:eth", "usdt:trx", "usdt:bsc", "usdt:sol", "usdt:matic", "usdt:arbitrum", "usdt:op",
    "usdc:matic", "usdc:eth", "usdc:sol", "usdc:bsc", "usdc:algo", "usdc:op", "usdc:arbitrum", "usdc:base", "usdc:sui",
  ];
  assert.deepEqual(Q.CURATED_COINS.map((c) => `${c.ticker}:${c.network}`), curated);
  assert.equal(Q.KUSDT_COIN, undefined, "kUSDT went with Trestly (K cf8b57dd)");
  assert.equal(Q.coinByKey("kusdt:kaspa-trestly"), null);
  assert.match(read("ui", "swaps.js"), /function coinPickerRows\(\) \{\n\s+const rows = \[\];/);
  for (const t of ["ada", "bch", "bnb", "btc", "doge", "etc", "eth", "hype", "ltc", "sol", "trx", "usdc", "usdt", "xmr", "xrp", "zec"]) {
    assert.ok(existsSync(join(repo, "ui", "assets", "coins", `coin_${t}.png`)), t);
  }
});

await check("text: status names in words, whole sentences for Buy and Sell (#34, #35)", () => {
  assert.equal(Q.swapStatusName("finished"), "Finished");
  assert.equal(Q.swapStatusName("WAITING"), "Waiting");
  assert.equal(Q.swapStatusName("expired"), "Expired");
  assert.equal(Q.swapStatusName("some_new_state"), "Some_New_State");
  // the one-line portfolio prompt gave way to Add to Portfolio's two steps (K 5d9bb760,
  // tools/test-ios-5d9bb760-swap.mjs): whole sentences there, K's own
  assert.equal(swaps.portfolioPromptText, undefined);
  assert.doesNotMatch(read("ui", "swaps.js"), /\$\{prefill\.type === "buy" \? "Buy" : "Sell"\}/);
});

await check("the Wallet: Transact's choices (K a512e744); Buy/Sell History is a square", () => {
  const html = read("index.html");
  const app = read("ui", "app.js");
  assert.match(html, /data-wallet-swap-history>[\s\S]*?>Buy\/Sell History<\/span>/);
  assert.doesNotMatch(app, /walletSwapAction\.hidden|tabAllowed/);
  assert.match(app, /async function walletSwap\(\) \{/);
  assert.match(app, /(?:async )?function walletBuy\(\) \{/);
  assert.equal(AM.sanitizeAmountInput("1,5"), "1.5");
});

if (failures.length) {
  console.error(`test-swap-k54: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log(`test-swap-k54: ${passed} passed`);
process.exit(0);
