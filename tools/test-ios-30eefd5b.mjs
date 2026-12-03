// K 30eefd5b: Usernames has a stats button (top left, while the registry is live) that opens
// Username Fees - what usernames have paid miners over all time, 7 days and 30 days, in KAS and the
// app's currency. 7 days and all time from /names/activity/stats; 30 days from its last30d once
// served, until then the registry prices of the last 30 days' activity, paged back.
// Run: node tools/test-ios-30eefd5b.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KachatNamesRegistry } from "../engine/kachat-names/registry.js";
import { RegistryState } from "../engine/kachat-names/registry-state.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const DAY = 86_400_000n;
const NOW = 2_000_000_000_000n;
// register 100/50/20/10/5 KAS by length 1..5+, renew 10/5/2/1/0.5 KAS
const KAS = 100_000_000n;
const params = {
  maxYears: 10n,
  registerPrices: [100n * KAS, 50n * KAS, 20n * KAS, 10n * KAS, 5n * KAS],
  renewPrices: [10n * KAS, 5n * KAS, 2n * KAS, 1n * KAS, KAS / 2n],
};
const ev = (txId, op, name, daysAgo, years = 1) => ({ txId, op, name, at: NOW - BigInt(daysAgo) * DAY, years: BigInt(years) });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("prices paid: register at its cost, renew and extend per period, others nothing, once each", () => {
  const events = [
    ev("a", "register", "alice", 1, 2), // 5 + 0.5
    ev("a", "register", "alice", 1, 2), // the same event again: once
    ev("b", "renew", "bob", 3, 2),       // 2 * 2 (3 bytes)
    ev("c", "extend", "ab", 10, 1),      // 5
    ev("d", "list", "carol", 2),         // network fee only
    ev("e", "import", "dave", 2),        // paid nothing here
    ev("f", "register", "old", 40, 1),   // 20 (3 bytes), outside 30 days
  ];
  assert.equal(KachatNamesRegistry.pricesPaid(events, NOW - 7n * DAY, params), 9n * KAS + KAS / 2n);
  assert.equal(KachatNamesRegistry.pricesPaid(events, NOW - 30n * DAY, params), 14n * KAS + KAS / 2n);
  assert.equal(KachatNamesRegistry.pricesPaid(events, null, params), 34n * KAS + KAS / 2n);
});

test("prices paid: a server's years are kept to 1..maxYears", () => {
  assert.equal(KachatNamesRegistry.pricesPaid([ev("a", "renew", "alice", 1, 0)], null, params), KAS / 2n);
  assert.equal(KachatNamesRegistry.pricesPaid([ev("a", "renew", "alice", 1, 5000)], null, params), 5n * KAS);
});

function registry(answers) {
  const reg = new KachatNamesRegistry({
    isEnabled: () => true, indexerBase: () => "https://i.example", restBase: () => "https://r.example",
    fetch: async () => { throw new TypeError("network"); }, sleep: async () => {}, log: () => {},
    nowMs: () => Number(NOW), standbyWalk: false,
  });
  reg._nowMs = () => NOW;
  reg.prepare = async () => ({ params });
  reg.source = { kind: "indexer", base: "https://i.example" };
  const asked = [];
  reg._get = async (base, path) => { asked.push(path); return answers(path); };
  return { reg, asked };
}

test("indexer: last30d served is used as is", async () => {
  const { reg, asked } = registry(() => ({ fees: { total: "900", last24h: "30", last7d: "100", last30d: "400" } }));
  assert.deepEqual(await reg.feeStats(), { last24h: 30n, last7d: 100n, last30d: 400n, total: 900n });
  assert.deepEqual(asked, ["/names/activity/stats"]);
});

test("indexer: no last30d - the activity is paged back past 30 days and priced, never below the week", async () => {
  const pages = {
    "/names/activity?length=200": { events: [{ txId: "a", op: "register", name: "alice", at: Number(NOW - DAY), years: 1 }], next: "p2" },
    "/names/activity?length=200&cursor=p2": { events: [{ txId: "b", op: "register", name: "ab", at: Number(NOW - 31n * DAY), years: 1 }], next: "p3" },
  };
  const { reg, asked } = registry((path) => (path === "/names/activity/stats" ? { fees: { total: "99999999999", last7d: "100" } } : pages[path]));
  const stats = await reg.feeStats();
  assert.deepEqual(stats, { last24h: null, last7d: 100n, last30d: 5n * KAS, total: 99999999999n });
  // stops once the oldest event read is past 30 days
  assert.deepEqual(asked, ["/names/activity/stats", "/names/activity?length=200", "/names/activity?length=200&cursor=p2"]);
  const { reg: reg2 } = registry((path) => (path === "/names/activity/stats" ? { fees: { total: "9", last7d: String(50n * KAS) } } : { events: [], next: null }));
  assert.equal((await reg2.feeStats()).last30d, 50n * KAS);
});

test("indexer: no fee totals and no chain copy read to the tip is a failure (K 5d9bb760 M10)", async () => {
  const { reg } = registry(() => ({ activity: {} }));
  reg.chainState = new RegistryState({ network: undefined, registryCovenantId: "00", reachedTip: false });
  reg._cacheNetwork = undefined; // the copy is this (fake) manifest's network's
  await assert.rejects(reg.feeStats(), /no fee totals/);
});

test("chain: all four from the walked events", async () => {
  const { reg } = registry(() => { throw new Error("not asked"); });
  reg.source = { kind: "chain" };
  reg.chainState = new RegistryState({
    network: undefined, registryCovenantId: "00", reachedTip: true, verifiedAt: NOW,
    events: [ev("a", "register", "alice", 1), ev("b", "register", "ab", 20), ev("c", "register", "abc", 60)],
  });
  assert.deepEqual(await reg.feeStats(), { last24h: 0n, last7d: 5n * KAS, last30d: 55n * KAS, total: 75n * KAS });
});

test("the screen: stats button while live, the three cards, fiat from the app, Try Again", () => {
  const ui = read("ui/kachat-market.js");
  assert.match(ui, /function statsButtonHtml\(\) \{\n\s*if \(!liveHubIsLive\(\)\) return "";/);
  assert.match(ui, /data-kmkt-fees aria-label="Username Fees"/);
  assert.match(ui, /<span class="kmkt-stats-slot" data-kmkt-stats-slot>\$\{statsButtonHtml\(\)\}<\/span>\n\s*<h1 class="kaposts-title">Usernames<\/h1>/);
  assert.match(ui, /set\("\[data-kmkt-stats-slot\]", statsButtonHtml\(\)\);/);
  assert.match(ui, /<h1 class="kaposts-title">Username Fees<\/h1>/);
  assert.match(ui, /period\("Last 7 Days", s\.last7d\)\}\$\{period\("Last 30 Days", s\.last30d\)\}/);
  assert.match(ui, /A username's price is paid to Kaspa miners as the network fee\. K takes nothing\./);
  assert.match(ui, /Couldn't load username fees\./);
  assert.match(ui, /fees\.stats = await rt\.registry\.feeStats\(\);/);
  assert.match(ui, /if \(!fees\.stats\) fees\.failed = true;/);
  assert.match(ui, /maximumFractionDigits: kas < 100 \? 2 : 0/);
  assert.match(read("ui/app.js"), /kasFiatText: \(kas, onPrice\) => kasFiatTextNow\(kas, onPrice\),/);
  // narrow: a glass circle top left
  assert.match(read("ui/styles.css"), /\.kmkt-header \.kmkt-stats-slot:not\(:empty\) \{\n\s*position: fixed;/);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); }
}
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("ios 30eefd5b: all passed");
