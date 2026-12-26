// Bots are added from Chat Actions and can be deleted (K 1e5ef6ca, owner 2026-12-25; ui/kachat-bots.js createAddedBots).
//
//   node tools/test-ios-1e5ef6ca-bots.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ADDED_BOTS_KEY, KACHAT_BOTS, createAddedBots } from "../ui/kachat-bots.js";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const fnSource = (name) => { const at = app.search(new RegExp(`(async )?function ${name}\\(`)); assert.ok(at >= 0, name); return app.slice(at, app.indexOf("\n}\n", at) + 3); };
const memory = () => { const map = new Map(); return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map }; };
const [first, second] = KACHAT_BOTS.map((bot) => bot.address);

test("none to begin with; one pinned before counts as added, the first time only", () => {
  const storage = memory();
  let pins = [`b:${first.toLowerCase()}`, "g:1"];
  const bots = createAddedBots({ storage, key: () => "k", pins: () => pins });
  assert.ok(bots.has(first) && !bots.has(second));
  assert.equal(bots.addedAt(first), 0);
  bots.remove(first);
  pins = [`b:${second.toLowerCase()}`];
  assert.ok(!bots.has(first) && !bots.has(second));
});
test("added keeps when, once; each account has its own; signed out has none", () => {
  const storage = memory();
  let key = "a", clock = 5_000_000;
  const bots = createAddedBots({ storage, key: () => key, now: () => clock });
  bots.add(first);
  clock = 9_000_000;
  bots.add(first);
  assert.equal(bots.addedAt(first), 5_000_000);
  key = "b";
  assert.ok(!bots.has(first));
  key = null;
  bots.add(first);
  assert.ok(!bots.has(first));
});
test("a deleted bot's messages stay out until it's added back, then it starts empty from now", () => {
  const map = {};
  const run = new Function("loadDeletedContactMap", "saveDeletedContactMap", "isKachatBot", `${fnSource("isContactDeletedAsOf")}\n${fnSource("reopenDeletedContactAddress")}\nreturn { isContactDeletedAsOf, reopenDeletedContactAddress };`)(
    () => structuredClone(map), (next) => Object.assign(map, next), (address) => address === first);
  const now = Date.now();
  map[first] = { at: now - 1_000_000, txIds: [] };
  map.person = { at: now - 1_000_000, txIds: [] };
  assert.equal(run.isContactDeletedAsOf("person", "t", now), false, "a person writing after the deletion is new");
  assert.equal(run.isContactDeletedAsOf(first, "t", now), true, "a bot isn't");
  run.reopenDeletedContactAddress(first, { startingNow: true });
  assert.equal(run.isContactDeletedAsOf(first, "t", now - 500_000), true, "sent while it was deleted");
  assert.equal(run.isContactDeletedAsOf(first, "t", now + 1000), false);
});
test("Chat Actions, the Bots filter and its empty page all lead to Add Bot; the list goes with the account", () => {
  assert.match(app, /title: "Add Bot", hint: "Price alerts, wallet tracking and answers about Kaspa\."/);
  assert.match(app, /bots: openAddBotSheet \}\[chatListFilter\]/);
  assert.match(read("index.html"), /data-empty-bots-state hidden>[^]*No bots yet[^]*data-empty-bots-add>\+ Add Bot</);
  assert.doesNotMatch(read("ui/styles.css"), /data-chat-list-filter="bots"\] \.new-chat-fab/);
  assert.match(app, /UTXO_LABELS_KEY, ADDED_BOTS_KEY\]/);
  assert.equal(ADDED_BOTS_KEY, "kachat-added-bots-v1");
});
test("a deleted bot's push is silent", () => {
  assert.match(read("public/sw-push.js"), /if \(BOT_NAMES\[sender\] && Array\.isArray\(m\.chats\) && !has\(m\.chats, sender\)\) out\.suppress = true;/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
