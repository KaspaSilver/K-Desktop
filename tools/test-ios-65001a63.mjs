// K bf7867f7 + 65001a63: gift requests go to Message Requests first (Send a Gift, a reply or Accept moves them to Chats;
// shown even with Who Can Message on usernames only; never bring back a deleted chat); the card says who asked and has
// Ignore; Gifted only from Send a Gift with a transaction; the asker's row never says Sent for one that didn't go; the
// request's transaction saved before submit and found on resume; 3 refusals and it waits; the coin tried last first;
// one Take Out at a time; the pot never re-spends a lone coin into itself and splits at most once in 6 hours; the push
// announces only this account's own gift links, and "returned" only when the largest output went home.
//
//   node tools/test-ios-65001a63.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { GiftRequestPot } from "../engine/gift-request.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { createGiftRequestManager } from "../ui/gift-request-manager.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
// separate browsers: no lock shared between them
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const app = read("ui/app.js"), manager = read("ui/gift-request-manager.js"), css = read("ui/gift-requests.css"), sw = read("public/sw-push.js");

const KAS = 100_000_000n;
const ownerKey = new Uint8Array(32).fill(0x07), askerKey = new Uint8Array(32).fill(0x09);
const owner = addressOf(schnorr.getPublicKey(ownerKey)), asker = addressOf(schnorr.getPublicKey(askerKey));
const me = asker.toLowerCase();
const coin = (amount, { daa = 1n, index = 0, tx = "c4" } = {}) => ({ transactionId: tx.repeat(32), index, amountSompi: BigInt(amount), blockDaaScore: daa, covenantId: null });
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const pendingKey = `kachat-gift-request-pending-v2:${me}`;
function asking({ utxos, submit, history, storage = memoryStorage(), onAsked = () => {}, onDropped = () => {}, now } = {}) {
  const sent = [];
  const m = createGiftRequestManager({
    account: () => asker, scopedKey: (base) => `${asker}:${base}`, privateKey: () => askerKey,
    utxos: utxos || (async () => [coin(2n * KAS)]), virtualDaa: async () => 100_000n,
    history: history || (async () => ({ transactions: [], complete: true })),
    submit: async (spend) => { sent.push(spend); if (submit) return submit(spend, sent.length); return spend.txId; },
    markOwn: () => {}, verifiedUsername: async () => null, isBlocked: () => false, log: () => {}, onAsked, onDropped,
  }, { storage, wait: async () => {}, ...(now ? { now } : {}) });
  return { m, sent, storage };
}

// MARK: - The asker's side

await test("the request's transaction is saved before it's submitted", async () => {
  let seen = null;
  const storage = memoryStorage();
  const { m, sent } = asking({ storage, submit: (spend) => { seen = JSON.parse(storage.getItem(pendingKey)); return spend.txId; } });
  const txId = await m.ask(owner, "hi");
  assert.equal(sent.length, 1);
  assert.equal(seen.sentTxId, txId, "on the waiting request while it went");
  assert.equal(storage.getItem(pendingKey), null, "cleared once it went");
});

await test("a resume finds the request it sent before K closed, on the pot or in its history, and doesn't send it again", async () => {
  const sentTx = "ab".repeat(32);
  const saved = JSON.stringify({ account: me, owner: owner.toLowerCase(), message: "hi", since: Date.now(), sentTxId: sentTx });
  // on the pot: the coin the request made
  {
    const storage = memoryStorage(); storage.setItem(pendingKey, saved);
    const asked = [];
    const { m, sent } = asking({ storage, utxos: async () => [coin(2n * KAS), coin(KAS, { tx: "ab" })], onAsked: (o, a) => asked.push(a) });
    const request = await m.resumePending();
    assert.equal(await m.start(request), sentTx);
    assert.equal(sent.length, 0, "nothing sent again");
    assert.deepEqual(asked, [me], "its row says it went");
    assert.equal(m.pending(), null);
    assert.ok(m.hasAsked(GiftRequestPot.forAddress(owner).address));
  }
  // in the pot's history (its coin already spent by the next asker)
  {
    const storage = memoryStorage(); storage.setItem(pendingKey, saved);
    const { m, sent } = asking({ storage, history: async () => ({ transactions: [{ transaction_id: sentTx, is_accepted: true }], complete: true }) });
    assert.equal(await m.start(await m.resumePending()), sentTx);
    assert.equal(sent.length, 0);
  }
  // nowhere, and the history read in full: it never went, so it goes now
  {
    const storage = memoryStorage(); storage.setItem(pendingKey, saved);
    const { m, sent } = asking({ storage });
    const txId = await m.start(await m.resumePending());
    assert.equal(sent.length, 1);
    assert.equal(sent[0].txId, txId);
  }
  // the history unreadable: it waits for the next time, still saved
  {
    const storage = memoryStorage(); storage.setItem(pendingKey, saved);
    const { m, sent } = asking({ storage, history: async () => ({ transactions: [], complete: false }) });
    await assert.rejects(m.start(await m.resumePending()), (e) => e.code === "busy");
    assert.equal(sent.length, 0);
    assert.equal(m.pending()?.sentTxId, sentTx, "kept for the next time");
  }
});

await test("three refusals of one transaction and it waits for the next time, still saved", async () => {
  const { m, sent } = asking({ submit: () => { throw new Error("rejected"); } });
  const request = await m.prepare(owner, "hi");
  await assert.rejects(m.start(request), (e) => e.code === "busy");
  assert.equal(sent.length, 3, "three tries, not twelve minutes of them");
  assert.equal(new Set(sent.map((s) => s.txId)).size, 1, "the same request each time");
  assert.ok(m.pending(), "it goes the next time K opens");
});

await test("a retry tries the coin it tried last, even when a larger one turns up", async () => {
  let reads = 0;
  const first = coin(2n * KAS, { tx: "c4" }), larger = coin(3n * KAS, { tx: "d5" });
  const { m, sent } = asking({
    utxos: async () => { reads += 1; return reads === 1 ? [first] : [first, larger]; },
    submit: (spend, n) => { if (n === 1) throw new Error("lost answer"); return spend.txId; },
  });
  await m.start(await m.prepare(owner, "hi"));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].txId, sent[0].txId, "the same coin, so never a second request");
});

await test("a waiting request that can't go any more says so on its row (never Sent)", async () => {
  const storage = memoryStorage();
  storage.setItem(pendingKey, JSON.stringify({ account: me, owner: owner.toLowerCase(), message: "old", since: Date.now() - 2 * 86_400_000 }));
  const dropped = [];
  const { m } = asking({ storage, onDropped: (...args) => dropped.push(args) });
  assert.equal(await m.resumePending(), null);
  assert.deepEqual(dropped, [[owner.toLowerCase(), "old", me, "This request couldn't go out. Ask again from the link."]]);
  assert.equal(m.pending(), null);
  assert.match(app, /onDropped: \(owner, message, account, why\) => markGiftAskRowFailed\(giftAskRowId\(account, owner, message\), why, account\),/);
});

// MARK: - The owner's side: the pot

function owning(coins, { storage = memoryStorage(), now, submit } = {}) {
  const sent = [];
  const m = createGiftRequestManager({
    account: () => owner, scopedKey: (base) => `${owner}:${base}`, privateKey: () => ownerKey,
    utxos: async () => coins, virtualDaa: async () => 100_000n, history: async () => ({ transactions: [], complete: true }),
    submit: async (spend) => { sent.push(spend); if (submit) return submit(spend); return spend.txId; },
    markOwn: () => {}, verifiedUsername: async () => null, isBlocked: () => false, log: () => {},
  }, { storage, wait: async () => {}, ...(now ? { now } : {}) });
  return { m, sent, storage };
}

await test("the pot splits at most once in 6 hours, and never re-spends a lone small coin into itself", async () => {
  const storage = memoryStorage();
  let at = 1_000_000_000_000;
  const one = owning([coin(3n * KAS)], { storage, now: () => at });
  await one.m.refresh({ force: true });
  assert.equal(one.sent.length, 1, "split");
  const again = owning([coin(3n * KAS, { tx: "e6" })], { storage, now: () => at + 3_600_000 });
  await again.m.refresh({ force: true });
  assert.equal(again.sent.length, 0, "an hour later: not again (an older K merging it back)");
  const later = owning([coin(3n * KAS, { tx: "e6" })], { storage, now: () => at + 7 * 3_600_000 });
  await later.m.refresh({ force: true });
  assert.equal(later.sent.length, 1, "seven hours later: once more");
  assert.match(manager, /const SPLIT_GAP_MS = 6 \* 3_600_000;/);
  assert.match(manager, /const MOST_KEPT = 500;/);
});

await test("Take Out runs once at a time", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { m, sent } = owning([coin(KAS)], { submit: async (spend) => { await gate; return spend.txId; } });
  const first = m.takeOut();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(m.isTakingOut());
  assert.equal(await m.takeOut(), undefined, "a second tap does nothing");
  release();
  await first.catch(() => {});
  assert.equal(new Set(sent.map((s) => s.txId)).size, sent.length, "no spend twice");
  assert.match(fnSource(manager, "takeOut"), /if \(isMerging \|\| owner !== account\) throw failure\.busy\(\);/);
});

// MARK: - The owner's side: Message Requests

await test("a request lands in Message Requests, never brings back a deleted chat, and Send a Gift moves it to Chats", () => {
  const post = fnSource(app, "postGiftRequestRow");
  assert.match(post, /if \(tomb && !tomb\.reopened\) return;/);
  assert.doesNotMatch(post, /reopenDeletedContactAddress/);
  assert.match(post, /function postGiftRequestRow\(\{ txId, address, message, at, incoming, accepted = !incoming, quiet = false \}\)/);
  assert.match(post, /relationshipState: accepted \? "legacy-manual" : "incoming-request"/);
  assert.match(post, /if \(accepted\) acceptChat\(peer\);/);
  assert.match(fnSource(app, "isHiddenMessageRequest"), /giftRequest/, "shown even with usernames only");
  const gifted = fnSource(app, "markGiftRequestGifted");
  assert.match(gifted, /giftingRequestId/, "only the request Send a Gift was for");
  assert.match(gifted, /acceptChat\(contact\.address\);/);
});

await test("the card says who asked and has Ignore", () => {
  const card = fnSource(app, "buildGiftRequestCard");
  for (const words of ["New Account", "Has History", "Asked Before", "Ignore"]) assert.ok(card.includes(words), words);
  assert.match(card, /data-gift-request-ignore/);
  assert.match(app, /giftRequestManager\?\.answer\(event\.currentTarget\.dataset\.giftRequestIgnore, \{ kind: "ignored" \}\)/);
  for (const rule of [".gift-request-card-facts", ".gift-request-card-actions", ".gift-request-card-ignore"]) assert.ok(css.includes(rule), rule);
});

await test("an empty pot is read every half hour, not every two minutes", () => {
  assert.match(app, /if \(giftRequestManager\.potSompi\(\) === 0n && Date\.now\(\) - lastOpenCheck < 30 \* 60_000\) return;/);
});

// MARK: - The push

await test("gift_opened: only this account's own links; returned only when the largest output went home", () => {
  assert.match(sw, /const isOwnLink = Object\.prototype\.hasOwnProperty\.call\(m\.giftLinks \|\| \{\}, address\);/);
  assert.match(sw, /if \(forAnotherAccount \|\| !isOwnLink \|\| otherNetwork\(address\) \|\| \(isInvite && cameHome && !inviteReturned\)/);
  assert.match(sw, /const cameHome = Boolean\(account && largest && largest\.address === account\);/);
});

// MARK: - K's other fixes that apply to Desktop

const { linkSafeBroadcastChannel } = await import("../engine/broadcasts.js");
const rooms = read("ui/broadcasts.js"), cold = read("ui/coldstorage.js"), waits = read("ui/waiting-period-manager.js");
const push = read("ui/web-push.js"), portfolio = read("ui/portfolio.js"), kusdt = read("engine/kusdt-transfer.js");

await test("M10: a room is created as its link names it", () => {
  assert.equal(linkSafeBroadcastChannel("#Foo"), "foo", "the # goes, as the Share link has it");
  assert.equal(linkSafeBroadcastChannel("  kaspa "), "kaspa");
  for (const bad of ["foo/bar", "a..b", "q\"t", "x y", "a:b", "a‎b", "", "#"]) assert.equal(linkSafeBroadcastChannel(bad), null, JSON.stringify(bad));
  assert.match(fnSource(rooms, "broadcastJoinError"), /const name = linkSafeBroadcastChannel\(rawName\);/);
  assert.match(fnSource(rooms, "joinBroadcastChannelFromSheet"), /const name = linkSafeBroadcastChannel\(rawName\);/);
  assert.match(fnSource(rooms, "joinBroadcastRoom"), /const name = linkSafeBroadcastChannel\(rawName\);/);
});

await test("M11: the Explorer refuses every key of this account's, spending and quantum-safe ones too", () => {
  const guard = fnSource(app, "ownAddressSecretHex");
  assert.match(guard, /revealedSpendingIndices\(spending\)/);
  assert.match(guard, /p2pkAddressOf\(xonly\)/);
  assert.match(guard, /quantumAddressForRedeem\(quantumRedeemScript\(xonly\)\)/);
  assert.match(app, /isOwnSecretHex: \(text\) => ownAddressSecretHex\(text\),/);
});

await test("L1, L2, L16: Ask @kaspasilver on mainnet only; Room Info says who keeps a room's history; a post link closes the sheets", () => {
  assert.match(app, /\$\{IS_TESTNET \? "" : `<button type="button" class="add-room-ask" data-add-room-ask>/);
  assert.ok(rooms.includes("No indexer keeps its history. K reads it from the Kaspa network while the room is open, and keeps it on this computer."));
  assert.match(app, /else if \(link\.kind === "kapost"\) \{ closeOpenSheets\(\); setActiveAppTab\("kaposts"\);/);
});

await test("H1: a custom Cold Storage fee is a per-gram rate, priced over the mass it was shown for", () => {
  assert.doesNotMatch(cold, /customExtraFeeSompi/);
  const confirm = fnSource(cold, "confirmSendFee");
  assert.match(confirm, /send\.preview\.feeSompi \/ rate/);
  assert.match(confirm, /send\.customFeeRate = asked > sendBaseFeeRate\(\) \? asked : sendBaseFeeRate\(\);/);
  assert.match(fnSource(cold, "sendFeeRateOverride"), /if \(send\.customFeeRate !== null\) return/);
});

await test("L20, L21: Waiting Period moves skip coins already moving, take back only their own marks, and go down to 0.1 KAS", () => {
  const move = fnSource(waits, "moveOn");
  assert.match(move, /coin\.spendable && !isSpentHere\(coinName\(coin\)\)/);
  assert.match(move, /sumOf\(free\) < WAIT_MINIMUM_SOMPI - MAX_FEE_SOMPI/);
  assert.match(move, /names = spend\.coins\.map\(coinName\)\.filter\(\(name\) => !spentHere\.has\(name\)\);/);
});

await test("the push registration's backoff holds for every routine ask", () => {
  assert.match(push, /retryAt = Date\.now\(\) \+ retryDelayMs;/);
  assert.match(fnSource(push, "scheduleWebPushSync"), /else if \(!forceNext\) delayMs = Math\.max\(delayMs, retryAt - Date\.now\(\)\);/);
});

await test("recovery rewinds skip Message Requests and stop at 3 per contact a session; a tap on a quote still asks", () => {
  const may = fnSource(app, "mayRewindForRecovery");
  assert.match(may, /if \(isMessageRequest\(conversationEntry\)\) return false;/);
  assert.match(may, /if \(done >= 3\) return false;/);
  assert.match(fnSource(app, "scheduleReplyGapRefetch"), /if \(!mayRewindForRecovery\(conversationEntry, force\)\) return false;/);
  assert.match(fnSource(app, "scheduleIncompletePartsRefetch"), /if \(!mayRewindForRecovery\(conversationEntry\)\) return false;/);
});

await test("Portfolio Value in a pair falls back to the chart's newest point; kUSDT spends only this address's coins", () => {
  assert.match(fnSource(portfolio, "valueViewHtml"), /pairSeries\?\.latest \?\? inPairNow\[inPairNow\.length - 1\]\[1\]/);
  assert.match(kusdt, /if \(!picked\.every\(\(coin\) => isPlainStateOf\(coin\.state, senderKey\)\)\) throw fail\("otherAccount"\);/);
});

await test("Delete Account keeps the gift request rows, their failures, the split time and the take-backs", () => {
  for (const key of ["kachat-gift-request-rows-v1", "kachat-gift-request-rows-failed-v1", "kachat-gift-request-pot-split-at", "kachat-gift-taken-back-v1", "kachat-kns-pending-reveals-v1"]) {
    assert.match(app, new RegExp(`const ACCOUNT_KEYS_KEPT_ON_DELETE = Object\\.freeze\\(\\[[^\\]]*"${key}"`), key);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
