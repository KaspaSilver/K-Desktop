// K ea45b47c: Wallet's Kaspa row fits a long balance (the KAS amount on a line of its own, what it's worth beside
// "Kaspa", "Tap to Manage Addresses" under it), and Send's gift choice and the gift's send screen read "Kaspa Gift".
// Also: K opened on the Wallet tab asks for the total before Kaspa's code is ready; it's asked again shortly instead of
// reading "--" until Wallet is shown again.
//
//   node tools/test-ios-ea45b47c.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const html = read("index.html"), css = read("ui/wallet-home.css"), app = read("ui/app.js");
let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

// the row: Kaspa with its worth, then the amount alone, then the hint
const row = html.slice(html.indexOf('<button class="wallet-assets-row"'), html.indexOf("</button>", html.indexOf('<button class="wallet-assets-row"')));
assert.match(row, /<span class="wallet-assets-top"><span class="wallet-assets-name">Kaspa<\/span><span class="wallet-assets-worth" data-wallet-fiat hidden><\/span><\/span>\s*<span class="wallet-assets-amount" data-wallet-total>--<\/span>\s*<small class="wallet-assets-hint">Tap to Manage Addresses<\/small>/);
assert.ok(!row.includes("wallet-assets-figures"), "no right-hand column any more");
assert.match(css, /\.wallet-assets-copy \{ display: flex; flex: 1 1 auto;/, "the copy takes the card's width");
assert.match(css, /\.wallet-assets-top \{ display: flex; align-items: baseline; justify-content: space-between;/);
assert.match(css, /\.wallet-assets-amount \{ max-width: 100%; font-size: 20px;/);
ok("the Kaspa row: Kaspa and its worth, the amount on its own line, the hint under it");

assert.match(read("ui/send-choice.js"), /title: "Kaspa Gift", subtitle: "A QR code or link anyone can open\. Yours again if they don't\."/);
assert.match(app, /sendKaspaSteps\?\.setTitle\(sendKaspaGift \? "Kaspa Gift" :/);
assert.match(read("ui/gift-screens.js"), /title: "Kaspa Gift", back: "close", continueTitle: "Continue",/);
assert.match(read("ui/invite-screens.js"), /<span>Gift Kaspa<\/span>/, "Invites' Gift Kaspa stays, as K's");
ok("Send's gift choice and the gift's send steps read Kaspa Gift");

assert.match(fnSource(app, "refreshSpendingSummary"), /if \(!engine\.kaspa\) \{ retrySpendingTotalSoon\(engine\.address\); return; \}/);
const retry = fnSource(app, "retrySpendingTotalSoon");
assert.match(retry, /if \(spendingTotalRetries\.count >= 5\) return;/);
assert.match(retry, /if \(engine\.address === account && profileSpendingTotal\.get\(\) == null\) refreshSpendingSummary\(\)\.catch\(\(\) => \{\}\);/);
assert.match(fnSource(app, "refreshSpendingTotal"), /if \(profileSpendingTotal\.get\(\) == null\) retrySpendingTotalSoon\(account\.account\);/);
ok("a total asked before Kaspa's code is ready is asked again, up to 5 times");

console.log(`\nios ea45b47c: ${passed} passed`);
