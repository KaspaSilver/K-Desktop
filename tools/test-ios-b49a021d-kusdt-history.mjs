// node tools/test-ios-b49a021d-kusdt-history.mjs - K b49a021d: kUSDT swaps went into Buy/Sell History
// with the ChangeNOW ones, marked Trestly, with their own details (the address, the transaction,
// View in Explorer, Add to Portfolio); Refresh Status asks the network, never ChangeNOW. Trestly closed
// (K cf8b57dd): no new ones are made, and the past ones still read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const swaps = read("ui/swaps.js");
const quote = read("ui/swap-quote.js");

let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }

// swap-quote.js is plain: load it with its one browser import stubbed
const src = quote.replace(/^import[^;]+;$/gm, "");
const mod = await import(`data:text/javascript,${encodeURIComponent(src)}`).catch(() => null);

await test("a past Trestly entry still reads: kUSDT as people write it, its portfolio note", () => {
  assert.ok(mod, "swap-quote.js loads");
  assert.equal(mod.kusdtSwapHistoryEntry, undefined, "no new kUSDT swaps (K cf8b57dd)");
  // as K b49a021d stored them: the txid its id, both addresses the one it traded from
  const entry = { id: "ab".repeat(32), fromTicker: "kas", fromNetwork: "kaspa", toTicker: "kusdt", toNetwork: "kaspa", fromAmount: "100", toAmount: "2.61", payinAddress: "kaspa:qx", payoutAddress: "kaspa:qx", status: "finished", createdAt: 5, kasSendTxId: "ab".repeat(32), addedToPortfolio: false, provider: "trestly" };
  assert.equal(`${mod.swapAmountText(entry.fromAmount)} ${mod.displayTicker(entry.fromTicker)} → ${mod.swapAmountText(entry.toAmount)} ${mod.displayTicker(entry.toTicker)}`, "100 KAS → 2.61 kUSDT");
  assert.equal(mod.displayTicker("kusdt"), "kUSDT");
  assert.equal(mod.displayTicker("usdc"), "USDC");
  assert.equal(mod.portfolioPrefill(entry).notes, `kUSDT swap (Trestly) ${"ab".repeat(32)}`);
  assert.equal(mod.portfolioPrefill(entry).type, "sell", "KAS went out");
  assert.equal(mod.portfolioPrefill({ ...entry, provider: undefined }).notes, `ChangeNOW swap ${"ab".repeat(32)}`);
});
await test("no kUSDT trade is made or recorded any more", () => {
  assert.doesNotMatch(swaps, /recordKusdtSwap|executeKusdtSwap|kusdt-trade/);
});
await test("its row says Trestly, ChangeNOW's say ChangeNOW", () => {
  assert.match(swaps, /function providerName\(swap\) \{ return swap\.provider === "trestly" \? "Trestly" : "ChangeNOW"; \}/);
  assert.match(swaps, /<small>\$\{esc\(dateText\(swap\.createdAt\)\)\} · \$\{esc\(providerName\(swap\)\)\}<\/small>/);
});
await test("its details: Swapped Through, the address, status, the transaction, Refresh Status and View in Explorer", () => {
  assert.match(swaps, /if \(swap\.provider === "trestly"\) \{\n\s+const txUrl = deps\.explorerTxUrl\?\.\(swap\.id\) \|\| "";/);
  assert.match(swaps, /Trestly's kUSDT pool on Kaspa/);
  assert.match(swaps, /<p class="swap-details-label">Transaction ID<\/p>/);
  assert.match(swaps, />View in Explorer<\/a>/);
});
await test("Refresh Status asks the network, never ChangeNOW", () => {
  assert.match(swaps, /const trestly = history\.find\(\(s\) => s\.id === id && s\.provider === "trestly"\);\n\s+if \(trestly\) \{\n\s+const accepted = await transactionAccepted\(id\);/);
  assert.match(swaps, /\/transactions\/\$\{encodeURIComponent\(txId\)\}\?inputs=false/);
  assert.match(swaps, /"Couldn't reach the network - try again"/);
});
console.log(`ios b49a021d kusdt history: ${passed} passed`);
