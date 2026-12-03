// K iOS e0ecf6ec (audit 2026-11-29, AUDIT_2026-11-29.md), the chats / groups / rooms / Posts side
// that K Desktop's own Build 379 didn't already cover:
//  - a pushed room is read on every beat until its message is in, about 30 s (35 s, 65 s on an
//    expensive connection), its bell off too; a room just joined from Add Public Chat reads its newest
//    page at once;
//  - groups: invite answers stop on an account switch; leftover sends settle as Not confirmed, not
//    Failed, and a delivered copy still takes their place;
//  - a Failed 1:1 row is taken over only by a copy within 5 minutes of it;
//  - the whole-history window (jump to the start) stops at 20,000 rows or about 48 MB;
//  - the message indexer's network-change grace is 2 minutes on cellular;
//  - Posts off: a countdown's timer never fires an action, no outage line or probe; scheduled posts
//    check the account after the mention lookup, and a cancel across a switch leaves its own
//    account's list;
//  - session caches capped: link-preview failure counts and KaPost link cards.
// Pure modules and the group store under node, then source checks. Run from the repo root:
//
//   node tools/test-ios-e0ecf6ec-chats.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
globalThis.localStorage = new MemoryStorage();

const { createPushPollGate, roomPushWindowMs, ROOM_PUSH_WINDOW_MIN_MS, PUSH_FORCE_WINDOW_MS } = await import("../ui/push-poll-gate.js");
const { undeliveredRowFor, settleLeftoverGroupRows, isLeftoverSend, FAILED_ROW_TAKEOVER_WINDOW_MS, GROUP_UNCONFIRMED } = await import("../ui/leftover-sends.js");
const { fullHistoryWindow, FULL_HISTORY_MAX_ROWS, FULL_HISTORY_MAX_BYTES } = await import("../ui/chat-history-cap.js");
const { indexerFetchOutcome, networkChangeGraceMs, INDEXER_NETWORK_CHANGE_GRACE_MS, INDEXER_CELLULAR_CHANGE_GRACE_MS } = await import("../engine/indexer-health.js");
const G = await import("../engine/group.js");
const { GroupManager, GROUP_INVITE_ANSWERS_KEY } = await import("../engine/group-store.js");

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const rooms = read("ui/broadcasts.js");
const kaposts = read("ui/kaposts.js");
const groupStore = read("engine/group-store.js");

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
const txid = (n) => n.toString(16).padStart(64, "0");

// --- pushed rooms -----------------------------------------------------------------------------------
function gateWith(beat = 30_000) {
  let t = 1_000_000_000_000;
  const gate = createPushPollGate({ now: () => t, beatMs: () => beat, setTimer: () => 0, listen: false });
  gate.configure({ operational: () => true, account: () => "kaspa:me", arrived: async () => false, pushCoversGroups: () => true });
  return { gate, advance(ms) { t += ms; } };
}

await test("a pushed room's window: a beat fits inside it, plus 5 s (K pushedRoomWindowLength)", () => {
  assert.equal(ROOM_PUSH_WINDOW_MIN_MS, 30_000);
  assert.equal(roomPushWindowMs(30_000), 35_000);
  assert.equal(roomPushWindowMs(60_000), 65_000, "an expensive connection's 60 s beat");
  assert.equal(roomPushWindowMs(10_000), 35_000);
  assert.ok(roomPushWindowMs(30_000) > PUSH_FORCE_WINDOW_MS, "longer than the other kinds' 20 s");
});

await test("a pushed room is read until its message is in, or the window ends", () => {
  const h = gateWith();
  h.gate.pushed("broadcast", "#Kaspa", txid(1).toUpperCase());
  assert.equal(h.gate.roomForced("kaspa"), true);
  h.gate.roomArrived("kaspa", () => false);
  h.advance(30_000);
  assert.equal(h.gate.roomForced("kaspa"), true, "still waiting at 30 s");
  h.gate.roomArrived("kaspa", (id) => id === txid(1));
  assert.equal(h.gate.roomForced("kaspa"), false, "ended once its message is in");

  h.gate.pushed("broadcast", "kaspa", txid(2));
  h.advance(20_000);
  h.gate.pushed("broadcast", "kaspa", txid(3)); // extends it, and waits for both
  h.gate.roomArrived("kaspa", (id) => id === txid(2));
  h.advance(30_000);
  assert.equal(h.gate.roomForced("kaspa"), true, "extended by the second push, still waiting for it");
  h.gate.roomArrived("kaspa", (id) => id === txid(3));
  assert.equal(h.gate.roomForced("kaspa"), false);

  h.gate.pushed("broadcast", "kaspa");
  h.gate.roomArrived("kaspa", () => true);
  assert.equal(h.gate.roomForced("kaspa"), true, "a push with no txid keeps its window for its time");
  h.advance(35_000);
  assert.equal(h.gate.roomForced("kaspa"), false);
  h.gate.pushed("broadcast", "kaspa", "not-a-txid");
  h.gate.roomArrived("kaspa", () => true);
  assert.equal(h.gate.roomForced("kaspa"), true, "a txid of the wrong shape isn't waited for");
});

await test("on cellular the window is 65 s", () => {
  const h = gateWith(60_000);
  h.gate.pushed("broadcast", "kaspa", txid(4));
  h.advance(60_000);
  assert.equal(h.gate.roomForced("kaspa"), true);
  h.advance(5_000);
  assert.equal(h.gate.roomForced("kaspa"), false);
});

await test("the sweep reads a pushed room even with its bell off, and settles its window after each read", () => {
  const sweep = fnSource(rooms, "sweepClosedRooms");
  assert.match(sweep, /if \(name === activeChannel \|\| !isIndexerTrackedBroadcastChannel\(name\)\) continue;/);
  assert.match(sweep, /if \(!notifyByChannel\[name\] && !pushPollGate\.roomForced\(name\)\) continue;/);
  assert.match(sweep, /pushPollGate\.roomArrived\(name, \(txId\) => roomHoldsTxId\(name, txId\)\);/);
  const banner = fnSource(rooms, "fetchRoomBeforePushBanner");
  // opened after the not-joined / indexer-down returns, with the push's own txid
  assert.ok(banner.indexOf('pushPollGate.pushed("broadcast", name, wanted);') > banner.indexOf("if (isIndexerDown(roomIndexerBase(name))) return Promise.resolve(false);"));
  assert.match(fnSource(rooms, "runRoomPushFetch"), /pushPollGate\.roomArrived\(name, arrived\);/);
});

await test("a room joined from Add Public Chat reads its newest page at once, for that account, while joined", () => {
  const join = fnSource(rooms, "joinBroadcastRoom");
  assert.match(join, /const isNew = !joinedChannels\.includes\(name\);\n\s*addJoinedChannel\(name\);/);
  assert.match(join, /if \(isNew\) readJoinedRoomNow\(name\);/);
  const readNow = fnSource(rooms, "readJoinedRoomNow");
  assert.match(readNow, /isServiceBroadcastChannel\(name\)/);
  assert.match(readNow, /isIndexerDown\(roomIndexerBase\(name\)\)/);
  assert.match(readNow, /const generation = roomAccountGeneration;/);
  assert.match(readNow, /if \(generation !== roomAccountGeneration \|\| !joinedChannels\.includes\(name\)\) return;/);
  assert.match(readNow, /mergeMessages\(name, result\.messages\)/);
});

// --- groups: leftover sends, invite answers -----------------------------------------------------------
await test("a group send left by an ended run is Not confirmed, once; its delivered copy still takes its place", () => {
  const RUN = 1_700_000_000_000;
  const me = "kaspa:me";
  const mine = (m) => m.senderAddress === me;
  const rows = [{ id: "left", senderAddress: me, text: "hi", txId: null, status: "pending", createdAt: RUN - 1000 }];
  assert.equal(settleLeftoverGroupRows(rows, { mine, runStartedAt: RUN }), 1);
  assert.equal(rows[0].status, GROUP_UNCONFIRMED);
  assert.equal(GROUP_UNCONFIRMED, "unconfirmed", "the app's MESSAGE_STATUS_UNCONFIRMED");
  assert.equal(settleLeftoverGroupRows(rows, { mine, runStartedAt: RUN + 10_000 }), 0, "a later run leaves it as it is");
  assert.equal(isLeftoverSend(rows[0], { idOf: (m) => m.txId, runStartedAt: RUN }), true);
  const copy = { senderAddress: me, text: "hi", txId: "t", createdAt: RUN - 500 };
  assert.equal(undeliveredRowFor(rows, copy, { idOf: (m) => m.txId, mine, runStartedAt: RUN }), rows[0], "the copy finds it");
  const append = fnSource(app, "appendGroupMessage");
  assert.match(append, /if \(failedRow\?\.status === MESSAGE_STATUSES\.FAILED \|\| failedRow\?\.status === MESSAGE_STATUS_UNCONFIRMED\) \{\n\s*list\.splice\(list\.indexOf\(failedRow\), 1\);/);
});

await test("group invite answers stop on an account switch, and nothing is written into the other account", async () => {
  const KEY = (n) => n.toString(16).padStart(64, "0");
  const A = { address: "kaspa:qzanswerer-a", key: KEY(0xa1) };
  const B = { address: "kaspa:qzanswerer-b", key: KEY(0xb2) };
  const admin = G.bytesToHex(G.xOnlyPublicKey(KEY(0xad)));
  const keys = [G.groupInviteKey(KEY(0x11), admin), G.groupInviteKey(KEY(0x22), admin)];
  localStorage.setItem(GROUP_INVITE_ANSWERS_KEY, JSON.stringify({ [A.address]: { accepted: keys, published: [], statusOutbox: [] } }));
  const sends = [];
  const engine = {
    address: A.address, privateKeyHex: A.key, log() {},
    async encryptGroupControl() { return "aa"; },
    async sendGroupPayload(payload, options = {}) {
      sends.push({ from: engine.address, ownerAddress: options.ownerAddress });
      // the account changes while the first answer is on its way
      engine.address = B.address;
      engine.privateKeyHex = B.key;
      return { txids: ["tx"] };
    },
  };
  const manager = new GroupManager(engine);
  await manager._publishGroupAnswers();
  assert.equal(sends.length, 1, "the second answer never goes out as the new account");
  assert.equal(sends[0].ownerAddress, A.address, "the send names its account, which the engine checks after connecting");
  const stored = JSON.parse(localStorage.getItem(GROUP_INVITE_ANSWERS_KEY));
  assert.deepEqual(stored[A.address].published, [], "not written after the switch");
  assert.equal(stored[B.address], undefined, "nor into the new account's answers");

  const publish = groupStore.slice(groupStore.indexOf("async _publishGroupAnswers()"), groupStore.indexOf("async _sendMemberStatus("));
  assert.equal((publish.match(/if \(!stillOwner\(\)\) return;/g) || []).length, 7, "before each send and before each write, in all three loops");
  assert.match(groupStore, /async _sendMemberStatus\(status, \{ groupId, rootHex, blindingHex, epoch, deviceId, counter, owner = null \}\) \{\n[^\n]*\n\s*if \(owner != null && this\.walletAddress !== owner\) throw new Error\(SEND_ACCOUNT_CHANGED\);/);
});

await test("an unknown group send outcome is never retried as a new transaction (already on Desktop)", () => {
  const control = groupStore.slice(groupStore.indexOf("async _sendControlToMember("), groupStore.indexOf("async addMember("));
  assert.match(control, /if \(error\?\.code === SEND_OUTCOME_UNKNOWN\) throw error;/);
  assert.match(fnSource(app, "sendGroupRowsInOrder"), /const unknown = error\?\.code === SEND_OUTCOME_UNKNOWN;/);
});

// --- 1:1 Failed rows ---------------------------------------------------------------------------------
await test("a Failed 1:1 row is taken over only by a copy within 5 minutes of it", () => {
  assert.equal(FAILED_ROW_TAKEOVER_WINDOW_MS, 5 * 60 * 1000);
  const RUN = 1_700_000_000_000;
  const opts = { runStartedAt: RUN, failedWindowMs: FAILED_ROW_TAKEOVER_WINDOW_MS };
  const failed = { id: "f", direction: "outgoing", text: "gm", status: "failed", createdAt: RUN + 60_000 };
  const near = { direction: "outgoing", text: "gm", txid: "t1", createdAt: RUN + 60_000 + 4 * 60_000 };
  const far = { direction: "outgoing", text: "gm", txid: "t2", createdAt: RUN + 60_000 + 6 * 60 * 60_000 };
  assert.equal(undeliveredRowFor([failed], near, opts), failed);
  assert.equal(undeliveredRowFor([failed], far, opts), null, "an identical message hours later is another message");
  assert.equal(undeliveredRowFor([failed], far, { runStartedAt: RUN }), failed, "without the window (groups), as before");
  const mempool = { direction: "outgoing", text: "gm", txid: "t3", createdAt: 0 };
  assert.equal(undeliveredRowFor([failed], mempool, { ...opts, now: RUN + 62_000 }), failed, "a copy with no time yet counts as now");
  assert.equal(undeliveredRowFor([failed], mempool, { ...opts, now: RUN + 60 * 60_000 }), null);
  const leftover = { id: "l", direction: "outgoing", text: "gm", status: "pending", createdAt: RUN - 3 * 60 * 60_000 };
  assert.equal(undeliveredRowFor([leftover], far, opts), leftover, "a row left by an ended run isn't Failed yet: unchanged");
  assert.match(app, /undeliveredRowFor\(conversationEntry\.messages, message, \{ failedWindowMs: FAILED_ROW_TAKEOVER_WINDOW_MS \}\)/);
  assert.match(app, /import \{ FAILED_ROW_TAKEOVER_WINDOW_MS \} from "\.\/leftover-sends\.js";/);
});

// --- whole history ------------------------------------------------------------------------------------
await test("the whole-history window stops at 20,000 rows or about 48 MB", () => {
  assert.equal(FULL_HISTORY_MAX_ROWS, 20_000);
  assert.equal(FULL_HISTORY_MAX_BYTES, 48 * 1024 * 1024);
  const small = Array.from({ length: 30_000 }, (_, i) => ({ text: `m${i}` }));
  assert.equal(fullHistoryWindow(small), 20_000);
  assert.equal(fullHistoryWindow(small.slice(0, 500)), 500, "a short chat shows all of it");
  const photos = Array.from({ length: 10 }, () => ({ text: "x".repeat(1000) }));
  assert.equal(fullHistoryWindow(photos, { maxBytes: 3500 }), 3, "the newest rows that fit");
  assert.equal(fullHistoryWindow([{ text: "x".repeat(5000) }], { maxBytes: 100 }), 1, "at least the newest row");
  assert.equal(fullHistoryWindow([{ text: "é" }, { text: "€" }], { maxBytes: 3 }), 1, "UTF-8 bytes, as K counts them");
  assert.equal(fullHistoryWindow([]), 1);
  assert.match(app, /messageWindowByThread\.set\(`c:\$\{conversationEntry\.id\}`, fullHistoryWindow\(conversationEntry\.messages\)\);/);
  assert.match(app, /messageWindowByThread\.set\(`g:\$\{activeGroupId\}`, fullHistoryWindow\(groupMessages\(activeGroupId\)\)\);/);
  assert.ok(!app.includes("Number.MAX_SAFE_INTEGER);\n    render"), "no unlimited window left");
});

// --- indexer grace ------------------------------------------------------------------------------------
await test("the indexer ignores failures for 30 s after a network change, 2 minutes on cellular", () => {
  assert.equal(INDEXER_NETWORK_CHANGE_GRACE_MS, 30_000);
  assert.equal(INDEXER_CELLULAR_CHANGE_GRACE_MS, 120_000);
  assert.equal(networkChangeGraceMs({}), 30_000, "no Network Information API");
  assert.equal(networkChangeGraceMs({ connection: { type: "wifi" } }), 30_000);
  assert.equal(networkChangeGraceMs({ connection: { type: "cellular" } }), 120_000);
  assert.equal(networkChangeGraceMs({ connection: { saveData: true } }), 120_000, "Save-Data is expensive too, as the beat reads it");
  const error = new TypeError("Failed to fetch");
  const o = (args) => indexerFetchOutcome({ offline: false, error, ...args });
  assert.equal(o({ sinceNetworkChangeMs: 90_000, graceMs: 120_000 }), "inconclusive");
  assert.equal(o({ sinceNetworkChangeMs: 90_000, graceMs: 30_000 }), "down");
  assert.equal(o({ sinceNetworkChangeMs: 130_000, graceMs: 120_000 }), "down");
  assert.equal(indexerFetchOutcome({ offline: false, response: { status: 503 }, sinceNetworkChangeMs: 0, graceMs: 120_000 }), "down", "an HTTP answer still counts");
});

// --- Posts off, scheduled posts -----------------------------------------------------------------------
await test("Posts off: a countdown's timer never fires its action; no outage line or probe", () => {
  const schedule = fnSource(kaposts, "scheduleUndoable");
  assert.ok(schedule.indexOf("if (!postsFeatureOn()) return;") >= 0 && schedule.indexOf("if (!postsFeatureOn()) return;") < schedule.indexOf("ownedAction();\n  }, UNDO_DELAY_MS);"));
  assert.match(fnSource(kaposts, "renderStatus"), /const down = postsFeatureOn\(\) && !kapostsUnavailableHere\(\) && kaPostIndexerIsDown\(\);/);
  // already on Desktop: switching off cancels the countdowns; User Info asks for no follow counts
  assert.match(fnSource(kaposts, "kaPostsFeatureChanged"), /cancelAllUndoables\(\);/);
  assert.match(app, /const noPosts = isBot \|\| !postsFeatureOn\(\);/);
  assert.match(app, /loadChatInfoFollowCounts\(contact\.address, noPosts\);/);
});

await test("a scheduled post checks its account after the mention lookup; a cancel leaves its own account's list", () => {
  const later = fnSource(kaposts, "scheduleForLater");
  const lookup = later.indexOf("const mentionedPubkeys = await mentionedPubkeysFor(text);");
  assert.ok(lookup >= 0);
  assert.ok(later.indexOf("if (!owner.still()) {", lookup) > lookup && later.indexOf("if (!owner.still()) {", lookup) < later.indexOf("built = await buildScheduledPost("));
  const cancel = fnSource(kaposts, "cancelScheduledPost");
  assert.match(cancel, /const owner = deps\?\.engine\?\.address \|\| "";\n\s*const generation = scheduledGeneration;/);
  assert.match(cancel, /remove: \(entry\) => removeScheduledEntry\(entry\.id, \{ owner, generation \}\),/);
  assert.match(cancel, /savePendingScheduledCancels\(\[\.\.\.pendingScheduledCancels\(owner \|\| undefined\), txId\], owner \|\| undefined\)/);
  const remove = fnSource(kaposts, "removeScheduledEntry");
  assert.match(remove, /deps\.accountScopedKey\(SCHEDULED_KEY, owner\)/);
});

// --- session caches -----------------------------------------------------------------------------------
await test("link-preview failure counts and KaPost link cards are capped for the session", () => {
  assert.match(app, /import \{ setCapped \} from "\.\/capped-map\.js";/);
  assert.match(fnSource(app, "resolveLinkPreview"), /setCapped\(linkPreviewFailCounts, url, attempts\);/);
  assert.match(fnSource(app, "resolveKaPostWebPreview"), /if \(data\) setCapped\(kapostPreviewCache, url, data\);/);
});

console.log(`\n${passed} passed`);
