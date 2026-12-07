// K iOS 4ada9c85 ("show full coin names"), on Desktop: the order's title and coin chip show the
// coin's whole name, on two lines (chip radius 18px). (Its Buy Kaspa with kUSDT part went with
// Trestly, K cf8b57dd.) ui/swaps.js and ui/swaps.css read as text; nothing here reaches a network.
// Run from the repo root:
//
//   node tools/test-ios-4ada9c85.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const read = (...p) => readFileSync(join(repo, ...p), "utf8");

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; } catch (error) { console.error(`FAIL ${name}`); throw error; }
};
const swaps = read("ui", "swaps.js");
const css = read("ui", "swaps.css");

// ---------------------------------------------------------------------------
// The coin's whole name
// ---------------------------------------------------------------------------
test("the order's title: whole name, two lines", () => {
  // the Wallet's Swap titles its order Swap (K 5d9bb760); Buy Kaspa with Crypto names the coin
  assert.match(swaps, /case "form":\n\s+if \(swapMode\) return WALLET_SWAP_TEXT\.title;\n\s+return kasIsSendSide \? `Sell Kaspa for \$\{otherCoin\.displayName\}` : `Buy Kaspa with \$\{otherCoin\.displayName\}`;/);
  assert.match(swaps, /class="kaposts-title\$\{isOrderStep\(step\) \? " swap-form-title" : ""\}"/);
  const rule = css.slice(css.indexOf(".swap-flow-header .kaposts-title.swap-form-title {"));
  assert.match(rule.slice(0, 300), /white-space: normal;/);
  assert.match(rule.slice(0, 300), /-webkit-line-clamp: 2;/);
});
test("the coin chip: whole name, wraps, rounded rectangle, the amount gives way first", () => {
  const badge = css.slice(css.indexOf(".swap-coin-badge {"), css.indexOf(".swap-coin-badge.pickable"));
  assert.match(badge, /border-radius: 18px;/);
  assert.doesNotMatch(badge, /white-space: nowrap/);
  assert.doesNotMatch(badge, /max-width/);
  assert.doesNotMatch(badge, /text-overflow: ellipsis/);
  assert.doesNotMatch(css, /\.swap-coin-badge \{ font-size: 14px; max-width/);
  assert.match(css, /\.swap-amount-input \{\n\s+flex: 1; min-width: 90px;/);
  assert.match(swaps, /<span class="swap-coin-badge">\$\{coinIcon\(coin\)\}<span>\$\{esc\(coin\.displayName\)\}<\/span><\/span>/);
});

console.log(`test-ios-4ada9c85: ${passed} passed`);
