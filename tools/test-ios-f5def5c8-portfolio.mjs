// node tools/test-ios-f5def5c8-portfolio.mjs - K f5def5c8's Portfolio fixes, as K-Desktop has them
// (K CLAUDE.md: "Portfolio: change to your own addresses is never a sell, unpriced rows show '—' in
// the summary, CSVs carry Source Address and Source Transaction, the Wallet figure counts a
// transaction once."):
//  1. an address import leaves out change to the account's own addresses (spending, chatting, the
//     Cold Storage account's for a cold address); a send only to them records nothing; Kaspa moved
//     in only from own addresses, one already tracked here, is a transfer; an earlier buy that turns
//     out to be such a move becomes a transfer;
//  2. rows still waiting for a price are left out of Invested and Avg, and Value Over Time's stats
//     read "—" for Total Invested and Total P&L with "Some prices are still loading.";
//  3. the CSV export carries Source Address and Source Transaction; the import reads them by name,
//     matches by address|txId first, else by second + type + amount, and keeps sources;
//  4. Wallet's Portfolio figure counts a transaction held by two portfolios once.
// The pure functions are taken from ui/portfolio.js and run with stand-ins; the address import runs
// the real ui/portfolio.js (through Vite) against a stub DOM and a fake Kaspa REST API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  portfolioFiatCurrencyMismatch, portfolioCsvText, parsePortfolioCsvRecords, importPortfolioCsv,
} from "../ui/portfolio-sync.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(repo, "ui/portfolio.js"), "utf8");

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
  const match = new RegExp(`const ${name} = [^\\n]+;`).exec(source);
  assert.ok(match, `${name} exists`);
  return match[0];
};

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL - ${name}\n${error?.stack || error}`); }
}

const CHATTING = "kaspa:qqt9pdktna9dzf8u2rz6jnqvpcda8nxpreaxnspq0m5hnumsmvqnu6nxxclec";
const SPEND = "kaspa:qp50rjf8zwvss6aafz2270d63ks3mzn9wden4asdecz4nkmgszhy7jxjg89gn";
const OTHER = "kaspa:qzk2jrk7wq3zdw2n0260v87fglky82cg5u3pwy73wpktk3u864yecm5djll40";
const COLD_A0 = "kaspa:qp6r0d88yj4fazlj057wc35245jfgs87n9jn6nahfg223996dfukvgpgq6pcp";
const COLD_A1 = "kaspa:qphqs4c490zy80q6rjlnetvyv3hclg8zz6h8l774rsprdprryz88xk3qp39k7";
const COLD_B0 = "kaspa:qppt49jerlp2vjquvhfjcpzkna7g26jzu2r88wwsnt3zndq4qvnnywxtsehh8";
const MULTISIG = "kaspa:qqu4esq4aw8n06dscadan6mx0y98w09wzpts6curehp4pwz0vdtc2wv0cxzsy";
const KAS = 100_000_000;

// ui/portfolio.js's own functions, with the price, the eye, the ledger and deps as knobs.
const ui = new Function("portfolioFiatCurrencyMismatch", `
  const ADDRESS_PREFIX = "kaspa:";
  const IS_TESTNET = false;
  let deps = {};
  let price = { price: 0.5 };
  let amountsHidden = false;
  let state = { portfolios: [] };
  const MASKED_AMOUNT = "••••••";
  const currencyCode = () => "usd";
  const currencyText = (v) => "USD " + (Number(v) || 0).toFixed(2);
  const fmtFiat = (v) => amountsHidden ? MASKED_AMOUNT : currencyText(v);
  const fmtPrice = (v) => "P" + (Number(v) || 0).toFixed(5);
  const fmtKas = (v) => (Number(v) || 0) + " KAS";
  const displayedFiat = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const percentText = (v) => (Number(v) || 0).toFixed(1);
  ${constOf("PRICE_PENDING_NOTE")}
  ${constOf("LEGACY_PRICE_UNAVAILABLE_NOTE")}
  ${constOf("MIXED_CURRENCY_NOTE")}
  ${constOf("MIXED_CURRENCY_DASH")}
  ${constOf("PRICES_LOADING_NOTE")}
  ${fnOf(source, "isPricePending")}
  ${fnOf(source, "hasFiatCurrencyMismatch")}
  ${fnOf(source, "computeSummary")}
  ${fnOf(source, "statRowHtml")}
  ${fnOf(source, "valueStatsHtml")}
  ${fnOf(source, "portfoliosTotalText")}
  ${fnOf(source, "combinedPortfolioRows")}
  ${fnOf(source, "txDirectionForAddress")}
  ${fnOf(source, "chattingAddress")}
  ${fnOf(source, "accountOwnAddresses")}
  ${fnOf(source, "coldAccountAddressesContaining")}
  return {
    set: (o) => { if (o.deps) deps = o.deps; if ("price" in o) price = o.price; if ("hidden" in o) amountsHidden = o.hidden; if (o.state) state = o.state; },
    computeSummary, valueStatsHtml, portfoliosTotalText, txDirectionForAddress, accountOwnAddresses, coldAccountAddressesContaining,
  };
`)(portfolioFiatCurrencyMismatch);

const PENDING = "Price loading, will fill in automatically";
const lower = (list) => new Set(list.map((a) => a.toLowerCase()));
const output = (address, kas) => ({ script_public_key_address: address, amount: String(Math.round(kas * KAS)) });
const input = (address, kas) => ({ previous_outpoint_address: address, previous_outpoint_amount: String(Math.round(kas * KAS)) });

// MARK: 1. change to your own addresses

await test("1: change to an own address is neither the payment nor a sale (990 sent is a sell of 990, not 9.99)", () => {
  const tx = { inputs: [input(CHATTING, 1000)], outputs: [output(OTHER, 990), output(SPEND, 9.99)] };
  assert.deepEqual(ui.txDirectionForAddress(tx, CHATTING), { isOutgoing: true, amountSompi: BigInt(990 * KAS) }, "change to an address nobody here knows: the first output is the payment (K audit 2026-12-20)");
  assert.deepEqual(ui.txDirectionForAddress(tx, CHATTING, lower([SPEND])), { isOutgoing: true, amountSompi: BigInt(990 * KAS) });
  // addresses compare in any case
  const upper = { inputs: [input(CHATTING.toUpperCase(), 1000)], outputs: [output(OTHER, 990), output(SPEND.toUpperCase(), 9.99)] };
  assert.deepEqual(ui.txDirectionForAddress(upper, CHATTING, lower([SPEND])), { isOutgoing: true, amountSompi: BigInt(990 * KAS) });
});

await test("1: a send only to the account's own addresses is a move: no direction, so no row", () => {
  const tx = { inputs: [input(CHATTING, 10)], outputs: [output(SPEND, 5), output(CHATTING, 4.99)] };
  assert.equal(ui.txDirectionForAddress(tx, CHATTING, lower([SPEND])), null);
  // the receiving side still sees what reached it
  assert.deepEqual(ui.txDirectionForAddress(tx, SPEND, lower([CHATTING])), { isOutgoing: false, amountSompi: BigInt(5 * KAS) });
});

await test("1: own addresses are the spending ones and the chatting address, and a cold address's own account", () => {
  const cold = [
    { address: COLD_A0, index: 0, label: "Vault" },
    { address: COLD_A1, index: 1, label: "Vault" },
    { address: COLD_B0, index: 0, label: "Vault" }, // a second account of the same name: index starts over
    { address: MULTISIG, index: 0, label: "Shared", walletId: "w1" },
  ];
  ui.set({ deps: { engine: { address: CHATTING }, ownAddresses: () => new Set([SPEND, CHATTING]), coldWatchedAddresses: () => cold } });
  assert.deepEqual([...ui.accountOwnAddresses(SPEND)].sort(), [CHATTING].sort(), "a spending address: the rest of the account, not itself, no Cold Storage");
  assert.deepEqual([...ui.accountOwnAddresses(COLD_A0)].sort(), [CHATTING, SPEND, COLD_A1].sort(), "a cold address: its account's too, not another account's or a multisig's");
  assert.deepEqual([...ui.accountOwnAddresses(COLD_B0)].sort(), [CHATTING, SPEND].sort());
  assert.deepEqual(ui.coldAccountAddressesContaining(cold, MULTISIG), [], "a multisig wallet isn't a Cold Storage account");
  // a label change starts another account too, and quantum entries above the derived ones stay in it
  const labelled = [{ address: COLD_A0, index: 0, label: "A" }, { address: COLD_A1, index: 1_000_000, label: "A" }, { address: COLD_B0, index: 1, label: "B" }];
  assert.deepEqual(ui.coldAccountAddressesContaining(labelled, COLD_A1), [COLD_A0, COLD_A1]);
  // without the deps (an older app.js): the chatting address still counts
  ui.set({ deps: { engine: { address: CHATTING } } });
  assert.deepEqual([...ui.accountOwnAddresses(SPEND)], [CHATTING]);
});

// MARK: 2. rows still waiting for a price

const buy = (kas, fiat, extra = {}) => ({ id: `b${kas}${fiat}`, type: "buy", amountKas: kas, fiatValue: fiat, fiatCurrency: "usd", timestamp: 1, notes: null, ...extra });
const sell = (kas, fiat, extra = {}) => ({ ...buy(kas, fiat, extra), id: `s${kas}${fiat}`, type: "sell" });

await test("2: a row still loading its price is in the holdings, not in Invested, proceeds or the average", () => {
  const summary = ui.computeSummary([buy(10, 5), buy(10, 0, { notes: `abc · ${PENDING}` }), sell(4, 0, { notes: PENDING }), { ...buy(3, 0, { notes: PENDING }), type: "transfer" }], 1);
  assert.equal(summary.holdingsKas, 16);
  assert.equal(summary.totalInvested, 5);
  assert.equal(summary.totalProceeds, 0);
  assert.equal(summary.averageBuyPriceUsd, 0.5, "the average from the priced buy only");
  assert.equal(summary.pendingPriceCount, 2, "a transfer isn't waiting for anything");
  assert.equal(ui.computeSummary([buy(10, 5)], 1).pendingPriceCount, 0);
});

await test("2: Value Over Time's stats read \"—\" for Total Invested and Total P&L, with K's note", () => {
  ui.set({ price: { price: 1 }, hidden: false });
  const row = (html, label) => new RegExp(`${label}</span>\\s*<span class="portfolio-stat-value ?([^"]*)">([^<]*)</span>`).exec(html);
  const html = ui.valueStatsHtml(ui.computeSummary([buy(10, 5), buy(10, 0, { notes: PENDING })], 1));
  assert.equal(row(html, "Holdings")[2], "20 KAS");
  assert.equal(row(html, "Current Value")[2], "USD 20.00");
  assert.equal(row(html, "Total Invested")[2], "—");
  assert.equal(row(html, "Total P&amp;L")[2], "—", "never the whole value as profit");
  assert.equal(row(html, "Total P&amp;L")[1].trim(), "", "no gain colour");
  assert.ok(html.includes("Some prices are still loading."));
  const priced = ui.valueStatsHtml(ui.computeSummary([buy(10, 5)], 1));
  assert.equal(row(priced, "Total Invested")[2], "USD 5.00");
  assert.equal(row(priced, "Total P&amp;L")[2], "USD 5.00 (100.0%)");
  assert.ok(!priced.includes("Some prices are still loading."));
});

// MARK: 3. CSV sources

await test("3: the export carries Source Address and Source Transaction, quoted, quotes doubled", () => {
  const text = portfolioCsvText({ name: "Main", transactions: [
    buy(5, 1, { timestamp: Date.UTC(2026, 0, 1), sourceAddress: CHATTING, sourceTxId: 'a"b' }),
    buy(1, 1, { timestamp: Date.UTC(2026, 0, 2) }),
  ] }, { currency: "usd" });
  const records = parsePortfolioCsvRecords(text);
  assert.deepEqual(records[0].slice(-4), ["Portfolio", "Currency", "Source Address", "Source Transaction"]);
  assert.deepEqual(records[1].slice(-2), [CHATTING, 'a"b']);
  assert.deepEqual(records[2].slice(-2), ["", ""], "a row typed by hand: empty");
  assert.ok(text.includes(`"a""b"`));
});

const HEADER = "Date (UTC+0:00),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes,Portfolio,Currency,Source Address,Source Transaction";
const csvRow = (date, type, amount, total, address = "", txId = "") => `"${date}","KAS","${type}","0","${amount}","${total}","0.00","USD","","Main","USD","${address}","${txId}"`;
const at = (text) => Date.parse(`${text.replace(" ", "T")}Z`);
const mainState = (transactions) => ({ activeId: "M", portfolios: [{ id: "M", name: "Main", createdAt: 1, updatedAt: 1, transactions }] });
let seq = 0;
const opts = { newId: () => `N${++seq}`, now: 1000, maxPortfolios: 5 };

await test("3: a row naming its source replaces the row from that address and transaction, whatever its second", () => {
  const state = mainState([buy(5, 0, { id: "imp", timestamp: at("2026-02-02 10:00:00") + 456, sourceAddress: CHATTING, sourceTxId: "t1", notes: PENDING })]);
  const result = importPortfolioCsv(state, `${HEADER}\n${csvRow("2026-02-02 11:00:00", "buy", 5, 2.5, CHATTING.toUpperCase(), "t1")}\n`, opts);
  assert.equal(result.count, 1);
  const rows = state.portfolios[0].transactions;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "imp");
  assert.equal(rows[0].fiatValue, 2.5);
  assert.equal(rows[0].timestamp, at("2026-02-02 10:00:00") + 456, "it keeps its own time");
  assert.equal(rows[0].sourceAddress, CHATTING, "and its source");
});

await test("3: by the second only with the same type and amount; another transaction in that second is left alone", () => {
  const second = at("2026-03-03 03:03:03");
  const state = mainState([
    buy(7, 1, { id: "chain", timestamp: second + 10, sourceAddress: CHATTING, sourceTxId: "t7" }),
    buy(2, 1, { id: "hand", timestamp: second }),
  ]);
  importPortfolioCsv(state, `${HEADER}\n${csvRow("2026-03-03 03:03:03", "buy", 2, 9, SPEND, "t2")}\n${csvRow("2026-03-03 03:03:03", "sell", 7, 9)}\n`, opts);
  const rows = state.portfolios[0].transactions;
  assert.equal(rows.length, 3, "the sell of 7 isn't the buy of 7");
  const chain = rows.find((t) => t.id === "chain");
  assert.deepEqual([chain.type, chain.amountKas, chain.fiatValue, chain.sourceTxId], ["buy", 7, 1, "t7"], "the on-chain row keeps its data and source");
  const hand = rows.find((t) => t.id === "hand");
  assert.deepEqual([hand.fiatValue, hand.sourceAddress, hand.sourceTxId], [9, SPEND, "t2"], "a row without a source takes the file's");
  assert.equal(rows.find((t) => t.type === "sell").sourceTxId, undefined);
});

await test("3: new rows keep their sources; columns are found by name in any case and order", () => {
  const header = "Date (UTC+0:00),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes,source transaction,SOURCE ADDRESS";
  const state = mainState([]);
  importPortfolioCsv(state, `${header}\n"2026-04-04 04:04:04","KAS","buy","0","3","1","0.00","USD","hi","tx9","${OTHER}"\n`, opts);
  const [row] = state.portfolios[0].transactions;
  assert.deepEqual([row.sourceAddress, row.sourceTxId, row.notes], [OTHER, "tx9", "hi"]);
  // a round trip through the export keeps them
  const again = mainState([]);
  importPortfolioCsv(again, portfolioCsvText(state.portfolios[0], { currency: "usd" }), opts);
  assert.deepEqual([again.portfolios[0].transactions[0].sourceAddress, again.portfolios[0].transactions[0].sourceTxId], [OTHER, "tx9"]);
});

await test("3: a file without the columns imports as before, with no sources", () => {
  const header = "Date (UTC+0:00),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes,Portfolio";
  const state = mainState([buy(1, 1, { id: "old", timestamp: at("2026-05-05 05:05:05") })]);
  const result = importPortfolioCsv(state, `${header}\n"2026-05-05 05:05:05","KAS","buy","0","1","4","0.00","USD","","Main"\n"2026-05-06 05:05:05","KAS","buy","0","2","4","0.00","USD","","Main"\n`, opts);
  assert.equal(result.count, 2);
  const rows = state.portfolios[0].transactions;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].fiatValue, 4, "replaced in place");
  assert.ok(!("sourceAddress" in rows[0]) && !("sourceTxId" in rows[1]));
});

// MARK: 4. Wallet's figure

await test("4: a transaction held by two portfolios counts once in Wallet's figure; hand-typed rows always count", () => {
  const imported = (id, type = "buy", kas = 10) => ({ id, type, amountKas: kas, fiatValue: 1, timestamp: 1, notes: null, sourceAddress: CHATTING, sourceTxId: "t1" });
  ui.set({ price: { price: 2 }, hidden: false, state: { portfolios: [
    { id: "A", transactions: [imported("a1"), buy(1, 1, { id: "ha" })] },
    { id: "B", transactions: [{ ...imported("b1"), sourceAddress: CHATTING.toUpperCase() }, buy(1, 1, { id: "hb" })] },
  ] } });
  assert.equal(ui.portfoliosTotalText(), "USD 24.00", "10 KAS once plus the two typed KAS, at 2");
  // the same transaction of another type (a sell from the other side) is its own row
  ui.set({ state: { portfolios: [{ id: "A", transactions: [imported("a1")] }, { id: "B", transactions: [imported("b1", "sell", 4)] }] } });
  assert.equal(ui.portfoliosTotalText(), "USD 12.00");
  ui.set({ price: null });
  assert.equal(ui.portfoliosTotalText(), "", "no price: nothing");
});

// MARK: 1, through the real address import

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

const blockTime = Date.now() - 3 * 86_400_000;
const T = (letter) => letter.repeat(64);
const chain = (id, minutes, inputs, outputs) => ({ transaction_id: T(id), block_time: blockTime + minutes * 60_000, is_accepted: true, inputs, outputs });
// tx a: someone pays the chatting address 1000. tx b: it pays 990 on, its change to a fresh spending
// address. tx c: it moves 5 to that spending address and nothing else. tx d: someone pays the
// spending address 2.
const histories = {
  [CHATTING]: [
    chain("a", 0, [input(OTHER, 1100)], [output(CHATTING, 1000), output(OTHER, 99.99)]),
    chain("b", 1, [input(CHATTING, 1000)], [output(OTHER, 990), output(SPEND, 9.99)]),
    chain("c", 2, [input(CHATTING, 9.99)], [output(SPEND, 5), output(CHATTING, 4.98)]),
  ],
  [SPEND]: [
    chain("b", 1, [input(CHATTING, 1000)], [output(OTHER, 990), output(SPEND, 9.99)]),
    chain("c", 2, [input(CHATTING, 9.99)], [output(SPEND, 5), output(CHATTING, 4.98)]),
    chain("d", 3, [input(OTHER, 3)], [output(SPEND, 2), output(OTHER, 0.99)]),
  ],
};
globalThis.fetch = async (url) => {
  const text = String(url);
  if (text.includes("/full-transactions")) {
    const parsed = new URL(text);
    if (Number(parsed.searchParams.get("offset") || 0) > 0) return new Response("[]", { status: 200 });
    const address = decodeURIComponent(parsed.pathname.split("/addresses/")[1].split("/")[0]);
    return new Response(JSON.stringify(histories[address] || []), { status: 200 });
  }
  return new Response("{}", { status: 404 });
};

const vite = await createServer({
  configFile: false, root: repo, logLevel: "silent", appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const portfolio = await vite.ssrLoadModule("/ui/portfolio.js");

const PREFIX = "kachat-account-data-v1";
let wallet = "kaspa:qzaccountown1";
const keyOf = (who, base) => `${PREFIX}:${who}:${base}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (who) => (JSON.parse(local.getItem(keyOf(who, "kachat-portfolios-v1")) || "null")?.portfolios || []).flatMap((p) => p.transactions || []);
const toasts = [];
const engine = { address: CHATTING };
portfolio.initPortfolio({
  accountScopedKey: (base) => keyOf(wallet, base),
  escapeHtml: (s) => String(s ?? ""), showToast: (text) => toasts.push(text), currencyCode: () => "usd",
  addressCardHtml: () => "", engine, appendEngineLog() {},
  // the one-line addition app.js makes (spending incl. hidden and quantum, and the chatting address)
  ownAddresses: () => new Set([CHATTING, SPEND]),
  coldWatchedAddresses: () => [],
});
const clickOn = (selector) => {
  const event = { preventDefault() {}, stopPropagation() {}, target: { closest: (wanted) => (wanted === selector ? stubElement() : null) } };
  for (const handler of [...clickHandlers]) handler(event);
};
/** + > Add Kaspa Address > Use My Chatting Address > Import, with `address` as the "chatting" one. */
const importAddress = async (address) => {
  const before = toasts.length;
  engine.address = address;
  portfolio.portfolioActionItems().find((item) => item.id === "address").action();
  clickOn("[data-portfolio-import-own]");
  clickOn("[data-portfolio-import-start]");
  for (let i = 0; i < 300 && toasts.length === before; i += 1) await sleep(10);
  engine.address = CHATTING;
  assert.ok(toasts.length > before, `the import of ${address.slice(0, 14)}… finished`);
};
const byTx = (rows, address, id) => rows.filter((t) => t.sourceAddress === address && t.sourceTxId === T(id));

await test("1 (import): the change isn't a sell, a move to yourself records nothing, Kaspa moved in from a tracked address is a transfer", async () => {
  wallet = "kaspa:qzaccountown1";
  portfolio.resetPortfolioForAccount();
  await importAddress(CHATTING);
  let rows = rowsOf(wallet);
  assert.deepEqual(byTx(rows, CHATTING, "a").map((t) => [t.type, t.amountKas]), [["buy", 1000]]);
  assert.deepEqual(byTx(rows, CHATTING, "b").map((t) => [t.type, t.amountKas]), [["sell", 990]], "990 sent, not the 9.99 change");
  assert.deepEqual(byTx(rows, CHATTING, "c"), [], "a move to your own address records nothing");
  await importAddress(SPEND);
  rows = rowsOf(wallet);
  assert.deepEqual(byTx(rows, SPEND, "b").map((t) => t.type), ["transfer"], "the change arriving: counted when it first came in");
  assert.deepEqual(byTx(rows, SPEND, "c").map((t) => t.type), ["transfer"]);
  assert.deepEqual(byTx(rows, SPEND, "d").map((t) => [t.type, t.amountKas]), [["buy", 2]], "money from someone else is a buy");
});

await test("1 (import): a buy imported first that turns out to be a move from another own address becomes a transfer", async () => {
  wallet = "kaspa:qzaccountown2";
  portfolio.resetPortfolioForAccount();
  await importAddress(SPEND);
  let rows = rowsOf(wallet);
  assert.deepEqual(["b", "c", "d"].map((id) => byTx(rows, SPEND, id).map((t) => t.type)[0]), ["buy", "buy", "buy"], "nothing tracked yet: buys");
  await importAddress(CHATTING);
  rows = rowsOf(wallet);
  assert.deepEqual(["b", "c", "d"].map((id) => byTx(rows, SPEND, id).map((t) => t.type)[0]), ["transfer", "transfer", "buy"]);
  assert.deepEqual(byTx(rows, CHATTING, "b").map((t) => [t.type, t.amountKas]), [["sell", 990]]);
  assert.equal(rows.length, 5, "a, b on the chatting address; b, c, d on the spending one");
});

await vite.close();
console.log(failed ? `${failed} K f5def5c8 Portfolio check(s) failed` : `all ${passed} K f5def5c8 Portfolio checks passed`);
process.exit(failed ? 1 : 0);
