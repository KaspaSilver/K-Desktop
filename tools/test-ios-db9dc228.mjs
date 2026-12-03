// K db9dc228, 2026-12-02: Chats is one list with its title as the filter, pins of any kind (8 at most) in a
// grid, Select on any mix, search behind an icon; Posts without its menu (the title picks the feed, Muted and
// Blocked in Settings > Posts); the shared floating action button. And two fixes the owner asked for the same
// day: bubbles never fill the chat's width, and every message field grows with what's typed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { titlePickerInnerHtml, titlePickerItems } from "../ui/title-picker.js";
import { actionItemAt, actionMenuRowsHtml } from "../ui/action-menu.js";
import { growField } from "../ui/grow-field.js";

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
const plain = (value) => JSON.parse(JSON.stringify(value));

// --- the filter ------------------------------------------------------------------------------------
test("the filter lets through: All everything, the others their own kind", () => {
  const shows = (filter) => ["chats", "rooms", "bots"].filter((kind) => vm.runInNewContext(`${fnSource(app, "chatListShows")}; chatListShows(${JSON.stringify(kind)})`, { chatListFilter: filter }));
  assert.deepEqual(shows("all"), ["chats", "rooms", "bots"]);
  assert.deepEqual(shows("chats"), ["chats"]);
  assert.deepEqual(shows("publicChats"), ["rooms"]);
  assert.deepEqual(shows("bots"), ["bots"]);
  assert.match(app, /let chatListFilter = "all";/);
  const options = vm.runInNewContext(`${fnSource(app, "chatListFilterOptions")}; chatListFilterOptions()`);
  assert.deepEqual(plain(options).map((o) => o.title), ["All", "Private Chats", "Public Chats", "Bots"]);
});

test("the title picker: a heading with a menu button, its tab, and a check on the one showing", () => {
  assert.match(titlePickerInnerHtml("Posts", "<Feed>"), /title-picker-tab">&lt;Feed&gt;</);
  for (const name of ["chats-filter", "kaposts-feed"]) assert.match(html, new RegExp(`<h1 class="title-picker-heading"><button type="button" class="title-picker" data-title-picker="${name}" data-action-menu-button aria-haspopup="menu" aria-expanded="false"`));
  const picked = [];
  const items = titlePickerItems({ options: [{ id: "a", title: "A" }, { id: "b", title: "B" }], value: () => "b", onPick: (id) => picked.push(id) });
  const menu = actionMenuRowsHtml(items);
  assert.match(menu, /role="menuitemradio" aria-checked="false" data-action-menu-item="a"/);
  assert.match(menu, /role="menuitemradio" aria-checked="true" data-action-menu-item="b"/);
  for (const item of items) item.action();
  assert.deepEqual(picked, ["a"], "the one showing changes nothing");
  for (const name of ["chats-filter", "kaposts-feed"]) assert.match(html, new RegExp(`data-title-picker="${name}"`));
});

test("search is an icon beside the title; Cancel closes the field and shows everything", () => {
  assert.match(html, /data-chats-search-toggle aria-label="Search"/);
  assert.match(html, /data-chats-search data-pinned-search-opens hidden>/);
  assert.match(fnSource(app, "setChatSearchOpen"), /if \(searchInput\?\.value\) \{ searchInput\.value = "";/);
  assert.match(read("ui/pinned-search.js"), /dispatchEvent\(new CustomEvent\("pinnedsearchcancel"\)\)/);
});

// --- pins ------------------------------------------------------------------------------------------
function pinsEnv({ pins = [], roomPins = [], groups = [], roomList = [], bots = [], people = [], query = "", filter = "all" }) {
  const env = {
    chatListFilter: filter, searchInput: { value: query },
    chatCirclePins: () => pins, chatRoomPins: () => roomPins, chatListRooms: () => roomList.map((name) => ({ name, unread: 0 })),
    pinnedRoomsInOrder: (names, list) => names.map((name) => list.find((room) => room.name === name)).filter(Boolean),
    getGroupManager: () => ({ getGroup: (id) => (groups.includes(id) ? { groupId: id, name: id } : null) }),
    openedGroupIds: () => new Set(), groupDisplayUnread: () => 0,
    botEntries: () => bots.map((address) => ({ bot: { address, name: address }, conversation: null })),
    state: { conversations: people.map((address) => ({ id: `chat-${address}`, address, unreadCount: 0 })) },
    contactForConversation: (entry) => ({ address: entry.address }), loadDeletedContactAddresses: () => new Set(), isKachatBot: () => false,
    isOwnChattingAddress: () => false, displayNameForAddress: (contact) => contact.address,
  };
  vm.runInNewContext(["chatListShows", "botPinId", "chatCirclePinId", "chatPinsMax", "resolvedChatPins", "chatPinsAreFull", "shownChatPins", "shownPinIds", "visibleChatCircles"].map((name) => fnSource(app, name)).join("\n"), env);
  return env;
}
test("pins: groups, then rooms, then chats and bots in pin order; gone ones take no place", () => {
  const env = pinsEnv({ pins: ["c:ana", "g:gone", "b:bot1", "g:team", "c:left"], roomPins: ["kaspa", "left"], groups: ["team"], roomList: ["dev", "kaspa"], bots: ["bot1"], people: ["ana", "bo"] });
  assert.deepEqual([...env.visibleChatCircles()].map((item) => item.id), ["g:team", "r:kaspa", "c:ana", "b:bot1"]);
  assert.equal(env.chatPinsAreFull(), false);
  // the filter applies to them, and searching shows none: the results list them
  assert.deepEqual([...pinsEnv({ pins: ["c:ana", "b:bot1"], bots: ["bot1"], people: ["ana"], filter: "bots" }).visibleChatCircles()].map((item) => item.id), ["b:bot1"]);
  assert.equal(pinsEnv({ pins: ["c:ana"], people: ["ana"], query: "a" }).shownPinIds().size, 0);
});
test("at most 8: the ninth saved stays in the list, and a new one is refused", () => {
  const people = Array.from({ length: 9 }, (_, i) => `p${i}`);
  const env = pinsEnv({ pins: people.map((p) => `c:${p}`), people });
  assert.equal(env.visibleChatCircles().length, 8);
  assert.equal(env.shownPinIds().has("c:p8"), false, "so its row still shows");
  assert.equal(env.chatPinsAreFull(), true);
  assert.match(fnSource(app, "toggleChatPin"), /if \(!pinned && chatPinsAreFull\(\)\) \{ showCopyToast\(chatPinsFullText\(\), \{ style: "error" \}\); return; \}/);
  assert.match(fnSource(app, "chatPinsFullText"), /You can pin up to 8\. Unpin one first\./);
  assert.match(css, /\.chat-circles \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
});
test("pinning puts it first, in the room pins for a room", () => {
  const saved = {};
  const env = {
    chatCirclePins: () => ["c:a", "b:x"], saveChatCirclePins: (pins) => { saved.circles = pins; },
    chatRoomPins: () => ["dev"], saveChatRoomPins: (pins) => { saved.rooms = pins; },
    toggleRoomPin: (pins, name) => ({ pins: pins.includes(name) ? pins.filter((p) => p !== name) : [name, ...pins] }),
  };
  vm.runInNewContext(fnSource(app, "setChatPin"), env);
  env.setChatPin("g:1", true); assert.deepEqual(plain(saved.circles), ["g:1", "c:a", "b:x"]);
  env.setChatPin("b:x", false); assert.deepEqual(plain(saved.circles), ["c:a"]);
  env.setChatPin("r:kaspa", true); assert.deepEqual(plain(saved.rooms), ["kaspa", "dev"]);
  saved.rooms = null; env.setChatPin("r:dev", true); assert.equal(saved.rooms, null, "already pinned: untouched");
});

// --- Select ----------------------------------------------------------------------------------------
test("Select acts on any mix: your own chat and the bots are never deleted, your own never pinned", () => {
  const chats = [{ id: "me", messages: [] }, { id: "ana", messages: [1] }];
  const env = {
    state: { conversations: chats }, selectedChatConversationIds: new Set(["me", "ana"]), selectedBotAddresses: new Set(["bot1", "bot2"]), selectedGroupIds: new Set(["team"]), selectedRoomNames: new Set(["kaspa"]),
    botEntries: () => [{ bot: { address: "bot1" }, conversation: { id: "b1", messages: [1] } }, { bot: { address: "bot2" }, conversation: null }, { bot: { address: "bot3" }, conversation: null }],
    getGroupManager: () => ({ getGroup: (groupId) => ({ groupId }) }), chatListRooms: () => [{ name: "kaspa", notify: false }, { name: "dev" }],
    lastMessageFor: (entry) => entry.messages.at(-1), isSelfConversation: (entry) => entry.id === "me", contactForConversation: (entry) => ({ address: entry.id }),
    getContactNotifyOverride: () => "off", getGroupNotify: () => "muted",
  };
  vm.runInNewContext(["selectedChatEntries", "selectionIsSilent", "botPinId", "chatCirclePinId"].map((name) => fnSource(app, name)).join("\n"), env);
  const picked = env.selectedChatEntries();
  assert.deepEqual(plain(picked.deletable).map((entry) => entry.id), ["ana"]);
  assert.deepEqual(plain(picked.threads).map((entry) => entry.id), ["me", "ana", "b1"]);
  assert.deepEqual(plain(picked.written).map((entry) => entry.id), ["ana", "b1"], "only chats with a message are marked read or unread");
  assert.deepEqual(plain(picked.pinIds), ["c:ana", "b:bot1", "b:bot2", "g:team", "r:kaspa"]);
  assert.equal(env.selectionIsSilent(picked), true, "all silenced: the button brings them back");
  env.getGroupNotify = () => "all";
  assert.equal(env.selectionIsSilent(picked), false);
  for (const name of ["mark-read", "mark-unread", "silence-selected", "pin-selected", "delete-selected"]) assert.match(html, new RegExp(`data-chat-${name}`));
});

// --- the action button -----------------------------------------------------------------------------
test("the action panel: a finger a little wide of it still picks; off it, nothing", () => {
  const rowsAt = [{ id: "a", top: 100, bottom: 148 }, { id: "b", top: 150, bottom: 198 }];
  const panel = { left: 500, right: 720 };
  assert.equal(actionItemAt({ x: 600, y: 120 }, rowsAt, panel), "a");
  assert.equal(actionItemAt({ x: 480, y: 160 }, rowsAt, panel), "b", "24px wide of its left edge counts");
  assert.equal(actionItemAt({ x: 735, y: 160 }, rowsAt, panel), "b", "and the button's own side");
  assert.equal(actionItemAt({ x: 470, y: 160 }, rowsAt, panel), null);
  assert.equal(actionItemAt({ x: 600, y: 230 }, rowsAt, panel), null);
  const markup = actionMenuRowsHtml([{ id: "x", title: "<b>", hint: "h" }, { id: "y", title: "Y", startsGroup: true }]);
  assert.match(markup, /&lt;b&gt;/);
  assert.match(markup, /separator[^>]*><\/span><button[^>]*data-action-menu-item="y"/);
  // measured where the panel rests, not while it grows out of the button
  assert.match(read("ui/action-menu.js"), /const left = panel\.offsetLeft, top = panel\.offsetTop - panel\.scrollTop;/);
});
test("what each floating button raises", () => {
  const chats = app.slice(app.indexOf('registerActionMenu("[data-new-chat-fab]"'), app.indexOf("});", app.indexOf('registerActionMenu("[data-new-chat-fab]"')));
  assert.deepEqual([...chats.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]), ["New Chat", "New Group Chat", "Add Room"]);
  const posts = fnSource(kaposts, "postsActionItems");
  assert.deepEqual([...posts.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]), ["New Post", "Bookmarks", "Drafts", "Scheduled"]);
  // the same button on Posts and on Profile, at every width (owner, 2026-12-02)
  assert.match(kaposts, /registerActionMenu\("\[data-kaposts-compose\]", \{ label: "New Post", items: postsActionItems \}\);/);
  const shown = (over) => {
    const button = {};
    vm.runInNewContext(`${fnSource(kaposts, "syncComposeButton")}; syncComposeButton();`, { document: { querySelector: () => button }, postsFeatureOn: () => true, feedEl: { hidden: false }, threadEl: { hidden: true }, isRootProfilePanel: () => false, activePanel: null, ...over });
    return !button.hidden;
  };
  assert.equal(shown({}), true, "the feed");
  assert.equal(shown({ feedEl: { hidden: true }, isRootProfilePanel: () => true }), true, "your own Profile");
  assert.equal(shown({ feedEl: { hidden: true } }), false, "Bookmarks, Search, someone's profile");
  assert.equal(shown({ feedEl: { hidden: true }, threadEl: { hidden: false }, isRootProfilePanel: () => true }), false, "an open post has its reply bar");
  assert.equal(shown({ postsFeatureOn: () => false }), false);
  assert.match(read("ui/portfolio.js"), /registerActionMenu\("\[data-portfolio-actions\]"/);
});

// --- Posts -----------------------------------------------------------------------------------------
test("Posts: the title picks the feed, no Muted or Blocked beside it; they're in Settings > Chats & Posts", () => {
  assert.match(kaposts, /registerTitlePicker\("kaposts-feed", \{ title: "Posts", options: FEED_CHOICES/);
  // no left menu on a computer either (owner, 2026-12-02): the header, then one column in the middle
  assert.doesNotMatch(html + kaposts + css + read("ui/kaposts-drawer.css"), /kaposts-rail|kaposts-phone-bar/);
  const head = html.slice(html.indexOf("data-kaposts-feed-head"), html.indexOf("data-kaposts-compose "));
  assert.deepEqual([...head.matchAll(/data-kaposts-(refresh|search)/g)].map((m) => m[1]), ["refresh", "search"]);
  assert.match(read("ui/kaposts-drawer.css"), /flex-direction: column; align-items: stretch; gap: 8px; max-width: 720px;/);
  assert.match(read("ui/kaposts-drawer.css"), /scrollbar-gutter: stable both-edges;/);
  for (const kind of ["muted", "blocked"]) assert.match(html, new RegExp(`data-settings-open-subscreen="posts-${kind}"`));
  const unhide = fnSource(kaposts, "kaPostsUnhide");
  const env = { deps: { onBlockedAccountsChanged: () => { env.blocked = true; }, onPushPreferencesChanged: () => { env.push = true; } }, prefs: { muted: ["a", "b"], blocked: ["c"] }, savePrefs() { env.saved = true; }, renderAll() {} };
  vm.runInNewContext(unhide, env);
  env.kaPostsUnhide("a", "muted");
  assert.deepEqual(plain(env.prefs.muted), ["b"]); assert.ok(env.saved && env.push && !env.blocked);
  env.kaPostsUnhide("c", "blocked");
  assert.deepEqual(plain(env.prefs.blocked), []); assert.ok(env.blocked);
});

// --- the owner's two fixes ---------------------------------------------------------------------------
test("a bubble never runs across the whole chat, in 1:1 chats, groups and public rooms alike", () => {
  assert.match(css, /:is\(\.message-area, \.broadcast-room-body\) \{ --bubble-max: min\(74%, 560px\); \}/);
  assert.match(css, /\.message-row > :is\(\.message-bubble, \.message-bubble-stack\), \.broadcast-msg-row > \.broadcast-message \{ max-width: var\(--bubble-max\); \}/);
  assert.doesNotMatch(css, /max-width: calc\(100% - 48px\);\n\}\n\.broadcast-message\.mine/);
});
test("a message field grows with its text, then scrolls; hidden, it waits", () => {
  const field = (content) => ({ style: {}, offsetHeight: 40, clientHeight: 38, get scrollHeight() { return content; } });
  const one = field(36); growField(one); assert.equal(one.style.height, "38px"); assert.equal(one.style.overflowY, "hidden");
  const three = field(80); growField(three); assert.equal(three.style.height, "82px");
  const long = field(400); growField(long); assert.equal(long.style.height, "132px"); assert.equal(long.style.overflowY, "auto");
  const hidden = field(0); growField(hidden); assert.equal(hidden.style.height, "", "measured when it appears, never 0");
  // all of them: 1:1, group, public room, and Posts' reply
  assert.match(fnSource(app, "autoGrowComposer"), /growField\(composerInputField\);/);
  assert.match(fnSource(app, "autoGrowGroupComposer"), /growField\(groupComposerInput\);/);
  assert.match(fnSource(rooms, "syncComposerButtons"), /growField\(composerInput\);/);
  assert.match(fnSource(kaposts, "autoGrowReply"), /growField\(replyInput, REPLY_MAX_HEIGHT_PX\);/);
});

console.log(`K db9dc228: ${passed} passed`);
