// K 0e2946a6 + 46d49917: a gift or invite makes a chat on both sides, and its "opened" notice opens that chat.
// Whoever opens one gets the giver's chat in Chats, accepted, with "Sent you a gift: 5 KAS" / "Invited you to K."; the
// giver gets the opener's chat in Message & Gift Requests with "Opened your gift: 5 KAS" / "Joined K with your invite."
// (rows of this browser only, kept through Delete Account). The push, the banner and the bell row for an opening open
// the chat holding its row; a gift come back, or no chat yet, opens Kaspa Gifts.
// (K 25ffbd54, Gifted at once when our payment is filed, is Desktop's 14055b4.)
//
//   node tools/test-ios-0e2946a6.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { giftNoteRowId } from "../engine/gift-request.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const app = read("ui/app.js"), gifts = read("ui/gift-manager.js"), invites = read("ui/invite-manager.js");

await test("whoever opens a gift or invite gets the giver's chat, accepted, with it in the chat", () => {
  assert.match(gifts, /if \(mine\) \{ try \{ deps\.onOpenedHere\?\.\(\{ kind: "gift", txId: transaction\.txId, giver: gift\.senderAddress, sompi: next\.sompi \}\); \}/);
  assert.match(invites, /deps\.onOpenedHere\?\.\(\{ kind: "invite", link: address, inviter: found\.inviterAddress \}\);/);
  const here = fnSource(app, "noteGiftOpenedHere");
  assert.match(here, /text: "Invited you to K\.", icon: "invite", at: Date\.now\(\), accepted: true/);
  assert.match(here, /text: amount \? `Sent you a gift: \$\{amount\}` : "Sent you a gift\.", icon: "gift", at: Date\.now\(\), accepted: true/);
  assert.equal((app.match(/onOpenedHere: \(opened\) => noteGiftOpenedHere\(opened\),/g) || []).length, 2, "gifts and invites");
});

await test("the giver gets the opener's chat in Message & Gift Requests, with what they opened", () => {
  const announce = fnSource(app, "announceGiftOpened");
  assert.match(announce, /if \(opener && isOnActiveNetwork\(opener\)\) \{/);
  assert.match(announce, /accepted: false, icon: isInvite \? "invite" : "gift",/);
  assert.match(announce, /text: isInvite \? "Joined K with your invite\." : amount \? `Opened your gift: \$\{amount\}` : "Opened your gift\."/);
});

await test("a note is a row of its own: once, never bringing back a deleted chat, never ringing, a symbol and its line", () => {
  const note = fnSource(app, "postGiftNote");
  assert.match(note, /postGiftRequestRow\(\{ txId: rowId, address, message: text, at, incoming: true, accepted, quiet: true \}\);/);
  assert.match(note, /if \(!giftRequestRowIds\(\)\.has\(rowId\)\) \{ const notes = \{ \.\.\.giftRowNotes\(\) \}; delete notes\[rowId\]; saveGiftRowNotes\(notes\); \}/);
  const post = fnSource(app, "postGiftRequestRow");
  assert.match(post, /if \(tomb && !tomb\.reopened\) return;/);
  assert.match(post, /if \(incoming && !quiet && isLiveMessageTime\(row\.createdAt\)\) \{/);
  assert.match(fnSource(app, "giftRequestCardFor"), /const note = giftRowNotes\(\)\[id\];\n\s+if \(note\) return \{ kind: "note", icon: note \};/);
  assert.match(fnSource(app, "buildGiftRequestCard"), /if \(card\.kind === "note"\) el\.innerHTML = `<p class="gift-request-card-head">\$\{card\.icon === "invite" \? INVITE_ICON : GIFT_REQUEST_CARD_ICON\}<span>\$\{escapeHtml\(message\.text\)\}<\/span><\/p>`;/);
  assert.match(app, /"kachat-gift-request-pot-split-at", "kachat-gift-taken-back-v1", "kachat-gift-rows-notes-v1",/, "kept through Delete Account");
});

await test("an invite opened here has a stable row id", () => {
  assert.equal(giftNoteRowId("invite:kaspa:qAbc"), giftNoteRowId("invite:kaspa:qabc"));
  assert.notEqual(giftNoteRowId("invite:kaspa:qabc"), giftNoteRowId("invite:kaspa:qabd"));
  assert.match(giftNoteRowId("x"), /^[0-9a-f]{64}$/);
});

await test("an opened notice opens that person's chat; a gift come back still opens Kaspa Gifts", () => {
  const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
  sandbox.self = sandbox;
  vm.runInNewContext(read("public/sw-push.js"), sandbox);
  const { notificationFromPush } = sandbox.KaChatPushMap;
  const me = "kaspa:qqme", link = "kaspa:qqlink", opener = "kaspa:qqopener";
  const mirror = { account: me, giftLinks: { [link]: "gift" }, names: {} };
  const opened = notificationFromPush({ type: "gift_opened", tx_id: "AB12", address: link, taken: "500000000", outputs: [{ address: opener, amount: "500000000" }] }, mirror);
  assert.equal(JSON.stringify(opened.options.data.route), JSON.stringify({ kind: "giftOpened", txId: "ab12" }));
  const back = notificationFromPush({ type: "gift_opened", tx_id: "CD34", address: link, taken: "500000000", outputs: [{ address: me, amount: "500000000" }] }, mirror);
  assert.equal(back.title, "Your gift has returned");
  assert.equal(JSON.stringify(back.options.data.route), JSON.stringify({ kind: "gifts" }));
  const open = fnSource(app, "openGiftOpenedChat");
  assert.match(open, /giftManager\.run\(\)/);
  assert.match(open, /inviteManager\.run\(\)/);
  assert.match(open, /if \(entry\) \{ setActiveAppTab\("chats"\); closeOpenSheets\(\); openConversation\(entry\.id\); return; \}\n\s+openGiftsRoute\("gifts"\);/);
  assert.match(app, /else if \(route\.kind === "giftOpened"\) void openGiftOpenedChat\(route\.txId\);/);
  assert.match(app, /\} else if \(notif\.targetKind === "giftOpened"\) \{\n\s+void openGiftOpenedChat\(notif\.targetId\);/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
