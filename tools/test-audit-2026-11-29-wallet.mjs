// node tools/test-audit-2026-11-29-wallet.mjs - the wallet screens' audit (2026-11-29):
//  1. A fresh receive address handed out (waiting, or Receive's pointer) is never handed out again.
//  2. Unknown balances are unknown, never 0: Manage Addresses' Spending / Total, Cold Storage's Total.
//  3. An account without 12/24 words has a Kaspa total (its spending part is 0).
//  4. Receive offers no Fresh Address without words.
//  5. The debit card sheet shows the fresh address checked on chain, the one that is copied.
//  6. Hide All waits for the kUSDT holdings, refusing while they aren't known.
//  7. Portfolio values keep their currency; mixed totals show "—" (K e0ecf6ec, tools/test-portfolio-mixed-currency.mjs).
//  8. Portfolio row ids are UUIDs and escaped.
//  9. Zero-decimal currencies have no ".00"; nothing rounds to "-$0.00".
// 10. Every screen waiting on a KAS price repaints; Manage Addresses from what it shows.
// 11. No fiat on Manage Addresses' cards on testnet.
// 12. Settings > Cache's Balance Snapshots clears the in-memory copy too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { reservedReceiveIndices, receiveSwitcherPages, RECEIVE_SWITCHER } from "../ui/receive-waiting.js";
import { addressListTotals, fiatFixedText, fiatDecimalsFor, ZERO_DECIMAL_CURRENCIES, totalCardKasText } from "../ui/wallet-balance.js";
import { coldTotalSompi } from "../ui/cold-cards.js";
import { createCoalescedJsonCache } from "../ui/coalesced-json-cache.js";
import {
  portfolioFiatCurrency, portfolioFiatIsIn, stampPortfolioFiatCurrency, portfolioSyncFromArchive,
  portfolioSyncToArchive, portfolioSyncFromDesktop, portfolioSyncToDesktop, portfolioBackupFileJson,
  parsePortfolioBackupFile, portfolioCsvText, mergePortfolioSync, stampPortfolioChanges, uuidForRowId,
} from "../ui/portfolio-sync.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(repo, path), "utf8");
const app = read("ui/app.js");
const portfolio = read("ui/portfolio.js");
const swaps = read("ui/swaps.js");
const kusdt = read("ui/kusdt-wallet.js");
const coldstorage = read("ui/coldstorage.js");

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

let passed = 0;
const test = (name, f) => {
  try { f(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
};

const P = "11111111-1111-4111-8111-111111111111";
const ROW = "22222222-2222-4222-8222-222222222222";

// MARK: 1

test("1: the waiting addresses and Receive's pointer are reserved", () => {
  assert.deepEqual([...reservedReceiveIndices(new Set([4, 7]), 9)].sort((a, b) => a - b), [4, 7, 9]);
  assert.deepEqual([...reservedReceiveIndices([], null)], []);
  assert.deepEqual([...reservedReceiveIndices([3, "x", -1], "5")], [3, 5], "junk dropped, a stored text pointer read");
  // and every receive address handed out, and the slots other screens hold (K e0ecf6ec)
  assert.match(fnOf(app, "reservedReceiveIndexSet"), /reservedReceiveIndices\(waitingReceiveIndices\(owner\), receiveIndexOf\(owner\), \[\.\.\.handedOutReceiveIndices\(owner\), \.\.\.freshSlotHolds\(\)\.indices\(owner, \{ except \}\)\]\)/);
});

test("1: every place that picks a fresh regular slot skips them", () => {
  const lowest = fnOf(app, "lowestUnusedRegularIndex");
  assert.match(lowest, /const reserved = reservedReceiveIndexSet\(\);/);
  assert.match(lowest, /\|\| reserved\.has\(i\)\) continue;/);
  assert.match(lowest, /return freshRegularIndex\(getSpendingState\(\)\.maxIndex, \[\.\.\.reservedReceiveIndexSet\(\)\]\);/, "read again after the probes (K e0ecf6ec)");
  const generate = fnOf(app, "revealNextSpendingAddress");
  assert.match(generate, /const reserved = reservedReceiveIndexSet\(owner\);/);
  assert.match(generate, /if \(reserved\.has\(i\)\) continue;/);
  assert.match(generate, /readyIndex = freshRegularIndex\(current\.maxIndex, \[\.\.\.skip\]\);/, "past an unrevealed pointer");
  assert.match(generate, /for \(let n = current\.maxIndex \+ 1; n < readyIndex; n \+= 1\) fresh\.add\(n\);/, "the slot skipped stays hidden");
  assert.match(fnOf(app, "verifiedFreshRegularSlot"), /const taken = \[\.\.\.kusdtListedSpendingIndices\(\), \.\.\.reservedReceiveIndexSet\(owner, \{ except: purpose \}\)\];/);
  assert.match(fnOf(app, "openDebitCardBuy"), /\[\.\.\.kusdtListedSpendingIndices\(\), \.\.\.reservedReceiveIndexSet\(owner, \{ except: purpose \}\)\]/);
  assert.match(app, /reservedSpendingIndices: \(\{ exceptReceiveHold = false \} = \{\}\) => \[\.\.\.reservedReceiveIndexSet\(engine\.address, \{ except: exceptReceiveHold \? FRESH_SLOT_PURPOSE\.kusdtReceive : null \}\)\],/);
  assert.match(kusdt, /\.\.\.\(deps\.reservedSpendingIndices\?\.\(\{ exceptReceiveHold: hold \}\) \|\| \[\]\)\];/, "Receive kUSDT's fresh one");
});

// MARK: 2

test("2: Manage Addresses' totals: unknown is never 0, summed in sompi", () => {
  assert.deepEqual(addressListTotals(100n, [1n, 2n]), { chatting: 100n, spending: 3n, total: 103n });
  assert.deepEqual(addressListTotals(100n, [1n, null]), { chatting: 100n, spending: null, total: null }, "one unknown address");
  assert.deepEqual(addressListTotals(null, [1n]), { chatting: null, spending: 1n, total: null });
  assert.deepEqual(addressListTotals(5n, []), { chatting: 5n, spending: 0n, total: 5n }, "no addresses holds 0");
  assert.deepEqual(addressListTotals(0n, [undefined]), { chatting: 0n, spending: null, total: null });
  // 0.1 + 0.2 KAS exactly
  assert.equal(addressListTotals(10_000_000n, [20_000_000n]).total, 30_000_000n);
  const update = fnOf(app, "updateSpendingTotalBalance");
  assert.match(update, /addressListTotals\(/);
  // the Total's text is "-- KAS" while unknown (ui/wallet-balance.js totalCardKasText)
  assert.match(update, /totalEl\.textContent = totalCardKasText\(totals\.total, KAS_UNIT\);/);
  assert.equal(totalCardKasText(null), "-- KAS");
  assert.doesNotMatch(update, /Number\(e\.kas\) \|\| 0/);
  const list = fnOf(app, "renderSpendingList");
  assert.match(list, /let kas = null, totalKas = null;/, "a failed read is unknown");
  assert.match(list, /if \(batched && batched\.has\(it\.address\)\)/);
  const chatting = fnOf(app, "refreshChattingRowBalance");
  assert.match(chatting, /kasEntries\.push\(\{ kas: cache\[address\]\?\.kas != null \? cache\[address\]\.kas : null \}\);/, "uncached addresses count as unknown");
});

test("2: Cold Storage's Total is unknown while any balance is", () => {
  assert.equal(coldTotalSompi([{ balanceSompi: 10 }, { balanceSompi: 25 }]), 35);
  assert.equal(coldTotalSompi([{ balanceSompi: 10 }, { balanceSompi: undefined }]), null);
  assert.equal(coldTotalSompi([{ balanceSompi: null }]), null);
  assert.equal(coldTotalSompi([]), 0);
  const card = fnOf(coldstorage, "balanceCardHtml");
  // trailing zeros dropped since K 5.6 (47463893 KaspaAddressBalanceCard: groupedAmount); "-- KAS" while unknown
  assert.match(card, /\$\{known \? totalCardKasText\(BigInt\(sompi \|\| 0\), KAS_UNIT\) : `-- \$\{KAS_UNIT\}`\}/);
  assert.match(card, /const fiat = known \?/, "no worth for an unknown total");
});

// MARK: 3, 4

test("3: no words, the Kaspa total is the chatting balance; a locked vault stays --", () => {
  const summary = fnOf(app, "refreshSpendingSummary");
  assert.match(summary, /if \(!activeAccountMnemonic\(\)\) \{[\s\S]*?if \(record && !record\.locked && engine\.address\) profileSpendingTotal\.set\(0n, engine\.address\);/);
});

// K 5d9bb760: Receive's sheet opens on its first page; without words that's the Chatting Address
// alone, with no buttons to switch.
test("4: Receive without words goes straight to the Chatting Address", () => {
  assert.deepEqual(receiveSwitcherPages(true).map((o) => o.id), ["chatting", "kaspa", "kusdt"]);
  assert.deepEqual(receiveSwitcherPages(false).map((o) => o.id), ["chatting"]);
  const receive = fnOf(app, "openWalletReceive");
  // K 4ae506da: the choice comes first, except without words
  assert.match(receive, /walletReceivePages = receiveSwitcherPages\(hasWords\);\n\s+if \(!hasWords\) \{ showWalletReceivePage\("chatting"\); return; \}/);
});

// MARK: 5

test("5: the debit card sheet copies the address it shows, checked first", () => {
  const choose = fnOf(swaps, "chooseCardBuyAddress");
  assert.match(choose, /freshChecking: Boolean\(freshAddress\) && typeof verifyFresh === "function",/);
  assert.match(choose, /st\.freshAddress = verified\.address;/);
  assert.match(choose, /st\.freshAddress = null;/, "none could be checked: no unchecked address offered");
  const render = fnOf(swaps, "renderCardBuyAddress");
  assert.match(render, /const canContinue = st\.useFresh \? Boolean\(st\.freshAddress\) && !st\.freshChecking : Boolean\(st\.picked\);/);
  assert.match(swaps, /if \(st\.useFresh && st\.freshChecking\) return;\n\s+const answer = st\.useFresh \? \(st\.freshAddress \? \{ kind: "fresh", address: st\.freshAddress, index: st\.freshIndex \} : null\) : st\.picked;/);
  const card = fnOf(app, "openDebitCardBuy");
  assert.match(card, /verifyFresh,\n/);
  assert.match(card, /freshAddress = picked\.address;/);
  assert.doesNotMatch(card, /const verified = await verifiedFreshRegularIndex\(owner\);/, "no second check after Continue");
});

// MARK: 6

test("6: Hide All refuses while the kUSDT holdings aren't known", () => {
  const hideAll = app.slice(app.indexOf('spendingVisHideAllBtn?.addEventListener("click"'), app.indexOf("spendingVisibilityDoneBtn?.addEventListener"));
  const refresh = hideAll.indexOf("await kusdtWallet.refreshIfStale()");
  const refuse = hideAll.indexOf("if (kusdtWallet.heldHoldings() == null) { showCopyToast(");
  assert.ok(refresh > 0 && refuse > refresh, "looked up first, refused if still unknown");
  assert.ok(refuse < hideAll.indexOf("kusdtWallet?.clearShownEmpty?.()"), "before anything is cleared or hidden");
  assert.match(fnOf(kusdt, "clearShownEmpty"), /if \(!owner \|\| holdings == null\) return false;/);
});

// MARK: 7

test("7: a stored value keeps its currency, never converted", () => {
  assert.equal(portfolioFiatCurrency("EUR"), "eur");
  assert.equal(portfolioFiatCurrency(""), null);
  assert.equal(portfolioFiatCurrency("<b>"), null);
  assert.equal(portfolioFiatIsIn({ fiatCurrency: "usd" }, "usd"), true);
  assert.equal(portfolioFiatIsIn({ fiatCurrency: "eur" }, "usd"), false);
  assert.equal(portfolioFiatIsIn({}, "usd"), true, "not stamped yet: only for a moment");
});

test("7: rows without a currency get the one counted in when they're migrated", () => {
  const portfolios = [{ id: P, transactions: [{ id: ROW, fiatValue: 5 }, { id: "x", fiatValue: 1, fiatCurrency: "eur" }] }];
  const fees = [{ fiatValue: 1 }, { fiatValue: null }];
  assert.equal(stampPortfolioFiatCurrency(portfolios, fees, "usd"), true);
  assert.deepEqual(portfolios[0].transactions.map((t) => t.fiatCurrency), ["usd", "eur"]);
  assert.deepEqual(fees.map((f) => f.fiatCurrency), ["usd", undefined], "an unpriced fee gets its currency when it's priced");
  assert.equal(stampPortfolioFiatCurrency(portfolios, fees, "usd"), false, "once");
});

test("7: the sync format carries the currency, and reads files without it", () => {
  const archive = {
    portfolios: [{ id: P, name: "Mine", sortOrder: 0, createdAt: "2026-10-09T12:00:00Z" }],
    portfolioTransactions: [
      { id: ROW, type: "buy", amountSompi: 100000000, fiatValue: 3.5, fiatCurrency: "eur", timestamp: "2026-10-01T00:00:00Z", portfolioId: P },
      { id: "33333333-3333-4333-8333-333333333333", type: "buy", amountSompi: 1, fiatValue: 1, timestamp: "2026-10-01T00:00:00Z", portfolioId: P },
    ],
    portfolioFees: [{ txId: "abc", portfolioId: P, sourceAddress: "kaspa:q", amountSompi: 2000, timestamp: "2026-10-01T00:00:00Z", fiatValue: 0.5, fiatCurrency: "jpy" }],
  };
  const sync = portfolioSyncFromArchive(archive);
  assert.equal(sync.transactions[0].fiatCurrency, "eur");
  assert.ok(!("fiatCurrency" in sync.transactions[1]), "an older row has none (stamped by the store)");
  assert.equal(sync.fees[0].fiatCurrency, "jpy");
  const out = portfolioSyncToArchive(sync);
  assert.equal(out.portfolioTransactions[0].fiatCurrency, "eur");
  assert.ok(!("fiatCurrency" in out.portfolioTransactions[1]), "left out when unset, as Swift's encoder does");
  assert.equal(out.portfolioFees[0].fiatCurrency, "jpy");
  const file = parsePortfolioBackupFile(portfolioBackupFileJson(sync, "kaspa:me", 1780000000000));
  assert.deepEqual(file.sync.transactions.map((t) => t.fiatCurrency), ["eur", undefined]);
  const desktop = portfolioSyncToDesktop(mergePortfolioSync([sync]));
  assert.equal(desktop.portfolios[0].transactions.find((t) => t.id === ROW).fiatCurrency, "eur");
  const back = portfolioSyncFromDesktop(desktop.portfolios, desktop.fees, []);
  assert.equal(back.transactions.find((t) => t.id === ROW).fiatCurrency, "eur");
});

test("7: a value moved to another currency is an edit; the migration isn't", () => {
  const before = [{ id: P, name: "A", createdAt: 1, transactions: [{ id: ROW, type: "buy", amountKas: 1, fiatValue: 1, timestamp: 1, notes: null }] }];
  const migrated = JSON.parse(JSON.stringify(before));
  migrated[0].transactions[0].fiatCurrency = "usd";
  const moved = JSON.parse(JSON.stringify(migrated));
  moved[0].transactions[0].fiatCurrency = "eur";
  assert.equal(stampPortfolioChanges(migrated, moved, 5).changed, true);
});

test("7: the CSV export writes each row in its own currency (K e0ecf6ec)", () => {
  const csv = portfolioCsvText({ name: "A", transactions: [{ id: ROW, type: "buy", amountKas: 2, fiatValue: 9, fiatCurrency: "eur", timestamp: 0, notes: null }] }, { currency: "usd" });
  assert.match(csv, /"KAS","buy","4\.5","2","9","0\.00","EUR"/);
  assert.match(csv.split("\n")[0], /Total value \(EUR\)/, "the rows' shared currency in the header");
  const plain = portfolioCsvText({ name: "A", transactions: [{ id: ROW, type: "buy", amountKas: 2, fiatValue: 9, timestamp: 0, notes: null }] });
  assert.match(plain, /"KAS","buy","4\.5","2","9","0\.00","USD"/, "no currency: the app's");
});

test("7: Portfolio shows each row in its own currency and flags mixed totals (K e0ecf6ec)", () => {
  assert.doesNotMatch(portfolio, /fiatNowOf|convertPortfolioFiat|wantRatePrice/, "nothing converted");
  assert.match(fnOf(portfolio, "computeSummary"), /const fiat = Number\(tx\.fiatValue\) \|\| 0;/);
  assert.match(fnOf(portfolio, "computeSummary"), /fiatCurrencyMismatch = hasFiatCurrencyMismatch\(transactions\)/);
  assert.match(fnOf(portfolio, "computeRealizedPL"), /result\.fiatCurrencyMismatch = hasFiatCurrencyMismatch\(transactions\);/);
  assert.match(fnOf(portfolio, "computeFeeSummary"), /portfolioFeeFiatMismatch\(fee, currency\)/);
  assert.match(fnOf(portfolio, "transactionRowHtml"), /\$\{rowFiatText\(tx\)\}/);
  assert.match(fnOf(portfolio, "rowFiatText"), /currencyText\(Number\(row\?\.fiatValue\) \|\| 0, rowCurrencyOf\(row\)\)/, "in its own currency");
  assert.match(fnOf(portfolio, "loadState"), /stampPortfolioFiatCurrency\(state\.portfolios, fees, currencyCode\(\)\)/);
  assert.match(fnOf(portfolio, "saveTxEditor"), /fiatValue, fiatCurrency, timestamp, notes/);
  assert.match(fnOf(portfolio, "runPriceBackfillPass"), /tx\.fiatCurrency = currency;/);
  assert.match(fnOf(portfolio, "runPriceBackfillPass"), /fee\.fiatCurrency = currency;/);
});

// MARK: 8

test("8: row ids are UUIDs and escaped", () => {
  const sync = portfolioSyncFromArchive({
    portfolios: [{ id: P, name: "Mine", sortOrder: 0, createdAt: "2026-10-09T12:00:00Z" }],
    portfolioTransactions: [
      { id: '"><img src=x onerror=alert(1)>', type: "buy", amountSompi: 1, fiatValue: 1, timestamp: "2026-10-01T00:00:00Z", portfolioId: P },
      { id: ROW, type: "buy", amountSompi: 1, fiatValue: 1, timestamp: "2026-10-01T00:00:00Z", portfolioId: P },
    ],
  });
  // a non-UUID id isn't dropped (an older file would lose rows): it gets a stable UUID instead
  const ids = sync.transactions.map((t) => t.id);
  assert.equal(ids.length, 2);
  assert.equal(ids[1], ROW);
  assert.match(ids[0], /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  assert.equal(uuidForRowId('"><img src=x onerror=alert(1)>'), ids[0], "the same id gives the same UUID every sync");
  const row = fnOf(portfolio, "transactionRowHtml");
  assert.match(row, /const txId = deps\.escapeHtml\(String\(tx\.id \?\? ""\)\);/);
  assert.doesNotMatch(row, /\$\{tx\.id\}/);
});

// MARK: 9

test("9: zero-decimal currencies, and no minus sign on nothing", () => {
  // K e0ecf6ec CurrencyFormat: the yen, won and rupiah (the zero-decimal ones the app offers)
  assert.deepEqual([...ZERO_DECIMAL_CURRENCIES].sort(), ["idr", "jpy", "krw"]);
  assert.equal(fiatDecimalsFor("JPY"), 0);
  assert.equal(fiatDecimalsFor("usd"), 2);
  assert.equal(fiatFixedText(1234.56, "¥", { locale: "en-US", currency: "jpy" }), "¥1,235");
  assert.equal(fiatFixedText(1234.5, "$", { locale: "en-US", currency: "usd" }), "$1,234.50");
  assert.equal(fiatFixedText(-0.004, "$", { locale: "en-US" }), "$0.00");
  assert.equal(fiatFixedText(-0.4, "₩", { locale: "en-US", currency: "krw" }), "₩0");
  assert.equal(fiatFixedText(-2, "₩", { locale: "en-US", currency: "krw" }), "-₩2");
  const text = fnOf(portfolio, "currencyText");
  assert.match(text, /const decimals = fiatDecimalsFor\(code, 2\);/);
  assert.match(text, /const sign = v < 0 && \/\[1-9\]\/\.test\(magnitude\) \? "-" : "";/);
  assert.match(fnOf(app, "formatFiatValue"), /currency: selectedCurrency \}\)/);
});

// MARK: 10, 11

test("10: every waiting screen repaints when the price lands", () => {
  const now = fnOf(app, "kasFiatTextNow");
  assert.match(now, /kasPriceWaiters\.get\(currency\)\.add\(onPrice\);/);
  assert.match(now, /for \(const fn of waiters \|\| \[\]\) \{ try \{ fn\(\); \}/);
  assert.match(fnOf(app, "addressCardWorthHtml"), /kasFiatTextNow\(kas, repaintSpendingCardsWorth, \{ decimals: 2 \}\)/);
  const repaint = fnOf(app, "repaintSpendingCardsWorth");
  assert.doesNotMatch(repaint, /renderSpendingList\(/, "no node read for a price");
  assert.match(repaint, /addressCardWorthHtml\(amountEl\.textContent\)/);
  assert.match(fnOf(coldstorage, "cardWorthHtml"), /repainterFor\(screen\)/, "one function per screen, counted once");
});

test("11: no fiat on the address cards on testnet", () => {
  assert.match(fnOf(app, "addressCardWorthHtml"), /if \(IS_TESTNET\) return "";/);
});

// MARK: 12

test("12: the coalesced cache clears memory, pending writes and their timer", () => {
  const store = new Map([["k", JSON.stringify({ a: { kas: "1" } })]]);
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const timers = new Map();
  let nextId = 1;
  const cache = createCoalescedJsonCache({
    storage,
    setTimer: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearTimer: (id) => timers.delete(id),
  });
  cache.update("k", { b: { kas: "2" } });
  assert.equal(cache.pending(), 1);
  assert.equal(timers.size, 1);
  cache.clear();
  assert.equal(cache.pending(), 0);
  assert.equal(timers.size, 0, "the timer is gone");
  store.delete("k"); // Settings > Cache removed the stored copy
  cache.flush();
  assert.equal(store.has("k"), false, "nothing written back");
  assert.deepEqual(cache.read("k"), {}, "read again from storage");
  const def = app.slice(app.indexOf('{ id: "balances", title: "Balance Snapshots"'));
  assert.match(def.slice(0, 600), /clear: \(\) => \{ spendingBalMemory\.clear\(\);/);
  assert.match(app, /function clearCacheCategory\(category\) \{\n[^\n]*\n\s+try \{ category\.clear\?\.\(\); \} catch \{\}/, "Clear All goes through it too");
});

console.log(`audit 2026-11-29 wallet: ${passed} passed`);
