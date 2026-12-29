// node tools/test-unread-reactions.mjs - reactions to your messages count as unread (K 5455cd09, ui/unread-reactions.js).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createUnreadReactions, chatPlace, groupPlace, roomPlace } from "../ui/unread-reactions.js";

const saved = new Map();
let me = "kaspa:me", clock = 1_000;
const make = () => createUnreadReactions({ account: () => me, read: (a) => saved.get(a) ?? null, write: (a, text) => saved.set(a, text), now: () => clock });
let list = make();
const chat = chatPlace("kaspa:ANN"), room = roomPlace("kaspa"), group = groupPlace("AB");
const note = (place, txId, at, more = {}) => list.note(place, { target: "msg1", reactor: "kaspa:ann", txId, at, added: true, ...more });
assert.equal(list.count(chat), 0);

assert.equal(note(chat, "old", 900), 0, "from before the list began");
assert.equal(note(chat, "r1", 2_000), 1);
assert.equal(note(chat, "r1", 2_000), 0, "the same one read again");
assert.equal(list.count(chatPlace("kaspa:ann")), 1);
assert.equal(note(chat, "r2", 2_100), 0, "another emoji from the same person on the same message is one");
assert.equal(note(chat, "r3", 2_200, { reactor: "kaspa:bob" }), 1);
assert.equal(note(chat, "r4", 2_300, { added: false }), -1, "taken back");
assert.equal(note(chat, "r5", 2_250), 0, "an older one arriving late doesn't bring it back");
assert.equal(list.count(chat), 1);

assert.equal(note(room, "q1", 2_400, { onScreen: true }), 0, "the chat is on screen");
note(room, "q2", 2_500); note(room, "q3", 2_500, { reactor: "kaspa:bob" });
assert.equal(list.count(room), 2);
assert.equal(list.count(room, new Set(["kaspa:BOB"])), 1, "a hidden person's doesn't show");
note(group, "g1", 2_600);

list = make();
assert.deepEqual([list.count(chat), list.count(room), list.count(group)], [1, 2, 1], "after a reload");
assert.equal(note(chat, "r3", 2_200, { reactor: "kaspa:bob" }), 0, "still seen");
list.read(room);
assert.deepEqual([list.count(chat), list.count(room)], [1, 0], "reading one clears only its own");

me = "kaspa:other"; clock = 5_000;
assert.equal(list.count(chat), 0, "another account's own list");
assert.equal(note(chat, "z", 4_000), 0);
me = "kaspa:me";
assert.equal(list.count(chat), 1);

// a long history: the newest are kept, and what was forgotten is never new again
for (let i = 0; i < 700; i += 1) note(group, `n${i}`, 10_000 + i, { target: `m${i}` });
assert.equal(list.isNew("n0", 10_000), false);
assert.equal(note(group, "n0", 10_000, { target: "m0" }), 0);
saved.set("kaspa:broken", "{not json");
me = "kaspa:broken";
assert.equal(list.count(chat), 0);
me = "";
assert.equal(list.count(chat), 0);
assert.equal(note(chat, "nobody", 9_999_999), 0);

// the app's own counting: a chat's and a group's, on your messages only
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const cut = (name) => { const at = app.indexOf(`function ${name}(`); return app.slice(at, app.indexOf("\n}\n", at) + 3); };
const kept = new Map();
const unread = createUnreadReactions({ account: () => "kaspa:me", read: (a) => kept.get(a) ?? null, write: (a, text) => kept.set(a, text), now: () => 1 });
const groupUnread = {}, hidden = new Set(), screen = { chat: null, group: null };
const ctx = vm.createContext({
  engine: { address: "kaspa:me" }, unreadReactions: () => unread, chatPlace, groupPlace, Number, Math,
  contactForConversation: () => ({ address: "kaspa:ann" }), messageEventTime: (m) => m.at,
  chatOnScreen: (id) => screen.chat === id, groupOnScreen: (id) => screen.group === id, isGroupMemberHidden: (g, a) => hidden.has(a),
  groupMsgKey: (m) => m.id, groupUnreadFor: (g) => groupUnread[g] || 0, setGroupUnread: (g, n) => { groupUnread[g] = n; }, scheduleRenderChats() {},
});
vm.runInContext(`${cut("countChatReaction")}\n${cut("countGroupReaction")}`, ctx);
const talk = { id: "t", unreadCount: 2, messages: [{ txid: "mine", direction: "outgoing" }, { txid: "theirs", direction: "incoming" }] };
const react = (txid, targetTxId, action = "add", who = "kaspa:ann", at = 50) => ctx.countChatReaction(talk, { txid, at }, { targetTxId, action }, who);
react("a1", "theirs"); assert.equal(talk.unreadCount, 2, "on their own message: nothing for you");
react("a2", "mine"); react("a2", "mine"); assert.equal(talk.unreadCount, 3);
react("a3", "mine", "add", "kaspa:me"); assert.equal(talk.unreadCount, 3, "your own from another device");
react("a4", "mine", "remove", "kaspa:ann", 60); assert.equal(talk.unreadCount, 2);
screen.chat = "t"; react("a5", "mine", "add", "kaspa:ann", 70); assert.equal(talk.unreadCount, 2, "seen as it came");

const inGroup = (txId, target, who = "kaspa:bob", action = "add", at = 80) => ctx.countGroupReaction({ groupId: "g", senderAddress: who, txId, at }, { action }, target);
const mine = { id: "x", senderAddress: "kaspa:me", direction: "outgoing" };
inGroup("b1", mine); assert.equal(groupUnread.g, 1);
inGroup("b2", { id: "y", senderAddress: "kaspa:bob", direction: "incoming" }); assert.equal(groupUnread.g, 1);
hidden.add("kaspa:eve"); inGroup("b3", mine, "kaspa:eve"); assert.equal(groupUnread.g, 1);
inGroup("b4", mine, "kaspa:bob", "remove", 90); assert.equal(groupUnread.g, 0);
console.log("unread reactions: ok");
