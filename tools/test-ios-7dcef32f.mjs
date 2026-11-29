// K iOS 7dcef32f ("Buy kUSDT: choose Kaspa or a debit card first"), on Desktop. Pure logic from
// ui/swap-sell-from.js, the flow in ui/swaps.js run against stubs (nothing reaches a network, no
// order is made), and the wiring in ui/app.js read as text. Covers:
//   - Buy kUSDT first asks "How do you want to pay for kUSDT?" (titled Buy kUSDT) where the card
//     buy is offered (mainnet, as Buy Kaspa with Debit Card): Pay with Kaspa goes to the address
//     step, Back returns to the choice; Pay with Debit Card opens the card purchase, kUSDT only;
//   - where the card isn't offered, Buy kUSDT goes straight to the address step, no card row;
//   - Build 382's Buy kUSDT on a Buy Kaspa order with no kUSDT goes to the same choice;
//   - the Buy sheet's Buy kUSDT subtitle names the card where it's offered;
//   - the kUSDT-only card purchase's step is titled Buy kUSDT; the Wallet's card buy stays Buy Kaspa.
// Desktop's card buy opens Trestly's page in a new tab and tracks no order, so K's in-app status
// line ("%@ arrived on your address."), its Done and its resume have no Desktop counterpart.
// Run from the repo root:
//
//   node tools/test-ios-7dcef32f.mjs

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
const SF = await import("../ui/swap-sell-from.js");

await check("K's strings, as K has them", () => {
  const T = SF.BUY_KUSDT_HOW_TEXT;
  assert.equal(T.title, "Buy kUSDT");
  assert.equal(T.question, "How do you want to pay for kUSDT?");
  assert.equal(T.kaspaTitle, "Pay with Kaspa");
  assert.equal(T.kaspaSubtitle, "From one of your addresses. The kUSDT lands on that same address.");
  assert.equal(T.cardTitle, "Pay with Debit Card");
  assert.equal(T.cardSubtitle, "Pay by card. The kUSDT lands on one of your addresses.");
  assert.equal(T.sheetSubtitleWithCard, "Pay with Kaspa or a debit card. The kUSDT lands on one of your addresses.");
  assert.equal(T.cardBuyTitle, "Buy kUSDT");
});
await check("the first step: the choice where the card is offered, else the address step", () => {
  assert.equal(SF.buyKusdtFirstStep(true), "buyKusdtHow");
  assert.equal(SF.buyKusdtFirstStep(false), "buyKusdt");
  assert.equal(SF.buyKusdtFirstStep(), "buyKusdt");
});
await check("the Buy sheet's Buy kUSDT subtitle", () => {
  assert.equal(SF.buyKusdtRowSubtitle(true), "Pay with Kaspa or a debit card. The kUSDT lands on one of your addresses.");
  assert.equal(SF.buyKusdtRowSubtitle(false), "Pay with Kaspa from one of your addresses. The kUSDT lands on that address.");
  assert.equal(SF.buyKusdtRowSubtitle(), SF.SELL_FROM_TEXT.buyKusdtRowSubtitle);
});
await check("the card purchase's title", () => {
  assert.equal(SF.cardBuyTitle(true), "Buy kUSDT");
  assert.equal(SF.cardBuyTitle(false), "Buy Kaspa");
  assert.equal(SF.cardBuyTitle(), "Buy Kaspa");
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
const root = { innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [], addEventListener: (type, fn) => { handlers[type] = fn; } };
// the sheets: just enough for openSheet to draw into
const sheets = [];
const makeSheet = () => {
  const body = { className: "", innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
  const el = { dataset: {}, hidden: false, isConnected: true, className: "", innerHTML: "", addEventListener: () => {}, querySelector: (sel) => (sel === "[data-swap-sheet-body]" ? body : null), querySelectorAll: () => [], body };
  sheets.push(el);
  return el;
};
globalThis.document = {
  activeElement: null,
  querySelector: (sel) => (sel === "[data-swaps-root]" ? root : null),
  addEventListener: () => {},
  createElement: () => makeSheet(),
  body: { appendChild: () => {} },
};
const calls = [];
window.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || "GET" });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => "" }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (String(url).includes("__swap")) return reply("on");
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

let account = "kaspa:qchat";
const agreed = (kind) => `kachat-account-data-v1:${account}:kachat-swap-agreement-${kind}-v1`;
store.set(agreed("changenow"), "1");
store.set(agreed("trestly"), "1");
const listed = {
  chatting: { address: "kaspa:qchat", balanceSompi: 5n * KAS },
  spending: [{ index: 1, address: "kaspa:qa1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false }],
};
let cardOffered = true;
let kusdtCardBuys = 0;
let units = 0n;
const deps = {
  engine: { drawQrFor: async () => {} },
  escapeHtml: (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  accountScopedKey: (key) => `kachat-account-data-v1:${account}:${key}`,
  nextFreshSpendingIndex: () => 5,
  spendingAddressAt: (index) => `kaspa:qa${index}`,
  revealNextSwapAddress: async () => 5,
  showToast: () => {},
  currencySymbol: () => "$",
  copyTextToClipboard: async () => {},
  account: () => account,
  sendKasTo: () => { throw new Error("nothing is sent here"); },
  cardBuyOffered: () => cardOffered,
  openKusdtCardBuy: () => { kusdtCardBuys += 1; },
  addressChoices: {
    saved: () => listed,
    live: async () => listed,
    kusdtUnitsOf: () => units,
    refreshKusdt: async () => {},
    quantumSpent: () => false,
  },
  kusdt: {
    balancesOf: async () => ({ kasSompi: 10n * KAS, units }),
    fromChoices: async () => [{ label: "Chatting Address", address: "kaspa:qchat", spendingIndex: null, units }],
    holdingsState: () => ({ known: true, failed: false }),
  },
};
const swaps = await import("../ui/swaps.js");
swaps.initSwaps(deps);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
await settle();
const el = (attrs) => ({ closest: (sel) => { const m = /^\[([^\]=]+)\]$/.exec(sel); if (!m || !(m[1] in attrs)) return null; const node = attrs[m[1]]; node.dataset ??= {}; return node; } });
const click = async (attr, dataset = {}) => { handlers.click({ target: el({ [attr]: { dataset } }) }); await settle(); };
const title = () => /<h1 class="kaposts-title[^"]*">([^<]*)<\/h1>/.exec(root.innerHTML)?.[1];

await check("Buy kUSDT, card offered: How do you want to pay for kUSDT?, two rows", async () => {
  cardOffered = true;
  swaps.openSwapFlow("buyKusdtHow");
  await settle();
  const html = root.innerHTML;
  assert.equal(title(), "Buy kUSDT");
  assert.match(html, /<h2 class="swap-step-question">How do you want to pay for kUSDT\?<\/h2>/);
  assert.match(html, /data-swap-kusdt-pay="kaspa"[\s\S]*?<img class="swap-coin-icon" src="asset"[\s\S]*?<strong>Pay with Kaspa<\/strong><small>From one of your addresses\. The kUSDT lands on that same address\.<\/small>/);
  assert.match(html, /data-swap-kusdt-pay="card"[\s\S]*?<strong>Pay with Debit Card<\/strong><small>Pay by card\. The kUSDT lands on one of your addresses\.<\/small>/);
  assert.ok(html.indexOf('data-swap-kusdt-pay="kaspa"') < html.indexOf('data-swap-kusdt-pay="card"'), "Kaspa first");
  assert.match(html, /data-swap-back/, "Back, to where Buy kUSDT came from");
});
await check("Pay with Kaspa: the address step, then the order; Back returns to the choice", async () => {
  await click("data-swap-kusdt-pay", { swapKusdtPay: "kaspa" });
  assert.equal(title(), "Buy kUSDT");
  assert.match(root.innerHTML, /Which address pays for the kUSDT\?/);
  await click("data-swap-back");
  assert.match(root.innerHTML, /How do you want to pay for kUSDT\?/);
  await click("data-swap-kusdt-pay", { swapKusdtPay: "kaspa" });
  await click("data-swap-sell-continue");
  assert.match(title(), /^Sell Kaspa for kUSDT/, "the order, KAS for kUSDT");
  await click("data-swap-back");
  assert.match(root.innerHTML, /Which address pays for the kUSDT\?/);
  await click("data-swap-back");
  assert.match(root.innerHTML, /How do you want to pay for kUSDT\?/);
  await click("data-swap-back");
  assert.equal(title(), "Buy/Sell", "Back from the choice leaves it");
  assert.equal(kusdtCardBuys, 0);
});
await check("Pay with Debit Card: the card purchase, kUSDT only; the choice stays under it", async () => {
  swaps.openSwapFlow("buyKusdtHow");
  await settle();
  await click("data-swap-kusdt-pay", { swapKusdtPay: "card" });
  assert.equal(kusdtCardBuys, 1);
  assert.match(root.innerHTML, /How do you want to pay for kUSDT\?/);
  // a stray card click off the choice does nothing
  swaps.openSwapFlow("buy");
  await settle();
  await click("data-swap-kusdt-pay", { swapKusdtPay: "card" });
  assert.equal(kusdtCardBuys, 1);
});
await check("card not offered: Buy kUSDT goes straight to the address step, no card row", async () => {
  cardOffered = false;
  swaps.openSwapFlow("buyKusdtHow");
  await settle();
  assert.equal(title(), "Buy kUSDT");
  assert.match(root.innerHTML, /Which address pays for the kUSDT\?/);
  assert.doesNotMatch(root.innerHTML, /How do you want to pay for kUSDT\?|data-swap-kusdt-pay/);
  // the address step's own start (Sell's Swap kUSDT instead, the kUSDT screens) never asks
  cardOffered = true;
  swaps.openSwapFlow("buyKusdt");
  await settle();
  assert.match(root.innerHTML, /Which address pays for the kUSDT\?/);
  assert.doesNotMatch(root.innerHTML, /data-swap-kusdt-pay/);
});
await check("Buy Kaspa with kUSDT and none held: Buy kUSDT goes to the same choice, Back to what to pay with", async () => {
  for (const offered of [true, false]) {
    cardOffered = offered;
    units = 0n;
    swaps.openSwapFlow("buy");
    await settle();
    await click("data-swap-choice", { swapChoice: "kusdt" });
    await click("data-swap-continue");
    assert.match(root.innerHTML, /data-swap-buy-kusdt-first/, "the order offers Buy kUSDT");
    await click("data-swap-buy-kusdt-first");
    if (offered) {
      assert.match(root.innerHTML, /How do you want to pay for kUSDT\?/);
      assert.match(root.innerHTML, /data-swap-kusdt-pay="card"/);
    } else {
      assert.match(root.innerHTML, /Which address pays for the kUSDT\?/);
      assert.doesNotMatch(root.innerHTML, /data-swap-kusdt-pay/);
    }
    await click("data-swap-back");
    assert.match(root.innerHTML, /What do you want to pay with\?/);
  }
  assert.ok(!calls.some((c) => c.method === "POST"), "no order made");
});
await check("the kUSDT-only card purchase's step: Buy kUSDT; the Wallet's: Buy Kaspa", async () => {
  for (const [kusdtOnly, want] of [[true, "Buy kUSDT"], [false, "Buy Kaspa"]]) {
    const answer = swaps.chooseCardBuyAddress({ freshAddress: "kaspa:qa5", freshTitle: "Address #6", freshIndex: 5, kusdtOnly });
    await settle();
    const html = sheets.at(-1)?.body?.innerHTML || sheets[0].body.innerHTML;
    assert.match(html, new RegExp(`<h2>${want}</h2>`));
    assert.match(html, /Where should your kUSDT land\?/);
    swaps.resetSwapsForAccount(); // closes it, answering nothing
    assert.equal(await answer, null);
  }
});

// --- The wiring (ui/app.js) ------------------------------------------------------------------------
const app = read("ui", "app.js");
const fnOf = (src, name) => {
  const start = src.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  const next = src.slice(start + 10).search(/\n(?:async )?function |\n\/\/ |\ndocument\./);
  return src.slice(start, next < 0 ? undefined : start + 10 + next);
};
await check("the card is offered where Buy Kaspa with Debit Card is: mainnet", () => {
  assert.match(app, /function debitCardBuyOffered\(\) \{\n\s+return !IS_TESTNET;\n\}/);
  const buy = fnOf(app, "openBuyKaspa");
  assert.match(buy, /debitCardBuyOffered\(\) \? \{ id: "card", title: "Buy Kaspa with Debit Card"/);
  assert.match(app, /cardBuyOffered: \(\) => debitCardBuyOffered\(\),/);
});
await check("the Buy sheet: Buy kUSDT's subtitle, and it opens the choice", () => {
  const buy = fnOf(app, "openBuyKaspa");
  assert.match(buy, /\{ id: "kusdt", title: "Buy kUSDT", subtitle: buyKusdtRowSubtitle\(debitCardBuyOffered\(\)\) \}/);
  assert.match(buy, /if \(choice === "kusdt"\) openBuySell\("buyKusdtHow"\);/);
  assert.match(app, /import \{ buyKusdtRowSubtitle \} from "\.\/swap-sell-from\.js";/);
});
await check("Pay with Debit Card: the card buy in its kUSDT-only mode; the Wallet's own unchanged", () => {
  assert.match(app, /openKusdtCardBuy: \(\) => \{ openDebitCardBuy\(\{ kusdtOnly: true \}\); \},/);
  const card = fnOf(app, "openDebitCardBuy");
  assert.match(card, /^async function openDebitCardBuy\(\{ toChatting = false, kusdtOnly = false \} = \{\}\)/);
  assert.match(card, /toChatting,\n\s+kusdtOnly,\n\s+message: "Trestly's buy page opens in a new tab\./);
  assert.match(fnOf(app, "openBuyKaspa"), /else if \(choice === "card"\) openDebitCardBuy\(\{ toChatting \}\);/);
});

const swapsSrc = read("ui", "swaps.js");
await check("swaps.js: the step, its title, its rows, and buyKusdtInstead", () => {
  assert.match(swapsSrc, /case "buyKusdtHow": return BUY_KUSDT_HOW_TEXT\.title;/);
  assert.match(swapsSrc, /case "buyKusdtHow": return renderBuyKusdtHow\(\);/);
  assert.match(swapsSrc, /\$\{cardBuyOffered\(\) \? row\('data-swap-kusdt-pay="card"'/);
  assert.match(swapsSrc, /flowPath = \[\{ kind: buyKusdtFirstStep\(cardBuyOffered\(\)\) \}\];/);
  assert.match(swapsSrc, /if \(flowStart === "buyKusdtHow"\) flowStart = buyKusdtFirstStep\(cardBuyOffered\(\)\);/);
  assert.match(swapsSrc, /\$\{sheetHeader\(st\.title \|\| cardBuyTitle\(false\)\)\}/);
});

if (failures.length) {
  console.error(`test-ios-7dcef32f: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log(`test-ios-7dcef32f: ${passed} passed`);
