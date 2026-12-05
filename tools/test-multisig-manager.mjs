// node tools/test-multisig-manager.mjs - the multisig wallets K watches (K 345a03c3 MultisigManager) on a stand-in
// chain: found by history, spent with change where every signer looks, each address its own, whose key is whose, and
// what became of a transaction.
import assert from "node:assert/strict";
import { testUnit } from "./multisig-unit.mjs";
import { MultisigGroup, MultisigTransaction } from "../ui/multisig.js";
import { createMultisigManager, walletFromRecord, changeIndex, watchedCount, notifiesAt, isWithinReach, withOwn, lastReachable, isHidden, withHidden, MULTISIG_GAP } from "../ui/multisig-manager.js";
import { bytesToHex } from "../ui/kspt.js";
import { decodeAddress } from "../engine/kachat-names/registry-state.js";

const units = ["ana", "bob", "cleo"].map(testUnit);
const group = new MultisigGroup(2, units.map((u) => u.kpub));
const unitAt = (position) => units.find((u) => group.position(u.kpub) === position);
const KAS = 100_000_000n;
const person = (n) => `kaspa:q${String(n).repeat(62)}`.slice(0, 67);
const ME = person("p"), ANA = person("q");
let passed = 0;
async function test(name, fn) { try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; } }

/** A chain, a chat and a browser's storage for one manager. */
function world({ coins = [], used = [], account = ME } = {}) {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null };
  const w = { coins, used: new Set(used), accepted: new Set(), forgotten: [], account, store, history: true };
  w.deps = {
    engine: {}, isMainnet: () => true, accountScopedKey: (k) => `${w.account}:${k}`, account: () => w.account,
    readCoins: async (addresses) => w.coins.filter((coin) => addresses.includes(coin.address)),
    lastActivity: async (addresses) => (w.history ? new Map(addresses.filter((a) => w.used.has(a)).map((a) => [a, 1])) : null),
    isAccepted: async (id) => w.accepted.has(id), forgetCoinLabels: (addresses) => w.forgotten.push(...addresses), isAddress: (a) => /^kaspa:[a-z0-9]{61,63}$/.test(a),
    scriptFor: (address) => { const a = decodeAddress(address); return a ? Uint8Array.of(0x20, ...a.payload, 0xac) : null; },
  };
  return w;
}
let coinCount = 0;
const coinAt = (place, kas, extra = {}) => { const made = group.at(place); coinCount += 1; return { transactionId: coinCount.toString(16).padStart(64, "0"), index: 0, amountSompi: BigInt(Math.round(kas * 1e8)), spkScriptHex: bytesToHex(made.script), address: made.address, spendable: true, place, ...extra }; };
const OUT = "kaspa:qp6r0d88yj4fazlj057wc35245jfgs87n9jn6nahfg223996dfukvgpgq6pcp";
const at = (cosigner, chain, index) => ({ cosigner, chain, index });

await test("a wallet's records read back whole; a changed key is no wallet", () => {
  const wallet = walletFromRecord({ id: "w", label: "Ours", required: 2, kpubs: [...group.kpubs], own: 1, allMine: "yes", addressNames: { "1/0/2": "Rent", "1/0/3": 5 }, hidden: ["1/0/1", 4], otherBranches: { 0: [3, 1], 9: [1, 1], 2: ["x"] }, highest: { 2: 4, 99: 1 } });
  assert.ok(wallet.group.equals(group));
  assert.deepEqual([wallet.own, wallet.allMine, wallet.addressNames, wallet.hidden, wallet.otherBranches, wallet.highest], [1, false, { "1/0/2": "Rent" }, ["1/0/1"], { 0: [3, 1] }, { 2: 4 }]);
  assert.equal(walletFromRecord({ required: 2, kpubs: [group.kpubs[0], "kpubx"] }), null);
  assert.equal(watchedCount(wallet, 1, 0), 4 + MULTISIG_GAP + 1);
  assert.equal(watchedCount(wallet, 0, 0), MULTISIG_GAP + 1);
  assert.ok(notifiesAt(wallet, at(1, 0, 9)) && !notifiesAt(wallet, at(1, 0, 10)) && notifiesAt(wallet, at(0, 0, 4)) && !notifiesAt(wallet, at(1, 1, 0)), "change never rings");
  assert.equal(changeIndex({ ...wallet, nextChange: 3 }), 3);
  assert.equal(changeIndex({ ...wallet, nextChange: 25 }), 0, "never further than the others look");
  assert.ok(isWithinReach(wallet, at(1, 0, 24)) && !isWithinReach(wallet, at(1, 0, 25)));
});

await test("restored from its descriptor it finds all it holds, past 20 used and emptied addresses (H2)", async () => {
  // the coin's own address was used too: only the chain's history moves where change goes (K 1756bbed)
  const used = Array.from({ length: 34 }, (_, i) => group.address(at(1, 1, i)));
  const w = world({ coins: [coinAt(at(1, 1, 33), 12)], used });
  const m = createMultisigManager(w.deps);
  const wallet = m.add(group, { own: 0 });
  assert.equal(m.balance(wallet.id), undefined, "not known yet");
  assert.equal(await m.refresh(wallet.id), true);
  assert.equal(m.balance(wallet.id), 12n * KAS);
  assert.equal(m.wallet(wallet.id).highest[3], 33);
});

await test("a coin a node shows further ahead only sends the history to be read again; it never moves change by itself (K 1756bbed)", async () => {
  const used = Array.from({ length: 3 }, (_, i) => group.address(at(0, 1, i)));
  const w = world({ coins: [coinAt(at(0, 1, 5), 2)], used });
  let reads = 0;
  const ask = w.deps.lastActivity;
  w.deps.lastActivity = async (addresses) => { reads += 1; return ask(addresses); };
  const m = createMultisigManager(w.deps);
  const wallet = m.add(group, { own: 0 });
  assert.equal(await m.refresh(wallet.id), true);
  const firstReads = reads;
  assert.equal(m.balance(wallet.id), 2n * KAS, "it's still counted");
  assert.equal(m.wallet(wallet.id).highest[1], 2, "change stays where the history says");
  assert.ok(firstReads >= 2, "the history read again for the coin ahead");
});

await test("an empty answer with no history read isn't an empty wallet", async () => {
  const w = world();
  w.history = false;
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group);
  assert.equal(await m.refresh(id), false);
  assert.equal(m.balance(id), undefined);
});

await test("a spend: change on a fresh address, used up only once it's kept, the fee for every signature", async () => {
  const w = world({ coins: [coinAt(at(0, 0, 0), 10), coinAt(at(0, 0, 1), 4), coinAt(at(1, 0, 2), 1, { spendable: false })] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  const first = await m.build(id, { address: OUT, amount: 3n * KAS, rate: 100n });
  assert.equal(first.inputs.length, 1, "largest first");
  assert.deepEqual(first.outputs.map((o) => o.place), [null, at(0, 1, 0)]);
  assert.equal(first.payments[0].address, OUT);
  assert.ok(first.fee > 300_000n && first.fee < 800_000n, String(first.fee));
  const again = await m.build(id, { address: OUT, amount: 3n * KAS, rate: 200n });
  assert.deepEqual(again.outputs[1].place, at(0, 1, 0), "a Review uses up nothing");
  const spend = m.keep(again, id, { recipientName: "cafe" });
  assert.equal(m.wallet(id).nextChange, 1);
  const next = await m.build(id, { address: OUT, amount: 3n * KAS, rate: 100n });
  assert.deepEqual(next.outputs[1].place, at(0, 1, 1));
  assert.equal(next.inputs[0].amount, 4n * KAS, "not the coin of one still waiting (L1)");
  assert.ok(!m.replacesWaiting(next, id) && m.replacesWaiting(again, id));
  const max = await m.maxAmount(id, OUT, 100n);
  const all = await m.build(id, { address: OUT, amount: max, rate: 100n });
  assert.ok(all.outputs.length === 1 && all.inputs.length === 2 && all.totalIn === 14n * KAS);
  await assert.rejects(m.build(id, { address: OUT, amount: 20n * KAS, rate: 100n }), { code: "notEnough" });
  await assert.rejects(m.build(id, { address: "hello", amount: KAS, rate: 100n }), { code: "badAddress" });
  assert.equal(m.keep(again, id).id, spend.id, "the same transaction is kept once");
  assert.equal(createMultisigManager(w.deps).spendsOf(id)[0].recipientName, "cafe", "it waits across a reload");
});

await test("from one address: only its coins, and its own name; the most it can send", async () => {
  const w = world({ coins: [coinAt(at(0, 0, 0), 10), coinAt(at(0, 0, 3), 4), coinAt(at(2, 0, 5), 2)] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { label: "Ours", own: 0 });
  const from = at(0, 0, 3);
  const one = await m.build(id, { address: OUT, amount: 3n * KAS, rate: 100n, from });
  assert.deepEqual(one.inputs.map((input) => input.place), [from]);
  assert.equal(m.sourceName(one, id), "Ours · Address #3");
  m.update(id, () => ({ addressNames: { "0/0/3": "Rent" } }));
  assert.equal(m.sourceName(one, id), "Ours · Rent");
  const most = await m.maxAmount(id, OUT, 100n, from);
  assert.ok(most < 4n * KAS && most > 399_000_000n, String(most));
  await assert.rejects(m.build(id, { address: OUT, amount: 5n * KAS, rate: 100n, from }), { code: "notEnough" });
  const all = await m.build(id, { address: OUT, amount: 15n * KAS, rate: 100n });
  assert.equal(all.inputs.length, 3);
  assert.equal(m.sourceName(all, id), "Ours");
  assert.equal(m.placeName(m.wallet(id), at(2, 0, 5)), "Cosigner 2 · Address #5");
});

await test("signed in any order: copies made apart add up, then it's ready", async () => {
  const w = world({ coins: [coinAt(at(0, 0, 0), 10), coinAt(at(2, 0, 5), 2)] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  const spend = m.keep(await m.build(id, { address: OUT, amount: 11n * KAS, rate: 100n }), id);
  const request = m.readSpend(spend);
  m.keep(unitAt(2).sign(request), id);
  const both = m.keep(unitAt(1).sign(request), id);
  assert.equal(both.id, spend.id);
  assert.deepEqual([m.readSpend(both).signers, m.readSpend(both).isComplete], [[1, 2], true]);
  assert.equal(m.readSpend(both).finishedScripts().length, 2);
});

await test("what became of it: open, sent by another signer, or its Kaspa spent", async () => {
  const w = world({ coins: [coinAt(at(0, 0, 0), 10)] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group);
  const transaction = await m.build(id, { address: OUT, amount: KAS, rate: 100n });
  const spend = m.keep(transaction, id);
  assert.equal(await m.fate(transaction), "open");
  w.coins = [];
  w.accepted.add(transaction.txId);
  const other = createMultisigManager(w.deps);
  assert.equal(await other.fate(transaction), "sent");
  const full = unitAt(0).sign(unitAt(1).sign(transaction));
  other.replace(spend.id, full);
  assert.equal(await other.send(spend.id), transaction.txId, "a send another signer beat to it is sent (M1)");
  assert.equal(other.spendsOf(id).length, 0);
});

await test("a request whose change goes past where anyone looks is refused (H3)", async () => {
  const w = world({ coins: [coinAt(at(0, 0, 0), 10)] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group);
  await m.refresh(id);
  const coin = w.coins[0];
  const make = (index) => { const own = group.at(at(1, 1, index)); return MultisigTransaction.build(group, [{ txId: coin.transactionId, index: 0, amount: coin.amountSompi, script: own && group.at(coin.place).script, place: coin.place }], [{ script: own.script, amount: 9n * KAS, place: at(1, 1, index) }]); };
  await m.checkReach(make(19), id);
  await assert.rejects(m.checkReach(make(20), id), { code: "changeOutOfReach" });
});

await test("whose key is yours: each branch has its own count (M15)", () => {
  const w = world();
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  m.update(id, () => ({ lastReceive: 7, nextChange: 2, names: { 1: "Ana" } }));
  m.update(id, (entry) => withOwn(entry, 2));
  assert.deepEqual([m.wallet(id).own, m.wallet(id).lastReceive, m.wallet(id).nextChange], [2, 0, 0], "Cleo's branch was never handed out");
  m.update(id, (entry) => withOwn({ ...entry, lastReceive: 3 }, 0));
  assert.deepEqual([m.wallet(id).lastReceive, m.wallet(id).nextChange, m.wallet(id).otherBranches], [7, 2, { 2: [3, 0] }]);
  assert.deepEqual([0, 1, 2].map((p) => m.cosignerName(m.wallet(id), p)), ["Your KasSigner", "Ana", "Cosigner 2"]);
  const mine = m.add(group, { allMine: true });
  assert.deepEqual([mine.id, mine.own, mine.allMine], [id, null, true], "the same keys are the same wallet");
});

await test("a new address: one taken off the list first, then one more, no further than the others look", async () => {
  const w = world({ used: [group.address(at(0, 0, 0))] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  w.history = false;
  assert.equal(await m.isReadyToAdd(id), false, "its history isn't read: one handed out could have been used (M19)");
  w.history = true;
  assert.equal(await m.isReadyToAdd(id), true);
  assert.equal(lastReachable(m.wallet(id)), 20);
  assert.deepEqual(m.addAddress(id), at(0, 0, 1));
  assert.deepEqual(m.addAddress(id), at(0, 0, 2));
  m.update(id, (entry) => withHidden(entry, at(0, 0, 1), true));
  assert.ok(isHidden(m.wallet(id), at(0, 0, 1)));
  assert.deepEqual(m.addAddress(id), at(0, 0, 1), "back on the list");
  assert.ok(!isHidden(m.wallet(id), at(0, 0, 1)));
  for (let index = 3; index <= 20; index += 1) assert.deepEqual(m.addAddress(id), at(0, 0, index));
  assert.equal(m.addAddress(id), null, "20 unused in a row");
});

await test("one waiting for other people's keys is kept; a multisig key is known as one (M18)", () => {
  const w = world();
  const m = createMultisigManager(w.deps);
  assert.equal(m.draft(), null);
  const [a, b, c] = group.kpubs;
  m.setDraft({ required: 2, total: 3, mine: a, others: [b] });
  assert.deepEqual(createMultisigManager(w.deps).draft(), { required: 2, total: 3, mine: a, others: [b] });
  assert.ok(m.knows(a) && m.knows(b) && !m.knows(c));
  m.setDraft(null);
  assert.ok(m.draft() === null && !m.knows(a));
  m.rememberOwnKey(c); m.rememberOwnKey(b); m.rememberOwnKey(c);
  assert.ok(m.newestOwnKey() === c && m.knows(b));
});

await test("removed: its coin labels go with the last account watching it (L12)", async () => {
  const w = world();
  const m = createMultisigManager(w.deps);
  m.add(group, { own: 0 });
  w.account = ANA; m.reset();
  const theirs = m.add(group, { own: 1 });
  m.remove(theirs.id);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(w.forgotten.length, 0, "another account here still has it");
  w.account = ME; m.reset();
  m.remove(m.wallets[0].id);
  for (let i = 0; i < 100 && !w.forgotten.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(w.forgotten.length, 3 * 2 * (MULTISIG_GAP + 1));
});

await test("another account's wallets stay its own; watched addresses and their labels", async () => {
  const w = world();
  const m = createMultisigManager(w.deps);
  m.add(group, { label: "Ours", own: 0 });
  assert.deepEqual(m.watched(), [], "worked out away from whoever asks");
  await m.watchedReady();
  const watched = m.watched();
  assert.equal(watched.length, 3 * 2 * (MULTISIG_GAP + 1));
  assert.ok(watched.every((entry) => entry.label === "Ours"));
  assert.equal(watched.filter((entry) => entry.notify).length, 15);
  w.account = ANA;
  m.reset();
  assert.deepEqual(m.wallets, []);
  w.account = ME;
  m.reset();
  assert.equal(m.wallets.length, 1);
});

console.log(`multisig manager: ${passed} passed`);
