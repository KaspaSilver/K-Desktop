// node tools/test-ios-5213b7a2.mjs - K 5213b7a2 (owner, 2026-12-01): the last portfolio can be
// deleted, leaving none. An empty saved list is never seeded again (only a wallet that never had a
// list gets "Portfolio 1", K PortfolioLedgerStore.hasSavedPortfolioList); with none, Portfolio's +
// first asks to Create a Portfolio, then opens its sheet; Add to Portfolio's first step creates one
// (ui/coldstorage.js); a CSV import still makes one. Deleting the last one records a tombstone, so a
// synced copy can't bring it back, and a synced deletion of the last one is applied (it used to be
// refused). Runs the real ui/portfolio.js (through Vite) against a stub DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { portfolioSyncApplyable, mergePortfolioSync, PORTFOLIO_EMPTY_TEXT, portfolioSyncForUpload } from "../ui/portfolio-sync.js";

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
// Every element's listeners are kept, so the pane's and the modals' own handlers can be driven; an
// element asked for by a selector is the same one each time, so what was drawn into it can be read.
const listeners = { click: [], change: [] };
const element = () => {
  const el = stubElement();
  const fixed = new Map();
  el.addEventListener = (type, handler) => { (listeners[type] ||= []).push(handler); };
  el.querySelector = (sel) => { if (!fixed.has(sel)) fixed.set(sel, element()); return fixed.get(sel); };
  return el;
};
const page = element();
globalThis.document = stubElement();
globalThis.document.querySelector = (sel) => page.querySelector(sel);
globalThis.document.querySelectorAll = () => [];
let modals = null;
globalThis.document.createElement = () => { const el = element(); modals ||= el; return el; };
globalThis.document.body = stubElement();
globalThis.document.visibilityState = "visible";
globalThis.document.addEventListener = () => {};
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.fetch = async () => new Response("{}", { status: 404 });

const vite = await createServer({
  configFile: false, root: process.cwd(), logLevel: "silent", appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const portfolio = await vite.ssrLoadModule("/ui/portfolio.js");

const PREFIX = "kachat-account-data-v1";
let wallet = "kaspa:qzaccounta";
const scoped = (base, who = wallet) => `${PREFIX}:${who}:${base}`;
const saved = (who = wallet) => JSON.parse(local.getItem(scoped("kachat-portfolios-v1", who)) || "null");
const tombstonesOf = (who = wallet) => JSON.parse(local.getItem(scoped("kachat-portfolio-tombstones-v1", who)) || "[]");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const toasts = [];

portfolio.initPortfolio({
  accountScopedKey: (base) => scoped(base),
  escapeHtml: (s) => String(s ?? ""), showToast: (text) => toasts.push(text), currencyCode: () => "usd",
  addressCardHtml: () => "", engine: { address: "kaspa:qqt9pdktna9dzf8u2rz6jnqvpcda8nxpreaxnspq0m5hnumsmvqnu6nxxclec" }, appendEngineLog() {},
});

/** A click whose target sits inside the element `selector` names, with `dataset`. */
async function click(selector, dataset = {}) {
  const hit = { dataset, disabled: false };
  const target = { closest: (sel) => (sel === selector ? hit : null), matches: () => false };
  for (const handler of [...listeners.click]) await handler({ target, preventDefault() {}, stopPropagation() {} });
  await sleep(0);
}
const html = (sel) => String(modals.querySelector(sel).innerHTML || "");
const rootHtml = () => String(page.querySelector("[data-portfolio-root]").innerHTML || "");

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL - ${name}\n${error?.stack || error}`); }
}

await test("a wallet that never had a list gets its \"Portfolio 1\", saved", () => {
  const list = portfolio.listPortfolios();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Portfolio 1");
  assert.equal(saved().portfolios.length, 1, "the seed is saved, so the wallet now has a list");
});

let lastId = null;
await test("the last portfolio can be deleted; the menu offers Delete with no reorder and no 'only portfolio' note", async () => {
  lastId = portfolio.listPortfolios()[0].id;
  // the gear's panel (K 4b37172c): Delete asks in the same panel, its warning under the question
  const items = portfolio.portfolioGearItems({ dataset: { portfolioCardMenu: lastId } });
  const titles = items.map((item) => item.title).join("|");
  assert.match(titles, /Delete 'Portfolio 1'/);
  assert.doesNotMatch(titles, /Reorder Portfolios/);
  const del = items.find((item) => item.id === "delete");
  assert.equal(del.destructive, true);
  assert.match(del.nextNote, /'Portfolio 1' and its transactions will be deleted\. This can't be undone\./);
  assert.doesNotMatch(del.nextNote, /only portfolio/);
  del.next[0].action();
  assert.deepEqual(portfolio.listPortfolios(), []);
  assert.deepEqual(saved().portfolios, [], "an empty list is saved");
  assert.equal(saved().activeId, null);
});

await test("deleting the last one records its tombstone (a synced copy can't bring it back)", () => {
  assert.ok(tombstonesOf().some((t) => t.kind === "portfolio" && t.id === lastId));
  const archive = portfolio.portfolioArchive();
  assert.ok((archive.portfolioDeleted || []).some((t) => t.id === lastId), "an exported archive carries the deletion");
});

await test("an empty saved list is never seeded again: reload, account switch back, refresh", () => {
  portfolio.resetPortfolioForAccount();
  assert.deepEqual(portfolio.listPortfolios(), []);
  portfolio.refreshPortfolio();
  assert.deepEqual(portfolio.portfolioIdsContainingTx("x".repeat(64)).size, 0);
  assert.deepEqual(saved().portfolios, []);
});

await test("the empty Portfolio draws its Add card and an empty ledger, not a seed", () => {
  portfolio.refreshPortfolio();
  const drawn = rootHtml();
  assert.match(drawn, /data-portfolio-add/);
  assert.match(drawn, /No Transactions Yet/);
  assert.doesNotMatch(drawn, /data-portfolio-select="/, "no picker card");
});

await test("a synced older copy of the deleted portfolio doesn't come back", () => {
  const older = {
    portfolios: [{ id: lastId, name: "Portfolio 1", sortOrder: 0, createdAt: Date.now() - 86_400_000, updatedAt: Date.now() - 60_000 }],
    transactions: [], fees: [], tombstones: [],
  };
  assert.equal(portfolio.importPortfolioSync(older), false);
  assert.deepEqual(portfolio.listPortfolios(), []);
});

await test("the + with no portfolio asks to Create a Portfolio first, then opens its choices on it", async () => {
  modals.querySelector("[data-portfolio-name-input]").value = "Long Term";
  assert.equal(portfolio.portfolioActionsIntercept(), true, "the press is taken: no choices yet");
  await sleep(0);
  const prompt = html("[data-portfolio-name-body]");
  assert.match(prompt, /<h2>Create a Portfolio<\/h2>/);
  assert.match(prompt, /value="Portfolio 1"/, "the name is prefilled with Portfolio 1");
  assert.match(prompt, /You don't have a portfolio yet\. Create one to add transactions to it\./);
  await click("[data-portfolio-name-ok]");
  const list = portfolio.listPortfolios();
  assert.deepEqual(list.map((p) => p.name), ["Long Term"]);
  assert.ok(list[0].isActive);
  assert.equal(portfolio.portfolioActionsIntercept(), false, "then the + raises its choices");
  assert.equal(portfolio.portfolioActionItems()[0].title, "Add Transaction");
  assert.ok(saved().portfolios[0].updatedAt, "made by the person: stamped, so it syncs");
});

await test("a synced deletion of the last portfolio is applied, not refused", () => {
  const id = portfolio.listPortfolios()[0].id;
  const deletion = { portfolios: [], transactions: [], fees: [], tombstones: [{ kind: "portfolio", id, deletedAt: Date.now() + 1000 }] };
  assert.equal(portfolio.importPortfolioSync(deletion), true);
  assert.deepEqual(portfolio.listPortfolios(), []);
  assert.deepEqual(saved().portfolios, []);
  portfolio.resetPortfolioForAccount();
  assert.deepEqual(portfolio.listPortfolios(), [], "still none after a reload");
});

await test("Add to Portfolio with none: nothing is added until its first step creates one", () => {
  assert.equal(portfolio.addTransactionToPortfolio("nope", { type: "buy", amountKas: 5, fiatValue: 1, sourceTxId: "a".repeat(64) }), false);
  assert.deepEqual(portfolio.listPortfolios(), []);
  const made = portfolio.createPortfolio("Portfolio 1");
  assert.equal(made.name, "Portfolio 1");
  assert.equal(portfolio.addTransactionToPortfolio(made.id, { type: "buy", amountKas: 5, fiatValue: 1, sourceTxId: "a".repeat(64) }), true);
  assert.equal(portfolio.portfolioIdsContainingTx("a".repeat(64)).has(made.id), true);
});

await test("a CSV import into no portfolio still makes one", async () => {
  // empty the list again
  const id = portfolio.listPortfolios()[0].id;
  portfolio.portfolioGearItems({ dataset: { portfolioCardMenu: id } }).find((item) => item.id === "delete").next[0].action();
  assert.deepEqual(portfolio.listPortfolios(), []);
  const csv = "Date (UTC+0:00),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes\n2026-11-30 10:00:00,KAS,buy,0.1,100,10,0,USD,\n";
  for (const handler of listeners.change) await handler({ target: { files: [{ text: async () => csv }], value: "x", closest: () => null } });
  await sleep(0);
  const list = portfolio.listPortfolios();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Portfolio 1");
  assert.equal(saved().portfolios[0].transactions.length, 1);
});

await test("a different, brand-new wallet still gets its seed", () => {
  wallet = "kaspa:qzaccountnew";
  portfolio.resetPortfolioForAccount();
  assert.deepEqual(portfolio.listPortfolios().map((p) => p.name), ["Portfolio 1"]);
});

await test("sync rules: an empty merge is applied when it changes something, never re-seeded", () => {
  const local = { portfolios: [{ id: "A", name: "Main", sortOrder: 0, createdAt: 1, updatedAt: 5 }], transactions: [], fees: [], tombstones: [] };
  const incoming = { portfolios: [], transactions: [], fees: [], tombstones: [{ kind: "portfolio", id: "A", deletedAt: 10 }] };
  const merged = mergePortfolioSync([local, incoming]);
  assert.deepEqual(merged.portfolios, []);
  assert.equal(portfolioSyncApplyable(local, merged), true);
  const emptyLocal = { portfolios: [], transactions: [], fees: [], tombstones: incoming.tombstones };
  assert.equal(portfolioSyncApplyable(emptyLocal, mergePortfolioSync([emptyLocal, { ...local, portfolios: [{ ...local.portfolios[0], updatedAt: 5 }] }])), false,
    "an older copy of a deleted portfolio changes nothing");
  // nothing to upload with no portfolio: the deletion waits in the tombstones (see the report)
  assert.deepEqual(portfolioSyncForUpload(emptyLocal).portfolios, []);
});

await test("Cold Storage's Add to Portfolio creates one first, in K's words", () => {
  const cold = readFileSync(new URL("../ui/coldstorage.js", import.meta.url), "utf8");
  assert.match(cold, /kind: "portfolio-create"/);
  assert.match(cold, /createPortfolio\(coldSheet\.newName\)/);
  assert.doesNotMatch(cold, /No portfolio to add this to yet/);
  assert.equal(PORTFOLIO_EMPTY_TEXT.createTitle, "Create a Portfolio");
  assert.equal(PORTFOLIO_EMPTY_TEXT.createButton, "Create Portfolio");
  assert.equal(PORTFOLIO_EMPTY_TEXT.footer, "You don't have a portfolio yet. Create one to add transactions to it.");
});

await vite.close();
console.log(failed ? `${failed} check(s) failed` : "all K 5213b7a2 checks passed");
process.exit(failed ? 1 : 0);
