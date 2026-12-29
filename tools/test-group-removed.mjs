// node tools/test-group-removed.mjs - an admin's removal notice (gctl_removed, K 38e3570e, audit 2026-12-28 M10): who may say it,
// what it stops, and what ends it. The real GroupManager on in-memory storage; nothing is broadcast.
import assert from "node:assert/strict";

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

const G = await import("../engine/group.js");
const { GroupManager, REMOVED_FROM_GROUP } = await import("../engine/group-store.js");

const UTF8 = new TextEncoder();
const FROM_UTF8 = new TextDecoder();
const toHex = (s) => G.bytesToHex(UTF8.encode(s));
const fromHex = (h) => FROM_UTF8.decode(G.hexToBytes(h));
const KEY = (n) => n.toString(16).padStart(64, "0");
const SELF = { address: "kaspa:qzselfaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", key: KEY(0x51) };
const ADMIN = { address: "kaspa:qzadminbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", key: KEY(0xad) };
const OTHER = { address: "kaspa:qzothercccccccccccccccccccccccccccccccccccccccccccccccccccc", key: KEY(0x0c) };
const PUB = new Map([SELF, ADMIN, OTHER].map((w) => [w.address, G.bytesToHex(G.xOnlyPublicKey(w.key))]));

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const settle = async (rounds = 20) => { for (let i = 0; i < rounds; i += 1) await new Promise((r) => setImmediate(r)); };
async function waitFor(cond, what) {
  for (let i = 0; i < 500; i += 1) { if (cond()) return; await new Promise((r) => setImmediate(r)); }
  throw new Error(`timed out waiting for ${what}`);
}

// --- stub engine ---
let scanGate = null;   // when set, every scanGroupMessages call waits for it
let controlGate = null; // when set, gctl sends wait for it (admin paths)
const scanCalls = [];
const sent = [];
const engine = {
  address: SELF.address,
  privateKeyHex: SELF.key,
  log() {},
  groupIndexerUrl: () => "https://indexer.stub.test",
  async xOnlyPubKeyForAddress(address) {
    const pub = PUB.get(address);
    if (!pub) throw new Error(`no key for ${address}`);
    return pub;
  },
  // The stub "ECIES": JSON naming its recipient, so only that wallet can open it.
  async encryptGroupControl(address, json) { return toHex(JSON.stringify({ to: address, body: json })); },
  async decryptGroupControl(encryptedHex) {
    const box = JSON.parse(fromHex(encryptedHex));
    if (box.to !== engine.address) throw new Error("not ours");
    return box.body;
  },
  // Stub of the chain send: records the payload, broadcasts nothing.
  async sendGroupPayload(payload) {
    if (controlGate && payload.startsWith(G.GROUP_PAYLOAD_PREFIXES.gctl)) await controlGate.promise;
    sent.push(payload);
    return { txids: [`tx-${sent.length}`] };
  },
  async scanGroupControlByRecipientPage() { return { rows: [], nextCursor: null, rawCount: 0 }; },
  async scanGroupMessagesSince() { const e = new Error("no /since"); e.unsupported = true; throw e; },
  async scanGroupMessages(blindedHex, cursor) {
    scanCalls.push({ blindedHex, cursor });
    if (scanGate) await scanGate.promise;
    // One unreadable row per stream: decodes to nothing, but carries the newest cursor.
    return [{ txId: `scan-${blindedHex.slice(0, 8)}`, blockTime: 1, cursor: `${cursor || "start"}>next`, payloadString: "junk" }];
  },
};

// A member-side group (we are SELF, ADMIN runs it), epoch 0, three members.
function setupMemberGroup(mgr) {
  const seed = G.generateGroupSeed();
  const groupId = G.deriveGroupId(seed);
  const gid = G.bytesToHex(groupId);
  const ok = mgr.importGroupRecord({
    groupId: gid, name: "Test", isAdmin: false,
    adminAddress: ADMIN.address, adminSigningPub: PUB.get(ADMIN.address),
    groupRootEpoch: G.bytesToHex(G.deriveGroupRootEpoch(seed, groupId, 0)),
    blindingKey: G.bytesToHex(G.deriveBlindingKey(seed, groupId)),
    currentEpoch: 0,
    members: [ADMIN, SELF, OTHER].map((w) => ({ address: w.address, xOnlyPubKeyHex: PUB.get(w.address), isAdmin: w === ADMIN })),
  });
  assert.ok(ok, "group imported");
  return { seed, groupId, gid };
}
// The admin's gctl_root for `epoch`, as it arrives on the by-recipient stream (addressed to SELF).
function rootControl({ seed, groupId }, epoch, members) {
  const payload = G.buildSignedRootPayload({
    groupId, epoch,
    groupRootEpoch: G.deriveGroupRootEpoch(seed, groupId, epoch),
    blindingKey: G.deriveBlindingKey(seed, groupId),
    adminSigningPub: PUB.get(ADMIN.address),
    members: members.map((w) => w.address),
    name: "Test", adminPrivateKey: ADMIN.key,
  });
  return G.buildControlPayload({ recipientXOnlyPubKey: G.hexToBytes(PUB.get(SELF.address)), encryptedHex: toHex(JSON.stringify({ to: SELF.address, body: JSON.stringify(payload) })) });
}

const box = (to, payload) => G.buildControlPayload({ recipientXOnlyPubKey: G.hexToBytes(PUB.get(to.address)), encryptedHex: toHex(JSON.stringify({ to: to.address, body: JSON.stringify(payload) })) });
const removal = ({ groupId }, { epoch = 1, member = SELF, by = ADMIN } = {}) => G.buildSignedRemovedPayload({ groupId, epoch, member: member.address, adminSigningPub: PUB.get(by.address), adminPrivateKey: by.key });
function reset(as = SELF) { localStorage.clear(); sent.length = 0; engine.address = as.address; engine.privateKeyHex = as.key; }

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("the admin's word that you're out: kept over a reload, and nothing is sent there", async () => {
  reset();
  const mgr = new GroupManager(engine);
  const g = setupMemberGroup(mgr);
  assert.equal(mgr.isRemoved(g.gid), false);
  assert.deepEqual(await mgr.applyControl(box(SELF, removal(g)), ADMIN.address, 5), { kind: "removed", groupId: g.gid, epoch: 1 });
  assert.equal(mgr.isRemoved(g.gid), true);
  assert.equal(new GroupManager(engine).isRemoved(g.gid), true, "after a reload");
  await assert.rejects(() => mgr.sendGroupMessage(g.gid, "hello?"), (error) => error.message === REMOVED_FROM_GROUP);
  assert.equal(sent.length, 0);
  assert.equal(await mgr.applyControl(box(SELF, removal(g)), ADMIN.address, 5), null, "read again: no news");
});

test("only that group's admin can say it, only about you, and only as signed", async () => {
  reset();
  const mgr = new GroupManager(engine);
  const g = setupMemberGroup(mgr);
  await mgr.applyControl(box(SELF, removal(g, { by: OTHER })), OTHER.address, 5);
  await mgr.applyControl(box(SELF, removal(g, { member: OTHER })), ADMIN.address, 5);
  await mgr.applyControl(box(SELF, { ...removal(g), epoch: 7 }), ADMIN.address, 5);
  await mgr.applyControl(box(SELF, { ...removal(g), admin_signing_pub: PUB.get(OTHER.address) }), ADMIN.address, 5);
  await mgr.applyControl(box(SELF, { ...removal(g), epoch: "1" }), ADMIN.address, 5);
  assert.equal(mgr.isRemoved(g.gid), false);
  await mgr.sendGroupMessage(g.gid, "still here");
  assert.equal(sent.length, 1);
});

test("added again: a root of that epoch or a later one ends it, and an old removal says nothing", async () => {
  reset();
  const mgr = new GroupManager(engine);
  const g = setupMemberGroup(mgr);
  await mgr.applyControl(box(SELF, removal(g, { epoch: 1 })), ADMIN.address, 5);
  assert.equal(mgr.isRemoved(g.gid), true);
  await mgr.applyControl(rootControl(g, 2, [ADMIN, SELF, OTHER]), ADMIN.address, 9);
  assert.equal(mgr.getGroup(g.gid).currentEpoch, 2);
  assert.equal(mgr.isRemoved(g.gid), false);
  await mgr.sendGroupMessage(g.gid, "back");
  await mgr.applyControl(box(SELF, removal(g, { epoch: 2 })), ADMIN.address, 9);
  assert.equal(mgr.isRemoved(g.gid), false, "one from before the keys held here");
});

test("one change of a group's members at a time", async () => {
  reset();
  const mgr = new GroupManager(engine);
  const gate = deferred();
  const first = mgr._changingMembers("g", () => gate.promise);
  await assert.rejects(() => mgr._changingMembers("g", async () => {}), /Another change to this group/);
  await mgr._changingMembers("other", async () => {});
  gate.resolve("done");
  assert.equal(await first, "done");
  assert.equal(await mgr._changingMembers("g", async () => "next"), "next");
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`FAIL - ${name}\n${error.stack}`); }
}
console.log(`${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
