// node tools/test-ios-12f86a71.mjs - K 12f86a71 on Desktop: a clicked payment opens the app's pop-up (a tip's has View Post and
// Send Message), and a tip K was told of is looked for until it's in Your Address.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { kaPostTipPayloadFor } from "../engine/kaposts.js";
import { createTipResolver, tipNeedsLookup, tipPostIdFromPayloadHex, tipperPubkeyFromPayloadHex } from "../ui/kapost-tip-ledger.js";

let passed = 0;
const test = async (name, run) => { await run(); passed += 1; };
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), posts = read("ui/kaposts.js");
const fn = (source, name) => { const at = source.search(new RegExp(`(async )?function ${name}\\(`)); assert.ok(at >= 0, name); return source.slice(at, source.indexOf("\n}", at) + 2); };
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const utf8 = (text) => new TextEncoder().encode(text);

await test("the tipper is the key that signed the tip; a tip signed by another key names nobody", () => {
  const secret = new Uint8Array(32).fill(7), pubkey = `02${hex(schnorr.getPublicKey(secret))}`;
  const sign = (text) => hex(schnorr.sign(blake2b(utf8(text), { dkLen: 32, key: utf8("PersonalMessageSigningHash") }), secret));
  const tip = { sign, postId: "ab".repeat(32), authorPubkey: `02${"33".repeat(32)}`, sealedHex: "deadbeef" };
  const payload = hex(kaPostTipPayloadFor({ ...tip, pubkey }).payloadBytes);
  assert.equal(tipperPubkeyFromPayloadHex(payload), pubkey);
  assert.equal(tipPostIdFromPayloadHex(payload), tip.postId);
  const other = `02${hex(schnorr.getPublicKey(new Uint8Array(32).fill(9)))}`;
  assert.equal(tipperPubkeyFromPayloadHex(hex(kaPostTipPayloadFor({ ...tip, pubkey: other }).payloadBytes)), null);
  assert.equal(tipperPubkeyFromPayloadHex(payload.replace(hex(utf8("deadbeef")), hex(utf8("deadbeee")))), null, "its note changed");
  for (const none of ["", null, hex(utf8("kchat:1:pay:00"))]) assert.equal(tipperPubkeyFromPayloadHex(none), null);
});

await test("a tip that couldn't be read is read again when K was told it's one", async () => {
  let up = false, reads = 0;
  const message = { txid: "a".repeat(64) };
  const resolver = createTipResolver({
    fetchTx: async () => { reads += 1; return up ? { payload: hex(utf8(`kchat:1:tip:a:b:${"cd".repeat(32)}:c:00`)) } : null; },
    onAnswer: (m, patch) => Object.assign(m, patch),
  });
  await resolver.resolveNow(message); await resolver.resolveNow(message);
  assert.equal(reads, 1);
  up = true; await resolver.again(message);
  assert.equal(reads, 2); assert.equal(message.tipPostId, "cd".repeat(32));
  // one that just arrived is asked about again by itself, and no more than that
  const waits = [], unread = { txid: "b".repeat(64) }; let asks = 0;
  const arrived = (answersAt) => createTipResolver({ wait: async (ms) => { waits.push(ms); }, fetchTx: async () => { asks += 1; return asks >= answersAt ? { payload: "" } : null; }, onAnswer: (m, patch) => Object.assign(m, patch) });
  await arrived(99).resolveArrived(unread); assert.deepEqual(waits, [5_000, 15_000, 40_000]); assert.equal(asks, 4);
  asks = 0; waits.length = 0; await arrived(2).resolveArrived(unread); assert.deepEqual(waits, [5_000]); assert.equal(unread.tipChecked, true);
});

// followReceivedTip on a made-up clock: each timer runs at once and adds to it
function follower({ conversations = [], onSweep = () => {}, walletOnly = false, suppressed = false, again = async () => {} } = {}) {
  const env = { clock: 0, sweeps: [], address: "kaspa:me", state: { conversations }, looks: [] };
  const source = `${app.match(/const TIP_LOOKS_MS = .*\n/)[0]}const followedTips = new Set(); let tipsAwaited = 0;\n${fn(app, "followReceivedTip")}\nreturn followReceivedTip;`;
  const run = new Function("env", `with (env) { ${source} }`)({
    accountGuard: (readAddress) => { const account = readAddress(); return { account, still: () => readAddress() === account }; },
    engine: { get address() { return env.address; } }, state: env.state,
    walletOnlyActive: () => walletOnly, isSuppressedPaymentTxId: () => suppressed, tipNeedsLookup,
    normalizePaymentTxId: (txid) => String(txid || "").trim().toLowerCase(),
    window: { setTimeout: (done, ms) => { env.looks.push(ms); env.clock += ms; queueMicrotask(done); } }, document: { hidden: false },
    invalidatePaymentPages: () => {}, sweepMessagesSoon: () => { env.sweeps.push(env.clock); onSweep(env); }, kaPostTipResolver: { again },
    Date, Number, String, Promise, Set,
  });
  return { env, run };
}
const TX = "e".repeat(64);

await test("looked for after 4, 6, 10, 20, 40 and 80 s, once per run, until it's in Your Address", async () => {
  const never = follower();
  await never.run(TX); await never.run(TX.toUpperCase());
  assert.deepEqual(never.env.looks, [4_000, 6_000, 10_000, 20_000, 40_000, 80_000]);
  const found = follower({ conversations: [{ messages: [] }], onSweep: (env) => { if (env.sweeps.length === 2) env.state.conversations[0].messages.push({ txid: TX, tipPostId: "ab".repeat(32) }); } });
  await found.run(TX);
  assert.deepEqual(found.env.sweeps, [4_000, 10_000]);
  assert.deepEqual(found.env.looks, [4_000, 6_000]);
});

await test("one left in the tipper's chat is read again, with no more sweeps", async () => {
  const message = { txid: TX };
  const stuck = follower({ conversations: [{ messages: [message] }], again: async (m) => { m.tipPostId = "ab".repeat(32); } });
  await stuck.run(TX);
  assert.equal(message.tipPostId, "ab".repeat(32)); assert.deepEqual(stuck.env.looks, [4_000]); assert.deepEqual(stuck.env.sweeps, []);
});

await test("not looked for: deleted here, more than a day old, not a transaction, a Wallet Only account; stops on a switch", async () => {
  for (const [options, id, at] of [
    [{ conversations: [{ messages: [], hiddenMessageKeys: [TX] }] }, TX], [{ suppressed: true }, TX], [{ walletOnly: true }, TX],
    [{}, "nope"], [{}, TX, Date.now() - 86_400_001],
  ]) { const f = follower(options); await f.run(id, at); assert.deepEqual(f.env.looks, []); }
  const left = follower({ onSweep: (env) => { env.address = "kaspa:other"; } });
  await left.run(TX);
  assert.deepEqual(left.env.sweeps, [4_000]);
});

await test("where it hears of tips, and one more look at payments on opening", () => {
  assert.ok(posts.indexOf("deps.followReceivedTip?.(tip.id") < posts.indexOf("const seen = loadSeenKaPostNotificationIds().map(String);"), "every row, seen or not");
  assert.match(app, /if \(data\.tip\) void followReceivedTip\(data\.txId\);/);
  assert.match(read("public/sw.js"), /receivedPush\(payload, null\)\?\.isTip/);
  assert.match(app, /pendingInitialCatchUp = false; readPaymentsOnceMoreSoon\(\);/);
  assert.match(app, /refreshAllConversations\(\{ quiet: true \}\);\n  readPaymentsOnceMoreSoon\(\);/);
});

function popUp(message, { posts: postsOn = true, slow = null } = {}) {
  let asked = null;
  new Function("env", `with (env) { ${fn(app, "openPaymentDetails")}\nreturn openPaymentDetails; }`)({
    state: { conversations: [{ id: "c", messages: [{ id: "m", createdAt: Date.now(), status: "confirmed", txid: TX, ...message }] }] },
    parsePaymentCardParts: (m) => m.parts ?? null, MESSAGE_STATUSES: { PENDING: "pending", FAILED: "failed" }, KAS_UNIT: "KAS",
    paymentCounterpartyLine: (parts, outgoing) => `${outgoing ? "To" : "From"} Ana`, slowSends: { peek: () => slow }, PAYMENT_PANEL_ICONS: {}, DIALOG_PANEL_ICONS: {},
    postsFeatureOn: () => postsOn, paymentCardHeading: new Function(`${fn(app, "paymentCardHeading")} return paymentCardHeading;`)(),
    askInPanel: (question) => { asked = question; return Promise.resolve("close"); }, Date, Number, String, Boolean,
  })("c", "m");
  return { ...asked, titles: asked.choices.map((choice) => choice.title), lines: asked.note.split("\n") };
}
const parts = { amountText: "1.5", unit: "KAS", note: "thanks", counterparty: null };
await test("the pop-up: what moved, then its choices in K's order", () => {
  const plain = popUp({ direction: "incoming", parts });
  assert.deepEqual([plain.title, plain.amount, plain.lines[0]], ["Received", "1.5 KAS", "thanks"]);
  assert.deepEqual(plain.titles, ["View in Explorer", "Copy Transaction ID", "Close"]);
  const tip = { direction: "incoming", tipPostId: "ab".repeat(32), parts: { ...parts, counterparty: "kaspa:x" } };
  const got = popUp(tip);
  assert.deepEqual([got.title, got.lines[0], got.lines[1]], ["Received tip", "From Ana", "thanks"]);
  assert.deepEqual(got.titles, ["View Post", "View in Explorer", "Send Message", "Copy Transaction ID", "Close"]);
  assert.ok(!popUp(tip, { posts: false }).titles.includes("View Post"), "no Posts on a Chat Only account");
  assert.equal(popUp({ ...tip, direction: "outgoing" }).title, "Sent tip");
  assert.deepEqual(popUp({ direction: "outgoing", parts }, { slow: { id: "s", startedAt: Date.now() - 60_000 } }).titles[0], "Raise the Fee");
  const waiting = popUp({ direction: "outgoing", status: "pending", txid: "", parts });
  assert.equal(waiting.lines.at(-1), "This payment isn't on chain yet."); assert.deepEqual(waiting.titles, ["Close"]);
  assert.equal(popUp({ direction: "incoming", parts: { ...parts, token: {}, unit: "kUSDT" }, tipPostId: "x" }).title, "Received");
});

await test("the window crossing to a phone's width leaves a question up", () => {
  const stop = fn(posts, "stopKaPostsPolling");
  assert.ok(stop.indexOf("if (postsTabShown) closeActionMenu();") > 0 && stop.indexOf("postsTabShown)") < stop.indexOf("setPostsTabOnScreen(false);"));
});

console.log(`K 12f86a71: ${passed} passed`);
