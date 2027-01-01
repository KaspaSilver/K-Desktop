// Owner, 2026-12-29: K opens faster and doesn't hitch. What the launch reads is read once, a save waits for a quiet moment,
// and a tab change measures the page once.
//
//   node tools/test-smooth-start.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { withoutFailedTwins } from "../ui/leftover-sends.js";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const fn = (name) => { const i = app.search(new RegExp(`^function ${name}\\(`, "m")); assert.ok(i >= 0, name); return app.slice(i, app.indexOf("\n}\n", i) + 2); };

function chatsBox({ chats = 40 } = {}) {
  const message = (id, extra = {}) => ({ id, text: `m ${id}`, createdAt: 1, status: "confirmed", confirmations: 1, ...extra });
  const stored = { contacts: [], conversations: Array.from({ length: chats }, (_, i) => ({ id: `c${i}`, contactId: `p${i}`, messages: [message(`a${i}`)] })) };
  stored.contacts = stored.conversations.map((c) => ({ id: c.contactId, address: `kaspa:${c.contactId}` }));
  const history = Object.fromEntries(stored.conversations.map((c) => [c.id, [...c.messages, message(`h-${c.id}`)]]));
  const backup = { conversations: [...stored.conversations.map((c) => ({ id: c.id, messages: [message(`b-${c.id}`), message("gone")] })), { id: "c0", messages: [message("second")] }] };
  stored.conversations[1].hiddenMessageKeys = ["gone"];
  const kv = { s: JSON.stringify(stored), h: JSON.stringify(history), b: JSON.stringify(backup) };
  let parses = 0;
  const box = {
    STORAGE_KEY: "s", MESSAGE_HISTORY_KEY: "h", STATE_BACKUP_KEY: "b", IS_TESTNET: false, LEGACY_STORAGE_KEYS: [], builtState: null, state: null, kv,
    accountScopedKey: (key, address = "") => key + (address === "other" ? ":other" : ""), chatStorageGetSync: (key) => kv[key] ?? null,
    normalizeContact: (c) => c, normalizeConversation: (c) => ({ ...c }), normalizeMessage: (m) => ({ ...m }), isOnActiveNetwork: () => true,
    withoutFailedTwins, isTextMessage: () => true,
    repairInflatedReactionRecency: (x) => x, loadDeletedContactAddresses: () => new Set(["kaspa:p3"]), Map, Set, Object, Array, String, Number, Math,
    JSON: { stringify: JSON.stringify, parse: (text) => { parses += 1; return JSON.parse(text); } },
  };
  vm.createContext(box);
  vm.runInContext(["loadStoredState", "loadStoredMessageHistory", "storedMessageCopies", "mergeStoredMessageHistory", "hydrateConversationMessages", "buildFullyRestoredState", "chatStateSources", "builtStateStands"].map(fn).join("\n"), box);
  return { box, kv, parses: () => parses };
}

test("opening an account reads each stored copy once, however many chats there are", () => {
  const { box, parses } = chatsBox();
  const built = box.buildFullyRestoredState();
  assert.equal(parses(), 3);
  assert.equal(built.conversations.length, 39, "a deleted contact's chat stays gone");
  const ids = (i) => Array.from(built.conversations.find((c) => c.id === `c${i}`).messages, (m) => m.id).sort();
  assert.deepEqual(ids(0), ["a0", "b-c0", "gone", "h-c0"], "all three copies, and the first backup entry with an id");
  assert.deepEqual(ids(1), ["a1", "b-c1", "h-c1"], "what was deleted stays deleted");
});

test("a broken copy is left out, and one chat on its own still reads the copies", () => {
  const { box, kv } = chatsBox({ chats: 5 });
  kv.b = "{broken"; kv.h = "[";
  assert.deepEqual(Array.from(box.buildFullyRestoredState().conversations, (c) => c.messages.length), [1, 1, 1, 1]);
  const fresh = chatsBox({ chats: 5 });
  const chat = { id: "c2", messages: [] };
  assert.equal(fresh.box.hydrateConversationMessages(chat).messages.length, 4);
  assert.equal(fresh.box.hydrateConversationMessages(chat), chat, "once per session");
});

test("the launch keeps its own build only for the same account, the same stored text and the same state", () => {
  const { box, kv } = chatsBox({ chats: 5 });
  box.state = box.buildFullyRestoredState();
  assert.equal(box.builtStateStands(), true);
  assert.equal(box.builtStateStands("other"), false);
  const text = kv.s; kv.s += " "; assert.equal(box.builtStateStands(), false); kv.s = text;
  const state = box.state; box.state = { conversations: [{}] }; assert.equal(box.builtStateStands(), false); box.state = state;
  box.state.conversations.length = 0; assert.equal(box.builtStateStands(), false, "an empty build is made again");
  assert.match(fn("activateWalletDataScope"), /if \(!\(atLaunch && builtStateStands\(clean\)\)\) state = buildFullyRestoredState\(\);\n\s*builtState = null;/);
  assert.match(fn("preScopeWalletData"), /activateWalletDataScope\(address, \{ atLaunch: true \}\)/);
  assert.equal((app.match(/atLaunch: true/g) || []).length, 1);
  assert.match(app, /if \(!engine\.address\) reloadStateFromBrowserStorage\(\);\n\s*reconcileEstablishedRelationships\(\);/);
});

function saveBox() {
  const timers = new Map(); let id = 0;
  const box = { now: 100_000, saves: [], kv: { "s:me": "old" }, me: "me", hidden: false, quietSince: 0 };
  Object.assign(box, {
    STORAGE_KEY: "s", stateWritesPausedForOtherTab: false, state: { chats: 1 }, JSON, Math,
    Date: { now: () => box.now }, document: { get hidden() { return box.hidden; } },
    window: { setTimeout: (f, ms) => { timers.set(++id, { f, at: box.now + ms }); return id; }, clearTimeout: (t) => timers.delete(t) },
    accountScopedKey: (key) => `${key}:${box.me}`, chatStorageGetSync: (key) => box.kv[key] ?? null, chatStorageSetSync: (key, value) => { box.kv[key] = value; },
    persistState: () => { box.dropWaitingSave(); box.saves.push(box.now); },
  });
  vm.createContext(box);
  vm.runInContext(`let persistStateTimer = null, persistStateAskedAt = 0, persistStateKey = "", lastUserInputAt = 0; const QUIET_MS = 1000, PERSIST_WAIT_MAX_MS = 6000;
    function input() { lastUserInputAt = Date.now(); }
    ${["userIsQuiet", "dropWaitingSave", "schedulePersistState", "saveWaitingState", "armPersistState"].map(fn).join("\n")}`, box);
  box.run = (ms, each = () => {}) => { const end = box.now + ms; while (box.now < end) { box.now += 50; each(); for (const [key, t] of [...timers]) if (t.at <= box.now) { timers.delete(key); t.f(); } } };
  return box;
}

test("a save waits for a quiet moment, and never more than six seconds", () => {
  const quiet = saveBox(); quiet.schedulePersistState(); quiet.run(1000);
  assert.deepEqual(quiet.saves, [100_800]);
  const typing = saveBox(); typing.schedulePersistState(); typing.run(3000, () => typing.input());
  assert.deepEqual(typing.saves, []);
  typing.run(1500); assert.equal(typing.saves.length, 1, "the first quiet second");
  const nonstop = saveBox(); nonstop.schedulePersistState(); nonstop.run(20_000, () => { nonstop.input(); if (!nonstop.saves.length) nonstop.schedulePersistState(); });
  assert.equal(nonstop.saves.length, 1);
  assert.ok(nonstop.saves[0] <= 106_100, "asked again and again, it still goes");
});

test("a waiting save belongs to its account: written there on a switch, never over another, never after a delete", () => {
  const box = saveBox(); box.schedulePersistState(); box.me = "you";
  box.saveWaitingState();
  assert.equal(box.kv["s:me"], '{"chats":1}'); assert.equal(box.kv["s:you"], undefined);
  box.run(8000); assert.deepEqual(box.saves, []);
  const gone = saveBox(); gone.schedulePersistState(); delete gone.kv["s:me"]; gone.me = ""; gone.saveWaitingState();
  assert.deepEqual(Object.keys(gone.kv), []);
  const late = saveBox(); late.schedulePersistState(); late.me = "you"; late.run(8000);
  assert.deepEqual(late.saves, []);
  assert.match(fn("persistStateWrites"), /dropWaitingSave\(\);[^\n]*\n\s*const serialized/);
  assert.match(fn("activateWalletDataScope"), /^function[^\n]*\n\s*try \{ saveWaitingState\(\); \}/);
});

test("the recovery copies wait for a quiet moment too, but a deletion writes them at once", () => {
  const box = { STATE_BACKUP_MIN_INTERVAL_MS: 60_000, quiet: false, userIsQuiet: () => box.quiet };
  vm.createContext(box);
  vm.runInContext(`let lastStateBackupWriteAt = 0; function at(v) { lastStateBackupWriteAt = v; }\n${fn("recoveryCopiesMayGo")}`, box);
  assert.equal(box.recoveryCopiesMayGo(1000), true, "0: a deletion asked");
  box.at(1000); assert.equal(box.recoveryCopiesMayGo(62_000), false); assert.equal(box.recoveryCopiesMayGo(181_000), true);
  box.quiet = true; assert.equal(box.recoveryCopiesMayGo(62_000), true);
  assert.match(fn("persistStateWrites"), /recoveryCopiesMayGo\(now\) && now - lastStateBackupWriteAt >= STATE_BACKUP_MIN_INTERVAL_MS/);
});

test("deleting messages, deleting a chat and blocking take it out of the recovery copies with the same save", () => {
  for (const name of ["deleteSelectedMessages", "deleteConversationsByIds"]) assert.match(fn(name), /lastStateBackupWriteAt = 0;[^\n]*\n\s*persistState\(\);/, name);
  assert.equal((app.match(/lastStateBackupWriteAt = 0;[^\n]*\n\s*persistState\(\);/g) || []).length, 5, "with Clear Chat, message retention and Block");
});

test("opening a chat saves only when something changed", () => {
  const open = fn("openConversation");
  assert.match(open, /const wasUnread = Number\(conversationEntry\.unreadCount \|\| 0\) > 0;\n\s*markConversationRead\(conversationEntry\);/);
  assert.match(open, /if \(wasUnread \|\| promoted\) schedulePersistState\(\);/);
  assert.equal((open.match(/schedulePersistState\(\)/g) || []).length, 1);
});

test("a tab change measures the dock once, and connecting paints its dot once a frame", () => {
  const tab = fn("setActiveAppTab");
  assert.match(tab, /settleDock\(\);/);
  assert.doesNotMatch(tab, /placeDockPill|publishDockHeight/);
  assert.match(fn("settleDock"), /requestAnimationFrame/);
  assert.match(fn("publishDockHeight"), /height !== publishedDockHeight/);
  assert.match(fn("scheduleHealthPaint"), /if \(healthPaintQueued\) return;[\s\S]*requestAnimationFrame/);
  assert.doesNotMatch(fn("updateGlobalHealthIndicator"), /paintConnectionDots\(\)|renderSettingsHeader\(\)/);
});

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
