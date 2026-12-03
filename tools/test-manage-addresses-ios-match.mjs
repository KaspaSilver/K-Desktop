// node tools/test-manage-addresses-ios-match.mjs - Manage Addresses as K draws it (owner, 2026-11-30:
// "make sure everything here matches iPhone exactly"; K ManageAddressesView, AddressBalanceCard,
// ManagedAddressCard, ReceiveNotifyTag, QuantumProtectionTag, ContainsDomainTag):
//  1. The Total Balance is K's balance card, the list's first row: worth under it, the Chatting /
//     Spending parts under a divider, and "-- KAS" alone while unknown.
//  2. Notify on receive is in Settings > Notifications (off while Address Activity is), not here.
//  3. Amounts: cards and Total all eight decimals, grouped; the parts trimmed; an empty card "0 KAS".
//  4. The cards: the Chatting Address's accent bubbles, filled bells, the tags' tones.
//  5. The ⋮ sheet: the card's own name over the short address, icons, Hide in orange.
//  6. The +'s New Address sheet: K's words and its orange warning.
//  7. Discover's progress under the Total (no sheet); the + half-faded meanwhile, spinning only for Generate.
//  8. The empty state's icon, the first load's spinner.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { addressCardKasText, totalCardKasText, totalPartKasText, kasFromCardText } from "../ui/wallet-balance.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(repo, path), "utf8");
const app = read("ui/app.js");
const html = read("index.html");
const css = read("ui/styles.css");
const dialogs = read("ui/dialogs.js");

function fnOf(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = source.indexOf("\n}\n", start);
  return source.slice(start, end + 2);
}
function screenHtml() {
  const start = html.indexOf("data-spending-manage-screen");
  return html.slice(start, html.indexOf("data-spending-visibility-screen", start));
}

let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

test("1: the Total Balance card scrolls with the list, worth and parts under it", () => {
  const screen = screenHtml();
  const body = screen.indexOf('<div class="manage-address-body">');
  const total = screen.indexOf("data-spending-total-block");
  const list = screen.indexOf("data-spending-address-list");
  assert.ok(body >= 0 && body < total && total < list, "the card is the list's first row");
  assert.match(screen, /<span class="spending-total-label">Total Balance<\/span>\s*<strong class="spending-total-amount" data-spending-total-balance>-- KAS<\/strong>\s*<span class="spending-total-worth" data-spending-total-worth hidden><\/span>\s*<span class="spending-total-parts" data-spending-total-parts hidden>/);
  const update = fnOf(app, "updateSpendingTotalBalance");
  assert.match(update, /partsEl\.hidden = totals\.total == null;/, "unknown: \"-- KAS\" alone");
  assert.match(update, /chattingPart\.textContent = totalPartKasText\(totals\.chatting, KAS_UNIT\);/);
  assert.match(update, /spendingPart\.textContent = totalPartKasText\(totals\.spending, KAS_UNIT\);/);
  const worth = fnOf(app, "renderSpendingTotalWorth");
  assert.match(worth, /!IS_TESTNET && sompi != null/);
  assert.match(worth, /kasFiatTextNow\(Number\(sompi\) \/ 1e8, renderSpendingTotalWorth, \{ decimals: 2 \}\)/);
  // K's balance card: gradient, 22 radius, 18 padding, 34pt bold amount
  assert.match(css, /\.spending-manage-screen \.spending-total \{\n  display: flex;[^}]*padding: 18px; border-radius: 22px;/);
  assert.match(css, /\.spending-manage-screen \.spending-total \.spending-total-amount \{ font-size: 34px; font-weight: 700;/);
});

test("2: Notify on receive moved to Settings > Notifications", () => {
  assert.doesNotMatch(screenHtml(), /<strong>Notify on receive|data-pref-spending-receive|manage-address-notify/);
  const wallet = html.slice(html.indexOf('<p class="settings-group-label" hidden>Notifications</p>'), html.indexOf('<p class="settings-group-label" hidden>Chats &amp; Posts</p>'));
  assert.match(wallet, /<strong>Address Activity<\/strong>[\s\S]*<strong>Notify on receive<\/strong><small>When a spending address receives Kaspa from someone else\.<\/small>[\s\S]*data-pref-spending-receive/);
  const sync = fnOf(app, "syncSpendingReceiveToggle");
  assert.match(sync, /toggle\.checked = spendingReceiveNotifyEnabled\(\);/);
  assert.match(sync, /toggle\.disabled = \(accountShellPrefs\.addressActivityNotifications \?\? true\) === false;/);
  assert.match(app, /if \(page\?\.querySelector\("\[data-pref-spending-receive\]"\)\) syncSpendingReceiveToggle\(\);/);
  assert.match(app, /if \(key === "addressActivityNotifications"\) syncSpendingReceiveToggle\(\);/);
  assert.doesNotMatch(fnOf(app, "openSpendingManageScreen"), /data-pref-spending-receive/);
});

test("3: amounts as K writes them", () => {
  const en = { commaDecimal: false };
  // a card (K ManagedAddressCardAmount): eight decimals, grouped, exact; empty is "0 KAS"
  assert.equal(addressCardKasText(0, "KAS", en), "0 KAS");
  assert.equal(addressCardKasText("0.00000000", "KAS", en), "0 KAS");
  assert.equal(addressCardKasText(131.33962587, "KAS", en), "131.33962587 KAS");
  assert.equal(addressCardKasText("1234567.12345678", "KAS", en), "1,234,567.12345678 KAS");
  assert.equal(addressCardKasText(null, "KAS", en), "-- KAS");
  assert.equal(addressCardKasText(1234.5, "KAS", { commaDecimal: true }), "1 234,50000000 KAS");
  // the Total (K groupedExact): eight decimals, zero too
  assert.equal(totalCardKasText(0n, "KAS", en), "0.00000000 KAS");
  assert.equal(totalCardKasText(123_456_789_012n, "KAS", en), "1,234.56789012 KAS");
  assert.equal(totalCardKasText(null, "KAS", en), "-- KAS");
  // the parts (K groupedAmount): trailing zeros dropped
  assert.equal(totalPartKasText(13_133_962_587n, "KAS", en), "131.33962587 KAS");
  assert.equal(totalPartKasText(0n, "KAS", en), "0 KAS");
  assert.equal(totalPartKasText(123_450_000_000n, "KAS", en), "1,234.5 KAS");
  assert.equal(totalPartKasText(null, "KAS", en), "--");
  // the worth line reads the grouped text back
  assert.equal(kasFromCardText("1,234.50000000 KAS", en), 1234.5);
  assert.equal(kasFromCardText("1 234,50000000 KAS", { commaDecimal: true }), 1234.5);
  assert.ok(Number.isNaN(kasFromCardText("-- KAS", en)));
  assert.ok(Number.isNaN(kasFromCardText("…", en)));
  assert.match(fnOf(app, "addressCardWorthHtml"), /const kas = kasFromCardText\(kasText\);/);
});

test("4: the cards' name accessory, bells and tags", () => {
  // the quantum tag on its own line under the name, above the balance (K ad71d70b)
  assert.match(fnOf(app, "chattingAddressRowHtml"), /<strong class="address-card-name">Chatting Address<\/strong>\$\{CHATTING_CARD_BUBBLES_SVG\}\n/);
  assert.match(fnOf(app, "chattingAddressRowHtml"), /<\/span>\n\s+<span class="quantum-tag plain">Not Quantum Protected<\/span>\n\s+<span class="address-card-amount" data-chatting-row-balance>/);
  const bell = fnOf(app, "receiveNotifyTagHtml");
  assert.match(bell, /const icon = on \? bell : `\$\{bell\}<path class="receive-notify-slash"/);
  assert.match(bell, /\$\{on \? "Notifies" : "Silent"\}/);
  assert.match(css, /\.receive-notify-tag svg \{ fill: currentColor; stroke: none; \}/);
  // each tone over itself at 15%
  assert.match(css, /\.address-card \.quantum-tag\.plain \{ color: var\(--muted\); background: color-mix\(in srgb, var\(--muted\) 15%, transparent\); \}/);
  assert.match(css, /\.address-card \.spending-address-domain-tag \{[^}]*color: var\(--kaspa\); background: color-mix\(in srgb, var\(--kaspa\) 15%, transparent\); \}/);
  assert.match(css, /\.address-card-usage\.used \{ color: var\(--ios-orange\); \}/);
  assert.match(css, /\.address-card-usage\.unused \{ color: var\(--ios-green, #34c759\); \}/);
  // the tag is never beside the name any more, so nothing shrinks or wraps it (K ad71d70b)
  assert.doesNotMatch(css, /\.address-card-head \.quantum-tag/);
  assert.doesNotMatch(css, /tag-wraps/);
  assert.doesNotMatch(app, /fitAddressCardTags/);
  assert.match(css, /\.address-card-body > \.quantum-tag \{ max-width: 100%;/);
  // Copy, Send, Receive, Rename (no Rename on the Chatting Address); Tap to View History
  const row = fnOf(app, "spendingRowHtml");
  assert.ok(row.indexOf('title: "Copy"') < row.indexOf('title: "Send"') && row.indexOf('title: "Send"') < row.indexOf('title: "Receive"') && row.indexOf('title: "Receive"') < row.indexOf('title: "Rename"'));
  assert.match(row, /Tap to View History/);
  assert.doesNotMatch(fnOf(app, "chattingAddressRowHtml"), /title: "Rename"/);
});

test("5: a card's ⋮ sheet", () => {
  assert.match(app, /const choice = await chooseDialog\(\{ title: spendingLabelFor\(state, index\), messageHtml: address \? `<span class="manage-address-sheet-address">\$\{escapeHtml\(spendingShortAddress\(address\)\)\}<\/span>` : "", options \}\);/);
  assert.match(app, /\{ id: "hide", title: "Hide Address", subtitle: "Removes it from this list\. Re-enable it in Address Visibility\.", leadingHtml: manageAddressSheetIcon\("eyeSlash"\), className: "cold-action-row-warn manage-address-hide-row" \}/);
  assert.match(fnOf(app, "receiveSwitchOption"), /leadingHtml: manageAddressSheetIcon\(on \? "bellSlash" : "bell"\)/);
  assert.match(css, /\.cold-action-row-warn\.manage-address-hide-row \.cold-action-copy small \{ color: var\(--muted\); font-weight: 400; \}/);
});

test("6: New Address, K's words and warning", () => {
  const sheet = fnOf(app, "openSpendingActionsSheet");
  assert.match(sheet, /title: "New Address"/);
  assert.match(sheet, /"Works with everything: Kaspa and kUSDT\."/);
  assert.match(sheet, /"Keeps its key hidden until it spends\. Kaspa only\."/);
  assert.match(sheet, /kUSDT can\\'t be sent to or received on a quantum-protected address\./);
  assert.doesNotMatch(sheet, /Address Actions|Close and Keep Scanning/);
  assert.match(dialogs, /footer = "", footerHtml = "" \} = \{\}\) \{/);
});

test("7: Discover's progress under the Total, the + faded meanwhile", () => {
  const screen = screenHtml();
  assert.ok(screen.indexOf("data-spending-discover-status") > screen.indexOf("data-spending-total-block"));
  assert.ok(screen.indexOf("data-spending-discover-status") < screen.indexOf("data-spending-address-list"));
  const status = fnOf(app, "renderSpendingDiscoverStatus");
  assert.match(status, /checking\.textContent = `Checking address #\$\{progress\.checkingIndex\}`;/);
  assert.match(status, /found\.textContent = spendingDiscoveryFoundText\(progress\.foundCount\);/);
  const pill = fnOf(app, "updateSpendingActionsPill");
  assert.match(pill, /spendingActionsToggle\.innerHTML = spendingGenerateBusy \?/);
  assert.match(pill, /classList\.toggle\("discovering", Boolean\(spendingDiscovering\)\)/);
  assert.match(css, /\.spending-actions-fab\.discovering \{ opacity: \.5; \}/);
  assert.match(app, /\/\/ what it found, in a toast \(K discoverAddresses\)\n  showCopyToast\(summary\);/);
});

test("8: the empty state and the first load", () => {
  const list = fnOf(app, "renderSpendingList");
  assert.match(list, /<div class="no-results-card spending-address-empty-state"><svg[^']*<\/svg><strong>No Spending Addresses<\/strong><span>Generate one below to start sending payments from a separate address than the one you chat from\.<\/span><\/div>/);
  assert.match(list, /const nothingCached = items\.length && items\.every\(\(it\) => balCache\[it\.address\]\?\.kas == null\);/);
  assert.match(list, /<div class="spending-address-loading"><span class="sk-spinner" aria-hidden="true"><\/span><\/div>/);
});

test("the stylesheet's version was bumped", () => {
  assert.match(html, /ui\/styles\.css\?v=(\d+)/);
  assert.ok(Number(html.match(/ui\/styles\.css\?v=(\d+)/)[1]) >= 468);
});

console.log(`manage addresses ios match: ${passed} passed`);
