// K 7612c310 (the sixth 2026-12-08 audit), the parts Desktop shares: kUSDT Discover announces new coins on addresses a
// refresh already reads (quiet only on the first look and past the list); Invites save the book as seen only once the
// history shows each vanished coin spent, and a forced look leaves the daily one's time alone; staged kUSDT is per chat,
// and one whose answer was lost keeps no X; a gift is paid only by the account it was made for, and a link landing in
// another chat's draft says so.
//
//   node tools/test-ios-7612c310.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createInviteManager } from "../ui/invite-manager.js";
import { INVITES } from "../engine/invites.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const app = read("ui/app.js"), wallet = read("ui/kusdt-wallet.js");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

await test("kUSDT Discover: quiet only on the first look and past the list, then announced (M4)", () => {
  const run = fnSource(wallet, "runDiscover");
  assert.match(run, /const firstLook = store\.seenOutpoints\(\) == null;/);
  assert.match(run, /\.filter\(\(r\) => firstLook \|\| !listed\.has\(String\(r\.address\)\.toLowerCase\(\)\)\)/);
  assert.ok(run.indexOf("store.rememberSeen(quiet, quiet)") < run.indexOf("revealSpendingSlot"), "the list is read before Discover reveals a slot");
  assert.match(run, /const previous = allCoins\(\);\n\s+applyLookups\(results, owner\);[\s\S]*await announce\(previous, owner\);\n\s+return found;/);
  assert.doesNotMatch(run, /rememberSeen\(keysFound, keysFound\)/);
});

await test("Invites: the book is saved as seen only once each vanished coin shows spent (M6, L25)", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const coin = (id) => ({ transactionId: id, index: 0, amountSompi: "2000000000", blockDaaScore: "1" });
  let book = [coin("aa"), coin("bb")], history = [], histories = 0, clock = 1_800_000_000_000, bookAt = null;
  const root = new Uint8Array(32).fill(7), own = new Uint8Array(32).fill(9);
  const manager = createInviteManager({
    account: () => "kaspa:qowner", root: () => root, ownKey: () => own, scopedKey: (key) => `${key}:kaspa:qowner`,
    utxos: async ([address]) => { if (address !== INVITES.potAddress) bookAt = address; return address === INVITES.potAddress ? [] : book; },
    history: async () => { histories += 1; return { transactions: history, complete: true }; },
    ownNames: async () => [], log() {},
  }, { storage, now: () => clock });
  const settle = () => new Promise((r) => setTimeout(r, 10));
  const seen = () => JSON.parse(store.get("kachat-invites-book-seen-v1:kaspa:qowner") || "null");
  manager.load();
  await manager.refresh(); await settle();
  assert.deepEqual(seen(), ["aa:0", "bb:0"], "first read: saved");
  assert.equal(store.get("kachat-invites-looked-v1:kaspa:qowner"), undefined, "a forced look never stamps the daily one");
  book = [coin("aa")];
  clock += 61_000;
  await manager.refresh(); await settle();
  assert.equal(histories, 2);
  assert.deepEqual(seen(), ["aa:0", "bb:0"], "bb gone but not in the history yet: not saved, looked at again");
  // a spend from another address doesn't count
  history = [{ transaction_id: "cc", block_time: 1, inputs: [{ previous_outpoint_hash: "bb", previous_outpoint_index: 0, previous_outpoint_address: "kaspa:qsomeoneelse" }], outputs: [] }];
  clock += 61_000;
  await manager.refresh(); await settle();
  assert.equal(histories, 3);
  assert.deepEqual(seen(), ["aa:0", "bb:0"], "an input from another address doesn't count");
  // the history catches up: bb spent out of the book
  history = [{ transaction_id: "cc", block_time: 1, inputs: [{ previous_outpoint_hash: "bb", previous_outpoint_index: 0, previous_outpoint_address: bookAt }], outputs: [] }];
  clock += 61_000;
  await manager.refresh(); await settle();
  assert.equal(histories, 4);
  assert.deepEqual(seen(), ["aa:0"], "its spend shown: saved");
  clock += 61_000;
  await manager.refresh(); await settle();
  assert.equal(histories, 4, "nothing more to look for");
  assert.match(read("ui/invite-manager.js"), /return expecting\.every\(\(id\) => spentSeen\.has\(String\(id\)\.toLowerCase\(\)\)\);/);
  assert.match(read("ui/invite-manager.js"), /if \(!force\) write\(LOOKED_KEY, now\(\)\);/);
  assert.match(read("ui/invite-manager.js"), /forcedLookAt = 0;\n  \}/, "reset on an account switch");
});

await test("staged kUSDT is per chat; one whose answer was lost keeps no X and isn't replaced (L2)", () => {
  assert.match(app, /const stagedKusdts = new Map\(\);/);
  const stage = fnSource(app, "stageChatKusdt");
  assert.match(stage, /if \(there\?\.sending \|\| there\?\.outcomeUnknown\) \{/);
  assert.match(stage, /stagedKusdts\.set\(key, \{ conversationId, contactAddress, owner, prepared,/);
  const render = fnSource(app, "renderStagedKusdt");
  assert.match(render, /staged\.sending \? '<span class="sk-spinner" aria-hidden="true"><\/span>' : staged\.outcomeUnknown \? "" :/);
  assert.match(app, /if \(!event\.target\.closest\("\[data-composer-staged-kusdt-remove\]"\) \|\| !staged \|\| staged\.sending \|\| staged\.outcomeUnknown\) return;/);
});

await test("a gift is paid only by the account it was made for; a link in another chat's draft says so (M1, L5)", () => {
  assert.match(app, /draft: null, owner: engine\.address \} : null;/);
  assert.match(app, /if \(sendKaspaGift\.owner !== engine\.address\) return Promise\.reject\(new Error\("Sign in again to do this\."\)\);/);
  assert.match(fnSource(app, "placeGiftLink"), /showCopyToast\("Your gift's link is waiting in the chat you made it in\."\);/);
});

console.log(`\nios 7612c310: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
