// K 5d9bb760 (AUDIT_2026-12-01.md), the parts K Desktop shares:
// - M6: User Info from a room's View Profile (a group member, a profile link) stores no contact until
//   a changed name or notification setting is saved, a refused add (one of your own accounts) says
//   so, and a contact only looked up stays a stranger: their first message is a Message Request,
//   under Who Can Message.
// - M9: .kachat reminders 3 days and 1 day before expiry.
// - M10: Username Fees from the chain copy: untrimmed per-day totals (RegistryState.feeDays), "–"
//   for what it can't tell, and the chain copy when the indexer has no fee totals.
// - L14 / L15: the Explorer's key tag says Couldn't Check when an input is unresolved, and the walk
//   is remembered per address.
// Run: node tools/test-ios-5d9bb760-audit.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { KachatNamesRegistry } from "../engine/kachat-names/registry.js";
import { RegistryState, Event } from "../engine/kachat-names/registry-state.js";
import { wantedReminders } from "../engine/kachat-names/reminders.js";
import { keyExposure, hasUnresolvedInput, KEY_EXPOSURE_HIDDEN_KEPT_MS } from "../engine/explorer.js";
import { quantumRedeemScript, quantumAddressForRedeem } from "../engine/quantum.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const market = read("ui/kachat-market.js");
let failed = 0;
async function test(name, fn) { try { await fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); } }
function fnSource(src, name) {
  const start = src.search(new RegExp(`(export )?(async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0; let i = src.indexOf(") {", start) + 2;
  for (; i < src.length; i += 1) { if (src[i] === "{") depth += 1; else if (src[i] === "}") { depth -= 1; if (depth === 0) break; } }
  return src.slice(start, i + 1).replace(/^export /, "");
}

const KAS = 100_000_000n;
const DAY = 86_400_000n;
const NOW = 2_000_000_000_000n;
// register 100/50/20/10/5 KAS by length 1..5+, renew 10/5/2/1/0.5 KAS
const params = {
  maxYears: 10n,
  registerPrices: [100n * KAS, 50n * KAS, 20n * KAS, 10n * KAS, 5n * KAS],
  renewPrices: [10n * KAS, 5n * KAS, 2n * KAS, 1n * KAS, KAS / 2n],
};
const ev = (txId, op, name, daysAgo, years = 1) => new Event({ txId, op, name, at: NOW - BigInt(daysAgo) * DAY, years: BigInt(years) });

// MARK: M10

await test("M10: day totals, each event once, only priced operations", () => {
  const events = [ev("a", "register", "alice", 1), ev("a", "register", "alice", 1), ev("b", "renew", "bob", 1, 2), ev("c", "list", "carol", 1), ev("d", "register", "ab", 40)];
  const days = RegistryState.dayTotals(events, params);
  assert.equal(days.size, 2);
  assert.equal(days.get(Number((NOW - DAY) / DAY)), 5n * KAS + 4n * KAS);
  assert.equal(days.get(Number((NOW - 40n * DAY) / DAY)), 50n * KAS);
  assert.equal(RegistryState.pricePaid(ev("x", "import", "alice", 1), params), null);
  assert.equal(RegistryState.pricePaid(ev("x", "extend", "ab", 1, 3), params), 15n * KAS);
});

function state({ events, feeDays = null, reachedTip = true }) {
  return new RegistryState({ network: undefined, registryCovenantId: "00", events, feeDays, reachedTip, verifiedAt: NOW });
}

await test("M10: exact from the events while never trimmed or reaching back past the window", () => {
  const events = [ev("a", "register", "alice", 1), ev("b", "register", "ab", 20), ev("c", "register", "abc", 60)];
  const st = state({ events });
  assert.equal(st.pricesPaid(NOW - 7n * DAY, params), 5n * KAS);
  assert.equal(st.pricesPaid(null, params), 75n * KAS);
  // trimmed (full list), but its oldest event is older than the window: still exact
  const full = Array.from({ length: RegistryState.eventsKeep }, (_, i) => ev(`f${i}`, "list", "x", 10));
  const st2 = state({ events: [ev("old", "register", "abc", 9), ...full.slice(1)] });
  assert.equal(st2.pricesPaid(NOW - 7n * DAY, params), 0n);
});

await test("M10: trimmed events fall back to the day totals, or null (\"–\") without them", () => {
  const full = Array.from({ length: RegistryState.eventsKeep }, (_, i) => ev(`f${i}`, "list", "x", 1));
  const feeDays = new Map([[Number((NOW - DAY) / DAY), 5n * KAS], [Number((NOW - 20n * DAY) / DAY), 50n * KAS], [Number((NOW - 400n * DAY) / DAY), 20n * KAS]]);
  const st = state({ events: full, feeDays });
  assert.equal(st.pricesPaid(NOW - 7n * DAY, params), 5n * KAS);
  assert.equal(st.pricesPaid(NOW - 30n * DAY, params), 55n * KAS);
  assert.equal(st.pricesPaid(null, params), 75n * KAS);
  assert.equal(state({ events: full }).pricesPaid(null, params), null);
});

await test("M10: day totals ride the cache JSON; an older cache reads as none (filled while untrimmed)", () => {
  const st = state({ events: [], feeDays: new Map([[3, 7n], [1, 9n]]) });
  const json = st.toJSON();
  assert.deepEqual(json.feeDays, { 1: "9", 3: "7" });
  assert.deepEqual([...RegistryState.fromJSON(JSON.stringify(json)).feeDays], [[1, 9n], [3, 7n]]);
  delete json.feeDays;
  assert.equal(RegistryState.fromJSON(json).feeDays, null);
  assert.ok(RegistryState.atGenesis.toString().includes("feeDays: new Map()"), "a walk from genesis starts them empty");
  const src = read("engine/kachat-names/registry-state.js");
  assert.match(src, /if \(this\.feeDays == null && this\.events\.length < RegistryState\.eventsKeep\) \{\n\s*this\.feeDays = RegistryState\.dayTotals\(this\.events, m\.params\);/);
  assert.match(src, /for \(const \[day, paid\] of RegistryState\.dayTotals\(events, m\.params\)\) this\.feeDays\.set\(day, \(this\.feeDays\.get\(day\) \?\? 0n\) \+ paid\);\n\s*\}\n\s*this\.events\.push\(\.\.\.events\);/);
});

function registry(answers) {
  const reg = new KachatNamesRegistry({
    isEnabled: () => true, indexerBase: () => "https://i.example", restBase: () => "https://r.example",
    fetch: async () => { throw new TypeError("network"); }, sleep: async () => {}, log: () => {},
    nowMs: () => Number(NOW), standbyWalk: false,
  });
  reg._nowMs = () => NOW;
  reg.prepare = async () => ({ params });
  reg.source = { kind: "indexer", base: "https://i.example" };
  reg._get = async (base, path) => answers(path);
  reg._cacheNetwork = undefined;
  return reg;
}

await test("M10: an indexer with no fee totals (or none at all) falls back to the chain copy read to the tip", async () => {
  const full = Array.from({ length: RegistryState.eventsKeep }, (_, i) => ev(`f${i}`, "list", "x", 1));
  const feeDays = new Map([[Number((NOW - DAY) / DAY), 5n * KAS], [Number((NOW - 400n * DAY) / DAY), 20n * KAS]]);
  const reg = registry(() => ({ activity: {} }));
  reg.chainState = state({ events: full, feeDays });
  assert.deepEqual(await reg.feeStats(), { last24h: 0n, last7d: 5n * KAS, last30d: 5n * KAS, total: 25n * KAS });
  const down = registry(() => { throw new Error("the names indexer answered 500"); });
  down.chainState = state({ events: full });
  assert.deepEqual(await down.feeStats(), { last24h: 0n, last7d: null, last30d: null, total: null });
  const notYet = registry(() => ({}));
  notYet.chainState = state({ events: [], reachedTip: false });
  await assert.rejects(notYet.feeStats(), /no fee totals and the chain copy isn't read yet/);
});

await test("M10: the screen shows \"–\" (and no fiat) for what the source can't tell", () => {
  assert.match(market, /function feeKasOrDash\(sompi\) \{ return sompi == null \? "\\u2013" : feeKasText\(sompi\); \}/);
  assert.match(market, /function feeFiatText\(sompi\) \{\n\s*if \(sompi == null\) return "";/);
  assert.match(market, /<strong class="kmkt-fees-kas">\$\{esc\(feeKasOrDash\(sompi\)\)\}<\/strong>/);
  assert.match(market, /<strong class="kmkt-fees-kas">\$\{esc\(feeKasOrDash\(s\.total\)\)\}<\/strong>/);
});

// MARK: M9

await test("M9: 3 days and 1 day before expiry, never before renewal opens", () => {
  const E = 1_900_000_000_000;
  const day = 86_400_000;
  const name = { name: "alice", expiresAt: BigInt(E) };
  const ctx = { dayString: (ms) => `D${ms}`, wallet: "kaspa:qx", network: "mainnet" };
  const kinds = (list) => list.map((w) => w.id.split("-").pop()).join(",");
  const mainnet = { graceMs: BigInt(30 * day), renewWindowMs: BigInt(30 * day) };
  const list = wantedReminders([name], mainnet, ctx);
  assert.equal(kinds(list), "renew,3days,1day,grace,graceweek,lastcall");
  const three = list.find((r) => r.id.endsWith("-3days"));
  const one = list.find((r) => r.id.endsWith("-1day"));
  assert.equal(three.at, E - 3 * day);
  assert.equal(three.title, "alice.kachat expires in 3 days");
  assert.equal(one.at, E - day);
  assert.equal(one.title, "alice.kachat expires tomorrow");
  assert.equal(one.body, `Renewal is open: renew it before D${E} to keep it.`);
  // push covers the chatting address's names: the indexer sends these itself
  assert.equal(kinds(wantedReminders([name], mainnet, { ...ctx, pushCovered: () => true })), "graceweek,lastcall");
  // testnet's two-hour window: both land on renewal opening, where the renew reminder rings
  assert.equal(kinds(wantedReminders([name], { graceMs: BigInt(6 * 3_600_000), renewWindowMs: BigInt(7_200_000) }, ctx)), "renew,grace,lastcall");
});

// MARK: L14 / L15

const quantum = quantumAddressForRedeem(quantumRedeemScript(new Uint8Array(32).fill(7)), "kaspa");
const other = quantumAddressForRedeem(quantumRedeemScript(new Uint8Array(32).fill(9)), "kaspa");
const tx = (id, { from = [], to = [] } = {}) => ({
  id,
  inputs: from.map((address, index) => ({ index, address, amount: 1 })),
  outputs: to.map((address, index) => ({ index, address, amount: 1 })),
});

await test("L14: an unresolved input anywhere is Couldn't Check, never Quantum Resistant", async () => {
  assert.equal(hasUnresolvedInput([tx("a", { from: [""], to: [quantum] })]), true);
  assert.equal(hasUnresolvedInput([tx("a", { from: [other], to: [quantum] })]), false);
  const memory = new Map();
  assert.equal(await keyExposure({ address: quantum, loaded: [tx("a", { from: [""], to: [quantum] })], memory, fetchPage: () => assert.fail("one page") }), "unknown");
  assert.equal(await keyExposure({
    address: quantum, loaded: [tx("a", { to: [quantum] })], nextPageBefore: 5, memory,
    fetchPage: async () => ({ transactions: [tx("b", { from: [""], to: [other] })], next: null }),
  }), "unknown");
  // but a spend found is a spend, unresolved inputs or not
  assert.equal(await keyExposure({ address: quantum, loaded: [tx("a", { from: ["", quantum], to: [other] })], memory: new Map(), fetchPage: () => assert.fail("answered") }), "exposedBySpend");
  assert.equal(memory.size, 0, "Couldn't Check isn't remembered");
});

await test("L15: the walk is remembered per address - a spend for good, never spent for 10 minutes", async () => {
  const memory = new Map();
  let clock = 1_000_000;
  const now = () => clock;
  let reads = 0;
  const fetchPage = async () => { reads += 1; return { transactions: [tx("r", { to: [quantum] })], next: null }; };
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 9, fetchPage, memory, now }), "hidden");
  assert.equal(reads, 1);
  clock += KEY_EXPOSURE_HIDDEN_KEPT_MS - 1;
  assert.equal(await keyExposure({ address: quantum.toUpperCase(), nextPageBefore: 9, fetchPage, memory, now }), "hidden");
  assert.equal(reads, 1, "back on the page: no walk");
  // the newest page is still checked
  assert.equal(await keyExposure({ address: quantum, loaded: [tx("s", { from: [quantum], to: [other] })], fetchPage, memory, now }), "exposedBySpend");
  clock += 10 * KEY_EXPOSURE_HIDDEN_KEPT_MS;
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 9, fetchPage, memory, now }), "exposedBySpend");
  assert.equal(reads, 1, "a spend is kept for good");
  // never spent: walked again after 10 minutes
  const memory2 = new Map();
  await keyExposure({ address: other, nextPageBefore: 9, fetchPage, memory: memory2, now });
  clock += KEY_EXPOSURE_HIDDEN_KEPT_MS;
  await keyExposure({ address: other, nextPageBefore: 9, fetchPage, memory: memory2, now });
  assert.equal(reads, 3);
  // a walk the page left mid-way answers nothing to keep
  const memory3 = new Map();
  let gone = false;
  assert.equal(await keyExposure({ address: other, nextPageBefore: 9, fetchPage: async () => { gone = true; return { transactions: [], next: null }; }, cancelled: () => gone, memory: memory3, now }), "unknown");
  assert.equal(memory3.size, 0);
});

// MARK: M6

await test("M6: User Info stores no contact for looking; Save writes only a changed name", () => {
  const open = fnSource(app, "openChatInfoForAddress");
  assert.doesNotMatch(open, /state\.contacts\.push\(contact\)/, "viewing stores nothing");
  assert.match(open, /viewedOnly: true,\n\s*\};\n\s*\/\/ not stored yet[^\n]*\n\s*chatInfoTransientContact = contact;/);
  const save = fnSource(app, "saveChatInfo");
  assert.match(save, /if \(typedName === chatInfoShownName\) \{ closeChatInfo\(\); return; \}/);
  assert.match(save, /const refusal = storeChatInfoContact\(\);\n\s*if \(refusal\) \{ await alertDialog\(\{ title: "Not Saved", message: refusal \}\)/);
  assert.doesNotMatch(save, /delete contact\.viewedOnly/, "a saved name keeps them looked-up only");
  assert.match(fnSource(app, "openChatInfoFor"), /chatInfoShownName = String\(chatInfoNameInput\?\.value \|\| ""\)\.trim\(\);/);
  assert.match(fnSource(app, "closeChatInfo"), /chatInfoTransientContact = null;/);
  // the Notifications choice stores them too, or goes back and says why
  assert.match(app, /chatInfoNotifyToggle\?\.addEventListener\("change", \(\) => \{\n\s*if \(!chatInfoContactAddress\) return;\n(?:\s*\/\/[^\n]*\n)*\s*const refusal = storeChatInfoContact\(\);\n\s*if \(refusal\) \{\n\s*refreshChatInfoContactControls\(\);\n\s*alertDialog\(\{ title: "Not Saved", message: refusal \}\)/);
  // a room's View Profile: User Info over the room; your own avatar opens Profile
  assert.match(read("ui/broadcasts.js"), /if \(choice === "profile"\) deps\.openUserInfo\?\.\(address\);/);
  assert.match(app, /openUserInfo: \(address\) => openProfileForAddress\(address\),/);
  assert.match(fnSource(app, "openProfileForAddress"), /setActiveAppTab\("profile"\);[\s\S]*openChatInfoForAddress\(address\);/);
});

await test("M6: storeChatInfoContact refuses your own accounts and stores anyone else once", () => {
  const ctx = {
    state: { contacts: [] }, engine: { address: "kaspa:qme" }, chatInfoTransientContact: null, chatInfoContactId: null, persisted: 0,
    String, loadSavedAccounts: () => [{ address: "kaspa:qmine2" }],
  };
  ctx.persistState = () => { ctx.persisted += 1; };
  vm.createContext(ctx);
  vm.runInContext(`${fnSource(app, "chatInfoContact")}\n${fnSource(app, "storeChatInfoContact")}`, ctx);
  ctx.chatInfoTransientContact = { id: "t1", address: "kaspa:qmine2", viewedOnly: true };
  ctx.chatInfoContactId = "t1";
  assert.match(vm.runInContext("storeChatInfoContact()", ctx), /one of your own accounts, so its name and notification setting weren't saved/);
  assert.equal(ctx.state.contacts.length, 0);
  ctx.chatInfoTransientContact = { id: "t2", address: "kaspa:qstranger", viewedOnly: true };
  ctx.chatInfoContactId = "t2";
  assert.equal(vm.runInContext("storeChatInfoContact()", ctx), null);
  assert.equal(ctx.state.contacts.length, 1);
  assert.equal(ctx.state.contacts[0].viewedOnly, true, "stored looked-up only");
  assert.equal(ctx.persisted, 1);
  assert.equal(vm.runInContext("storeChatInfoContact()", ctx), null, "already stored: nothing more");
  assert.equal(ctx.state.contacts.length, 1);
});

await test("M6: a contact only looked up is a stranger - their first message is a Message Request under Who Can Message", () => {
  assert.match(fnSource(app, "isMessageRequest"), /if \(!contact\.inboxDiscovered && !contact\.viewedOnly && contact\.relationshipState !== "incoming-request"\) return false;/);
  const accepted = fnSource(app, "isAcceptedContact");
  assert.match(accepted, /if \(contact\.viewedOnly\) \{\n\s*const key = [^\n]*\n\s*const requests = chatRequestState\(\);\n\s*if \(key && \(requests\.accepted\.has\(key\) \|\| requests\.privateChats\.has\(key\)\)\) return true;/);
  // the inbox: a known sender with no chat gets one (the sweep reads chats only), marked found there when only looked up
  const ctx = { state: { contacts: [], conversations: [] }, created: 0 };
  ctx.createConversation = ({ contactId }) => { ctx.created += 1; return { id: `c-${contactId}`, contactId, messages: [] }; };
  ctx.isAcceptedContact = (contact, entry) => (entry?.messages || []).some((m) => m.direction === "outgoing");
  vm.createContext(ctx);
  vm.runInContext(fnSource(app, "chatForKnownInboxSender"), ctx);
  const viewed = { id: "v", address: "kaspa:qv", viewedOnly: true };
  const chat = vm.runInContext("chatForKnownInboxSender", ctx)(viewed);
  assert.equal(chat.contactId, "v");
  assert.equal(viewed.inboxDiscovered, true);
  assert.equal(ctx.state.conversations.length, 1);
  assert.equal(vm.runInContext("chatForKnownInboxSender", ctx)(viewed), null, "a chat already there: the sweep reads it");
  const friend = { id: "f", address: "kaspa:qf" };
  ctx.state.conversations.push({ id: "c-f", contactId: "f", messages: [{ direction: "outgoing" }] });
  assert.equal(vm.runInContext("chatForKnownInboxSender", ctx)(friend), null);
  assert.equal(friend.inboxDiscovered, undefined, "a contact of yours stays one");
  assert.match(app, /const known = state\.contacts\.find\(\(c\) => c\.address === sender\);\n\s*if \(known\) \{\n\s*const chat = chatForKnownInboxSender\(known\);\n\s*if \(!chat\) continue;/);
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("ios 5d9bb760 audit: all passed");
