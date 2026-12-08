// The Wallet's Swap / Buy sheets size only their own Kaspa image to 30 px. A descendant `img` rule
// also blew up the kUSDT coin's small Kaspa corner badge, which then covered the USDT mark, so the
// "Buy kUSDT with Debit Card" and "Kaspa with kUSDT" rows looked like plain Kaspa.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../ui/swaps.css", import.meta.url), "utf8");
assert.match(css, /\.swap-step-sheet-icon > img, \.swap-step-sheet-icon > \.swap-coin-icon \{ width: 30px; height: 30px; \}/);
assert.doesNotMatch(css, /\.swap-step-sheet-icon img\b/, "a descendant img rule reaches the kUSDT coin's Kaspa badge");

const js = readFileSync(new URL("../ui/swaps.js", import.meta.url), "utf8");
assert.match(js, /icon === "kusdt"\s*\?\s*`<span class="kusdt-choice-icon swap-step-sheet-icon">\$\{kusdtCoinIconHtml\(30\)\}<\/span>`/);

console.log("ok: step sheet kUSDT icon");
