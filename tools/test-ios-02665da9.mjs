// node tools/test-ios-02665da9.mjs - K 02665da9 (5.7, 2027-01-01) here: an exported chat file is quantum-safe and complete, both
// keys of a group epoch are kept, nothing goes out the old way while a restored browser still reads a chat, a deleted post stays
// gone, and the small fixes beside them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
globalThis.localStorage = new MemoryStorage();
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), posts = read("ui/kaposts.js");
const v = JSON.parse(read("tools/quantum-safe-vectors.json"));
const QS = await import("../engine/quantum-safe.js");
const QA = await import("../ui/quantum-safe-account.js");
const Backup = await import("../ui/backup-crypto.js");
const Sync = await import("../engine/sync.js");
const { GroupManager, withReplacedRoot } = await import("../engine/group-store.js");
const { GiftRequestPot, makeGiftRequestNote, sealGiftRequestNote, GIFT_REQUEST_TAGS } = await import("../engine/gift-request.js");
const { addressOf } = await import("../engine/kachat-names/registry-state.js");
const { createGiftRequestManager, GIFT_REQUESTS_KEY } = await import("../ui/gift-request-manager.js");
const Explorer = await import("../engine/explorer.js");
const h = QS.hexToBytes, hex = QS.bytesToHex;

/** A top-level function's source, cut out of a file. */
function fn(source, name) {
  const start = source.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `${name} is there`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}
let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const ME = v.addressA.toLowerCase(), FRIEND = v.addressB.toLowerCase();
const mine = QS.quantumSafeKeys(h(v.seedA), ME);

// --- the exported file --------------------------------------------------------------------------------------------------

await test("an archive is sealed with the words' own key (version 2), and version 1 files still open", async () => {
  assert.equal(hex(mine.archiveKey), v.archiveKeyA, "worked out on its own, with Node's HKDF, in K");
  const json = JSON.stringify({ conversations: [], note: "héllo" });
  const sealed = await Backup.sealEncryptedArchive(json, mine.archiveKey, ME);
  assert.equal(JSON.parse(sealed).kachatEncryptedBackup, 2);
  assert.doesNotMatch(sealed, /héllo/);
  assert.equal(await Backup.openEncryptedArchive(sealed, v.chattingPrivateKeyA, ME, mine.archiveKey), json);
  // never the other key, whichever way round
  await assert.rejects(Backup.openEncryptedArchive(sealed, v.chattingPrivateKeyA, ME, QS.quantumSafeKeys(h(v.seedB), FRIEND).archiveKey));
  await assert.rejects(Backup.openEncryptedArchive(sealed, v.chattingPrivateKeyA, ME), (error) => error.message === Backup.BACKUP_KEY_UNAVAILABLE_MESSAGE);
  await assert.rejects(Backup.sealEncryptedArchive(json, null, ME), (error) => error.message === Backup.BACKUP_KEY_UNAVAILABLE_MESSAGE);
  const old = await Backup.sealBackupEnvelope(json, v.chattingPrivateKeyA, ME);
  assert.equal(JSON.parse(typeof old === "string" ? old : JSON.stringify(old)).kachatEncryptedBackup, 1, "the Nextcloud contacts file's");
  assert.equal(await Backup.openEncryptedArchive(typeof old === "string" ? old : JSON.stringify(old), v.chattingPrivateKeyA, ME, mine.archiveKey), json);
});

await test("the export refuses without the words' key or after a switch; the import never says Done with nothing saved", () => {
  const exporting = fn(app, "exportChatHistoryFile"), importing = fn(app, "runLocalHistoryRestore");
  assert.match(exporting, /sealEncryptedArchive\(JSON\.stringify\(archive\), chatArchiveKey\(owner\), owner\)/);
  assert.match(exporting, /engine\.address !== owner \|\| archive\.walletAddress !== owner\) throw/);
  assert.doesNotMatch(exporting, /sealSharedBackupJson/);
  assert.match(importing, /openEncryptedArchive\(fileText, [^\n]+, owner, chatArchiveKey\(owner\)\)/);
  assert.match(importing, /if \(!flushGroupMsgAll\(\) \|\| !\(await flushChatStorage\(\)\)\) throw new Error\(ARCHIVE_STORAGE_UNAVAILABLE\);/);
  const run = (groups) => new Function("getGroupManager", "groupMessages", "archiveGroupSides", "appendEngineLog", "ARCHIVE_STORAGE_UNAVAILABLE", `${fn(app, "buildArchiveGroups")}\nreturn buildArchiveGroups();`)(() => ({ listGroups: groups }), () => [], () => ({}), () => {}, "no store");
  assert.throws(() => run(() => { throw new Error("x"); }), /no store/, "groups that can't be read are never left out of the file");
});

await test("a group's edits and reactions go out and come back; what never went out, or was taken back since, doesn't", () => {
  const make = (rows) => {
    const stores = { edits: {}, reactions: {} }, keptStatus = new Map();
    const env = {
      engine: { address: ME }, reactionSendStatus: keptStatus, groupMessages: () => rows,
      loadGroupEditsAll: () => structuredClone(stores.edits), saveGroupEditsAll: (all) => { stores.edits = all; },
      loadGroupReactionsAll: () => structuredClone(stores.reactions), saveGroupReactionsAll: (all) => { stores.reactions = all; },
      ownEntry: (map, key) => (map && Object.hasOwn(map, key) ? map[key] : undefined), archiveMs: (at) => Math.round(Number(at) || 0),
      isDeletedGroupMessage: (row) => Boolean(row.gone), isEditableContent: () => true, keepNewestGroupTargets: (bucket, key, value) => { bucket[key] = value; },
      groupReactionsFor: (group, key) => stores.reactions[ME]?.[group]?.[key] || [],
      applyGroupEdit: (group, key, editor, text, at) => { ((stores.edits[ME] ||= {})[group] ||= {})[key] = { text, at, editor }; },
    };
    const source = ["reactionEntry", "archiveReaction", "archiveGroupSides", "restoreGroupSides"].map((name) => fn(app, name)).join("\n");
    return { stores, keptStatus, ...new Function("env", `with (env) { ${source}\nreturn { archiveGroupSides, restoreGroupSides }; }`)(env) };
  };
  const rows = [{ txId: "t1", senderAddress: ME, text: "a" }, { txId: "t2", senderAddress: FRIEND, text: "b" }, { txId: "t3", senderAddress: ME, text: "c" }];
  const from = make(rows);
  from.stores.edits = { [ME]: { g: { t1: { text: "a2", at: 50, editor: ME }, t3: { text: "c2", at: 60, editor: ME, status: "pending" } } } };
  from.stores.reactions = { [ME]: { g: { t2: [{ reactorAddress: ME, emoji: "👍", at: 70, txId: "r1" }, { reactorAddress: FRIEND, emoji: "🎉" }], t3: [{ reactorAddress: ME, emoji: "🔥", pending: true }] } } };
  const sides = from.archiveGroupSides("g");
  assert.deepEqual(sides, {
    edits: [{ targetTxId: "t1", text: "a2", blockTime: 50 }],
    reactions: [{ targetTxId: "t2", reactorAddress: ME, emoji: "👍", reactionTxId: "r1", blockTime: 70 }, { targetTxId: "t2", reactorAddress: FRIEND, emoji: "🎉", blockTime: 0 }],
  });
  const to = make(rows);
  to.restoreGroupSides("g", { edits: sides.edits, reactions: sides.reactions, restoredRows: rows });
  assert.equal(to.stores.edits[ME].g.t1.text, "a2");
  assert.deepEqual(to.stores.reactions[ME].g.t2.map((entry) => [entry.emoji, entry.txId]), [["👍", "r1"], ["🎉", undefined]]);
  // the row was here already, with a newer edit and no reaction: both stay as they are
  const held = make(rows);
  held.stores.edits = { [ME]: { g: { t1: { text: "newer", at: 90, editor: ME } } } };
  held.restoreGroupSides("g", { ...sides, restoredRows: [] });
  assert.equal(held.stores.edits[ME].g.t1.text, "newer");
  assert.deepEqual(held.stores.reactions, {});
});

// --- groups -------------------------------------------------------------------------------------------------------------

await test("both keys of an epoch are kept, at most four others; a backup never replaces this browser's own", () => {
  const root = (n) => n.toString(16).padStart(64, "0");
  const record = { currentEpoch: 2, groupRootEpochHex: root(1), previousRootsHex: { 1: root(2) } };
  assert.equal(withReplacedRoot(record, root(1).toUpperCase(), 2), false, "its own");
  assert.equal(withReplacedRoot(record, root(2), 1), false, "its older one");
  for (let n = 3; n < 9; n += 1) assert.equal(withReplacedRoot(record, root(n), 2), true);
  assert.equal(withReplacedRoot(record, root(8), 2), false);
  assert.deepEqual(record.replacedRootsHex[2], [root(5), root(6), root(7), root(8)]);
  const mgr = new GroupManager({ address: ME, log() {} });
  const groupId = "ab".repeat(32), pub = "cd".repeat(32);
  const archive = (rootHex, epoch, name) => ({ groupId, name, adminAddress: FRIEND, adminSigningPub: pub, blindingKey: root(99), currentEpoch: epoch, groupRootEpoch: rootHex, members: [{ address: ME }, { address: FRIEND }], previousRoots: {} });
  assert.ok(mgr.importGroupRecord(archive(root(11), 1, "Mine")));
  assert.ok(mgr.importGroupRecord(archive(root(12), 1, "Theirs")), "its messages still come back");
  const held = mgr.getGroup(groupId);
  assert.equal(held.groupRootEpochHex, root(11)); assert.equal(held.name, "Mine");
  assert.deepEqual(held.replacedRootsHex["1"], [root(12)]);
});

// --- quantum-safe chats -------------------------------------------------------------------------------------------------

await test("a note to yourself is never read as a message from somebody else", () => {
  const sealed = QS.sealSelf(new TextEncoder().encode("mine"), mine.selfKey);
  const context = { keys: mine, store: null, privateKey: h(v.chattingPrivateKeyA) };
  assert.equal(QS.openQuantumSafe(sealed, context).status, "opened");
  assert.equal(QS.openQuantumSafe(sealed, { ...context, counterpart: ME }).status, "opened", "your own chat");
  assert.equal(QS.openQuantumSafe(sealed, { ...context, counterpart: FRIEND }).status, "not");
});

await test("a setup's size in a text's price is what it adds", () => {
  const record = QS.makeKeyRecord(QS.quantumSafeKeys(h(v.seedB), FRIEND), { kid: 0, createdMs: 1, chattingPrivateKey: h(v.chattingPrivateKeyB) });
  const offer = new QS.QuantumSafeSetupOffer({ account: ME, peer: FRIEND, record, selfKey: mine.selfKey });
  const blob = QS.sealQuantumSafe(new Uint8Array(40), FRIEND, { context: { keys: mine, store: new QS.QuantumSafeChatKeyStore({ account: ME }) }, senderPrivateKey: h(v.chattingPrivateKeyA), offer });
  assert.equal(blob.length, 40 + QS.SETUP_OVERHEAD_BYTES);
  assert.match(app, /estimateTextPayloadBytes\(text, to\)/);
});

await test("while a restored browser reads a chat: a text waits for their key only, the rest for the chat's own, or is refused", async () => {
  const make = ({ lookup = async () => ({ status: "key" }), pinned = false, hasKey = () => false, needs = true, ...more } = {}) => {
    const clock = { now: 1_000_000 }, waited = [];
    const env = {
      engine: { address: ME }, createdThisLaunch: "", isKachatBot: () => false, currentIndexerUrl: () => "https://indexer",
      quantumSafe: { session: () => ({}), needsCatchUp: () => needs, isQuantumSafeWith: hasKey, directory: { pinned: () => pinned, lookup } },
      quantumSafeChatsRead: new Set(), quantumSafeLookupFailedAt: new Map(), sendsWaitingForHistory: new Set(),
      QS_STILL_READING: "still reading", Date: { now: () => clock.now }, window: { setTimeout: (done, ms) => { if (ms === 500) { waited.push(ms); clock.now += ms; setImmediate(done); } else setTimeout(done, 20); } }, ...more,
    };
    const line = app.match(/^const quantumSafeReadKey = .*$/m)[0], was = app.match(/^const wasReadForQuantumSafeKeys = .*$/m)[0];
    const wait = new Function("env", `with (env) { ${line}\n${was}\n${fn(app, "waitForQuantumSafeHistory")}\nreturn waitForQuantumSafeHistory; }`)(env);
    return { wait, env, waited, clock };
  };
  // a text with their key known, or nobody's key at all: at once
  const text = make(); await text.wait(FRIEND, { carriesSetup: true }); assert.equal(text.waited.length, 0);
  const none = make({ lookup: async () => ({ status: "none" }) }); await none.wait(FRIEND); assert.equal(none.waited.length, 0);
  // a photo waits ten seconds, then is refused; one whose chat's key comes in meanwhile goes
  const photo = make(); await assert.rejects(photo.wait(FRIEND, { messageId: "m" }), /still reading/);
  assert.equal(photo.waited.length, 20); assert.equal(photo.env.sendsWaitingForHistory.size, 0);
  let asked = 0; const learned = make({ hasKey: () => (asked += 1) > 4 }); await learned.wait(FRIEND); assert.ok(learned.waited.length < 5);
  // read to its end both ways: nothing to wait for
  const done = make(); for (const way of ["in", "out"]) done.env.quantumSafeChatsRead.add(`${ME}|${FRIEND}|${way}`); await done.wait(FRIEND); assert.equal(done.waited.length, 0);
  // a key that couldn't be looked up is never "no key", and isn't waited for again for half a minute
  let lookups = 0; const down = make({ lookup: async () => { lookups += 1; return { status: "unknown" }; } });
  await assert.rejects(down.wait(FRIEND, { carriesSetup: true }), /still reading/); await assert.rejects(down.wait(FRIEND, { carriesSetup: true }), /still reading/); assert.equal(lookups, 1);
  down.clock.now += 31_000; await assert.rejects(down.wait(FRIEND, { carriesSetup: true }), /still reading/); assert.equal(lookups, 2);
  // never for your own chat, an account made just now, a bot, one all read, or with no indexer
  for (const [peer, more] of [[ME, {}], [FRIEND, { createdThisLaunch: ME }], [FRIEND, { isKachatBot: () => true }], [FRIEND, { needs: false }], [FRIEND, { currentIndexerUrl: () => "" }]]) {
    const free = make(more); await free.wait(peer); assert.equal(free.waited.length, 0);
  }
  for (const [name, what] of [["sendEdit", /await waitForQuantumSafeHistory\(contact\.address\);/], ["sendReaction", /await waitForQuantumSafeHistory\(contact\.address\);/], ["sendPaymentNoticeEnvelope", /await waitForQuantumSafeHistory\(contact\.address\);/], ["runEngineSendPipeline", /carriesSetup: !isMedia, messageId/]]) assert.match(fn(app, name), what);
});

await test("an account with no saved chat keys that counts as read is read again, once", () => {
  const storage = new MemoryStorage(), scopedKey = (base, address) => `${address}:${base}`;
  const make = () => QA.createQuantumSafeAccounts({ storage, scopedKey, account: () => ME, seed: () => h(v.seedA) });
  storage.setItem(scopedKey(QA.QS_CAUGHT_UP_KEY, ME), "1");
  const first = make(); first.session();
  assert.equal(first.needsCatchUp(), true);
  first.noteCaughtUp(ME);
  const next = make(); next.session();
  assert.equal(next.needsCatchUp(), false, "not a second time");
});

await test("a server's time ahead of today never moves a cursor; a chat's read says whether it reached the end", async () => {
  const now = Date.now();
  assert.equal(Sync.newestBlockTime([5, now - 1, now + 3 * 86_400_000, NaN]), now - 1);
  assert.equal(Sync.newestBlockTime([now + 3_600_000]), now + 3_600_000, "a clock a little behind");
  const row = (n, at) => ({ tx_id: n.toString(16).padStart(64, "0"), sender: ME, block_time: at, message_payload: "00" });
  const realFetch = globalThis.fetch;
  try {
    let rows = [row(1, now - 1_000), row(2, now + 9 * 86_400_000)];
    globalThis.fetch = async () => new Response(JSON.stringify(rows), { status: 200 });
    const ask = () => Sync.syncSentMessagesFromIndexer({ conversationId: "c", contact: { id: "f", address: FRIEND }, walletAddress: ME, alias: "aaaaaaaaaaaa", indexerUrl: "https://indexer", knownTxids: [], cursor: 0, decryptSent: async () => { throw new Error("x"); } });
    const short = await ask();
    assert.equal(short.nextCursor, now - 1_000); assert.equal(short.complete, true);
    let n = 10; globalThis.fetch = async () => { rows = Array.from({ length: 50 }, () => row(n += 1, 1_000 + n)); return new Response(JSON.stringify(rows), { status: 200 }); };
    assert.equal((await ask()).complete, false, "stopped at its page cap: more to read");
  } finally { globalThis.fetch = realFetch; }
});

// --- posts --------------------------------------------------------------------------------------------------------------

await test("a deleted post stays gone; one minutes old, or any while the indexer is down, is read from the chain", async () => {
  const chain = new Map(), answers = new Map();
  const env = {
    deps: { engine: {} }, mergeIntoResolutionPool() {}, mapRemotePost: (raw) => ({ remoteId: raw.id }),
    fetchPost: async ({ id }) => { const answer = answers.get(id); if (answer === "gone") throw Object.assign(new Error("404"), { apiCode: "NOT_FOUND" }); if (answer === "down") throw new Error("down"); return answer; },
    fetchChainPost: async (id) => chain.get(id) || null,
    chainPost: async (id, { isMissing }) => { const record = await env.record(id, isMissing); return record && { remoteId: id, chain: true }; },
  };
  const consts = posts.match(/^const CHAIN_POST_NEW_MS = .*\nconst isNewChainPost = .*$/m)[0];
  const made = new Function("env", `with (env) { ${consts}\n${["askForPost", "chainRecordUnlessDeleted", "lookUpPost"].map((name) => fn(posts, name)).join("\n")}\nreturn { lookUpPost, chainRecordUnlessDeleted }; }`)(env);
  env.record = made.chainRecordUnlessDeleted;
  const old = Date.now() - 3_600_000;
  answers.set("here", { id: "here" }); assert.deepEqual(await made.lookUpPost("here"), { post: { remoteId: "here" }, isGone: false });
  answers.set("deleted", "gone"); chain.set("deleted", { blockTimeMillis: old }); assert.deepEqual(await made.lookUpPost("deleted"), { post: null, isGone: true });
  answers.set("new", "gone"); chain.set("new", { blockTimeMillis: Date.now() - 60_000 }); assert.equal((await made.lookUpPost("new")).post.chain, true);
  answers.set("unmined", "gone"); chain.set("unmined", { blockTimeMillis: null }); assert.equal((await made.lookUpPost("unmined")).post.chain, true);
  answers.set("outage", "down"); chain.set("outage", { blockTimeMillis: old }); assert.deepEqual(await made.lookUpPost("outage"), { post: { remoteId: "outage", chain: true }, isGone: false });
  answers.set("nowhere", "down"); assert.deepEqual(await made.lookUpPost("nowhere"), { post: null, isGone: false });
  assert.match(posts, /"This post isn't available\. It may have been deleted\."/);
  assert.match(fn(posts, "mapRemotePost"), /if \(!quoted && !poll && !text\.trim\(\)\) return null;/);
});

await test("a share that didn't go out keeps its words in Drafts; one that may have isn't kept", () => {
  const quick = fn(posts, "submitQuickComposer");
  assert.match(quick, /const kept = !unknown && saveRescuedScheduledDraft\(text, owner\.account\);/);
  assert.match(quick, /note: kept \? DRAFTS_KEPT : ""/);
  assert.match(read("engine/arcade-services.js"), /if \(result\?\.note\) this\.shareNote \+= ` \$\{result\.note\}`;/);
});

// --- the small ones -----------------------------------------------------------------------------------------------------

await test("an edit past 4,000 characters is said before the words leave the composer, an emoji counted as one", () => {
  const notices = [];
  const env = { noticeInPanel: (title, note) => notices.push([title, note]), MESSAGE_EDIT_MAX_LENGTH: 4000 };
  const { cutEdit, editFits } = new Function("env", `with (env) { ${["graphemesOf", "cutEdit", "editFits"].map((name) => fn(app, name)).join("\n")}\nreturn { cutEdit, editFits }; }`)(env);
  assert.equal(editFits("👨‍👩‍👧".repeat(4000)), true); assert.equal(cutEdit("👍🏽".repeat(4001)), "👍🏽".repeat(4000)); assert.equal(notices.length, 0);
  assert.equal(editFits("a".repeat(4123)), false);
  assert.deepEqual(notices, [["Edit Too Long", `An edited message can have up to ${(4000).toLocaleString()} characters. This one has ${(4123).toLocaleString()}.`]]);
  assert.match(app, /if \(editingMessageId && !editFits\(text\)\) return;[\s\S]{0,200}input\.value = "";/);
  assert.match(app, /if \(!editFits\(encoded\)\) return;\n\s+const target = groupEditTarget;/);
  assert.match(read("ui/broadcasts.js"), /if \(!deps\.editFits\(text\)\) return;\n\s+const target = broadcastEditTarget;/);
});

await test("the same sealed gift request a second time isn't a second request, over a restart too", async () => {
  const ownerKey = new Uint8Array(32).fill(0x07), askerKey = new Uint8Array(32).fill(0x09);
  const owner = addressOf(schnorr.getPublicKey(ownerKey)), asker = addressOf(schnorr.getPublicKey(askerKey));
  const pot = GiftRequestPot.forAddress(owner), storage = new MemoryStorage(), at = Date.now() - 60_000;
  const seal = () => hex(sealGiftRequestNote(makeGiftRequestNote({ pot: pot.address, address: asker, message: "hi", mark: "1111111111111111", key: askerKey }), { owner: pot.owner, senderKey: askerKey }));
  const ask = (n, payload, time) => ({ transaction_id: n.repeat(32), block_time: time, is_accepted: true, payload, inputs: [{ previous_outpoint_address: pot.address, signature_script: `04${GIFT_REQUEST_TAGS.ask}4c73${"00".repeat(115)}` }], outputs: [] });
  const history = [];
  const make = () => createGiftRequestManager({
    account: () => owner, scopedKey: (base) => `${owner}:${base}`, privateKey: () => ownerKey, utxos: async () => [], virtualDaa: async () => 1n,
    history: async (address) => ({ transactions: address === pot.address ? [...history].reverse() : [], complete: true }),
    submit: async () => { throw new Error("nothing is sent"); }, markOwn() {}, verifiedUsername: async () => null, isBlocked: () => false, log() {}, ownAddresses: () => new Set([owner]), onWaiting() {},
  }, { storage, wait: async () => {} });
  const note = seal();
  history.push(ask("a1", note, at), ask("a2", note, at + 1_000));
  const first = make(); await first.refresh({ force: true });
  assert.deepEqual(first.requests().map((r) => r.id), ["a1".repeat(32)], "the first is the one that was asked");
  history.push(ask("a3", note, at + 2_000), ask("a4", seal(), at + 3_000));
  const again = make(); await again.refresh({ force: true });
  assert.deepEqual(again.requests().map((r) => r.id), ["a4".repeat(32), "a1".repeat(32)], "asked afresh is a request");
  // a list from before notes were kept: its own notes are only noted
  const saved = JSON.parse(storage.getItem(`${owner}:${GIFT_REQUESTS_KEY}`)); assert.equal(saved.seals.length, 2); delete saved.seals;
  storage.setItem(`${owner}:${GIFT_REQUESTS_KEY}`, JSON.stringify(saved));
  history.push(ask("a5", note, at + 4_000));
  const older = make(); await older.refresh({ force: true });
  assert.deepEqual(older.requests().map((r) => r.id), ["a4".repeat(32), "a1".repeat(32)]);
});

await test("absurd numbers from a server draw nothing, and a tip from a quantum-safe address offers no coins to pick", () => {
  assert.equal(Explorer.daysUntil(1e18, 0), "36500 days");
  assert.deepEqual(Explorer.pricePoints([[1, 0.1], [2, 1e40], [3, -1], [1e20, 1], [4, 0.2]]).map((p) => p.value), [0.1, 0.2]);
  assert.match(fn(app, "tipRenderFee"), /coinToggle\.hidden = tipSourceIsQuantum\(\);/);
  assert.match(fn(app, "tipRefreshState"), /coinsLeftBehindNote\(tip\.coinsLeftBehind\)/);
  assert.match(read("ui/quantum-safe-screens.js"), /"Quantum-Safe From Your Next Text"/);
});

console.log(`K 02665da9: ${passed} passed`);
