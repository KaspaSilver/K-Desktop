// node tools/test-quantum-safe-catch-up.mjs - quantum-safe messages this Desktop read past before it could open them
// (owner, 2026-12-21: texts sent from the phone, protected, never showed on Desktop once it was on 5.6). Desktop 5.5.1
// dropped them and moved its cursors on; 5.6 goes back once per account and reads them. Real seals, the real sync and
// key store, and ui/app.js's own rewind code cut out of its source, against a stand-in indexer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { syncConversationFromIndexer, syncSentMessagesFromIndexer } from "../engine/sync.js";
import {
  quantumSafeKeys, sealQuantumSafe, openQuantumSafe, QuantumSafeSetupOffer, QuantumSafeChatKeyStore, makeKeyRecord, hexToBytes as h,
} from "../engine/quantum-safe.js";
import { createQuantumSafeAccounts, QS_BEGAN_MS, QS_CAUGHT_UP_KEY, QS_WAITING_KEY } from "../ui/quantum-safe-account.js";

const v = JSON.parse(readFileSync(new URL("./quantum-safe-vectors.json", import.meta.url), "utf8"));
const ME = v.addressA.toLowerCase(), FRIEND = v.addressB.toLowerCase();
const MY_ALIAS = "aaaaaaaaaaaa", THEIR_ALIAS = "bbbbbbbbbbbb"; // what they write under, what we write under
const T0 = Date.UTC(2026, 11, 20, 12);
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const between = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `markers found: ${start}`);
  return app.slice(from, to);
};
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
let pass = 0;
const test = async (name, fn) => { try { await fn(); pass += 1; } catch (error) { console.error(`FAIL ${name}`); throw error; } };

// --- The phone (this account's words) and the friend write to each other ---
const enc = new TextEncoder(), dec = new TextDecoder();
const mine = quantumSafeKeys(h(v.seedA), ME), theirs = quantumSafeKeys(h(v.seedB), FRIEND);
const phone = { keys: mine, store: new QuantumSafeChatKeyStore({ account: ME }), privateKey: h(v.chattingPrivateKeyA) };
const friend = { keys: theirs, store: new QuantumSafeChatKeyStore({ account: FRIEND }), privateKey: h(v.chattingPrivateKeyB) };
const friendRecord = makeKeyRecord(theirs, { kid: 0, createdMs: 1, chattingPrivateKey: friend.privateKey });
const hex = (bytes) => Buffer.from(bytes).toString("hex");
let n = 0;
const rows = [];
const put = (sender, alias, sealed, at) => rows.push({ tx_id: (n += 1).toString(16).padStart(64, "0"), sender, alias, block_time: at, accepting_daa_score: 1, message_payload: hex(Buffer.from(Buffer.from(sealed).toString("base64"))) });
{
  const offer = new QuantumSafeSetupOffer({ account: ME, peer: FRIEND, record: friendRecord, selfKey: mine.selfKey });
  const setup = sealQuantumSafe(enc.encode("phone 1"), FRIEND, { context: phone, senderPrivateKey: phone.privateKey, offer });
  phone.store.add(offer.chatKeyIn(setup));
  openQuantumSafe(setup, { ...friend, counterpart: ME });
  put(ME, THEIR_ALIAS, setup, T0);
  put(FRIEND, MY_ALIAS, sealQuantumSafe(enc.encode("friend 1"), ME, { context: friend }), T0 + 60_000);
  put(ME, THEIR_ALIAS, sealQuantumSafe(enc.encode("phone 2"), FRIEND, { context: phone }), T0 + 120_000);
  put(FRIEND, MY_ALIAS, sealQuantumSafe(enc.encode("friend 2"), ME, { context: friend }), T0 + 180_000);
}
globalThis.fetch = async (url) => {
  const q = new URL(url).searchParams, alias = Buffer.from(q.get("alias"), "hex").toString();
  const list = rows.filter((r) => r.sender === q.get("address").toLowerCase() && r.alias === alias && r.block_time >= Number(q.get("block_time")))
    .sort((a, b) => a.block_time - b.block_time).slice(0, Number(q.get("limit")));
  return { ok: true, status: 200, json: async () => list };
};

// --- Desktop: ui/app.js's rewind code, this account's real quantum-safe session ---
const memory = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, t) => { m.set(k, String(t)); }, removeItem: (k) => { m.delete(k); } }; };
const source = between("const conversationSyncInFlight = new Set();", "// The chats whose leftover sends have been settled");
function desktop({ storage = memory(), entry, words = true }) {
  const log = [], hs = { cursor: T0 + 9e5, outCursor: T0 + 9e5 }, requests = { inboxCursor: T0 + 9e5 }, groups = [];
  const box = { words };
  const scopedKey = (base, address) => `kachat-account-data-v1:${address}:${base}`;
  const make = () => createQuantumSafeAccounts({ storage, scopedKey, account: () => ME, seed: () => (box.words ? h(v.seedA) : null), log: (l) => log.push(l) });
  const quantumSafe = make();
  const open = (encryptedHex, counterpart) => {
    const s = quantumSafe.session();
    const result = s ? openQuantumSafe(h(encryptedHex), { keys: s.keys, store: s.store, privateKey: h(v.chattingPrivateKeyA), counterpart }) : { status: "not" };
    if (result.status === "opened") return dec.decode(result.plaintext);
    throw Object.assign(new Error(result.status), result.status === "waiting" ? { quantumSafeWaiting: true } : {});
  };
  const contact = { id: "f", address: FRIEND };
  const env = {
    state: { conversations: [entry] }, engine: { address: ME, isKasiaCipherLoaded: () => true }, activeConversationId: null,
    contactForConversation: () => contact, setChatFetchState: () => {}, persistState: () => {}, renderMessages: () => {}, renderChats: () => {},
    appendEngineLog: (l) => log.push(l), stateWritesPausedForOtherTab: false, mayRewindForRecovery: () => true, quantumSafe, QS_BEGAN_MS,
    window: { setTimeout: (fn) => setTimeout(fn, 0) }, handshakeSyncState: hs, ensureHandshakeSyncStateForActiveWallet: () => {}, persistHandshakeSyncState: () => {},
    chatRequestState: () => requests, saveChatRequestState: () => {}, flushChatStorage: async () => {}, getGroupManager: () => ({ rewindGroupCursors: async (at) => { groups.push(at); } }),
    syncOneConversationWork: async () => {
      const known = () => entry.messages.map((m) => m.txid);
      const indexerUrl = "https://indexer.test", at = { ...entry.sync }, rewinds = api.conversationRewindCount(entry.id);
      const got = await syncConversationFromIndexer({ conversationId: entry.id, contact, walletAddress: ME, privateKeyHex: "k", alias: MY_ALIAS, indexerUrl, knownTxids: known(), cursor: at.cursor, decryptMessage: async (e) => open(e, FRIEND) });
      api.noteQuantumSafeWaiting(entry, got.quantumSafeWaitingAt);
      const sent = await syncSentMessagesFromIndexer({ conversationId: entry.id, contact, walletAddress: ME, alias: THEIR_ALIAS, indexerUrl, knownTxids: known(), cursor: at.sentCursor, decryptSent: async (e) => open(e, FRIEND) });
      api.noteQuantumSafeWaiting(entry, sent.quantumSafeWaitingAt);
      entry.messages.push(...got.messages, ...sent.messages);
      await tick(15); // payments are read next: the chat key came in with this run still going
      if (api.conversationRewindCount(entry.id) === rewinds) entry.sync = { cursor: got.nextCursor, sentCursor: sent.nextCursor };
      return got.messages.length + sent.messages.length;
    },
  };
  const names = Object.keys(env);
  // eslint-disable-next-line no-new-func
  const api = new Function(...names, `${source}\nreturn { syncOneConversation, conversationRewindCount, noteQuantumSafeWaiting, rewindForQuantumSafeCatchUp, paymentMemoRechecks };`)(...names.map((k) => env[k]));
  return { ...api, entry, storage, quantumSafe, log, hs, requests, groups, box, texts: () => [...entry.messages].sort((a, b) => a.createdAt - b.createdAt).map((m) => m.text) };
}
const chat = () => ({ id: "c", messages: [], sync: { cursor: 0, sentCursor: 0 } });
const ALL = ["phone 1", "friend 1", "phone 2", "friend 2"];
const caughtUp = (d) => d.storage.getItem(`kachat-account-data-v1:${ME}:${QS_CAUGHT_UP_KEY}`);

await test("5.5.1 read past the phone's protected texts; 5.6 goes back once and shows them all", async () => {
  // as 5.5.1 was: nothing opens, the cursors move on
  const old = desktop({ entry: chat(), words: false });
  await old.syncOneConversation(old.entry);
  assert.deepEqual(old.texts(), []);
  assert.deepEqual(old.entry.sync, { cursor: T0 + 180_000, sentCursor: T0 + 120_000 }, "both cursors past them");
  // days later, on 5.6 (the 90 s re-read no longer reaches them)
  const now = desktop({ entry: { ...old.entry, sync: { cursor: T0 + 9e5, sentCursor: T0 + 9e5 } }, storage: old.storage });
  await now.syncOneConversation(now.entry);
  assert.deepEqual(now.texts(), [], "an ordinary sync never asks for them again: the bug");
  assert.equal(await now.rewindForQuantumSafeCatchUp(), true);
  assert.deepEqual(now.entry.sync, { cursor: QS_BEGAN_MS, sentCursor: QS_BEGAN_MS });
  assert.deepEqual([now.hs.cursor, now.hs.outCursor, now.requests.inboxCursor, ...now.groups], Array(4).fill(QS_BEGAN_MS), "handshakes, first messages and group keys too");
  await now.syncOneConversation(now.entry);
  for (let i = 0; i < 40 && now.texts().length < 4; i += 1) await tick();
  assert.deepEqual(now.texts(), ALL);
  assert.equal(new Set(now.entry.messages.map((m) => m.txid)).size, 4, "each once");
  // the second sweep of the run doesn't rewind again, and after the mark no run does
  const cursor = now.entry.sync.cursor;
  await now.rewindForQuantumSafeCatchUp();
  assert.equal(now.entry.sync.cursor, cursor);
  now.quantumSafe.noteCaughtUp(ME);
  assert.equal(await desktop({ entry: now.entry, storage: now.storage }).rewindForQuantumSafeCatchUp(), false);
  assert.equal(now.entry.sync.cursor, cursor);
});

await test("an account without its words here isn't marked, and is read again once they are", async () => {
  const d = desktop({ entry: chat(), words: false });
  d.quantumSafe.noteCaughtUp(ME);
  assert.equal(await d.rewindForQuantumSafeCatchUp(), false);
  assert.equal(caughtUp(d), null, "it reads blind: the mark goes");
  await d.syncOneConversation(d.entry);
  d.box.words = true;
  assert.equal(await d.rewindForQuantumSafeCatchUp(), true);
  await d.syncOneConversation(d.entry);
  for (let i = 0; i < 40 && d.texts().length < 4; i += 1) await tick();
  assert.deepEqual(d.texts(), ALL);
});

await test("a message that waited for its key is fetched again after a reload too", async () => {
  const d = desktop({ entry: { ...chat(), sync: { cursor: 0, sentCursor: T0 + 9e5 } } }); // the setup's direction not read
  await d.syncOneConversation(d.entry);
  assert.deepEqual(d.texts(), []);
  assert.equal(d.quantumSafe.waitingSince(FRIEND), T0 + 60_000);
  const after = desktop({ entry: { ...d.entry, sync: { cursor: T0 + 9e5, sentCursor: 0 } }, storage: d.storage });
  await after.syncOneConversation(after.entry);
  for (let i = 0; i < 40 && after.texts().length < 4; i += 1) await tick();
  assert.deepEqual(after.texts(), ALL);
  assert.equal(after.quantumSafe.waitingSince(FRIEND), null);
  after.quantumSafe.noteWaiting(FRIEND, T0);
  after.quantumSafe.forget(ME);
  assert.equal(after.storage.getItem(`kachat-account-data-v1:${ME}:${QS_WAITING_KEY}`), null, "Delete Account takes it");
});

await test("a setup already in the chat from an archive still gives its key", async () => {
  const entry = chat();
  entry.messages.push({ txid: rows[0].tx_id, text: "phone 1", createdAt: T0 });
  const d = desktop({ entry });
  await d.syncOneConversation(entry);
  for (let i = 0; i < 40 && d.texts().length < 4; i += 1) await tick();
  assert.deepEqual(d.texts(), ALL);
});

await test("a payment since then without a memo is read once more; the sweep marks the account only after a clean run", async () => {
  const entry = chat();
  entry.messages.push(
    { txid: "p1", messageType: "payment", text: "Received 5 KAS", createdAt: T0 },
    { txid: "p2", messageType: "payment", text: "Received 5 KAS — lunch", createdAt: T0 },
    { txid: "p3", messageType: "payment", text: "Received 5 KAS", createdAt: QS_BEGAN_MS - 1 },
  );
  const d = desktop({ entry });
  await d.rewindForQuantumSafeCatchUp();
  assert.deepEqual([...d.paymentMemoRechecks], ["p1"]);
  const sweep = between("async function refreshAllConversations(", "function startAutomaticRefresh(");
  assert.ok(sweep.indexOf("await rewindForQuantumSafeCatchUp()") < sweep.indexOf("syncIncomingHandshakeRequests({ quiet, catchUp })"), "before anything is read");
  // (audit 2026-12-21: the chats are on disk first, a switch away and back counts, the memos must be read in full)
  assert.match(sweep, /const sweepCaughtUp = \(\) => !sweepFailures && engine\.address === sweepWallet && state === sweepState && !quantumSafeMemoReadsShort\.has\(sweepWallet\) && everyChatRead\(\);/);
  assert.match(sweep, /if \(catchingUpQuantumSafe && sweepCaughtUp\(\)\) \{\s+persistState\(\);\s+await flushChatStorage\(\);\s+if \(sweepCaughtUp\(\)\) quantumSafe\.noteCaughtUp\(sweepWallet\);/);
});

console.log(`test-quantum-safe-catch-up: ${pass} passed`);
