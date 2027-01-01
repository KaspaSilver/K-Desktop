// Quantum-safe groups (K a943d638, 9ca47639; QUANTUM_SAFE_CHATS.md section 9) in engine/group-store.js: a group made with
// members who all have a published key is quantum-safe from the start (a random root, each member's copy a box, the
// admin's own self-sealed, no epoch notice); an existing group turns so by itself once everyone has a key; a quantum-safe
// group refuses anyone without one; a member marks it quantum-safe only from a box, the admin's devices only from their
// own copy (audit 2026-12-19 High 1, Medium 1). Real X-Wing and ChaCha20-Poly1305; the chain send is a stub.
//
//   node tools/test-quantum-safe-groups.mjs
import assert from "node:assert/strict";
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

const G = await import("../engine/group.js");
const { GroupManager } = await import("../engine/group-store.js");
const QS = await import("../engine/quantum-safe.js");

const KEY = (n) => n.toString(16).padStart(64, "0");
function wallet(n, { published = true } = {}) {
  const key = KEY(n);
  const address = QS.addressOfKey(schnorr.getPublicKey(QS.hexToBytes(key)), "kaspa:");
  const seed = new Uint8Array(64).fill(n);
  const keys = QS.quantumSafeKeys(seed, address);
  const record = published ? QS.parseKeyRecord(QS.encodeKeyRecord(QS.makeKeyRecord(keys, { kid: 0, createdMs: 1, chattingPrivateKey: QS.hexToBytes(key) }))) : null;
  return { key, address, keys, record };
}
const ADMIN = wallet(0x21), ALICE = wallet(0x22), BOB = wallet(0x23), CAROL = wallet(0x24, { published: false });
const ALL = [ADMIN, ALICE, BOB, CAROL];
const byAddress = (address) => ALL.find((w) => w.address === address);

function engineFor(me, { canSeal = true } = {}) {
  const sent = [];
  const engine = {
    address: me.address,
    privateKeyHex: me.key,
    log() {},
    sent,
    async xOnlyPubKeyForAddress(address) { return G.bytesToHex(QS.xOnlyKeyOfAddress(address)); },
    async quantumSafeLookup(address) {
      if (!canSeal) return null;
      const w = byAddress(String(address).toLowerCase());
      return w?.record ? { status: "key", record: w.record } : (w ? { status: "none" } : { status: "unknown" });
    },
    async encryptGroupControl(address, json, { quantumSafe = false } = {}) {
      const plain = new TextEncoder().encode(json);
      if (quantumSafe) {
        if (address === me.address) return QS.bytesToHex(QS.sealSelf(plain, me.keys.selfKey));
        const w = byAddress(address);
        if (!w?.record) throw new Error("no key");
        return QS.bytesToHex(QS.boxTo(plain, w.record, address));
      }
      // "today's way": the JSON tagged with its recipient
      return QS.bytesToHex(new TextEncoder().encode(JSON.stringify({ to: address, json })));
    },
    async decryptGroupControlDetailed(hex) {
      const bytes = QS.hexToBytes(hex);
      const opened = QS.openQuantumSafe(bytes, { keys: me.keys, store: null, privateKey: QS.hexToBytes(me.key) });
      if (opened.status === "opened") return { text: new TextDecoder().decode(opened.plaintext), quantumSafeKind: bytes[3] };
      const plain = JSON.parse(new TextDecoder().decode(bytes));
      if (plain.to !== me.address) throw new Error("not ours");
      return { text: plain.json, quantumSafeKind: null };
    },
    async sendGroupPayload(wire) { sent.push(wire); return { txids: [`tx${sent.length}`] }; },
    scanGroupControlByRecipientPage: async () => ({ rows: [], nextCursor: null, rawCount: 0 }),
  };
  return engine;
}
const managerFor = (me, options) => {
  const engine = engineFor(me, options);
  const mgr = new GroupManager(engine);

  return { mgr, engine };
};
const controlsTo = (engine, who) => engine.sent.map((wire) => G.parseControlPayload(wire)).filter((p) => p && G.bytesToHex(p.recipientXOnlyPubKey) === G.bytesToHex(QS.xOnlyKeyOfAddress(who.address)));
const kindOf = (parsed) => QS.hexToBytes(parsed.encryptedHex)[3];
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; };

await test("a group made with members who all have keys is quantum-safe from the start", async () => {
  const { mgr, engine } = managerFor(ADMIN);
  const lines = [];
  mgr.onTurnedQuantumSafe = (id, epoch) => lines.push([id, epoch]);
  const group = await mgr.createGroup({ name: "QS", memberAddresses: [ALICE.address, BOB.address] });
  assert.ok(mgr.isQuantumSafe(group.groupId));
  const derived = G.bytesToHex(G.deriveGroupRootEpoch(G.hexToBytes(group.groupSeedHex), G.hexToBytes(group.groupId), 0));
  assert.notEqual(group.groupRootEpochHex, derived, "the root is random, never from the seed");
  for (const who of [ALICE, BOB]) assert.deepEqual(controlsTo(engine, who).map(kindOf), [4], "each member's copy a box");
  assert.deepEqual(controlsTo(engine, ADMIN).map(kindOf), [3], "the admin's own copy self-sealed");
  // a member opens their box, marks the epoch, and joins (an accepted invite)
  const { mgr: alice } = managerFor(ALICE);
  const box = engine.sent.find((wire) => controlsTo({ sent: [wire] }, ALICE).length);
  alice._inviteAnswers = () => ({ accepted: [G.groupInviteKey(group.groupId, group.adminSigningPub)], published: [] });
  const joined = await alice.applyControl(box, ADMIN.address, 1000);
  assert.equal(joined?.kind, "joined");
  assert.ok(alice.isQuantumSafe(group.groupId));
  assert.equal(alice.getGroup(group.groupId).groupRootEpochHex, group.groupRootEpochHex);
  // the admin's other device restores it from its own copy
  const { mgr: adminAgain } = managerFor(ADMIN);
  globalThis.localStorage = new MemoryStorage();
  const recovery = engine.sent.find((wire) => controlsTo({ sent: [wire] }, ADMIN).length);
  const recovered = await adminAgain.applyControl(recovery, ADMIN.address, 1000);
  assert.equal(recovered?.kind, "recovered");
  assert.ok(adminAgain.isQuantumSafe(group.groupId), "restored from the chain alone");
});

await test("with a member who has no key it starts the old way, then turns quantum-safe by itself", async () => {
  globalThis.localStorage = new MemoryStorage();
  const { mgr, engine } = managerFor(ADMIN);
  const lines = [];
  mgr.onTurnedQuantumSafe = (id, epoch) => lines.push([id, epoch]);
  const group = await mgr.createGroup({ name: "Mixed", memberAddresses: [ALICE.address, CAROL.address] });
  assert.ok(!mgr.isQuantumSafe(group.groupId));
  assert.ok(controlsTo(engine, ALICE).every((p) => QS.quantumSafeKind(QS.hexToBytes(p.encryptedHex)) == null), "today's way");
  assert.deepEqual(await mgr.upgradeGroupsToQuantumSafeIfReady(), [], "not while Carol has no key");
  // Carol updates K: her key is published
  CAROL.record = QS.parseKeyRecord(QS.encodeKeyRecord(QS.makeKeyRecord(CAROL.keys, { kid: 0, createdMs: 2, chattingPrivateKey: QS.hexToBytes(CAROL.key) })));
  mgr._qsUpgradeTriedAt = new Map();
  engine.sent.length = 0;
  assert.deepEqual(await mgr.upgradeGroupsToQuantumSafeIfReady(), [group.groupId]);
  const record = mgr.getGroup(group.groupId);
  assert.equal(record.currentEpoch, 1);
  assert.ok(mgr.isQuantumSafe(group.groupId));
  assert.deepEqual(lines, [[group.groupId, 1]], "the line where it starts");
  assert.ok(engine.sent.every((wire) => { const p = G.parseControlPayload(wire); return [3, 4].includes(kindOf(p)); }), "no epoch notice, every copy quantum-safe");
  assert.equal(record.previousRootsHex["0"], group.groupRootEpochHex, "the old root stays for older messages");
  CAROL.record = null;
});

await test("a quantum-safe group refuses someone without a key, and sends nothing", async () => {
  globalThis.localStorage = new MemoryStorage();
  const { mgr, engine } = managerFor(ADMIN);
  mgr.memberLabel = (address) => (address === CAROL.address ? "carol.kachat" : "");
  const group = await mgr.createGroup({ name: "QS", memberAddresses: [ALICE.address] });
  engine.sent.length = 0;
  await assert.rejects(mgr.addMember(group.groupId, CAROL.address), /carol\.kachat can't join this quantum-safe group until they update K\./);
  assert.equal(engine.sent.length, 0);
  assert.equal(mgr.getGroup(group.groupId).members.length, 2);
  assert.ok(mgr.isQuantumSafe(group.groupId));
  // someone with a key is let in the quantum-safe way
  await mgr.addMember(group.groupId, BOB.address);
  assert.ok(mgr.isQuantumSafe(group.groupId));
  assert.deepEqual(controlsTo(engine, BOB).map(kindOf), [4]);
});

await test("an ordinary group is never marked quantum-safe from the admin's own today's-way copy or a member's box", async () => {
  globalThis.localStorage = new MemoryStorage();
  const { mgr, engine } = managerFor(ADMIN, { canSeal: false });
  const group = await mgr.createGroup({ name: "Plain", memberAddresses: [ALICE.address] });
  assert.ok(!mgr.isQuantumSafe(group.groupId));
  // a member boxes the admin-signed root to the admin's key: the admin's device doesn't count a box
  const recovery = engine.sent.find((wire) => controlsTo({ sent: [wire] }, ADMIN).length);
  const { json } = JSON.parse(new TextDecoder().decode(QS.hexToBytes(G.parseControlPayload(recovery).encryptedHex)));
  const forged = G.buildControlPayload({ recipientXOnlyPubKey: G.bytesToHex(QS.xOnlyKeyOfAddress(ADMIN.address)), encryptedHex: QS.bytesToHex(QS.boxTo(new TextEncoder().encode(json), ADMIN.record, ADMIN.address)) });
  const { mgr: admin2 } = managerFor(ADMIN);
  await admin2.applyControl(forged, ALICE.address, 2000);
  assert.ok(!admin2.isQuantumSafe(group.groupId), "a box on the admin's own device proves nothing");
});

/** `me`'s root for `group`, naming themselves admin, boxed to `to`. */
function rootFrom(me, group, to, epoch) {
  const payload = G.buildSignedRootPayload({
    groupId: G.hexToBytes(group.groupId), epoch, groupRootEpoch: new Uint8Array(32).fill(9), blindingKey: G.hexToBytes(group.blindingKeyHex),
    adminSigningPub: G.bytesToHex(schnorr.getPublicKey(QS.hexToBytes(me.key))), members: [me.address, to.address], name: group.name, adminPrivateKey: me.key, rosterVersion: 1,
  });
  return G.buildControlPayload({ recipientXOnlyPubKey: G.bytesToHex(QS.xOnlyKeyOfAddress(to.address)), encryptedHex: QS.bytesToHex(QS.boxTo(new TextEncoder().encode(JSON.stringify(payload)), to.record, to.address)) });
}

await test("someone who only knows a group's id can't mark it quantum-safe and lock its admin out (K audit 2026-12-20 H1)", async () => {
  globalThis.localStorage = new MemoryStorage();
  const { mgr, engine } = managerFor(ADMIN);
  const group = await mgr.createGroup({ name: "Plain", memberAddresses: [ALICE.address, CAROL.address] });
  assert.ok(!mgr.isQuantumSafe(group.groupId));
  // Bob signs a root for that id with his own key, at its epoch and the next one, and boxes it to the admin and to a member
  for (const epoch of [0, 1]) await mgr.applyControl(rootFrom(BOB, group, ADMIN, epoch), BOB.address, 3000);
  assert.ok(!mgr.isQuantumSafe(group.groupId, 0) && !mgr.isQuantumSafe(group.groupId, 1), "only the held group's own admin marks it");
  assert.equal(mgr.getGroup(group.groupId).adminSigningPub, group.adminSigningPub);
  // so with Carol in it, who has no key, someone can still be let in and taken out
  engine.sent.length = 0;
  await mgr.addMember(group.groupId, BOB.address);
  assert.equal(mgr.getGroup(group.groupId).members.length, 4);
  await mgr.removeMember(group.groupId, BOB.address);
  assert.equal(mgr.getGroup(group.groupId).members.length, 3);
});

await test("an invite's quantum-safe mark waits under its admin, and moves to the group when that one is accepted", async () => {
  globalThis.localStorage = new MemoryStorage();
  const { mgr, engine } = managerFor(ADMIN);
  const group = await mgr.createGroup({ name: "QS", memberAddresses: [ALICE.address] });
  const box = engine.sent.find((wire) => controlsTo({ sent: [wire] }, ALICE).length);
  globalThis.localStorage = new MemoryStorage();
  const { mgr: alice } = managerFor(ALICE);
  // Bob's own offer of the same id came first
  await alice.applyControl(rootFrom(BOB, group, ALICE, 0), BOB.address, 900);
  await alice.applyControl(box, ADMIN.address, 1000);
  assert.ok(!alice.isQuantumSafe(group.groupId, 0), "nothing is marked before an answer");
  assert.equal(alice.pendingGroupInvites().length, 2);
  await alice.acceptGroupInvite(G.groupInviteKey(group.groupId, group.adminSigningPub));
  assert.equal(alice.getGroup(group.groupId).adminSigningPub, group.adminSigningPub);
  assert.ok(alice.isQuantumSafe(group.groupId));
});

console.log(`test-quantum-safe-groups: ${passed} passed`);
