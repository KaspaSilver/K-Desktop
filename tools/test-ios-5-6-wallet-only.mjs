// K 5.6 8004db51 (owner 2026-12-16): wallet-only accounts, the sign-in page's Saved Accounts screen and Advanced, and
// Import asking what kind of account. ui/account-kind.js and the app's wiring.
//   node tools/test-ios-5-6-wallet-only.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WALLET_ONLY_DOCK, isWalletOnlyAccount, setAccountKind, walletOnlyAccounts, walletOnlyTabFor, walletOnlyWords } from "../ui/account-kind.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("../ui/app.js");
const html = read("../index.html");
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };

test("the kind is kept per account, both networks' spellings, and the same words can be imported as the other kind", () => {
  const storage = memory();
  const variants = (a) => [a.toLowerCase(), a.toLowerCase().replace(/^kaspa:/, "kaspatest:")];
  setAccountKind("kaspa:qabc", "walletOnly", { storage, variants });
  assert.ok(isWalletOnlyAccount("kaspa:qabc", { storage, variants }));
  assert.ok(isWalletOnlyAccount("kaspatest:qabc", { storage }));
  assert.equal(isWalletOnlyAccount("kaspa:qother", { storage, variants }), false);
  setAccountKind("kaspa:qabc", "social", { storage, variants });
  assert.equal(walletOnlyAccounts(storage).size, 0);
});

test("its dock: Usernames, Contacts, Wallet, Notifications, Settings; no social screen, Profile is Settings", () => {
  assert.deepEqual([...WALLET_ONLY_DOCK], ["kachat-names", "address-book", "wallet", "notifications", "settings"]);
  for (const tab of ["chats", "kaposts", "hub", "chess", "apps", "kasshi", "broadcasts"]) assert.equal(walletOnlyTabFor(tab), null);
  assert.equal(walletOnlyTabFor("profile"), "settings");
  assert.equal(walletOnlyTabFor("wallet"), "wallet");
});

test("the Chatting Address reads Main Address", () => {
  assert.equal(walletOnlyWords("Send to Chatting Address"), "Send to Main Address");
  assert.equal(walletOnlyWords("Not enough KAS on your chatting address for this."), "Not enough KAS on your Main Address for this.");
  assert.equal(walletOnlyWords("Signs out of this account. Wallet and message data stay on this device."), "Signs out of this account. Its data stays on this device.");
  assert.equal(walletOnlyWords("Nothing to change"), "Nothing to change");
});

test("the app: the dock, the syncs, Posts and the top bar follow the kind", () => {
  assert.match(app, /if \(walletOnlyActive\(\)\) return \{ dock: \[\.\.\.WALLET_ONLY_DOCK\], hub: \[\] \};/);
  assert.match(app, /if \(walletOnlyActive\(\)\) tab = walletOnlyTabFor\(tab\) \|\| "wallet";/);
  assert.match(app, /if \(walletOnlyActive\(\)\) return 0; \/\/ a wallet-only account reads nothing social/);
  assert.match(app, /function postsFeatureOn\(\) \{\n[^\n]*\n\s+if \(walletOnlyActive\(\)\) return false;/);
  assert.match(app, /if \(button\.dataset\.appTab === "notifications"\) \{ openWalletNotificationsBell\(\); return; \}/);
  assert.match(app, /shown = main != null && others != null \? kasTextFromSompi\(main \+ BigInt\(others\)\) : "--";/);
  assert.match(app, /applyPendingAccountKind\(wallet\.address\);\n\s+activateWalletDataScope\(wallet\.address, \{ migrateLegacy: false \}\);/g);
  assert.equal((app.match(/applyPendingAccountKind\(wallet\.address\);/g) || []).length, 2, "create and import");
  assert.match(html, /data-app-tab="notifications" hidden/);
});

test("sign-in: Saved Accounts with a count on its own screen, Advanced asks which, Import asks the kind", () => {
  assert.match(html, /data-logged-out-saved hidden><span aria-hidden="true">👥<\/span>Saved Accounts<b class="logged-out-count" data-logged-out-saved-count><\/b>/);
  assert.match(html, /data-saved-accounts-screen hidden/);
  assert.match(html, /data-logged-out-advanced><span aria-hidden="true">⚙︎<\/span>Advanced</);
  assert.match(app, /title: "Create a Wallet-Only Account", subtitle: "Just your Kaspa and usernames\. No chats, posts or anything else social\."/);
  assert.match(app, /title: "What kind of account\?",\n\s+message: "Either way, your words open the same Kaspa\. To change it later, import them again\."/);
  assert.match(app, /tag\.textContent = "Wallet Only";/);
});

console.log(`ios 5.6 wallet only: ${passed} passed`);
