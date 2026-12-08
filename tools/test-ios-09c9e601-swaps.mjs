// K iOS 09c9e601 (Sell address step, Buy kUSDT, address choosers) and AUDIT_2026-11-28's swap
// fixes (M5, M6, L2, L5, L6, L7, L12, L14), on Desktop. ChangeNOW, Trestly and the page are mocked:
// nothing here reaches a network, and no key is real. Covers:
//   - Sell's "Where are you selling from?": every address holding Kaspa, the Chatting Address and
//     quantum ones too; then "What do you want for your Kaspa?", kUSDT only from a regular address
//     the Chatting Address too since K efebfbf2, never a quantum one (else K's note);
//   - a ChangeNOW sale: red when bigger than the picked address holds (L5), a refundAddress (L6),
//     Send KAS from K locked to the address sold from (sellSourceBySwapId), cleared with the account;
//   - Buy kUSDT's "Which address pays for the kUSDT?" (L14): regular addresses holding Kaspa or
//     kUSDT, hidden ones too, never the Chatting Address, the first that can buy picked, funded
//     quantum ones listed but locked, the red note with none; no Swap From row on the order;
//   - M5: Buy Kaspa with kUSDT drops a picked address its list doesn't offer;
//   - every address chooser lists every funded address at once (the saved list first), a quantum one
//     holding Kaspa shown but not pickable where quantum can't be used;
//   - L7: a locked send acted on by index refuses when the index's address isn't the source's.
// Run from the repo root:
//
//   node tools/test-ios-09c9e601-swaps.mjs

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

// --- Pure rules -------------------------------------------------------------------------------------
const SF = await import("../ui/swap-sell-from.js");
const SK = await import("../ui/send-kaspa-components.js");
const { QUANTUM_INDEX_BASE } = await import("../engine/quantum.js");
const KAS = 100_000_000n;
const Q0 = QUANTUM_INDEX_BASE;

const chatting = { address: "kaspa:qchat", balanceSompi: 5n * KAS };
const entries = [
  { index: 0, address: "kaspa:qa0", label: "Address #1", balanceSompi: KAS / 2n, hidden: false },
  { index: 1, address: "kaspa:qa1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false },
  { index: 2, address: "kaspa:qa2", label: "Address #3", balanceSompi: 2n * KAS, hidden: true },
  { index: 3, address: "kaspa:qa3", label: "Address #4", balanceSompi: 0n, hidden: false },
  { index: 4, address: "kaspa:qa4", label: "Address #5", balanceSompi: 0n, hidden: true },
  { index: Q0, address: "kaspa:pq0", label: "Quantum #1", balanceSompi: 3n * KAS, hidden: false },
  { index: Q0 + 1, address: "kaspa:pq1", label: "Quantum #2", balanceSompi: 0n, hidden: false },
];
const units = { "kaspa:qa4": 2_000_000n, "kaspa:qchat": 1_000_000n };
const unitsOf = (a) => units[a] ?? 0n;

await check("Sell lists every address holding Kaspa: the Chatting Address first, then regular, then quantum", () => {
  const list = SF.sellFromChoices({ anyCoin: true, chatting, entries, unitsOf, quantumSpent: () => false });
  assert.deepEqual(list.map((c) => c.target.label), ["Chatting Address", "Address #1", "Address #2", "Address #3", "Address #5", "Quantum #1"]);
  assert.equal(list[0].target.spendingIndex, null);
  assert.equal(list[0].target.units, 1_000_000n, "the Chatting Address's kUSDT");
  assert.ok(list.find((c) => c.target.label === "Address #3"), "a hidden one holding Kaspa is there");
  assert.ok(list.find((c) => c.target.label === "Address #5"), "a hidden one holding only kUSDT is there");
  assert.ok(!list.find((c) => c.target.label === "Address #4"), "an empty one isn't");
  const q = list.find((c) => c.target.label === "Quantum #1");
  assert.equal(q.quantum, "protected");
  assert.equal(q.blocked, false, "Sell can go from a quantum address");
  assert.ok(!list.find((c) => c.target.label === "Quantum #2"), "an empty quantum one isn't listed");
  const spent = SF.sellFromChoices({ anyCoin: true, chatting, entries, unitsOf, quantumSpent: (a) => a === "kaspa:pq0" });
  assert.equal(spent.find((c) => c.target.label === "Quantum #1").quantum, "revealedWithFunds");
});

await check("Buy kUSDT: the Chatting Address last, pickable, never the default; funded quantum blocked (K efebfbf2)", () => {
  const list = SF.sellFromChoices({ anyCoin: false, chatting, entries, unitsOf });
  assert.deepEqual(list.map((c) => c.target.label), ["Address #1", "Address #2", "Address #3", "Address #5", "Chatting Address", "Quantum #1"]);
  assert.equal(list.find((c) => c.target.label === "Chatting Address").blocked, false);
  assert.equal(list.find((c) => c.target.label === "Quantum #1").blocked, true);
  // nothing picked (the Chatting Address is the fallback): listed, but another that can pay is the default
  const fallback = { label: "Chatting Address", address: chatting.address, spendingIndex: null };
  assert.equal(SF.hasValidSellPick({ target: fallback, choices: list }), true);
  // Address #1 holds 0.5 KAS (no more than the 1.8 a buy keeps): Address #2 is picked
  const pick = SF.defaultSellPick({ anyCoin: false, target: fallback, choices: list });
  assert.equal(pick.label, "Address #2");
  // the Chatting Address picked by the person stays
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, picked: true, choices: list }), null);
  // a valid pick stays
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: list[0].target, picked: true, choices: list }), null);
  // a quantum pick (from Sell) isn't valid here: replaced (audit 2026-11-28 M5)
  const quantum = { label: "Quantum #1", address: "kaspa:pq0", spendingIndex: Q0 };
  assert.equal(SF.hasValidSellPick({ target: quantum, choices: list }), false);
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: quantum, choices: list }).label, "Address #2");
  // no other address can pay: the Chatting Address is the default
  const none = SF.sellFromChoices({ anyCoin: false, chatting, entries: [entries[5]] });
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, choices: none }).label, "Chatting Address");
  // the only other address holds too little: the funded Chatting Address can pay, so it's picked
  const little = SF.sellFromChoices({ anyCoin: false, chatting, entries: [entries[0]] });
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, choices: little }).label, "Chatting Address");
  // nothing can pay at all: the first one listed, still (its row says why)
  const broke = SF.sellFromChoices({ anyCoin: false, chatting: { ...chatting, balanceSompi: 0n }, entries: [entries[0]] });
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, choices: broke }).label, "Address #1");
});

await check("K's words, exactly", () => {
  assert.equal(SF.SELL_FROM_TEXT.sellQuestion, "Where are you selling from?");
  assert.equal(SF.SELL_FROM_TEXT.buyKusdtQuestion, "Which address pays for the kUSDT?");
  assert.equal(SF.SELL_FROM_TEXT.sellNote, "Your Kaspa is sent from this address.");
  assert.equal(SF.SELL_FROM_TEXT.buyKusdtNote, "Your Kaspa is sent from this address, and your kUSDT lands on that same address.");
  assert.equal(SF.SELL_FROM_TEXT.noneCanBuy, undefined, "the red note is gone (K efebfbf2)");
  assert.equal(SF.SELL_FROM_TEXT.quantumBlocked, "kUSDT can't be held on a quantum-protected address, so it can't pay for kUSDT.");
  assert.equal(SF.SELL_FROM_TEXT.noKusdtFootnote, "To sell for kUSDT, pick a regular address: kUSDT can't be held on a quantum-protected one.");
  assert.equal(SF.SELL_FROM_TEXT.buyKusdtRowSubtitle, "Pay with Kaspa from one of your addresses. The kUSDT lands on that address.");
  assert.equal(SF.needsMoreToBuyText(), "Needs more than 1.8 KAS to buy kUSDT.");
  assert.equal(SK.QUANTUM_NOT_USABLE_HERE, "A quantum-protected address can't be used here.");
  assert.equal(SK.LOCKED_SOURCE_NOT_IN_ACCOUNT, "This address isn't part of the account you're signed in to.");
});

await check("Sell's coins: kUSDT from a regular address, the Chatting Address too (K efebfbf2)", () => {
  assert.equal(SF.sellOffersKusdt(null), false, "no address at all");
  assert.equal(SF.sellOffersKusdt({ address: "kaspa:qchat", spendingIndex: null }), true);
  assert.equal(SF.sellOffersKusdt({ address: "kaspa:pq0", spendingIndex: Q0 }), false);
  assert.equal(SF.sellOffersKusdt({ address: "kaspa:qa1", spendingIndex: 1 }), true);
});

await check("L6: a sale's refund address is the regular address sold from, else the Chatting Address", () => {
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting: "kaspa:qchat" }), "kaspa:qa1");
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:pq0", spendingIndex: Q0 }, chatting: "kaspa:qchat" }), "kaspa:qchat");
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: null, chatting: "kaspa:qchat" }), "kaspa:qchat");
  assert.equal(SF.saleRefundAddress({ fromIsKas: false, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting: "kaspa:qchat" }), null, "a buy: paid from elsewhere");
});

await check("L5 and the buy's red note: what the picked address holds against the order", () => {
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: 5n * KAS, label: "Quantum #1" }), "Quantum #1 has 3 KAS, less than this sale.");
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: 3n * KAS, label: "Quantum #1" }), null, "all of it is fine");
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: null, typedSompi: 5n * KAS }), null, "not known yet: nothing said");
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: null }), null, "nothing typed");
  assert.equal(SF.sellShortfallText({ kasSends: false, kasSompi: 0n, typedSompi: 5n * KAS }), null, "buying Kaspa: not this address");
  assert.equal(SF.sellShortfallText({ kusdt: true, kasSends: true, kasSompi: KAS / 2n, label: "Address #1" }),
    "Address #1 has 0.5 KAS. Buying kUSDT needs more than 1.8 KAS on this address, so this purchase can't be done.");
  assert.equal(SF.sellShortfallText({ kusdt: true, kasSends: true, kasSompi: 2n * KAS, label: "Address #1" }), null);
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 0n, typedSompi: KAS, label: "" }), "This address has 0 KAS, less than this sale.");
});

await check("Send KAS from K: locked to the sale's address; none kept, the Chatting Address unlocked", () => {
  assert.deepEqual(SF.sellSendSource({ label: "Quantum #1", address: "kaspa:pq0", spendingIndex: Q0 }), { spendingIndex: Q0, address: "kaspa:pq0", locked: true });
  assert.deepEqual(SF.sellSendSource({ label: "Chatting Address", address: "kaspa:qchat", spendingIndex: null }), { spendingIndex: null, address: "kaspa:qchat", locked: true });
  assert.deepEqual(SF.sellSendSource(undefined), { spendingIndex: null, address: null, locked: false });
});

await check("L7: a locked send acted on by index refuses when the index's address isn't the source's", () => {
  assert.equal(SK.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "KASPA:QA1" }), false);
  assert.equal(SK.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "kaspa:qother" }), true);
  assert.equal(SK.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: null }), true, "can't be derived: refused");
  assert.equal(SK.lockedSourceMismatch({ expectedAddress: null, derivedAddress: "kaspa:qx" }), false, "no locked source: nothing to check");
  const app = read("ui", "app.js");
  assert.match(app, /if \(lockedSourceMismatch\(\{ expectedAddress: expected, derivedAddress: derived \}\)\) \{ showCopyToast\(LOCKED_SOURCE_NOT_IN_ACCOUNT\); return; \}/, "refused as it opens");
  assert.match(app, /if \(sendKaspaSourceMismatch\(\)\) return Promise\.reject\(new Error\(LOCKED_SOURCE_NOT_IN_ACCOUNT\)\);/, "and at the send itself");
});

await check("every address chooser: hidden funded ones shown; with excludeQuantum a funded quantum one listed, blocked", () => {
  const loaded = { chatting, spending: entries };
  const all = SK.ownAddressListRows(loaded);
  assert.deepEqual(all.spending.map((r) => r.title), ["Address #1", "Address #2", "Address #3", "Address #4", "Quantum #1", "Quantum #2"],
    "not hidden, or hidden holding Kaspa; regular ones, then quantum");
  assert.ok(all.spending.every((r) => !r.blocked));
  const regular = SK.ownAddressListRows(loaded, { excludeQuantum: true });
  assert.deepEqual(regular.spending.map((r) => r.title), ["Address #1", "Address #2", "Address #3", "Address #4", "Quantum #1"], "an empty quantum one left out");
  assert.equal(regular.spending.find((r) => r.title === "Quantum #1").blocked, true);
  assert.equal(regular.chatting[0].title, "Chatting Address");
  const src = read("ui", "send-kaspa-components.js");
  assert.match(src, /if \(picked && !picked\.blocked\) onPick\?\.\(picked\.source\);/, "a blocked row can't be picked");
  assert.match(src, /\$\{r\.blocked \? blockedAddressNoteHtml\(QUANTUM_NOT_USABLE_HERE\) : ""\}/);
  assert.match(src, /if \(saved\?\.chatting\?\.address \|\| saved\?\.spending\?\.length\) paint\(saved\);/, "the saved list at once");
  const app = read("ui", "app.js");
  assert.match(app, /savedEntries: savedOwnAddressEntries,/, "every Choose an Address gets the saved list");
});

// --- The screen (ui/swaps.js) against mocked ChangeNOW ---------------------------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.window = { setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: (id) => clearTimeout(id), open: () => {} };
const handlers = {};
const root = { innerHTML: "", contains: () => false, querySelector: () => null, querySelectorAll: () => [], addEventListener: (type, fn) => { handlers[type] = fn; } };
globalThis.document = { activeElement: null, querySelector: (sel) => (sel === "[data-swaps-root]" ? root : null), addEventListener: () => {} };
const calls = [];
let createAnswer = null;
window.fetch = async (url, init = {}) => {
  const text = String(url);
  calls.push({ url: text, method: init.method || "GET", body: init.body || null });
  const reply = (body) => ({ ok: true, status: 200, headers: { get: () => "" }, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (text.includes("__swap")) return reply("on");
  if (text.includes("estimated-amount")) return reply({ fromAmount: 5, toAmount: 2.25 });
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

let account = "kaspa:qchat";
const agreed = (kind) => `kachat-account-data-v1:${account}:kachat-swap-agreement-${kind}-v1`;
store.set(agreed("changenow"), "1");
store.set(agreed("trestly"), "1");
let listed = { chatting, spending: entries };
let liveAsked = 0;
// the node's list when it differs from the saved one, and a gate holding it back (audit 2026-11-29 #1)
let liveListed = null;
let liveGate = null;
let kusdtRefreshes = 0;
const sends = [];
const kasOf = { "kaspa:pq0": 3n * KAS, "kaspa:qa1": 10n * KAS };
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
  sendKasTo: (request) => sends.push(request),
  addressChoices: {
    saved: () => listed,
    live: async () => { liveAsked += 1; if (liveGate) await liveGate; return liveListed || listed; },
    kusdtUnitsOf: unitsOf,
    refreshKusdt: async () => { kusdtRefreshes += 1; },
    quantumSpent: () => false,
  },
  kusdt: {
    balancesOf: async (address, { kasOnly = false } = {}) => ({ kasSompi: kasOf[address] ?? 0n, units: kasOnly ? null : (units[address] ?? 0n) }),
    fromChoices: async () => [
      { label: "Chatting Address", address: "kaspa:qchat", spendingIndex: null, units: 1_000_000n },
      { label: "Address #5", address: "kaspa:qa4", spendingIndex: 4, units: 2_000_000n },
    ],
  },
};
const swaps = await import("../ui/swaps.js");
swaps.initSwaps(deps);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
await settle();
const el = (attrs) => ({ closest: (sel) => { const m = /^\[([^\]=]+)\]$/.exec(sel); if (!m || !(m[1] in attrs)) return null; const node = attrs[m[1]]; node.dataset ??= {}; return node; } });
const click = async (attr, dataset = {}) => { handlers.click({ target: el({ [attr]: { dataset } }) }); await settle(); };
const typeInto = async (field, value) => { handlers.input({ target: el({ "data-swap-field": { value, dataset: { swapField: field }, readOnly: false } }) }); await settle(); };
const rowIndex = (label) => {
  const rows = [...root.innerHTML.matchAll(/data-swap-sell-from="(\d+)"[\s\S]*?<strong>([^<]+)<\/strong>/g)];
  const row = rows.find((m) => m[2] === label);
  return row ? row[1] : null;
};
const posts = () => calls.filter((c) => c.method === "POST");

await check("Sell: where from first, the Chatting Address picked; a quantum address leaves kUSDT out with K's note", async () => {
  swaps.openSwapFlow("sell");
  await settle();
  const html = root.innerHTML;
  assert.match(html, /<h1 class="kaposts-title">Sell Kaspa<\/h1>/);
  assert.match(html, /Where are you selling from\?/);
  assert.match(html, /Your Kaspa is sent from this address\./);
  assert.match(html, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Chatting Address<\/strong>/, "the Chatting Address picked to start with");
  assert.match(html, /<strong>Quantum #1<\/strong><span class="quantum-tag safe">Quantum Protected<\/span>/);
  assert.match(html, /<strong>Address #3<\/strong>/, "a hidden one holding Kaspa");
  assert.doesNotMatch(html, /<strong>Address #4<\/strong>/, "an empty one isn't");
  assert.doesNotMatch(html, /data-swap-sell-continue disabled/);
  assert.ok(liveAsked >= 1, "the node's list replaces the saved one");
  assert.ok(kusdtRefreshes >= 1, "kUSDT: only the wallet's own stale refresh (M6)");
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Quantum #1") });
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Quantum #1<\/strong>/);
  await click("data-swap-sell-continue");
  const coins = root.innerHTML;
  assert.match(coins, /What do you want for your Kaspa\?/);
  assert.match(coins, /To sell for kUSDT, pick a regular address: kUSDT can(?:'|&#39;)t be held on a quantum-protected one\./);
  assert.doesNotMatch(coins, /data-swap-choice="kusdt"/, "no kUSDT from a quantum address");
  // a kUSDT click there anyway does nothing
  await click("data-swap-choice", { swapChoice: "kusdt" });
  assert.match(root.innerHTML, /What do you want for your Kaspa\?/);
});

await check("a ChangeNOW sale: red when bigger than the address holds (L5), refund to the Chatting Address (L6), Send KAS from K locked", async () => {
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  assert.match(root.innerHTML, /Sell Kaspa for XRP/);
  assert.doesNotMatch(root.innerHTML, /Swap From/, "no Swap From row");
  await typeInto("send", "5");
  await settle();
  assert.match(root.innerHTML, /<p class="swap-max-note swap-shortfall">Quantum #1 has 3 KAS, less than this sale\.<\/p>/);
  handlers.input({ target: el({ "data-swap-payout": { value: "rMyExchange" } }) });
  createAnswer = (body) => ({ id: "ex-q", payinAddress: "kaspa:qdeposit", payoutAddress: body.address, fromCurrency: "kas", toCurrency: "xrp", fromAmount: Number(body.fromAmount), toAmount: 2.25, status: "new" });
  await click("data-swap-create");
  await settle();
  const body = JSON.parse(posts().pop().body);
  assert.equal(body.refundAddress, "kaspa:qchat", "a quantum address sold from: refunds to the Chatting Address");
  assert.match(root.innerHTML, /data-swap-send-kas="ex-q"/);
  await click("data-swap-send-kas", { swapSendKas: "ex-q" });
  assert.deepEqual(sends.pop().source, { spendingIndex: Q0, address: "kaspa:pq0", locked: true });
});

await check("a sale from a regular address offers kUSDT and refunds to it", async () => {
  swaps.openSwapFlow("sell");
  await settle();
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Address #2") });
  await click("data-swap-sell-continue");
  assert.match(root.innerHTML, /data-swap-choice="kusdt"/);
  assert.doesNotMatch(root.innerHTML, /To sell for kUSDT/);
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  await typeInto("send", "5");
  await settle();
  assert.doesNotMatch(root.innerHTML, /swap-shortfall/, "10 KAS covers it");
  handlers.input({ target: el({ "data-swap-payout": { value: "rMyExchange" } }) });
  createAnswer = (b) => ({ id: "ex-r", payinAddress: "kaspa:qdeposit2", payoutAddress: b.address, fromAmount: Number(b.fromAmount), toAmount: 2.25, status: "new" });
  await click("data-swap-create");
  await settle();
  assert.equal(JSON.parse(posts().pop().body).refundAddress, "kaspa:qa1");
  await click("data-swap-send-kas", { swapSendKas: "ex-r" });
  assert.deepEqual(sends.pop().source, { spendingIndex: 1, address: "kaspa:qa1", locked: true });
});

await check("a purchase sends no refund address (paid from elsewhere)", async () => {
  swaps.openSwapFlow("buy");
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  await click("data-swap-continue");
  await typeInto("send", "5");
  createAnswer = (b) => ({ id: "ex-buy", payinAddress: "rDeposit", payoutAddress: b.address, fromAmount: Number(b.fromAmount), toAmount: 2.25, status: "new" });
  await click("data-swap-create");
  await settle();
  assert.ok(!("refundAddress" in JSON.parse(posts().pop().body)));
});

await check("Buy kUSDT: which address pays, never the Chatting Address, the first that can buy picked, quantum locked", async () => {
  swaps.openSwapFlow("buyKusdt");
  await settle();
  const html = root.innerHTML;
  assert.match(html, /<h1 class="kaposts-title">Buy kUSDT<\/h1>/);
  assert.match(html, /Which address pays for the kUSDT\?/);
  assert.match(html, /Your Kaspa is sent from this address, and your kUSDT lands on that same address\./);
  assert.match(html, /<strong>Address #5<\/strong>[\s\S]*?<strong>Chatting Address<\/strong>[\s\S]*?<strong>Quantum #1<\/strong>/, "the Chatting Address after the regular ones");
  assert.match(html, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Address #2<\/strong>/, "Address #1 holds too little: Address #2");
  assert.match(html, /<strong>Address #1<\/strong>[\s\S]*?Needs more than 1\.8 KAS to buy kUSDT\./);
  assert.match(html, /swap-sell-from-row blocked"[^>]*aria-disabled="true">[\s\S]*?<strong>Quantum #1<\/strong>[\s\S]*?kUSDT can(?:'|&#39;)t be held on a quantum-protected address, so it can(?:'|&#39;)t pay for kUSDT\./);
  assert.match(html, /<strong>Address #5<\/strong>/, "a hidden one holding only kUSDT");
  assert.match(html, /<strong>Address #3<\/strong>/, "a hidden one holding Kaspa");
  // a blocked row can't be picked
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Quantum #1") });
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Address #2<\/strong>/);
  await click("data-swap-sell-continue");
  assert.match(root.innerHTML, /Sell Kaspa for kUSDT/);
  assert.doesNotMatch(root.innerHTML, /Swap From/, "the order has no Swap From row");
});

await check("Buy kUSDT with no other address holding Kaspa: the Chatting Address is picked, Continue on (K efebfbf2)", async () => {
  account = "kaspa:qbob";
  swaps.resetSwapsForAccount();
  listed = { chatting: { address: "kaspa:qbob", balanceSompi: 4n * KAS }, spending: [{ index: Q0, address: "kaspa:pqb", label: "Quantum #1", balanceSompi: KAS, hidden: false }] };
  swaps.openSwapFlow("buyKusdt");
  await settle();
  assert.doesNotMatch(root.innerHTML, /swap-sell-from-none|None of your addresses/);
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Chatting Address<\/strong>/);
  assert.doesNotMatch(root.innerHTML, /data-swap-sell-continue disabled/);
  await click("data-swap-sell-continue");
  assert.match(root.innerHTML, /Sell Kaspa for kUSDT/);
});

await check("audit 2026-11-29 #1: Buy kUSDT's default isn't the person's pick: the node's list moves it to an address that can pay", async () => {
  account = "kaspa:qcara";
  swaps.resetSwapsForAccount();
  const cara = { address: "kaspa:qcara", balanceSompi: 4n * KAS };
  // saved: Address #2 empty, so only the Chatting Address can pay and is the default
  listed = { chatting: cara, spending: [{ index: 1, address: "kaspa:qc1", label: "Address #2", balanceSompi: 0n, hidden: false }] };
  let release;
  liveGate = new Promise((resolve) => { release = resolve; });
  liveListed = { chatting: cara, spending: [{ index: 1, address: "kaspa:qc1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false }] };
  swaps.openSwapFlow("buyKusdt");
  await settle();
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Chatting Address<\/strong>/, "the saved list's default");
  release();
  await settle();
  liveGate = null;
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Address #2<\/strong>/, "the live list's Address #2, not the stuck default");
  // the person's own tap on the Chatting Address does stick
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Chatting Address") });
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Chatting Address<\/strong>/);
  await click("data-swap-sell-continue");
  assert.match(root.innerHTML, /Sell Kaspa for kUSDT/);
  liveListed = null;
});

await check("audit 2026-11-29 #1: Sell's pick doesn't carry into Buy kUSDT", async () => {
  account = "kaspa:qchat";
  swaps.resetSwapsForAccount();
  listed = { chatting, spending: entries };
  swaps.openSwapFlow("sell");
  await settle();
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Chatting Address") });
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Chatting Address<\/strong>/);
  swaps.openSwapFlow("buyKusdt");
  await settle();
  assert.match(root.innerHTML, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Address #2<\/strong>/, "Buy kUSDT's own default: Address #2");
  const src = read("ui", "swaps.js");
  assert.match(src, /picked: kusdtFromPickedByPerson, choices/);
  assert.match(src, /setKusdtFrom\(c\.target\);\n\s+kusdtFromPickedByPerson = true;/, "set only on a row tap");
});

await check("M5: Buy Kaspa with kUSDT drops an address picked on another step that its list doesn't offer", async () => {
  account = "kaspa:qchat";
  swaps.resetSwapsForAccount();
  listed = { chatting, spending: entries };
  swaps.openSwapFlow("sell");
  await settle();
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Quantum #1") });
  swaps.openSwapFlow("buy");
  await click("data-swap-choice", { swapChoice: "kusdt" });
  await settle();
  assert.match(root.innerHTML, /swap-dest-row picked"[^>]*>[\s\S]*?<strong>Chatting Address<\/strong>/, "back to the Chatting Address");
  assert.doesNotMatch(root.innerHTML, /Quantum #1/);
});

await check("the wiring: the deposit's send, the account switch, the Buy sheet, no Swap From picker", () => {
  const src = read("ui", "swaps.js");
  assert.match(src, /if \(soldFrom\?\.address\) sellSourceBySwapId\.set\(transaction\.id, \{ \.\.\.soldFrom \}\);/);
  assert.match(src, /sellSourceBySwapId\.clear\(\);\n\s+sellFromState = null;/, "cleared with the account (L7)");
  assert.match(src, /const response = await client\.create\(from, to, amountStr, payoutAddress, extraId, refundAddress\);/);
  assert.doesNotMatch(src, /KusdtSwapFromPicker \(K|openKusdtFromPicker|data-swap-kusdt-from|Swap From \(kUSDT Lands Here\)/);
  assert.match(src, /if \(isTrestlyCoin\(coin\)\) \{ openSwapFlow\("buyKusdt"\); return; \}/, "Send kUSDT's swap opens Buy kUSDT");
  assert.match(src, /deps\.kusdt\.balancesOf\(target\.address, \{ kasOnly \}\)/, "a Kaspa sale reads the address's KAS only");
  assert.match(src, /const keep = kusdtBalances\.key === key \? kusdtBalances : \{ kasSompi: null, units: null \};/, "L2: another address never shows the last one's KAS");
  const app = read("ui", "app.js");
  // the Wallet's Buy is the card purchases and its Swap Kaspa with kUSDT (K 5d9bb760,
  // tools/test-ios-5d9bb760-swap.mjs): no Buy kUSDT row on the funding cards' sheet
  assert.doesNotMatch(app, /openBuyKaspa\(\{ offersKusdt: true \}\)|choice === "kusdt"/);
  assert.match(app, /\.\.\.\(locked \? \{ spendingIndex: source\.spendingIndex, lockSource: true, sourceAddress: source\.address \} : \{\}\),/);
  assert.match(app, /refreshKusdt: \(\) => kusdtWallet\?\.refreshIfStale\(\),/, "M6: never every revealed address");
  const quote = read("ui", "swap-quote.js");
  assert.match(quote, /\.\.\.\(refundAddress \? \{ refundAddress: String\(refundAddress\) \} : \{\}\), flow: "standard",/);
});

if (failures.length) {
  console.error(`test-ios-09c9e601-swaps: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log(`test-ios-09c9e601-swaps: ${passed} passed`);
