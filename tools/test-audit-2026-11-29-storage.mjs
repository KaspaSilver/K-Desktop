// node tools/test-audit-2026-11-29-storage.mjs - audit 2026-11-29, storage and several tabs:
//   1. The group messages, seen ids, reactions and edits were one stored value for every account,
//      cached per tab and written back whole: two tabs on two accounts overwrote each other's
//      buckets, and a pending save could put back an account deleted in another tab. Each wallet's
//      bucket is its own account-scoped key now (engine/wallet-bucket-store.js), a save writes only
//      what this page changed, the old value is split once, and Delete Account forgets them.
//   2. A tab paused for another tab on the same account kept sweeping and writing: its loops stop,
//      the sync entry points return, and the chat storage drops its writes (pauseChatStorageWrites).
//   3. ui/storage.js: a failed flush re-queued an older value over a newer one taken by a flush
//      started meanwhile, scheduled no retry, and a later flush's success dropped the emergency
//      localStorage copies while the failed values were still unwritten.
//   4. Web Push: two tabs on two accounts moved the browser's one registration back and forth
//      every minute. One tab owns it (ui/web-push-owner.js): the newest signed-in tab, once.
// Pure modules run for real (the chat storage on an in-memory IndexedDB); app.js and web-push.js
// wiring is checked from source. Nothing leaves the machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const webPush = readFileSync(new URL("../ui/web-push.js", import.meta.url), "utf8");
const groupStoreSource = readFileSync(new URL("../engine/group-store.js", import.meta.url), "utf8");

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
}
const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `found ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `found ${end} after ${start}`);
  return source.slice(from, to);
};

// ---- browser stubs ------------------------------------------------------------------------------
class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define("localStorage", new MemoryStorage());

// An IndexedDB with one "kv" store. Readwrite transactions finish in the order they were created
// (as the spec runs overlapping ones); `failNext` makes the next N writes abort.
const idb = { data: new Map(), failNext: 0, tail: Promise.resolve() };
function fakeTransaction() {
  const writes = [];
  const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
  const keysRequest = {};
  const valuesRequest = {};
  tx.objectStore = () => ({
    put: (value, key) => writes.push([key, value]),
    delete: (key) => writes.push([key, undefined]),
    getAllKeys: () => keysRequest,
    getAll: () => valuesRequest,
  });
  const fail = idb.failNext > 0;
  if (fail) idb.failNext -= 1;
  idb.tail = idb.tail.then(() => new Promise((resolve) => setTimeout(resolve, 5))).then(() => {
    if (fail) { tx.error = new Error("QuotaExceededError"); tx.onerror?.(); return; }
    for (const [key, value] of writes) { if (value === undefined) idb.data.delete(key); else idb.data.set(key, value); }
    keysRequest.result = [...idb.data.keys()];
    valuesRequest.result = [...idb.data.values()];
    tx.oncomplete?.();
  });
  return tx;
}
define("indexedDB", {
  open() {
    const request = {};
    setTimeout(() => {
      request.result = { objectStoreNames: { contains: () => true }, createObjectStore() {}, transaction: fakeTransaction, close() {} };
      request.onsuccess?.();
    }, 0);
    return request;
  },
});

const storage = await import("../ui/storage.js");
const { createWalletBucketStore, walletBucketKey, walletOfBucketKey } = await import("../engine/wallet-bucket-store.js");
const { webPushOwnerDecision, webPushOwnerIsLive, parseWebPushOwner, WEB_PUSH_OWNER_TTL_MS, WEB_PUSH_OWNER_HEARTBEAT_MS } = await import("../ui/web-push-owner.js");
const { setGroupBulkStorage, createGroupManager, GROUP_SEEN_MSG_KEY } = await import("../engine/group-store.js");

const PREFIX = "kachat-account-data-v1";
const BASE = "kachat-group-messages-v1";
const X = "kaspa:qx";
const Y = "kaspa:qy";
const Z = "kaspa:qz";

/** A shared backing store and one tab's view of it: a cache filled once (as initChatStorage does),
 *  writes going to both. */
function tabView(backing) {
  const cache = new Map(backing);
  const sets = [];
  return {
    cache, sets,
    storage: {
      get: (key) => (cache.has(key) ? cache.get(key) : null),
      set: (key, value) => { cache.set(key, value); backing.set(key, value); sets.push(key); },
      remove: (key) => { cache.delete(key); backing.delete(key); },
      keys: () => [...cache.keys()],
    },
  };
}

// ---- 1. per-wallet group stores ------------------------------------------------------------------
await test("#1 keys: the account-scoped form Delete Account sweeps; the wallet read back with its colon", () => {
  assert.equal(walletBucketKey(PREFIX, BASE, X), `${PREFIX}:${X}:${BASE}`);
  assert.equal(walletOfBucketKey(PREFIX, BASE, `${PREFIX}:${X}:${BASE}`), X);
  assert.equal(walletOfBucketKey(PREFIX, BASE, `${PREFIX}:${X}:kachat-shell-step25-state`), "");
  assert.equal(walletOfBucketKey(PREFIX, BASE, BASE), "");
});

await test("#1 the old single value is split once; a wallet that already has its own key keeps it", () => {
  const backing = new Map([
    [BASE, JSON.stringify({ [X]: { g1: [{ id: "old-x" }] }, [Y]: { g2: [{ id: "y" }] }, bad: [1] })],
    [walletBucketKey(PREFIX, BASE, X), JSON.stringify({ g1: [{ id: "newer-x" }] })],
  ]);
  const tab = tabView(backing);
  const store = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: tab.storage });
  const all = store.loadAll();
  assert.deepEqual(all, { [X]: { g1: [{ id: "newer-x" }] }, [Y]: { g2: [{ id: "y" }] } });
  assert.equal(backing.has(BASE), false, "the old value goes once split");
  assert.equal(JSON.parse(backing.get(walletBucketKey(PREFIX, BASE, Y))).g2[0].id, "y");
  assert.equal(backing.has(walletBucketKey(PREFIX, BASE, "bad")), false, "a bucket that is not a map is not kept");
});

await test("#1 two tabs on two accounts: each writes only its own bucket, neither loses the other's", () => {
  const backing = new Map([[BASE, JSON.stringify({ [X]: { g: ["x0"] }, [Y]: { g: ["y0"] } })]]);
  const tabA = tabView(backing);
  const tabB = tabView(backing);
  const storeA = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: tabA.storage });
  const storeB = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: tabB.storage });
  const allA = storeA.loadAll();
  const allB = storeB.loadAll();
  tabA.sets.length = 0; // past the one-time split
  allA[X].g.push("x1");
  allB[Y].g.push("y1");
  storeA.saveAll(allA);
  storeB.saveAll(allB);
  allA[X].g.push("x2");
  storeA.saveAll(allA);
  assert.deepEqual(JSON.parse(backing.get(walletBucketKey(PREFIX, BASE, X))).g, ["x0", "x1", "x2"]);
  assert.deepEqual(JSON.parse(backing.get(walletBucketKey(PREFIX, BASE, Y))).g, ["y0", "y1"], "tab A's stale copy of Y never went back");
  assert.ok(tabA.sets.every((key) => key !== walletBucketKey(PREFIX, BASE, Y)));
});

await test("#1 an account deleted in another tab is not written back by this tab's next save", () => {
  const backing = new Map([
    [walletBucketKey(PREFIX, BASE, X), JSON.stringify({ g: ["x"] })],
    [walletBucketKey(PREFIX, BASE, Y), JSON.stringify({ g: ["y"] })],
  ]);
  const tabA = tabView(backing);
  const tabB = tabView(backing);
  const storeA = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: tabA.storage });
  const storeB = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: tabB.storage });
  const allA = storeA.loadAll();
  storeB.loadAll();
  storeB.forget(Y); // Delete Account in tab B
  allA[X].g.push("x2");
  storeA.saveAll(allA); // tab A's pending flush, Y still in its memory
  assert.equal(backing.has(walletBucketKey(PREFIX, BASE, Y)), false);
  assert.deepEqual(JSON.parse(backing.get(walletBucketKey(PREFIX, BASE, X))).g, ["x", "x2"]);
});

await test("#1 a save writes nothing unchanged, skips a new empty bucket, and reports a failure after trying the rest", () => {
  const backing = new Map([[walletBucketKey(PREFIX, BASE, X), JSON.stringify({ g: [1] })]]);
  const tab = tabView(backing);
  const store = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: tab.storage });
  const all = store.loadAll();
  all[Z] = {};
  store.saveAll(all);
  assert.deepEqual(tab.sets, [], "nothing changed, nothing written");
  all[X].g.push(2);
  all[Y] = { g: [3] };
  const full = { ...tab.storage, set: (key, value) => { if (key.includes(X)) throw new Error("full"); tab.storage.set(key, value); } };
  const failing = createWalletBucketStore({ baseKey: BASE, prefix: PREFIX, storage: full });
  failing.loadAll();
  assert.throws(() => failing.saveAll(all), /full/);
  assert.ok(backing.has(walletBucketKey(PREFIX, BASE, Y)), "Y still written");
});

await test("#1 the group engine's seen ids go through the per-wallet store (loadMap / saveMap)", () => {
  assert.match(groupStoreSource, /if \(typeof bulkStorage\.loadMap === "function"\) return bulkStorage\.loadMap\(key\) \|\| \{\};/);
  assert.match(groupStoreSource, /if \(typeof bulkStorage\.saveMap === "function"\) bulkStorage\.saveMap\(key, map\);/);
  const backing = new Map([
    [walletBucketKey(PREFIX, GROUP_SEEN_MSG_KEY, X), JSON.stringify({ g1: { a: "t" }, g2: { b: "t" } })],
    [walletBucketKey(PREFIX, GROUP_SEEN_MSG_KEY, Y), JSON.stringify({ g1: { c: "t" } })],
  ]);
  const tab = tabView(backing);
  const store = createWalletBucketStore({ baseKey: GROUP_SEEN_MSG_KEY, prefix: PREFIX, storage: tab.storage });
  setGroupBulkStorage({ loadMap: () => store.loadAll(), saveMap: (key, map) => store.saveAll(map) });
  try {
    createGroupManager({ address: X })._dropSeenIds("g1");
  } finally { setGroupBulkStorage(null); }
  assert.deepEqual(JSON.parse(backing.get(walletBucketKey(PREFIX, GROUP_SEEN_MSG_KEY, X))), { g2: { b: "t" } });
  assert.deepEqual(tab.sets, [walletBucketKey(PREFIX, GROUP_SEEN_MSG_KEY, X)], "only the account's own key");
});

await test("#1 app.js: the four stores per wallet, Delete Account forgets them, logout and the deleted signal drop the cache", () => {
  assert.match(app, /const groupBucketStores = Object\.fromEntries\(CHAT_STORAGE_GLOBAL_KEYS\.map\(\(baseKey\) => \[baseKey, createWalletBucketStore\(\{/);
  assert.match(app, /prefix: ACCOUNT_DATA_PREFIX,/);
  assert.match(app, /groupMsgAllCache = groupBucketStores\[GROUP_MSG_KEY\]\.loadAll\(\);/);
  assert.match(app, /groupBucketStores\[GROUP_MSG_KEY\]\.saveAll\(groupMsgAllCache\);/);
  assert.match(app, /function loadGroupReactionsAll\(\) \{ try \{ return groupBucketStores\[GROUP_REACTIONS_KEY\]\.loadAll\(\);/);
  assert.match(app, /function saveGroupEditsAll\(all\) \{ try \{ groupBucketStores\[GROUP_EDITS_KEY\]\.saveAll\(all\);/);
  assert.doesNotMatch(app, /chatStorageSetSync\(GROUP_(MSG|REACTIONS|EDITS)_KEY/);
  const removal = between(app, "function removeAccountScopedLocalData(", "// Group notification modes are per account now");
  assert.match(removal, /store\.forget\(bucketKey\)/);
  assert.match(removal, /for \(const bucketKey of bucketKeys\) delete groupMsgAllCache\[bucketKey\];/);
  // per-wallet keys written while IndexedDB was out move into it at start
  assert.match(app, /\[\.\.\.CHAT_STORAGE_BASE_KEYS, \.\.\.CHAT_STORAGE_GLOBAL_KEYS\]\.some\(/);
  const logout = between(app, "async function performLogout(", "// Settings > Delete Account");
  assert.match(logout, /if \(stillSaved\) \{ try \{ flushPendingGroupMsgAll\(\); \}/);
  assert.match(logout, /if \(groupMsgSaveTimer\) \{ window\.clearTimeout\(groupMsgSaveTimer\); groupMsgSaveTimer = 0; \}\n\s+groupMsgAllCache = null;/);
  const signal = between(app, "const ACCOUNT_DELETED_SIGNAL_KEY", "// Log Out in another tab");
  assert.ok(signal.indexOf("groupMsgAllCache = null;") < signal.indexOf("removeAccountScopedLocalData(address)"));
});

// ---- 2. the paused tab writes nothing ------------------------------------------------------------
await test("#2 a tab paused for another tab stops its loops, its sync entry points and every writer", () => {
  const pause = between(app, "function pauseForOtherTab()", "function clearSessionActive()");
  assert.match(pause, /stateWritesPausedForOtherTab = true;[\s\S]*stopBackgroundWorkForOtherTab\(\);/);
  const stop = between(app, "function stopBackgroundWorkForOtherTab()", "function clearSessionActive()");
  assert.match(stop, /pauseChatStorageWrites\(\)/);
  assert.match(stop, /messageRefreshTimer, activeChatPollTimer/);
  assert.match(stop, /balanceRefreshTimer, retentionSweepTimer/);
  assert.match(stop, /window\.clearTimeout\(groupMsgSaveTimer\)/);
  for (const head of [
    "async function refreshAllConversations(",
    "async function syncGroupsNow(",
    "async function syncOneConversation(",
    "function persistAccountShellPreferences(",
    "function flushGroupMsgAll(",
  ]) {
    const body = app.slice(app.indexOf(head), app.indexOf(head) + 400);
    assert.match(body, /if \(stateWritesPausedForOtherTab\) return/, head);
  }
  const loop = between(app, "function startSweepLoop()", "function startActiveChatPoll()");
  assert.match(loop, /if \(stateWritesPausedForOtherTab\) \{ messageRefreshTimer = null; return; \}/);
  const poll = between(app, "function startActiveChatPoll()", "function renderTransportReadiness()");
  assert.match(poll, /if \(stateWritesPausedForOtherTab\) return;/);
  assert.match(app, /retentionSweepTimer = window\.setInterval\(\(\) => \{\n\s+if \(stateWritesPausedForOtherTab\) return;/);
});

// ---- 3. ui/storage.js flushes --------------------------------------------------------------------
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let successes = 0;
let failures = 0;
storage.setChatStorageFlushSuccessHandler(() => { successes += 1; });
storage.setChatStorageFlushErrorHandler(() => { failures += 1; });
assert.deepEqual(await storage.initChatStorage({}), { durable: true });

await test("#3 a failed flush never re-queues an older value over a newer one taken by a later flush", async () => {
  idb.failNext = 1;
  storage.chatStorageSetSync("k", "v1");
  const first = storage.flushChatStorage(); // fails
  storage.chatStorageSetSync("k", "v2");
  const second = storage.flushChatStorage(); // lands
  await Promise.all([first, second]);
  assert.equal(idb.data.get("k"), "v2");
  await storage.flushChatStorage();
  await wait(1200); // past the first retry
  assert.equal(idb.data.get("k"), "v2", "v1 was not written back");
  assert.equal(failures, 1);
});

await test("#3 a failure schedules its own retry, and only a flush that carried the re-queued values clears the fallback copies", async () => {
  successes = 0;
  idb.failNext = 1;
  storage.chatStorageSetSync("a", "a1");
  const first = storage.flushChatStorage(); // fails, re-queues a1
  storage.chatStorageSetSync("b", "b1");
  const second = storage.flushChatStorage(); // started before the failure: lands, but a1 is not in it
  await Promise.all([first, second]);
  assert.equal(idb.data.get("b"), "b1");
  assert.equal(idb.data.has("a"), false);
  assert.equal(successes, 0, "the emergency copies stay while a1 waits");
  await wait(1300); // nobody else writes: the retry runs on its own
  assert.equal(idb.data.get("a"), "a1");
  assert.equal(successes, 1);
});

await test("#3 paused for another tab: later writes are dropped, what was queued is written", async () => {
  storage.chatStorageSetSync("p", "before");
  await storage.pauseChatStorageWrites();
  assert.equal(idb.data.get("p"), "before");
  storage.chatStorageSetSync("p", "after");
  storage.chatStorageRemoveSync("b");
  await storage.flushChatStorage();
  await wait(400);
  assert.equal(idb.data.get("p"), "before");
  assert.equal(idb.data.get("b"), "b1");
  assert.equal(storage.chatStorageWritesPaused(), true);
  assert.ok(storage.chatStorageKeysSync().includes("p"));
});

// ---- 4. Web Push: one owner per browser ----------------------------------------------------------
await test("#4 the owner decision: newest signed-in tab once, others leave a live owner alone", () => {
  const now = 1_000_000;
  const ownerA = { tabId: "A", wallet: X, at: now - 1000 };
  // B just signed in: it claims, once
  assert.equal(webPushOwnerDecision({ owner: ownerA, tabId: "B", wallet: Y, claimedWallet: "", now }), "claim");
  const ownerB = { tabId: "B", wallet: Y, at: now };
  // A, already claimed for X: leaves B's registration
  assert.equal(webPushOwnerDecision({ owner: ownerB, tabId: "A", wallet: X, claimedWallet: X, now }), "leave");
  assert.equal(webPushOwnerDecision({ owner: ownerB, tabId: "B", wallet: Y, claimedWallet: Y, now }), "claim", "the owner keeps it");
  // B gone quiet past the TTL: A takes over
  assert.equal(webPushOwnerDecision({ owner: ownerB, tabId: "A", wallet: X, claimedWallet: X, now: now + WEB_PUSH_OWNER_TTL_MS }), "claim");
  // a tab that would not register claims nothing
  assert.equal(webPushOwnerDecision({ owner: ownerB, tabId: "A", wallet: "", claimedWallet: X, now }), "leave");
  assert.equal(webPushOwnerDecision({ owner: null, tabId: "A", wallet: "", claimedWallet: X, now }), "none");
  assert.ok(WEB_PUSH_OWNER_HEARTBEAT_MS * 3 <= WEB_PUSH_OWNER_TTL_MS / 3, "a throttled hidden tab still beats in time");
  assert.equal(webPushOwnerIsLive({ tabId: "A", at: now + 10 * WEB_PUSH_OWNER_TTL_MS }, now), false, "a clock far ahead is not live forever");
  assert.equal(parseWebPushOwner("{"), null);
  assert.deepEqual(parseWebPushOwner(JSON.stringify({ tabId: "A", wallet: X, at: 5 })), { tabId: "A", wallet: X, at: 5 });
});

await test("#4 two tabs on two accounts, an hour of one-minute rounds: the registration moves once", () => {
  let owner = null;
  let registeredFor = "";
  let moves = 0;
  const tabs = [{ id: "A", wallet: X, claimed: "" }, { id: "B", wallet: Y, claimed: "" }];
  const round = (tab, now) => {
    const decision = webPushOwnerDecision({ owner, tabId: tab.id, wallet: tab.wallet, claimedWallet: tab.claimed, now });
    if (decision !== "claim") return;
    owner = { tabId: tab.id, wallet: tab.wallet, at: now };
    tab.claimed = tab.wallet;
    if (registeredFor !== tab.wallet) { if (registeredFor) moves += 1; registeredFor = tab.wallet; }
  };
  round(tabs[0], 0); // A signs in
  round(tabs[1], 30_000); // B signs in later: newest wins
  for (let minute = 1; minute <= 60; minute += 1) {
    const now = minute * 60_000;
    for (const tab of tabs) { round(tab, now); if (owner?.tabId === tab.id) owner = { ...owner, at: now }; }
  }
  assert.equal(registeredFor, Y);
  assert.equal(moves, 1);
});

await test("#4 web-push.js: the owner check runs before the mirror and any register / move; heartbeat and release", () => {
  const sync = between(webPush, "async function syncOnce(force)", "/** Remove a stored registration.");
  const check = sync.indexOf('if (takePushOwnership(ownerWallet) === "leave")');
  assert.ok(check > 0 && check < sync.indexOf("await writeMirror(enabled);"));
  assert.ok(check < sync.indexOf("Another account had this browser: move the registration"));
  assert.match(sync, /if \(enabled && Notification\.permission === "granted" && !isSessionLoggedOut\(\) && signedIn\?\.privateKeyHex\) ownerWallet/);
  assert.match(webPush, /setInterval\(pushOwnerHeartbeat, WEB_PUSH_OWNER_HEARTBEAT_MS\);/);
  assert.match(webPush, /window\.addEventListener\("pagehide", releasePushOwner\);/);
  assert.match(between(webPush, "export async function webPushSignOut(", "/** Every network's saved registration"), /releasePushOwner\(\);/);
  assert.match(webPush, /case "other-tab": return/);
});

console.log(`audit 2026-11-29 storage: ${passed} passed`);
