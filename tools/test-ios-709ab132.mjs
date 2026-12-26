// K 709ab132 (and d05a5386), 2026-12-02: the bots' own page in Chats, room link cards in posts and the
// composer, Share this room copies the invite, User Info's address rows, a follower opens User Info,
// and one dark green look for every QR screen. And K 948c57ec the same day: pinned bots, Select on the
// Bots page, Save in User Info only after a change.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { KACHAT_BOTS } from "../ui/kachat-bots.js";
import { roomLinkIn, roomLinkUrl } from "../ui/room-links.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), kaposts = read("ui/kaposts.js"), rooms = read("ui/broadcasts.js"), html = read("index.html"), css = read("ui/styles.css");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

const addressOf = (id) => KACHAT_BOTS.find((bot) => bot.id === id).address;
// `added` as in ui/kachat-bots.js createAddedBots: address -> when, in ms; all of them unless said otherwise.
function botsEnv({ chats = {}, query = "", page = "bots", blocked = [], deleted = [], mainnet = true, pins = [], added = Object.fromEntries(KACHAT_BOTS.map((bot) => [bot.address, 0])) } = {}) {
  const env = {
    addedBots: () => ({ has: (address) => address in added, addedAt: (address) => added[address] || 0, add: (address) => { added[address] ??= 5; } }),
    KACHAT_BOTS, chatListFilter: page, searchInput: { value: query },
    chatCirclePins: () => pins, chatRoomPins: () => [], chatListRooms: () => [], pinnedRoomsInOrder: () => [], getGroupManager: () => null, state: { conversations: [] },
    chatCirclePinId: (address) => `c:${address}`, isOwnChattingAddress: () => false, displayNameForAddress: () => "", isKachatBot: () => false, openedGroupIds: () => null, groupDisplayUnread: () => 0,
    isOnActiveNetwork: () => mainnet,
    loadDeletedContactAddresses: () => new Set(deleted),
    kachatBotConversation: (address) => chats[address] || null,
    lastMessageFor: (chat) => chat.messages.at(-1) || null,
    isChatBlocked: (address) => blocked.includes(address),
    contactForConversation: () => ({}),
  };
  vm.runInNewContext(["botEntries", "botPinId", "visibleBots", "chatListShows", "chatPinsMax", "resolvedChatPins", "shownChatPins", "shownPinIds", "visibleChatCircles"].map((name) => fnSource(app, name)).join("\n"), env);
  return env;
}

test("every added bot is a row (K 1e5ef6ca): latest activity first, one with none by when it was added", () => {
  const ids = (env) => [...env.visibleBots()].map((entry) => entry.bot.id);
  assert.deepEqual(ids(botsEnv()), KACHAT_BOTS.map((bot) => bot.id));
  const chats = {
    [addressOf("price")]: { messages: [{ createdAt: 10 }], unreadCount: 2 },
    [addressOf("kaspa-answers")]: { messages: [{ createdAt: 20 }], unreadCount: 1 },
    [addressOf("wallet")]: { messages: [], unreadCount: 0 },
  };
  const env = botsEnv({ chats });
  assert.deepEqual(ids(env), ["kaspa-answers", "price", "block-rewards", "wallet"]);
  assert.deepEqual(ids(botsEnv({ chats, query: "PRICE" })), ["price"]);
  assert.deepEqual(ids(botsEnv({ chats, page: "chats" })), [], "not with the filter on Private Chats");
  assert.equal(ids(botsEnv({ chats, page: "all" })).length, 4, "and with everything else");
  assert.deepEqual(ids(botsEnv({ chats, mainnet: false })), [], "bots run on mainnet only");
  assert.deepEqual(ids(botsEnv({ added: {} })), [], "none until one is added");
  assert.deepEqual(ids(botsEnv({ chats, added: {} })), ["kaspa-answers", "price"], "one with messages is added");
  assert.deepEqual(ids(botsEnv({ chats, added: { [addressOf("wallet")]: 15 } })), ["kaspa-answers", "wallet", "price"]);
  // one deleted and added back: there, with no chat
  const gone = botsEnv({ chats, deleted: [addressOf("price")] }).visibleBots().find((entry) => entry.bot.id === "price");
  assert.equal(gone.conversation, null);
});

test("a bot can be deleted, its pin with it, and its chat brings the filter back if it hides the bots", () => {
  assert.doesNotMatch(fnSource(app, "deleteConversationsByIds"), /isKachatBot/);
  assert.match(fnSource(app, "deleteBots"), /addedBots\(\)\.remove\(bot\.address\);[\s\S]*dropChatCirclePins\(bots\.map\(botPinId\)\);/);
  assert.match(fnSource(app, "openConversation"), /showInChatList\(isKachatBot\(contact\.address\) \? "bots" : "chats"\);/);
  // the circles hold only what's pinned
  assert.doesNotMatch(fnSource(app, "visibleChatCircles"), /KACHAT_BOTS/);
  const env = { accountScopedKey: (k) => k, localStorage: { getItem: () => JSON.stringify(["b:x", "c:y", "r:z", "g:1"]) } };
  assert.deepEqual([...vm.runInNewContext(`${fnSource(app, "chatCirclePins")}; chatCirclePins()`, env)], ["b:x", "c:y", "g:1"]);
});

// --- K 948c57ec: pinned bots, Select on the Bots page, Save only after a change --------------------
const pinOf = (id) => `b:${addressOf(id).toLowerCase()}`;

test("a pinned bot is a circle above the rows, newest pin first; search lists it again", () => {
  const pins = ["c:kaspa:someone", pinOf("wallet"), "g:1", pinOf("price")];
  const env = botsEnv({ pins, chats: { [addressOf("price")]: { id: "c9", messages: [{ createdAt: 10 }], unreadCount: 2 } } });
  assert.deepEqual([...env.visibleChatCircles()].map((item) => [item.kind, item.title, item.key, item.unread]), [["bot", "Wallet Tracker", "", 0], ["bot", "Price Bot", "c9", 2]]);
  assert.deepEqual([...env.visibleBots()].map((entry) => entry.bot.id), ["block-rewards", "kaspa-answers"]);
  const searching = botsEnv({ pins, query: "bot" });
  assert.equal(searching.visibleChatCircles().length, 0);
  assert.deepEqual([...searching.visibleBots()].map((entry) => entry.bot.id), ["price"]);
});

test("a bot's menu and swipes: the read state, Pin, Silence; only Pin for one never written to; Delete last (K 1e5ef6ca)", () => {
  const items = (chat, said) => {
    const env = { botEntries: () => [{ bot: { address: "b" }, conversation: chat }], lastMessageFor: () => (said ? {} : null), chatCirclePins: () => [], botPinId: () => "b:b", getContactNotifyOverride: () => null, runBotChoice() {}, ACTION_TILE_ICONS: {} };
    vm.runInNewContext(`${["holdMenuReadItem", "holdMenuPinItem", "holdMenuSilenceItem", "holdMenuDeleteItem", "botHoldMenu"].map((name) => fnSource(app, name)).join("\n")}; const runsChoice = (list) => list; this.menu = botHoldMenu({ address: "b", name: "Bot" });`, env);
    return env.menu.items.map((item) => item.title);
  };
  // and Share last, its link copied (K 63daa3ed)
  assert.deepEqual([...items({ unreadCount: 2 }, true)], ["Mark as Read", "Pin", "Silence", "Share", "Delete"]);
  assert.deepEqual([...items({ unreadCount: 0 }, false)], ["Pin", "Silence", "Share", "Delete"]);
  assert.deepEqual([...items(null, false)], ["Pin", "Share", "Delete"]);
  assert.match(app, /left: actions\.left\.filter\(\(action\) => chat \|\| action\.id !== "silence"\)/);
  assert.match(fnSource(app, "runBotChoice"), /if \(chat && lastMessageFor\(chat\) && !await confirmDialog\([\s\S]*deleteBots\(\[bot\]\);/);
});

test("Open Chat in User Info comes up on Chats, wherever User Info was opened (the bell)", () => {
  assert.match(app, /if \(currentAppTab !== "chats"\) \{\n    if \(!\(await chessTournamentsMayLeave\(\)\.catch\(\(\) => true\)\)\) return;\n    setActiveAppTab\("chats"\);\n  \}\n  openOrCreateOneToOne\(address\);/);
});

test("User Info shows Save only once the name changed, never on your own card", () => {
  const run = ({ value, shown, self = false }) => {
    let hidden = null;
    vm.runInNewContext(`${fnSource(app, "syncChatInfoSave")}; syncChatInfoSave();`, {
      chatInfoOverlay: { classList: { contains: () => self } }, chatInfoNameInput: { value }, chatInfoShownName: shown,
      document: { querySelector: () => ({ classList: { toggle: (name, on) => { hidden = on; } } }) },
    });
    return !hidden;
  };
  assert.equal(run({ value: "Ana", shown: "Ana" }), false);
  assert.equal(run({ value: " Ana ", shown: "Ana" }), false, "spaces are no change");
  assert.equal(run({ value: "Ana B", shown: "Ana" }), true);
  assert.equal(run({ value: "", shown: "Ana" }), true, "clearing it goes back to their own name");
  assert.equal(run({ value: "x", shown: "", self: true }), false);
  assert.match(css, /\.chat-info-header-button\.nothing-to-save \{ visibility: hidden; \}/);
});

// --- room link cards -----------------------------------------------------------------------------
const parse = { parseBotChallengeLink: () => null, parsePaymentRequestLinkCached: () => null, parseHubLink: () => null, hasGiftLink: () => false, isUnsafeObjectKey: (k) => k === "__proto__" };
vm.runInNewContext(`${fnSource(app, "parseKaChatInternalLink")}; this.parse = parseKaChatInternalLink;`, parse);
const channelOf = (raw) => { const link = parse.parse(raw); return link?.kind === "broadcast" ? link.channel : null; };

test("a room link in a post is its card, and only that link leaves the text", () => {
  const found = (text) => { const link = roomLinkIn(text, channelOf); return link && [link.channel, link.bodyText]; };
  assert.deepEqual(found("Join #kaspa on K.\n\nhttps://kachat.app/broadcast/kaspa"), ["kaspa", "Join #kaspa on K."]);
  assert.deepEqual(found("come: kachat://broadcast/Dev!"), ["dev", "come: !"]);
  assert.deepEqual(found("kaposts://broadcast/%23dev"), ["dev", ""]);
  // the same text also starts a longer room's link
  assert.deepEqual(found("https://kachat.app/broadcast/kas https://kachat.app/broadcast/kaspa"), ["kas", "https://kachat.app/broadcast/kaspa"]);
  // a malformed one before it doesn't hide it
  assert.deepEqual(found("https://kachat.app/broadcast/a%2Fb https://kachat.app/broadcast/es"), ["es", "https://kachat.app/broadcast/a%2Fb"]);
  for (const text of ["no link", "https://evil.com/broadcast/kaspa", "https://kachat.app.evil.com/broadcast/kaspa", "https://kachat.app/hub/kapost", "https://kachat.app/broadcast/__proto__"]) assert.equal(found(text), null, text);
  assert.equal(channelOf(roomLinkUrl("日本語")), "日本語", "the card's own link round-trips");
});

test("the card: Join, or Open once it's in the list; inert in the composer; nothing from the link unescaped", () => {
  const env = { deps: { escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"), isRoomInList: (c) => c === "kaspa" } };
  vm.runInNewContext(`${fnSource(kaposts, "roomLinkCardHtml")}; this.card = roomLinkCardHtml;`, env);
  assert.match(env.card("kaspa", "p1"), /<button type="button"[^>]*data-kaposts-room-card="kaspa">[\s\S]*Public Chat Room[\s\S]*#kaspa[\s\S]*>Open</);
  assert.match(env.card("dev", "p1"), />Join</);
  assert.match(env.card("dev", null), /^<div class="kaposts-hub-card kaposts-room-card" inert>/);
  assert.doesNotMatch(env.card('"><img>', "p1"), /<img/);
  assert.match(fnSource(kaposts, "postCellHtml"), /\$\{roomLink \? roomLinkCardHtml\(roomLink\.channel, pid\) : ""\}/);
  assert.match(kaposts, /renderComposerHubCard\(\);\n\s*renderComposerRoomCard\(\);/);
});

test("Share this room copies the invite, with no share sheet", () => {
  const share = fnSource(rooms, "shareRoom");
  assert.match(share, /copyText\?\.\(roomShareText\(channel\)\); deps\.showToast\?\.\("Copied to clipboard"\)/);
  assert.doesNotMatch(share, /navigator/);
  assert.match(rooms, /Sharing copies an invite with a link to this room, ready to paste in a chat or a post\./);
});

// --- User Info and the QR screens ----------------------------------------------------------------
test("User Info: Copy Address, Show QR and View in Explorer are rows; a bot's screen has only these", () => {
  const card = html.slice(html.indexOf("data-chat-info-rows>"), html.indexOf("data-chat-info-info-section"));
  assert.match(card, /data-chat-info-copy-address>[\s\S]*Copy Address[\s\S]*data-chat-info-show-qr>[\s\S]*Show QR[\s\S]*<a class="chat-info-row" data-chat-info-explorer[\s\S]*View in Explorer/);
  assert.doesNotMatch(html, /data-chat-info-panel="address"|data-chat-info-bot-address/);
  const open = fnSource(app, "openChatInfoFor");
  assert.match(open, /row\.hidden = isSelf \|\| isBot;/);
  assert.match(open, /openChatRow\.hidden = isSelf \|\| isBot;/);
  assert.match(fnSource(app, "paintChatInfoKachat"), /namesRow\.hidden = isKachatBot\(address\)/);
  assert.match(css, /\.chat-info-row\[hidden\] \{ display: none; \}/);
  assert.match(app, /openAddressQr\(chatInfoContactAddress, \{ explorer: false \}\)/);
  // the Explorer comes up in front, not behind User Info
  assert.match(fnSource(app, "closeWindowScreens"), /if \(chatInfoOverlay && !chatInfoOverlay\.hidden\) \{ closeChatInfoSheet\(\); closeChatInfo\(\); \}/);
});

test("Share Profile is the QR screen with Copy Share Link", () => {
  assert.match(fnSource(app, "openShareProfileScreen"), /openAddressQr\(engine\.address, \{ explorer: false, shareUrl: profileUniversalLink\(engine\.address\) \}\)/);
  assert.match(fnSource(kaposts, "ensurePosterQrScreen"), /copyText\?\.\(posterQrShareUrl\); deps\.showToast\?\.\("Share link copied\."\)/);
});

test("every QR screen is the same dark green in dark mode, its QR still on white", () => {
  // dark only since K 63daa3ed: Light keeps the white screen
  assert.match(css, /:root:not\(\[data-theme="light"\]\) :is\(\.chatting-address-card, \.cold-qr-card\) \{\n  background: #151913;/);
  assert.match(css, /\.chatting-address-qr-frame \{\n  padding: 20px;\n  background: #ffffff;/);
  assert.match(css, /\.cold-qr-frame \{[^}]*background: #fff;/);
});

test("a short 1:1 chat starts at the top, as groups do", () => {
  assert.match(css, /padding: calc\(var\(--chat-header-h\) \+ 12px\) 2px 10px;\n  \/\*[^\n]*\*\/\n  align-content: start;/);
  assert.match(css, /\.message-area:has\(> \.bot-chat-prompt\) \{ align-content: center; \}/);
});

console.log(`K 709ab132: ${passed} passed`);
