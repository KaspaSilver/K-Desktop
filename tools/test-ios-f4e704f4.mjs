// K f4e704f4 (5.6.1, owner 2026-12-25): the backup pop-up, K's own banner for Kaspa received, the one-line fee, a failed
// message that went out after all, and a fresh address checked more than once.
//
//   node tools/test-ios-f4e704f4.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createBackupReminder, BACKUP_AWAY_MS } from "../ui/backup-reminder.js";
import { receivedFromPush } from "../ui/received-banner.js";
import { withoutFailedTwins } from "../ui/leftover-sends.js";
import { createNetworkCongestion, feeControlsHtml } from "../ui/send-kaspa-components.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const quick = { settleMs: 0, lookMs: 1 };
const reminder = (over = {}, options = {}) => {
  const asked = [], done = [];
  const deps = { account: () => "a", isPending: () => true, isCheckDue: () => false, hasFunds: () => false, isHeld: () => false, screenIsFree: () => true,
    ask: async (question) => { asked.push(question); return over.answer ?? "later"; }, backUpNow: () => done.push("backup"), checkNow: () => done.push("check"), ...over };
  return { asked, done, it: createBackupReminder(deps, { ...quick, ...options }) };
};

await test("the backup is asked for each time K opens, and Back Up Now opens the steps", async () => {
  const later = reminder();
  assert.equal(await later.it.opened(), "later");
  assert.equal(await later.it.opened(), "later");
  assert.equal(later.asked.length, 2);
  assert.deepEqual(later.asked[0].choices.map((c) => c.title), ["Back Up Now", "Do Later"]);
  assert.equal(later.it.isAsking(), false);
  const now = reminder({ answer: "now" });
  await now.it.opened();
  assert.deepEqual(now.done, ["backup"]);
});
await test("a backed-up account is asked only when its six-month check is due", async () => {
  assert.equal(await reminder({ isPending: () => false }).it.opened(), null);
  const due = reminder({ isPending: () => false, isCheckDue: () => true, answer: "now" });
  await due.it.opened();
  assert.deepEqual(due.done, ["check"]);
});
await test("it waits for the Welcome Guide and a free screen, and a log out ends the wait", async () => {
  let held = true;
  const waits = reminder({ isHeld: () => held });
  const answer = waits.it.opened();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(waits.asked.length, 0);
  assert.equal(waits.it.isAsking(), true);
  held = false;
  assert.equal(await answer, "later");
  const out = reminder({ screenIsFree: () => false });
  const never = out.it.opened();
  out.it.reset();
  assert.equal(await never, null);
  assert.equal(out.asked.length, 0);
});
await test("coming back counts as opening K after a minute away", async () => {
  let now = 0;
  const back = reminder({}, { now: () => now });
  back.it.left(); now += BACKUP_AWAY_MS - 1; assert.equal(await back.it.cameBack(), null);
  back.it.left(); now += BACKUP_AWAY_MS; assert.equal(await back.it.cameBack(), "later");
});

await test("Kaspa received says what came, on any address", () => {
  const as = { shortAddress: (a) => a.slice(-4), nameOf: () => "Anna" };
  assert.deepEqual(receivedFromPush({ type: "address_activity", address: "kaspa:qq1234", amount: "5 KAS", ...as }), { title: "", text: "Received 5 KAS on 1234", person: null });
  assert.equal(receivedFromPush({ type: "address_activity", address: "x", amount: "2 KAS", isOwnChange: true, ...as }).title, "Leftover Kaspa Moved");
  assert.deepEqual(receivedFromPush({ type: "payment", sender: "kaspa:qa", amount: "1 KAS", ...as }), { title: "Anna", text: "Received 1 KAS", person: "kaspa:qa" });
  assert.equal(receivedFromPush({ type: "kaposts", isTip: true, amount: "0.2 KAS", ...as }).title, "Received tip");
  assert.equal(receivedFromPush({ type: "contextual", sender: "kaspa:qa", ...as }), null);
});
await test("the push worker asks the window in front about Kaspa received, and about nothing else", () => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(read("public/sw-push.js"), sandbox);
  const { receivedPush } = sandbox.KaChatPushMap;
  assert.equal(receivedPush({ type: "payment", amount: "150000000", tx_id: "AB", sender: "kaspa:q" }, {}).amount, "1.5 KAS");
  assert.equal(receivedPush({ type: "address_activity", amount_sompi: "200000000", address: "kaspa:q", tx_id: "ab" }, { unit: "TKAS" }).amount, "2 TKAS");
  assert.equal(receivedPush({ type: "address_activity", amount_kas: "3", address: "kaspa:q", tx_id: "ab" }, { ownChange: ["ab|kaspa:q"] }).isOwnChange, true);
  assert.equal(receivedPush({ type: "kaposts", kaposts_kind: "tip", body: "Received a tip: 0.2 KAS" }, {}).amount, "0.2 KAS");
  assert.equal(receivedPush({ type: "kaposts", kaposts_kind: "reply", body: "replied" }, {}), null);
  assert.equal(receivedPush({ type: "contextual" }, {}), null);
});

const row = (over) => ({ id: over.id || "x", direction: "outgoing", messageType: "text", text: "hi", createdAt: 1000, status: "failed", ...over });
await test("a failed message goes once the same text went out, never for one sent before it or a payment", () => {
  const sent = row({ id: "s", txid: "t", status: "confirmed", createdAt: 5000 });
  assert.deepEqual(withoutFailedTwins([row({}), sent]).map((m) => m.id), ["s"]);
  const before = [row({}), { ...sent, createdAt: 500 }];
  assert.equal(withoutFailedTwins(before), before);
  const late = [row({}), { ...sent, createdAt: 1000 + 61 * 60_000 }];
  assert.equal(withoutFailedTwins(late), late);
  assert.equal(withoutFailedTwins(late, { triedAt: new Map([["x", 30 * 60_000]]) }).length, 1);
  const pay = [row({}), sent];
  assert.equal(withoutFailedTwins(pay, { isText: () => false }), pay);
});

await test("the network is busy only when a second look says so, and it's asked at most every 20 s", async () => {
  const answers = [{ isBusy: true }, { isBusy: false }, { isBusy: true }, { isBusy: true }];
  let now = 0, asked = 0;
  const it = createNetworkCongestion({ read: async () => { asked += 1; return answers.shift(); }, secondLookMs: 0, now: () => now });
  assert.equal(await it.refresh(), false);
  assert.equal(await it.refresh(), false);
  assert.equal(asked, 2);
  now = 21_000;
  assert.equal(await it.refresh(), true);
  now = 42_000;
  const lost = createNetworkCongestion({ read: async () => { throw new Error("no node"); } });
  assert.equal(await lost.refresh(), false);
});
await test("the fee is one line with Advanced, all of it once a speed is picked, and always all of it in Raise the Fee", () => {
  const short = feeControlsHtml({ prefix: "t-one", feeText: "0.1 KAS", short: true });
  assert.match(short, /sk-fee-stack is-short/);
  assert.match(short, /data-sk-fee-advanced>Advanced</);
  assert.doesNotMatch(feeControlsHtml({ prefix: "t-two", tier: "fast", short: true }), /is-short/);
  // once open it stays open
  assert.doesNotMatch(feeControlsHtml({ prefix: "t-two", short: true }), /is-short/);
  assert.doesNotMatch(feeControlsHtml({ prefix: "t-three" }), /is-short|Advanced/);
  assert.doesNotMatch(read("ui/raise-fee.js"), /short: true/);
});
await test("a fresh address is asked about three times, K's server and the Explorer's, and coins make it used", () => {
  const app = read("ui/app.js");
  const fresh = app.slice(app.indexOf("async function freshAddressUsedState("), app.indexOf("\n}\n", app.indexOf("async function freshAddressUsedState(")));
  assert.match(fresh, /\[\[own, 5000\], \[other, 5000\], \[own, 4000\]\]/);
  assert.match(fresh, /own === ENDPOINT_DEFAULTS\.kaspaApi \? explorerApiBase\(NETWORK_ID\) : own/);
  assert.match(fresh, /coins\.length\) used = true/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
