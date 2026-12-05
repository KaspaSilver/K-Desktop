// The whole-app audit of 2026-12-05: what each finding's fix has to keep true. The invite, discovery, username and
// balance fixes have their own tests (test-invites, test-spending-discovery, test-kachat-names-service,
// test-wallet-balance); this covers the push worker and the app's wiring. Run: node tools/test-audit-2026-12-05.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const tests = [];
const test = (name, run) => tests.push([name, run]);
/** A function's source in app.js, by name. */
function fnSource(name) {
  const start = app.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} in app.js`);
  const open = app.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < app.length; i += 1) {
    if (app[i] === "{") depth += 1;
    else if (app[i] === "}") { depth -= 1; if (depth === 0) return app.slice(start, i + 1); }
  }
  throw new Error(`${name} not closed`);
}

const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
sandbox.self = sandbox;
vm.runInNewContext(read("public/sw-push.js"), sandbox);
const { notificationFromPush } = sandbox.KaChatPushMap;
const ME = "kaspa:qqme";
const FRIEND = "kaspa:qqfriend";
const STRANGER = "kaspa:qqstranger";
const mirror = { account: ME, unit: "KAS", sound: true, names: { [FRIEND]: "Friend" }, quiet: [], off: [], loud: [], blocked: [], requests: [], chats: [FRIEND] };

test("closed app: a stranger's first message, a handshake from an old client included, is a message request", () => {
  for (const type of ["handshake", "contextual", "audio"]) {
    const out = notificationFromPush({ type, sender: STRANGER, tx_id: "t" }, mirror);
    assert.equal(out.title, "New message request", type);
    assert.equal(out.options.data.route.kind, "requests", type);
  }
  // someone you chat with: as before
  assert.equal(notificationFromPush({ type: "handshake", sender: FRIEND, tx_id: "t" }, mirror).options.body, "Started a conversation");
  // a payment from a stranger still says what it is
  assert.match(notificationFromPush({ type: "payment", sender: STRANGER, amount: "150000000", tx_id: "t" }, mirror).options.body, /Sent you 1\.5 KAS/);
  // Who Can Message You? usernames: a stranger with none rings nothing, whatever the push type
  const strict = { ...mirror, whoCanMessage: "usernames", kachatNamed: [] };
  const quiet = notificationFromPush({ type: "handshake", sender: STRANGER, tx_id: "t" }, strict);
  assert.equal(quiet.suppress, true);
  assert.equal(quiet.hiddenRequest, STRANGER);
  // an older mirror without the list: as before
  const older = { ...mirror };
  delete older.chats;
  assert.equal(notificationFromPush({ type: "handshake", sender: STRANGER, tx_id: "t" }, older).options.body, "Started a conversation");
});

test("the mirror lists every chat that isn't a request", () => {
  const mirrorFn = fnSource("whoCanMessageMirror");
  assert.match(mirrorFn, /if \(isMessageRequest\(entry\)\) continue;[\s\S]*chats\.push\(address\)/);
  assert.match(mirrorFn, /return \{ whoCanMessage: setting, requests, kachatNamed, chats \};/);
});

test("a blocked account is hidden in every joined room for pushes, not only rooms with a bell or a hide", () => {
  const rooms = read("ui/broadcasts.js");
  assert.match(rooms, /const anyBlocked = \(deps\.blockedAccounts\?\.\(\) \|\| \[\]\)\.length > 0;/);
  assert.match(rooms, /anyBlocked \? joinedChannels :/);
});

test("unread: a live payment counts, a hidden group member doesn't", () => {
  assert.match(app, /if \(message\.direction === "incoming" && !catchUp && isLiveMessageTime\(message\.createdAt\)\) liveAdded \+= 1;/);
  assert.match(app, /if \(live && !groupOnScreen\(decoded\.groupId\) && !isGroupMemberHidden\(decoded\.groupId, decoded\.senderAddress\)\) \{/);
});

test("Gift Kaspa's Max leaves no pinned Max in force", () => {
  const max = fnSource("fillMaxAmountNow");
  const gift = max.slice(max.indexOf("if (sendKaspaGift && source == null"));
  assert.match(gift.slice(0, gift.indexOf("return;")), /sendKaspaMaxMode = false;\s*sendKaspaMaxPin = null;/);
});

test("Discover Addresses says when it couldn't read every balance", () => {
  assert.match(app, /summary = spendingDiscoveryIncomplete\s*\? `Couldn't check every address/);
});

test("invites in another tab are read back", () => {
  assert.match(app, /window\.addEventListener\("storage", \(event\) => \{ if \(event\.key\) inviteManager\.reload\(event\.key\); \}\);/);
});

test("a socket that drops mid-send is a lost answer, never the node's verdict (K Extension audit)", async () => {
  const { isLostSubmitAnswer } = await import("../engine/transactions.js");
  for (const message of ["WebSocket disconnected", "RPC: channel receive error", "RPC: channel send error"]) assert.equal(isLostSubmitAnswer(new Error(message)), true, message);
  // not connected at all: nothing was sent
  assert.equal(isLostSubmitAnswer(new Error("WebSocket is not connected")), false);
  assert.equal(isLostSubmitAnswer(new Error("transaction rejected: already spent")), false);
});
test("a Max to its own address (a Compound) never marks its coins on an unknown outcome", () => {
  assert.match(read("engine/transactions.js"), /label: "Max send broadcast", log, marksUnknownOutcome: destinationAddress !== sourceAddress \}\)/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`audit 2026-12-05: ${tests.length} passed`);
