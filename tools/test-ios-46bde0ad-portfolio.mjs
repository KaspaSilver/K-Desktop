// node tools/test-ios-46bde0ad-portfolio.mjs - K 46bde0ad (third 2026-12-01 audit), Portfolio,
// Arcade/Chess and Explorer parts K Desktop shares:
// - W2: Portfolio's Import Address skips the Kaspa txids of swaps the portfolio already holds
//   (added from Buy/Sell History under `changenow:<id>`).
// - M11: Add to Portfolio from an address's history flags a portfolio holding the swap that
//   transaction was part of (ui/portfolio.js portfolioIdsHoldingKaspaTx, used by ui/coldstorage.js).
// - R6: the Explorer's USD lines fall back to the app's saved USD price under a day old, else "–"
//   (never $0.00), and a transaction or address page redraws when a price lands.
// - L13: with Posts off, a stamped arcade score or bot win has no Share to KaPost (a failed stamp
//   still offers its retry).
// - L40: the promotion choices are labelled with the piece's name.
// Runs the real ui/portfolio.js (through Vite) against a stub DOM and a fake Kaspa REST API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { swapKaspaTxIds, swapHeldUnderKeys, portfolioKeysForKaspaTxId, kaspaTxIdsHeldAsSwaps, readStoredSwapHistory, SWAP_HISTORY_KEY } from "../ui/portfolio-swap-keys.js";
import { explorerUsdPrice, usdWorth, EXPLORER_SAVED_PRICE_MAX_AGE_MS } from "../engine/explorer.js";
import { pieceName } from "../engine/chess.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL - ${name}\n${error?.stack || error}`); }
}

const TX_A = "a".repeat(64); // a Trestly trade: its id is its Kaspa txid
const TX_B = "b".repeat(64); // a plain receive
const TX_C = "c".repeat(64); // the deposit K paid for a ChangeNOW sale
const swaps = [
  { id: TX_A, provider: "trestly", kasSendTxId: TX_A, fromTicker: "kas", toTicker: "kusdt" },
  { id: "cn123", provider: "changenow", kasSendTxId: TX_C, fromTicker: "kas", toTicker: "btc" },
  { id: "cn999", provider: "changenow", kasSendTxId: "sent", fromTicker: "kas", toTicker: "eth" },
];

// MARK: pure keys

await test("a swap's Kaspa transactions: a Trestly trade's id, a deposit K paid (never 'sent')", () => {
  assert.deepEqual(swapKaspaTxIds(swaps[0]), [TX_A]);
  assert.deepEqual(swapKaspaTxIds(swaps[1]), [TX_C]);
  assert.deepEqual(swapKaspaTxIds(swaps[2]), []);
});

await test("M11: the other keys a Kaspa transaction may be held under", () => {
  assert.deepEqual(portfolioKeysForKaspaTxId(TX_A, swaps), [`changenow:${TX_A}`]);
  assert.deepEqual(portfolioKeysForKaspaTxId(TX_C, swaps), [`changenow:${TX_C}`, "changenow:cn123"]);
  assert.deepEqual(portfolioKeysForKaspaTxId("", swaps), []);
});

await test("W2: Kaspa txids held as swaps, from one portfolio's keys", () => {
  assert.deepEqual([...kaspaTxIdsHeldAsSwaps(new Set([`changenow:${TX_A}`, "changenow:cn123"]), swaps)].sort(), [TX_A, TX_C]);
  assert.deepEqual([...kaspaTxIdsHeldAsSwaps(new Set([TX_B]), swaps)], []);
  assert.deepEqual([...kaspaTxIdsHeldAsSwaps(new Set(), swaps)], []);
  assert.equal(swapHeldUnderKeys(swaps[1], new Set([TX_C])), true, "held under its deposit's txid counts too");
  assert.deepEqual(readStoredSwapHistory(() => "not json"), []);
  assert.equal(readStoredSwapHistory(() => JSON.stringify(swaps)).length, 3);
});

// MARK: ui/portfolio.js

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
function stubElement() {
  const own = new Map();
  const fn = function () { return stubElement(); };
  return new Proxy(fn, {
    get(_, key) {
      if (own.has(key)) return own.get(key);
      if (key === Symbol.toPrimitive) return () => "";
      if (key === Symbol.iterator) return function* () {};
      if (key === "then") return undefined;
      if (key === "length") return 0;
      if (key === "querySelectorAll" || key === "getElementsByClassName") return () => [];
      if (key === "querySelector") return () => stubElement();
      if (key === "closest") return () => null;
      if (key === "hidden") return true;
      if (key === "value" || key === "textContent" || key === "innerHTML") return "";
      if (key === "dataset" || key === "style") { const value = {}; own.set(key, value); return value; }
      return stubElement();
    },
    set(_, key, value) { own.set(key, value); return true; },
    apply() { return stubElement(); },
  });
}
const local = new MemoryStorage();
globalThis.localStorage = local;
globalThis.sessionStorage = new MemoryStorage();
const clickHandlers = [];
const element = () => {
  const el = stubElement();
  el.addEventListener = (type, handler) => { if (type === "click") clickHandlers.push(handler); };
  return el;
};
globalThis.document = stubElement();
globalThis.document.querySelector = () => element();
globalThis.document.querySelectorAll = () => [];
globalThis.document.createElement = () => element();
globalThis.document.body = stubElement();
globalThis.document.visibilityState = "visible";
globalThis.document.addEventListener = () => {};
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

const CHATTING = "kaspa:qqt9pdktna9dzf8u2rz6jnqvpcda8nxpreaxnspq0m5hnumsmvqnu6nxxclec";
const OTHER = "kaspa:qzk2jrk7wq3zdw2n0260v87fglky82cg5u3pwy73wpktk3u864yecm5djll40";
const blockTime = Date.now() - 3 * 86_400_000;
const history = [TX_A, TX_B].map((id, i) => ({
  transaction_id: id, block_time: blockTime + i * 60_000, is_accepted: true,
  inputs: [{ previous_outpoint_address: OTHER, previous_outpoint_amount: "600000000" }],
  outputs: [{ script_public_key_address: CHATTING, amount: "500000000" }, { script_public_key_address: OTHER, amount: "99990000" }],
}));
globalThis.fetch = async (url) => {
  if (String(url).includes("/full-transactions")) {
    const offset = Number(new URL(String(url)).searchParams.get("offset") || 0);
    return new Response(offset > 0 ? "[]" : JSON.stringify(history), { status: 200 });
  }
  return new Response("{}", { status: 404 });
};

const vite = await createServer({
  configFile: false, root: process.cwd(), logLevel: "silent", appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const portfolio = await vite.ssrLoadModule("/ui/portfolio.js");
const PREFIX = "kachat-account-data-v1";
const wallet = "kaspa:qzaccountw";
const scoped = (base) => `${PREFIX}:${wallet}:${base}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
local.setItem(scoped(SWAP_HISTORY_KEY), JSON.stringify(swaps));
portfolio.initPortfolio({
  accountScopedKey: (base) => scoped(base),
  escapeHtml: (s) => String(s ?? ""), showToast() {}, currencyCode: () => "usd",
  addressCardHtml: () => "", engine: { address: CHATTING }, appendEngineLog() {},
});
const rows = () => (JSON.parse(local.getItem(scoped("kachat-portfolios-v1")) || "null")?.portfolios || []).flatMap((p) => p.transactions || []);

await test("M11: a transaction from an address's history flags the portfolio holding its swap", () => {
  const [p] = portfolio.listPortfolios();
  assert.equal(portfolio.addTransactionToPortfolio(p.id, { type: "sell", amountKas: 5, fiatValue: 1, sourceTxId: `changenow:${TX_A}` }), true);
  assert.equal(portfolio.portfolioIdsHoldingKaspaTx(TX_A).has(p.id), true, "the Trestly trade added from Buy/Sell History");
  assert.equal(portfolio.portfolioIdsHoldingKaspaTx(TX_B).has(p.id), false);
  assert.equal(portfolio.portfolioIdsContainingTx(TX_A).has(p.id), false, "the bare txid alone misses it");
  const cold = read("ui/coldstorage.js");
  assert.match(cold, /portfolioIdsHoldingKaspaTx\(coldSheet\.tx\.txId\)/);
});

/** A click on one of the Add Kaspa Address sheet's buttons. */
const clickOn = (selector) => {
  const event = { preventDefault() {}, stopPropagation() {}, target: { closest: (wanted) => (wanted === selector ? stubElement() : null) } };
  for (const handler of [...clickHandlers]) handler(event);
};
/** + > Add Kaspa Address > Use My Chatting Address > Import (K 1de489f0). */
const addChattingAddress = () => {
  portfolio.portfolioActionItems().find((item) => item.id === "address").action();
  clickOn("[data-portfolio-import-own]");
  clickOn("[data-portfolio-import-start]");
};

await test("W2: Import Address leaves out a swap the portfolio already holds", async () => {
  addChattingAddress();
  for (let i = 0; i < 200 && rows().length < 2; i += 1) await sleep(10);
  await sleep(50);
  const ids = rows().map((t) => t.sourceTxId).sort();
  assert.deepEqual(ids, [TX_B, `changenow:${TX_A}`].sort(), `the trade isn't imported again as a plain buy (got ${ids})`);
});

await vite.close();

// MARK: Explorer R6

await test("R6: the Explorer's own price, else the app's saved one under a day old, else none", () => {
  const now = 10 * EXPLORER_SAVED_PRICE_MAX_AGE_MS;
  assert.equal(explorerUsdPrice(0.1, { price: 0.2, fetchedAt: now }, now), 0.1);
  assert.equal(explorerUsdPrice(0, { price: 0.2, fetchedAt: now - 60_000 }, now), 0.2);
  assert.equal(explorerUsdPrice(0, { price: 0.2, fetchedAt: now - EXPLORER_SAVED_PRICE_MAX_AGE_MS - 1 }, now), 0, "weeks-old prices don't stand in");
  assert.equal(explorerUsdPrice(0, null, now), 0);
  assert.equal(usdWorth(1_000_000_000, 0), "–", "an unknown value is never $0.00");
  assert.equal(usdWorth(1_000_000_000, 0.1), "$1.00");
});

await test("R6: the Explorer's worth lines use the fallback and redraw when a price lands", () => {
  const ui = read("ui/explorer.js");
  assert.match(ui, /const usdOf = \(sompi\) => usdWorth\(sompi, priceUsd\(\)\);/);
  assert.match(ui, /explorerUsdPrice\(own, peekKasPrice\("usd"\)\)/);
  assert.match(ui, /function priceLanded\(\)/);
  assert.match(ui, /nextRewardDrop: slow\.nextDrop,\n  \};\n  priceLanded\(\);/);
});

// MARK: Arcade / Chess

await test("L13: Posts off hides Share to KaPost on a stamped score or win; a failed stamp keeps its retry", () => {
  const arcade = read("ui/arcade.js");
  assert.match(arcade, /j\.score > 0 && \(postsOn\(\) \|\| j\.state === "failed"\)/);
  assert.match(arcade, /if \(!j\.shareEnabled \|\| !postsOn\(\)\) return;/);
  const bots = read("ui/chess-bots.js");
  assert.match(bots, /result\.kind === "won" && \(postsOn\(\) \|\| g\.stamp !== "stamped"\)/);
  assert.match(bots, /if \(g\?\.stamp === "stamped"\) \{ if \(postsOn\(\)\) shareWin\(g\); \}/);
  assert.match(read("ui/app.js"), /postsOn: \(\) => postsFeatureOn\(\),/);
});

await test("L40: the promotion choices say which piece they are", () => {
  assert.deepEqual(["queen", "rook", "bishop", "knight"].map(pieceName), ["Queen", "Rook", "Bishop", "Knight"]);
  assert.match(read("ui/chess-bots.js"), /aria-label="\$\{Chess\.pieceName\(type\)\}"/);
  assert.match(read("ui/chess-tournaments.js"), /aria-label="\$\{Chess\.pieceName\(type\)\}"/);
  // the in-chat promotion is the app's panel now (K 4b37172c): each choice is named for its piece
  assert.match(read("ui/app.js"), /id: t, title: Chess\.pieceName\(t\),/);
});

console.log(failed ? `${failed} check(s) failed` : "all K 46bde0ad Portfolio/Arcade/Explorer checks passed");
process.exit(failed ? 1 : 0);
