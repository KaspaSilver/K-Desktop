// K iOS 09c9e601, the wallet part: the Wallet tab's balance list, Receive's Chatting / Fresh choice,
// the top bar's Tap To Fund Your Chatting Address (audit 2026-11-28 H1), fresh receive addresses
// waiting off Manage Addresses until paid (M4, L1, L14), Hide All clearing empty kUSDT addresses,
// the in-memory used-address cache (M11) and the pickers' 20 s list (L12).
//   node tools/test-ios-09c9e601-wallet.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  revealReceivePatch, releaseFundedWaiting, showsFundButton, readWaitingSet, writeWaitingSet,
  RECEIVE_SWITCHER, FUND_RECEIVE_OPTION, FUND_BUTTON_TEXT, RECEIVE_WAITING_KEY,
} from "../ui/receive-waiting.js";
import { createCoalescedJsonCache, createRecentList } from "../ui/coalesced-json-cache.js";
import { QUANTUM_INDEX_BASE } from "../engine/quantum.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");
const app = read("ui", "app.js");
const html = read("index.html");
const css = read("ui", "styles.css");
const kusdtScreens = read("ui", "kusdt-screens.js");
const kusdtWallet = read("ui", "kusdt-wallet.js");

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map, writes: 0,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { this.writes += 1; map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}
const state = (patch = {}) => ({ activeIndex: 0, maxIndex: 3, qMaxIndex: -1, hidden: [], labels: {}, qSpent: [], ...patch });

// MARK: - The waiting receive address (M4, L1)

test("a slot newly revealed for Receive is hidden as waiting, the slots between too", () => {
  const { patch, waiting } = revealReceivePatch(state(), 6, { shown: false });
  assert.equal(waiting, true);
  assert.equal(patch.maxIndex, 6);
  assert.deepEqual(new Set(patch.hidden), new Set([4, 5, 6]));
});

test("L1: an address already shown (by hand) is never hidden again", () => {
  const { patch, waiting } = revealReceivePatch(state({ maxIndex: 8, hidden: [7] }), 5, { shown: false });
  assert.equal(waiting, false);
  assert.deepEqual(patch, {}, "nothing written");
});

test("an address already hidden stays hidden and waits (K: newlyRevealed || wasHidden)", () => {
  const { patch, waiting } = revealReceivePatch(state({ maxIndex: 8, hidden: [5] }), 5, { shown: false });
  assert.equal(waiting, true);
  assert.deepEqual(patch, {}, "already hidden: no write");
});

test("shown: true (Generate, Discover) shows the slot itself", () => {
  const fresh = revealReceivePatch(state(), 5, { shown: true });
  assert.equal(fresh.waiting, false);
  assert.deepEqual(fresh.patch, { maxIndex: 5, hidden: [4] });
  const hidden = revealReceivePatch(state({ maxIndex: 8, hidden: [5, 6] }), 5, { shown: true });
  assert.deepEqual(hidden.patch, { hidden: [6] });
});

test("a quantum slot raises only the quantum chain", () => {
  const { patch, waiting } = revealReceivePatch(state({ qMaxIndex: 0 }), QUANTUM_INDEX_BASE + 2, { shown: false });
  assert.equal(waiting, true);
  assert.equal(patch.qMaxIndex, 2);
  assert.equal(patch.maxIndex, undefined);
  assert.deepEqual(new Set(patch.hidden), new Set([QUANTUM_INDEX_BASE + 1, QUANTUM_INDEX_BASE + 2]));
});

test("a waiting address holding Kaspa comes back; unknown or empty ones stay", () => {
  const kas = new Map([[4, 0], [5, 1.5], [6, null]]);
  const out = releaseFundedWaiting(new Set([4, 5, 6]), [2, 4, 5, 6], (i) => kas.get(i));
  assert.deepEqual(out.released, [5]);
  assert.deepEqual([...out.waiting].sort(), [4, 6]);
  assert.deepEqual(out.hidden.sort(), [2, 4, 6]);
  const none = releaseFundedWaiting(new Set([4]), [4], () => 0);
  assert.deepEqual(none.released, []);
});

test("the waiting set is stored sorted per key and removed once empty", () => {
  const storage = memoryStorage();
  writeWaitingSet(storage, "k", new Set([9, 3]));
  assert.equal(storage.getItem("k"), "[3,9]");
  assert.deepEqual([...readWaitingSet(storage, "k")], [3, 9]);
  writeWaitingSet(storage, "k", new Set());
  assert.equal(storage.getItem("k"), null);
  assert.deepEqual([...readWaitingSet(memoryStorage({ k: "junk" }), "k")], []);
  assert.equal(RECEIVE_WAITING_KEY, "kachat-receive-waiting-v1");
});

test("app.js: Receive hides only what it newly revealed, Hide All and by-hand toggles forget the waiting set", () => {
  const fresh = app.slice(app.indexOf("async function freshReceiveAddress("), app.indexOf("async function lowestUnusedRegularIndex("));
  assert.match(fresh, /revealWaitingReceiveAddress\(index, owner\)/);
  assert.doesNotMatch(fresh, /hidden\.filter\(\(i\) => i !== index\)/, "no longer shows a hidden one (iOS 245a5d2 showIfHidden replaced)");
  assert.match(app, /revealReceivePatch\(getSpendingState\(owner\), index, \{ shown: false \}\)/);
  assert.match(app, /forgetWaitingReceive\(index\); \/\/ hidden by hand/);
  assert.match(app, /\/\/ hidden or shown by hand: no longer one waiting for its first payment \(K 09c9e601\)\n  forgetWaitingReceive\(index\);/);
  const hideAll = app.slice(app.indexOf('spendingVisHideAllBtn?.addEventListener("click"'), app.indexOf("spendingVisibilityDoneBtn?.addEventListener"));
  assert.match(hideAll, /setWaitingReceiveIndices\(new Set\(\)\)/, "L14");
  // released once funded, on Manage Addresses and in the pickers
  assert.match(app, /const released = new Set\(releaseFundedWaitingReceive\(/);
  assert.match(app, /for \(const index of releaseFundedWaitingReceive\(/);
});

test("app.js / kusdt-screens.js: kUSDT Receive and the card buy's Fresh Address wait too (M4: only a slot newly revealed)", () => {
  assert.match(kusdtScreens, /deps\.revealSpendingSlot\?\.\(R\.fresh\.index, R\.owner, \{ waiting: true \}\)/);
  assert.match(app, /if \(choice === "fresh"\) kusdtRevealSpendingSlot\(freshIndex, owner, \{ waiting: true \}\);/);
  const slot = app.slice(app.indexOf("function kusdtRevealSpendingSlot("), app.indexOf("async function kusdtTransactionInputs("));
  assert.match(slot, /const newly = index > getSpendingState\(owner\)\.maxIndex;/);
  // and a fresh slot another reveal passed over (kept hidden there) waits too (K e0ecf6ec)
  assert.match(slot, /if \(\(newly \|\| passedOver\) && !holdsKusdt\) revealWaitingReceiveAddress\(index, owner\);/);
  // Generate New Address stays shown: generateFresh reveals without { waiting }
  assert.match(kusdtWallet, /await deps\.revealSpendingSlot\?\.\(fresh\.index, owner\);/);
});

// MARK: - Hide All and Manage kUSDT (owner 2026-11-28)

test("Hide All takes every empty address off Manage kUSDT's list first", () => {
  const hideAll = app.slice(app.indexOf('spendingVisHideAllBtn?.addEventListener("click"'), app.indexOf("spendingVisibilityDoneBtn?.addEventListener"));
  assert.ok(hideAll.indexOf("kusdtWallet?.clearShownEmpty?.()") < hideAll.indexOf("hideAllKeepingListed("), "cleared before the listed set is read");
  // not while the holdings aren't known (audit 2026-11-29 wallet 6)
  assert.match(kusdtWallet, /function clearShownEmpty\(\) \{\n    const owner = current\(\);\n    if \(!owner \|\| holdings == null\) return false;\n    if \(!shownIndices\(owner\)\.length\) return true;\n    writeList\(keys\(owner\)\.shown, \[\]\);/);
  assert.match(kusdtWallet, /hideAll, clearShownEmpty, hiddenCount,/);
});

// MARK: - The fund button (H1)

test("the fund button shows only at a balance known to be exactly 0, or while its flow is open", () => {
  assert.equal(showsFundButton("0"), true);
  assert.equal(showsFundButton("0.00000000"), true);
  assert.equal(showsFundButton(0), true);
  assert.equal(showsFundButton("--"), false, "never while loading");
  assert.equal(showsFundButton(""), false);
  assert.equal(showsFundButton(null), false);
  assert.equal(showsFundButton("0.00000001"), false);
  assert.equal(showsFundButton("1.5"), false);
  assert.equal(showsFundButton("1.5", true), true, "H1: Kaspa arriving keeps the button while its flow is open");
  assert.equal(FUND_BUTTON_TEXT, "Tap To Fund Your Chatting Address");
});

test("app.js: the top bar swaps in the button; Buy Kaspa offers Receive Kaspa; the flow keeps it (H1)", () => {
  const render = app.slice(app.indexOf("function renderToolbarBalance("), app.indexOf('document.addEventListener("kachat:portfolio-amounts-hidden"'));
  assert.match(render, /showsFundButton\(currentBalanceKas, fundFlowOpen\(\)\)/);
  assert.match(render, /toolbarBalance\.classList\.toggle\("toolbar-fund", fund\)/);
  assert.match(app, /if \(toolbarBalance\.classList\.contains\("toolbar-fund"\)\) \{ openFundChattingAddress\(\); return; \}/);
  assert.match(app, /choice = await openBuyKaspa\(\{ toChatting: true, offersReceive: true \}\)/);
  assert.match(app, /offersReceive \? FUND_RECEIVE_OPTION : null/);
  assert.match(app, /else if \(choice === "receive"\) openChattingAddressScreen\(\);/);
  const open = app.slice(app.indexOf("function fundFlowOpen("), app.indexOf("async function openFundChattingAddress("));
  assert.match(open, /screen === "sheet"/);
  assert.match(open, /screen === "receive" && chattingAddressScreen && !chattingAddressScreen\.hidden/);
  assert.match(open, /screen === "swaps" && toolbarBalanceScreen === "swaps"/);
  assert.deepEqual({ ...FUND_RECEIVE_OPTION }, { id: "receive", title: "Receive Kaspa", subtitle: "Show your Chatting Address's QR code to be paid, or copy the address." });
  assert.match(css, /\.toolbar-balance\.toolbar-fund \{/);
});

// MARK: - The Wallet tab (balance list, Receive)

// K 5d9bb760 replaced the half sheet with the QR at once (tools/test-ios-5d9bb760-receive.mjs).
test("Receive offers Fresh Address and Chatting Address, in K's words", () => {
  assert.equal(RECEIVE_SWITCHER.title, "Receive");
  assert.deepEqual(RECEIVE_SWITCHER.pages.map((o) => ({ ...o })), [
    { id: "fresh", title: "Fresh Address" },
    { id: "chatting", title: "Chatting Address" },
  ]);
  assert.match(app, /document\.querySelector\("\[data-wallet-receive\]"\)\?\.addEventListener\("click", \(\) => \{ openWalletReceive\(\); \}\);/);
  const receive = app.slice(app.indexOf("function showWalletReceivePage("), app.indexOf('document.querySelector("[data-receive-switcher-pills]")'));
  assert.match(receive, /if \(page === "fresh"\) \{ openReceiveKaspaScreen\(\{ switcher: "fresh" \}\); return; \}/);
  assert.match(receive, /openChattingAddressScreen\(\{ title: RECEIVE_SWITCHER\.title, switcher: "chatting",/);
});

test("index.html: a balance list (Kaspa, kUSDT), no pager or pills, no Chatting Address row", () => {
  const start = html.indexOf('data-app-tab-screen="wallet"');
  const wallet = html.slice(start, html.indexOf("</section>", start));
  assert.match(wallet, /<div class="wallet-balance-list" data-wallet-balance-list>/);
  const kaspa = wallet.indexOf("data-wallet-kaspa-card");
  const kusdt = wallet.indexOf("data-kusdt-card ");
  assert.ok(kaspa > 0 && kusdt > kaspa, "Kaspa, then kUSDT");
  for (const marker of ["data-wallet-kaspa-icon", "data-wallet-total", "data-wallet-fiat", "data-kusdt-card-icon", "data-kusdt-card-amount", "data-kusdt-card-dollars"]) {
    assert.ok(wallet.includes(marker), marker);
  }
  for (const gone of ["data-wallet-card-pager", "data-wallet-card-pill", "data-wallet-chatting", "data-wallet-spending", "Tap to Manage", "Held On", "data-open-chatting-address"]) {
    assert.ok(!wallet.includes(gone), gone);
  }
  // K's order: list, actions (Send, Receive, Swap, Buy: K 5d9bb760), Backup Hygiene, Request Payment, Your Usernames, Buy/Sell History
  const order = ["data-wallet-balance-list", "data-wallet-send", "data-wallet-receive", "data-wallet-swap>", "data-wallet-buy",
    "data-backup-hygiene-card", "data-wallet-request", "data-open-domains-screen", "data-wallet-swap-history"].map((m) => wallet.indexOf(m));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order.every((i) => i > 0));
  assert.match(css, /\.wallet-balance-row \{/);
  assert.doesNotMatch(css, /\.wallet-card-pager|\.wallet-card-pill|\.kusdt-balance-card/);
});

test("kusdt-screens.js: the rows open Manage Addresses / Manage kUSDT; no pager left", () => {
  assert.match(kusdtScreens, /document\.querySelector\("\[data-wallet-kaspa-card\]"\)\?\.addEventListener\("click", \(\) => deps\.openManageAddresses\?\.\(\)\);/);
  assert.match(kusdtScreens, /document\.querySelector\("\[data-kusdt-card\]"\)\?\.addEventListener\("click", \(\) => openManageKusdt\(\)\);/);
  assert.doesNotMatch(kusdtScreens, /setWalletPage|data-wallet-card-pill|heldOnText/);
});

test("Manage Addresses' Total Balance has the Chatting / Spending breakdown", () => {
  // (its worth line between them since 2026-11-30, K KaspaAddressBalanceCard)
  assert.match(html, /<strong class="spending-total-amount" data-spending-total-balance>-- KAS<\/strong>[\s\S]{0,400}<span>Chatting<\/span><strong data-spending-total-chatting>--<\/strong>[\s\S]{0,200}<span>Spending<\/span><strong data-spending-total-spending>--<\/strong>/);
  const body = app.slice(app.indexOf("function updateSpendingTotalBalance("), app.indexOf("async function renderSpendingList("));
  assert.match(body, /\[data-spending-total-chatting\]/);
  assert.match(body, /\[data-spending-total-spending\]/);
});

// MARK: - M11: the used-address cache in memory, writes coalesced

test("a key is read once; any number of updates within the delay make one write", () => {
  const storage = memoryStorage({ a: JSON.stringify({ x: { kas: "1", used: true } }) });
  let reads = 0;
  const getItem = storage.getItem.bind(storage);
  storage.getItem = (key) => { reads += 1; return getItem(key); };
  const timers = [];
  const cache = createCoalescedJsonCache({ storage, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  for (let i = 0; i < 50; i += 1) cache.read("a");
  assert.equal(reads, 1, "parsed once");
  for (let i = 0; i < 20; i += 1) cache.update("a", { [`addr${i}`]: { used: true } });
  assert.equal(storage.writes, 0, "nothing written yet");
  assert.equal(cache.read("a").addr7.used, true, "in memory at once");
  assert.equal(timers.length, 1, "one timer for the burst");
  timers[0]();
  assert.equal(storage.writes, 1);
  assert.equal(Object.keys(JSON.parse(storage.getItem("a"))).length, 21);
  assert.equal(cache.update("a", { addr7: { used: true } }), false, "an unchanged entry writes nothing");
});

test("a write pending for a removed account is dropped; forget drops memory too", () => {
  const storage = memoryStorage();
  const cache = createCoalescedJsonCache({ storage, canWrite: (key) => key !== "gone", setTimer: () => 1, clearTimer: () => {} });
  cache.update("gone", { x: { used: true } });
  cache.update("kept", { x: { used: true } });
  cache.flush();
  assert.equal(storage.getItem("gone"), null);
  assert.ok(storage.getItem("kept"));
  cache.update("kept", { y: { used: true } });
  cache.forget("kept");
  cache.flush();
  assert.equal(JSON.parse(storage.getItem("kept")).y, undefined);
});

test("app.js: the spending balance cache goes through memory, flushed when the page hides", () => {
  assert.match(app, /const spendingBalMemory = createCoalescedJsonCache\(\{/);
  assert.match(app, /function loadSpendingBalCache\(owner = engine\.address\) \{\n  return spendingBalMemory\.read\(accountScopedKey\(SPENDING_BAL_CACHE_KEY, owner\)\);/);
  assert.match(app, /window\.addEventListener\("pagehide", \(\) => spendingBalMemory\.flush\(\)\);/);
  assert.match(app, /spendingBalMemory\.forget\(accountScopedKey\(SPENDING_BAL_CACHE_KEY, encoded\)\)/);
  assert.doesNotMatch(app, /JSON\.parse\(localStorage\.getItem\(accountScopedKey\(SPENDING_BAL_CACHE_KEY/, "no row parses the whole map any more");
  assert.doesNotMatch(app, /localStorage\.setItem\(accountScopedKey\(SPENDING_BAL_CACHE_KEY/);
});

// MARK: - L12: the pickers reuse the live list for 20 s

test("the recent list answers for 20 s for the same key, and clears", () => {
  let t = 1000;
  const list = createRecentList({ maxAgeMs: 20_000, now: () => t });
  assert.equal(list.get("a"), null);
  list.set("a", [1]);
  t += 19_999;
  assert.deepEqual(list.get("a"), [1]);
  assert.equal(list.get("b"), null, "another account or bound");
  t += 1;
  assert.equal(list.get("a"), null, "20 s on: asked again");
  list.set("a", [2]);
  list.clear();
  assert.equal(list.get("a"), null);
});

test("app.js: loadSpendingSourceEntries reuses it; a hide, label or reveal and own-address activity clear it", () => {
  assert.match(app, /const recentSpendingSources = createRecentList\(\{ maxAgeMs: 20_000 \}\);/);
  const body = app.slice(app.indexOf("async function loadSpendingSourceEntries("), app.indexOf("async function loadSpendingSourceEntriesLive("));
  assert.match(body, /const reuseKey = `\$\{owner\}\|\$\{spendingBoundsKey\(\)\}`;/);
  assert.match(body, /if \(engine\.address === owner\) recentSpendingSources\.set\(/);
  const save = app.slice(app.indexOf("function saveSpendingState("), app.indexOf("function waitingReceiveIndices("));
  assert.match(save, /recentSpendingSources\.clear\(\)/);
  assert.match(app.slice(app.indexOf("function scheduleWalletRefresh("), app.indexOf("function scheduleWalletRefresh(") + 300), /recentSpendingSources\.clear\(\)/);
});

console.log(`\n${passed} passed`);
