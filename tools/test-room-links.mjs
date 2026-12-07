// Public room share links on Desktop (owner, 2026-12-02): what Share and Copy hand out, which links
// are a room, the click in a message, and https://desktop.kachat.app/#broadcast/<room>, where
// kachat.app's "Use K in your browser" sends a computer.
// Run: node tools/test-room-links.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const rooms = readFileSync(new URL("../ui/broadcasts.js", import.meta.url), "utf8");
const kaposts = readFileSync(new URL("../ui/kaposts.js", import.meta.url), "utf8");

function fn(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = source.indexOf("\n}\n", start);
  const oneLine = source.slice(start, source.indexOf("\n", start));
  return /\}\s*$/.test(oneLine) ? oneLine : source.slice(start, end + 2);
}
const line = (source, start) => { const at = source.indexOf(start); assert.ok(at >= 0, start); return source.slice(at, source.indexOf("\n", at)).replace(/^const /, "var "); };

const opened = [];
const replaced = [];
const store = new Map();
const timers = [];
const location = { hash: "", pathname: "/", search: "" };
const context = vm.createContext({
  opened, location, URL, URLSearchParams, JSON, Date, Number, String, Boolean,
  history: { state: null, replaceState: (_s, _t, url) => { replaced.push(url); const u = new URL(url, "https://x"); location.hash = u.hash; location.search = u.search; } },
  sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  window: { setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => {} },
  engine: { address: "" }, loggedOutScreen: { hidden: false }, mainAppShell: { hidden: true },
  locked: true, onboarding: true, isAppLocked: () => context.locked, isOnboardingRunPending: () => context.onboarding, setupGuideModal: { hidden: false },
  openKaChatInternalLink: (link) => opened.push(link),
  parseBotChallengeLink: () => null, parseArcadeChallengeLink: () => null, parsePaymentRequestLinkCached: () => null, parseHubLink: () => null, hasGiftLink: () => false,
});
vm.runInContext([
  line(app, "const INTERNAL_LINK_IN_TEXT_RE"), line(app, "const KACHAT_UNIVERSAL_LINK_HOST"),
  line(app, "const PENDING_ROOM_LINK_KEY"), line(app, "const PENDING_ROOM_LINK_TTL_MS"), "var pendingRoomLinkTimer = 0;",
  ...["isUnsafeObjectKey", "parseKaChatInternalLink", "firstInternalLinkIn", "trimLinkPunctuation", "roomFromLaunchHash", "roomFromLaunchSearch", "readPendingRoomLink", "routeLaunchRoomLink", "openPendingRoomLink"].map((name) => fn(app, name)),
].join("\n"), context);
const { parseKaChatInternalLink: parse, firstInternalLinkIn: find, roomFromLaunchHash } = context;
const channel = (raw) => parse(raw)?.channel ?? null;

// every form of a room link
for (const raw of ["https://share.kdigitalfreedom.app/broadcast/kaspa", "https://kachat.app/broadcast/kaspa", "http://www.kachat.app/broadcast/Kaspa/", "kachat://broadcast/kaspa", "kaposts://broadcast/kaspa", "https://kachat.app/broadcast/%23kaspa", "https://kachat.app/broadcast/%23%23kaspa", "https://kachat.app/broadcast/kaspa?x=1"]) assert.equal(channel(raw), "kaspa", raw);
assert.equal(channel("https://kachat.app/broadcast/%E6%97%A5%E6%9C%AC"), "日本");
// not a room
for (const raw of ["https://kachat.app/broadcast/", "https://kachat.app/broadcast/a/b", "https://kachat.app.evil.com/broadcast/kaspa", "https://kachat.app/broadcast/a%2Fb", "https://kachat.app/broadcast/a%22b", "https://kachat.app/broadcast/a%3Cb", "https://kachat.app/broadcast/ka%C2%ADspa", "https://kachat.app/broadcast/ka%E2%80%8Bspa", "https://kachat.app/broadcast/ka%E2%80%AEspa", "https://kachat.app/broadcast/a..b", "https://kachat.app/broadcast/__proto__", `https://kachat.app/broadcast/${"a".repeat(37)}`, "https://kachat.app/broadcast/%zz"]) assert.equal(parse(raw), null, raw);

// in text: the sentence's punctuation isn't the room's, and a bad link before it doesn't hide it
for (const end of [".", "!", ")", ",", "?)."]) {
  const found = find(`Come to https://kachat.app/broadcast/kaspa${end}`);
  assert.equal(found?.channel, "kaspa", end);
  assert.equal(found.raw, "https://kachat.app/broadcast/kaspa");
}
assert.equal(find("https://kachat.app/broadcast/a%2Fb then https://kachat.app/broadcast/kaspa")?.channel, "kaspa");
assert.equal(find("nothing here"), null);

// what Desktop shares is a link Desktop (and K) reads back
vm.runInContext(`var LINK_HOST = "share.kdigitalfreedom.app"; function normalizeBroadcastChannel(n) { return String(n || "").trim().toLowerCase(); }\n${fn(rooms, "roomShareLink")}\n${fn(rooms, "roomShareText")}`, context);
// the link alone since K cbf88b2d: its preview says "Join #kaspa on K"
assert.equal(context.roomShareText("Kaspa"), "https://share.kdigitalfreedom.app/broadcast/kaspa");
for (const name of ["kaspa", "report-bugs", "kaspa-中文", "日本", "c++", "a&b"]) assert.equal(find(context.roomShareText(name))?.channel, name, name);

// #broadcast/<room>
assert.equal(roomFromLaunchHash("#broadcast/kaspa"), "kaspa");
assert.equal(roomFromLaunchHash("#broadcast/%E6%97%A5%E6%9C%AC"), "日本");
for (const hash of ["", "#", "#broadcast/", "#broadcast/a/b", "#explorer/tx/ab", "#broadcast/a%2Fb", "#xbroadcast/kaspa"]) assert.equal(roomFromLaunchHash(hash), null, hash);

// ?room=<room>, what kachat.app's room page opens
for (const [search, room] of [["?room=kaspa", "kaspa"], ["?room=%23Kaspa", "kaspa"], ["?room=%20kaspa%20", "kaspa"], ["?x=1&room=%E6%97%A5%E6%9C%AC", "日本"], ["?room=c%2B%2B", "c++"], ["?room=a%26b", "a&b"],
  ["", null], ["?room=", null], ["?room=%20", null], ["?room=a%20b", null], ["?room=a%2Fb", null], ["?room=a%3Ab", null], ["?room=a%25b", null], ["?room=a%40b", null], ["?room=a..b", null], ["?room=%zz", null], ["?room=__proto__", null], ["?room=ka%E2%80%AEspa", null], [`?room=${"a".repeat(37)}`, null]]) {
  assert.equal(context.roomFromLaunchSearch(search), room, search);
}

// signed out: kept, through the reload a sign-in ends in, then opened once
location.hash = "#broadcast/kaspa";
context.routeLaunchRoomLink();
assert.deepEqual(replaced, ["/"]);
assert.equal(opened.length, 0);
assert.equal(store.size, 1);
context.routeLaunchRoomLink(); // the page after the reload: no fragment any more
assert.equal(opened.length, 0);
context.engine.address = "kaspa:me"; context.loggedOutScreen.hidden = true;
timers.at(-1)();
assert.equal(opened.length, 0, "the app isn't on screen yet");
context.mainAppShell.hidden = false;
timers.at(-1)();
assert.equal(opened.length, 0, "locked");
context.locked = false;
timers.at(-1)();
assert.equal(opened.length, 0, "the Setup Guide is still to finish");
context.onboarding = false; context.setupGuideModal.hidden = true;
timers.at(-1)();
assert.equal(JSON.stringify(opened), '[{"kind":"broadcast","channel":"kaspa"}]');
assert.equal(store.size, 0);
context.routeLaunchRoomLink();
assert.equal(opened.length, 1, "never twice");
// one left from long ago is dropped, a bad one never kept
store.set("kachat-pending-room-link-v1", JSON.stringify({ channel: "kaspa", at: Date.now() - 31 * 60_000 }));
context.routeLaunchRoomLink();
assert.equal(opened.length, 1); assert.equal(store.size, 0);
location.hash = "#broadcast/a%2Fb";
context.routeLaunchRoomLink();
assert.equal(opened.length, 1); assert.equal(location.hash, "");

// ?room= the same way, leaving the rest of the address alone; a bad name goes silently
location.search = "?a=1&room=kaspa"; location.hash = "#keep";
context.routeLaunchRoomLink();
assert.equal(replaced.at(-1), "/?a=1#keep");
assert.equal(opened.length, 2); assert.equal(opened[1].channel, "kaspa");
context.routeLaunchRoomLink();
assert.equal(opened.length, 2, "a reload doesn't open it again");
location.search = "?room=a%2Fb"; location.hash = "";
context.routeLaunchRoomLink();
assert.equal(replaced.at(-1), "/"); assert.equal(opened.length, 2); assert.equal(store.size, 0);

// started after the rooms module, and for a link pasted into an open Desktop
assert.ok(app.indexOf("try { routeLaunchRoomLink(); }") > app.indexOf("initBroadcasts({"));
assert.match(app, /addEventListener\("hashchange", \(\) => \{ if \(\/\^#broadcast\\\/\/i\.test\(location\.hash\)\) routeLaunchRoomLink\(\); \}\);/);
// a link in a message opens in the app: capture phase, since the link stops its own click
const handler = app.slice(app.indexOf('event.target.closest?.("a.message-link[href]'));
assert.match(handler.slice(0, 600), /openKaChatInternalLink\(link\);\n\}, true\);/);
assert.match(kaposts, /deps\.isKaChatLink\?\.\(href\) \? "Opens in K\." : "Opens in your browser\."/);

console.log("room links: all passed");
