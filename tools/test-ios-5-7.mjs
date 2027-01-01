// K 5.7 on Desktop (K 6a7f2fe9 .. 2d31512f): Chat Only, failed edits kept, payments the network hasn't accepted, sounds counted
// from their own bytes, Contacts' Select, looking past a scan's floor, Posts' way back, threads that stay editable.
//   node tools/test-ios-5-7.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createOutgoingEdits, settlesEdit } from "../engine/outgoing-edits.js";
import { countedSeconds } from "../engine/received-audio.js";
import { CHAT_ONLY_DOCK, accountKindOf, accountKindTitle, landingTab, notOnThisAccountText, setAccountKind, tabOnKind } from "../ui/account-kind.js";
import { pastTheFloor } from "../ui/spending-discovery.js";
import { catchUpLook } from "../ui/address-activity.js";
import { configureAddressBook, addressBookEntries, removeAddressBookEntries, saveAddressBookEntry, forgetAddressBookCache } from "../ui/address-book-store.js";
import { KachatNamesRegistry } from "../engine/kachat-names/registry.js";

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
globalThis.localStorage = memory();
const { checkIncomingRestPayment, waitingPaymentTxids, heldPaymentTxids, releaseHeldPayment, isNotAcceptedByNetwork } = await import("../engine/sync.js");

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), posts = read("ui/kaposts.js");
const fnSource = (src, name) => { const at = src.search(new RegExp(`\\n(async )?function ${name}\\(`)); assert.ok(at > 0, name); return src.slice(at + 1, src.indexOf("\n}\n", at) + 2); };
let passed = 0, failed = 0;
const test = async (name, run) => { try { await run(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); } };

await test("account kinds: three, one at a time, kept per account; what each opens", () => {
  const storage = memory(), me = "kaspa:qme";
  assert.equal(accountKindOf(me, { storage }), "social");
  setAccountKind(me, "chatOnly", { storage });
  assert.equal(accountKindOf(me, { storage }), "chatOnly");
  setAccountKind(me, "walletOnly", { storage });
  assert.equal(accountKindOf(me, { storage }), "walletOnly");
  setAccountKind(me, "social", { storage });
  assert.equal(accountKindOf(me, { storage }), "social");
  assert.deepEqual(["social", "chatOnly", "walletOnly"].map(accountKindTitle), ["All Features", "Chat Only", "Wallet Only"]);
  assert.equal(landingTab("chatOnly"), "chats");
  assert.ok(CHAT_ONLY_DOCK.includes("chats") && !CHAT_ONLY_DOCK.includes("wallet"));
  for (const tab of ["wallet", "kaposts", "chess", "apps", "portfolio", "swaps"]) assert.equal(tabOnKind("chatOnly", tab), null, tab);
  for (const tab of ["chats", "address-book", "settings", "profile", "kachat-names"]) assert.equal(tabOnKind("chatOnly", tab), tab, tab);
  assert.equal(notOnThisAccountText("chatOnly"), "This account is chat only, so it can't open that.");
});

await test("an edit that never left goes back to what was read before, its text kept for Retry", () => {
  const edits = createOutgoingEdits({ startedAt: 1000 });
  edits.begin("a", 1, null);
  assert.ok(edits.isSending("a"));
  assert.deepEqual(edits.neverLeft("a", "new words", 1), { goesBack: true, to: null });
  assert.equal(edits.failedText("a"), "new words");
  // trying again clears it
  edits.begin("a", 2, null); assert.equal(edits.failedText("a"), null);
  edits.went("a", { text: "new words", at: 2 }, 2); assert.equal(edits.isSending("a"), false);
  // two on their way: the older one failing touches nothing, the newer one goes back past the older if that went
  edits.begin("b", 1, { text: "first", at: 0 }); edits.begin("b", 2, { text: "second", at: 1 });
  assert.equal(edits.neverLeft("b", "second", 1).goesBack, false);
  assert.deepEqual(edits.neverLeft("b", "third", 2), { goesBack: true, to: { text: "first", at: 0 } });
  edits.begin("c", 1, null); edits.begin("c", 2, { text: "second", at: 1 });
  edits.went("c", { text: "second", at: 1 }, 1);
  assert.deepEqual(edits.neverLeft("c", "third", 2).to, { text: "second", at: 1 });
  // one cut off by K closing may have gone; one an older build left as failed never did
  assert.equal(edits.asRead("d", { text: "x", at: 5, status: "pending" }).status, "unconfirmed");
  assert.equal(edits.asRead("d", { text: "x", at: 5, status: "failed" }), null);
  assert.ok(settlesEdit({ text: "x", status: "unconfirmed" }, "x"));
  assert.ok(!settlesEdit({ text: "x" }, "x") && !settlesEdit({ text: "x", status: "pending" }, "y"));
});

await test("a payment the network hasn't accepted isn't filed: read again for a day, or settled by our own node", async () => {
  const me = "kaspa:qme", txid = "ab".repeat(32);
  const tx = { transaction_id: txid, is_accepted: false, inputs: [{}], outputs: [] };
  assert.ok(isNotAcceptedByNetwork(tx) && !isNotAcceptedByNetwork({ is_accepted: true }) && !isNotAcceptedByNetwork({}), "a server that doesn't say is believed");
  const look = (over = {}) => checkIncomingRestPayment(tx, { walletAddress: me, amountSompi: 5n, blockTime: Date.now(), lookupIndexerSender: async () => null, ...over });
  const first = await look();
  assert.deepEqual([first.action, first.reason], ["hold", "not-accepted"]);
  assert.deepEqual(waitingPaymentTxids(me), [txid]);
  assert.deepEqual(heldPaymentTxids(me), [], "apart from the ones waiting on a signature");
  const old = await look({ blockTime: Date.now() - 2 * 86_400_000 });
  assert.deepEqual([old.action, old.reason], ["drop", "not-accepted"]);
  assert.deepEqual(waitingPaymentTxids(me), []);
  // our node already lists its coin: it goes on to the usual check
  assert.notEqual((await look({ confirmUnspentPayment: async () => true })).reason, "not-accepted");
  releaseHeldPayment(me, txid);
});

await test("a received sound's length is counted from its own bytes", () => {
  // 2 s of 16-bit mono at 8 kHz
  const data = 32_000, wav = new Uint8Array(44 + data), view = new DataView(wav.buffer);
  const put = (at, text) => [...text].forEach((c, i) => { wav[at + i] = c.charCodeAt(0); });
  put(0, "RIFF"); view.setUint32(4, 36 + data, true); put(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 16_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, "data"); view.setUint32(40, data, true);
  const seconds = countedSeconds(wav);
  assert.ok(seconds >= 2 && seconds < 2.1, `${seconds}`);
  assert.equal(countedSeconds(new Uint8Array(100)), null);
  assert.match(app, /const turn = waveformTurn\.then\(\(\) => decodeWaveformNow\(src\)\);/, "one at a time");
});

await test("Contacts' Select deletes several at once, in one save", () => {
  const local = memory(), wallet = "kaspa:qzwalletaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const who = ["alice", "bob00", "carol"].map((n) => `kaspa:qp${n}${"0".repeat(54)}`);
  configureAddressBook({ storage: local, photoStorage: { get: () => null, set() {}, remove() {} }, scopedKey: (base, w) => `t:${w}:${base}`, wallet: () => wallet, isValidAddress: () => true, now: () => 1_800_000_000_000 });
  forgetAddressBookCache();
  for (const [i, address] of who.entries()) saveAddressBookEntry({ address, name: `N${i}` });
  assert.equal(addressBookEntries().length, 3);
  assert.equal(removeAddressBookEntries([who[0], who[1], who[0], "kaspa:qnobody"]), 2);
  assert.deepEqual(addressBookEntries().map((e) => e.name), ["N2"]);
});

await test("a scan whose last addresses are used looks on past its floor, and says when it stopped early", async () => {
  let last = 0; const looked = [];
  const run = (usedTo, { failAt = null, max = 500 } = {}) => { last = 100; looked.length = 0; return pastTheFloor({ end: 100, max, step: 100, endsUsed: () => last <= usedTo, look: async (from, to) => { looked.push([from, to]); if (from === failAt) throw new Error("no answer"); last = to; return true; } }); };
  assert.deepEqual(await run(0), { end: 100, stoppedEarly: false }); assert.deepEqual(looked, []);
  assert.deepEqual(await run(250), { end: 300, stoppedEarly: false });
  assert.deepEqual(await run(250, { failAt: 200 }), { end: 200, stoppedEarly: true });
  assert.deepEqual(await run(10_000), { end: 500, stoppedEarly: true });
});

await test("a block time more than a day ahead never becomes an address's floor", () => {
  const now = 1_800_000_000_000, tx = (id, at) => ({ transaction_id: id, block_time: at, inputs: [], outputs: [] });
  const far = now + 30 * 86_400_000;
  const look = catchUpLook([tx("a", now - 1000), tx("b", far)], now - 10_000, { now });
  assert.ok(!JSON.stringify(look, (k, v) => (typeof v === "bigint" ? String(v) : v)).includes(String(far)), "the far one is left out");
});

await test("Edit Profile is told whether the profile on chain could be read", async () => {
  const address = "kaspa:qqkqkzjvr7zwxxmjxjkmxxdwju9kjs6e9u82uh59z07vgaks6gg62v8707g73";
  const make = (sync, base = "https://x") => Object.assign(Object.create(KachatNamesRegistry.prototype), { indexerBase: () => base, _ownProfileSyncs: new Map(), _profileMisses: new Map([[address, 1]]), _profilesUnavailableUntil: 9e15, _syncOwnProfile: sync });
  assert.equal(await make(async () => {}).readOwnProfile(address), true);
  assert.equal(await make(async () => { throw new Error("HTTP 503"); }).readOwnProfile(address), false);
  assert.equal(await make(async () => { throw new Error("profile not found"); }).readOwnProfile(address), true);
  assert.equal(await make(async () => { throw new Error("x"); }, null).readOwnProfile(address), true, "no indexer to ask");
});

await test("Posts: Back goes one step at a time through a post, its poster and a post of theirs", () => {
  const run = new Function(`let activePanel = null, panelOverThread = false; const threadStack = [];
    ${["beginPanel", "openPanels", "panelOnTop", "settlePanelsOverThread"].map((n) => fnSource(posts, n)).join("\n")}
    return { open(name) { activePanel = beginPanel({ name }); }, post(id) { threadStack.push(id); panelOverThread = false; }, back() { threadStack.pop(); settlePanelsOverThread(); },
      shown: () => (panelOnTop() ? activePanel.name : threadStack.at(-1) || "feed"), panels: () => openPanels().map((p) => p.name) };`)();
  run.post("post 1"); run.open("her profile"); assert.equal(run.shown(), "her profile");
  run.post("her post"); assert.equal(run.shown(), "her post");
  run.open("his profile"); run.post("his post"); assert.equal(run.shown(), "his post");
  assert.deepEqual(run.panels(), ["his profile", "her profile"]);
  run.back(); assert.equal(run.shown(), "his profile");
});

await test("a thread being written: a part clicked comes back into the editor, the rest keep their order", () => {
  const box = new Function(`let composerThreadSegments = ["one", "two", "three"], composerEditorIndex = null; const composerInput = { value: "four", dispatchEvent() {}, focus() {}, setSelectionRange() {} };
    const Event = class {}; const renderComposerExtras = () => {}, focusComposerAtEnd = () => {}, renderComposerSegments = () => {}, syncComposer = () => {}, updateComposer = () => {};
    ${posts.match(/\nfunction composerEditorSlot\(\) \{.*\}\n/)[0]}
    ${["allComposerSegments", "bringBackThreadSegment"].map((n) => fnSource(posts, n)).join("\n")}
    return { back: bringBackThreadSegment, all: () => allComposerSegments(), text: () => composerInput.value, type(t) { composerInput.value = t; } };`)();
  assert.deepEqual(box.all(), ["one", "two", "three", "four"]);
  box.back(1); assert.equal(box.text(), "two"); assert.deepEqual(box.all(), ["one", "two", "three", "four"]);
  box.type("TWO"); box.back(0); assert.equal(box.text(), "one"); assert.deepEqual(box.all(), ["one", "TWO", "three", "four"]);
  box.back(2); assert.equal(box.text(), "four"); assert.deepEqual(box.all(), ["one", "TWO", "three", "four"]);
});

await test("what couldn't be posted or edited is in Drafts, and an old post's edit says its two hours are over", () => {
  assert.match(posts, /A post can be edited for two hours, and they're over for this one\. Your text is in Drafts\./);
  assert.match(fnSource(posts, "scheduleForLater"), /saveRescuedScheduledDraft\(text, owner\.account\)/);
  assert.match(app, /const APP_VERSION = "5\.7/);
});

await test("the funding banner never covers a chat's first message", () => {
  assert.match(read("ui/styles.css"), /padding-top: calc\(var\(--chat-header-h\) \+ var\(--chat-funding-banner-h\) \+ 18px\) !important;/);
});

console.log(`ios 5.7: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
