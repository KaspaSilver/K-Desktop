// KaChat iOS 148a5331 (owner, 2026-11-21): public rooms are rows in the Chats list again, with the
// chats and groups; the Public Chats screen and its dock item are gone, and Edit Default Public
// Chats sits in the Chats New sheet. Desktop keeps its left dock (no Kaspa Hub).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RAIL_ORDER, PHONE_BAR, dockLayoutFor } from "../ui/dock-arrangement.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(join(here, "..", "ui", "app.js"), "utf8");
const rooms = readFileSync(join(here, "..", "ui", "broadcasts.js"), "utf8");
const html = readFileSync(join(here, "..", "index.html"), "utf8");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("no Public Chats item in either dock", () => {
  assert.ok(!RAIL_ORDER.includes("broadcasts"));
  assert.ok(!PHONE_BAR.includes("broadcasts"));
  assert.deepEqual(PHONE_BAR, ["hub", "wallet", "chats", "kaposts", "profile"]);
  assert.ok(!dockLayoutFor(false).hub.includes("broadcasts"));
  assert.doesNotMatch(html + app, /data-app-tab="?(?:broadcasts|public-chats)|data-app-tab=\\"public-chats/);
  // Chats on the dock, clicked again, shows everything again, on a computer too
  assert.match(app, /if \(wasOnChats && !backToChatsListFromDock\(\)\) \{\n\s*if \(chatSelectionModeActive\) setChatSelectionMode\(false\);\n\s*setChatListFilter\("all"\);/);
  assert.doesNotMatch(html, /data-public-chats-settings/);
});

test("a saved spot or link for Public Chats opens Chats", () => {
  assert.match(app, /if \(tab === "broadcasts"\) tab = "chats";/);
  assert.doesNotMatch(app, /listShowsRooms/);
});

// Since K db9dc228 the rooms are rows of the one Chats list again (tools/test-public-chats-page.mjs).
test("rooms are rows of the list, by latest activity", () => {
  assert.match(app, /function visibleChatRooms\(\) \{\n  if \(!chatListShows\("rooms"\)\) return \[\];/);
  assert.match(app, /visibleRooms\.map\(\(room, order\) => \(\{ key: `r:\$\{room\.name\}`, at: Number\(room\.lastAt\) \|\| -1, order,/);
});

test("a chat, a group and a room share Chats' pane", () => {
  assert.match(app, /if \(id && publicRoomOpen\) \{ try \{ closeBroadcastRoom\(\); \}/);
  assert.match(app, /if \(publicRoomOpen\) \{ try \{ closeBroadcastRoom\(\); \} catch \{ \/\* rooms not started \*\/ \} \}\n  markGroupOpened\(groupId\);/);
  assert.match(app, /const opening = open && !publicRoomOpen;\n        publicRoomOpen = open;\n        if \(opening\) \{\n          try \{ if \(activeGroupId\) closeGroupChat\(\); \}/);
});

test("only a room opening brings the filter back to All, never a later render of it (owner, 2026-11-26)", () => {
  const hook = app.slice(app.indexOf("onRoomVisibility: (open) => {"), app.indexOf("openRoomFromNotification:"));
  // run the hook as written: the open room draws again after the reader switched to Chats
  const body = hook.slice(hook.indexOf("{") + 1, hook.lastIndexOf("},"));
  const env = { publicRoomOpen: false, activeGroupId: null, activeConversationId: null, page: "chats", pages: [] };
  const run = new Function("env", "open", `
    let publicRoomOpen = env.publicRoomOpen, activeGroupId = env.activeGroupId, activeConversationId = env.activeConversationId;
    const closeGroupChat = () => {}, setActiveConversationId = () => {}, syncPublicChatsPane = () => {};
    const showInChatList = (kind) => { if (env.page === "bots" || env.page === "chats") env.page = "all"; env.pages.push(kind); };
    ${body}
    env.publicRoomOpen = publicRoomOpen;
  `);
  run(env, true);
  assert.equal(env.page, "all", "a room opening with the filter hiding it: back to All");
  env.page = "chats"; // the reader switches to Chats with the room still open
  run(env, true);
  run(env, true);
  assert.equal(env.page, "chats", "the room drawing again leaves the list alone");
  run(env, false);
  run(env, true);
  assert.equal(env.page, "all", "closed and opened again: All");
});

// K 961fc05a split the badge: bell-on rooms count on their dock item and the app icon, not on Chats.
test("bell-on rooms count on their dock item and the app icon, not on Chats", () => {
  assert.match(rooms, /export function broadcastNotifyingUnreadTotal\(\) \{[\s\S]*?if \(notifyByChannel\[name\]\) total \+= unreadFor\(name\);/);
  assert.match(app, /Math\.max\(0, Number\(broadcastNotifyingUnreadTotal\(\)\) \|\| 0\)/);
  assert.match(app, /return chatsTabUnreadCount\(\{ chats, groups: totalGroupUnread\(\) \}\);/);
  assert.match(app, /for \(const tab of \["profile", "kaposts", "chats", "wallet"\]\)/); // Wallet: an expired username's dot (K b49a021d)
});

// K 8cb4c88e moved it again, out of the New sheet to a gear at the top left of Chats
// (tools/test-chat-bells-translate.mjs).
test("Edit Default Public Chats is gone (K 824a30bb): no gear, no New sheet row", () => {
  assert.doesNotMatch(app, /id: "public-settings"/);
  assert.doesNotMatch(html, /data-chats-public-settings/);
  assert.doesNotMatch(rooms, /export function openPublicChatsSettings\(\)/);
});

console.log(`ios 148a5331 rooms: ${passed} passed`);
