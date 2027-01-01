// K 953af3a1 (AUDIT_2026-12-21.md): the whole-app audit's fixes for groups, rooms, gifts, gift requests and Posts that apply to
// Desktop. M3 and Battery 1 / 7 don't: Desktop has no awaiting-root state (a new epoch or an archived root drops the group's
// cursors, engine/group-store.js _commitRoot / _archivePreviousRoot) and one group pass per sweep (syncGroups' in-flight guard).
//   node tools/test-ios-953af3a1-groups.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}
globalThis.localStorage = new MemoryStorage();

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const G = await import("../engine/group.js");
const { GroupManager } = await import("../engine/group-store.js");
const QS = await import("../engine/quantum-safe.js");
const enc = new TextEncoder();
const hex = (bytes) => Buffer.from(bytes).toString("hex");
let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };

// --- groups -------------------------------------------------------------------------------------------------------------

const KEY = (n) => n.toString(16).padStart(64, "0");
function wallet(n) {
  const key = KEY(n);
  const address = QS.addressOfKey(schnorr.getPublicKey(QS.hexToBytes(key)), "kaspa:");
  const keys = QS.quantumSafeKeys(new Uint8Array(64).fill(n), address);
  const record = QS.parseKeyRecord(QS.encodeKeyRecord(QS.makeKeyRecord(keys, { kid: 0, createdMs: 1, chattingPrivateKey: QS.hexToBytes(key) })));
  return { key, address, keys, record };
}
const ADMIN = wallet(0x21), ALICE = wallet(0x22), BOB = wallet(0x23);
const ALL = [ADMIN, ALICE, BOB];
const byAddress = (address) => ALL.find((w) => w.address === address);
function managerFor(me, state = { canSeal: true }) {
  const sent = [];
  const engine = {
    address: me.address, privateKeyHex: me.key, log() {}, sent,
    quantumSafeSession: () => (state.canSeal ? { keys: me.keys } : null),
    async xOnlyPubKeyForAddress(address) { return G.bytesToHex(QS.xOnlyKeyOfAddress(address)); },
    async quantumSafeLookup(address) {
      if (!state.canSeal) return null;
      const w = byAddress(String(address).toLowerCase());
      return w ? { status: "key", record: w.record } : { status: "unknown" };
    },
    async encryptGroupControl(address, json, { quantumSafe = false } = {}) {
      const plain = enc.encode(json);
      if (quantumSafe) return address === me.address ? QS.bytesToHex(QS.sealSelf(plain, me.keys.selfKey)) : QS.bytesToHex(QS.boxTo(plain, byAddress(address).record, address));
      return QS.bytesToHex(enc.encode(JSON.stringify({ to: address, json })));
    },
    async sendGroupPayload(wire) { sent.push(wire); return { txids: [`tx${sent.length}`] }; },
    scanGroupControlByRecipientPage: async () => ({ rows: [], nextCursor: null, rawCount: 0 }),
  };
  return { mgr: new GroupManager(engine), engine, state };
}
const copyStorage = (from) => { const next = new MemoryStorage(); for (const [k, v] of from.map) next.map.set(k, v); return next; };

/** K quantumSafeRoot, written out from the Swift: HKDF(QuantumSafeKeys.root, "kachat-pq-group-root-v1", groupId ||
 *  epoch.bigEndian || SHA256(roster addresses lowercased, sorted, joined "\n")). */
function swiftQuantumSafeRoot(seed64, account, groupId, epoch, members) {
  const root = hkdf(sha256, seed64, enc.encode("kachat-pq-v1"), enc.encode(account.toLowerCase()), 32);
  const be = new Uint8Array(8);
  new DataView(be.buffer).setBigUint64(0, BigInt(epoch), false);
  const roster = members.map((a) => a.toLowerCase()).sort().join("\n");
  return hkdf(sha256, root, enc.encode("kachat-pq-group-root-v1"), new Uint8Array([...groupId, ...be, ...sha256(enc.encode(roster))]), 32);
}

await test("M4: a quantum-safe root comes from the admin's words, byte for byte as K works it out", () => {
  const seed = new Uint8Array(64).fill(0x21), account = "kaspa:qqexampleadmin";
  const groupId = new Uint8Array(32).map((_, i) => i), members = ["kaspa:qqexampleadmin", "kaspa:QQBOB", "kaspa:qqalice"];
  // the known answer, from the Swift's steps by hand
  const expected = "f9a28e67f2e2ea3fa5c7389f5c611578da2e61803c550485af172c1fe93dc9a2";
  assert.equal(hex(swiftQuantumSafeRoot(seed, account, groupId, 7, members)), expected);
  const engine = { address: account, quantumSafeSession: () => ({ keys: QS.quantumSafeKeys(seed, account) }) };
  const mgr = new GroupManager(engine);
  assert.equal(hex(mgr._quantumSafeRoot(groupId, 7, members.map((address) => ({ address })))), expected);
  // another epoch or roster is another root; another account's keys, or none, give none
  assert.notEqual(hex(mgr._quantumSafeRoot(groupId, 8, members.map((address) => ({ address })))), expected);
  assert.notEqual(hex(mgr._quantumSafeRoot(groupId, 7, members.slice(1).map((address) => ({ address })))), expected);
  engine.address = "kaspa:qqsomeoneelse";
  assert.equal(mgr._quantumSafeRoot(groupId, 7, []), null);
  assert.equal(new GroupManager({ address: account })._quantumSafeRoot(groupId, 7, []), null);
});

await test("M4: two of the admin's devices upgrading the same group at once give it one root, never the seed's", async () => {
  globalThis.localStorage = new MemoryStorage();
  const shared = { canSeal: false };
  const { mgr } = managerFor(ADMIN, shared);
  const group = await mgr.createGroup({ name: "Two devices", memberAddresses: [ALICE.address, BOB.address] });
  assert.ok(!mgr.isQuantumSafe(group.groupId));
  const before = copyStorage(globalThis.localStorage);
  const upgrade = async () => {
    const { mgr: device } = managerFor(ADMIN, { canSeal: true });
    assert.deepEqual(await device.upgradeGroupsToQuantumSafeIfReady(), [group.groupId]);
    return device.getGroup(group.groupId);
  };
  const first = await upgrade();
  globalThis.localStorage = copyStorage(before);
  const second = await upgrade();
  assert.equal(first.currentEpoch, 1);
  assert.equal(second.groupRootEpochHex, first.groupRootEpochHex, "the same root on both devices");
  assert.equal(first.groupRootEpochHex, hex(swiftQuantumSafeRoot(new Uint8Array(64).fill(0x21), ADMIN.address, G.hexToBytes(group.groupId), 1, first.members.map((m) => m.address))));
  assert.notEqual(first.groupRootEpochHex, hex(G.deriveGroupRootEpoch(G.hexToBytes(group.groupSeedHex), G.hexToBytes(group.groupId), 1)));
  // a member taken out later: that epoch's root from the words too, with the new roster
  const { mgr: device } = managerFor(ADMIN, { canSeal: true });
  await device.removeMember(group.groupId, BOB.address);
  const after = device.getGroup(group.groupId);
  assert.equal(after.groupRootEpochHex, hex(swiftQuantumSafeRoot(new Uint8Array(64).fill(0x21), ADMIN.address, G.hexToBytes(group.groupId), 2, [ADMIN.address, ALICE.address])));
});

await test("Low: on the admin's devices a quantum-safe epoch with no root yet isn't read with the seed's", async () => {
  globalThis.localStorage = new MemoryStorage();
  const { mgr } = managerFor(ADMIN, { canSeal: false });
  const group = await mgr.createGroup({ name: "Old way", memberAddresses: [ALICE.address] });
  const record = mgr.getGroup(group.groupId);
  const seedRoot = (epoch) => hex(G.deriveGroupRootEpoch(G.hexToBytes(record.groupSeedHex), G.hexToBytes(record.groupId), epoch));
  // an ordinary group: the seed gives the next epoch's root and an older one's
  assert.equal(mgr._rootHexFor(record, 1), seedRoot(1));
  // quantum-safe now: not the epoch above it, nor an older quantum-safe one without its archived root
  mgr._noteQuantumSafeEpoch(group.groupId, 0);
  assert.equal(mgr._rootHexFor(record, 0), record.groupRootEpochHex);
  assert.equal(mgr._rootHexFor(record, 1), null);
  const later = { ...record, currentEpoch: 3, groupRootEpochHex: "ab".repeat(32), previousRootsHex: { 2: "cd".repeat(32) } };
  mgr._noteQuantumSafeEpoch(group.groupId, 2);
  assert.equal(mgr._rootHexFor(later, 2), "cd".repeat(32));
  assert.equal(mgr._rootHexFor({ ...later, previousRootsHex: {} }, 2), null);
  assert.equal(mgr._rootHexFor(later, 1), seedRoot(1), "an epoch that went out today's way still has the seed's");
});

await test("Low: the automatic upgrade doesn't rotate a group another of the admin's devices made quantum-safe meanwhile", async () => {
  globalThis.localStorage = new MemoryStorage();
  const state = { canSeal: false };
  const { mgr, engine } = managerFor(ADMIN, state);
  const group = await mgr.createGroup({ name: "Race", memberAddresses: [ALICE.address] });
  state.canSeal = true;
  engine.sent.length = 0;
  // the lock is held (a root being applied) while the upgrade decides; that root makes the group quantum-safe
  let release;
  const held = mgr._withGroupLock(() => new Promise((resolve) => { release = resolve; }));
  const upgrading = mgr.upgradeGroupsToQuantumSafeIfReady();
  await new Promise((resolve) => setTimeout(resolve, 10));
  mgr._noteQuantumSafeEpoch(group.groupId, 0);
  release();
  await held;
  assert.deepEqual(await upgrading, []);
  assert.equal(mgr.getGroup(group.groupId).currentEpoch, 0, "not rotated twice");
  assert.equal(engine.sent.length, 0, "nothing paid for");
});

// --- rooms --------------------------------------------------------------------------------------------------------------

await test("Low: a room message the indexer missed once gets its reactions and edits again when it comes back", () => {
  const rooms = read("ui/broadcasts.js");
  const at = rooms.indexOf("function dropRowsTheIndexerNoLongerHas(");
  const body = rooms.slice(at, rooms.indexOf("\n}\n", at));
  assert.match(body, /const removed = removeRoomRows\(channel, rows, gone\);\n\s+if \(!removed\) return 0;\n(\s+\/\/.*\n)?\s+appliedRowsByChannel\.delete\(channel\);/);
});

// --- gift requests ------------------------------------------------------------------------------------------------------

const memory = () => { const map = new Map(); return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }; };
const { createGiftRequestManager } = await import("../ui/gift-request-manager.js");
const { GiftRequestPot } = await import("../engine/gift-request.js");
const gkey = (n) => new Uint8Array(32).fill(n), gaddress = (n) => QS.addressOfKey(schnorr.getPublicKey(gkey(n)), "kaspa:");
const OWNER = gaddress(0x31), ASKER = gaddress(0x32);
const ownerRecord = QS.parseKeyRecord(QS.encodeKeyRecord(QS.makeKeyRecord(QS.quantumSafeKeys(new Uint8Array(64).fill(0x41), OWNER), { kid: 0, createdMs: 1, chattingPrivateKey: gkey(0x31) })));
const V1 = GiftRequestPot.forAddress(OWNER, 1).address, V2 = GiftRequestPot.forAddress(OWNER, 2).address;
const potCoin = (c) => ({ transactionId: c.repeat(32), index: 0, amountSompi: "200000000", blockDaaScore: 1, covenantId: null });
const BOX = [0xff, 0x4b, 0x51, 0x04];
function asker(coins, submitted = [], extra = {}) {
  return createGiftRequestManager({ account: () => ASKER, scopedKey: (k) => `${ASKER}:${k}`, privateKey: () => gkey(0x32), utxos: async ([a]) => coins[a] || [],
    virtualDaa: async () => 100_000n, history: async () => ({ transactions: [], complete: true }), lookupKey: async () => ({ status: "key", record: ownerRecord }),
    submit: async (spend) => { submitted.push(spend); }, ...extra }, { storage: memory(), wait: async () => {} });
}

await test("M6: a link whose version 2 pot is closed while version 1 holds Kaspa takes requests there, sealed today's way", async () => {
  const coins = { [V1]: [potCoin("aa")], [V2]: [] }, submitted = [];
  const manager = asker(coins, submitted);
  assert.equal((await manager.status(OWNER)).status, "open");
  const request = await manager.prepare(OWNER, "hello");
  assert.equal(request.pot.version, 1);
  await manager.start(request);
  assert.equal(submitted.length, 1);
  assert.notDeepEqual([...submitted[0].model.payload.slice(16, 20)], BOX, "today's way, not a box");
  // both closed: closed
  assert.equal((await asker({ [V1]: [], [V2]: [] }).status(OWNER)).status, "closed");
});

await test("M6: a request on version 2 that finds it closed, nothing tried, asks version 1 once", async () => {
  const coins = { [V1]: [potCoin("aa")], [V2]: [potCoin("bb")] }, submitted = [];
  const manager = asker(coins, submitted);
  await manager.status(OWNER);
  const request = await manager.prepare(OWNER, "hello");
  assert.equal(request.pot.version, 2);
  coins[V2] = []; // taken by others before its turn
  await manager.start(request);
  assert.equal(submitted.length, 1);
  assert.notDeepEqual([...submitted[0].model.payload.slice(16, 20)], BOX, "sealed again, for version 1");
  // version 1 closes too: closed, never back to version 2 and round again
  const none = { [V1]: [], [V2]: [potCoin("bb")] }, again = [];
  const other = asker(none, again);
  await other.status(OWNER);
  const next = await other.prepare(OWNER, "hi");
  none[V2] = [];
  await assert.rejects(other.start(next), (error) => error?.code === "closed");
  assert.equal(again.length, 0);
});

await test("Low: a request's history isn't read again on every pot read", async () => {
  const storage = memory(), reads = [];
  let at = Date.UTC(2026, 11, 21);
  const OWNERKEY = gkey(0x31);
  const ownerAccount = OWNER;
  const manager = createGiftRequestManager({ account: () => ownerAccount, scopedKey: (k) => `${ownerAccount}:${k}`, privateKey: () => OWNERKEY, utxos: async () => [],
    virtualDaa: async () => 100_000n, history: async (address) => { reads.push(address); return { transactions: [], complete: false }; } }, { storage, now: () => at, wait: async () => {} });
  // twelve waiting requests whose facts never settle, and a gift whose amount isn't known yet
  const requests = Array.from({ length: 12 }, (_, i) => ({ id: i.toString(16).padStart(64, "0"), address: gaddress(0x40 + i), message: "", mark: "m", at: at - (i + 1) * 60_000, answer: { kind: "waiting" } }));
  requests.push({ id: "f".repeat(64), address: gaddress(0x60), message: "", mark: "m", at: at - 60_000, answer: { kind: "gifted", sompi: "0", txId: "e".repeat(64) } });
  storage.setItem(`${ownerAccount}:kachat-gift-requests-v1`, JSON.stringify({ requests, deleted: [] }));
  const askers = new Set(requests.map((r) => r.address));
  const asked = () => reads.filter((a) => askers.has(a));
  await manager.refresh({ force: true });
  const first = asked().length;
  assert.ok(first >= 11 && first <= 13, `ten facts a pass and the gift's amount: ${first}`);
  await manager.refresh({ force: true });
  assert.ok(asked().length - first <= 2, "not the same ten again at once");
  at += 31 * 60_000;
  await manager.refresh({ force: true });
  assert.ok(asked().length - first >= 10, "after half an hour, read again");
});

// --- gifts --------------------------------------------------------------------------------------------------------------

await test("Low (M8): an older build's look is one full look, a look again comes in two weeks and covers every minute since", async () => {
  const { createGiftManager } = await import("../ui/gift-manager.js");
  const { GIFT_FIRST_SLOT } = await import("../engine/kaspa-gift.js");
  const DAY = 86_400_000, storage = memory(), asked = [];
  let at = GIFT_FIRST_SLOT + 100 * DAY;
  const manager = () => createGiftManager({ account: () => "kaspa:me", ownKey: () => new Uint8Array(32).fill(2), root: () => new Uint8Array(32).fill(4), privateKey: () => null, scopedKey: (k) => k,
    readCoins: async () => [], history: async () => ({ transactions: [], complete: true }), findAddresses: async (input) => { asked.push(input); return []; } }, { storage, now: () => at, wait: () => new Promise(() => {}) });
  storage.map.set("kachat-gifts-looked-v1", "true");
  await manager().run();
  assert.deepEqual([asked.length, asked[0].from, asked[0].minutesFrom], [1, GIFT_FIRST_SLOT, undefined], "never \"looked just now\"");
  const first = at;
  at += 13 * DAY; await manager().run();
  assert.equal(asked.length, 1);
  at += 2 * DAY; await manager().run();
  assert.equal(asked.length, 2);
  assert.equal(asked[1].minutesFrom, first - DAY, "the minutes since a day before the last look");
  // the work itself looks at those minutes, beyond the 30 days
  const { covenantWork } = await import("../engine/covenant-work.js");
  const now = GIFT_FIRST_SLOT + 60 * DAY, from = now - 40 * DAY, to = from + 10 * 60_000;
  const input = { root: new Uint8Array(32).fill(4), sender: schnorr.getPublicKey(gkey(7)), from, to, now, testnet: false };
  const plain = covenantWork("giftAddresses", input), wide = covenantWork("giftAddresses", { ...input, minutesFrom: now - 45 * DAY });
  assert.ok(plain.every(([, moment]) => moment % (15 * 60_000) < 4), "quarters only within 30 days");
  assert.ok(wide.length > plain.length && wide.some(([, moment]) => moment % (15 * 60_000) >= 60_000));
});

// --- Posts --------------------------------------------------------------------------------------------------------------

const posts = read("ui/kaposts.js");
/** A top-level function of ui/kaposts.js on its own. */
const grab = (name) => {
  const at = posts.search(new RegExp(`\\n(async )?function ${name}\\(`));
  assert.ok(at > 0, name);
  return posts.slice(at + 1, posts.indexOf("\n}\n", at) + 2);
};

await test("M5: a wallet-only account sends its scheduled posts, never purges them", async () => {
  const make = ({ walletOnly, postsOn, entries }) => {
    const calls = [];
    const storage = memory();
    storage.setItem("scheduled", JSON.stringify(entries));
    const deps = { noPostsHere: () => walletOnly, accountScopedKey: () => "scheduled", engine: { address: "kaspa:me" } };
    const body = `let scheduledGeneration = 0, scheduledPosts = []; const SCHEDULED_KEY = "k";
      ${grab("loadScheduled")} ${grab("noPostsAccount")} ${grab("scheduledPostsGoOut")}
      return { loadScheduled, scheduledPostsGoOut };`;
    const run = new Function("deps", "localStorage", "postsFeatureOn", "publishReserved", "purgeScheduledPostsForPostsOff", "sendDueScheduled", body)(
      deps, storage, () => postsOn, () => {}, async () => { calls.push("purge"); }, async () => { calls.push("send"); });
    run.loadScheduled();
    return { calls, goesOut: run.scheduledPostsGoOut() };
  };
  const entries = [{ id: "a", status: "scheduled", notBefore: 1, spentOutpoints: ["x:0"] }];
  assert.deepEqual(make({ walletOnly: true, postsOn: false, entries }), { calls: ["send"], goesOut: true });
  assert.deepEqual(make({ walletOnly: false, postsOn: false, entries }), { calls: ["purge"], goesOut: false }, "Posts off still purges");
  assert.deepEqual(make({ walletOnly: false, postsOn: true, entries }), { calls: [], goesOut: true });
  // the send path, the indexer reads and hand-overs go by it, the Posts screens by Posts
  for (const name of ["sendDueScheduledNow", "refreshScheduledFromServer"]) assert.match(grab(name), /if \(!scheduledPostsGoOut\(\)\) \{ await purgeScheduledPostsForPostsOff\(\); return; \}/, name);
  assert.match(grab("sendDueScheduledNow"), /postsOn: scheduledPostsGoOut,[\s\S]*postsOn: scheduledPostsGoOut\(\) \}\)/);
  assert.match(grab("refreshScheduledFromServer"), /fetchScheduledPosts\(\{ engine: deps\.engine, postsOn: scheduledPostsGoOut\(\) \}\)/);
  assert.match(read("ui/app.js"), /noPostsHere: \(\) => /);
});

// --- rules --------------------------------------------------------------------------------------------------------------

await test("Rule: Arcade's arrow buttons carry labels", () => {
  const arcade = read("ui/arcade.js");
  assert.match(arcade, /const ARROW_NAMES = \{ U: "Up", D: "Down", L: "Left", R: "Right" \};/);
  assert.match(arcade, /data-arcade-dir="\$\{d\}" aria-label="\$\{ARROW_NAMES\[d\]\}"/);
});

console.log(`test-ios-953af3a1-groups: ${passed} passed`);
