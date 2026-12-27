// K 03fbc59c "5.6.1: Whole-app audit fixes, invite canceled notice" on Desktop: replies, coins without an address, preview
// pictures, fee congestion, the backup pop-up, the received banner, Timed Vaults' stray coin, a room opened at a found message.
//
//   node tools/test-ios-03fbc59c.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coinAddressFinder } from "../engine/coin-address.js";
import { createBlobUrlCache, createTurns, pictureRefused, PREVIEW_IMAGE_REFUSED_MS } from "../ui/preview-image-cache.js";
import { createNetworkCongestion } from "../ui/send-kaspa-components.js";
import { createBackupReminder } from "../ui/backup-reminder.js";
import { receivedFromPush } from "../ui/received-banner.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), rooms = read("ui/broadcasts.js"), cold = read("ui/coldstorage.js"), vaults = read("ui/timed-vault-screens.js");
const fnSource = (src, name) => { const at = src.search(new RegExp(`(async )?function ${name}\\(`)); assert.ok(at >= 0, name); return src.slice(at, src.indexOf("\n}\n", at) + 3); };
const line = (src, start) => { const at = src.indexOf(start); assert.ok(at >= 0, start); return src.slice(at, src.indexOf("\n", at)); };
const TX = "ab".repeat(32);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await test("no reply to a message still Sending or Failed, nor in a Message Request or a declined chat", () => {
  const sources = [line(app, "function hasChainTxid("), fnSource(app, "directRepliesOpen"), fnSource(app, "directReplyAction"), line(app, "function groupReplyAction(")].join("\n");
  const make = new Function("isMessageRequest", "contactForConversation", "startReplyTo", "startGroupReply", `${sources}; return { directReplyAction, groupReplyAction };`);
  const replied = [];
  const { directReplyAction, groupReplyAction } = make((c) => c.isRequest, (c) => c.contact, (id) => replied.push(id), (m) => replied.push(m.txId));
  const chat = { contact: { relationshipState: "active" } };
  directReplyAction(chat, { id: "m1", txid: TX })();
  assert.deepEqual(replied, ["m1"]);
  assert.equal(directReplyAction(chat, { id: "m2", txid: "" }), null);
  assert.equal(directReplyAction(chat, { id: "m3", txid: "pending_1" }), null);
  assert.equal(directReplyAction(chat, { id: "m4", txid: TX, messageType: "giftRequest" }), null);
  assert.equal(directReplyAction({ ...chat, isRequest: true }, { id: "m5", txid: TX }), null);
  assert.equal(directReplyAction({ contact: { relationshipState: "declined" } }, { id: "m6", txid: TX }), null);
  // a group's row keeps its transaction as txId
  groupReplyAction({ txId: TX })();
  assert.equal(replied.at(-1), TX);
  assert.equal(groupReplyAction({ txId: null, msgIdHex: "aa" }), null);
  assert.equal(groupReplyAction({ txId: TX, system: true }), null);
  assert.match(fnSource(app, "openQuickReactionBarFor"), /\$\{onReply \? `<button type="button" class="quick-reaction-reply"/);
  assert.match(fnSource(app, "openGroupMessageMenu"), /onReply \? \{ label: "Reply"/);
  assert.match(fnSource(rooms, "startBroadcastReply"), /if \(m\.status\) return;/);
  assert.match(fnSource(app, "scheduleReplyGapRefetch"), /if \(!\/\^\[0-9a-f\]\{64\}\$\/i\.test\(target\)\) continue;/);
  assert.doesNotMatch(app, /, \(\) => start(ReplyTo|GroupReply)\(/, "no ungated reply is left");
  // reply mode leaves a group's floating header where it is, so its X is in the corner
  assert.doesNotMatch(read("ui/reply-mode.css"), /\.conversation-header[^{}]*\{ position: relative/);
});

await test("a coin the node lists without an address goes to the asked address with its script", () => {
  const kaspa = { payToAddressScript: (address) => { if (address === "bad") throw new Error("bad"); return { version: 0, script: `20${address === "kaspa:a" ? "AA" : "bb"}ac` }; } };
  const of = coinAddressFinder(kaspa, ["bad", "kaspa:a", "kaspa:b"]);
  assert.equal(of({ address: "kaspa:z" }), "kaspa:z");
  assert.equal(of({ scriptPublicKey: { version: 0, script: "20aaac" } }), "kaspa:a");
  assert.equal(of({ address: "", entry: { scriptPublicKey: { version: 0, script: "20BBac" } } }), "kaspa:b");
  assert.equal(of({ scriptPublicKey: "000020aaac" }), "kaspa:a");
  assert.equal(of({ scriptPublicKey: { script: "20ccac" } }), "");
  for (const [file, name] of [["ui/app.js", "spendingBalancesBatchSompi"], ["ui/coldstorage.js", "fetchBalancesBatch"], ["ui/kspt.js", "fetchCoinsOf"]]) assert.match(fnSource(read(file), name), /coinAddressFinder\(/, name);
});

await test("previews: six at once at most, and the next one in line takes a finished one's place", async () => {
  const turn = createTurns(6);
  let running = 0, most = 0, done = 0;
  await Promise.allSettled(Array.from({ length: 25 }, (_, i) => turn(async () => {
    running += 1; most = Math.max(most, running);
    await pause(2);
    running -= 1; done += 1;
    if (i % 5 === 0) throw new Error("one fails");
  })));
  assert.deepEqual([most, done, running], [6, 25, 0]);
  assert.match(app, /const res = await fetch\(proxiedUrl\(imageUrl\), \{ headers, signal: previewTimeout\(30_000\) \}\);/, "a picture that never comes gives its turn back");
});

await test("a picture a server refused waits 3 minutes; one lost to the connection is asked for again at once", async () => {
  let now = 0, asked = 0, answer = () => { throw pictureRefused("HTTP 404"); };
  const cache = createBlobUrlCache({ now: () => now, revoke: () => {} });
  const load = () => cache.load("x", async () => { asked += 1; return answer(); }).catch((error) => error.message);
  await load(); await load();
  assert.equal(asked, 1);
  now = PREVIEW_IMAGE_REFUSED_MS;
  answer = () => { throw new TypeError("Failed to fetch"); };
  await load(); await load();
  assert.equal(asked, 3);
  answer = () => "blob:1";
  assert.equal(await load(), "blob:1");
});

await test("the browser's data saver on: a click loads a preview, in every kind of chat and in Posts", () => {
  assert.match(app, /const autoFetch = \(!savesData\(\) && /);
  assert.match(app, /const groupAutoFetch = \(!savesData\(\) && /);
  assert.match(fnSource(app, "buildKaPostWebCard"), /if \(waitsForAClick\(url\)\) \{/);
  assert.match(fnSource(app, "resolveKaPostWebPreview"), /if \(waitsForAClick\(url\)\) return Promise\.resolve\(null\);/);
});

await test("two screens asking about a busy network share one look", async () => {
  let asked = 0;
  const it = createNetworkCongestion({ read: async () => { asked += 1; return { isBusy: true }; }, secondLookMs: 10 });
  assert.deepEqual(await Promise.all([it.refresh(), it.refresh()]), [true, true]);
  assert.equal(asked, 2);
  const components = read("ui/send-kaspa-components.js");
  assert.match(fnSource(components, "watchCongestion"), /\|\| document\.hidden\) return;/);
});

await test("the backup pop-up isn't asked again while its own steps are open", async () => {
  let asked = 0, now = 0, finish;
  const it = createBackupReminder({
    account: () => "a", isPending: () => true, isCheckDue: () => false, hasFunds: () => false, isHeld: () => false, screenIsFree: () => true,
    ask: async () => { asked += 1; return "now"; }, backUpNow: () => new Promise((resolve) => { finish = resolve; }), checkNow: async () => {},
  }, { settleMs: 0, lookMs: 1, now: () => now });
  const first = it.opened();
  await pause(10);
  assert.equal(it.isAsking(), false);
  it.left(); now = 600_000;
  assert.equal(await it.cameBack(), null);
  finish(); await first;
  assert.equal(asked, 1);
  it.left(); now = 1_200_000;
  void it.cameBack();
  await pause(10);
  assert.equal(asked, 2, "once they've closed, coming back asks");
  finish();
});

await test("the received banner: no name from a push server of one's own; nothing waits for a page left behind", () => {
  const push = { type: "payment", sender: "kaspa:s", amount: "2 KAS", shortAddress: (a) => a, nameOf: () => "alice" };
  assert.deepEqual(receivedFromPush(push), { title: "alice", text: "Received 2 KAS", person: "kaspa:s" });
  assert.deepEqual(receivedFromPush({ ...push, isNamed: false }), { title: "", text: "Received 2 KAS", person: null });
  assert.match(read("ui/received-banner.js"), /if \(document\.hidden\) \{ waiting = \[\]; hide\(\); \}/);
});

await test("Cold Storage: Max that can't be worked out leaves no amount, says why, and is asked again", () => {
  const max = fnSource(cold, "sendSetMax");
  assert.match(max, /flow\.maxFailed = true;\n\s+flow\.amountText = "";\n\s+flow\.kasPin = null;\n\s+flow\.maxMode = true;\n\s+if \(flow\.step === "review"\) deps\.showToast/);
});

await test("Timed Vaults: a stranger's coin is yours to move, not a send to cancel; Put Back names the current address", () => {
  assert.match(vaults, /hold\.stray \? "Someone else sent this here\. It isn't a withdrawal of yours, and it's yours to move\."/);
  assert.match(vaults, /hold\.stray \? "Move It" : "Cancel"/);
  assert.match(vaults, /title: hold\.stray \? "Where should this Kaspa go\?" : "Cancel This Send\?"/);
  const place = new Function(`${fnSource(vaults, "movePlace")}; return movePlace;`)();
  assert.equal(place({ kind: "back" }, {}), "To the vault's current address");
  assert.equal(place({ kind: "moved" }, {}), "To the vault's next address");
});

await test("a room opened at a found message shows it below a gap in its history, through the room's first read", () => {
  assert.match(fnSource(rooms, "renderRoom"), /const edge = gapEnd == null \|\| foundFloor\?\.channel !== activeChannel \? gapEnd : Math\.min\(gapEnd, foundFloor\.at \+ 1\);/);
  assert.match(fnSource(rooms, "openBroadcastRoomAtMessage"), /foundFloor = \{ channel: clean, at \};/);
});

await test("accepting a chat lifts its deletion; a bot's address opens as from Add Bot; invites open Invites", () => {
  assert.match(fnSource(app, "acceptChat"), /reopenDeletedContactAddress\(address, \{ startingNow: isKachatBot\(address\) \}\);[\s\S]+if \(s\.accepted\.has\(key\)/);
  assert.match(fnSource(app, "openChatWithAddress"), /startKachatBotChat\(bot\);/);
  assert.match(app, /route\.kind === "invites"\) \{ closeOpenSheets\(\); setActiveAppTab\("chats"\); if \(invitesOpen\(\)\) openInvites\(\); \}/);
  assert.match(fnSource(app, "giftExpiriesForPush"), /Object\.assign\(out, inviteManager\.linkEnds\)/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
