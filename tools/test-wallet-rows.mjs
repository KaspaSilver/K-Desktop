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

test("the price, Assets, then four squares two across, and Transact last (K a512e744)", () => {
  // Buy/Sell History is the clock at the top left since K 63daa3ed, first in the title row
  assert.ok(wallet.indexOf("data-wallet-swap-history") > 0 && wallet.indexOf("data-wallet-swap-history") < wallet.indexOf("data-wallet-price>"));
  const order = ["data-wallet-price>", "data-wallet-assets>", "data-backup-hygiene-card", 'data-wallet-open="portfolio"', 'data-wallet-open="cold-storage"',
    "data-open-domains-screen", 'data-wallet-open="covenants"', "data-wallet-transact"].map((marker) => wallet.indexOf(marker));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), String(order));
  // Kaspa Gifts left Wallet (K cbf88b2d); Covenants is a square again in Buy/Sell History's place (K 63daa3ed)
  assert.deepEqual([...wallet.matchAll(/<span class="wallet-square-name">([^<]+)<\/span>/g)].map((m) => m[1]), ["Portfolio", "Cold Storage", "Your Usernames", "Covenants"]);
  assert.match(wallet, /data-wallet-covenants-held/);
  assert.doesNotMatch(wallet, /data-wallet-gifts/);
  // Claim Testnet Kaspa is in Transact on testnet, no card (K 5.6)
  assert.doesNotMatch(wallet, /data-testnet-faucet/);
  assert.match(app, /\.\.\.testnetFaucet\.menuItems\(\)/);
  assert.match(app, /https:\/\/faucet-tn10\.kaspa\.stream/);
  assert.doesNotMatch(wallet, /data-wallet-sell|Swap Stablecoins|data-open-chatting-address|profile-recovery-row|wallet-balance-row"/);
});

test("Assets lists Kaspa, opening Manage Addresses, and kUSDT; no Manage Addresses tile", () => {
  const assets = html.slice(html.indexOf("data-wallet-assets-screen"), html.indexOf("data-domains-screen hidden"));
  assert.match(assets, /<button class="wallet-balance-row" type="button" data-wallet-kaspa-card aria-label="Kaspa balance, open Manage Addresses">/);
  assert.ok(assets.indexOf("data-kusdt-card") > assets.indexOf("data-wallet-kaspa-card"));
  assert.doesNotMatch(wallet + app, /data-open-spending-manage/);
  assert.match(read("ui", "kusdt-screens.js"), /\[data-wallet-kaspa-card\]"\)\?\.addEventListener\("click"/);
});

test("Your Usernames' count is read on Wallet, without the old Profile screen's rows", () => {
  const start = app.indexOf("function refreshOwnProfileSummary(");
  const body = app.slice(start, app.indexOf("\n}\n", start));
  assert.match(body, /if \(!engine\.address\) return;/);
  assert.match(body, /refreshKachatOwnedCount\(\);/);
  assert.match(app, /if \(screenTab === "profile" \|\| screenTab === "wallet"\) refreshOwnProfileSummary\(\);/);
});

console.log(`${passed}/3 passed`);
