// node tools/test-ios-e0ecf6ec-wallet.mjs - K iOS e0ecf6ec (audit 2026-11-29 on iPhone), the wallet,
// swap and Portfolio parts K Desktop didn't have yet:
//  1. Fresh addresses: in-memory holds (card buy, Receive kUSDT, a swap's payout) and every receive
//     address ever handed out are skipped by every other hand-out (isFreshRegularIndexTaken /
//     holdFreshRegularIndex), and a probe that awaited looks again.
//  2. A swap pays out to exactly the address it previewed, and refuses if they differ.
//  3. A failed balance read is never kept as 0 (Address Visibility's session cache).
//  4. Card buy refuses an address that isn't this account's; a sale's refund falls back to the
//     Chatting Address.
//  5. Swap entries in Portfolio: a dollar stablecoin's amount in US dollars, any other coin unpriced
//     and priced by its date.
//  9. Zero-decimal currencies are K's (yen, won, rupiah); no "-0" / "+$0.00" in Portfolio.
// 10. Cold Storage: Stop Watching an address whose balance is unknown asks first.
// 11. Portfolio CSV: the header names the rows' currency, each row carries its own, and an import
//     stamps it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  reservedReceiveIndices, createFreshSlotHolds, FRESH_SLOT_PURPOSE, RECEIVE_HANDED_OUT_KEY,
} from "../ui/receive-waiting.js";
import { portfolioPrefill, isDollarTicker } from "../ui/swap-quote.js";
import { saleRefundAddress } from "../ui/swap-sell-from.js";
import { ZERO_DECIMAL_CURRENCIES, fiatDecimalsFor } from "../ui/wallet-balance.js";
import { portfolioCsvText, importPortfolioCsv, parsePortfolioCsvRecords } from "../ui/portfolio-sync.js";
import { createKusdtWallet } from "../ui/kusdt-wallet.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(repo, path), "utf8");
const app = read("ui/app.js");
const swaps = read("ui/swaps.js");
const portfolio = read("ui/portfolio.js");
const coldstorage = read("ui/coldstorage.js");
const kusdtScreens = read("ui/kusdt-screens.js");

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
const check = async (name, f) => {
  try { await f(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
};

// MARK: 1 fresh addresses

await check("1: holds are per account and purpose; a screen's own hold is not in its way", () => {
  const holds = createFreshSlotHolds();
  holds.hold("kaspa:a", FRESH_SLOT_PURPOSE.cardBuy, 5);
  holds.hold("kaspa:a", FRESH_SLOT_PURPOSE.swapPayout, 6);
  holds.hold("kaspa:b", FRESH_SLOT_PURPOSE.cardBuy, 9);
  assert.deepEqual([...holds.indices("kaspa:a")].sort(), [5, 6]);
  assert.deepEqual([...holds.indices("kaspa:a", { except: FRESH_SLOT_PURPOSE.swapPayout })], [5], "the swap's own slot aside");
  assert.deepEqual([...holds.indices("kaspa:b")], [9], "another account's holds are its own");
  assert.equal(holds.held("kaspa:a", FRESH_SLOT_PURPOSE.cardBuy), 5);
  holds.hold("kaspa:a", FRESH_SLOT_PURPOSE.cardBuy, 7); // one per purpose: moved
  assert.deepEqual([...holds.indices("kaspa:a")].sort(), [6, 7]);
  holds.release("kaspa:a", FRESH_SLOT_PURPOSE.cardBuy);
  assert.equal(holds.held("kaspa:a", FRESH_SLOT_PURPOSE.cardBuy), null);
  holds.hold("kaspa:a", FRESH_SLOT_PURPOSE.kusdtReceive, -1);
  holds.hold("", FRESH_SLOT_PURPOSE.kusdtReceive, 3);
  assert.deepEqual([...holds.indices("kaspa:a")], [6], "junk never held");
  assert.deepEqual(Object.keys(FRESH_SLOT_PURPOSE).sort(), ["cardBuy", "kusdtReceive", "swapPayout"], "no Trestly sheet on Desktop");
});

await check("1: the reserved set takes the handed-out receive addresses and the holds too", () => {
  assert.deepEqual([...reservedReceiveIndices([4], 9, [2, 4, "x", -3])].sort((a, b) => a - b), [2, 4, 9]);
  assert.deepEqual([...reservedReceiveIndices([4], null)], [4], "the old two-argument form still works");
  assert.equal(RECEIVE_HANDED_OUT_KEY, "kachat-receive-handed-out-v1");
  const set = fnOf(app, "reservedReceiveIndexSet");
  assert.match(set, /\[\.\.\.handedOutReceiveIndices\(owner\), \.\.\.freshSlotHolds\(\)\.indices\(owner, \{ except \}\)\]/);
  // handed out = noted whenever one starts waiting, and kept after (Hide All, a hide by hand)
  assert.match(fnOf(app, "revealWaitingReceiveAddress"), /setWaitingReceiveIndices\(set, owner\);\n[^\n]*\n\s+if \(!isQuantumIndex\(index\)\) noteHandedOutReceive\(index, owner\);/);
  assert.match(fnOf(app, "noteHandedOutReceive"), /accountScopedKey\(RECEIVE_HANDED_OUT_KEY, owner\)/, "account-scoped: removed with the account");
  assert.doesNotMatch(fnOf(app, "forgetWaitingReceive"), /RECEIVE_HANDED_OUT_KEY/, "a hide by hand forgets the waiting, not the handed-out");
});

await check("1: the card buy holds its fresh slot while the sheet is up, and lets it go", () => {
  const card = fnOf(app, "openDebitCardBuy");
  assert.match(card, /const purpose = FRESH_SLOT_PURPOSE\.cardBuy;/);
  assert.match(card, /if \(freshIndex != null\) freshSlotHolds\(\)\.hold\(owner, purpose, freshIndex\);\n\s+try \{/);
  assert.match(card, /\} finally \{\n\s+\/\/[^\n]*\n\s+freshSlotHolds\(\)\.release\(owner, purpose\);/);
  const slot = fnOf(app, "verifiedFreshRegularSlot");
  assert.match(slot, /async function verifiedFreshRegularSlot\(owner = engine\.address, \{ purpose = null \} = \{\}\)/);
  assert.match(slot, /if \(found\.index <= getSpendingState\(owner\)\.maxIndex \|\| reservedReceiveIndexSet\(owner, \{ except: purpose \}\)\.has\(found\.index\)\) continue;/, "taken while the check was out: looked again");
  assert.match(slot, /if \(purpose\) freshSlotHolds\(\)\.hold\(owner, purpose, found\.index\);/);
  // a slot a reveal passed over (hidden there) waits once it's handed out
  assert.match(fnOf(app, "kusdtRevealSpendingSlot"), /const passedOver = !newly && getSpendingState\(owner\)\.hidden\.map\(Number\)\.includes\(index\);/);
});

await check("1: Receive and Generate look again after their probes", () => {
  assert.match(fnOf(app, "lowestUnusedRegularIndex"), /=== false && !reservedReceiveIndexSet\(\)\.has\(i\)\) return i;/);
  assert.match(fnOf(app, "revealNextSpendingAddress"), /if \(reservedReceiveIndexSet\(owner\)\.has\(i\)\) continue;/);
});

await check("1: Receive kUSDT holds its fresh address: the same one while free, skipped by Generate", () => {
  const storage = new Map();
  const store = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  const holds = createFreshSlotHolds();
  const owner = "kaspa:qowner";
  let max = 3;
  const wallet = createKusdtWallet({
    account: () => owner,
    network: "mainnet",
    storage: store,
    apiBase: () => "https://example.invalid",
    fetchImpl: async () => { throw new Error("offline"); },
    maxSpendingIndex: () => max,
    spendingAddressAt: (i) => `kaspa:qa${i}`,
    reservedSpendingIndices: ({ exceptReceiveHold = false } = {}) => [...reservedReceiveIndices([], null, [...holds.indices(owner, { except: exceptReceiveHold ? "kusdtReceive" : null })])],
    heldFreshReceiveIndex: () => holds.held(owner, "kusdtReceive"),
    holdFreshReceiveIndex: (i) => holds.hold(owner, "kusdtReceive", i),
    releaseFreshReceiveIndex: () => holds.release(owner, "kusdtReceive"),
  });
  holds.hold(owner, "cardBuy", 4); // the card buy's sheet shows #5
  const shown = wallet.freshReceive({ hold: true });
  assert.deepEqual(shown, { index: 5, address: "kaspa:qa5" }, "past the card buy's slot");
  assert.deepEqual(wallet.freshReceive({ hold: true }), shown, "opened again: the same one");
  assert.equal(wallet.freshReceive().index, 6, "Generate New Address skips the one Receive kUSDT shows");
  max = 5; // revealed elsewhere meanwhile: a new one
  assert.equal(wallet.freshReceive({ hold: true }).index, 6);
  wallet.releaseFreshReceive();
  assert.equal(holds.held(owner, "kusdtReceive"), null);
  assert.match(kusdtScreens, /wallet\.freshReceive\(\{ hold: true \}\)/);
  assert.match(kusdtScreens, /receiveEl\.hidden = true; releaseReceiveHold\(\);/, "Done lets it go");
  assert.match(fnOf(kusdtScreens, "closeKusdtForAccountSwitch"), /deps\.releaseFreshReceiveFor\?\.\(R\.owner\)/, "and an account switch, for the old account");
});

// MARK: 2 the swap pays the address it previewed

await check("2: the payout is the previewed address, checked before anything is revealed", () => {
  const exec = fnOf(swaps, "executeSwap");
  assert.match(exec, /const previewed = String\(toAddress \|\| ""\)\.trim\(\);\n\s+if \(!previewed\) throw new Error\(SWAP_TEXT\.payoutUnset\);/);
  assert.match(exec, /await deps\.revealNextSwapAddress\(\{ expectedAddress: previewed \}\)/);
  assert.match(exec, /if \(!revealed \|\| revealed\.toLowerCase\(\) !== previewed\.toLowerCase\(\)\) throw new Error\(SWAP_TEXT\.payoutUnset\);/);
  assert.match(exec, /if \(error\?\.message === SWAP_TEXT\.payoutUnset\) \{ freshPreview = null; refreshToAddress\(\); \}/, "the preview is worked out again");
  assert.match(swaps, /payoutUnset: "K couldn't set up the address your Kaspa lands on\. Nothing was sent\. Try again\.",/, "K's words");
  // the app's reveal: refused before the chain moves when the slot found isn't the one shown
  const reveal = app.slice(app.indexOf("revealNextSwapAddress: async ({ expectedAddress = null } = {}) => {"));
  const refuse = reveal.indexOf("throw new Error(SWAP_PAYOUT_UNSET_MESSAGE);");
  const save = reveal.indexOf("saveSpendingState({ maxIndex: top, hidden: [...hidden] }, owner);");
  assert.ok(refuse > 0 && save > refuse, "refused before the slot is revealed");
  assert.match(reveal, /for \(let n = current\.maxIndex \+ 1; n <= top; n \+= 1\) if \(n < next && reserved\.has\(n\)\) hidden\.add\(n\);/, "slots passed over that are handed out stay hidden");
  // K 5d9bb760 L4: the payout itself is handed out, hidden while it waits
  assert.match(reveal, /const top = purpose \? next - 1 : next;/);
  assert.match(reveal, /if \(purpose\) revealWaitingReceiveAddress\(next, owner\);/);
  assert.match(reveal, /if \(purpose\) freshSlotHolds\(\)\.release\(owner, purpose\);/);
  assert.match(app, /const SWAP_PAYOUT_UNSET_MESSAGE = "K couldn't set up the address your Kaspa lands on\. Nothing was sent\. Try again\.";/);
});

// MARK: 3 unknown is never kept as 0

await check("3: a failed balance read isn't remembered as 0", () => {
  const usage = fnOf(app, "spendingUsageFor");
  assert.match(usage, /catch \{ balanceRead = false; \}/);
  assert.match(usage, /if \(balanceRead\) spendingUsageCache\.set\(address, result\);/);
});

// MARK: 4 only this account's addresses

await check("4: a sale's refund is the address sold from only when it's this account's", () => {
  const addressAt = (i) => `kaspa:qa${i}`;
  const chatting = "kaspa:qchat";
  assert.equal(saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting, addressAt }), "kaspa:qa1");
  assert.equal(saleRefundAddress({ fromIsKas: true, target: { address: "KASPA:QA1", spendingIndex: 1 }, chatting, addressAt }), "KASPA:QA1", "letter case aside");
  assert.equal(saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qother", spendingIndex: 1 }, chatting, addressAt }), chatting, "another account's pick: the Chatting Address");
  assert.equal(saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting, addressAt: () => null }), chatting, "none derived: the Chatting Address");
  assert.match(swaps, /saleRefundAddress\(\{ fromIsKas: from\.ticker === "kas", target: soldFrom, chatting: startedOn, addressAt: \(index\) => deps\.spendingAddressAt\(index\) \}\)/);
});

await check("4: the card buy refuses an address that isn't this account's", () => {
  const own = fnOf(app, "isOwnRegularAddress");
  assert.match(own, /if \(spendingIndex === null \|\| spendingIndex === undefined\) return owner\.toLowerCase\(\) === wanted;/);
  assert.match(own, /return String\(deriveSpendingAddressAt\(spendingIndex\) \|\| ""\)\.toLowerCase\(\) === wanted;/);
  const card = fnOf(app, "openDebitCardBuy");
  const refuse = card.indexOf("if (!isOwnRegularAddress(address, pickedIndex, owner)) {");
  assert.ok(refuse > 0 && refuse < card.indexOf("copyTextToClipboard(address)"), "before anything is copied or opened");
  assert.match(app, /const CARD_BUY_NOT_OWN_MESSAGE = "This address isn't one of this account's addresses, so K won't buy to it\. Pick another address\.";/);
});

// MARK: 5 swaps in Portfolio

await check("5: a dollar stablecoin's swap is US dollars; another coin's goes in unpriced", () => {
  for (const t of ["kusdt", "usdt", "usdterc20", "usdttrc20", "usdc", "usdcsol", "DAI"]) assert.ok(isDollarTicker(t), t);
  for (const t of ["btc", "eth", "xrp", "kas", ""]) assert.ok(!isDollarTicker(t), t);
  const buy = portfolioPrefill({ id: "x1", fromTicker: "usdttrc20", toTicker: "kas", fromAmount: "25", toAmount: "300", createdAt: 7 });
  assert.equal(buy.fiatValue, 25);
  assert.equal(buy.fiatCurrency, "usd");
  const btc = portfolioPrefill({ id: "x2", fromTicker: "btc", toTicker: "kas", fromAmount: "0.01", toAmount: "9000", createdAt: 7 });
  assert.equal(btc.type, "buy");
  assert.equal(btc.amountKas, 9000);
  assert.equal(btc.fiatValue, 0, "0.01 BTC isn't $0.01");
  assert.equal(btc.fiatCurrency, null);
  const sell = portfolioPrefill({ id: "x3", fromTicker: "kas", toTicker: "eth", fromAmount: "100", toAmount: "0.002", createdAt: 7, provider: "changenow" });
  assert.equal(sell.type, "sell");
  assert.equal(sell.fiatCurrency, null);
  // K 5d9bb760: Add to Portfolio's details step prices it (a dollar swap's own price in dollars,
  // else the day's price, ui/swap-portfolio.js); the pending marker stays for other callers
  assert.match(swaps, /addTransactionToPortfolio\(st\.details\.portfolioId, record\);/);
  assert.match(swaps, /portfolioModule\.historicalKasPrice\?\.\(details\.timestamp\)/);
  const add = portfolio.slice(portfolio.indexOf("export function addTransactionToPortfolio("), portfolio.indexOf("export function refreshPortfolio("));
  assert.match(add, /fiatValue: pricePending \? 0 : Number\(fiatValue\) \|\| 0,/);
  assert.match(add, /fiatCurrency: \(!pricePending && portfolioFiatCurrency\(fiatCurrency\)\) \|\| currencyCode\(\),/);
  assert.match(add, /notes: importedNote\(notes, pricePending\),/);
  assert.match(add, /if \(pricePending\) startPriceBackfillIfNeeded\(\);/);
  // the one-line prompt gave way to the two steps (K 5d9bb760, tools/test-ios-5d9bb760-swap.mjs)
  assert.doesNotMatch(swaps, /function portfolioPromptText/);
});

// MARK: 9 currencies

await check("9: zero-decimal currencies are K's; Portfolio shows no -0 or +$0.00", () => {
  assert.deepEqual([...ZERO_DECIMAL_CURRENCIES].sort(), ["idr", "jpy", "krw"]);
  assert.equal(fiatDecimalsFor("vnd"), 2, "not a currency the app offers");
  const ctx = { fiatDecimalsFor, currencyCode: () => "usd", symbolFor: (c) => ({ usd: "$", jpy: "¥" }[c] || "") };
  const src = ["roundedForDisplay", "displayedFiat", "percentText", "fmtBitcoin", "fmtPrice"].map((n) => fnOf(portfolio, n)).join("\n");
  const f = new Function(...Object.keys(ctx), `${src}\nreturn { roundedForDisplay, displayedFiat, percentText, fmtBitcoin, fmtPrice };`)(...Object.values(ctx));
  assert.equal(f.percentText(-0.04), "0.0");
  assert.equal(f.percentText(-1.25), "-1.3");
  assert.equal(f.displayedFiat(-0.004), 0);
  assert.equal(f.displayedFiat(0.004), 0, "a tenth of a cent is no gain");
  assert.equal(f.displayedFiat(0.4, "jpy"), 0);
  assert.equal(f.fmtBitcoin(-1e-14), "₿0.000000000000");
  assert.equal(f.fmtBitcoin(-0.5), "-₿0.50000000");
  assert.equal(f.fmtPrice(15.234, "jpy"), "¥15.23", "two places under 100");
  assert.equal(f.fmtPrice(1523.4, "jpy"), "¥1523", "whole above");
  assert.equal(f.fmtPrice(0.0512345, "usd"), "$0.05123");
  assert.equal(f.fmtPrice(-0.000001, "usd"), "$0.00000");
  assert.match(portfolio, /const plText = amountsHidden \? MASKED_AMOUNT : plMixed \? MIXED_CURRENCY_DASH : `\$\{plShown > 0 \? "\+" : ""\}\$\{fmtFiat\(pl\.amount\)\}`;/);
  // mixed, no price, or (K f5def5c8) a price still loading: no colour
  assert.match(portfolio, /const plUnknown = mixed \|\| noPrice \|\| pending;/);
  assert.match(portfolio, /statRowHtml\("Total P&amp;L", plText, plUnknown \|\| plShown === 0 \? "" : plShown > 0 \? "gain" : "loss"\)/);
});

// MARK: 10 Cold Storage

await check("10: Stop Watching asks first when the balance couldn't be read", () => {
  assert.match(coldstorage, /const balanceUnknown = entry\.balanceSompi === null \|\| entry\.balanceSompi === undefined;\n\s+if \(balanceUnknown \|\| \(entry\.balanceSompi \|\| 0\) > 0\) \{/);
  assert.match(coldstorage, /K couldn't read this address's balance just now\. Any Kaspa on it stays on chain at this address, on your KasSigner;/);
});

// MARK: 11 CSV currency

await check("11: the CSV names its currency and each row's; an import stamps it", () => {
  const rows = [
    { id: "a", type: "buy", amountKas: 2, fiatValue: 9, fiatCurrency: "eur", timestamp: Date.UTC(2026, 0, 1), notes: null },
    { id: "b", type: "sell", amountKas: 1, fiatValue: 3, fiatCurrency: "usd", timestamp: Date.UTC(2026, 0, 2), notes: "n" },
  ];
  // each row in its own currency (K e0ecf6ec exportCsv); rows sharing one name it in the header
  const shared = parsePortfolioCsvRecords(portfolioCsvText({ name: "Main", transactions: rows.map((r) => ({ ...r, fiatCurrency: "eur" })) }, { currency: "usd" }));
  assert.equal(shared[0][3], "Price (EUR)");
  assert.equal(shared[0][5], "Total value (EUR)");
  assert.equal(shared[0][10], "Currency");
  assert.deepEqual(shared.slice(1).map((r) => [r[5], r[7], r[10]]), [["9", "EUR", "EUR"], ["3", "EUR", "EUR"]]);
  // rows in more than one: the header falls back to the app's, each row keeps its own
  const mixed = parsePortfolioCsvRecords(portfolioCsvText({ name: "Main", transactions: rows }, { currency: "gbp" }));
  assert.equal(mixed[0][5], "Total value (GBP)");
  assert.deepEqual(mixed.slice(1).map((r) => [r[5], r[7], r[10]]), [["9", "EUR", "EUR"], ["3", "USD", "USD"]]);
  // back in: each row in its own currency, a fee in the row's currency folded in
  const state = { activeId: "P", portfolios: [{ id: "P", name: "Main", createdAt: 1, updatedAt: 2, transactions: [] }] };
  const known = (c) => ["usd", "eur", "gbp"].includes(c);
  importPortfolioCsv(state, portfolioCsvText({ name: "Main", transactions: rows }, { currency: "gbp" }), { currency: "gbp", knownCurrency: known, newId: (() => { let n = 0; return () => `N${++n}`; })() });
  assert.deepEqual(state.portfolios[0].transactions.map((t) => [t.fiatValue, t.fiatCurrency, t.notes]), [[9, "eur", null], [3, "usd", "n"]], "the Currency column, not the Notes");
  // a CoinMarketCap file: the header's currency, whatever the app's
  const cmc = "Date (UTC+0:00),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes\n\"2026-02-01 00:00:00\",\"KAS\",\"buy\",\"0\",\"10\",\"5\",\"1\",\"USD\",\"\"\n";
  const s2 = { activeId: "P", portfolios: [{ id: "P", name: "Main", createdAt: 1, updatedAt: 2, transactions: [] }] };
  importPortfolioCsv(s2, cmc, { currency: "eur", knownCurrency: known, newId: () => "C1" });
  assert.deepEqual(s2.portfolios[0].transactions.map((t) => [t.fiatValue, t.fiatCurrency]), [[6, "usd"]], "fee folded: USD is the row's currency");
  assert.match(portfolio, /portfolioCsvText\(portfolio, \{ currency: currencyCode\(\) \}\)/);
  assert.match(portfolio, /currency: currencyCode\(\), knownCurrency: \(code\) => Object\.prototype\.hasOwnProperty\.call\(CURRENCY_SYMBOLS, code\),/);
});

console.log(`\n${passed} passed`);
