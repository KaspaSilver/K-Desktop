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

// the Kaspa row went back to Assets with kUSDT (K 7d3fc478): tools/test-ios-5cea3c5d.mjs checks it

assert.match(read("ui/kusdt-screens.js"), /title: "Kaspa Gift", subtitle: "A QR code or link anyone can open\. Yours again if they don't\."/);
assert.match(app, /sendKaspaSteps\?\.setTitle\(sendKaspaGift \? "Kaspa Gift" :/);
assert.match(read("ui/invite-screens.js"), /<span>Gift Kaspa<\/span>/, "Invites' Gift Kaspa stays, as K's");
ok("Send's gift choice and the gift's send steps read Kaspa Gift");

assert.match(fnSource(app, "refreshSpendingSummary"), /if \(!engine\.kaspa\) \{ retrySpendingTotalSoon\(engine\.address\); return; \}/);
const retry = fnSource(app, "retrySpendingTotalSoon");
assert.match(retry, /if \(spendingTotalRetries\.count >= 5\) return;/);
assert.match(retry, /if \(engine\.address === account && profileSpendingTotal\.get\(\) == null\) refreshSpendingSummary\(\)\.catch\(\(\) => \{\}\);/);
assert.match(fnSource(app, "refreshSpendingTotal"), /if \(profileSpendingTotal\.get\(\) == null\) retrySpendingTotalSoon\(account\.account\);/);
ok("a total asked before Kaspa's code is ready is asked again, up to 5 times");

console.log(`\nios ea45b47c: ${passed} passed`);
