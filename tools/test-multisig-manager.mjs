// node tools/test-multisig-manager.mjs - the multisig wallets K watches (K 345a03c3 MultisigManager) on a stand-in
// chain: found by history, spent with change where every signer looks, signatures gathered from a chat, who is
// who, and what became of a transaction.
import assert from "node:assert/strict";
import { testUnit } from "./multisig-unit.mjs";
import { MultisigGroup, MultisigTransaction, multisigMessageText } from "../ui/multisig.js";
import { createMultisigManager, walletFromRecord, changeIndex, watchedCount, notifiesAt, isWithinReach, setWalletPerson, MULTISIG_GAP } from "../ui/multisig-manager.js";
import { bytesToHex } from "../ui/kspt.js";
import { decodeAddress } from "../engine/kachat-names/registry-state.js";

const units = ["ana", "bob", "cleo"].map(testUnit);
const group = new MultisigGroup(2, units.map((u) => u.kpub));
const unitAt = (position) => units.find((u) => group.position(u.kpub) === position);
const KAS = 100_000_000n;
const person = (n) => `kaspa:q${String(n).repeat(62)}`.slice(0, 67);
const ME = person("p"), ANA = person("q"), BOB = person("r");
let passed = 0;
async function test(name, fn) { try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; } }

/** A chain, a chat and a browser's storage for one manager. */
function world({ coins = [], used = [], account = ME } = {}) {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const w = { coins, used: new Set(used), accepted: new Set(), chats: new Map(), account, store, history: true };
  w.deps = {
    engine: {}, isMainnet: () => true, accountScopedKey: (k) => `${w.account}:${k}`, account: () => w.account,
    readCoins: async (addresses) => w.coins.filter((coin) => addresses.includes(coin.address)),
    lastActivity: async (addresses) => (w.history ? new Map(addresses.filter((a) => w.used.has(a)).map((a) => [a, 1])) : null),
    usedState: async (address) => w.used.has(address), isAccepted: async (id) => w.accepted.has(id),
    chatName: (chat) => (w.chats.has(chat.id) ? chat.id : null), postedIn: (chat) => w.chats.get(chat.id) || [],
    displayName: (address) => ({ [ANA]: "Ana", [BOB]: "Bob" }[address] || address), isAddress: (a) => /^kaspa:[a-z0-9]{61,63}$/.test(a),
    scriptFor: (address) => { const a = decodeAddress(address); return a ? Uint8Array.of(0x20, ...a.payload, 0xac) : null; },
  };
  return w;
}
let coinCount = 0;
const coinAt = (place, kas, extra = {}) => { const made = group.at(place); coinCount += 1; return { transactionId: coinCount.toString(16).padStart(64, "0"), index: 0, amountSompi: BigInt(Math.round(kas * 1e8)), spkScriptHex: bytesToHex(made.script), address: made.address, spendable: true, place, ...extra }; };
const OUT = "kaspa:qp6r0d88yj4fazlj057wc35245jfgs87n9jn6nahfg223996dfukvgpgq6pcp";
const at = (cosigner, chain, index) => ({ cosigner, chain, index });

await test("a wallet's records read back whole; a changed key is no wallet", () => {
  const wallet = walletFromRecord({ id: "w", label: "Ours", required: 2, kpubs: [...group.kpubs], own: 1, people: { 0: ANA, 9: BOB }, picked: [0, 7], highest: { 2: 4, 99: 1 }, chat: { kind: "group", id: "g" } });
  assert.ok(wallet.group.equals(group));
  assert.deepEqual([wallet.own, wallet.people, wallet.picked, wallet.highest, wallet.chat], [1, { 0: ANA }, [0], { 2: 4 }, { kind: "group", id: "g" }]);
  assert.equal(walletFromRecord({ required: 2, kpubs: [group.kpubs[0], "kpubx"] }), null);
  assert.equal(watchedCount(wallet, 1, 0), 4 + MULTISIG_GAP + 1);
  assert.equal(watchedCount(wallet, 0, 0), MULTISIG_GAP + 1);
  assert.ok(notifiesAt(wallet, at(1, 0, 9)) && !notifiesAt(wallet, at(1, 0, 10)) && notifiesAt(wallet, at(0, 0, 4)) && !notifiesAt(wallet, at(1, 1, 0)), "change never rings");
  assert.equal(changeIndex({ ...wallet, nextChange: 3 }), 3);
  assert.equal(changeIndex({ ...wallet, nextChange: 25 }), 0, "never further than the others look");
  assert.ok(isWithinReach(wallet, at(1, 0, 24)) && !isWithinReach(wallet, at(1, 0, 25)));
});

await test("restored from its descriptor it finds all it holds, past 20 used and emptied addresses (H2)", async () => {
  const used = Array.from({ length: 33 }, (_, i) => group.address(at(1, 1, i)));
  const w = world({ coins: [coinAt(at(1, 1, 33), 12)], used });
  const m = createMultisigManager(w.deps);
  const wallet = m.add(group, { own: 0 });
  assert.equal(m.balance(wallet.id), undefined, "not known yet");
  assert.equal(await m.refresh(wallet.id), true);
  assert.equal(m.balance(wallet.id), 12n * KAS);
  assert.equal(m.wallet(wallet.id).highest[3], 33);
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

await test("signed in any order and through a chat: every copy's signatures add up, then it's ready", async () => {
  const w = world({ coins: [coinAt(at(0, 0, 0), 10), coinAt(at(2, 0, 5), 2)] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  const spend = m.keep(await m.build(id, { address: OUT, amount: 11n * KAS, rate: 100n }), id);
  const request = m.readSpend(spend);
  assert.equal(request.inputs.length, 2);
  const chat = { kind: "group", id: "Signers" };
  const message = (transaction, sender) => ({ text: multisigMessageText({ kind: "request", kspt: transaction.kspt }), sender, outgoing: sender === ME, id: sender });
  w.chats.set("Signers", [message(request, ME), message(unitAt(1).sign(request), ANA)]);
  const one = m.gathered(request, m.wallet(id), chat);
  assert.deepEqual(one.signers, [1]);
  w.chats.get("Signers").push(message(unitAt(2).sign(request), BOB));
  const both = m.gathered(request, m.wallet(id), chat);
  assert.deepEqual([both.signers, both.isComplete], [[1, 2], true]);
  assert.equal(both.finishedScripts().length, 2);
  m.keep(both, id);
  assert.deepEqual(m.readSpend(m.spend(spend.id)).signers, [1, 2]);
  assert.ok(m.findRequest(w.chats.get("Signers")[0].text).transaction.isSameAs(request));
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

await test("who is who: who posted a key beats any message, a hand beats both, and nobody is made you", () => {
  const w = world();
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  const chat = { kind: "group", id: "Signers" };
  const post = (message, sender, people) => ({ text: multisigMessageText(message, people), sender, outgoing: sender === ME, id: sender });
  w.chats.set("Signers", [post({ kind: "key", kpub: group.kpubs[1] }, ANA), post({ kind: "wallet", group }, ANA, { 0: BOB, 1: BOB, 2: BOB })]);
  m.link(id, chat);
  assert.deepEqual(m.wallet(id).people, { 1: ANA, 2: BOB });
  assert.equal(m.wallet(id).own, 0);
  assert.deepEqual([0, 1, 2].map((p) => m.cosignerName(m.wallet(id), p)), ["Your KasSigner", "Ana", "Bob"]);
  m.setPerson(null, 2, id);
  m.learnPeople(id, chat);
  assert.equal(m.wallet(id).people[2], undefined, "a hand's word stays (M4)");
  w.chats.set("Elsewhere", []);
  m.link(id, { kind: "group", id: "Elsewhere" });
  assert.equal(m.wallet(id).chat.id, "Signers", "a card opened somewhere else moves nothing (M5)");
  m.link(id, { kind: "group", id: "Elsewhere" }, { chosen: true });
  assert.equal(m.wallet(id).chat.id, "Elsewhere");
  assert.deepEqual(m.peopleToShare(id), { 0: ME, 1: ANA });
  assert.equal(m.cosignerName(m.wallet(id), 2), "Cosigner 2");
  assert.deepEqual(setWalletPerson({ ...m.wallet(id), picked: [1], people: { 1: ANA } }, ANA, 2).people, { 1: ANA }, "one person, one key");
});

await test("receiving: the first address never used, then one more, no further than the others look", async () => {
  const w = world({ used: [group.address(at(0, 0, 0))] });
  const m = createMultisigManager(w.deps);
  const { id } = m.add(group, { own: 0 });
  assert.deepEqual(await m.freshReceivePlace(id), at(0, 0, 1));
  assert.deepEqual(await m.freshReceivePlace(id), at(0, 0, 1), "not paid yet: the same one");
  w.used.add(group.address(at(0, 0, 1)));
  await m.refresh(id, { deep: true });
  assert.deepEqual(await m.freshReceivePlace(id), at(0, 0, 2));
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
