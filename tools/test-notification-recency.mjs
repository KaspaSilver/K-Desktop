// node tools/test-notification-recency.mjs - only something that just happened rings (K 961fc05a,
// owner 2026-11-25). Every banner or notification K posts itself checks the age of what it
// announces: chats, groups and rooms 3 minutes (InAppBanner.isRecent); KaPost 10 minutes; Received
// KAS from the catch-up 3 minutes by block time (Received kUSDT's 6 left with kUSDT, K cf8b57dd).
// Anything older goes to the bell only, dated when it
// happened; "Balance increased" is always bell only. Also the catch-up's unaccepted block rewards
// (audit 2026-11-25 C1). app.js can't be loaded in node, so its wiring is read from the source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BANNER_MAX_AGE_MS, KAPOST_BANNER_MAX_AGE_MS, isRecentForBanner, bellTimestamp, timeMs,
} from "../ui/notification-recency.js";
import { catchUpCandidates, UNACCEPTED_HOLD_MS } from "../ui/address-activity.js";
import { transactionBelongsInHistory } from "../engine/sync.js";


const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const kaposts = read("ui/kaposts.js");
const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing ${end}`);
  return source.slice(from, to);
};

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

const NOW = Date.parse("2026-11-25T12:00:00Z");
const minutes = (n) => n * 60_000;

await test("the windows: 3 minutes for chats, groups, rooms and Received KAS; 10 for KaPost", () => {
  assert.equal(BANNER_MAX_AGE_MS, minutes(3));
  assert.equal(KAPOST_BANNER_MAX_AGE_MS, minutes(10));
  assert.equal(isRecentForBanner(NOW - minutes(3), { now: NOW }), true, "three minutes is still news");
  assert.equal(isRecentForBanner(NOW - minutes(3) - 1, { now: NOW }), false, "older is the bell's");
  assert.equal(isRecentForBanner(NOW - minutes(9), { now: NOW, maxAgeMs: KAPOST_BANNER_MAX_AGE_MS }), true);
  assert.equal(isRecentForBanner(NOW - minutes(11), { now: NOW, maxAgeMs: KAPOST_BANNER_MAX_AGE_MS }), false);
});

await test("an unknown time is now (not in a block yet); seconds and ms both read", () => {
  for (const unknown of [0, null, undefined, "", -5, Number.NaN]) assert.equal(isRecentForBanner(unknown, { now: NOW }), true, String(unknown));
  assert.equal(timeMs(1_764_072_000), 1_764_072_000_000, "seconds");
  assert.equal(timeMs(1_764_072_000_000), 1_764_072_000_000, "ms");
  assert.equal(isRecentForBanner((NOW - minutes(1)) / 1000, { now: NOW }), true, "a KaPost time in seconds");
  assert.equal(bellTimestamp(NOW - minutes(60), NOW), NOW - minutes(60), "the bell is dated when it happened");
  assert.equal(bellTimestamp(0, NOW), NOW, "unknown: now");
});

await test("1:1 chats, message requests and payment / dollar notices ring only within three minutes", () => {
  const body = between(app, "function maybeNotifyIncoming(", "/// \"Received a tip: 0.2 KAS\"");
  assert.match(body, /const recent = isRecentForBanner\(messageEventTime\(message\)\);/);
  // a request: not counted as rung when it isn't news, so its next (new) message still rings it
  const request = between(body, "if (isMessageRequest(conversationEntry)) {", "showAppNotification({");
  assert.ok(request.indexOf("if (!recent) return;") < request.indexOf("s.notified.add(key);"));
  assert.ok(request.indexOf("fileHiddenRequest(key)") < request.indexOf("if (!recent) return;"), "a hidden request is still filed");
  const tail = body.slice(body.indexOf("// Don't notify for the conversation you're already looking at") - 40);
  assert.match(tail, /if \(!recent\) return;/);
  // the time the gate reads: the block time, or none yet = now
  assert.match(between(app, "function messageEventTime(message) {", "\n}\n"), /return Number\(message\?\.createdAt \|\| 0\) \|\| Date\.now\(\);/);
});

await test("groups, group mentions and group invites ring only within three minutes; a mention stays in the bell", () => {
  const group = between(app, "function maybeNotifyGroupIncoming(", "// When an incoming group message @mentions you");
  assert.ok(group.indexOf("if (!isRecentForBanner(createdAt)) return;") < group.indexOf("postDesktopNotification({"));
  const mention = between(app, "function maybeRecordGroupMention(", "/// Are these two rows the same message?");
  assert.ok(mention.indexOf("recordGlobalNotification({") < mention.indexOf("!isRecentForBanner(createdAt)"), "the bell first, whatever its age");
  assert.match(mention, /if \(!ring \|\| !groupOsPingAllowed\(groupId\) \|\| !isRecentForBanner\(createdAt\)\) return;/);
  assert.match(app, /if \(isNews && isRecentForBanner\(evMs\)\) notifyGroupInvite\(ev\);/);
});

await test("public rooms keep their three-minute rule", () => {
  const rooms = read("ui/broadcasts.js");
  assert.match(rooms, /const ROOM_BANNER_MAX_AGE_MS = 3 \* 60_000;/);
  assert.match(rooms, /&& chainNow\(\) - Number\(row\.blockTime \|\| 0\) <= ROOM_BANNER_MAX_AGE_MS/);
});

await test("KaPost activity rings only within ten minutes; the bell lists it dated when it happened", () => {
  const poll = between(kaposts, "async function pollKaPostNotificationsForPings(", "// The same person, post and kind rings once in 15 minutes");
  assert.match(poll, /if \(!isRecentForBanner\(n\.timestamp, \{ maxAgeMs: KAPOST_BANNER_MAX_AGE_MS \}\)\) continue;/);
  assert.ok(poll.indexOf("isRecentForBanner(n.timestamp") < poll.indexOf("claimKaPostsBanner("), "an old one doesn't use up its banner claim");
  assert.match(poll, /timestamp: bellTimestamp\(n\.timestamp\),/);
});

await test("Received KAS from the catch-up rings within three minutes of its block time; older is the bell's, dated then", () => {
  const body = between(app, "async function attributeAndNotifyAddressActivity(", "// Where a tapped address-activity notification goes");
  // a quiet address (Address Activity or its switch off) never rings (K 01f71184)
  // (an address whose notifications are off is neither rung nor listed: K 46bde0ad)
  assert.match(body, /const happenedAt = txBlockTimeMs\(tx\);\n(\s*\/\/.*\n)?\s*if \(!listed\) continue;\n\s*if \(rings && isRecentForBanner\(happenedAt\)\) postDesktopNotification\(\{/);
  assert.match(body, /timestamp: bellTimestamp\(happenedAt\),/);
  // "Balance increased": the bell only, never a banner
  // (since K 46bde0ad it's what's left once the coins were read: announceUnattributedCoins)
  const fallback = body.slice(body.indexOf("// only what the rows above didn't already cover"));
  assert.ok(!fallback.includes("postDesktopNotification("), "Balance increased never rings");
  assert.match(fallback, /recordGlobalNotification\(\{\n\s*id: `wallet-bal-/);
  assert.match(body, /const storedFloor = loadActivityFloor\(address\);\n\s*const \{ floorToSave, candidates, firstLookOnly \} = catchUpLook\(recentTxs, storedFloor, \{ chatting: isChatting, rings, belongsInHistory: transactionBelongsInHistory \}\)/);
});

await test("the catch-up skips block rewards the network didn't accept, and its floor waits below a recent one (audit C1)", () => {
  const COINBASE = "0100000000000000000000000000000000000000";
  const NATIVE = "0000000000000000000000000000000000000000";
  const reward = (time, accepted) => ({ transaction_id: `r${time}`, subnetwork_id: COINBASE, block_time: time, is_accepted: accepted, payload: "" });
  const pay = (time) => ({ transaction_id: `p${time}`, subnetwork_id: NATIVE, inputs: [{}], block_time: time, is_accepted: false, payload: "" });
  const opts = { belongsInHistory: transactionBelongsInHistory, now: NOW };
  const floor = NOW - minutes(30);
  const look = catchUpCandidates([reward(NOW - minutes(2), false), reward(NOW - minutes(2) + 1, true), pay(NOW - minutes(1))], floor, opts);
  assert.deepEqual(look.candidates.map((tx) => tx.transaction_id), [`p${NOW - minutes(1)}`, `r${NOW - minutes(2) + 1}`], "the accepted reward and an unaccepted payment count; the unaccepted reward doesn't");
  assert.equal(look.nextFloor, NOW - minutes(2) - 1, "held just below the reward that may still be accepted");
  // a reward older than ten minutes won't be: the floor moves past it
  const old = catchUpCandidates([reward(NOW - UNACCEPTED_HOLD_MS - 1, false), pay(NOW - minutes(1))], floor, opts);
  assert.equal(old.nextFloor, NOW - minutes(1));
  // never below the floor already stored
  assert.equal(catchUpCandidates([reward(floor - 5, false)], floor, opts).nextFloor, floor);
  // without the predicate every transaction counts, as before
  assert.equal(catchUpCandidates([reward(NOW - minutes(2), false)], floor, { now: NOW }).candidates.length, 1);
});

console.log(`notification recency: ${passed} passed`);
