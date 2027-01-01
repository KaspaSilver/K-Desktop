// Audit 2026-11-29, push-aware polling and unread counts:
// 1. a room past the registration's 64-room cap is never taken as push-covered;
// 2. push reliability is proven per kind (1:1, group, room): a server that sends chat pushes but no
//    room pushes never slows the rooms;
// 3. a room push reads its room on every sweep for 20 s, and a second push with another txid keeps
//    the room push fetch asking for its own message;
// 4. "push covers every group" is read from the streams the registration sends;
// 5. a failed inbox / group / room read is due again at the next sweep;
// 6. a chat open in a hidden tab or an unfocused window counts unread, and is read on coming back;
// 7. a room row indexed late (block time before the read marker) counts as unread;
// 8. the app icon counts the chats the dock does (bot chats too, as K's appIconCount);
// 9. "Load earlier messages" never pulls a room down to its newest, by keyboard either.
// Pure modules first, then ui/broadcasts.js under node with the DOM stubbed, then source checks.
// Run from the repo root:
//
//   node tools/test-audit-2026-11-29-push.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPushPollGate, PUSH_FORCE_WINDOW_MS, PUSH_SAFETY_NET_MS, GROUP_PASS_PUSH_MS, PUSH_OBSERVE_MAX_AGE_MS, roomPushWindowMs } from "../ui/push-poll-gate.js";
import { registeredPushRooms, buildRegistrationFields, PUSH_ROOM_LIMIT, PUSH_LIMITS } from "../ui/web-push-core.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const roomsSource = read("ui/broadcasts.js");

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

// --- the gate ----------------------------------------------------------------------------------------
function gateWith() {
  let t = 1_000_000_000_000;
  const queue = [];
  const pushes = new Set();
  const flags = { operational: true, covers: true, account: "kaspa:me" };
  const gate = createPushPollGate({ now: () => t, beatMs: () => 30_000, setTimer: (fn) => { queue.push(fn); return queue.length; }, listen: false });
  gate.configure({ operational: () => flags.operational, account: () => flags.account, arrived: async (key) => pushes.has(key), pushCoversGroups: () => flags.covers });
  return {
    gate, flags, pushes,
    advance(ms) { t += ms; },
    get now() { return t; },
    async run() { while (queue.length) await queue.shift()(); },
    async prove(kind) { pushes.add(`p-${kind}`); gate.observeIncoming(`p-${kind}`, kind); while (queue.length) await queue.shift()(); },
  };
}

await test("#2 a 1:1 push proves only the 1:1 kind: rooms and groups keep every sweep", async () => {
  const h = gateWith();
  await h.prove("chat");
  assert.equal(h.gate.pushIsReliable("chat"), true);
  assert.equal(h.gate.pushIsReliable(), true, "chat is the default kind");
  assert.equal(h.gate.pushIsReliable("room"), false);
  assert.equal(h.gate.pushIsReliable("group"), false);
  for (let i = 0; i < 3; i += 1) {
    h.advance(30_000);
    assert.equal(h.gate.takeCoveredRoomsTurn(), true, "no room push seen: rooms every sweep");
    assert.equal(h.gate.takeGroupTurn(), true, "no group push seen: groups every sweep");
  }
  h.gate.takeInboxTurn();
  h.advance(5_000);
  assert.equal(h.gate.takeInboxTurn(), false, "the inbox does slow down");
});

await test("#2 each kind is proven, and lost, on its own", async () => {
  const h = gateWith();
  await h.prove("room");
  assert.equal(h.gate.takeCoveredRoomsTurn(), true);
  h.advance(30_000);
  assert.equal(h.gate.takeCoveredRoomsTurn(), false, "room pushes proven: the 5-minute net");
  assert.equal(h.gate.takeGroupTurn(), true, "groups unproven");
  await h.prove("group");
  h.gate.takeGroupTurn();
  h.advance(5_000);
  assert.equal(h.gate.takeGroupTurn(), false);
  // three room misses in a row: rooms every sweep again, groups unchanged
  for (const tx of ["m1", "m2", "m3"]) h.gate.observeIncoming(tx, "room");
  await h.run();
  assert.equal(h.gate.reliabilityState("room"), "unreliable");
  assert.equal(h.gate.reliabilityState("group"), "reliable");
  assert.equal(h.gate.takeCoveredRoomsTurn(), true);
  // switching push off or another account starts every kind over
  h.flags.account = "kaspa:other";
  for (const kind of ["chat", "group", "room"]) assert.equal(h.gate.reliabilityState(kind), "unknown", kind);
  h.flags.operational = false;
  assert.equal(h.gate.observeIncoming("x", "room"), false, "nothing is checked without push");
});

await test("#2 a push the page heard counts (a group push in front skips the ledger); a late find isn't checked", async () => {
  const h = gateWith();
  h.gate.heard("AB");
  assert.equal(h.gate.observeIncoming("ab", "group"), true);
  await h.run();
  assert.equal(h.gate.reliabilityState("group"), "reliable", "heard, not in the ledger");
  assert.equal(h.gate.observeIncoming("old", "room", h.now - PUSH_OBSERVE_MAX_AGE_MS - 1), false, "too old to be on record");
  assert.equal(h.gate.observeIncoming("young", "room", h.now - 5 * 60_000), true, "a safety-net find, 5 minutes on, is checked");
  assert.ok(PUSH_OBSERVE_MAX_AGE_MS > PUSH_SAFETY_NET_MS);
});

await test("#3 a room push reads that room on every sweep for about 30 s (K e0ecf6ec), not the inbox or the groups", async () => {
  const h = gateWith();
  for (const kind of ["chat", "group", "room"]) await h.prove(kind);
  h.gate.takeInboxTurn();
  h.gate.takeGroupTurn();
  assert.equal(h.gate.roomForced("kaspa"), false);
  h.gate.pushed("broadcast", "#Kaspa");
  assert.equal(h.gate.roomForced("kaspa"), true);
  assert.equal(h.gate.roomForced("other"), false, "only its room");
  h.advance(5_000);
  assert.equal(h.gate.takeInboxTurn(), false);
  assert.equal(h.gate.takeGroupTurn(), false);
  h.advance(PUSH_FORCE_WINDOW_MS);
  assert.equal(h.gate.roomForced("kaspa"), true, "a room's window outlasts the 20 s of the other kinds (K e0ecf6ec)");
  h.advance(roomPushWindowMs(30_000) - PUSH_FORCE_WINDOW_MS - 5_000);
  assert.equal(h.gate.roomForced("kaspa"), false, "the window closed");
  h.gate.pushed("broadcast");
  assert.equal(h.gate.roomForced(""), false, "a push without its room forces none");
});

await test("#5 a failed read is due again at the next sweep", async () => {
  const h = gateWith();
  for (const kind of ["chat", "group", "room"]) await h.prove(kind);
  assert.equal(h.gate.takeInboxTurn(), true);
  assert.equal(h.gate.takeGroupTurn(), true);
  assert.equal(h.gate.takeCoveredRoomsTurn(), true);
  h.advance(5_000);
  assert.equal(h.gate.takeInboxTurn(), false);
  assert.equal(h.gate.takeGroupTurn(), false);
  assert.equal(h.gate.takeCoveredRoomsTurn(), false);
  h.gate.turnFailed("inbox");
  h.gate.turnFailed("groups");
  h.gate.turnFailed("rooms");
  assert.equal(h.gate.takeInboxTurn(), true);
  assert.equal(h.gate.takeGroupTurn(), true);
  assert.equal(h.gate.takeCoveredRoomsTurn(), true);
  h.advance(5_000);
  assert.equal(h.gate.takeInboxTurn(), false, "and a success keeps its slot");
  assert.ok(GROUP_PASS_PUSH_MS < PUSH_SAFETY_NET_MS);
});

// --- #1 the room cap -----------------------------------------------------------------------------------
await test("#1 the rooms the push covers are the registration's capped list", () => {
  const channels = Array.from({ length: 70 }, (_, i) => `room-${String(i).padStart(2, "0")}`);
  const covered = registeredPushRooms(channels);
  assert.equal(PUSH_ROOM_LIMIT, 64);
  assert.equal(covered.length, 64);
  assert.ok(covered.includes("room-63"));
  assert.ok(!covered.includes("room-64"), "past the cap: not covered");
  assert.deepEqual(registeredPushRooms(["B", "a", "b"]), ["a", "b"], "lowercased, distinct, sorted");
  const fields = buildRegistrationFields({ endpoint: "https://push.example/x", broadcastChannels: channels, watchedAddresses: [], watchedGroupIds: [], aliases: [] });
  assert.deepEqual(fields.watched_broadcast_channels, covered, "the same list the registration sends");
  const covers = fnSource(roomsSource, "roomPushCovers");
  assert.match(covers, /registered\.has\(String\(name \|\| ""\)\.toLowerCase\(\)\)/);
  assert.match(fnSource(roomsSource, "pushRegisteredRoomSet"), /registeredPushRooms\(broadcastPushWatch\(\)\.channels\)/);
});

// --- #4 groups covered, from the streams themselves ------------------------------------------------------
await test("#4 pushCoversGroups counts only the members webPushGroupStreams registers", () => {
  const src = fnSource(app, "webPushGroupStreams");
  const make = (groups, { muted = new Set(), notify = {} } = {}) => new Function("ctx", `
    const walletOnlyActive = () => false;
    const { engine, getGroupManager, getGroupNotify, isGroupMemberMuted, isGroupMemberHidden, pushHexToBytes, pushBytesToHex, pushBlindedGroupId, groupNotificationSenderName } = ctx;
    return (${src})();`)({
    engine: { address: "me" },
    getGroupManager: () => ({ listGroups: () => groups, isRemoved: () => false }),
    getGroupNotify: (id) => notify[id] || "all",
    isGroupMemberMuted: (g, a) => muted.has(`${g}|${a}`),
    isGroupMemberHidden: () => false,
    pushHexToBytes: (hex) => { if (!/^[0-9a-f]+$/.test(hex)) throw new Error("bad"); return hex; },
    pushBytesToHex: (v) => v,
    pushBlindedGroupId: (key, x) => { if (x === "boom") throw new Error("bad key"); return `${key}${x}`; },
    groupNotificationSenderName: (a) => a,
  });
  const member = (address, key = `k${address}`) => ({ address, xOnlyPubKeyHex: key });
  const ok = make([{ groupId: "g1", blindingKeyHex: "aa", members: [member("me"), member("bob"), member("carol")] }]);
  assert.equal(ok.allPushed, true);
  assert.equal(ok.ids.length, 2);
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "aa", members: [member("bob"), { address: "dave" }] }]).allPushed, false, "a member with no key isn't pushed");
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "zz", members: [member("bob")] }]).allPushed, false, "an unreadable blinding key");
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "zz", members: [member("me")] }]).allPushed, true, "nobody else in it: nothing to push");
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "aa", members: [member("bob", "boom")] }]).allPushed, false, "an id that can't be made");
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "aa", members: [member("bob")] }], { muted: new Set(["g1|bob"]) }).allPushed, false, "a muted member");
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "aa", members: [member("bob")] }], { notify: { g1: "muted" } }).allPushed, false, "a muted group");
  assert.equal(make([{ groupId: "g1", blindingKeyHex: "aa", members: [member("bob")] }], { notify: { g1: "mentions" } }).allPushed, true, "mentions-only is still pushed");
  const configured = app.slice(app.indexOf("  pushCoversGroups: () => {"), app.indexOf("  pushCoversGroups: () => {") + 400);
  assert.match(configured, /const streams = webPushGroupStreams\(\);\n\s*return streams\.allPushed && new Set\(streams\.ids\)\.size <= PUSH_LIMITS\.groups;/);
  assert.equal(PUSH_LIMITS.groups, 256);
});

// --- ui/broadcasts.js under node -----------------------------------------------------------------------
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)); },
  removeItem: (key) => { storage.delete(key); },
};
const noop = () => {};
globalThis.window = globalThis;
globalThis.addEventListener = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop });
globalThis.document = {
  hidden: true, // keeps the closed-room sweep from fetching
  addEventListener: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ style: {}, dataset: {}, setAttribute: noop, addEventListener: noop, appendChild: noop, remove: noop, querySelector: () => null }),
  body: { appendChild: noop },
};
let indexerRows = () => [];
globalThis.fetch = async (url) => {
  const href = String(url);
  if (href.includes("/get-broadcasts")) {
    const body = JSON.stringify({ messages: indexerRows(new URL(href).searchParams.get("channel")), hasMore: false });
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => body, json: async () => JSON.parse(body) };
  }
  return { ok: false, status: 404, headers: { get: () => null }, text: async () => "", json: async () => ({}) };
};
const engine = { address: "kaspa:qwalletone", onConnectionState: noop, onBroadcastBlockHits: noop, setBroadcastScanChannels: noop };
const scoped = (key) => (engine.address ? `acct:${engine.address}:${key}` : key);
// a room of your own (a featured one isn't listed unless switched on)
localStorage.setItem(scoped("kachat-broadcast-channels-v1"), JSON.stringify(["my-room"]));
const rooms = await import("../ui/broadcasts.js");
rooms.initBroadcasts({
  engine, accountScopedKey: scoped, escapeHtml: (v) => String(v), shortAddress: (a) => String(a).slice(0, 12),
  onUnreadChanged: noop, onRoomRemoved: noop, blockedAccounts: () => [],
});
const SENDER = "kaspa:qzk2jrk7wq3zdw2n0260v87fglky82cg5u3pwy73wpktk3u864yecm5djll40";
const txid = (n) => n.toString(16).padStart(64, "0");
const ROOM = "my-room";
const row = (n, blockTime = Date.now() - 1000) => ({ txId: txid(n), channel: ROOM, senderAddress: SENDER, content: `m${n}`, blockTime });

await test("#3 a second push with another txid waits for its own message", async () => {
  let asked = 0;
  indexerRows = (channel) => {
    if (channel !== ROOM) return [];
    asked += 1;
    // the first push's message at once, the second's only from the third ask
    return asked < 3 ? [row(101)] : [row(101), row(102)];
  };
  const first = rooms.fetchRoomBeforePushBanner(ROOM, txid(101));
  const second = rooms.fetchRoomBeforePushBanner(ROOM, txid(102));
  assert.equal(await first, true);
  const askedWhenFirst = asked;
  assert.equal(await second, true);
  assert.ok(asked >= 3 && asked > askedWhenFirst, "kept asking for the second push's message");
});

await test("#3 the second push's wait extends the fetch past the first's", async () => {
  let asked = 0;
  indexerRows = (channel) => {
    if (channel !== ROOM) return [];
    asked += 1;
    return asked < 3 ? [] : [row(202)];
  };
  const started = Date.now();
  const first = rooms.fetchRoomBeforePushBanner(ROOM, txid(201), { timeoutMs: 900 });
  const second = rooms.fetchRoomBeforePushBanner(ROOM, txid(202), { timeoutMs: 4000 });
  assert.equal(await first, false, "the first one's message never came");
  assert.ok(Date.now() - started < 1500, "and it gave up on its own time");
  assert.equal(await second, true, "the second one's came after the first gave up");
});

await test("#7 a row indexed late, before the read marker, is unread", () => {
  const { lateArrivals } = rooms;
  const now = 1_000_000_000_000;
  const existing = [{ txId: "a", blockTime: now - 600_000 }, { txId: "b", blockTime: now - 60_000 }];
  const marker = now - 60_000;
  const late = lateArrivals({ existing, marker, me: "me", rows: [
    { txId: "late", senderAddress: "x", blockTime: now - 120_000 },     // inside what the room holds, before the marker
    { txId: "new", senderAddress: "x", blockTime: now },                  // after the marker: counted by block time anyway
    { txId: "old", senderAddress: "x", blockTime: now - 900_000 },        // older than the room holds: history paged in
    { txId: "mine", senderAddress: "me", blockTime: now - 120_000 },      // your own
    { txId: "b", senderAddress: "x", blockTime: now - 60_000 },           // already here
  ] });
  assert.deepEqual(late, ["late"]);
  // K's window: 10 minutes behind the marker at most
  const wide = [{ txId: "a", blockTime: now - 3600_000 }];
  assert.deepEqual(lateArrivals({ existing: wide, marker: now, me: "me", rows: [{ txId: "ten", senderAddress: "x", blockTime: now - 9 * 60_000 }, { txId: "eleven", senderAddress: "x", blockTime: now - 11 * 60_000 }] }), ["ten"]);
  assert.deepEqual(lateArrivals({ existing: [], marker, rows: [{ txId: "x", blockTime: now - 1 }] }), [], "a room's first pass is history");
  assert.deepEqual(lateArrivals({ existing, marker: null, rows: [{ txId: "x", blockTime: now - 120_000 }] }), [], "never read: from now");
  assert.deepEqual(lateArrivals({ existing: [{ txId: "a", blockTime: now - 10 * 3600_000 }], marker: now, rows: [{ txId: "x", blockTime: now - 5 * 3600_000 }] }), [], "hours behind: history");
  const unread = fnSource(roomsSource, "unreadFor");
  assert.match(unread, /if \(Number\(m\.blockTime \|\| 0\) <= marker && !late\.has\(m\.txId\)\) continue;/);
  assert.match(fnSource(roomsSource, "markChannelRead"), /delete lateUnread\[channel\];/);
  const merge = fnSource(roomsSource, "mergeMessages");
  assert.ok(merge.indexOf("lateUnread[channel] = ") < merge.indexOf("markChannelRead(channel)"), "recorded before the open room reads it");
});

await test("#7 in the room: a late row counts as unread until the room is read", async () => {
  const room = () => rooms.chatListRooms().find((r) => r.name === ROOM);
  const t = Date.now();
  indexerRows = (channel) => (channel === ROOM ? [row(401, t - 5000), row(402, t - 1000)] : []);
  assert.equal(await rooms.fetchRoomBeforePushBanner(ROOM, txid(402), { timeoutMs: 1000 }), true);
  rooms.markBroadcastRooms([ROOM], true);
  assert.equal(room().unread, 0, "read up to the newest");
  // the indexer serves, late, a row whose block time is before the newest one read
  indexerRows = (channel) => (channel === ROOM ? [row(401, t - 5000), row(402, t - 1000), row(403, t - 3000)] : []);
  assert.equal(await rooms.fetchRoomBeforePushBanner(ROOM, txid(403), { timeoutMs: 1000 }), true);
  assert.equal(room().unread, 1, "the late row is unread");
  assert.equal(room().unread, 1, "counted once");
  rooms.markBroadcastRooms([ROOM], true);
  assert.equal(room().unread, 0, "read");
});

// --- ui/app.js wiring ------------------------------------------------------------------------------------
await test("#2 rooms and groups feed their own kind's proof", () => {
  const merge = fnSource(roomsSource, "mergeMessages");
  assert.match(merge, /for \(const row of observable\) if \(roomPushCovers\(row\.channel, registered\)\) pushPollGate\.observeIncoming\(row\.txId, "room", Number\(row\.blockTime\) \|\| 0\);/);
  assert.match(merge, /const observable = freshIncoming\.filter\(\(row\) => !hiddenHere\.has\(row\.senderAddress\)/);
  const group = fnSource(app, "observeGroupPush");
  assert.match(group, /pushPollGate\.observeIncoming\(txId, "group", Number\(createdAt\) \|\| 0\);/);
  for (const part of ['getGroupNotify(groupId) === "muted"', "isGroupMemberMuted(groupId, senderAddress)", "isGroupMemberHidden(groupId, senderAddress)", "learnedAt"]) assert.ok(group.includes(part), part);
  assert.match(app, /maybeNotifyGroupIncoming\(decoded\.groupId,[^\n]*\n\s*observeGroupPush\(decoded\.groupId, decoded\.senderAddress, decoded\.txId, createdAt\);/);
  assert.match(fnSource(app, "maybeNotifyIncoming"), /pushPollGate\.observeIncoming\(notificationKeyForMessage\(message\)\);/);
  const onPush = app.slice(app.indexOf("  onPush: (data = {}) => {"), app.indexOf("  onRoomPush:"));
  assert.ok(onPush.indexOf("pushPollGate.heard(data.txId);") >= 0 && onPush.indexOf("pushPollGate.heard(data.txId);") < onPush.indexOf('if (data.type === "broadcast")'), "chat, room and group pushes are heard");
});

await test("#3 a room push opens its room's window; the sweep reads a forced room", () => {
  const onPush = app.slice(app.indexOf("  onPush: (data = {}) => {"), app.indexOf("  onRoomPush:"));
  const broadcast = onPush.slice(onPush.indexOf('if (data.type === "broadcast") {'));
  assert.ok(broadcast.indexOf("pushPollGate.pushed(data.type, data.channel);") >= 0);
  assert.ok(broadcast.indexOf("pushPollGate.pushed(data.type, data.channel);") < broadcast.indexOf("return;"), "before the room branch returns");
  assert.match(fnSource(roomsSource, "sweepClosedRooms"), /!pushPollGate\.roomForced\(name\)\) continue;/);
});

await test("#5 the sweep clears a failed turn", () => {
  const sweep = fnSource(app, "refreshAllConversations");
  assert.match(sweep, /catch \(error\) \{ pushPollGate\.turnFailed\("inbox"\); appendEngineLog\(`Inbox sync failed/);
  assert.match(sweep, /catch \(error\) \{ pushPollGate\.turnFailed\("groups"\); appendEngineLog\(`Group sync failed/);
  assert.match(fnSource(app, "syncGroupsNow"), /try \{ result = await mgr\.syncGroups\(\); \} catch \{ pushPollGate\.turnFailed\("groups"\); return 0; \}/);
  assert.match(fnSource(roomsSource, "sweepClosedRooms"), /\} catch \{\n[^\n]*\n\s*sweptRooms\.delete\(name\);/);
});

await test("#6 on screen means in front; coming back reads the open chat", () => {
  assert.match(app, /function chatOnScreen\(id\) \{ return Boolean\(id\) && id === activeConversationId && currentAppTab === "chats" && appIsInFront\(\); \}/);
  assert.match(app, /function groupOnScreen\(id\) \{ return Boolean\(id\) && id === activeGroupId && currentAppTab === "chats" && appIsInFront\(\); \}/);
  assert.match(fnSource(app, "markOpenChatsRead"), /if \(currentAppTab !== "chats" \|\| !appIsInFront\(\)\) return;/);
  assert.match(app, /document\.addEventListener\("visibilitychange", \(\) => \{ if \(document\.visibilityState === "visible"\) \{ try \{ markOpenChatsRead\(\); \}/);
  assert.match(app, /window\.addEventListener\("focus", \(\) => \{ try \{ markOpenChatsRead\(\); \}/);
  // the hidden/unfocused case, run
  const fns = new Function("scope", `with (scope) { ${fnSource(app, "chatOnScreen")}\n${fnSource(app, "groupOnScreen")}\n return { chatOnScreen, groupOnScreen }; }`);
  const scope = { activeConversationId: "c", activeGroupId: "g", currentAppTab: "chats", front: true, appIsInFront: () => scope.front };
  const { chatOnScreen, groupOnScreen } = fns(scope);
  assert.equal(chatOnScreen("c"), true);
  scope.front = false;
  assert.equal(chatOnScreen("c"), false, "hidden tab or minimized window: unread");
  assert.equal(groupOnScreen("g"), false);
});

await test("#8 the app icon counts the dock's chats (one filter), plus the rooms", () => {
  const badge = fnSource(app, "scheduleAppBadgeUpdate");
  assert.match(badge, /total \+= chatsTabUnreadTotal\(\);\n\s*total \+= publicRoomUnreadCount\(\);/);
  assert.doesNotMatch(badge, /chatListConversationsForPush\(\)/);
  assert.doesNotMatch(fnSource(app, "chatsTabUnreadTotal"), /isKachatBot/, "bot chats count, as on K");
});

await test("#9 Load earlier holds the room's bottom pin", () => {
  assert.match(fnSource(roomsSource, "loadEarlierRoomMessages"), /roomBodyEl\.dispatchEvent\(new Event\("kachat:pin-hold"\)\);[\s\S]*renderRoom\(\);/);
  const pinSrc = fnSource(app, "keepChatPinnedWhileGrowing");
  assert.match(pinSrc, /area\.addEventListener\("kachat:pin-hold", \(\) => \{ hold\(\); release\(\); \}\);/);
  // run it: a short room at its end, earlier rows added above after a keyboard press
  const listeners = {};
  let observer = null;
  const frames = [];
  const timers = [];
  const area = {
    scrollTop: 0, clientHeight: 500, scrollHeight: 500,
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent(event) { for (const fn of listeners[event.type] || []) fn(event); },
  };
  const run = new Function("scope", `with (scope) { ${pinSrc}\n return keepChatPinnedWhileGrowing; }`);
  const keepChatPinnedWhileGrowing = run({
    window: { requestAnimationFrame: (fn) => frames.push(fn), clearTimeout: noop, setTimeout: (fn) => { timers.push(fn); return timers.length; } },
    MutationObserver: class { constructor(fn) { observer = fn; } observe() {} },
  });
  keepChatPinnedWhileGrowing(area);
  // the loader: hold, then the rows above and the place kept
  area.dispatchEvent({ type: "kachat:pin-hold" });
  area.scrollHeight = 3000;
  area.scrollTop = 2500;
  observer();
  while (frames.length) frames.shift()();
  assert.equal(area.scrollTop, 2500, "kept in place, not pulled to the newest");
  while (timers.length) timers.shift()();
  // later growth at the end still pins
  area.scrollTop = 2500;
  area.scrollHeight = 3200;
  observer();
  while (frames.length) frames.shift()();
  assert.equal(area.scrollTop, 3200, "a new row at the end still pins");
});

console.log(`test-audit-2026-11-29-push: ${passed} passed`);
// ui/broadcasts.js keeps its hourly timers
process.exit(0);
