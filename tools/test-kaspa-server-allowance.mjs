// Staying within the Kaspa REST API's allowance, and waiting when it says to (K 9eb1c52b): ui/addresses-ever-used.js,
// ui/address-history.js, ui/spending-discovery.js, engine/other-wallet.js, the gifts' total and opening time. Offline.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAddressActivityMemory } from "../ui/addresses-ever-used.js";
import { fetchAddressHistoryResult, HISTORY_LONGEST_LIMIT_WAIT_MS } from "../ui/address-history.js";
import { discoverSpendingMatches, discoverQuantumMatches, fetchAddressActivity, ACTIVITY_BATCH_SIZE, ACTIVITY_CONCURRENCY } from "../ui/spending-discovery.js";
import { findOtherWalletFunds } from "../engine/other-wallet.js";

const tests = [], test = (name, run) => tests.push([name, run]);
const DAY = 86_400_000;
const address = (n) => `kaspa:q${String(n).padStart(20, "0")}`;
const many = (count, from = 0) => [...Array(count)].map((_, i) => address(from + i));
function memory({ used = [], store = new Map(), batch = 100 } = {}) {
  const state = { at: 1_800_000_000_000, used: new Set(used), asked: [], refuseAfter: Infinity };
  const everUsed = createAddressActivityMemory({
    ask: async (list) => { if (state.asked.length >= state.refuseAfter) return null; state.asked.push(list); return new Map(list.filter((one) => state.used.has(one)).map((one) => [one, 1])); },
    store: { get: (owner) => store.get(owner) ?? null, set: (owner, text) => store.set(owner, text) }, batchSize: () => batch, now: () => state.at,
  });
  return { state, store, everUsed };
}

test("asked once; 'never used' is good for a day, used for good", async () => {
  const { state, everUsed } = memory({ used: [address(3)] });
  const first = await everUsed(many(250), "me");
  assert.deepEqual([...first.used], [address(3)]);
  assert.equal(first.isFromMemory, false);
  assert.deepEqual(state.asked.map((list) => list.length), [100, 100, 50]);
  const again = await everUsed(many(250), "me");
  assert.equal(state.asked.length, 3, "nothing asked");
  assert.deepEqual([[...again.used], again.isFromMemory], [[address(3)], true]);
  assert.equal((await everUsed([address(3)], "me")).isFromMemory, false, "used is known for good, nothing for a node to add");
  state.at += DAY;
  await everUsed(many(250), "me");
  assert.equal(state.asked.slice(3).flat().length, 249, "all but the used one, a day later");
  state.at -= 3 * DAY;
  await everUsed([address(5)], "me");
  assert.equal(state.asked.at(-1).length, 1, "an answer from the future (a clock set back) isn't trusted");
});

test("kept per account over a restart, and a refusal halfway keeps the first part", async () => {
  const one = memory({ used: [address(1)] });
  one.state.refuseAfter = 1;
  assert.equal(await one.everUsed(many(250), "me"), null);
  const two = memory({ used: [address(1)], store: one.store });
  const answer = await two.everUsed(many(250), "me");
  assert.deepEqual([...answer.used], [address(1)]);
  assert.equal(two.state.asked.flat().length, 150, "the first hundred isn't asked, and counted, again");
  assert.equal(two.state.asked.flat().includes(address(1)), false);
  assert.deepEqual([...one.store.keys()], ["me"]);
  // with no account yet (an import), nothing is saved; the look right after it saves for the account
  const three = memory();
  await three.everUsed(many(5));
  assert.equal(three.store.size, 0);
  await three.everUsed(many(5), "new");
  assert.equal(Object.keys(JSON.parse(three.store.get("new"))).length, 5);
  assert.equal(three.state.asked.length, 1);
  for (const broken of ["{oops", "[]", "null", '{"a":"x"}']) assert.ok(await memory({ store: new Map([["me", broken]]) }).everUsed(many(2), "me"));
});

test("a big lookup goes 100 at a time, one after another", async () => {
  assert.deepEqual([ACTIVITY_BATCH_SIZE, ACTIVITY_CONCURRENCY], [100, 1]);
  let going = 0, most = 0; const sizes = [];
  await fetchAddressActivity(many(250), { baseUrl: "https://api.example", timeoutMs: 0, fetchImpl: async (_url, init) => {
    going += 1; most = Math.max(most, going); sizes.push(JSON.parse(init.body).addresses.length);
    await new Promise((resolve) => setImmediate(resolve)); going -= 1;
    return { ok: true, json: async () => [] };
  } });
  assert.deepEqual([most, sizes], [1, [100, 100, 50]]);
});

const derive = async (start, end) => new Map([...Array(end - start)].map((_, i) => [start + i, address(start + i)]));
test("what landed since the last look is found by a node", async () => {
  const fromMemory = async () => ({ used: new Set([address(2)]), isFromMemory: true });
  let asked = 0;
  const found = await discoverSpendingMatches({ derive, activity: fromMemory, ownersAmong: async () => new Set(), fundedAmong: async (list) => { asked = list.length; return new Set([address(700)]); } });
  assert.deepEqual([[...found.matchedIndices], found.lastMatchIndex, asked, found.incomplete], [[700], 700, 1000, undefined]);
  const down = await discoverSpendingMatches({ derive, activity: fromMemory, ownersAmong: async () => new Set(), fundedAmong: async () => { throw new Error("offline"); } });
  assert.deepEqual([down.incomplete, down.lastMatchIndex, down.matchCount], [true, 2, 0], "couldn't check, never 'nothing'");
  // asked afresh, only the used ones' balances are read
  await discoverSpendingMatches({ derive, activity: async () => ({ used: new Set([address(2)]), isFromMemory: false }), ownersAmong: async () => new Set(), fundedAmong: async (list) => { asked = list.length; return new Set(); } });
  assert.equal(asked, 1);
});

test("the quantum-protected chain too", async () => {
  const walk = (activity, fundedAmong) => discoverQuantumMatches({ derive, activity, fundedAmong, base: 0, floor: 50, limit: 200 });
  const windows = [];
  const found = await walk(async (list) => { windows.push(list[0]); return { used: new Set([address(4)]), isFromMemory: true }; }, async (list) => new Set([address(60)].filter((one) => list.includes(one))));
  assert.deepEqual([[...found.matchedIndices], found.highestUsed, windows.length], [[60], 60, 3], "a window with only a new coin leads on");
  const down = await walk(async () => ({ used: new Set([address(4)]), isFromMemory: true }), async () => { throw new Error("offline"); });
  assert.deepEqual([down.incomplete, down.highestUsed, down.matchCount], [true, 4, 0]);
});

test("another wallet's Kaspa: remembered 'never used' with no node is 'couldn't check'", async () => {
  const keys = { addressAt: (chain, index) => `${chain}:${index}` };
  const activity = async () => ({ used: new Set(), isFromMemory: true });
  const deps = { activity, pause: () => {} };
  assert.equal(await findOtherWalletFunds(keys, { ...deps, coins: async () => { throw new Error("offline"); } }), null);
  const found = await findOtherWalletFunds(keys, { ...deps, coins: async (list) => (list.includes("change:3") ? [{ address: "change:3", sompi: 7n }] : []) });
  assert.deepEqual(found.places.map((place) => place.address), ["change:3"]);
});

const limited = (after) => ({ ok: false, status: 429, headers: { get: (name) => (name === "Retry-After" ? after : null) } });
const okPage = (rows) => ({ ok: true, status: 200, json: async () => rows });
function clock() { const state = { at: 1_000_000, slept: [] }; return { state, now: () => state.at, sleep: async (ms) => { state.slept.push(ms); state.at += ms; } }; }
let host = 0;
const server = () => `https://limited-${host += 1}.example`;

test("a page waits as long as the server says", async () => {
  const time = clock(), baseUrl = server();
  let calls = 0;
  const result = await fetchAddressHistoryResult("kaspa:q1", { baseUrl, ...time, fetchImpl: async () => ((calls += 1) === 1 ? limited("40") : okPage([{ transaction_id: "a" }])) });
  assert.deepEqual([result.complete, result.transactions.length, calls], [true, 1, 2]);
  assert.ok(time.state.slept[0] >= 40_200 && time.state.slept[0] <= 41_500, `waited ${time.state.slept[0]}`);
});

test("everything asking that server waits, another server doesn't", async () => {
  const time = clock(), baseUrl = server();
  let calls = 0;
  await fetchAddressHistoryResult("kaspa:q1", { baseUrl, ...time, waitsForLimit: false, fetchImpl: async () => { calls += 1; return limited("30"); } });
  assert.equal(calls, 1, "it isn't asked again before it's time");
  assert.deepEqual(time.state.slept, [], "a caller with another way to know isn't held up");
  const at = time.state.at;
  await fetchAddressHistoryResult("kaspa:q2", { baseUrl, ...time, fetchImpl: async () => { calls += 1; return okPage([]); } });
  assert.ok(time.state.at - at >= 30_200);
  const other = clock();
  await fetchAddressHistoryResult("kaspa:q2", { baseUrl: server(), ...other, fetchImpl: async () => okPage([]) });
  assert.deepEqual(other.state.slept, []);
});

test("no page waits longer than 90 seconds in all, and it says it isn't complete", async () => {
  const time = clock(), baseUrl = server();
  let calls = 0;
  const result = await fetchAddressHistoryResult("kaspa:q1", { baseUrl, ...time, fetchImpl: async () => { calls += 1; return limited("50"); } });
  assert.deepEqual([result.complete, calls], [false, 2]);
  assert.ok(time.state.slept.reduce((a, b) => a + b, 0) <= HISTORY_LONGEST_LIMIT_WAIT_MS);
  // without a time, or a strange one, the usual tries
  for (const after of [null, "soon", "-5", "0"]) {
    const plain = clock(); calls = 0;
    await fetchAddressHistoryResult("kaspa:q1", { baseUrl: server(), ...plain, fetchImpl: async () => { calls += 1; return limited(after); } });
    assert.deepEqual([calls, plain.state.slept], [4, [600, 2000, 5000]], String(after));
  }
});

test("wired in the app", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const app = read("ui/app.js");
  assert.match(app, /const activity = \(addresses\) => everUsedAddresses\(addresses, account\.owner\);/);
  assert.match(app, /activity: \(addresses\) => everUsedAddresses\(addresses, account\.owner \|\| null\),/);
  assert.match(app, /accountScopedKey\("kachat-addresses-asked-v1", owner\)/, "goes with the account");
  assert.match(read("ui/gift-request-manager.js"), /maxTransactions: 5, waitsForLimit: false/);
  assert.match(app, /waitsForLimit = true \} = \{\}\) => fetchAddressHistoryResult/);
  for (const file of ["ui/app.js", "ui/coldstorage.js"]) assert.doesNotMatch(read(file), /fetch\(`\$\{base\}\/addresses\/active`/, `${file}: big lookups go through fetchAddressActivity`);
  assert.match(read("ui/gift-screens.js"), /manager\.isChecking\(\) \? "--"/);
});

let failed = 0;
for (const [name, run] of tests) { try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.error(`FAIL - ${name}\n${error.stack}`); } }
console.log(`${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
