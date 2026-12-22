// K 75f61141 (owner 2026-12-21; AUDIT_2026-12-20.md): the whole-app audit's fixes that apply to Desktop. The vault contract has its
// own tests (test-timed-vault.mjs, test-timed-vaults-ui.mjs), as do forged group roots (test-quantum-safe-groups.mjs), Cold Storage's
// price (test-kspt-change.mjs) and Portfolio's import (test-ios-f5def5c8-portfolio.mjs).
//   node tools/test-ios-75f61141.mjs
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";

globalThis.crypto ||= webcrypto;
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null };
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
/** A top-level function of ui/app.js on its own. */
const grab = (name) => { const at = app.indexOf(`\nfunction ${name}(`); assert.ok(at > 0, name); return app.slice(at + 1, app.indexOf("\n}\n", at) + 2); };
let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const memory = () => { const map = new Map(); return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }; };
const id = (c) => c.repeat(64);

const N = await import("../engine/payment-notice.js");
await test("M1: a raised fee's notice names the try it replaces, and the wire stays K's", () => {
  const text = N.encodePaymentNotice({ txId: id("b"), amountSompi: 5n, address: "kaspa:me", memo: "hi", replaces: id("A") });
  assert.deepEqual(JSON.parse(text), { type: "payment_notice", txId: id("b"), amountSompi: 5, address: "kaspa:me", memo: "hi", replaces: id("a") });
  assert.equal(N.validPaymentNotice(N.parsePaymentNotice(text), "kaspa:me").replaces, id("a"));
  // never itself, never something that isn't a txid; and left out when there's none
  for (const replaces of [id("b"), "nope", "", null]) assert.equal("replaces" in JSON.parse(N.encodePaymentNotice({ txId: id("b"), amountSompi: 5n, address: "kaspa:me", replaces })), false);
  assert.equal(N.validPaymentNotice({ txId: id("b"), amountSompi: 5n, address: "kaspa:me", replaces: id("b") }, "kaspa:me").replaces, null);
  assert.equal(N.parsePaymentNotice(`{"type":"payment_notice","txId":"${id("b")}","amountSompi":5,"address":"kaspa:me","replaces":7}`), null);
});
await test("M1: only the try that counts files a bubble, whatever order the two notices are read in", () => {
  const first = { txId: id("1"), replaces: null }, raised = { txId: id("2"), replaces: id("1") }, scope = "kaspa:alice";
  let tries = {};
  const seen = (notice, at) => { const next = N.lostTriesAfterNotice(tries, notice, { scope, at }); tries = next.tries; return !next.drop; };
  assert.deepEqual([seen(first, 100), seen(raised, 200), seen(first, 100)], [true, true, false], "in order, then the first read again");
  tries = {};
  assert.deepEqual([seen(raised, 200), seen(first, 100)], [true, false], "newest first");
  // the earlier try landed after all: its notice is sent again naming the raised one, and wins either way round
  const landed = { txId: id("1"), replaces: id("2") };
  for (const order of [[first, raised, landed], [landed, raised, first], [raised, landed, first]]) {
    tries = {};
    const at = new Map([[first, 100], [raised, 200], [landed, 300]]);
    for (const notice of order) seen(notice, at.get(notice));
    assert.equal(N.lostPaymentTryAt(tries, id("1"), { scope }), null);
    assert.equal(N.lostPaymentTryAt(tries, id("2"), { scope }), 300);
  }
  // a contact speaks only for their own notices; this account's own word holds everywhere
  tries = N.lostTriesAfterNotice({}, { txId: id("4"), replaces: id("3") }, { scope: "kaspa:mallory", at: 5 }).tries;
  assert.equal(N.lostPaymentTryAt(tries, id("3"), { scope }), null);
  assert.equal(N.lostPaymentTryAt(N.withLostPaymentTry({}, id("3"), { at: 9 }), id("3"), { scope }), 9);
  // bounded, the newest kept
  let many = {};
  for (let i = 0; i < 520; i += 1) many = N.withLostPaymentTry(many, i.toString(16).padStart(64, "0"), { at: i });
  assert.equal(Object.keys(many).length, 500);
  assert.equal(N.lostPaymentTryAt(many, (519).toString(16).padStart(64, "0")), 519);
});
await test("M1: a chat's bubble of the lost try goes only when it's that person's unverified one", () => {
  const drop = new Function("normalizePaymentTxId", "isPaymentNeedingAttention", "unreadAmong", "schedulePersistState", "renderMessages", "renderChats", "appendEngineLog",
    `let activeConversationId = null; ${grab("dropReplacedTryBubble")} return dropReplacedTryBubble;`)((x) => x, (m) => m.unverified, (chat, ids) => (ids.has("n") ? 1 : 0), () => {}, () => {}, () => {}, () => {});
  const chat = (row) => ({ unreadCount: 2, messages: [{ id: "n", txid: id("1"), messageType: "payment", direction: "incoming", ...row }] });
  const after = (row, direction = "incoming") => { const entry = chat(row); drop(entry, id("1"), direction); return entry; };
  assert.deepEqual([after({ unverified: true }).messages.length, after({ unverified: true }).unreadCount], [0, 1]);
  assert.equal(after({ unverified: false }).messages.length, 1, "one the chain has is a payment, whatever a notice says");
  assert.equal(after({ messageType: "text", unverified: true }).messages.length, 1);
  assert.equal(after({ unverified: true }, "outgoing").messages.length, 1);
});
await test("M1, M2: a notice goes from the account that paid, or is kept under it; a raise tells the payee", () => {
  const make = (current) => {
    const kept = [], sent = [];
    const send = new Function("encodePaymentNotice", "engine", "keepUnsentPaymentNotice", "sendPaymentNoticeEnvelope", "appendEngineLog", `${grab("sendSpendingPaymentNotice")} return sendSpendingPaymentNotice;`)(
      N.encodePaymentNotice, { address: current }, (...args) => kept.push(args), async (...args) => { sent.push(args); }, () => {});
    return { kept, sent, send };
  };
  const contact = { address: "kaspa:bob" }, payment = { txId: id("7"), amountSompi: 9n, memo: "", owner: "kaspa:a" };
  const switched = make("kaspa:b");
  switched.send({}, contact, payment);
  assert.equal(switched.kept[0][0], "kaspa:a", "kept for the payer, nothing sent as the other account");
  // no caller leaves the owner out
  const calls = [...app.matchAll(/(?<!function )sendSpendingPaymentNotice\(([^\n]*)\);/g)].map((m) => m[1]);
  assert.equal(calls.length, 5);
  assert.ok(calls.every((call) => /owner: /.test(call)), calls.join("\n"));
  assert.match(grab("followSlowSend"), /replaces: old/);
  assert.match(grab("followSlowSend"), /dropUnsentPaymentNotice\(item\.owner, old\)/);
});
await test("Low: under a note the amount can't pay a raise", async () => {
  const S = await import("../engine/slow-sends.js");
  const item = (extra) => ({ coins: [{ sompi: "1000000000" }], outputs: [{ sompi: "999000000", script: "aa" }], payload: "", ...extra });
  assert.ok(S.slowSendOutputsAtFee(item({}), 2_000_000n));
  assert.equal(S.slowSendOutputsAtFee(item({ payload: "6b" }), 2_000_000n), null);
  assert.deepEqual([S.slowSendAmountIsFixed(item({})), S.slowSendAmountIsFixed(item({ payload: "6b" })), S.slowSendAmountIsFixed(item({ payload: "6b", outputs: [{}, {}] }))], [false, true, false]);
  assert.match(S.slowSendFailure("amountFixed").message, /carries a note, so its amount can't change/);
});
await test("M4: a restore starts Message Requests on the day they shipped, never today", async () => {
  const { MESSAGE_REQUESTS_SHIPPED_MS } = await import("../ui/who-can-message.js");
  assert.equal(MESSAGE_REQUESTS_SHIPPED_MS, Date.UTC(2026, 9, 1));
  assert.match(grab("chatRequestState"), /startedAt: Number\(raw\?\.startedAt\) \|\| MESSAGE_REQUESTS_SHIPPED_MS,/);
});
const sandbox = { self: {} };
sandbox.self.self = sandbox.self;
vm.runInNewContext(read("public/sw-push.js"), sandbox);
const push = sandbox.self.KaChatPushMap || sandbox.KaChatPushMap;
await test("M6: a gift request push rings once every 30 minutes, the rest are quiet", () => {
  const ask = { type: "gift_request" }, t = 1_800_000_000_000, minute = 60_000;
  assert.deepEqual([undefined, t, t - 29 * minute, t - 30 * minute, t + minute].map((last) => push.giftRequestRings(ask, last, t)), [true, false, false, true, true]);
  assert.equal(push.giftRequestRings({ type: "payment" }, t, t), null);
  assert.match(read("public/sw.js"), /giftRequestRings\(payload, await kvGet\("giftRequestRangAt"\), giftNow\)/);
});
await test("M8: gifts given on another device are looked for again after two weeks (K 953af3a1), from a day before the last look", async () => {
  const { createGiftManager, withoutOldOthers, OTHERS_KEPT } = await import("../ui/gift-manager.js");
  const { GIFT_FIRST_SLOT, GIFT_SLOT_QUARTER } = await import("../engine/kaspa-gift.js");
  const DAY = 86_400_000, storage = memory(), asked = [];
  let at = GIFT_FIRST_SLOT + 100 * DAY;
  const manager = () => createGiftManager({ account: () => "kaspa:me", ownKey: () => new Uint8Array(32).fill(2), root: () => new Uint8Array(32).fill(4), privateKey: () => null, scopedKey: (k) => k,
    readCoins: async () => [], history: async () => ({ transactions: [], complete: true }), findAddresses: async (input) => { asked.push(input); return []; } }, { storage, now: () => at, wait: () => new Promise(() => {}) });
  await manager().run();
  assert.deepEqual([asked.length, asked[0].from], [1, GIFT_FIRST_SLOT]);
  const first = at;
  at += 13 * DAY; await manager().run();
  assert.equal(asked.length, 1);
  at += 2 * DAY; await manager().run();
  assert.equal(asked.length, 2);
  assert.ok(asked[1].from >= first - DAY && asked[1].from < first - DAY + GIFT_SLOT_QUARTER && asked[1].from % GIFT_SLOT_QUARTER === 0);
  // "looked" from an older build: one full look, never "looked just now" (K 953af3a1, test-ios-953af3a1-groups.mjs)
  storage.map.set("kachat-gifts-looked-v1", "true");
  await manager().run();
  assert.deepEqual([asked.length, asked[2].from], [3, GIFT_FIRST_SLOT]);
  assert.equal(JSON.parse(storage.map.get("kachat-gifts-looked-v1")), at);
  // other people's outcomes are trimmed to the newest, one's own never
  const over = Object.fromEntries(Array.from({ length: OTHERS_KEPT + 50 }, (_, i) => [`a${i}`, "opened:1"])), kept = withoutOldOthers(over, new Set(["a0"]));
  assert.ok("a0" in kept && !("a1" in kept) && `a${OTHERS_KEPT + 49}` in kept);
  assert.equal(Object.keys(kept).length, OTHERS_KEPT + 1);
});
await test("M9: an imported photo is kept at an avatar's size", async () => {
  const B = await import("../ui/address-book-store.js");
  const png = (w, h) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, w >>> 24, w >> 16 & 255, w >> 8 & 255, w & 255, h >>> 24, h >> 16 & 255, h >> 8 & 255, h & 255, 8]);
  const jpeg = (w, h) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(B.imageSizeOf(png(70_000, 20)), { width: 70_000, height: 20 });
  assert.deepEqual(B.imageSizeOf(jpeg(4032, 3024)), { width: 4032, height: 3024 });
  assert.equal(B.imageSizeOf(Uint8Array.of(1, 2, 3)), null);
  const photos = new Map(), shrunk = [];
  B.configureAddressBook({ storage: { ...memory(), get length() { return 0; }, key: () => null }, photoStorage: { get: (k) => photos.get(k) ?? null, set: (k, v) => photos.set(k, v), remove: (k) => photos.delete(k) },
    wallet: () => "kaspa:me", isValidAddress: () => true, otherNetworkReason: () => null, shrinkPhoto: async (url) => { shrunk.push(url); return "data:image/jpeg;base64,c21hbGw="; } });
  const entry = (n, bytes) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, address: `kaspa:contact${n}`, name: `C${n}`, note: "", createdAt: 1, updatedAt: 1, photo: Buffer.from(bytes).toString("base64") });
  B.importAddressBookExport({ type: "kachat-address-book", version: 1, entries: [entry(1, jpeg(384, 300)), entry(2, jpeg(4032, 3024)), entry(3, png(30_000, 30_000))] });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const photoOf = (n) => [...photos].find(([key]) => key.includes(`contact${n}`))?.[1] ?? null;
  assert.equal(photoOf(1), `data:image/jpeg;base64,${Buffer.from(jpeg(384, 300)).toString("base64")}`, "small already: as it is");
  assert.equal(photoOf(2), "data:image/jpeg;base64,c21hbGw=");
  assert.equal(photoOf(3), null, "no camera's picture: never even decoded");
  assert.equal(shrunk.length, 1);
});
await test("Battery: the open chat is read every 2 s while busy or with live updates down, else every 8 s; quiet kUSDT every 5 minutes", async () => {
  const due = new Function(`const ACTIVE_CHAT_POLL_MS = 2000, ACTIVE_CHAT_QUIET_POLL_MS = 8000, ACTIVE_CHAT_BUSY_MS = 60000; ${grab("activeChatPollDue")} return activeChatPollDue;`)();
  const now = 1_000_000;
  assert.deepEqual([[2_000, 5_000, true], [1_000, 5_000, true], [2_000, 61_000, true], [8_000, 61_000, true], [2_000, 61_000, false]]
    .map(([since, quiet, live]) => due({ now, lastFetchAt: now - since, lastActivityAt: now - quiet, live })), [true, false, false, true, true]);
  const { pollMaxAgeMs } = await import("../ui/kusdt-wallet.js");
  assert.deepEqual([pollMaxAgeMs(true, true), pollMaxAgeMs(true, false), pollMaxAgeMs(false, true)], [25_000, 290_000, 290_000]);
});
const QS = await import("../engine/quantum-safe.js");
await test("Low: a setup sent while the watch looks stays followed; one with nothing to prove a miss goes after a week", async () => {
  const { QuantumSafeSetupWatch } = await import("../engine/quantum-safe-directory.js");
  let at = 1_800_000_000_000;
  const watch = new QuantumSafeSetupWatch({ storage: memory(), account: "kaspa:me", now: () => at }), dropped = [];
  const sent = (c, inputs) => watch.sent({ convId: Uint8Array.of(1), txid: id(c), inputs });
  sent("1", ["x:0"]); sent("2", []);
  at += 3_600_000;
  await watch.check({ landed: async (txid) => { if (txid === id("1")) sent("3", ["y:0"]); return false; }, unspentOutpoints: async () => new Set(), drop: (...args) => dropped.push(args) });
  assert.deepEqual(watch.load().map((item) => item.txid), [id("1"), id("2"), id("3")]);
  at += 8 * 86_400_000;
  await watch.check({ landed: async () => false, unspentOutpoints: async () => new Set(), drop: (...args) => dropped.push(args) });
  assert.deepEqual(watch.load().map((item) => item.txid), [id("1"), id("3")]);
  assert.equal(dropped.length, 0, "its key is kept");
});
await test("Low: a gift request whose owner moved to version 2 mid-wait asks there; once tried, it keeps to its pot", async () => {
  const { createGiftRequestManager } = await import("../ui/gift-request-manager.js");
  const { GiftRequestPot } = await import("../engine/gift-request.js");
  const key = (n) => new Uint8Array(32).fill(n), address = (n) => QS.addressOfKey(schnorr.getPublicKey(key(n)), "kaspa:");
  const OWNER = address(0x31), ASKER = address(0x32), record = QS.parseKeyRecord(QS.encodeKeyRecord(QS.makeKeyRecord(QS.quantumSafeKeys(new Uint8Array(64).fill(0x41), OWNER), { kid: 0, createdMs: 1, chattingPrivateKey: key(0x31) })));
  const v1 = GiftRequestPot.forAddress(OWNER, 1).address, v2 = GiftRequestPot.forAddress(OWNER, 2).address;
  const run = async (firstTryRefused) => {
    let lookup = { status: "none" }, tries = 0;
    const coin = (c) => ({ transactionId: c.repeat(32), index: 0, amountSompi: "200000000", blockDaaScore: 1, covenantId: null });
    const coins = { [v1]: [coin("aa")], [v2]: [] }, submitted = [];
    const move = () => { coins[v1] = []; coins[v2] = [coin("bb")]; lookup = { status: "key", record }; };
    const manager = createGiftRequestManager({ account: () => ASKER, scopedKey: (k) => `${ASKER}:${k}`, privateKey: () => key(0x32), utxos: async ([a]) => coins[a] || [],
      virtualDaa: async () => 100_000n, history: async () => ({ transactions: [], complete: true }), lookupKey: async () => lookup,
      submit: async (spend) => { tries += 1; if (firstTryRefused && tries === 1) { move(); throw new Error("no answer"); } submitted.push(spend); } }, { storage: memory(), wait: async () => {} });
    await manager.status(OWNER);
    const request = await manager.prepare(OWNER, "hello");
    assert.equal(request.pot.version, 1);
    if (!firstTryRefused) move();
    let error = null;
    try { await manager.start(request); } catch (thrown) { error = thrown; }
    return { submitted, error };
  };
  const moved = await run(false);
  assert.equal(moved.error, null);
  assert.equal(moved.submitted.length, 1);
  assert.deepEqual([...moved.submitted[0].model.payload.slice(16, 20)], [0xff, 0x4b, 0x51, 0x04], "sealed again, for version 2");
  const tried = await run(true);
  assert.deepEqual([tried.submitted.length, tried.error?.code], [0, "closed"], "one request never goes to both");
});
await test("the rest, where they're wired", () => {
  // a key record that didn't go out rests ten minutes
  assert.match(read("ui/quantum-safe-account.js"), /Date\.now\(\) < \(publishNotBefore\.get\(s\.account\) \|\| 0\)/);
  // a gift's or invite's link leaves the clipboard after two minutes, on all three Copy Links
  assert.equal(app.match(/onClick: \(\) => copyLinkToClipboard\((kindInfo\.)?url\)/g).length, 3);
  // an instant tip never leaves coins behind a key it reveals; Multi Send's other emptied addresses don't keep Tips From or the primary
  assert.match(app, /quantumCoinsLeftBehindAt\(deriveSpendingAddressAt\(sourceIndex\)\)/);
  assert.match(app, /if \(pick\.index === primaryBefore\) rotatePrimarySpendingTo\(fresh, owner\);\n\s+followTipsFromChange\(pick\.index, fresh\.index, owner\);/);
  // the Explorer's QR is K's own screen
  assert.match(app, /showAddressQr: \(address\) => openAddressQr\(address, \{ explorer: false, plain: true \}\),/);
  // Delete Account takes the vault setups too
  assert.match(app, /\^kachat-\(timed-vaults\|vault-setups\)-v\\d\+:/);
});
console.log(`${passed} passed`);
