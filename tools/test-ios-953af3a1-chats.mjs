// K 953af3a1 (AUDIT_2026-12-21.md): the whole-app audit's 1:1 chat, quantum-safe and chat-poll fixes that apply to Desktop.
//   node tools/test-ios-953af3a1-chats.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

globalThis.crypto ||= webcrypto;
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null };
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
/** A top-level function of ui/app.js on its own. */
const grab = (name) => { const at = app.indexOf(`\nfunction ${name}(`); assert.ok(at > 0, name); return app.slice(at + 1, app.indexOf("\n}\n", at) + 2); };
const between = (start, end) => { const from = app.indexOf(start), to = app.indexOf(end, from); assert.ok(from >= 0 && to > from, start); return app.slice(from, to); };
let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const memory = () => { const map = new Map(); return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }; };
const hex = (bytes) => Buffer.from(bytes).toString("hex");

const v = JSON.parse(read("tools/quantum-safe-vectors.json"));
const QS = await import("../engine/quantum-safe.js");
const { QuantumSafeDirectory, QuantumSafeSetupWatch, PINS_KEY, MAX_PINS } = await import("../engine/quantum-safe-directory.js");
const QA = await import("../ui/quantum-safe-account.js");
const ME = v.addressA.toLowerCase(), FRIEND = v.addressB.toLowerCase();
const h = QS.hexToBytes;
const theirs = QS.quantumSafeKeys(h(v.seedB), FRIEND), mine = QS.quantumSafeKeys(h(v.seedA), ME);
const friendRecord = QS.makeKeyRecord(theirs, { kid: 0, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyB) });
const friendHex = hex(QS.encodeKeyRecord(friendRecord));
const scopedKey = (base, address) => `kachat-account-data-v1:${address}:${base}`;

await test("M10: key pins are the account's own, capped (the least recently used go), and the old shared list moves to the first account", async () => {
  assert.equal(MAX_PINS, 100);
  const storage = memory();
  storage.setItem("kachat-pq-key-pins-v1", JSON.stringify({ "kaspa:x1": friendHex, "kaspa:x2": friendHex, "kaspa:x3": friendHex }));
  let account = ME;
  const directory = new QuantumSafeDirectory({ storage, account: () => account, scopedKey, maxPins: 3, fetchRows: async () => [{ tx_id: "a", owner: FRIEND, block_time: 1, stashed_data: friendHex }] });
  assert.ok(directory.pinned("kaspa:x1"), "the old list is read in");
  assert.equal(storage.getItem("kachat-pq-key-pins-v1"), null, "and goes");
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(scopedKey(PINS_KEY, ME)))), ["kaspa:x1", "kaspa:x2", "kaspa:x3"]);
  directory.pinned("kaspa:x1"); // used: now the newest
  assert.equal((await directory.lookup(FRIEND)).status, "key");
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(scopedKey(PINS_KEY, ME)))), ["kaspa:x3", "kaspa:x1", FRIEND], "x2 least recently used: gone");
  account = "kaspa:other";
  assert.equal(directory.pinned("kaspa:x1"), null, "another account doesn't share them");
  assert.equal(storage.getItem(scopedKey(PINS_KEY, "kaspa:other")), null);
  account = ME;
  assert.ok(directory.pinned(FRIEND), "back: its own again");
});

await test("M10: a read that started for one account is never pinned in the one signed in since", async () => {
  const storage = memory();
  let account = ME, answer;
  const directory = new QuantumSafeDirectory({ storage, account: () => account, scopedKey, fetchRows: () => new Promise((resolve) => { answer = resolve; }) });
  const looking = directory.lookup(FRIEND);
  await new Promise((resolve) => setTimeout(resolve, 0));
  account = "kaspa:other";
  answer([{ tx_id: "a", owner: FRIEND, block_time: 1, stashed_data: friendHex }]);
  assert.equal((await looking).status, "unknown");
  assert.equal(directory.pinned(FRIEND), null);
  assert.equal(storage.getItem(scopedKey(PINS_KEY, "kaspa:other")), null);
  account = ME;
  assert.equal(directory.pinned(FRIEND), null);
});

await test("M10 + Low: Delete Account takes the account's pins and its followed setups", () => {
  const storage = memory();
  const qs = QA.createQuantumSafeAccounts({ storage, scopedKey, account: () => ME, seed: () => null });
  storage.setItem(scopedKey(PINS_KEY, ME), JSON.stringify({ [FRIEND]: friendHex }));
  storage.setItem(`kachat-pq-setups-sent-v1:${ME}`, "[]");
  assert.ok(qs.directory.pinned(FRIEND));
  qs.forget(ME);
  assert.equal(storage.getItem(scopedKey(PINS_KEY, ME)), null);
  assert.equal(storage.getItem(`kachat-pq-setups-sent-v1:${ME}`), null);
  assert.equal(qs.directory.pinned(FRIEND), null, "out of memory too");
});

await test("Rule: a followed-setups list that can't be read is never saved over", async () => {
  const storage = memory();
  const watch = new QuantumSafeSetupWatch({ storage, account: ME, now: () => 0 });
  storage.setItem(watch.key, "{not a list");
  watch.sent({ convId: Uint8Array.of(1), txid: "a".repeat(64), inputs: [] });
  await watch.check({ landed: async () => true, unspentOutpoints: async () => new Set(), drop: () => {} });
  assert.equal(storage.getItem(watch.key), "{not a list");
});

await test("Low: chats waiting for their key expire after 14 days and the oldest noted go past 500; an older build's list is read", () => {
  const storage = memory();
  const qs = QA.createQuantumSafeAccounts({ storage, scopedKey, account: () => ME, seed: () => null });
  const key = scopedKey(QA.QS_WAITING_KEY, ME), now = Date.now();
  storage.setItem(key, JSON.stringify({ "kaspa:old": 5, "kaspa:stale": { at: 6, noted: now - 15 * 86_400_000 } }));
  assert.equal(qs.waitingSince("kaspa:old"), 5, "a bare number: its message's time, noted now");
  assert.equal(qs.waitingSince("kaspa:stale"), null, "noted over 14 days ago");
  qs.noteWaiting("kaspa:old", 9);
  assert.equal(qs.waitingSince("kaspa:old"), 5, "the earliest is kept");
  const full = {};
  for (let i = 0; i < QA.QS_WAITING_MAX; i += 1) full[`kaspa:p${i}`] = { at: i, noted: now - 1000 + i };
  storage.setItem(key, JSON.stringify(full));
  qs.noteWaiting(FRIEND, 7);
  assert.equal(qs.waitingSince(FRIEND), 7, "a full list still takes a new one");
  assert.equal(qs.waitingSince("kaspa:p0"), null, "the oldest noted went");
  assert.equal(Object.keys(JSON.parse(storage.getItem(key))).length, QA.QS_WAITING_MAX);
  storage.setItem(key, "[1,2]");
  qs.noteWaiting(FRIEND, 3);
  qs.clearWaiting(FRIEND);
  assert.equal(storage.getItem(key), "[1,2]", "one that isn't a map is never saved over");
  const store = new QS.QuantumSafeChatKeyStore({ account: ME });
  for (let i = 0; i < 600; i += 1) store.noteWaiting(Uint8Array.of(i >> 8, i & 255));
  assert.equal(store.waiting.size, 500, "and the engine's own list, in memory, stays at 500");
});

await test("B2: a held message is looked at for a setup by its size and first bytes, never decoded whole", async () => {
  const { rowCarriesSetup } = await import("../engine/sync.js");
  const offer = new QS.QuantumSafeSetupOffer({ account: ME, peer: FRIEND, record: friendRecord, selfKey: mine.selfKey });
  const context = { keys: mine, store: new QS.QuantumSafeChatKeyStore({ account: ME }), privateKey: h(v.chattingPrivateKeyA) };
  const setup = QS.sealQuantumSafe(new TextEncoder().encode("hi"), FRIEND, { context, senderPrivateKey: h(v.chattingPrivateKeyA), offer });
  context.store.add(offer.chatKeyIn(setup));
  const asBase64 = hex(Buffer.from(Buffer.from(setup).toString("base64")));
  assert.equal(rowCarriesSetup({ message_payload: asBase64 }), true);
  assert.equal(rowCarriesSetup({ message_payload: hex(setup) }), true, "raw bytes too");
  const text = QS.sealQuantumSafe(new TextEncoder().encode("x".repeat(5000)), FRIEND, { context });
  assert.equal(rowCarriesSetup({ message_payload: hex(Buffer.from(Buffer.from(text).toString("base64"))) }), false, "a large message that isn't one");
  assert.equal(rowCarriesSetup({ message_payload: asBase64.slice(0, 2000) }), false, "too short to be one");
  // the rest of a 2 MB part is never read: what follows the first bytes isn't even looked at
  assert.equal(rowCarriesSetup({ message_payload: asBase64.slice(0, 64) + "zz".repeat(1_000_000) }), true);
});

await test("B4: loading older history into the open chat isn't activity; a newer message or a send moving along is", () => {
  const MESSAGE_STATUSES = { CONFIRMED: "confirmed", FAILED: "failed" };
  const mark = new Function("MESSAGE_STATUSES", `${grab("openChatActivityMark")} return openChatActivityMark;`)(MESSAGE_STATUSES);
  const entry = { id: "c", messages: [{ id: "m2", direction: "incoming" }, { id: "m3", direction: "outgoing", status: "pending" }] };
  const first = mark(entry);
  entry.messages.unshift({ id: "m1", direction: "incoming" }, { id: "m0", direction: "outgoing", status: "confirmed" });
  assert.equal(mark(entry), first, "older messages read in above");
  entry.messages[3].status = "confirmed";
  assert.notEqual(mark(entry), first, "the send went through");
  const settled = mark(entry);
  entry.messages.push({ id: "m4", direction: "incoming" });
  assert.notEqual(mark(entry), settled, "a newer message");
  assert.equal(mark(null), "");
  assert.match(grab("startActiveChatPoll"), /const seen = openChatActivityMark\(conversationEntry\);/);
});

// --- ui/app.js's catch-up code, cut out of its source (as tools/test-quantum-safe-catch-up.mjs does) ---
const QS_BEGAN_MS = QA.QS_BEGAN_MS, LATER = Date.UTC(2026, 11, 25);
const source = between("const conversationSyncInFlight = new Set();", "// The chats whose leftover sends have been settled");
function desktop({ storage = memory(), entries, words = true }) {
  const hs = { cursor: LATER, outCursor: LATER }, requests = { inboxCursor: LATER }, groups = [], flushed = [];
  const box = { words };
  const quantumSafe = QA.createQuantumSafeAccounts({ storage, scopedKey, account: () => ME, seed: () => (box.words ? h(v.seedA) : null) });
  const env = {
    state: { conversations: entries }, engine: { address: ME, isKasiaCipherLoaded: () => true }, activeConversationId: null,
    contactForConversation: () => ({ id: "f", address: FRIEND }), setChatFetchState: () => {}, persistState: () => {}, renderMessages: () => {}, renderChats: () => {},
    appendEngineLog: () => {}, stateWritesPausedForOtherTab: false, mayRewindForRecovery: () => true, quantumSafe, QS_BEGAN_MS,
    window: { setTimeout: (fn) => setTimeout(fn, 0) }, handshakeSyncState: hs, ensureHandshakeSyncStateForActiveWallet: () => {}, persistHandshakeSyncState: () => {},
    chatRequestState: () => requests, saveChatRequestState: () => {}, flushChatStorage: async () => { flushed.push(true); },
    getGroupManager: () => ({ rewindGroupCursors: async (at) => { groups.push(at); } }), syncOneConversationWork: async () => 0,
  };
  const names = Object.keys(env);
  // eslint-disable-next-line no-new-func
  const api = new Function(...names, `${source}\nreturn { rewindForQuantumSafeCatchUp, conversationRewindCount, paymentMemoRechecks, quantumSafeCatchUps };`)(...names.map((k) => env[k]));
  return { ...api, storage, quantumSafe, groups, flushed, box, hs };
}

await test("B5: the catch-up moves the places back once per account, not on every launch until a clean sweep", async () => {
  const entry = { id: "c", messages: [{ txid: "p1", messageType: "payment", text: "Received 5 KAS", createdAt: QS_BEGAN_MS + 1 }], sync: { cursor: LATER, sentCursor: LATER } };
  const first = desktop({ entries: [entry] });
  assert.equal(await first.rewindForQuantumSafeCatchUp(), true);
  assert.deepEqual(entry.sync, { cursor: QS_BEGAN_MS, sentCursor: QS_BEGAN_MS });
  assert.equal(first.flushed.length, 1, "the moved places are on disk before that's noted");
  assert.equal(first.storage.getItem(scopedKey(QA.QS_REWOUND_KEY, ME)), "1");
  // that launch read the chat (its places moved on), then closed before a sweep went cleanly
  entry.sync = { cursor: LATER, sentCursor: LATER };
  const next = desktop({ entries: [entry], storage: first.storage });
  assert.equal(await next.rewindForQuantumSafeCatchUp(), true, "still catching up");
  assert.deepEqual(entry.sync, { cursor: LATER, sentCursor: LATER }, "what it read isn't read again");
  assert.deepEqual(next.groups, [], "nor the groups");
  assert.deepEqual([...next.paymentMemoRechecks], ["p1"], "its memo still is");
  next.quantumSafe.noteCaughtUp(ME);
  assert.equal(next.storage.getItem(scopedKey(QA.QS_REWOUND_KEY, ME)), null, "goes with the mark");
});

await test("B5: read without its words after the places moved back: they're moved back again once the words are here", async () => {
  const entry = { id: "c", messages: [], sync: { cursor: LATER, sentCursor: LATER } };
  const d = desktop({ entries: [entry] });
  await d.rewindForQuantumSafeCatchUp();
  d.box.words = false;
  d.quantumSafe.reset(); // away and back to an account whose words aren't here now
  assert.equal(await d.rewindForQuantumSafeCatchUp(), false);
  entry.sync = { cursor: LATER, sentCursor: LATER }; // read blind
  d.box.words = true;
  assert.equal(await d.rewindForQuantumSafeCatchUp(), true);
  assert.deepEqual(entry.sync, { cursor: QS_BEGAN_MS, sentCursor: QS_BEGAN_MS });
});

await test("A chat whose sent side alone is moved back counts as moved: a read in flight can't write its place over it", async () => {
  const entry = { id: "c", messages: [], sync: { cursor: QS_BEGAN_MS - 5, sentCursor: LATER } };
  const d = desktop({ entries: [entry] });
  await d.rewindForQuantumSafeCatchUp();
  assert.equal(d.conversationRewindCount("c"), 1);
  assert.deepEqual(entry.sync, { cursor: QS_BEGAN_MS - 5, sentCursor: QS_BEGAN_MS });
});

await test("M8: the catch-up's memo read goes back to December 18, page by page; a page that fails fails the read", async () => {
  const { syncIncomingPaymentsFromRest, invalidatePaymentPages } = await import("../engine/sync.js");
  const tx = (n, at, extra = {}) => ({ transaction_id: n.padStart(64, "0"), block_time: at, inputs: [{ previous_outpoint_address: ME }], outputs: [{ amount: 100000000, script_public_key_address: FRIEND }], payload: "", ...extra });
  const pages = [Array.from({ length: 100 }, (_, i) => tx(`a${i}`, LATER - i)), [tx("b1", QS_BEGAN_MS + 5), tx("b2", QS_BEGAN_MS + 4)]];
  const offsets = [];
  let failAt = -1;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const offset = Number(new URL(url).searchParams.get("offset"));
    offsets.push(offset);
    if (offset === failAt) return { ok: false, status: 503, json: async () => [] };
    return { ok: true, status: 200, json: async () => pages[offset / 100] || [] };
  };
  try {
    const known = pages[0].map((t) => t.transaction_id);
    const base = { conversationId: "c", contact: { id: "f", address: FRIEND }, walletAddress: ME, knownTxids: known, includeSent: true };
    let result = await syncIncomingPaymentsFromRest(base);
    assert.deepEqual(offsets, [0], "an ordinary read: the newest page only");
    assert.deepEqual(result.messages, []);
    invalidatePaymentPages(); offsets.length = 0;
    result = await syncIncomingPaymentsFromRest({ ...base, memoSince: QS_BEGAN_MS, memoTxids: [tx("b1", 0).transaction_id] });
    assert.deepEqual(offsets, [0, 100]);
    assert.deepEqual(result.messages.map((m) => m.txid), [tx("b1", 0).transaction_id], "past the first page, only the payments asked for");
    invalidatePaymentPages(); offsets.length = 0; failAt = 100;
    await assert.rejects(syncIncomingPaymentsFromRest({ ...base, memoSince: QS_BEGAN_MS, memoTxids: [tx("b1", 0).transaction_id] }), /503/);
  } finally { globalThis.fetch = realFetch; }
  // the app: asked with them, and a failed or half read keeps the account from being marked caught up
  const work = app.slice(app.indexOf("\nasync function syncOneConversationWork("), app.indexOf("\nasync function syncOneConversationWork(") + 40_000);
  assert.match(work, /\.\.\.\(memoTxids\.length \? \{ memoSince: QS_BEGAN_MS, memoTxids \} : \{\}\),/);
  assert.match(work, /catch \(error\) \{\s+\/\/ the catch-up isn't done with these memos unread\s+if \(memoTxids\.length\) quantumSafeMemoReadsShort\.add\(account\.account\);/);
  assert.match(work, /if \(!includeSent && memoTxids\.some\(\(txid\) => paymentMemoRechecks\.has\(txid\)\)\) quantumSafeMemoReadsShort\.add\(account\.account\);/);
});

await test("M9 + Low: the sweep marks the catch-up done only for its own account, chats on disk first, memos read in full", () => {
  const sweep = between("async function refreshAllConversations(", "function startAutomaticRefresh(");
  assert.match(sweep, /const sweepState = state;/);
  assert.match(sweep, /quantumSafeMemoReadsShort\.delete\(sweepWallet\);\s+if \(hasIndexer\) try \{ catchingUpQuantumSafe = await rewindForQuantumSafeCatchUp\(\); \}/);
  assert.match(sweep, /const sweepCaughtUp = \(\) => !sweepFailures && engine\.address === sweepWallet && state === sweepState && !quantumSafeMemoReadsShort\.has\(sweepWallet\) && everyChatRead\(\);/);
  assert.match(sweep, /persistState\(\);\s+await flushChatStorage\(\);\s+if \(sweepCaughtUp\(\)\) quantumSafe\.noteCaughtUp\(sweepWallet\);/);
});

console.log(`test-ios-953af3a1-chats: ${passed} passed`);
