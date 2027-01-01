// AUDIT 2026-11-29's swap, send and money fixes on Desktop. ChangeNOW, Trestly and the page are
// mocked: nothing here reaches a network, nothing is sent, and no key is real. Covers:
//   #1 Buy kUSDT's default is not the person's pick (more in tools/test-ios-09c9e601-swaps.mjs);
//   #2 a swap's deposit sent from K is recorded the moment the node takes it, and one the network
//      never answered (SEND_OUTCOME_UNKNOWN) is kept as pending, its status to check, never the
//      "Send KAS from K" button again;
//   #3 "Swap kUSDT instead" goes to kUSDT's own address step, never the order switched in place;
//   #4 a fresh payout slot is checked on chain, every candidate (the last too), a failed lookup
//      asked once more and then refused, and the preview shows the checked slot;
//   #5 the deposit asks for ChangeNOW's own fromAmount, shown and sent by Send KAS from K;
//   #6 Cold Storage's KAS / currency switch pins the KAS, and Max fills the exact sompi;
//   #7 payment_notice's amountSompi read exactly, and a payment record written exactly.
// Run from the repo root:
//
//   node tools/test-audit-2026-11-29-swaps.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const read = (...p) => readFileSync(join(repo, ...p), "utf8");
const app = read("ui", "app.js");
const swapsSrc = read("ui", "swaps.js");
const cold = read("ui", "coldstorage.js");
const fnSource = (src, name) => {
  const start = src.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} is defined`);
  const open = src.indexOf("{", src.indexOf(")", start));
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
};

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// --- Pure rules -------------------------------------------------------------------------------------
const Q = await import("../ui/swap-quote.js");
const W = await import("../ui/kusdt-wallet.js");
const PN = await import("../engine/payment-notice.js");
const KP = await import("../engine/kasia-protocol.js");

await check("#4 firstVerifiedFreshIndex: never-used taken, used skipped, the last candidate checked too", async () => {
  const asked = [];
  const used = new Set([5, 6]);
  const found = await W.firstVerifiedFreshIndex({ start: 5, usedState: async (i) => { asked.push(i); return used.has(i); } });
  assert.deepEqual(found, { index: 7 });
  assert.deepEqual(asked, [5, 6, 7]);
  // 20 tries: the 20th candidate is checked, and when it's used too, nothing is handed out
  const all = [];
  const none = await W.firstVerifiedFreshIndex({ start: 0, usedState: async (i) => { all.push(i); return true; } });
  assert.deepEqual(none, { index: null, reason: "allUsed" });
  assert.equal(all.length, 20);
  assert.equal(all.at(-1), 19, "the last candidate was asked, not returned unchecked");
  const lastFresh = await W.firstVerifiedFreshIndex({ start: 0, usedState: async (i) => i !== 19 });
  assert.deepEqual(lastFresh, { index: 19 });
  // `next` skips taken slots (kUSDT, reserved)
  const skipping = await W.firstVerifiedFreshIndex({ start: 0, next: (i) => W.freshRegularIndex(i, [1, 2]), usedState: async (i) => i === 0 });
  assert.deepEqual(skipping, { index: 3 });
});

await check("#4 a lookup that can't answer is asked once more, then refused - never taken as fresh", async () => {
  let n = 0;
  const flaky = await W.firstVerifiedFreshIndex({ start: 4, usedState: async () => { n += 1; return n === 1 ? null : false; } });
  assert.deepEqual(flaky, { index: 4 }, "the second answer counts");
  let m = 0;
  const down = await W.firstVerifiedFreshIndex({ start: 4, usedState: async () => { m += 1; return null; } });
  assert.deepEqual(down, { index: null, reason: "unchecked" });
  assert.equal(m, 2, "asked twice, no more");
  const later = await W.firstVerifiedFreshIndex({ start: 4, usedState: async (i) => (i === 4 ? true : null) });
  assert.deepEqual(later, { index: null, reason: "unchecked" }, "a used slot, then one that can't be checked");
  const noAddress = await W.firstVerifiedFreshIndex({ start: 4, usedState: async () => undefined });
  assert.deepEqual(noAddress, { index: null, reason: "noAddress" });
  assert.match(W.FRESH_SLOT_UNCHECKED_MESSAGE, /couldn't check/);
});

await check("#4 the app: the payout refuses with why; the preview starts where the payout does and shows the checked slot", () => {
  const slot = fnSource(app, "verifiedFreshRegularSlot");
  assert.match(slot, /const found = await firstVerifiedFreshIndex\(\{/);
  assert.match(slot, /return address \? spendingAddressUsedState\(address, owner\) : undefined;/);
  assert.doesNotMatch(fnSource(app, "verifiedFreshRegularIndex"), /used !== true/, "a failed lookup isn't fresh");
  assert.match(app, /if \(slot\.index == null\) throw new Error\(slot\.message \|\| "K couldn't find a fresh address\. Try again\."\);/);
  // the swap's own hold aside, and the checked slot held for it (K e0ecf6ec holdFreshRegularIndex(.swapPayout))
  assert.match(app, /nextFreshSpendingIndex: \(\) => \(activeAccountMnemonic\(\) \? freshRegularIndex\(getSpendingState\(\)\.maxIndex, \[\.\.\.kusdtListedSpendingIndices\(\), \.\.\.reservedReceiveIndexSet\(engine\.address, \{ except: FRESH_SLOT_PURPOSE\.swapPayout \}\)\]\) : null\),/);
  assert.match(app, /checkedFreshSpendingIndex: async \(\) => \(await verifiedFreshRegularSlot\(engine\.address, \{ purpose: FRESH_SLOT_PURPOSE\.swapPayout \}\)\)\.index,/);
});

await check("#5 changeNowFromAmountText: ChangeNOW's figure, exact, Kaspa rounded up to a sompi", () => {
  assert.equal(Q.changeNowFromAmountText(5.03, "5", 8), "5.03");
  assert.equal(Q.changeNowFromAmountText("5.030000", "5", 8), "5.03");
  assert.equal(Q.changeNowFromAmountText(1e-7, "0.0000001", 8), "0.0000001");
  assert.equal(Q.changeNowFromAmountText("1.000000001", "1", 8), "1.00000001", "never less than ChangeNOW asked");
  assert.equal(Q.changeNowFromAmountText(0.123456789012, "0.12", 18), "0.123456789012");
  assert.equal(Q.changeNowFromAmountText(null, "5", 8), "5", "none named: the typed amount");
  assert.equal(Q.changeNowFromAmountText("abc", "5", 8), "5");
  assert.equal(Q.changeNowFromAmountText(0, "5", 8), "5");
  assert.match(swapsSrc, /fromAmount: changeNowFromAmountText\(response\?\.fromAmount, amountStr, from\.ticker === "kas" \? 8 : 18\),/);
});

await check("#2 recordDepositSend: sent, or pending when the network never answered", () => {
  const swap = { id: "x", kasSendTxId: null };
  assert.equal(Q.recordDepositSend(swap, { txid: "aa", unconfirmed: true }), true);
  assert.deepEqual(swap, { id: "x", kasSendTxId: "aa", kasSendUnconfirmed: true });
  const plain = { id: "y", kasSendTxId: null };
  assert.equal(Q.recordDepositSend(plain, { txid: "bb" }), true);
  assert.deepEqual(plain, { id: "y", kasSendTxId: "bb" });
  assert.equal(Q.recordDepositSend(plain, { txid: "bb" }), false, "the close after the submit changes nothing");
  assert.equal(Q.recordDepositSend(plain, { txid: "cc", unconfirmed: true }), false, "a known send isn't made pending");
  const noId = { id: "z", kasSendTxId: null };
  Q.recordDepositSend(noId, { txid: null, unconfirmed: true });
  assert.equal(noId.kasSendUnconfirmed, true);
  assert.equal(Q.recordDepositSend(null, { txid: "dd" }), false);
});

await check("#2 the app: the opener hears the txid as the node takes it, and SEND_OUTCOME_UNKNOWN's txid", () => {
  assert.match(fnSource(app, "makeSendController"), /try \{ onFailed\?\.\(error, \{ destination \}\); \} catch/);
  assert.match(app, /sendFn: (?:\(args\) => sendKaspaSendAndWatch\(args, )?(?:async )?\(\{ destination, amountKas, feeKas, selectedOutpoints \}\) => \{\n\s+\/\/[^\n]*\n\s+sendKaspaSubmitHooks = sendKaspaSendHooks;/, "taken per send");
  assert.match(app, /if \(txid\) \{ try \{ sendKaspaSubmitHooks\?\.onSubmitted\?\.\(String\(txid\)\); \} catch/);
  assert.match(app, /if \(error\?\.code !== SEND_OUTCOME_UNKNOWN\) return;[\s\S]{0,160}?try \{ sendKaspaSubmitHooks\?\.onOutcomeUnknown\?\.\(error\.txid \? String\(error\.txid\) : null\); \} catch/);
  assert.match(app, /paymentRequest: makePaymentRequest\(\{ address, amountSompi \}\), swapDeposit: true, prefillAddress: address, prefillName: "ChangeNOW", onClosed, onSubmitted, onOutcomeUnknown,/);
});

await check("#6 Cold Storage: the unit switch pins the KAS, Max fills the exact sompi", () => {
  const toggle = cold.slice(cold.indexOf('if (event.target.closest("[data-cold-send-unit]")) {'), cold.indexOf("// --- The review's fee"));
  assert.match(toggle, /send\.kasPin = kasText != null \? \{ shown: send\.amountText, kas: kasText \} : null;/);
  assert.match(toggle, /send\.amountText = kasText \?\? \(sompi != null \? kasTextFromSompi\(sompi\) : ""\);/);
  assert.doesNotMatch(toggle, /kas\.toFixed\(8\)/);
  assert.match(fnSource(cold, "sendAmountSompi"), /const pinned = sendPinnedKasText\(\);\n\s+if \(pinned != null\) \{\n\s+const sompi = sompiFromUserText\(pinned\);/);
  assert.match(fnSource(cold, "sendPinnedKasText"), /pin && send\.amountUnit === "fiat" && String\(send\.amountText \|\| ""\) === pin\.shown \? pin\.kas : null/);
  const max = fnSource(cold, "sendSetMax");
  assert.match(max, /const maxKasText = kasTextFromSompi\(maxSompi\);/);
  assert.doesNotMatch(max, /Number\(maxSompi\) \/ 1e8|toFixed\(8\)/);
  assert.match(max, /flow\.kasPin = fiatMax \? \{ shown: flow\.amountText, kas: maxKasText \} : null;/);
});

await check("#7 payment_notice: amountSompi read exactly, a big one too; other shapes still refused", () => {
  const tx = "a".repeat(64);
  const big = "12345678901234567"; // past 2^53
  const env = PN.parsePaymentPoolEnvelope(`{"type":"payment_notice","txId":"${tx}","amountSompi":${big},"address":"kaspa:qx"}`);
  assert.equal(env.kind, "notice");
  assert.equal(env.notice.amountSompi, 12345678901234567n);
  assert.equal(PN.parsePaymentPoolEnvelope(`{"type":"payment_notice","txId":"${tx}","amountSompi":150000000,"address":"kaspa:qx","memo":"hi"}`).notice.amountSompi, 150_000_000n);
  for (const amount of ["1.5", "-1", "\"150\"", "true", "1e30", "99999999999999999999"]) {
    assert.equal(PN.parsePaymentPoolEnvelope(`{"type":"payment_notice","txId":"${tx}","amountSompi":${amount},"address":"kaspa:qx"}`), null, amount);
  }
  // the wire stays the same
  const text = PN.encodePaymentNotice({ txId: tx, amountSompi: 12345678901234567n, address: "kaspa:qx" });
  assert.equal(PN.parsePaymentNotice(text).amountSompi, 12345678901234567n);
});

await check("#7 the payment record: the same bytes as before for every amount JSON wrote, exact past 2^53", () => {
  const old = (note, amount, timestamp) => JSON.stringify({ type: "payment", message: String(note || ""), amount, timestamp, version: 1 });
  for (const [note, amount] of [["", 1], ["thanks \"x\" ünï", 150_000_000], ["", Number.MAX_SAFE_INTEGER]]) {
    assert.equal(KP.paymentRecordJson({ note, amountSompi: amount, createdAt: 1700000000123 }), old(note, amount, 1700000000123));
    assert.equal(KP.paymentRecordJson({ note, amountSompi: BigInt(amount), createdAt: 1700000000123 }), old(note, amount, 1700000000123));
  }
  assert.match(KP.paymentRecordJson({ amountSompi: 12345678901234567n, createdAt: 1 }), /"amount":12345678901234567,/);
  assert.match(KP.paymentRecordJson({ amountSompi: "12345678901234567", createdAt: 1 }), /"amount":12345678901234567,/);
  for (const bad of [0, 0n, -1n, 1.5, 2 ** 60, "1.5", null, undefined]) {
    assert.throws(() => KP.paymentRecordJson({ amountSompi: bad }), /Payment amount is required/, String(bad));
  }
  assert.doesNotMatch(app, /amountSompi: Number\((?:amountSompi|totalSompi|requestedSompi)\)/, "no float on the way in");
  assert.match(app, /buildPaymentPayload\(\{ receiver: contact\.address, note: memo, amountSompi: exactSompiArg\(requestedSompi\), sender: payer \}\)/);
  assert.match(app, /engine, receiver, note, amountSompi: exactSompiArg\(amountSompi\), postId: tip\.postId/);
});

// --- The screens, with ChangeNOW and the page mocked --------------------------------------------------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.window = { setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: (id) => clearTimeout(id), open: () => {} };
const handlers = {};
const root = { innerHTML: "", isConnected: false, contains: () => false, querySelector: () => null, querySelectorAll: () => [], addEventListener: (type, fn) => { handlers[type] = fn; } };
globalThis.document = { activeElement: null, hidden: false, querySelector: (sel) => (sel === "[data-swaps-root]" ? root : null), addEventListener: () => {} };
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

const KAS = 100_000_000n;
const account = "kaspa:qchat";
const agreed = (kind) => `kachat-account-data-v1:${account}:kachat-swap-agreement-${kind}-v1`;
store.set(agreed("trestly"), "1"); // ChangeNOW's is asked first (#3)
const entries = [
  { index: 0, address: "kaspa:qa0", label: "Address #1", balanceSompi: KAS / 2n, hidden: false },
  { index: 1, address: "kaspa:qa1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false },
];
const listed = { chatting: { address: account, balanceSompi: 5n * KAS }, spending: entries };
const sends = [];
const toasts = [];
let checkedFresh = async () => 7;
let reveal = async () => 7;
const deps = {
  engine: { drawQrFor: async () => {} },
  escapeHtml: (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  accountScopedKey: (key) => `kachat-account-data-v1:${account}:${key}`,
  nextFreshSpendingIndex: () => 5,
  checkedFreshSpendingIndex: () => checkedFresh(),
  spendingAddressAt: (index) => `kaspa:qa${index}`,
  revealNextSwapAddress: () => reveal(),
  showToast: (text) => toasts.push(text),
  currencySymbol: () => "$",
  copyTextToClipboard: async () => {},
  account: () => account,
  sendKasTo: (request) => sends.push(request),
  addressChoices: {
    saved: () => listed,
    live: async () => listed,
    kusdtUnitsOf: () => 0n,
    refreshKusdt: async () => {},
    quantumSpent: () => false,
  },
  kusdt: {
    balancesOf: async (address) => ({ kasSompi: address === "kaspa:qa1" ? 10n * KAS : KAS, units: 0n }),
    fromChoices: async () => [
      { label: "Chatting Address", address: account, spendingIndex: null, units: 1_000_000n },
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
  return rows.find((m) => m[2] === label)?.[1] ?? null;
};

await check("#3 selling: Swap kUSDT instead goes to Buy kUSDT's address step, the address tapped kept", async () => {
  swaps.openSwapFlow("sell");
  await settle();
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Address #2") });
  await click("data-swap-sell-continue");
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  assert.match(root.innerHTML, /data-swap-agreement="changenow"/, "ChangeNOW's agreement over the order");
  await click("data-swap-pick-kusdt");
  const html = root.innerHTML;
  assert.match(html, /<h1 class="kaposts-title">Buy kUSDT<\/h1>/);
  assert.match(html, /Which address pays for the kUSDT\?/, "the address step, not the order");
  assert.doesNotMatch(html, /Sell Kaspa for kUSDT/);
  assert.match(html, /swap-sell-from-row picked"[^>]*>[\s\S]*?<strong>Address #2<\/strong>/);
});

await check("#3 buying: Swap kUSDT instead goes to kUSDT's where-from step", async () => {
  swaps.openSwapFlow("buy");
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  await click("data-swap-continue");
  assert.match(root.innerHTML, /data-swap-agreement="changenow"/);
  await click("data-swap-pick-kusdt");
  await settle();
  const html = root.innerHTML;
  assert.match(html, /<h1 class="kaposts-title">Buy Kaspa<\/h1>/);
  assert.match(html, /kUSDT is paid from one address, and your Kaspa lands on that same address\./);
  assert.match(html, /data-swap-dest-kusdt="0"/);
  assert.doesNotMatch(html, /Buy Kaspa with kUSDT/, "not the order yet");
});

store.set(agreed("changenow"), "1");
swaps.resetSwapsForAccount(); // read again

await check("#4 the Fresh Address preview shows the slot checked on chain, not merely the next one", async () => {
  swaps.openSwapFlow("buy");
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  await settle();
  assert.match(root.innerHTML, /<code>kaspa:qa7<\/code>/, "the checked slot (5 and 6 used)");
  assert.doesNotMatch(root.innerHTML, /<code>kaspa:qa5<\/code>/);
});

await check("#4 a payout slot that can't be checked refuses the swap with why, nothing created", async () => {
  reveal = async () => { throw new Error(W.FRESH_SLOT_UNCHECKED_MESSAGE); };
  await click("data-swap-continue");
  await typeInto("send", "5");
  const before = calls.filter((c) => c.method === "POST").length;
  createAnswer = () => { throw new Error("no exchange should be created"); };
  await click("data-swap-create");
  await settle();
  assert.equal(calls.filter((c) => c.method === "POST").length, before, "ChangeNOW wasn't asked");
  // why, in red over the order's button (K 46bde0ad SwapFailureNote, audit 2026-12-01-2 M1)
  assert.ok(root.innerHTML.includes(W.FRESH_SLOT_UNCHECKED_MESSAGE.replace(/'/g, "&#39;")), "the note says why");
  assert.match(root.innerHTML, /class="swap-failure-note"/);
  reveal = async () => 7;
});

await check("#5 + #2: ChangeNOW's fromAmount on the deposit and in Send KAS from K; the send recorded as it goes", async () => {
  swaps.openSwapFlow("sell");
  await settle();
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Address #2") });
  await click("data-swap-sell-continue");
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  await typeInto("send", "5");
  handlers.input({ target: el({ "data-swap-payout": { value: "rMyExchange" } }) });
  createAnswer = (body) => ({ id: "ex-1", payinAddress: "kaspa:qdeposit", payoutAddress: body.address, fromCurrency: "kas", toCurrency: "xrp", fromAmount: 5.03, toAmount: 2.25, status: "waiting" });
  await click("data-swap-create");
  await settle();
  let html = root.innerHTML;
  assert.match(html, /<h2>Send 5\.03 Kaspa<\/h2>/, "ChangeNOW's figure, within 1% of the typed 5");
  assert.match(html, /data-swap-copy-amount="5\.03"/);
  await click("data-swap-send-kas", { swapSendKas: "ex-1" });
  const request = sends.pop();
  assert.equal(request.amountText, "5.03");
  assert.equal(typeof request.onSubmitted, "function");
  assert.equal(typeof request.onOutcomeUnknown, "function");
  // the node takes it: recorded at once, with the sheet still up
  request.onSubmitted("f".repeat(64));
  html = root.innerHTML;
  assert.match(html, /<small>Sent from K<\/small><code>f{64}<\/code>/);
  assert.doesNotMatch(html, /data-swap-send-kas=/);
  request.onClosed({ sent: true, txid: "f".repeat(64) });
  const saved = JSON.parse(store.get(`kachat-account-data-v1:${account}:kachat-swap-history-v1`) || "[]");
  const kept = saved.find((s) => s.id === "ex-1");
  assert.equal(kept?.kasSendTxId, "f".repeat(64), "saved with the swap");
  assert.equal(kept?.fromAmount, "5.03");
});

await check("#2 SEND_OUTCOME_UNKNOWN: the deposit is pending, its status to check, never the button again", async () => {
  createAnswer = (body) => ({ id: "ex-2", payinAddress: "kaspa:qdeposit2", payoutAddress: body.address, fromAmount: 5, toAmount: 2.25, status: "waiting" });
  swaps.openSwapFlow("sell");
  await settle();
  await click("data-swap-sell-from", { swapSellFrom: rowIndex("Address #2") });
  await click("data-swap-sell-continue");
  await click("data-swap-choice", { swapChoice: "xrp:xrp" });
  await typeInto("send", "5");
  handlers.input({ target: el({ "data-swap-payout": { value: "rMyExchange" } }) });
  await click("data-swap-create");
  await settle();
  await click("data-swap-send-kas", { swapSendKas: "ex-2" });
  const request = sends.pop();
  request.onOutcomeUnknown("e".repeat(64));
  request.onClosed({ sent: false, txid: null });
  const html = root.innerHTML;
  assert.match(html, /Sent — waiting for ChangeNOW/);
  assert.match(html, /<code>e{64}<\/code>/);
  assert.match(html, /data-swap-refresh="ex-2">Check Status<\/button>/);
  assert.doesNotMatch(html, /data-swap-send-kas=/, "no second payment offered");
  // a click on a stale button does nothing either (its Review had opened by itself, K bbb15042)
  sends.length = 0;
  await click("data-swap-send-kas", { swapSendKas: "ex-2" });
  assert.equal(sends.length, 0);
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`test-audit-2026-11-29-swaps: ${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`test-audit-2026-11-29-swaps: ${passed} passed`);
process.exit(0);
