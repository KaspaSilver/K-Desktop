// K a512e744, 2026-12-02: Wallet and Settings reworked, hold menus on rows and pins, public chats kept for
// good, Contacts at Chats' top left, Portfolio and Cold Storage inside Wallet, Donate to K.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { trendCardHtml, trendPoints } from "../ui/trend-card.js";
import { holdPanelPlace, actionMenuRowsHtml } from "../ui/action-menu.js";
import { INSIDE_TABS, dockLayoutFor, hubAwareDockLayout, hubSettingsStartOrder, hubOrderToSave } from "../ui/dock-arrangement.js";
import { reactionsForStorage } from "../ui/room-cache-budget.js";
import { olderPageCursor } from "../engine/broadcasts.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), rooms = read("ui/broadcasts.js"), html = read("index.html"), portfolio = read("ui/portfolio.js");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const plain = (value) => JSON.parse(JSON.stringify(value));

// --- Wallet ------------------------------------------------------------------------------------------
await test("the chart card: its line fills the box, a flat value runs through the middle", () => {
  assert.deepEqual(trendPoints([[0, 1], [50, 3], [100, 2]], 400, 60), [[0, 58], [200, 2], [400, 30]]);
  assert.deepEqual(trendPoints([[0, 5], [100, 5]], 400, 60), [[0, 30], [400, 30]]);
  assert.deepEqual(trendPoints([]), []);
  const card = trendCardHtml({ attrs: "data-x", icon: "", title: "Kaspa Price", value: "<$1>", changePercent: -1.234, rangeLabel: "24h", points: [[0, 1], [1, 2]] });
  assert.match(card, /&lt;\$1&gt;/);
  assert.match(card, /trend-card-change loss">↓ 1\.23% <em>24h<\/em>/);
  assert.match(card, /id="trend-fill-kaspa-price"/, "a gradient of its own");
  assert.match(trendCardHtml({ icon: "", title: "Value", value: "", points: [], placeholder: "Too little" }), /Too little/);
  assert.match(trendCardHtml({ icon: "", title: "Value", value: "", points: [] }), /initial-sync-spinner/);
});
await test("Assets' one figure: dollars together, another currency beside them, a dash while unknown", () => {
  const env = {};
  vm.runInNewContext(fnSource(app, "walletAssetsWorth"), env);
  const format = (value, currency) => `${currency}:${value.toFixed(2)}`;
  const worth = (over) => env.walletAssetsWorth({ kaspaSompi: 200_000_000n, price: 0.5, kusdtUnits: 3_000_000n, currency: "usd", format, ...over });
  assert.equal(worth({}), "usd:4.00");
  assert.equal(worth({ currency: "eur" }), "eur:1.00 + usd:3.00", "never added to euros");
  assert.equal(worth({ currency: "eur", kusdtUnits: 0n }), "eur:1.00");
  assert.equal(worth({ kaspaSompi: null }), "--");
  assert.equal(worth({ kusdtUnits: null }), "--");
  assert.equal(worth({ price: 0 }), "");
});
await test("the price left Portfolio for Wallet; Portfolio's Value is the whole width", () => {
  assert.doesNotMatch(portfolio, /portfolio-square|data-portfolio-open="price"/);
  assert.match(portfolio, /\$\{valueCardHtml\(summary\)\}/);
  assert.match(html, /data-app-tab-screen="kas-price" hidden>\s*<div data-kas-price-root><\/div>/);
  assert.match(read("ui/coldstorage.js"), /href="https:\/\/youtu\.be\/eTplBPaoUH8" target="_blank" rel="noopener noreferrer">[\s\S]*What is KasSigner\?/);
});

// --- screens inside Wallet and Chats -------------------------------------------------------------------
await test("Portfolio and Cold Storage open from Wallet, Contacts from Chats, Settings from Profile: that tab lit, a way back", () => {
  // Covenants is Wallet's again (K 63daa3ed)
  assert.deepEqual({ ...INSIDE_TABS }, { portfolio: "wallet", "cold-storage": "wallet", covenants: "wallet", "address-book": "chats", settings: "profile" });
  const home = (tab, dock) => vm.runInNewContext(`${fnSource(app, "screenHome")}; screenHome(${JSON.stringify(tab)})`, { INSIDE_TABS, dockPrefs: { dock } });
  const phone = dockLayoutFor(false).dock, computer = dockLayoutFor(true).dock;
  assert.equal(home("portfolio", phone), "wallet");
  assert.equal(home("address-book", phone), "chats");
  assert.equal(home("settings", phone), "profile");
  assert.equal(home("settings", computer), null);
  assert.equal(home("portfolio", computer), null, "a computer's dock has its own item");
  for (const dock of [phone, computer]) { assert.equal(home("swaps", dock), "wallet"); assert.equal(home("kas-price", dock), "wallet"); assert.equal(home("explorer", dock), null); }
  // switched off in Settings, they only leave a computer's dock: Wallet and Chats still open them
  assert.match(fnSource(app, "hubSectionSwitchedOff"), /!Object\.hasOwn\(INSIDE_TABS, tab\) && hubSectionHidden/);
});
await test("More and its settings leave them out on a phone, and keep their places for a computer", () => {
  const nameOf = (tab) => tab;
  for (const tab of Object.keys(INSIDE_TABS)) {
    assert.ok(!hubAwareDockLayout(false, { nameOf }).hub.includes(tab));
    assert.ok(hubAwareDockLayout(true, { nameOf }).dock.includes(tab));
    assert.ok(!hubSettingsStartOrder(null, nameOf).includes(tab));
  }
  const saved = ["portfolio", "chess", "cold-storage", "explorer", "address-book", "apps", "kachat-names"];
  const shown = hubSettingsStartOrder(saved, nameOf);
  // Covenants is inside Wallet again (K 63daa3ed), so More's settings leave it out too; a save keeps it last
  assert.deepEqual(shown, ["chess", "explorer", "apps", "kachat-names"]);
  const draft = ["explorer", "chess", ...shown.slice(2)];
  assert.deepEqual(hubOrderToSave(draft, saved, nameOf), ["portfolio", "explorer", "cold-storage", "chess", "address-book", "apps", "kachat-names", "covenants"]);
  assert.deepEqual(hubOrderToSave(shown, saved, nameOf), saved, "nothing moved");
});

// --- hold menus ----------------------------------------------------------------------------------------
await test("a held row's panel: under the finger, inside the list, above when there's no room below", () => {
  const viewport = { width: 1280, height: 800 }, area = { left: 72, right: 480 };
  const row = { left: 72, width: 408, top: 200, bottom: 274 };
  assert.deepEqual(holdPanelPlace({ source: row, point: { x: 300, y: 240 }, isRow: true, width: 220, height: 260, viewport, area }), { left: 190, top: 284, originX: 110, originY: 0 });
  const low = holdPanelPlace({ source: { ...row, top: 600, bottom: 674 }, point: { x: 80, y: 640 }, isRow: true, width: 220, height: 260, viewport, area });
  assert.deepEqual([low.left, low.top, low.originY], [84, 330, 260]);
  const pin = holdPanelPlace({ source: { left: 90, width: 70, top: 120, bottom: 210 }, point: { x: 0, y: 0 }, isRow: false, width: 220, height: 200, viewport, area });
  assert.deepEqual([pin.left, pin.top], [84, 216], "kept off the dock");
  const narrow = holdPanelPlace({ source: { left: 0, width: 200, top: 0, bottom: 50 }, point: { x: 190, y: 20 }, isRow: true, width: 220, height: 100, viewport: { width: 420, height: 800 }, area: { left: 0, right: 200 } });
  assert.equal(narrow.left, 80, "a list too narrow for it: the window's sides");
  assert.match(actionMenuRowsHtml([{ id: "delete", title: "Delete", destructive: true }]), /class="action-menu-row destructive" role="menuitem"/);
});
await test("what a held chat, group and room offer, in K's order", () => {
  const env = {
    ACTION_TILE_ICONS: {}, ADDRESS_BOOK_ICONS: {}, state: {}, contactForConversation: (entry) => entry.contact, isSelfConversation: (entry) => entry.self, chatCirclePinId: (address) => `c:${address}`,
    chatCirclePins: () => ["c:own-pinned"], chatRoomPins: () => [], addressBookEntry: (address) => (address === "saved" ? {} : null), getContactNotifyOverride: () => "off",
    displayNameForAddress: () => "x", getGroupManager: () => ({ getGroup: (groupId) => ({ groupId }) }), groupDisplayUnread: () => 3, getGroupNotify: () => "all",
    chatRoomNamed: () => ({ unread: 0, notify: true, tracked: true }),
  };
  vm.runInNewContext(`${["holdMenuReadItem", "holdMenuPinItem", "holdMenuSilenceItem", "holdMenuDeleteItem", "groupHoldMenu", "roomHoldMenu", "chatHoldMenu"].map((name) => fnSource(app, name)).join("\n")}; const runsChoice = (list) => list; this.g = groupHoldMenu; this.r = roomHoldMenu; this.c = chatHoldMenu;`, env);
  const titles = (menu) => plain(menu.items.map((item) => item.title));
  assert.deepEqual(titles(env.g("1")), ["Mark as Read", "Pin", "Silence", "Delete"]);
  assert.deepEqual(titles(env.r("kaspa")), ["Mark as Unread", "Pin", "Mute", "Share", "Delete"]);
  assert.deepEqual(titles(env.c({ contact: { address: "ana" }, unreadCount: 1 })), ["Mark as Read", "Pin", "Unsilence", "Add to Contacts", "Delete"]);
  assert.deepEqual(titles(env.c({ contact: { address: "saved" }, unreadCount: 0 })), ["Mark as Unread", "Pin", "Unsilence", "Contacts", "Delete"]);
  assert.deepEqual(titles(env.c({ contact: { address: "own" }, self: true, unreadCount: 0 })), ["Mark as Unread", "Unsilence"], "your own chat: no Pin, Contacts or Delete");
  assert.deepEqual(titles(env.c({ contact: { address: "own-pinned" }, self: true, unreadCount: 0 })), ["Mark as Unread", "Unpin", "Unsilence"]);
  assert.match(app, /onHold: \(\) => chatRowSwipes\?\.letGo\(\)/);
});

// --- public chats kept for good --------------------------------------------------------------------------
await test("nothing in a room is removed for its age; only the machinery rooms are", () => {
  const cutoff = (service) => vm.runInNewContext(`${fnSource(rooms, "retentionCutoffMs")}; retentionCutoffMs("x")`, { isServiceBroadcastChannel: () => service, BROADCAST_BACKFILL_WINDOW_MS: 1000 });
  assert.equal(cutoff(false), 0);
  assert.ok(cutoff(true) > 0);
  assert.match(rooms, /row\("Kept for", "Forever"\)/);
  assert.doesNotMatch(rooms, /retentionByChannel|MAX_RETENTION_MS/);
});
await test("where the next older page starts", () => {
  const page = (times, hasMore = true) => ({ hasMore, messages: times.map((blockTime) => ({ blockTime })) });
  assert.equal(olderPageCursor(page([500, 300, 400])), 301, "the oldest millisecond again");
  assert.equal(olderPageCursor(page([300, 300]), 301), 300, "a page all in one millisecond steps past it");
  assert.equal(olderPageCursor(page([300], false)), null);
  assert.equal(olderPageCursor(page([])), null);
});
/** The paging code on a stand-in indexer holding one row a day for `days`. */
function pager({ days, held = [], fail = false }) {
  const DAY = 86_400_000, now = 400 * DAY, calls = [];
  const all = Array.from({ length: days }, (_, i) => ({ txId: `t${i}`, blockTime: now - i * DAY }));
  const env = {
    Map, Set, Math, Number, console, roomAccountGeneration: 1, listRenderSuppressed: false, activeChannel: null, editsWaitingForTarget: new Map(), messageCache: { kaspa: held }, deps: {}, isServiceBroadcastChannel: () => false, indexerOverrideFor: () => "", dropRowsTheIndexerNoLongerHas() {}, olderPageCursor,
    mergeMessages(channel, rows) { const seen = new Set(env.messageCache[channel].map((m) => m.txId)); env.messageCache[channel] = [...env.messageCache[channel], ...rows.filter((m) => !seen.has(m.txId))].sort((a, b) => a.blockTime - b.blockTime); },
    async fetchBroadcastHistory({ before }) { calls.push(before); if (fail) throw new Error("down"); const left = all.filter((m) => m.blockTime < before); return { messages: left.slice(0, 50), hasMore: left.length > 50 }; },
  };
  const start = rooms.indexOf("const olderHistoryCursor = new Map();"), end = rooms.indexOf("/** Pages a room's history backwards from `before`");
  vm.runInNewContext(`${rooms.slice(start, end)}; this.note = noteHistoryEdge; this.load = loadOlderFromIndexer; this.cursor = olderHistoryCursor; this.reached = historyStartReached;`, env);
  return { env, calls, now, DAY };
}
await test("Load earlier messages reads past 30 days until there's enough, or the first message", async () => {
  const { env, calls, now, DAY } = pager({ days: 200 });
  env.note("kaspa", now - 30 * DAY);
  assert.equal(await env.load("kaspa", 80), true);
  assert.equal(env.messageCache.kaspa.length, 99, "two pages of 50 (one row on both) are enough for 80");
  assert.equal(calls.length, 2);
  assert.equal(await env.load("kaspa", 1000), true);
  assert.ok(env.reached.has("kaspa") && !env.cursor.has("kaspa"), "its first message: no more to load");
  env.note("kaspa", now - 50 * DAY);
  assert.ok(!env.cursor.has("kaspa"), "a later poll doesn't reopen it");
});
await test("rows held from long ago don't hide the gap after them; a failed read says so", async () => {
  const DAY = 86_400_000, now = 400 * DAY;
  const old = Array.from({ length: 60 }, (_, i) => ({ txId: `old${i}`, blockTime: now - (300 - i) * DAY }));
  const gap = pager({ days: 200, held: old });
  gap.env.note("kaspa", gap.now - 30 * DAY);
  await gap.env.load("kaspa", 60);
  assert.ok(gap.calls.length >= 1 && gap.env.messageCache.kaspa.some((m) => m.txId === "t31"), "the gap is filled, though 60 rows were held");
  const down = pager({ days: 200, fail: true });
  down.env.note("kaspa", down.now - 30 * DAY);
  assert.equal(await down.env.load("kaspa", 80), false);
  assert.ok(down.env.cursor.has("kaspa"), "asked again from the same place next time");
  assert.match(fnSource(rooms, "loadEarlierRoomMessages"), /showToast\?\.\("Couldn't load more", \{ style: "error" \}\)/);
});
await test("stored, a room's reactions keep 30 days; in memory they all stay", () => {
  const cache = { kaspa: { byTarget: { a: { x: { blockTime: 5 } }, b: { x: { blockTime: 50 }, y: { blockTime: 5 } } }, txIds: ["1"] }, own: { byTarget: { c: { x: { blockTime: 1 } } } } };
  const stored = reactionsForStorage(cache, (channel) => (channel === "kaspa" ? 10 : 0));
  assert.deepEqual(stored.kaspa, { byTarget: { b: { x: { blockTime: 50 } } }, txIds: ["1"] });
  assert.equal(stored.own, cache.own);
  assert.ok(cache.kaspa.byTarget.a, "the copy in memory is untouched");
});

// --- Settings ----------------------------------------------------------------------------------------------
await test("eight pages, each built from a section of that name; every old option is on one", () => {
  const order = JSON.parse(app.match(/const SETTINGS_HUB_ORDER = (\[[^\]]+\])/)[1]);
  assert.deepEqual(order, ["Account", "Notifications", "Chats & Posts", "Appearance", "Storage", "Connection Status", "Advanced Settings", "Help & About"]);
  const start = html.indexOf('data-screen="settings"'), settings = html.slice(start, html.indexOf('<details class="diagnostics-panel">', start));
  const pages = settings.split('<section class="settings-group"').slice(1);
  const top = pages.filter((page) => !page.slice(0, page.indexOf(">")).includes("data-settings-subscreen"));
  const names = top.map((page) => page.match(/<p class="settings-group-label"[^>]*>([^<]+)<\/p>/)[1].replace("&amp;", "&"));
  assert.deepEqual([...names].sort(), [...order].sort());
  const on = (name) => top[names.indexOf(name)];
  for (const [name, markers] of Object.entries({
    "Account": ["data-profile-account-name", "data-settings-complete-backup", "data-settings-view-words", "data-change-password", "data-biometric-row", 'data-shell-action="delete-account"'],
    "Notifications": ["data-pref-chat-notifications", "data-web-push-status", "data-pref-notification-sound", "data-pref-address-activity", "data-pref-spending-receive", "data-pref-kaposts-notify-likes", "data-pref-kaposts-notify-mentions"],
    "Chats & Posts": ["data-who-can-message", "data-open-quick-reactions", "data-settings-open-tipping", "data-posts-cooldown", "posts-muted", "posts-blocked"],
    "Appearance": ["data-language-select", "data-currency-select", "data-pref-estimate-fees", "data-pref-profile-badge", 'data-settings-open-subscreen="kaspa-hub"'],
    "Storage": ["data-retention-select", 'data-settings-open-subscreen="cache"', 'data-shell-action="export-history"', 'data-shell-action="import-history"', 'data-shell-action="resync"'],
    "Connection Status": ["data-connection-status-dot", "data-connection-indexer-status-dot", "data-connection-reconnect", "data-node-choice-quick", 'data-settings-open-subscreen="connection-settings"'],
    "Advanced Settings": ['data-settings-open-subscreen="connection-settings"', 'data-settings-open-subscreen="explorer"', 'data-settings-open-subscreen="diagnostics"', "data-pref-testnet"],
    "Help & About": ["data-help-kns", "data-help-kusdt", "data-profile-created", "data-profile-version", "data-settings-terms", "data-profile-licenses"],
  })) for (const marker of markers) assert.ok(on(name).includes(marker), `${name}: ${marker}`);
  // balanced: one page's markup never runs into the next
  for (const page of pages) { const body = page.slice(0, page.indexOf("</section>")); assert.equal((body.match(/<div\b/g) || []).length, (body.match(/<\/div>/g) || []).length, body.slice(0, 120)); }
});
await test("no text still names an old Settings page", () => {
  for (const file of ["ui/app.js", "ui/kaposts.js", "ui/kusdt-screens.js", "ui/account-backup.js", "ui/broadcasts.js", "index.html"]) {
    assert.doesNotMatch(read(file), /Settings > (?:Customization|KaPost|Posts|Back Up Account|Connection\b(?! Settings| Status))/, file);
  }
});
await test("Donate to K: a fixed, valid address, filled in and named; never on testnet, never sent by itself", async () => {
  const address = app.match(/const K_DONATION_ADDRESS = "([^"]+)"/)[1];
  assert.equal(address, "kaspa:qqu4esq4aw8n06dscadan6mx0y98w09wzpts6curehp4pwz0vdtc2wv0cxzsy", "K's own");
  // the address checksum (cashaddr): the payload with its prefix comes to zero
  const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  let c = 1n;
  for (const d of [...[..."kaspa"].map((ch) => ch.charCodeAt(0) & 31), 0, ...[...address.slice(6)].map((ch) => charset.indexOf(ch))]) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (const [bit, value] of [[1n, 0x98f2bc8e61n], [2n, 0x79b76d99e2n], [4n, 0xf33e5fb3c4n], [8n, 0xae2eabe2a8n], [16n, 0x1e4f43e470n]]) if (c0 & bit) c ^= value;
  }
  assert.equal(c, 1n);
  const open = fnSource(app, "openDonation");
  assert.match(open, /if \(!engine\.address \|\| IS_TESTNET\) return;\n\s*openSendKaspaModal\(\{ prefillAddress: K_DONATION_ADDRESS, prefillName: "kdigitalfreedom" \}\);/);
});

console.log(`ios a512e744: ${passed} passed`);
