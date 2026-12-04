// node tools/test-ios-e36493c5.mjs - K e36493c5, 7d1617b9 and bbb15042 (2026-12-03 and 04), all but multisig, Gifts,
// Covenants and Swap: the panels, the Group Chats filter, named histories, share links, the audit's fixes, notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { actionMenuRowsHtml } from "../ui/action-menu.js";
import { historyKind } from "../engine/explorer.js";
import { cleanPaymentMemo } from "../engine/payment-request.js";
import { createNotificationPictures, peopleForPictures } from "../ui/notification-pictures.js";
import { createRequire } from "node:module";
const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const app = read("ui/app.js"), cold = read("ui/coldstorage.js"), portfolio = read("ui/portfolio.js"), html = read("index.html"), menu = read("ui/action-menu.js");
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }
function fnOf(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

await test("every address's menu is the panel: cards, pages, the + and the trash's question", () => {
  for (const selector of ["data-spending-menu-toggle", "data-chatting-menu-toggle", "data-open-address-actions", "data-spending-detail-options"]) assert.match(app, new RegExp(`registerActionMenu\\("\\[${selector}\\]", \\{[^;]*placement: "card"`));
  for (const selector of ["data-cold-addr-menu-toggle", "data-cold-page-options", "data-cold-remove-account"]) assert.match(cold, new RegExp(`registerActionMenu\\("\\[${selector}\\]", \\{[^;]*placement: "card"`));
  assert.doesNotMatch(html, /address-actions-pill/);
  // a question is answered by a tap of its own, never by a hold
  assert.match(menu, /found\.button\.disabled \|\| found\.config\.question \|\|/);
  assert.match(actionMenuRowsHtml([{ id: "a", title: "A", hint: "why", showsHint: true, destructive: true }]), /action-menu-row destructive[\s\S]*<small>why<\/small>/);
});

await test("a history says what each transaction was, as the Explorer names them", () => {
  const hex = (text) => Buffer.from(text).toString("hex");
  const row = (payload, options) => { const { title, tone, icon } = historyKind({ payload: payload && hex(payload) }, options); return [title, tone, icon]; };
  assert.deepEqual(row("kchat:1:comm:ab:cd", { isOutgoing: null }), ["K Message", "accent", "lock"]);
  assert.deepEqual(row("kchat:1:bcast:kaspa:hi", { isOutgoing: null }), ["Public Chat", "accent", "hash"]);
  assert.deepEqual(row("", { isOutgoing: true }), ["Sent", "outgoing", null]);
  assert.deepEqual(row("", { isOutgoing: false }), ["Received", "incoming", null]);
  assert.deepEqual(row("", { isOutgoing: true, moved: true }), ["Moved", "moved", null]);
  assert.deepEqual(row("", { isOutgoing: null }), ["Moved", "moved", null], "only its fee left");
  assert.deepEqual(row("someone else's", { isOutgoing: null }), ["Transaction", "moved", null]);
  assert.equal(historyKind({ subnetwork_id: "0100000000000000000000000000000000000000" }, { isOutgoing: false }).title, "Mining Reward");
});

await test("a transaction that only moved between your own addresses is never offered to Portfolio", () => {
  assert.match(app, /amountSompi: info && !breakdown\?\.moved \?/);
  assert.match(cold, /\$\{info && !moved \? ` data-cold-tx-amount/);
});

await test("the Group Chats filter: groups only, with New Group Chat, and its own empty page", () => {
  assert.match(app, /\{ chats: "chats", groups: "groups", rooms: "publicChats", bots: "bots" \}\[kind\]/);
  assert.match(fnOf(app, "visibleChatGroups"), /chatListShows\("groups"\)/);
  assert.match(fnOf(app, "visibleChatConversations"), /chatListShows\("chats"\)/);
  assert.match(html, /No group chats yet[\s\S]{0,200}data-empty-groups-add/);
});

await test("a reply goes only with what its composer sends", () => {
  const queue = fnOf(app, "queueConversationMessage");
  assert.doesNotMatch(queue, /replyingToMessageId|cancelReply/);
  assert.match(fnOf(app, "takeReply"), /conversationId !== activeConversationId\) return null/);
  assert.match(fnOf(app, "chessSendEnvelope"), /queueConversationMessage\(conversationId, content\)/);
});

await test("a memo made of line breaks stays on one line; a link that names a user is never a link", () => {
  assert.equal(cleanPaymentMemo("rent   Signed"), "rent   Signed");
  const namesAUser = new Function(`${fnOf(app, "namesAUser")}; return namesAUser;`)();
  assert.equal(namesAUser("https://share.kdigitalfreedom.app:443@evil.com/x"), true);
  assert.equal(namesAUser("https://share.kdigitalfreedom.app/u/x"), false);
  assert.match(fnOf(app, "renderTextWithLinks"), /if \(namesAUser\(href\)\) continue;/);
});

await test("Portfolio notes: the transaction ID, the marker while its price loads, and back", () => {
  const marker = /const PRICE_PENDING_NOTE = "([^"]+)"/.exec(portfolio)[1];
  const at = portfolio.indexOf("const PRICE_PENDING_NOTE"), end = portfolio.indexOf("// YTD is the days");
  const { isPricePending, importedNote, settledNote } = new Function(`${portfolio.slice(at, end)}; return { isPricePending, importedNote, settledNote };`)();
  const id = "ab".repeat(32);
  assert.equal(importedNote(id, false), id);
  assert.equal(importedNote(id, true), `${id} · ${marker}`);
  assert.ok(isPricePending(importedNote(id, true)) && isPricePending(marker) && !isPricePending(id) && !isPricePending(null));
  assert.equal(settledNote(importedNote(id, true)), id);
  assert.equal(settledNote(marker), null);
  assert.equal(settledNote("Price unavailable — set manually"), null);
  assert.equal(settledNote("a gift"), "a gift");
  // another portfolio holding an address's history doesn't keep it out of this one (M20)
  assert.doesNotMatch(fnOf(portfolio, "runAddressImport"), /for \(const p of state\.portfolios\)/);
});

await test("a message's notification shows who sent it, from pictures already here", async () => {
  const asked = [];
  const pictures = createNotificationPictures({ sourceOf: (address) => (address === "kaspa:qana" ? "ana.png" : address === "kaspa:qbob" ? "bob.png" : ""), copy: async (src) => { asked.push(src); if (src === "bob.png") throw new Error("CORS"); return `data:${src}`; }, person: () => "data:person" });
  assert.equal(await pictures.pictureOf("kaspa:qana"), "data:ana.png");
  assert.equal(await pictures.pictureOf("kaspa:qbob"), "data:person", "one that can't be copied");
  assert.equal(await pictures.pictureOf("kaspa:qcleo"), "data:person", "nobody is looked up");
  await pictures.pictureOf("kaspa:qana");
  assert.deepEqual(asked, ["ana.png", "bob.png"], "copied once");
  assert.deepEqual(await pictures.forWorker(["kaspa:QANA", "kaspa:qana", null]), { "kaspa:qana": "data:ana.png", person: "data:person" });
  assert.equal(peopleForPictures(Array.from({ length: 400 }, (_, i) => `a${i}`)).length, 150);
});

await test("closed-app pushes: the sender's picture; someone hidden in a room can't ring by @'ing you", () => {
  const require = createRequire(import.meta.url);
  globalThis.self = globalThis;
  require("../public/sw-push.js");
  const map = (payload, mirror, pictures = { "kaspa:qana": "data:ana", person: "data:person" }) => globalThis.KaChatPushMap.notificationFromPush(payload, mirror, { icon: "k.png", pictures });
  assert.equal(map({ type: "contextual", sender: "kaspa:qana" }, {}).options.icon, "data:ana");
  assert.equal(map({ type: "payment", sender: "kaspa:qbob", amount: "1" }, {}).options.icon, "data:person");
  assert.equal(map({ type: "contextual", sender: "kaspa:qbob" }, {}, {}).options.icon, "k.png", "nothing from the app yet");
  const room = { type: "broadcast", channel: "kaspa", sender: "kaspa:qbob", mention: true, body: "hi", title: "#kaspa" };
  assert.equal(map(room, { rooms: [] }).suppress, false);
  assert.equal(map(room, { rooms: [], roomsHidden: { kaspa: ["kaspa:qbob"] } }).suppress, true);
  assert.equal(map({ type: "name_event", title: ".kachat" }, {}).options.icon, "k.png", "nothing else has a picture");
});
console.log(`${passed} passed`);
