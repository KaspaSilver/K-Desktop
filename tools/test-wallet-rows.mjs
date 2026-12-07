// Wallet's layout (K a512e744 WalletView, owner 2026-12-02): the price card, one Assets row, four squares and
// Transact. Your Usernames' count is read again since the old Profile screen went.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(here, "..", ...p), "utf8");
const html = read("index.html");
const app = read("ui", "app.js");
const css = read("ui", "styles.css");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

const walletStart = html.indexOf('data-app-tab-screen="wallet"');
const wallet = html.slice(walletStart, html.indexOf("</section>", walletStart));

test("the price, the Kaspa row, then four squares two across, and Transact last (K a512e744, cf8b57dd)", () => {
  const order = ["data-wallet-price>", "data-wallet-assets aria-label", "data-backup-hygiene-card", "data-testnet-faucet", 'data-wallet-open="portfolio"', 'data-wallet-open="cold-storage"',
    "data-open-domains-screen", "data-wallet-swap-history", "data-wallet-transact"].map((marker) => wallet.indexOf(marker));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order));
  // Kaspa Gifts left Wallet for Profile's Referral Link (K cbf88b2d)
  assert.deepEqual([...wallet.matchAll(/<span class="wallet-square-name">([^<]+)<\/span>/g)].map((m) => m[1]), ["Portfolio", "Cold Storage", "Your Usernames", "Buy/Sell History", "Covenants"]);
  // a fifth only once it's offered (ui/offered.js)
  assert.match(wallet, /data-wallet-covenants hidden/);
  assert.doesNotMatch(wallet, /data-wallet-gifts/);
  assert.doesNotMatch(wallet, /data-wallet-sell|Swap Stablecoins|data-open-chatting-address|profile-recovery-row|wallet-balance-row"/);
});

test("the Kaspa row opens Manage Addresses (no Assets screen since K cf8b57dd); no Manage Addresses tile", () => {
  assert.match(html, /<button class="wallet-assets-row" type="button" data-wallet-assets aria-label="Kaspa balance, open Manage Addresses">/);
  assert.ok(!html.includes("data-wallet-assets-screen") && !html.includes("data-kusdt-card"));
  assert.doesNotMatch(wallet + app, /data-open-spending-manage/);
  assert.match(app, /document\.querySelector\("\[data-wallet-assets\]"\)\?\.addEventListener\("click", \(\) => \{ if \(engine\.address\) openSpendingManageScreen\(\); \}\);/);
});

test("Your Usernames' count is read on Wallet, without the old Profile screen's rows", () => {
  const start = app.indexOf("function refreshOwnProfileSummary(");
  const body = app.slice(start, app.indexOf("\n}\n", start));
  assert.match(body, /if \(!engine\.address\) return;/);
  assert.match(body, /refreshKachatOwnedCount\(\);/);
  assert.match(app, /if \(screenTab === "profile" \|\| screenTab === "wallet"\) refreshOwnProfileSummary\(\);/);
});

console.log(`${passed}/3 passed`);
