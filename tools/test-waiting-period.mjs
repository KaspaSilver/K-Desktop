// Covenants' Waiting Period (K 7d1617b9): the scripts and transactions K makes, and what becomes of a send on hold. K's
// scripts/waiting_period_check runs them, and 63 attempts of a thief's, through Kaspa's own script engine: write them
// with `node tools/test-waiting-period.mjs out.json`.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { WaitingRule, WAIT_CHOICES, WAIT_TAGS, WAIT_CHAIN_LENGTH, HOLD_PAYLOAD_PREFIX, waitSpendKey, waitCancelKey, holdRecipientOf } from "../engine/waiting-period.js";
import { covenantWork } from "../engine/covenant-work.js";
import { covenantRootFromSeed } from "../engine/contract-spend.js";
import { hex, p2shScript, utf8 } from "../engine/kachat-names/codec.js";
import { addressOf, p2shAddress, addressFromScriptPublicKey } from "../engine/kachat-names/registry-state.js";
import { SEND_FEE_CHANGED, SEND_OUTCOME_UNKNOWN } from "../engine/transactions.js";
import { covenantKind, setOwnCovenants } from "../engine/covenant-reader.js";
import { historyKind } from "../engine/explorer.js";
import { createWaitingPeriodManager, holdOutcome } from "../ui/waiting-period-manager.js";

let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(name); throw error; } passed += 1; };
const fill = (n, length = 32) => new Uint8Array(length).fill(n);
const KAS = 100_000_000n, DAY = 86_400;
const root = covenantRootFromSeed(fill(7, 64));
const rows = covenantWork("waitingChain", { root, wait: DAY }), chain = rows.map((rule) => new WaitingRule(rule));
const rule = chain[3], friend = addressOf(fill(0x44)), script = p2shAddress(p2shScript(Uint8Array.of(0x51)));
const coins = Array.from({ length: 9 }, (_, i) => ({ transactionId: String(i + 1).padStart(2, "0").repeat(32), index: 0, amountSompi: BigInt(i + 1) * 10n * KAS }));
const paid = (spend) => spend.model.outputs.map((output) => [addressFromScriptPublicKey(output.script).toLowerCase(), output.amount]);

await test("the scripts are silverc's, byte for byte, as K's", () => {
  // what silverc 0.1.0 makes of K's contracts (K scripts/waiting_period_check/compile.py), for every wait offered
  const plain = (data) => hex(data).replaceAll(`250000${"33".repeat(35)}`, `25${"33".repeat(37)}`);
  const all = WAIT_CHOICES.map((wait) => { const made = new WaitingRule({ wait, index: 0, owner: fill(0x22), cancelHash: fill(0x55), next: fill(0x33, 35) }); return [plain(made.redeem), plain(made.holdHead), plain(made.holdTail)].join("|"); }).join("\n");
  assert.equal(createHash("sha256").update(all).digest("hex"), "ed04846525c3bea4510e9cfde0296c39950ff4980c8b9b8f13cc8d458672bbc4");
  assert.equal(rule.start({ amount: 25n * KAS, to: friend, coins, root }).txId, "67329d7a31c9b326e125f0a54c7e10d9c72de35127dff3bb8a0b2156d59612f5");
});
await test("a chain of a thousand, each naming the next, every key its own", () => {
  assert.equal(chain.length, WAIT_CHAIN_LENGTH);
  assert.ok(chain.slice(0, -1).every((entry, i) => hex(entry.next) === hex(chain[i + 1].lockingScript)));
  assert.equal(new Set(chain.flatMap((entry) => [hex(entry.owner), hex(entry.cancelHash)])).size, 2_000);
  assert.equal(hex(new WaitingRule({ ...rows[3], lockingScript: null }).lockingScript), hex(rows[3].lockingScript));
  assert.ok(chain.at(-1).isLast && !chain[0].isLast);
});
await test("a start puts it on hold, the rest goes to the next rule, and says who it's for", () => {
  for (const to of [friend, script]) {
    const spend = rule.start({ amount: 25n * KAS, to, coins, root });
    assert.equal(spend.coins.length, 8); // all that fit: this spend shows the key
    assert.deepEqual(paid(spend), [[rule.holdAddress(to), 25n * KAS], [chain[4].address, 440n * KAS - 25n * KAS - spend.fee]]);
    assert.equal(holdRecipientOf(hex(spend.model.payload)), to);
    const held = { transactionId: spend.txId, index: 0, amountSompi: 25n * KAS };
    const sent = rule.send(held, to), cancelled = rule.cancel(held, to, root);
    assert.deepEqual([sent.model.inputs[0].sequence, paid(sent)[0][0]], [864_000n, to]);
    assert.deepEqual([cancelled.model.inputs[0].sequence, paid(cancelled)[0][0]], [0n, chain[4].address]);
    assert.ok(hex(sent.scripts[0]).startsWith(`04${WAIT_TAGS.send}`)); // nobody's signature
  }
  assert.equal(holdRecipientOf(hex(utf8("kchat:1:hi"))), null);
  assert.ok(HOLD_PAYLOAD_PREFIX.endsWith(":"));
});
await test("what can't be sent, and everything", () => {
  const start = (amount, from = coins, of = rule) => () => of.start({ amount, to: friend, coins: from, root });
  assert.throws(start(1_000_000n), /Send at least 0\.2/);
  assert.throws(start(500n * KAS), /more than this rule holds/);
  assert.throws(start(445n * KAS), /One send can carry 440/);
  assert.throws(start(10n * KAS - 10_000_000n, [coins[0]]), /Leave at least 0\.2/);
  const whole = start(null)();
  assert.deepEqual(paid(whole).map(([to]) => to), [rule.holdAddress(friend)]);
  assert.equal(start(whole.model.outputs[0].amount)().model.outputs.length, 1);
  assert.throws(start(10n * KAS, [coins[4]], chain.at(-1)), /Leave at least/);
  assert.equal(start(null, [coins[4]], chain.at(-1))().model.outputs.length, 1);
  assert.deepEqual(paid(rule.move(coins, root)).map(([to]) => to), [chain[4].address]);
});

await test("histories and the Explorer name each move (K 77cb89a5)", () => {
  const kind = (spend) => covenantKind({ signatureScripts: spend.scripts.map(hex), payloadHex: hex(spend.model.payload) }), started = rule.start({ amount: 25n * KAS, to: friend, coins, root });
  const held = { transactionId: started.txId, index: 0, amountSompi: 25n * KAS }, tx = (spend) => ({ payload: hex(spend.model.payload), inputs: spend.scripts.map((entry) => ({ signature_script: hex(entry) })), outputs: [] });
  assert.deepEqual([started, rule.move(coins, root), rule.send(held, friend), rule.cancel(held, friend, root)].map(kind), ["waitingHeld", "waitingAdded", "waitingSent", "waitingCancelled"]);
  assert.equal(historyKind(tx(started), { isOutgoing: true }).title, "Waiting Period");
  // one that waited reaches whoever it was for as any payment does
  assert.equal(historyKind(tx(rule.send(held, friend)), { isOutgoing: false }).title, "Received");
  const added = { inputs: [], outputs: [{ script_public_key_address: rule.address }] };
  assert.equal(historyKind(added, { isOutgoing: true }).title, "Sent");
  setOwnCovenants("rules", [rule.address]);
  assert.equal(historyKind(added, { isOutgoing: true }).title, "Waiting Period");
});
await test("on the live site as K shows them (owner, 2026-12-05), each behind its switch: the squares, what opens them and what runs on its own", () => {
  const app = fs.readFileSync(new URL("../ui/app.js", import.meta.url), "utf8"), offered = fs.readFileSync(new URL("../ui/offered.js", import.meta.url), "utf8");
  assert.match(offered, /gifts: true, covenants: true, invites: true, coldStorage: false/);
  // Covenants' square is everyone's: Coming soon without words too
  assert.match(app, /const covenantsSquare = isOffered\("covenants"\) && Boolean\(engine\.address\) && Boolean\(waitingPeriods\);/);
  assert.match(app, /function giftsOpen\(\) \{ return isOffered\("gifts"\)/);
  assert.match(app, /function covenantsOpen\(\) \{ return isOffered\("covenants"\)/);
  assert.match(app, /const look = \(\) => \{ if \(!document\.hidden && giftsOpen\(\)/);
  assert.match(app, /if \(!covenantsOpen\(\) \|\| !engine\.kaspa/);
});

// --- The manager -------------------------------------------------------------------------------------------------
const pretend = () => {
  const store = new Map(), w = { at: Date.now(), account: friend, coins: [], history: () => [], complete: true, sent: [], bells: [], warned: [], active: [], score: 1_000_000n, fail: null };
  w.storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  w.make = () => createWaitingPeriodManager({
    account: () => w.account, root: () => root, scopedKey: (key) => `${w.account}:${key}`, readCoins: async (list) => w.coins.filter((coin) => list.includes(coin.address)),
    history: async (address) => ({ transactions: w.history(address), complete: w.complete }), lastActivity: async (list) => new Map(list.filter((address) => w.active.includes(address)).map((address) => [address, 1])), score: async () => w.score,
    submit: async (spend) => { if (w.fail) throw w.fail; w.sent.push(spend); }, makeChain: async ({ wait }) => (wait === DAY ? rows : covenantWork("waitingChain", { root, wait, length: 12 })),
    tellSent: (hold) => w.bells.push(hold), warn: (hold) => w.warned.push(hold),
  }, { storage: w.storage, now: () => w.at, sleep: async () => {} });
  w.manager = w.make();
  w.coin = (address, kas, n = 1, more = {}) => ({ transactionId: String(n).padStart(64, "0"), index: 0, amountSompi: BigInt(kas) * KAS, address, hasCovenant: false, spendable: true, blockDaaScore: 100_000n, ...more });
  // what the node holds after a send of ours
  w.land = (spend) => { const used = new Set(spend.coins.map((coin) => `${coin.transactionId}:${coin.index}`)); w.coins = [...w.coins.filter((coin) => !used.has(`${coin.transactionId}:${coin.index}`)), ...spend.model.outputs.map((output, index) => w.coin(addressFromScriptPublicKey(output.script).toLowerCase(), 0, 0, { transactionId: spend.txId, index, amountSompi: output.amount, blockDaaScore: 200_000n }))]; };
  return w;
};
/** A spend as the REST server tells it. */
const rest = (spend, from, at = Date.now()) => ({
  transaction_id: spend.txId, is_accepted: true, block_time: at, payload: hex(spend.model.payload), inputs: spend.coins.map((coin) => ({ previous_outpoint_hash: coin.transactionId, previous_outpoint_index: String(coin.index), previous_outpoint_address: from })),
  outputs: spend.model.outputs.map((output, index) => ({ index, amount: Number(output.amount), script_public_key_address: addressFromScriptPublicKey(output.script).toLowerCase() })),
});
const under = async (w, kas = 100) => { w.manager.add(DAY); w.coins = [w.coin(chain[0].address, kas)]; await w.manager.run(); };
const start = (w, amount = 30n) => w.manager.start(DAY, { amount: amount * KAS, to: script, name: "Ana" });

await test("set up, added to, sent from: on hold here and in another tab, and the next address from then on", async () => {
  const w = pretend();
  assert.equal(await w.manager.depositAddress(DAY), chain[0].address);
  assert.deepEqual(w.make().waits(), []);
  assert.deepEqual(w.manager.ruleAddresses(), [chain[0].address]);
  await under(w);
  assert.deepEqual([w.manager.balance(DAY), w.manager.canRemove(DAY)], [100n * KAS, false]);
  const { fee } = await w.manager.quote(DAY, { amount: 30n * KAS, to: script });
  await assert.rejects(w.manager.start(DAY, { amount: 30n * KAS, to: script, expectedFee: fee - 5_000n }), (error) => error.code === SEND_FEE_CHANGED);
  const hold = await start(w);
  assert.deepEqual([hold.isUnsure, hold.address, w.manager.waiting().length, w.make().waiting()[0].name], [false, chain[0].holdAddress(script), 1, "Ana"]);
  w.land(w.sent[0]);
  await w.manager.run();
  assert.deepEqual([w.manager.balance(DAY), w.manager.total()], [70n * KAS - w.sent[0].fee, 100n * KAS - w.sent[0].fee]);
  assert.equal(await w.manager.depositAddress(DAY), chain[1].address);
});
await test("let through once the network's count is over, never before, and over only when the chain says so", async () => {
  const w = pretend();
  await under(w);
  const hold = await start(w);
  w.land(w.sent[0]);
  w.at += DAY * 1000 + 1000;
  w.score = 200_000n + 864_000n + 5n;
  await w.manager.run();
  assert.equal(w.sent.length, 1);
  w.score += 1n;
  await w.manager.run();
  assert.deepEqual([paid(w.sent[1])[0][0], holdOutcome(w.manager.past()[0]), w.manager.past()[0].end], [script, "sent", null]);
  // the node dropped it: it's on hold again, and goes once more
  w.at += 3 * 60_000;
  await w.manager.run();
  assert.equal(w.sent.length, 3);
  w.coins = w.coins.filter((coin) => coin.address !== hold.address);
  w.history = (address) => (address === hold.address ? [rest(w.sent[2], hold.address, w.at)] : []);
  await w.manager.run();
  assert.deepEqual([w.manager.past()[0].end, w.bells.length], ["sent", 1]);
});
await test("cancelled: back under the next rule; gone already says so", async () => {
  const w = pretend();
  await under(w);
  const hold = await start(w);
  w.land(w.sent[0]);
  await w.manager.cancel(hold.txId);
  assert.deepEqual([paid(w.sent[1])[0][0], holdOutcome(w.manager.past()[0])], [chain[1].address, "cancelled"]);
  const v = pretend();
  await under(v);
  const other = await start(v);
  v.coins = [];
  await assert.rejects(v.manager.cancel(other.txId), /already left, or come back/);
});
await test("refused: nothing happened. No answer: checking, then back under the rule if it never went", async () => {
  const w = pretend();
  await under(w);
  w.fail = new Error("no");
  await assert.rejects(start(w));
  assert.equal(w.manager.waiting().length, 0);
  w.fail = Object.assign(new Error("?"), { code: SEND_OUTCOME_UNKNOWN });
  await assert.rejects(start(w));
  assert.equal(w.manager.waiting()[0].isUnsure, true);
  w.fail = null;
  w.at += 11 * 60_000;
  await w.manager.run();
  assert.equal(w.manager.waiting().length, 0);
  await w.manager.run();
  assert.equal(paid(w.sent[0])[0][0], chain[1].address); // its key may have been seen: it moves on
});
await test("a send nobody started here shows and warns, even when the first reads fail", async () => {
  const w = pretend();
  await under(w);
  const theirs = chain[0].start({ amount: 40n * KAS, to: addressOf(fill(0x66)), coins: w.coins, root });
  w.coins = []; w.land(theirs);
  w.complete = false;
  await w.manager.run();
  assert.equal(w.warned.length, 0);
  w.complete = true;
  w.history = (address) => (address === chain[0].address ? [rest(theirs, address, w.at)] : []);
  await w.manager.run();
  assert.deepEqual([w.warned.length, w.manager.waiting()[0].to, w.manager.isSoon()], [1, addressOf(fill(0x66)), true]);
  // a payload that names someone else than the script isn't believed
  const v = pretend();
  await under(v);
  const forged = { ...rest(theirs, chain[0].address, v.at), payload: hex(utf8(HOLD_PAYLOAD_PREFIX + friend)) };
  v.coins = []; v.history = (address) => (address === chain[0].address ? [forged] : []);
  await v.manager.run();
  assert.equal(v.manager.waiting().length, 0);
});
await test("the words alone bring it all back on another device", async () => {
  const w = pretend(), from = [{ ...w.coin(chain[0].address, 100) }], first = chain[0].start({ amount: 30n * KAS, to: script, coins: from, root });
  w.land(first);
  w.active = [chain[0].address, chain[1].address];
  w.history = (address) => (address === chain[0].address ? [rest(first, address, w.at - 60_000)] : []);
  await w.manager.run();
  assert.deepEqual([w.manager.waits(), w.manager.waiting().length, w.manager.balance(DAY), w.warned.length], [[DAY], 1, 70n * KAS - first.fee, 0]);
  assert.equal(await w.manager.depositAddress(DAY), chain[1].address);
});

if (process.argv[2]) {
  const cases = [], add = (name, spend) => cases.push({
    name, id: spend.txId, payload: hex(spend.model.payload), outputs: spend.model.outputs.map((output) => ({ value: Number(output.amount), script: hex(output.script) })),
    inputs: spend.model.inputs.map((input, i) => ({ txId: spend.coins[i].transactionId, index: input.index, sequence: Number(input.sequence), sigOps: input.sigOpCount, signatureScript: hex(spend.scripts[i]), amount: Number(spend.coins[i].amountSompi), script: hex(spend.lockingScript) })),
  });
  for (const [name, to] of [["a friend", friend], ["a script address", script]]) {
    const started = rule.start({ amount: 25n * KAS, to, coins, root }), held = { transactionId: started.txId, index: 0, amountSompi: 25n * KAS };
    add(`start for ${name}`, started); add(`send to ${name}`, rule.send(held, to)); add(`cancel for ${name}`, rule.cancel(held, to, root));
  }
  add("start, all eight coins", rule.start({ amount: null, to: friend, coins, root })); add("start, several coins", rule.start({ amount: 300n * KAS, to: friend, coins, root })); add("moved on, eight coins", rule.move(coins, root));
  fs.writeFileSync(process.argv[2], JSON.stringify({ key: hex(waitSpendKey(root, DAY, 3)), cancelKey: hex(waitCancelKey(root, DAY, 3)), rule: hex(rule.redeem), next: hex(rule.next), spendTag: WAIT_TAGS.spend, sendTag: WAIT_TAGS.send, cancelTag: WAIT_TAGS.cancel, holdHead: hex(rule.holdHead), holdTail: hex(rule.holdTail), wait: Number(rule.waitScore), cases }));
}
console.log(`waiting period: ${passed} passed`);
