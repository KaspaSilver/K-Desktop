// K 46bde0ad (AUDIT_2026-12-01-3.md, AUDIT_2026-12-01-2.md), the chats / bell / node parts K
// Desktop shares:
// - Bell rules (owner 2026-12-01): an address whose notifications are off stays out of Profile's bell
//   entirely (listsInBell), Kaspa and kUSDT alike; an increase the history can't explain is checked
//   against the coins the address holds (announceUnattributedCoins, N1/N2): coins already handled
//   file nothing, new ones are Received rows, only an unreadable one leaves "Balance increased" for
//   what the rows didn't cover. kUSDT bell ids are stable per coin set (N3).
// - W4 (bell side): a row for the account a trade started on, even after a switch
//   (recordGlobalNotificationFor).
// - C3: switching group A -> B in place keeps A's typed draft (and room A -> B).
// - M7 / R3: a failure seen on a node a failover already replaced never fails the new one over.
// Run: node tools/test-ios-46bde0ad-chats.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  catchUpLook, CATCH_UP_TX_COUNT, outputsSompiTo, listsInBell, unattributedCoinReceipts,
  stableNotificationHash, UNATTRIBUTED_COIN_READS,
} from "../ui/address-activity.js";
import { KaspaEngine } from "../engine/index.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const rooms = read("ui/broadcasts.js");
const engineSrc = read("engine/index.js");
const between = (src, start, end) => {
  const from = src.indexOf(start);
  const to = src.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `markers found: ${start}`);
  return src.slice(from, to);
};
const build = (source, env, exportsList) => {
  const names = Object.keys(env);
  // eslint-disable-next-line no-new-func
  return new Function(...names, `${source}\nreturn ${exportsList};`)(...names.map((n) => env[n]));
};

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

// MARK: listsInBell

await test("listsInBell: the address's own switch, and a quiet Cold Storage address unless it's spending or chatting", () => {
  assert.equal(listsInBell({}), true);
  assert.equal(listsInBell({ switchOn: false }), false, "switched off: out of the bell");
  assert.equal(listsInBell({ switchOn: false, chatting: true }), false, "the Chatting Address too");
  assert.equal(listsInBell({ cold: true, coldQuiet: false }), true);
  assert.equal(listsInBell({ cold: true, coldQuiet: true }), false, "Alerts off (or hidden)");
  assert.equal(listsInBell({ cold: true, coldQuiet: true, spending: true }), true, "also a spending address");
  assert.equal(listsInBell({ cold: true, coldQuiet: true, chatting: true }), true);
});

await test("addressListsInBell reads the switch and the Cold Storage entry (kUSDT's use of it left with Trestly, K cf8b57dd)", () => {
  const fn = between(app, "function addressListsInBell(address) {", "\n}\n");
  assert.match(fn, /switchOn: isAddressReceiveSwitchOn\(target\)/);
  assert.match(fn, /coldQuiet: Boolean\(cold && \(cold\.notify === false \|\| cold\.hidden\)\)/);
});

// MARK: unattributedCoinReceipts

const KAS = 100_000_000n;
const rest = (id, { time = 0, to = "kaspa:spend", amount = KAS, from = "kaspa:them" } = {}) => ({
  transaction_id: id, block_time: time,
  inputs: [{ previous_outpoint_address: from }],
  outputs: [{ script_public_key_address: to, amount: String(amount) }],
});
const readTo = (address) => (tx) => outputsSompiTo(tx, address, { readAddress: (o) => o.script_public_key_address, readAmount: (o) => o.amount });

await test("N1: coins whose transactions were all handled file nothing (the balance only read low once)", async () => {
  let reads = 0;
  const out = await unattributedCoinReceipts({ coinTxIds: ["AA", "bb"], handled: new Set(["aa", "bb"]), fetchTx: async () => { reads += 1; return null; }, readTo: readTo("kaspa:spend") });
  assert.equal(out.nothingNew, true);
  assert.equal(reads, 0);
  assert.deepEqual(out.receipts, []);
});

await test("N1: a new coin is a receipt; at or below the floor, or your own, it isn't news but is handled", async () => {
  const txs = { new1: rest("new1", { time: 5000, amount: 2n * KAS }), old: rest("old", { time: 1000 }), mine: rest("mine", { time: 6000, from: "kaspa:me" }) };
  const out = await unattributedCoinReceipts({
    coinTxIds: ["new1", "old", "mine"], handled: new Set(), floor: 1000,
    fetchTx: async (id) => txs[id], isOwn: async (tx) => tx.inputs[0].previous_outpoint_address === "kaspa:me",
    readTo: readTo("kaspa:spend"),
  });
  assert.deepEqual(out.receipts, [{ txid: "new1", amount: 2n * KAS, blockTime: 5000 }]);
  assert.deepEqual(out.handledNow.sort(), ["mine", "new1", "old"]);
  assert.equal(out.filed, 2n * KAS);
  assert.deepEqual(out.unread, []);
});

await test("N2: unreadable or past the read limit is left for the fallback (and handled with it)", async () => {
  assert.equal(UNATTRIBUTED_COIN_READS, 5);
  const ids = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"];
  let reads = 0;
  const out = await unattributedCoinReceipts({
    coinTxIds: ids, handled: new Set(),
    fetchTx: async (id) => { reads += 1; return id === "a2" ? null : rest(id, { time: 9000 }); },
    readTo: readTo("kaspa:spend"),
  });
  assert.equal(reads, 5);
  assert.deepEqual(out.unread, ["a2", "a6", "a7"]);
  assert.equal(out.receipts.length, 4);
  assert.ok(out.unread.every((id) => out.handledNow.includes(id)));
});

await test("an account switch during a read files nothing", async () => {
  let switched = false;
  const out = await unattributedCoinReceipts({
    coinTxIds: ["x"], fetchTx: async () => { switched = true; return rest("x", { time: 9000 }); },
    readTo: readTo("kaspa:spend"), switched: () => switched,
  });
  assert.equal(out.abandoned, true);
  assert.deepEqual(out.receipts, []);
});

// MARK: the catch-up, run in a sandbox

function activityRun({ rings = true, listed = true, floor = 1000, history = [], coins = [], handled = [], restTxs = {}, delta = KAS, pushShows = false }) {
  const writes = [];
  const fetched = [];
  const env = {
    engine: { address: "kaspa:me" }, KAS_UNIT: "KAS",
    ownInputAddressSet: () => new Set(["kaspa:me", "kaspa:spend"]),
    loadAddrActivityHandled: () => [...handled],
    saveAddrActivityHandled: (list) => writes.push(["handled", [...list]]),
    makeOutputAddressLookup: () => async () => null,
    fetchRecentFullTransactionsFor: async () => history,
    catchUpLook, CATCH_UP_TX_COUNT, outputsSompiTo, unattributedCoinReceipts,
    transactionBelongsInHistory: () => true,
    txBlockTimeMs: (t) => Number(t.block_time) || 0,
    isRecentForBanner: () => true,
    bellTimestamp: (at, now = Date.now()) => at || now,
    loadActivityFloor: () => floor,
    saveActivityFloor: () => {},
    pushShowsReceive: () => pushShows,
    kaspaOutputAddress: (output) => output.script_public_key_address,
    spendsOwnFunds: async (tx, own) => (tx.inputs || []).some((i) => own.has(i.previous_outpoint_address)),
    isMarkedOwnTransaction: () => false,
    postDesktopNotification: (note) => writes.push(["notify", note.title]),
    recordGlobalNotification: (item) => writes.push(["bell", item.id, item.title]),
    appendEngineLog: () => {},
    formatSompiForNotification: (sompi) => (Number(sompi) / 1e8).toString(),
    describeActivityAddress: () => "Spending address",
    addressActivityRoute: () => ({}), addressActivityCenterTarget: () => ({}), openAddressActivityTarget: () => {},
    shortAddress: (address) => address,
    addressListsInBell: () => listed,
    getEndpoint: () => "https://api.test/",
    fetch: async (url) => {
      fetched.push(url);
      const id = url.split("/transactions/")[1].split("?")[0];
      const tx = restTxs[id];
      return { ok: Boolean(tx), json: async () => tx };
    },
  };
  const source = between(app, "async function attributeAndNotifyAddressActivity(", "// Where a tapped address-activity notification goes");
  const { attributeAndNotifyAddressActivity } = build(source, env, "{ attributeAndNotifyAddressActivity }");
  return attributeAndNotifyAddressActivity([{ address: "kaspa:spend", delta, kind: "spending", rings, coinTxIds: new Set(coins) }], "kaspa:me")
    .then(() => ({ writes, fetched }));
}
const T1 = "a".repeat(64);
const T2 = "b".repeat(64);

await test("N1: a history read that failed, with the coins already handled: nothing filed, not even Balance increased", async () => {
  const { writes, fetched } = await activityRun({ coins: [T1], handled: [T1] });
  assert.equal(writes.some((w) => w[0] === "bell" || w[0] === "notify"), false);
  assert.equal(fetched.length, 0);
});

await test("a new coin the history didn't show is a Received row from its own transaction, read with inputs resolved", async () => {
  const { writes, fetched } = await activityRun({ coins: [T1, T2], handled: [T1], restTxs: { [T2]: rest(T2, { time: 5000, amount: KAS / 2n }) } });
  assert.deepEqual(writes.filter((w) => w[0] === "bell").map((w) => w.slice(1)), [[`wallet-${T2}`, "Received 0.5 KAS"]]);
  assert.deepEqual(writes.filter((w) => w[0] === "notify").map((w) => w[1]), ["Received 0.5 KAS"]);
  assert.equal(fetched[0], `https://api.test/transactions/${T2}?inputs=true&outputs=true&resolve_previous_outpoints=light`);
  assert.ok(writes.find((w) => w[0] === "handled")[1].includes(T2));
});

await test("N2: an unreadable coin leaves Balance increased, only for what the rows didn't cover", async () => {
  const { writes } = await activityRun({ delta: 3n * KAS, coins: [T1, T2], restTxs: { [T2]: rest(T2, { time: 5000, amount: KAS }) } });
  const bell = writes.filter((w) => w[0] === "bell").map((w) => w[2]);
  assert.deepEqual(bell, ["Received 1 KAS", "Balance increased by 2 KAS"]);
  // while the push announces receives, no neutral row (KaPay 34f4b45)
  const pushed = await activityRun({ delta: 3n * KAS, coins: [T1], pushShows: true });
  assert.equal(pushed.writes.some((w) => w[0] === "bell"), false);
});

await test("your own coin (change, a move) the history didn't show is never news", async () => {
  const { writes } = await activityRun({ coins: [T1], restTxs: { [T1]: rest(T1, { time: 5000, from: "kaspa:me" }) } });
  assert.equal(writes.some((w) => w[0] === "bell"), false);
});

await test("notifications off for the address: nothing in the bell or rung, its receives still handled", async () => {
  const history = [rest(T1, { time: 5000 })];
  const off = await activityRun({ listed: false, history });
  assert.equal(off.writes.some((w) => w[0] === "bell" || w[0] === "notify"), false);
  assert.ok(off.writes.find((w) => w[0] === "handled")[1].includes(T1), "handled, so switching back on never files it late");
  const offCoins = await activityRun({ listed: false, coins: [T2], restTxs: { [T2]: rest(T2, { time: 5000 }) } });
  assert.equal(offCoins.writes.some((w) => w[0] === "bell"), false);
  assert.equal(offCoins.fetched.length, 0, "nothing read for it");
  assert.ok(offCoins.writes.find((w) => w[0] === "handled")[1].includes(T2));
  const on = await activityRun({ history });
  assert.deepEqual(on.writes.filter((w) => w[0] === "bell").map((w) => w[1]), [`wallet-${T1}`]);
});

await test("the balance check hands each address the transactions behind its coins, block rewards left out", () => {
  const check = between(app, "async function runAddressActivityCheck()", "function makeOutputAddressLookup()");
  assert.match(check, /const txid = String\(entry\.outpoint\?\.transactionId \?\? entry\.entry\?\.outpoint\?\.transactionId \?\? ""\)\.trim\(\)\.toLowerCase\(\);/);
  assert.match(check, /if \(txid && !\(entry\.isCoinbase \?\? entry\.entry\?\.isCoinbase\)\) \{/);
});

// MARK: kUSDT ids (N3)

await test("N3: a stable notification hash (FNV-1a 64; kUSDT's bell ids used it until K cf8b57dd)", () => {
  assert.equal(stableNotificationHash(""), "cbf29ce484222325");
  assert.equal(stableNotificationHash("a"), "af63dc4c8601ec8c");
  assert.equal(stableNotificationHash("t:0,t:1"), stableNotificationHash("t:0,t:1"));
});

// MARK: W4 bell side

await test("W4: Trestly swaps' bell rows went with Trestly (K cf8b57dd)", () => {
  assert.ok(!app.includes("function recordGlobalNotificationFor("));
  assert.doesNotMatch(app, /trestly-swap-/);
});

// MARK: C3

await test("C3: group A -> B in place saves A's typed draft (same account only) before B's loads", () => {
  const open = between(app, "function openGroupChat(groupId) {", "function closeGroupChat(");
  const save = open.indexOf("saveDraft(`group:${activeGroupId}`, groupComposerInput.value)");
  const load = open.indexOf("readDraft(`group:${groupId}`)");
  const assign = open.indexOf("activeGroupId = groupId;");
  assert.ok(save > 0 && save < assign && assign < load, "saved under A before activeGroupId becomes B");
  assert.match(open, /if \(switching && activeGroupId && groupComposerInput\) \{\n\s*try \{\n\s*if \(\(openGroupChat\.draftOwner \?\? engine\.address \?\? ""\) === \(engine\.address \|\| ""\)\) saveDraft/);
  const room = between(rooms, "function openRoom(channel) {", "function closeRoom() {");
  const roomSave = room.indexOf("deps.saveDraft?.(`room:${activeChannel}`, composerInput.value)");
  assert.ok(roomSave > 0 && roomSave < room.indexOf("activeChannel = normalizeBroadcastChannel(channel);"), "room A's draft too");
});

// MARK: M7 / R3

await test("M7: a failure seen on a node already replaced never fails the new primary over", async () => {
  const engine = new KaspaEngine({ log: () => {} });
  const oldRpc = { url: "wss://old" };
  const newRpc = { url: "wss://new" };
  engine.rpc = newRpc;
  assert.equal(await engine.handlePrimaryFailure("stale", { failing: oldRpc }), newRpc);
  assert.equal(engine.failoverPromise, null);
  assert.equal(engine.rpc, newRpc);
});

await test("M7: a heartbeat whose primary was replaced during its probe stands down", async () => {
  const engine = new KaspaEngine({ log: () => {} });
  const calls = [];
  engine.handlePrimaryFailure = async (reason, opts) => { calls.push(opts?.failing?.url); };
  engine.blockScanWanted = () => false;
  const newRpc = { url: "wss://new", getServerInfo: async () => ({ isSynced: true }) };
  const oldRpc = { url: "wss://old", getServerInfo: async () => { engine.rpc = newRpc; throw new Error("closed"); } };
  engine.rpc = oldRpc;
  await engine.rpcHeartbeatStep();
  assert.deepEqual(calls, [], "the old node's failed probe doesn't fail the new one over");
  // still the primary: the failure names it
  const deadRpc = { url: "wss://dead", getServerInfo: async () => { throw new Error("closed"); } };
  engine.rpc = deadRpc;
  await engine.rpcHeartbeatStep();
  assert.deepEqual(calls, ["wss://dead"]);
});

await test("M7: withRpc hands the connection it used to the failover, and a bad node is the one that answered", () => {
  const src = String(KaspaEngine.prototype.withRpc);
  assert.match(src, /let rpc = null;\n\s*try \{\n\s*rpc = await this\.connect\(\);/);
  assert.match(src, /handlePrimaryFailure\(error\?\.message \|\| `\$\{label\} connection failed`, \{ failing: rpc \}\)/);
  assert.match(src, /const endpoint = rpc\?\.url \|\| this\.rpc\?\.url/);
  assert.match(engineSrc, /try \{ await this\.handlePrimaryFailure\(reason, \{ failing: primary \}\); \}/, "the immediate failover too");
});

console.log(`K 46bde0ad chats: ${passed} passed`);
