// node tools/test-ios-345a03c3.mjs - K 345a03c3 and c86b75ca, all but the KasSigner multisig (its own file):
// always dark, Posts always on, Select picks the pinned circles, a held message lifts with the shared panel,
// Play Chess' time controls in the + panel, Buy kUSDT with Debit Card, and the 2026-12-03 audit's fixes that
// Desktop had too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { actionMenuRowsHtml, actionItemAt, messageHoldPlace } from "../ui/action-menu.js";
import { noteChainTime, chainNow, isRecentForBanner } from "../ui/notification-recency.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const [app, kaposts, rooms, portfolio, html] = ["ui/app.js", "ui/kaposts.js", "ui/broadcasts.js", "ui/portfolio.js", "index.html"].map(read);
const fnSource = (source, name) => {
  const start = source.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\b`, "m"));
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf("\n}", start) + 2).replace(/^export /, "");
};
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

// K was always dark from 2026-12-03 until K 63daa3ed (owner, 2026-12-10) brought Light back beside Dark:
// tools/test-ios-63daa3ed.mjs checks the Theme setting now.
await test("Light is back (K 63daa3ed): Theme in Appearance, the light palette in its own stylesheet", () => {
  assert.match(app, /function applyThemePreference\(/);
  assert.match(html, /data-theme-select/);
});

await test("a held message's menu is under it: it moves up for it, and shrinks when it's too tall for both", () => {
  const viewport = { width: 400, height: 800 }, panel = { width: 236, height: 300 };
  const high = messageHoldPlace({ source: { left: 16, right: 216, top: 100, bottom: 140 }, panel, viewport });
  assert.equal(high.scale, 1.04);
  assert.ok(Math.abs(high.top - 99.2) < 0.01 && high.panelLeft === 16);
  assert.ok(Math.abs(high.panelTop - (high.top + 41.6 + 10)) < 0.01);
  const low = messageHoldPlace({ source: { left: 200, right: 384, top: 700, bottom: 740 }, panel, viewport });
  assert.ok(Math.abs(low.panelTop + panel.height - 788) < 0.01, "ends inside the window");
  assert.equal(low.panelLeft, 148, "yours: from its right edge");
  const tall = messageHoldPlace({ source: { left: 16, right: 300, top: 60, bottom: 760 }, panel, viewport });
  assert.ok(tall.scale < 0.7 && tall.top === 12 && tall.panelTop + panel.height <= 788.01);
});

await test("several choices on one line (the reactions) are told apart by where the finger is", () => {
  const rows = [{ id: "a", top: 0, bottom: 30, left: 0, right: 30 }, { id: "b", top: 0, bottom: 30, left: 32, right: 62 }, { id: "c", top: 40, bottom: 80 }];
  assert.equal(actionItemAt({ x: 40, y: 10 }, rows, { left: 0, right: 200 }), "b");
  assert.equal(actionItemAt({ x: 150, y: 10 }, rows, { left: 0, right: 200 }), null);
  assert.equal(actionItemAt({ x: 150, y: 50 }, rows, { left: 0, right: 200 }), "c");
});

await test("Play Chess' time controls take the + panel's rows' place, each with its line", () => {
  const started = [];
  const items = vm.runInNewContext(`${fnSource(app, "composerChessItems")}; composerChessItems()`, { COMPOSER_PLUS_ICONS: {}, CHESS_ICON_HTML: "<i>", startChessGameFromSheet: (tc) => started.push(tc) });
  assert.deepEqual([...items].map((i) => i.title), ["3 | 2 Blitz", "2 | 1 Bullet", "1 | 1 Bullet", "Casual"]);
  for (const item of items) item.action();
  assert.deepEqual(JSON.parse(JSON.stringify(started)), [{ minutes: 3, incSeconds: 2 }, { minutes: 2, incSeconds: 1 }, { minutes: 1, incSeconds: 1 }, null]);
  const markup = actionMenuRowsHtml([{ id: "back", title: "Play Chess", hint: "Timed.", showsHint: true, back: true }, { id: "x", title: "A", hint: "B" }]);
  assert.match(markup, /aria-label="Back"[^>]*aria-description="Timed\."/);
  assert.match(markup, /<span class="action-menu-name">Play Chess<\/span><small>Timed\.<\/small>/);
  assert.match(markup, /title="B"/, "a plain row keeps its line as a tooltip");
  assert.doesNotMatch(html, /data-chess-tc-menu/);
});

await test("Select picks the pinned circles, Select All them too", () => {
  const sets = { selectedGroupIds: new Set(), selectedRoomNames: new Set(), selectedBotAddresses: new Set(), selectedChatConversationIds: new Set() };
  const ctx = {
    ...sets, visibleChatConversations: () => [{ id: "c1" }], visibleChatGroups: () => [], visibleChatRooms: () => [], visibleBots: () => [],
    visibleChatCircles: () => [{ kind: "group", key: "g1" }, { kind: "room", key: "kaspa" }, { kind: "bot", key: "x", bot: { address: "kaspa:QB" } }, { kind: "chat", key: "c2" }],
  };
  vm.createContext(ctx);
  vm.runInContext(["circleSelection", "circleIsSelected", "isEverythingSelected"].map((n) => fnSource(app, n)).join("\n"), ctx);
  sets.selectedChatConversationIds.add("c1");
  assert.equal(ctx.isEverythingSelected(), false, "the rows alone aren't everything");
  for (const item of ctx.visibleChatCircles()) { const [set, key] = ctx.circleSelection(item); set.add(key); }
  assert.equal(ctx.isEverythingSelected(), true);
  assert.ok(sets.selectedBotAddresses.has("kaspa:qb") && sets.selectedChatConversationIds.has("c2"));
});

await test("Send kUSDT with none held offers the debit card on mainnet; Settings > Account has Switch Account", () => {
  assert.match(app, /openCardBuy: debitCardBuyOffered\(\) \? \(\) => openDebitCardBuy\(\{ kusdtOnly: true \}\) : null,/);
  assert.match(read("ui/kusdt-screens.js"), /deps\.openCardBuy \? `<button[^`]*data-kusdt-from-card>[^`]*Buy kUSDT with Debit Card/);
  assert.match(html, /data-settings-switch-account>[\s\S]{0,700}<strong>Switch Account<\/strong>/);
});

await test("a clock running fast doesn't make new messages old (L16)", () => {
  assert.equal(noteChainTime(BigInt(Date.now() - 80_000)), 0, "the chain's own lag");
  assert.ok(Math.abs(chainNow() - Date.now()) < 50);
  const ahead = noteChainTime(Date.now() - 90_000 - 600_000);
  assert.ok(Math.abs(ahead - 600_000) < 50);
  assert.ok(isRecentForBanner(Date.now() - 601_000), "mined now, by the chain's clock");
  assert.equal(noteChainTime(0), ahead, "no answer changes nothing");
  noteChainTime(Date.now());
  assert.ok(!isRecentForBanner(Date.now() - 601_000));
});

await test("Portfolio: no percentage from nothing, and no worth without a price (M21, L19)", () => {
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(`${fnSource(portfolio, "rangeChange")}\n${fnSource(portfolio, "computeTodayChange")}`, ctx);
  assert.equal(ctx.rangeChange([[0, 0], [1, 0]]), null);
  assert.equal(Math.round(ctx.rangeChange([[0, 2], [1, 3]]).percent), 50);
  assert.equal(ctx.computeTodayChange([[0, 0], [90_000_000, 5]], { now: 90_000_000 }), null);
  assert.match(fnSource(portfolio, "valueCardHtml"), /value: price \|\| amountsHidden \? fmtFiat\(summary\.currentValue\) : "--"/);
  assert.match(fnSource(portfolio, "render"), /valuePoints = scoped\.length \? /);
  assert.match(fnSource(portfolio, "renderWalletPriceCard"), /\(rangeDays === 1 \? price\?\.change24h : null\) \?\? ranged/);
  assert.match(fnSource(portfolio, "refreshData"), /if \(!historyForRange\(days\)\.length\) scheduleChartRetry\(currency, 0\);/);
});

await test("a notification closes what covers the window, and its chat opens in front (M8)", () => {
  assert.match(fnSource(app, "leaveChessForNotificationThen"), /closeWindowScreens\(\);[\s\S]*run\(\);/);
  const close = fnSource(app, "closeWindowScreens");
  for (const name of ["closeSpendingDetailScreen", "closeDomainsScreen", "closeWalletAssets", "closeGroupManage", "closeKusdtScreens", "closeChatInfo"]) assert.ok(close.includes(name), name);
  assert.doesNotMatch(close, /closeKaPostCovers/, "a post open in Posts stays");
});

await test("a group change belongs to the group it was asked in (H1)", () => {
  const handler = app.slice(app.indexOf("  // Remove the group photo (admin).\n"), app.indexOf("// An overlay on top (a dialog, the emoji picker"));
  const late = handler.split("\n").filter((line) => /await mgr\.|appendGroupSystemMessage/.test(line));
  assert.ok(late.length >= 8);
  for (const line of late) assert.doesNotMatch(line, /activeGroupId/);
  assert.match(fnSource(app, "backToGroupInfo"), /if \(activeGroupId !== groupId\) return;/);
});

await test("opening a chat keeps what was typed in the group before it; a message being edited is no draft", () => {
  assert.match(fnSource(app, "setActiveConversationId"), /saveDraft\(`group:\$\{activeGroupId\}`, groupComposerInput\.value\);[\s\S]*cancelGroupVoice\(\);[\s\S]*activeGroupId = null;/);
  assert.match(app, /if \(composerMode !== "message" \|\| !activeConversationId \|\| editingMessageId\) return;/);
});

await test("one chat per address: a tip looks for the chat again before it makes one (K c86b75ca)", () => {
  const send = fnSource(app, "sendTipNow");
  assert.ok(send.indexOf("=== tipAddress") > 0 && send.indexOf("=== tipAddress") < send.indexOf("state.contacts.push(contact);"));
});

await test("a link to this person's own network never opens by itself (L8)", () => {
  const ctx = { URL, isLocalHostname: (h) => h === "192.168.1.1" || h === "nas.local" };
  vm.createContext(ctx); vm.runInContext(fnSource(app, "previewWouldReachLocalNetwork"), ctx);
  assert.equal(ctx.previewWouldReachLocalNetwork("http://192.168.1.1/x.png"), true);
  // no own-Nextcloud exception since K fda98c49: K has no server of its own to except
  assert.equal(ctx.previewWouldReachLocalNetwork("https://nas.local/s/abc"), true, "a Nextcloud on this network too");
  assert.equal(ctx.previewWouldReachLocalNetwork("https://kaspa.org/x.png"), false);
});

await test("a post still counting down at a reload or an account switch is in Drafts afterwards (L11)", () => {
  const store = new Map();
  const ctx = {
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    deps: { accountScopedKey: (k) => `a:${k}` }, pendingActions: new Map(), nowId: () => "id1", draftSourceIds: ({ replyTarget }) => ({ quotedRemoteId: null, replyRemoteId: replyTarget?.remoteId || null }),
    KAPOSTS_HELD_KEY: "held", KAPOSTS_DRAFTS_KEY: "drafts", kapostDrafts: [], JSON, Object, Array, Date,
  };
  vm.createContext(ctx);
  vm.runInContext(["editHeldWords", "keepHeldWords", "releaseHeldWords", "loadDrafts", "saveDrafts"].map((n) => fnSource(kaposts, n)).join("\n"), ctx);
  vm.runInContext('keepHeldWords("post:1", { text: "hello" }); keepHeldWords("comment:2", { text: "hi", replyTarget: { remoteId: "p" } }); releaseHeldWords("post:1"); loadDrafts();', ctx);
  assert.deepEqual([...ctx.kapostDrafts].map((d) => [d.text, d.replyRemoteId]), [["hi", "p"]], "the one that went out isn't there");
  assert.equal(store.has("a:held"), false, "and it's kept once");
});

await test("rooms: edits wait for their message, old pages drop what's gone, a gap isn't drawn over (M19, L12, L14)", () => {
  const merge = fnSource(rooms, "mergeMessages");
  assert.match(merge, /else if \(targetSender === null\) edits\.push\(row\);/);
  assert.match(merge, /editsWaitingForTarget\.set\(channel, .*slice\(-500\)\);/);
  assert.match(fnSource(rooms, "renderRoom"), /edge == null \|\| Number\(m\.blockTime\) >= edge - 1 \|\| m\.status/);
});

console.log(`ios 345a03c3: ${passed} passed`);
