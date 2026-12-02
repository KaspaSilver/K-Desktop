// K iOS 46bde0ad (third 2026-12-01 audit fixes), the Swap, Buy, kUSDT and wallet-token part, on
// Desktop, with K 5213b7a2's first step of Add to Portfolio when there's no portfolio. Pure logic from
// ui/swap-quote.js, ui/swap-portfolio.js, ui/swap-sell-from.js, ui/kusdt-wallet.js and
// engine/kusdt-store.js; the flow in ui/swaps.js run against stubs (nothing reaches a network, no
// exchange is made); wiring read as text. Covers:
//   - W1: a ChangeNOW create still in flight when Buy/Sell closes only files its exchange into Buy/Sell
//     History; the screen now open keeps its own state (changeNowSession);
//   - W5: a finished swap stores ChangeNOW's actual amounts (amountFrom / amountTo);
//   - W4 / M3 (2026-12-01-2): a maybe-sent kUSDT trade goes in the bell of the account it started on
//     (deps.kusdt.noteMaybeSentSwap, ui/app.js recordGlobalNotificationFor);
//   - M1 (2026-12-01-2): a failure is said in red on the step that made it, cleared once something
//     changes or the step shows again; a sale for another coin needs its payout address before Swap;
//   - L4, L5, L6, L8 (2026-12-01-2): the "where" step shows the address being paid; a payout address
//     goes with a network change; an address short of the sale says so and can't make it; the
//     exchange being made keeps its source and payout;
//   - L39 (2026-12-01-2): swap amounts and the rate trimmed and grouped; kUSDT fees exact;
//   - M11 (2026-12-01-2): a swap held in a portfolio under its swap key or a Kaspa txid of its own;
//   - K 5213b7a2: Add to Portfolio with no portfolio makes one first (createPortfolio);
//   - kUSDT Address Visibility shows kUSDT when held, else Used / Unused as Kaspa's (no KAS); only rows
//     on screen are probed (L10);
//   - N3: seen kUSDT coins kept as outpoint -> last seen for 4 days, at most 2000; a send's outputs
//     marked only after the first look.
// The bell and ping rules for Received kUSDT (S5/N6, stable ids) are in tools/test-kusdt-chat-tips.mjs.
// Run from the repo root:
//
//   node tools/test-ios-46bde0ad-swap.mjs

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
const Q = await import("../ui/swap-quote.js");
const P = await import("../ui/swap-portfolio.js");
const SF = await import("../ui/swap-sell-from.js");
const KW = await import("../ui/kusdt-wallet.js");
const KS = await import("../engine/kusdt-store.js");

await check("L39: swap amounts trimmed and grouped, never eight places of zeros; the rate too", () => {
  assert.equal(Q.swapAmountText("12.50000000"), "12.5");
  assert.equal(Q.swapAmountText("1250.5"), "1,250.5");
  assert.equal(Q.swapAmountText("1234567"), "1,234,567");
  assert.equal(Q.swapAmountText("0.123456789"), "0.12345679", "more than eight places: rounded to eight");
  assert.equal(Q.swapAmountText("10.00000000"), "10");
  assert.equal(Q.swapAmountText("abc"), "abc", "not a plain number: as it is");
  assert.equal(Q.rateLine({ fromAmount: 10, toAmount: 71.5, fromLabel: "USDC Coin (Polygon)", toLabel: "KAS" }), "1 USDC Coin (Polygon) ≈ 7.15 KAS");
  assert.equal(Q.rateLine({ fromAmount: 1, toAmount: 12345.678, fromLabel: "BTC", toLabel: "KAS" }), "1 BTC ≈ 12,345.678 KAS");
});

await check("W5: ChangeNOW's final amounts read leniently, plain digits, nothing odd stored", () => {
  assert.equal(Q.changeNowFinalAmount(25.1), "25.1");
  assert.equal(Q.changeNowFinalAmount("1249.987654321"), "1249.98765432");
  assert.equal(Q.changeNowFinalAmount(null), null);
  assert.equal(Q.changeNowFinalAmount(0), null);
  assert.equal(Q.changeNowFinalAmount("n/a"), null);
  assert.equal(Q.changeNowFinalAmount(true), null);
});

const TX = (n) => n.toString(16).padStart(2, "0").repeat(32);
await check("M11: a swap is held under its swap key or its own Kaspa transactions", () => {
  const trestly = { id: TX(1), provider: "trestly", kasSendTxId: TX(1) };
  const sale = { id: "cn9", provider: "changenow", kasSendTxId: TX(2) };
  const plain = { id: "cn8", provider: "changenow", kasSendTxId: "sent" };
  assert.deepEqual(P.swapPortfolioKeys(trestly), [`changenow:${TX(1)}`, TX(1)]);
  assert.deepEqual(P.swapPortfolioKeys(sale), ["changenow:cn9", TX(2)]);
  assert.deepEqual(P.swapPortfolioKeys(plain), ["changenow:cn8"], "\"sent\" is no txid");
  const holding = (keys) => (key) => new Set(keys.includes(key) ? ["p1"] : []);
  assert.equal(P.swapHeldUnderAnyKey(sale, holding([TX(2)])), true, "added from the address's history");
  assert.equal(P.swapHeldUnderAnyKey(sale, holding(["changenow:cn9"])), true);
  assert.equal(P.swapHeldUnderAnyKey(sale, holding([])), false);
  assert.deepEqual([...P.swapPortfolioIdsHolding(trestly, holding([TX(1)]))], ["p1"]);
});

await check("L6: an address short of the sale says so, can't make it, and isn't the default", () => {
  const row = (address, kas) => ({ target: { label: address, address, spendingIndex: 1 }, kasSompi: kas, blocked: false });
  const choices = [row("kaspa:qa", 2n * 100_000_000n), row("kaspa:qb", 9n * 100_000_000n)];
  const sale = 5n * 100_000_000n;
  assert.equal(SF.isShortForSale(choices[0], sale), true);
  assert.equal(SF.isShortForSale(choices[0], null), false, "nothing to check off this step");
  assert.equal(SF.saleShortText("Address #2", 2n * 100_000_000n), "Address #2 has 2 KAS, less than this sale.");
  assert.equal(SF.hasValidSellPick({ target: choices[0].target, choices, saleSompi: sale }), false);
  assert.equal(SF.hasValidSellPick({ target: choices[1].target, choices, saleSompi: sale }), true);
  assert.equal(SF.defaultSellPick({ anyCoin: true, target: null, choices, saleSompi: sale }).address, "kaspa:qb");
  assert.equal(SF.defaultSellPick({ anyCoin: true, target: choices[0].target, picked: true, choices, saleSompi: sale }), null,
    "a pick the person made stays theirs, its row saying why");
});

await check("kUSDT Address Visibility: kUSDT when held, else Used / Unused; no KAS (owner 2026-12-01)", () => {
  assert.deepEqual(KW.visibilityBalanceTags({ units: 2_000_000n, used: true }), [{ kind: "kusdt", units: 2_000_000n }]);
  assert.deepEqual(KW.visibilityBalanceTags({ units: 0n, used: true }), [{ kind: "used" }]);
  assert.deepEqual(KW.visibilityBalanceTags({ units: null, used: false }), [{ kind: "unused" }]);
  assert.deepEqual(KW.visibilityBalanceTags({ used: null }), [{ kind: "checking" }]);
  const screens = read("ui", "kusdt-screens.js");
  assert.doesNotMatch(screens, /kusdt-vis-kas/, "no KAS tag");
  assert.doesNotMatch(screens, /chattingKasSompi\?\.\(\)/);
  // L10: only the rows on screen ask, five at a time, never one already read
  assert.match(screens, /new IntersectionObserver\(/);
  assert.match(screens, /while \(running < 5 && queue\.length && token === visToken\)/);
  assert.match(screens, /states\.get\(h\.spendingIndex\)\.used == null && !visProbed\.has\(h\.address\)/);
});

await check("L39: a kUSDT history fee exactly, trailing zeros trimmed", () => {
  assert.equal(KW.kusdtFeeText(2_345_678n), "0.02345678 KAS");
  assert.equal(KW.kusdtFeeText(20_000n), "0.0002 KAS");
});

await check("N3: seen coins kept 4 days after last seen, 2000 at most; old lists read; outputs after the first look", () => {
  const map = new Map();
  const storage = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
  let clock = 1_000_000_000;
  const store = KS.createKusdtStore({ storage, account: "kaspa:acct", now: () => clock });
  store.markOutputsSeen(TX(3), 2);
  assert.equal(store.seenOutpoints(), null, "before the first look nothing is made (it would announce everything)");
  store.rememberSeen(["a:0", "b:0"]);
  clock += 60_000;
  store.rememberSeen(["b:0"]);
  assert.deepEqual([...store.seenOutpoints()].sort(), ["a:0", "b:0"], "a coin missing from one look stays known");
  clock += KS.SEEN_TTL_MS - 30_000;
  store.rememberSeen(["b:0"]);
  assert.deepEqual([...store.seenOutpoints()], ["b:0"], "gone 4 days: forgotten");
  store.markOutputsSeen(TX(3), 2);
  assert.ok(store.seenOutpoints().has(`${TX(3)}:1`));
  // an older build's plain list reads as seen now
  map.set(KS.kusdtStorageKeys("kaspa:old").seen, JSON.stringify(["x:0"]));
  const old = KS.createKusdtStore({ storage, account: "kaspa:old", now: () => clock });
  assert.deepEqual([...old.seenOutpoints()], ["x:0"]);
  old.rememberSeen(Array.from({ length: KS.SEEN_CAP + 5 }, (_, i) => `c${i}:0`));
  assert.equal(old.seenOutpoints().size, KS.SEEN_CAP, "capped");
});

await check("Open Trestly: a pill beside \"Bridged by Trestly\" on the Total Balance card, Trestly's site in a new tab", () => {
  const screens = read("ui", "kusdt-screens.js");
  const summary = screens.slice(screens.indexOf("function summaryHtml()"), screens.indexOf("function summaryHtml()") + 1400);
  assert.match(summary, /<div class="kusdt-balance-pills">\s*<button type="button" class="sk-pill sk-pill-button kusdt-bridged-pill" data-kusdt-about>[\s\S]*?\$\{openTrestlyPillHtml\(\)\}\s*<\/div>/);
  const pill = screens.slice(screens.indexOf("function openTrestlyPillHtml()"), screens.indexOf("function summaryHtml()"));
  assert.match(pill, /href="\$\{esc\(site\)\}" target="_blank" rel="noopener noreferrer">\$\{KUSDT_ICONS\.safari\}<span>Open Trestly<\/span><\/a>/);
  assert.match(pill, /if \(!\/\^https:\\\/\\\/\/\.test\(site\)\) site = "https:\/\/trestly\.io";/, "only an https site; else Trestly's own");
  const app = read("ui", "app.js");
  assert.match(app, /trestlySiteUrl: \(\) => String\(kusdtDeployment\(NETWORK_ID\)\?\.siteUrl \|\| "https:\/\/trestly\.io"\),/, "the site the card buy opens");
  assert.match(read("ui", "styles.css"), /\.kusdt-balance-pills \{ display: flex; flex-wrap: wrap;/);
});

await check("Send kUSDT's Review: To and From with picture, name and full address, as every send's", () => {
  const screens = read("ui", "kusdt-screens.js");
  const paint = screens.slice(screens.indexOf("function paintReview()"), screens.indexOf("async function prepareSend()"));
  assert.match(paint, /reviewParty\(\{ label: "To", address: S\.recipient, name: S\.recipientName \|\| null, isRecipient: true \}\)/);
  assert.match(paint, /from \? reviewParty\(\{ label: "From", address: from\.address, fallbackName: holdingLabel\(from\) \}\) : reviewRowHtml\("From", "<strong>--<\/strong>"\)/);
  assert.ok(paint.indexOf('label: "To"') < paint.indexOf('label: "From"') && paint.indexOf('label: "From"') < paint.indexOf('"Goes With It"'), "To, From, then Goes With It");
  assert.doesNotMatch(paint, /data-kusdt-review-card|deps\.addressCardHtml/, "the old To card is gone");
  assert.match(screens, /if \(deps\.reviewPartyHtml\) return deps\.reviewPartyHtml\(\{ label, address, name, fallbackName, isRecipient \}\);/);
  assert.match(read("ui", "app.js"), /reviewPartyHtml: \(opts\) => sendReviewPartyHtml\(opts\),/);
});

await check("W4: a maybe-sent kUSDT trade goes in the started account's bell, from Swap", () => {
  const swaps = read("ui", "swaps.js");
  assert.match(swaps, /const summary = kusdtExecutingSummary;/);
  assert.match(swaps, /if \(error\?\.maybeSent === true\) \{\n\s+try \{ deps\.kusdt\?\.noteMaybeSentSwap\?\.\(\{ owner: startedOn, summary, message: String\(error\?\.message \|\| ""\) \}\); \}/);
  const app = read("ui", "app.js");
  assert.match(app, /noteMaybeSentSwap: \(\{ owner, summary = "", message = "" \}\) => \{/);
  assert.match(app, /title: "Swap Outcome Unknown"/);
});

// --- The flow (ui/swaps.js) against stubs -----------------------------------------------------------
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
  querySelector: (sel) => (sel === "[data-swaps-root]" ? root : null),
  addEventListener: (type, fn) => { docHandlers[type] = fn; },
  createElement: () => makeSheet(),
  body: { appendChild: () => {} },
};
const calls = [];
let createReply = null; // () => Promise<body>
let statusReply = null;
window.fetch = async (url, init = {}) => {
  const text = decodeURIComponent(String(url));
  calls.push({ url: text, method: init.method || "GET", body: init.body });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => "" }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (text.includes("__swap")) return reply("on");
  if (text.includes("estimated-amount")) {
    const from = Number(new URL(text.replace(/^\/nc-proxy\//, "")).searchParams.get("fromAmount"));
    return reply({ fromAmount: from, toAmount: from * 10 });
  }
  if ((init.method || "GET") === "POST" && text.includes("/v2/exchange")) return reply(await createReply(JSON.parse(init.body)));
  if (text.includes("exchange/by-id")) return reply(statusReply());
  return reply({});
};
const dataModule = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
let portfolios = [{ id: "p1", name: "Main", isActive: true }];
const created = [];
globalThis.__swapTest = {
  list: () => portfolios,
  create: (name) => { const made = { id: `p${portfolios.length + 1}`, name }; portfolios = [...portfolios, made]; created.push(name); return made; },
  held: () => new Set(),
};
const STUBS = {
  "./portfolio.js": dataModule(`export const listPortfolios = () => globalThis.__swapTest.list();
    export const addTransactionToPortfolio = () => {};
    export const portfolioIdsContainingTx = (key) => globalThis.__swapTest.held(key);
    export const portfolioCurrencyCode = () => "usd";
    export const historicalKasPrice = async () => 0.05;
    export const createPortfolio = (name) => globalThis.__swapTest.create(name);
    export const PORTFOLIO_EMPTY_TEXT = Object.freeze({ createTitle: "Create a Portfolio", createButton: "Create Portfolio", nameField: "Portfolio Name", footer: "You don't have a portfolio yet. Create one to add transactions to it." });
    export const parsePortfolioNumber = (t) => (String(t).trim() === "" ? null : Number(String(t).replace(/,/g, "")));
    export const formatPortfolioCurrency = (v) => "$" + Number(v).toFixed(2);`),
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

const KAS = 100_000_000n;
let account = "kaspa:qchat";
for (const kind of ["changenow", "trestly"]) store.set(`kachat-account-data-v1:${account}:kachat-swap-agreement-${kind}-v1`, "1");
const historyKey = () => `kachat-account-data-v1:${account}:kachat-swap-history-v1`;
const historyOf = () => JSON.parse(store.get(historyKey()) || "[]");
const finished = { id: "cn1", fromTicker: "usdttrc20", fromNetwork: "trx", toTicker: "kas", toNetwork: "kas", fromAmount: "25.00000000", toAmount: "250", payinAddress: "TXdeposit", payoutAddress: "kaspa:qa5", status: "exchanging", createdAt: 3, provider: "changenow" };
store.set(historyKey(), JSON.stringify([finished]));
const listed = {
  chatting: { address: "kaspa:qchat", balanceSompi: 2n * KAS },
  spending: [{ index: 1, address: "kaspa:qa1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false }],
};
const toasts = [];
const deps = {
  engine: { drawQrFor: async () => {} },
  escapeHtml: (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  accountScopedKey: (key) => `kachat-account-data-v1:${account}:${key}`,
  nextFreshSpendingIndex: () => 5,
  spendingAddressAt: (index) => `kaspa:qa${index}`,
  revealNextSwapAddress: async () => 5,
  listSpendingAddresses: async () => [],
  showToast: (t) => toasts.push(t),
  currencySymbol: () => "$",
  copyTextToClipboard: async () => {},
  explorerTxUrl: () => "",
  account: () => account,
  leaveSwap: () => {},
  sectionSwitchedOff: () => false,
  sendKasTo: () => { throw new Error("nothing is sent here"); },
  cardBuyOffered: () => true,
  addressChoices: { saved: () => listed, live: async () => listed, kusdtUnitsOf: () => 0n, refreshKusdt: async () => {}, quantumSpent: () => false },
  kusdt: {
    balancesOf: async () => ({ kasSompi: 10n * KAS, units: 0n }),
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
  matches: (sel) => {
    const m = /^\[([^\]=]+)\]$/.exec(sel);
    return Boolean(m && m[1] in attrs);
  },
  value: Object.values(attrs)[0]?.value,
});
const click = async (attr, dataset = {}) => { await handlers.click({ target: el({ [attr]: { dataset } }) }); await settle(); };
const sheetClick = async (name, attr, dataset = {}) => { await docHandlers.click({ target: el({ [attr]: { dataset } }, sheet(name)) }); await settle(); };
const type = async (value) => { await handlers.input({ target: el({ "data-swap-field": { dataset: { swapField: "send" }, value, readOnly: false } }) }); await settle(); };
const typePayout = async (value) => { await handlers.input({ target: el({ "data-swap-payout": { dataset: {}, value } }) }); await settle(); };

await check("W1: a create still in flight when Buy/Sell closes files its exchange, and changes nothing on screen", async () => {
  swaps.openSwapFlow("swapOther");
  await settle();
  await type("25");
  await click("data-swap-create");
  assert.match(root.innerHTML, /Where should your Kaspa land\?/);
  let answer;
  createReply = (body) => new Promise((resolve) => { answer = () => resolve({ id: "ex-late", payinAddress: "TXlate", payoutAddress: body.address, fromCurrency: body.fromCurrency, toCurrency: body.toCurrency, fromAmount: body.fromAmount, toAmount: 250, status: "waiting" }); });
  const going = click("data-swap-continue");
  await settle();
  assert.ok(answer, "ChangeNOW asked");
  swaps.swapScreenClosed();
  swaps.openSwapFlow("history");
  await settle();
  answer();
  await going;
  await settle();
  assert.ok(historyOf().some((s) => s.id === "ex-late"), "filed in Buy/Sell History, its deposit still payable");
  assert.doesNotMatch(root.innerHTML, /Send 25 /, "no deposit screen pushed over the screen now open");
  assert.match(root.innerHTML, /data-swap-open="ex-late"/, "the history on screen lists it");
  createReply = null;
});

await check("W5: Refresh Status on a finished swap keeps ChangeNOW's actual amounts", async () => {
  swaps.openSwapFlow("history");
  await settle();
  await click("data-swap-open", { swapOpen: "cn1" });
  statusReply = () => ({ id: "cn1", status: "finished", amountFrom: "25.1", amountTo: 248.123456789 });
  await sheetClick("details", "data-swap-refresh", { swapRefresh: "cn1" });
  const saved = historyOf().find((s) => s.id === "cn1");
  assert.equal(saved.status, "finished");
  assert.equal(saved.fromAmount, "25.1");
  assert.equal(saved.toAmount, "248.12345679");
  assert.match(sheet("details").body.innerHTML, /25\.1 USDTTRC20 → 248\.12345679 KAS/, "shown trimmed");
});

await check("M1: a failure is said in red on its step and goes once something changes", async () => {
  swaps.openSwapFlow("swapOther");
  await settle();
  await type("25");
  await click("data-swap-create");
  createReply = (body) => ({ id: "ex-odd", payinAddress: "TXodd", payoutAddress: "kaspa:qsomeoneelse", fromAmount: body.fromAmount, status: "new" });
  toasts.length = 0;
  await click("data-swap-continue");
  assert.match(root.innerHTML, /Where should your Kaspa land\?/, "still on the step that made it");
  assert.match(root.innerHTML, /class="swap-failure-note" role="alert">[\s\S]*?ChangeNOW&#39;s answer doesn&#39;t match this swap/);
  assert.ok(!toasts.some((t) => /doesn't match/.test(t)), "said on the step, not a toast");
  await click("data-swap-dest-fresh");
  assert.doesNotMatch(root.innerHTML, /swap-failure-note/, "the pick changed: the old failure goes");
  await click("data-swap-continue");
  assert.match(root.innerHTML, /swap-failure-note/);
  await click("data-swap-back");
  await click("data-swap-create");
  assert.doesNotMatch(root.innerHTML, /swap-failure-note/, "the step shows again: an earlier attempt's failure isn't this one's");
  createReply = null;
});

await check("M1 + L5: a sale for another coin needs its payout address; a new network clears it", async () => {
  swaps.openSwapFlow("swapOther");
  await settle();
  await click("data-swap-flip"); // Kaspa for USD Coin (Polygon)
  await type("3");
  assert.match(root.innerHTML, /data-swap-create disabled/, "no payout address: Swap stays off");
  await typePayout("0x52908400098527886E0F7030069857D2E4169EE7");
  assert.doesNotMatch(root.innerHTML, /data-swap-create disabled/);
  await click("data-swap-pick-side", { swapPickSide: "get" });
  await sheetClick("side-coin", "data-swap-side-coin", { swapSideCoin: "eth:eth" });
  assert.match(root.innerHTML, /data-swap-payout placeholder="Receive [^"]*" value=""/, "Polygon's address isn't one for Ethereum");
  await typePayout("0x52908400098527886E0F7030069857D2E4169EE7");
  await click("data-swap-pick-side", { swapPickSide: "get" });
  await sheetClick("side-coin", "data-swap-side-coin", { swapSideCoin: "usdt:eth" });
  assert.match(root.innerHTML, /value="0x52908400098527886E0F7030069857D2E4169EE7"/, "same network: the address stays");
});

await check("L6 + L8: Where are you selling from? marks an address short of the sale, and can't make it from there", async () => {
  // still Kaspa for USDT on Ethereum, 3 KAS
  await type("5");
  await click("data-swap-create");
  assert.match(root.innerHTML, /Where are you selling from\?/);
  assert.match(root.innerHTML, /Chatting Address has 2 KAS, less than this sale\./);
  assert.doesNotMatch(root.innerHTML, /Address #2 has/);
  assert.match(root.innerHTML, /data-swap-sell-from="1" aria-pressed="true"/, "the address that covers it is picked");
  await click("data-swap-sell-from", { swapSellFrom: "0" });
  assert.match(root.innerHTML, /data-swap-sell-continue disabled/, "the person's short pick can't make the exchange");
  await click("data-swap-sell-from", { swapSellFrom: "1" });
  let answer;
  createReply = (body) => new Promise((resolve) => { answer = () => resolve({ id: "ex-sale", payinAddress: "kaspa:qdeposit", payoutAddress: body.address, fromAmount: body.fromAmount, toAmount: 1, status: "waiting" }); });
  const going = click("data-swap-sell-continue");
  await settle();
  assert.match(root.innerHTML, /data-swap-sell-from="0"[^>]* disabled/, "rows locked while the exchange is made");
  await click("data-swap-sell-from", { swapSellFrom: "0" });
  answer();
  await going;
  await settle();
  const body = JSON.parse(calls.filter((c) => c.method === "POST").at(-1).body);
  assert.equal(body.refundAddress, "kaspa:qa1", "refunds to the address it was asked from");
  createReply = null;
});

await check("L4: back on the \"where\" step, an address chosen before shows as Choose an Address", async () => {
  swaps.openSwapFlow("swapOther");
  await settle();
  await type("25");
  await click("data-swap-create");
  await click("data-swap-dest-chatting");
  await click("data-swap-back");
  await click("data-swap-create");
  assert.match(root.innerHTML, /swap-pill selected" data-swap-dest-choose/, "never Fresh Address while the swap pays another");
});

await check("K 5213b7a2: Add to Portfolio with no portfolio makes one first, then its details", async () => {
  portfolios = [];
  swaps.openSwapFlow("history");
  await settle();
  await click("data-swap-open", { swapOpen: "cn1" });
  await sheetClick("details", "data-swap-add-portfolio", { swapAddPortfolio: "cn1" });
  let html = sheet("portfolio").body.innerHTML;
  assert.match(html, /Create a Portfolio/);
  assert.match(html, /data-swap-pf-new-name value="Portfolio 1"/);
  assert.match(html, /You don&#39;t have a portfolio yet\. Create one to add transactions to it\./);
  assert.match(html, /data-swap-pf-create >Create Portfolio<\/button>/);
  await sheetClick("portfolio", "data-swap-pf-create");
  assert.deepEqual(created, ["Portfolio 1"]);
  html = sheet("portfolio").body.innerHTML;
  assert.match(html, /Transaction Details/, "the details step on the new portfolio");
  assert.match(html, /data-swap-pf-confirm/);
});

await check("ui/swaps.js: the sessions end where Buy/Sell closes or the account changes", () => {
  const src = read("ui", "swaps.js");
  assert.match(src, /export function swapScreenClosed\(\) \{[\s\S]*?changeNowSession = null;/);
  assert.match(src, /export function resetSwapsForAccount\(\) \{[\s\S]*?changeNowSession = null;/);
  assert.match(src, /duplicates: swapPortfolioIdsHolding\(swap, portfolioIdsContainingTx\),/);
  assert.match(read("ui", "swaps.css"), /\.swap-failure-note \{/);
});

if (failures.length) {
  for (const f of failures) console.error(`FAIL ${f}`);
  console.error(`test-ios-46bde0ad-swap: ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`test-ios-46bde0ad-swap: ${passed} passed`);
process.exit(0);
