// The January 1 audit of the whole app (AUDIT_2027-01-01.md): its fixes, each run as the app runs it where that can be done
// without a browser. The wallet subscription has its own file (test-wallet-subscription.mjs).
//
//   node tools/test-audit-2027-01-01.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
globalThis.localStorage = new MemoryStorage();
globalThis.WebSocket ||= class {};

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), rooms = read("ui/broadcasts.js"), posts = read("ui/kaposts.js"), kusdt = read("ui/kusdt-screens.js");
const fn = (src, name) => {
  const i = src.search(new RegExp(`^(export )?(async )?function ${name}\\(`, "m"));
  assert.ok(i >= 0, name);
  return src.slice(i, src.indexOf("\n}\n", i) + 2).replace(/^export /, "");
};
let passed = 0, failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

// --- groups: who still waits for a key ---------------------------------------------------------------
const G = await import("../engine/group.js");
const { GroupManager } = await import("../engine/group-store.js");
const KEY = (n) => n.toString(16).padStart(64, "0");
const person = (name, n) => ({ address: `kaspa:qz${name.padEnd(59, "a")}`, key: KEY(n) });
const ME = person("me", 0x51), ANN = person("ann", 0xad), BEN = person("ben", 0x0c), CY = person("cy", 0x0d);
const PUB = new Map([ME, ANN, BEN, CY].map((w) => [w.address, G.bytesToHex(G.xOnlyPublicKey(w.key))]));
const toHex = (text) => G.bytesToHex(new TextEncoder().encode(text));
function groupBox() {
  localStorage.clear();
  const box = { sent: [], refuse: () => null };
  const engine = {
    address: ME.address, privateKeyHex: ME.key, log() {}, groupIndexerUrl: () => "https://indexer.test",
    xOnlyPubKeyForAddress: async (address) => PUB.get(address),
    encryptGroupControl: async (address, json) => toHex(JSON.stringify({ to: address, body: json })),
    decryptGroupControl: async () => { throw new Error("not ours"); },
    async sendGroupPayload(payload) {
      const control = box.last;
      const error = box.refuse(control);
      if (error) throw error;
      box.sent.push(control);
      return { txids: ["t"] };
    },
    scanGroupControlByRecipientPage: async () => ({ rows: [], nextCursor: null, rawCount: 0 }),
    scanGroupMessagesSince: async () => { throw Object.assign(new Error("no"), { unsupported: true }); },
    scanGroupMessages: async () => [],
  };
  const manager = new GroupManager(engine);
  // what each control says and to whom; one try each, so a refusal is quick
  const encrypt = engine.encryptGroupControl;
  engine.encryptGroupControl = async (address, json) => { box.last = { to: address, ...JSON.parse(json) }; return encrypt(address, json); };
  const send = manager._sendControlToMember.bind(manager);
  manager._sendControlToMember = (member, json, options = {}) => send(member, json, { ...options, attempts: 1, delayMs: 0 });
  return { box, engine, manager };
}
const isRoot = (control, who) => control.to === who.address && Boolean(control.group_root_epoch);
const makeGroup = async ({ manager }) => (await manager.createGroup({ name: "Trip", memberAddresses: [ANN.address, BEN.address] })).groupId;
/** As if `ms` passed since the keys were handed out. */
const later = (manager, groupId, ms) => { manager._mutate(groupId, (fresh) => { if (fresh.owedSince) fresh.owedSince -= ms; }); for (const [key, at] of manager._owedTriedAt) manager._owedTriedAt.set(key, at - ms); };

await test("a group: everyone served, nobody owed", async () => {
  const g = groupBox(), id = await makeGroup(g);
  assert.equal(g.manager.getGroup(id).owedRoots, undefined);
  assert.ok(g.box.sent.some((c) => isRoot(c, ANN)) && g.box.sent.some((c) => isRoot(c, BEN)));
});

await test("a group: a notice that fails no longer stops the new key, which still goes to everyone", async () => {
  const g = groupBox(), id = await makeGroup(g);
  g.box.sent.length = 0;
  g.box.refuse = (c) => (c.group_root_epoch ? null : new Error("node down"));
  await g.manager.addMember(id, CY.address);
  for (const who of [ANN, BEN, CY]) assert.ok(g.box.sent.some((c) => isRoot(c, who)), who.address);
  assert.equal(g.manager.getGroup(id).owedRoots, undefined);
});

await test("a group: whoever the key didn't reach stays written down, and gets it with a later sync, once", async () => {
  const g = groupBox(), id = await makeGroup(g);
  g.box.refuse = (c) => (c.to === BEN.address ? new Error("node down") : null);
  await assert.rejects(g.manager.addMember(id, CY.address));
  assert.deepEqual(g.manager.getGroup(id).owedRoots, [BEN.address]);
  // a second manager is the app opened again
  const again = new GroupManager(g.engine);
  assert.deepEqual(again.getGroup(id).owedRoots, [BEN.address], "kept through a reload");
  g.box.refuse = () => null;
  g.box.sent.length = 0;
  await g.manager._resendOwedRoots();
  assert.equal(g.box.sent.length, 0, "not at once: another window may still be sending them");
  later(g.manager, id, 200_000);
  await g.manager._resendOwedRoots();
  assert.equal(g.box.sent.filter((c) => isRoot(c, BEN)).length, 1);
  assert.equal(g.box.sent.length, 1, "nobody else is paid for again");
  assert.equal(g.manager.getGroup(id).owedRoots, undefined);
  later(g.manager, id, 200_000);
  await g.manager._resendOwedRoots();
  assert.equal(g.box.sent.length, 1);
});

await test("a group: adding someone again who never got the key sends it; one that may have landed is left alone a while", async () => {
  const g = groupBox(), id = await makeGroup(g);
  g.box.refuse = (c) => (isRoot(c, CY) ? Object.assign(new Error("?"), { code: "SEND_OUTCOME_UNKNOWN" }) : null);
  await assert.rejects(g.manager.addMember(id, CY.address));
  g.box.refuse = () => null;
  g.box.sent.length = 0;
  later(g.manager, id, 200_000);
  await g.manager._resendOwedRoots();
  assert.equal(g.box.sent.length, 0, "it may still land");
  await g.manager.addMember(id, CY.address);
  assert.ok(isRoot(g.box.sent[0], CY));
  assert.equal(g.manager.getGroup(id).owedRoots, undefined);
  await g.manager.addMember(id, CY.address);
  assert.equal(g.box.sent.length, 1, "already served: nothing more is paid");
});

await test("a group: someone taken out is owed nothing, and no key goes out from another account", async () => {
  const g = groupBox(), id = await makeGroup(g);
  g.box.refuse = (c) => (c.to === BEN.address ? new Error("down") : null);
  await assert.rejects(g.manager.addMember(id, CY.address));
  g.box.refuse = () => null;
  await g.manager.removeMember(id, BEN.address);
  assert.equal(g.manager.getGroup(id).owedRoots, undefined);
  g.box.sent.length = 0;
  const record = g.manager.getGroup(id);
  g.box.refuse = () => { g.engine.address = ANN.address; return null; };
  await assert.rejects(g.manager._distributeRoot(record, record.currentEpoch));
  assert.equal(g.box.sent.length, 1, "it stops at the switch");
});

await test("a group from a backup: older keys are merged, what the backup doesn't carry stays, another admin is refused", async () => {
  const g = groupBox(), id = await makeGroup(g);
  await g.manager.addMember(id, CY.address);
  const held = g.manager.getGroup(id);
  const backup = { groupId: id, name: "Trip", isAdmin: true, adminAddress: ME.address, adminSigningPub: held.adminSigningPub, groupSeed: held.groupSeedHex, groupRootEpoch: "ab".repeat(32), blindingKey: held.blindingKeyHex,
    currentEpoch: 2, previousRoots: { 0: "11".repeat(32), 7: "22".repeat(32), x: "33".repeat(32), 8: "short" }, members: held.members };
  assert.equal(g.manager.importGroupRecord(backup), true);
  const now = g.manager.getGroup(id);
  assert.equal(now.previousRootsHex["0"], held.previousRootsHex["0"], "the one held wins");
  assert.equal(now.previousRootsHex["1"], held.groupRootEpochHex, "the key it moves on from is kept");
  assert.equal(now.previousRootsHex["7"], "22".repeat(32));
  assert.deepEqual(Object.keys(now.previousRootsHex).sort(), ["0", "1", "7"]);
  assert.equal(now.learnedAtMs, held.learnedAtMs);
  assert.equal(now.deviceIdHex, held.deviceIdHex);
  assert.equal(g.manager.importGroupRecord({ ...backup, currentEpoch: 3, adminSigningPub: PUB.get(ANN.address) }), false);
  assert.match(fn(app, "buildArchiveGroups"), /previousRoots: g\.previousRootsHex/);
});

// --- chats -------------------------------------------------------------------------------------------
await test("a message search ended by the next letter doesn't forget that something changed", async () => {
  const { createMessageSearch } = await import("../ui/message-search.js");
  let text = "old", clock = 0;
  const all = () => Array.from({ length: 4000 }, (_, i) => ({ kind: "chats", place: "p", id: `${i}`, sender: "s", isMine: false, at: i, text: i ? `m ${i}` : text }));
  let slow = false;
  const search = createMessageSearch({ shows: () => true, onChange() {}, now: () => clock, typingMs: 0,
    *readAll() { for (const m of all()) { if (slow && Number(m.id) % 500 === 0) { const until = performance.now() + 15; while (performance.now() < until); } yield m; } } });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  search.search("old"); await wait(60);
  assert.equal(search.hits.length, 1);
  text = "fresh"; search.changed(); clock += 30_000; slow = true;
  search.search("fres"); await wait(20); // reading again when the next letter comes
  slow = false;
  search.search("fresh"); await wait(80);
  assert.equal(search.hits.length, 1, "found what came in meanwhile");
});

await test("a send cut off by an account switch settles when its account is opened again", async () => {
  const { isLeftoverSend, startAccountRun } = await import("../ui/leftover-sends.js");
  const row = { createdAt: Date.now() + 5, status: "pending" };
  assert.equal(isLeftoverSend(row), false, "on its way");
  startAccountRun(Date.now() + 1000);
  assert.equal(isLeftoverSend(row), true);
  startAccountRun(1);
  assert.equal(isLeftoverSend(row), true, "never back");
  const scope = fn(app, "activateWalletDataScope");
  assert.match(scope, /if \(address && !atLaunch\) \{\n\s+startAccountRun\(\);\n\s+try \{ leftoverGroupSendsSettled\.clear\(\);/);
});

await test("a deleted chat's stamp is on the chain's clock, and what was in it stays out by its id", () => {
  let saved = null;
  const NOW = 1_000_000;
  const run = (messages) => {
    new Function("loadDeletedContactMap", "state", "chainNow", "saveDeletedContactMap", `${fn(app, "recordDeletedContactAddresses")}\nrecordDeletedContactAddresses(["kaspa:a"]);`)(
      () => ({}), { contacts: [{ id: "1", address: "kaspa:a" }], conversations: [{ contactId: "1", messages }] }, () => NOW, (map) => { saved = map["kaspa:a"]; });
    return saved;
  };
  assert.deepEqual(run([]), { at: NOW, txIds: [] });
  assert.deepEqual(run([{ txid: "x", createdAt: 500 }, { txid: "y", blockTime: 700, createdAt: 1 }, { createdAt: 900_000 }]), { at: 700, txIds: ["y", "x"] });
  assert.equal(run([{ txid: "z", createdAt: NOW + 60_000 }]).at, NOW, "a fast device never stamps the future");
  assert.match(fn(app, "isContactDeletedAsOf"), /if \(txId && txIds\?\.includes\(String\(txId\)\)\) return true;\n\s+const time/);
});

await test("the inbox reads a little behind its cursor; an edit that never left is out of the recovery copies", () => {
  assert.match(fn(read("engine/sync.js"), "fetchInboxMessages"), /startBlockTime: rewoundCursor\(cursor\)/);
  assert.match(fn(app, "sendEdit"), /if \(outcome\.goesBack\) \{\n\s+lastStateBackupWriteAt = 0;/);
});

await test("a phone backup's voice note plays, and only what went out is put in a backup or taken from one", () => {
  const text = new Function("PHONE_ARCHIVE_MAX_CONTENT_CHARS", "parseAudioEnvelope", `${fn(app, "phoneArchiveMessageText")}\nreturn phoneArchiveMessageText;`)(100, (raw) => (raw.startsWith("{voice") ? {} : null));
  assert.equal(text({ messageType: "audio" }, "{voice}"), "{voice}");
  assert.equal(text({ messageType: "audio" }, "unreadable"), "🎤 Voice message (from phone backup)");
  assert.equal(text({ messageType: "audio" }, `{voice${"x".repeat(200)}`), "🎤 Voice message (from phone backup)");
  const list = new Function("getGroupManager", "groupMessages", "archiveGroupSides", `${fn(app, "buildArchiveGroups")}\nreturn buildArchiveGroups();`)(
    () => ({ listGroups: () => [{ groupId: "g" }] }), () => [{ text: "sent", txId: "1" }, { text: "mine", msgIdHex: "2" }, { text: "failed", status: "failed" }, { text: "line", system: true, txId: "3" }, { text: "f2", msgIdHex: "9", status: "failed" }, { text: "waiting", txId: "pending_1" }], () => ({}));
  assert.deepEqual(list[0].messages.map((m) => m.content), ["sent", "mine"]);
  assert.match(app, /if \(\(!m\?\.txId && !m\?\.msgIdHex\) \|\| String\(m\?\.txId \|\| ""\)\.startsWith\("pending_"\)\) continue; \/\/ never went out/);
});

await test("a public chat: a Failed message stays Failed through a reload, and an edit cut off is Not confirmed", () => {
  assert.match(fn(rooms, "sendRoomRow"), /status: "failed" \} : m\);\n\s+saveCache\(\);/);
  assert.match(rooms, /for \(const edit of Object\.values\(edits \|\| \{\}\)\) if \(edit\?\.status === "pending"\) edit\.status = ROOM_UNCONFIRMED;/);
});

// --- wallet ------------------------------------------------------------------------------------------
await test("a restored backup keeps both rows of one transaction between two imported addresses", async () => {
  const P = await import("../ui/portfolio-sync.js");
  const t = Date.UTC(2026, 11, 1);
  const row = (n, type, amountKas, sourceAddress, sourceTxId) => ({ id: `${n}0000000-0000-4000-8000-000000000000`, type, amountKas, fiatValue: 1, fiatCurrency: "usd", timestamp: t + n, notes: null, sourceAddress, sourceTxId, updatedAt: t + n });
  const list = [{ id: "11111111-1111-4111-8111-111111111111", name: "Mine", createdAt: t, updatedAt: t, transactions: [row(3, "buy", 1000, "kaspa:a", "tx2"), row(1, "sell", 100, "kaspa:a", "tx1"), row(2, "transfer", 899.99, "kaspa:b", "tx1")] }];
  const file = JSON.parse(JSON.stringify(P.portfolioSyncToArchive(P.portfolioSyncForArchive(P.portfolioSyncFromDesktop(list, [], [])))));
  const fresh = P.portfolioSyncFromDesktop([{ id: "22222222-2222-4222-8222-222222222222", name: "Portfolio 1", createdAt: t + 99, transactions: [] }], [], []);
  const rows = (sides) => P.portfolioSyncToDesktop(P.mergePortfolioSync(sides)).portfolios[0].transactions.map((r) => r.type).sort();
  assert.deepEqual(rows([fresh, P.portfolioSyncFromArchive(file)]), ["buy", "sell", "transfer"]);
  // the same import on two devices is still one row
  const other = [{ ...list[0], transactions: [{ ...row(1, "sell", 100, "KASPA:A", "tx1"), id: "90000000-0000-4000-8000-000000000000" }] }];
  assert.deepEqual(rows([P.portfolioSyncFromArchive(file), P.portfolioSyncFromDesktop(other, [], [])]), ["buy", "sell", "transfer"]);
  assert.match(read("ui/portfolio.js"), /if \(direction\.isOutgoing && soldFromAnother\.has\(txId\)\) continue;/);
});

await test("kUSDT waiting in a chat: built again and unanswered, it's that transaction that is followed and sent again", async () => {
  const calls = [], watched = [];
  const made = (txid) => ({ txid, amount: 5n, fee: 10n, kasToRecipient: 1n, feeFromTokenKas: false, from: { holdingId: "h" }, recipient: "r", owner: "me" });
  const staged = { conversationId: "c", contactAddress: "r", owner: "me", prepared: made("OLD"), outcomeUnknown: false, needsRebuild: true, sending: false };
  let dropped = false;
  const env = {
    SEND_OUTCOME_UNKNOWN: "SEND_OUTCOME_UNKNOWN", isReviewStale: () => false, TRANSFER_MESSAGES: { cantBuild: "x" },
    wallet: { heldHoldings: () => [{ id: "h" }], coinsOf: () => [], storeFor: () => ({}), submit: async (p, o) => {
      calls.push([p.txid, o.retryingUnknown]);
      if (calls.length === 1) throw Object.assign(new Error("lost"), { code: "SEND_OUTCOME_UNKNOWN" });
      return { txid: p.txid };
    } },
    deps: { secretKeyFor: () => null, engine: {}, network: "", log() {} }, prepareTransfer: async () => made("NEW"),
    stagedKusdtHere: () => (dropped ? null : staged), recordTokenPayment() {}, syncComposerSlots() {}, dropStagedKusdt() { dropped = true; }, composer: null, activeConversationId: "c", composerMode: "message", editingMessageId: null,
    followUnknownKusdtSend: (txid) => watched.push(txid), showCopyToast() {}, kusdtErrorMessage: (e) => e.message,
  };
  const send = new Function(...Object.keys(env), `${fn(kusdt, "submitStagedKusdt")}\n${fn(app, "sendStagedKusdt")}\nreturn sendStagedKusdt;`)(...Object.values(env));
  await send();
  await send();
  assert.deepEqual(calls, [["NEW", false], ["NEW", true]]);
  assert.deepEqual(watched, ["NEW"]);
  assert.equal(dropped, true);
});

await test("a faster fee that takes one more coin: the Review names what the send pays", async () => {
  const kaspa = await import("../kaspa/kaspa.js");
  await kaspa.default({ module_or_path: readFileSync(new URL("../kaspa/kaspa_bg.wasm", import.meta.url)) });
  const T = await import("../engine/transactions.js");
  const wallet = (n) => new kaspa.PrivateKey(KEY(n)), key = wallet(0x5a4d);
  const from = key.toAddress("mainnet").toString(), to = wallet(0x5a4e).toAddress("mainnet").toString();
  const K = 100_000_000n;
  const coins = (amounts) => amounts.map((amount, i) => ({ address: from, outpoint: { transactionId: String(i + 1).repeat(64), index: 0 }, amount, scriptPublicKey: kaspa.payToAddressScript(from), blockDaaScore: 1n, isCoinbase: false }));
  const rpcWith = (amounts) => ({ getUtxosByAddresses: async () => ({ entries: coins(amounts) }), getServerInfo: async () => ({ isSynced: true }), submitTransaction: async () => { throw new Error("REACHED THE NODE"); } });
  const price = (amounts, amountKas, extraFeeSompi) => T.estimateOnchainFeeDetail({ kaspa, rpc: rpcWith(amounts), sourceAddress: from, destinationAddress: to, amountKas, extraFeeSompi });
  for (const [amountKas, times] of [["9.997", 2n], ["9.997", 5n]]) {
    const first = await price([10n * K, 5n * K], amountKas);
    const again = await price([10n * K, 5n * K], amountKas, first.feeSompi * (times - 1n));
    assert.ok(again.feeSompi > first.feeSompi, `${amountKas} x${times}: ${first.feeSompi} then ${again.feeSompi}`);
    // the first Review's fee is refused; the one worked out again, as the screen does, goes out
    const send = (shown, extra) => T.sendKaspa({ kaspa, rpc: rpcWith([10n * K, 5n * K]), privateKey: key, sourceAddress: from, destinationAddress: to, amountKas, extraFeeSompi: extra, expectedFeeSompi: shown, escalateOrphan: false });
    await assert.rejects(send(first.feeSompi * times, first.feeSompi * (times - 1n)), (error) => error.code === "SEND_FEE_CHANGED");
    await assert.rejects(send(again.feeSompi * times, again.feeSompi * (times - 1n)), /REACHED THE NODE|instance of RpcClient/); // past the fee check, at the submit
  }
  const normal = await price([10n * K, 5n * K], "9.997"), roomy = await price([10n * K, 5n * K], "5", 400_000n);
  assert.equal(roomy.feeSompi, (await price([10n * K, 5n * K], "5")).feeSompi, "no other coin needed: the same fee");
  assert.equal((await price([10n * K], "9.997", 400_000n)).feeSompi, normal.feeSompi, "more than there is: priced without it");
});

await test("a Multi Send's leftover and a raised fee's are known as this device's own before they go out", () => {
  const multi = read("engine/index.js");
  const at = multi.indexOf("if (plan.changeGoesToFresh) tellOwnChange(tx.id, changeAddress);");
  assert.ok(at > 0 && at < multi.indexOf('label: "Multi send"'));
  const noted = [];
  const raised = new Function("ownChangeLedger", "noteOwnChange", `${fn(app, "noteRaisedOwnChange")}\nreturn noteRaisedOwnChange;`)(() => ({ "a|kaspa:x": 1, "b|kaspa:y": 1 }), (note) => noted.push(note));
  raised(["a"], "c");
  assert.deepEqual(noted, [{ txid: "c", address: "kaspa:x" }]);
});

// --- accounts, Posts, chess --------------------------------------------------------------------------
await test("Posts: a like on an open page draws it again; a page that couldn't be read says so", () => {
  const drawn = [];
  const run = (panel, onTop = true) => { drawn.length = 0; new Function("renderFeed", "renderThread", "renderToasts", "activePanel", "panelOnTop", "renderSearchResults", "renderPanel", `${fn(posts, "renderAll")}\nrenderAll();`)(
    () => {}, () => {}, () => {}, panel, () => onTop, () => drawn.push("search"), () => drawn.push("panel")); return [...drawn]; };
  assert.deepEqual(run({ type: "profile" }), ["panel"]);
  assert.deepEqual(run({ type: "search" }), ["search"]);
  assert.deepEqual(run({ type: "notifications" }), []);
  assert.deepEqual(run({ type: "profile" }, false), []);
  assert.deepEqual(run(null), []);
  assert.match(posts, /feedItems\.length === 0 && \(panel\.failed \|\| \(panel\.tab === "replies" && panel\.repliesFailed\)\)\n\s+\? activityFailedHtml\(\)/);
  assert.match(posts, /items\.length === 0 && panel\.failed\n\s+\? activityFailedHtml\(\)/);
});

await test("a chess square says its name, what stands on it and what it can do", async () => {
  const { squareLabel, squareAttributes } = await import("../ui/chess-board-keys.js");
  assert.equal(squareLabel({ file: 4, rank: 3 }, null, { legal: true }), "e4, empty, can move here");
  assert.match(squareLabel({ file: 0, rank: 0 }, { color: "white", type: "rook" }, { selected: true }), /^a1, white rook, selected$/);
  assert.match(squareAttributes({ file: 0, rank: 7 }, null, { first: true }), /role="button" tabindex="0" data-board-square="0,7"/);
  assert.match(read("ui/chess-tournaments.js"), /screenEl\.addEventListener\("click", onClick\);\n\s+wireBoardKeys\(screenEl\);/);
});

await test("the recovery words and account key screens close with the account", () => {
  assert.match(fn(app, "closeKeySheets"), /closeSeedQrScreen\(/);
  assert.match(fn(app, "closeKeySheets"), /closeAccountKpubScreen\(/);
});

console.log(`audit 2027-01-01: ${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
