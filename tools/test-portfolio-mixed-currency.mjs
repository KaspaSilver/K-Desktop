// node tools/test-portfolio-mixed-currency.mjs - Portfolio entries in more than one currency, as K
// does it (K e0ecf6ec, AUDIT_2026-11-29.md "Entries carry their currency (old ones stamped once);
// totals that would mix currencies show "—" with "Some entries are in another currency.""):
//  - old rows are stamped once with the app currency;
//  - a priced buy or sell in another currency (transfers and rows still loading their price left
//    out) turns Total Invested, Total P&L and its %, Avg. Buy Price, this year's realized P&L (when
//    there are sells) and the fees total into "—" with the note; Holdings and Current Value stay;
//  - rows and the editor show and save each row in its own currency; nothing is converted;
//  - the CSV export writes each row in its own currency, the header naming a shared one.
// The real functions are taken from ui/portfolio.js and run with stand-ins for its formatters.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  portfolioFiatIsIn, portfolioFiatCurrencyMismatch, portfolioFeeFiatMismatch, stampPortfolioFiatCurrency,
  portfolioCsvText, parsePortfolioCsvRecords,
} from "../ui/portfolio-sync.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const portfolio = readFileSync(join(repo, "ui/portfolio.js"), "utf8");
const portfolioSync = readFileSync(join(repo, "ui/portfolio-sync.js"), "utf8");

/** One function's source: from its declaration to the brace closing its body. */
function fnOf(src, name) {
  const start = src.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  const body = src.indexOf("{\n", start);
  let depth = 0;
  for (let i = body; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
}
const constOf = (name) => {
  const match = new RegExp(`const ${name} = [^\\n]+;`).exec(portfolio);
  assert.ok(match, `${name} exists`);
  return match[0];
};

let passed = 0;
const test = (name, f) => {
  try { f(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
};

const NOTE = "Some entries are in another currency.";
const PENDING = "Price loading, will fill in automatically";

// ui/portfolio.js's own math and the cards, with the app currency, the fees and the eye as knobs.
const sandbox = new Function("portfolioFiatCurrencyMismatch", "portfolioFeeFiatMismatch", "portfolioFiatCurrency", `
  let app = "usd";
  let fees = [];
  let amountsHidden = false;
  const price = { price: 0.5 };
  const MASKED_AMOUNT = "••••••";
  const REALIZED_SVG = "";
  const FUEL_SVG = "";
  const KAS_UNIT = "KAS";
  const deps = { escapeHtml: (s) => String(s) };
  const currencyCode = () => app;
  const currencyText = (v, code = app) => code.toUpperCase() + " " + (Number(v) || 0).toFixed(2);
  const fmtFiat = (v) => amountsHidden ? MASKED_AMOUNT : currencyText(v);
  const fmtPrice = (v) => "P" + (Number(v) || 0).toFixed(5);
  const fmtKas = (v) => (Number(v) || 0) + " KAS";
  const displayedFiat = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const percentText = (v) => (Number(v) || 0).toFixed(1);
  ${constOf("PRICE_PENDING_NOTE")}
  ${constOf("LEGACY_PRICE_UNAVAILABLE_NOTE")}
  ${constOf("MIXED_CURRENCY_NOTE")}
  ${constOf("MIXED_CURRENCY_DASH")}
  ${fnOf(portfolio, "isPricePending")}
  ${fnOf(portfolio, "rowCurrencyOf")}
  ${fnOf(portfolio, "rowFiatText")}
  ${fnOf(portfolio, "hasFiatCurrencyMismatch")}
  ${fnOf(portfolio, "toSompi")}
  ${fnOf(portfolio, "computeSummary")}
  ${fnOf(portfolio, "computeRealizedPL")}
  ${fnOf(portfolio, "computeFeeSummary")}
  ${fnOf(portfolio, "statRowHtml")}
  ${fnOf(portfolio, "fmtFeeKas")}
  ${fnOf(portfolio, "valueStatsHtml")}
  ${fnOf(portfolio, "insightCardsHtml")}
  return {
    set: (o) => { if (o.app) app = o.app; if (o.fees) fees = o.fees; if ("hidden" in o) amountsHidden = o.hidden; },
    computeSummary, computeRealizedPL, computeFeeSummary, valueStatsHtml, insightCardsHtml, rowFiatText, rowCurrencyOf,
  };
`)(portfolioFiatCurrencyMismatch, portfolioFeeFiatMismatch, (v) => {
  const code = String(v ?? "").trim().toLowerCase();
  return /^[a-z]{3,5}$/.test(code) ? code : null;
});

const YEAR = new Date().getFullYear();
const at = (month) => new Date(YEAR, month, 1).getTime();
const buy = (kas, fiat, cur, extra = {}) => ({ id: `b${kas}${cur}`, type: "buy", amountKas: kas, fiatValue: fiat, fiatCurrency: cur, timestamp: at(0), notes: null, ...extra });
const sell = (kas, fiat, cur, extra = {}) => ({ id: `s${kas}${cur}`, type: "sell", amountKas: kas, fiatValue: fiat, fiatCurrency: cur, timestamp: at(1), notes: null, ...extra });

// MARK: the rule

test("a priced buy or sell in another currency is a mismatch; transfers, pending and unstamped rows aren't", () => {
  const pending = (tx) => tx.notes === PENDING;
  assert.equal(portfolioFiatCurrencyMismatch([buy(1, 1, "usd"), sell(1, 1, "usd")], "usd", pending), false);
  assert.equal(portfolioFiatCurrencyMismatch([buy(1, 1, "usd"), buy(2, 1, "eur")], "usd", pending), true);
  assert.equal(portfolioFiatCurrencyMismatch([sell(1, 1, "eur")], "usd", pending), true, "a sell too");
  assert.equal(portfolioFiatCurrencyMismatch([{ ...buy(1, 1, "eur"), type: "weird" }], "usd", pending), true, "anything not a transfer reads as a buy");
  assert.equal(portfolioFiatCurrencyMismatch([{ ...buy(1, 1, "eur"), type: "transfer" }], "usd", pending), false, "a transfer is counted nowhere");
  assert.equal(portfolioFiatCurrencyMismatch([buy(1, 0, "eur", { notes: PENDING })], "usd", pending), false, "still loading: priced in the app's later");
  assert.equal(portfolioFiatCurrencyMismatch([{ ...buy(1, 1, "usd"), fiatCurrency: undefined }], "eur", pending), false, "unstamped: only for a moment");
  assert.equal(portfolioFiatCurrencyMismatch([buy(1, 1, "EUR")], "eur", pending), false, "codes compare in any case");
  assert.equal(portfolioFiatIsIn({ fiatCurrency: "eur" }, "usd"), false);
  assert.equal(portfolioFeeFiatMismatch({ fiatValue: 0.1, fiatCurrency: "eur" }, "usd"), true);
  assert.equal(portfolioFeeFiatMismatch({ fiatValue: 0.1, fiatCurrency: "usd" }, "usd"), false);
  assert.equal(portfolioFeeFiatMismatch({ fiatValue: null }, "usd"), false, "an unpriced fee has no currency yet");
});

test("old rows and priced fees are stamped once with the app currency", () => {
  const portfolios = [{ transactions: [{ fiatValue: 5 }, { fiatValue: 1, fiatCurrency: "eur" }] }];
  const fees = [{ fiatValue: 1 }, { fiatValue: null }];
  assert.equal(stampPortfolioFiatCurrency(portfolios, fees, "jpy"), true);
  assert.deepEqual(portfolios[0].transactions.map((t) => t.fiatCurrency), ["jpy", "eur"]);
  assert.deepEqual(fees.map((f) => f.fiatCurrency), ["jpy", undefined]);
  assert.equal(stampPortfolioFiatCurrency(portfolios, fees, "usd"), false, "once");
  assert.match(fnOf(portfolio, "loadState"), /stampPortfolioFiatCurrency\(state\.portfolios, fees, currencyCode\(\)\)/);
});

// MARK: the math

test("the summary adds stored values as they are and flags a mixed ledger", () => {
  const ui = sandbox;
  ui.set({ app: "usd" });
  const same = ui.computeSummary([buy(10, 1, "usd"), sell(4, 2, "usd")], 0.5);
  assert.equal(same.fiatCurrencyMismatch, false);
  assert.equal(same.totalInvested, 1);
  assert.equal(same.totalProceeds, 2);
  const mixed = ui.computeSummary([buy(10, 1, "usd"), buy(10, 100, "jpy")], 0.5);
  assert.equal(mixed.fiatCurrencyMismatch, true);
  assert.equal(mixed.totalInvested, 101, "never converted");
  assert.equal(mixed.holdingsKas, 20);
  assert.equal(mixed.currentValue, 10);
  ui.set({ app: "jpy" });
  assert.equal(ui.computeSummary([buy(10, 100, "jpy")], 15).fiatCurrencyMismatch, false, "back in its own currency: one figure again");
});

test("the realized P&L flags a mixed ledger, pending counts only loading notes", () => {
  const ui = sandbox;
  ui.set({ app: "usd" });
  const pl = ui.computeRealizedPL([buy(10, 1, "eur"), sell(5, 3, "usd")], YEAR);
  assert.equal(pl.fiatCurrencyMismatch, true);
  assert.equal(pl.pendingPriceCount, 0, "a row in another currency isn't 'still loading'");
  assert.equal(pl.proceeds, 3);
  const ok = ui.computeRealizedPL([buy(10, 1, "usd"), sell(5, 3, "usd", { notes: PENDING })], YEAR);
  assert.equal(ok.fiatCurrencyMismatch, false);
  assert.equal(ok.pendingPriceCount, 1);
});

test("the fees total flags a priced fee in another currency", () => {
  const ui = sandbox;
  ui.set({ app: "usd", fees: [
    { portfolioId: "P", amountSompi: 1000, fiatValue: 0.01, fiatCurrency: "usd" },
    { portfolioId: "P", amountSompi: 1000, fiatValue: 1, fiatCurrency: "jpy" },
    { portfolioId: "P", amountSompi: 1000, fiatValue: null },
    { portfolioId: "Q", amountSompi: 1000, fiatValue: 1, fiatCurrency: "eur" },
  ] });
  const fee = ui.computeFeeSummary("P");
  assert.equal(fee.fiatCurrencyMismatch, true);
  assert.equal(fee.count, 3);
  assert.equal(fee.unpricedCount, 1);
  ui.set({ fees: [{ portfolioId: "P", amountSompi: 1000, fiatValue: 0.01, fiatCurrency: "usd" }] });
  assert.equal(ui.computeFeeSummary("P").fiatCurrencyMismatch, false);
});

// MARK: what it shows

test("Value Over Time's stats: dashes and K's note under Avg. Buy Price; Holdings and Current Value stay", () => {
  const ui = sandbox;
  ui.set({ app: "usd", hidden: false });
  const html = ui.valueStatsHtml(ui.computeSummary([buy(10, 1, "usd"), buy(10, 100, "jpy")], 0.5));
  const row = (label) => new RegExp(`${label}</span>\\s*<span class="portfolio-stat-value ?([^"]*)">([^<]*)</span>`).exec(html);
  assert.equal(row("Holdings")[2], "20 KAS");
  assert.equal(row("Current Value")[2], "USD 10.00");
  assert.equal(row("Total Invested")[2], "—");
  assert.equal(row("Total P&amp;L")[2], "—");
  assert.equal(row("Total P&amp;L")[1].trim(), "", "no gain or loss colour");
  assert.equal(row("Avg\\. Buy Price")[2], "—");
  assert.ok(html.indexOf(NOTE) > html.indexOf("Avg. Buy Price"), "the note comes last, after Avg. Buy Price");
  ui.set({ hidden: true });
  const hidden = ui.valueStatsHtml(ui.computeSummary([buy(10, 1, "usd"), buy(10, 100, "jpy")], 0.5));
  assert.match(hidden, /Total P&amp;L<\/span>\s*<span class="portfolio-stat-value ">—</, "a dash even with the eye on, as K");
  ui.set({ hidden: false });
  const plain = ui.valueStatsHtml(ui.computeSummary([buy(10, 1, "usd")], 0.5));
  assert.ok(!plain.includes(NOTE) && !plain.includes("—"));
});

test("Realized P&L and Fees Spent: dashes and K's note", () => {
  const ui = sandbox;
  ui.set({ app: "usd", hidden: false, fees: [{ portfolioId: "P", amountSompi: 1000, fiatValue: 1, fiatCurrency: "eur" }] });
  const html = ui.insightCardsHtml({ id: "P", transactions: [buy(10, 1, "eur"), sell(5, 3, "usd")] });
  assert.match(html, /portfolio-hashrate-value ">—<\/span>/, "realized P&L: a dash, no colour");
  assert.match(html, /Sells: 1\. Oldest buys first \(FIFO\)\. Some entries are in another currency\./);
  assert.match(html, /<span class="portfolio-insight-sub">—<\/span>/, "fees total: a dash");
  assert.match(html, /Transactions: 1, at each day's price\. Some entries are in another currency\./);
  // no sells this year: the realized card has nothing to mix
  ui.set({ fees: [] });
  const noSells = ui.insightCardsHtml({ id: "P", transactions: [buy(10, 1, "eur")] });
  assert.ok(!noSells.includes(NOTE));
  assert.match(noSells, /No sells yet this year\./);
  ui.set({ hidden: true, fees: [{ portfolioId: "P", amountSompi: 1000, fiatValue: 1, fiatCurrency: "eur" }] });
  const hidden = ui.insightCardsHtml({ id: "P", transactions: [buy(10, 1, "eur"), sell(5, 3, "usd")] });
  assert.ok(!hidden.includes(">—<"), "the eye masks before the dash, as K");
  ui.set({ hidden: false });
});

test("a row shows its value in the currency it was recorded in", () => {
  const ui = sandbox;
  ui.set({ app: "usd", hidden: false });
  assert.equal(ui.rowFiatText(buy(1, 1500, "jpy")), "JPY 1500.00");
  assert.equal(ui.rowFiatText({ ...buy(1, 2, "usd"), fiatCurrency: undefined }), "USD 2.00");
  assert.equal(ui.rowCurrencyOf(buy(1, 1, "eur")), "eur");
});

test("the editor shows and saves a row in its own currency", () => {
  const open = fnOf(portfolio, "openTxEditor");
  assert.match(open, /const editCurrency = tx \? rowCurrencyOf\(tx\) : currencyCode\(\);/);
  assert.match(open, /trimmedNumber\(\(Number\(tx\.fiatValue\) \|\| 0\) \/ tx\.amountKas\)/, "its own price, not converted");
  assert.match(open, /el\.textContent = symbolFor\(editCurrency\);/);
  assert.match(fnOf(portfolio, "updateEditorHint"), /currencyText\(v\.total \?\? 0, editingTx\?\.currency \|\| currencyCode\(\)\)/);
  assert.match(fnOf(portfolio, "saveTxEditor"), /const fiatCurrency = editingTx\?\.currency \|\| currencyCode\(\);/);
  assert.match(fnOf(portfolio, "saveTxEditor"), /fiatValue, fiatCurrency, timestamp, notes/);
});

test("nothing is converted or fetched for another currency any more", () => {
  for (const gone of ["fiatNowOf", "convertPortfolioFiat", "wantRatePrice", "kasPriceIn", "RATE_PRICE_MAX_AGE_MS", "ratePriceAsked"]) {
    assert.ok(!portfolio.includes(gone), `${gone} is gone from ui/portfolio.js`);
    assert.ok(!portfolioSync.includes(gone), `${gone} is gone from ui/portfolio-sync.js`);
  }
});

// MARK: CSV

test("the CSV export writes each row in its own currency (K e0ecf6ec exportCsv)", () => {
  const rows = [buy(2, 9, "eur"), { ...sell(1, 1500, "jpy"), notes: "n" }];
  const mixed = parsePortfolioCsvRecords(portfolioCsvText({ name: "Main", transactions: rows }, { currency: "usd" }));
  assert.equal(mixed[0][5], "Total value (USD)", "mixed rows: the header names the app's");
  assert.deepEqual(mixed.slice(1).map((r) => [r[3], r[5], r[7], r[10]]), [["4.5", "9", "EUR", "EUR"], ["1500", "1500", "JPY", "JPY"]]);
  const shared = parsePortfolioCsvRecords(portfolioCsvText({ name: "Main", transactions: [buy(2, 9, "eur")] }, { currency: "usd" }));
  assert.equal(shared[0][5], "Total value (EUR)", "a shared one: named in the header");
  assert.match(fnOf(portfolio, "buildCsvExport"), /portfolioCsvText\(portfolio, \{ currency: currencyCode\(\) \}\)/);
});

console.log(`\nportfolio mixed currency: ${passed} passed`);
