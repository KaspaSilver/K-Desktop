// K cbf88b2d + 74b32282: the Referral Link. A gift request is a chat (the asker's message as a card with Send a Gift on
// the owner's side; on the asker's side the owner's chat holds what they asked, counting down there, no toast, no bell
// row); the pot kept as up to 5 coins; K reads the pot every ~2 minutes while open; Referral Link is a button under
// Profile's banner (the link, the pot, then Gifts You've Given; Wallet's square and the request squares are gone); a
// room's Share copies its link alone and its create explainer says messages aren't saved; Invites reads ahead.
// (K's Kaspa Hub glass is iOS's own. Desktop's left-dock Kaspa Gifts button went too, the owner's call on 2026-12-07.)
//
//   node tools/test-ios-cbf88b2d.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  GiftRequestPot, giftRequestCoinCount, giftAskRowId, giftRequestEntry, GIFT_REQUEST_MOST_COINS, GIFT_REQUEST_LEAST,
} from "../engine/gift-request.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { hex } from "../engine/kachat-names/codec.js";
import { createGiftRequestManager } from "../ui/gift-request-manager.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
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
const KAS = 100_000_000n;
const ownerKey = new Uint8Array(32).fill(0x07), askerKey = new Uint8Array(32).fill(0x09);
const owner = addressOf(schnorr.getPublicKey(ownerKey)), asker = addressOf(schnorr.getPublicKey(askerKey));
const pot = GiftRequestPot.forAddress(owner);
const coin = (amount, daa = 1n, index = 0, tx = "c4") => ({ transactionId: tx.repeat(32), index, amountSompi: BigInt(amount), blockDaaScore: daa, covenantId: null });
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

// MARK: - The pot as up to 5 coins

await test("how many coins a pot is kept as: up to 5, within the network's limit on small outputs", () => {
  assert.equal(GIFT_REQUEST_MOST_COINS, 5);
  assert.equal(giftRequestCoinCount(3n * KAS), 5, "3 KAS: five");
  assert.equal(giftRequestCoinCount(2n * KAS), 4);
  assert.equal(giftRequestCoinCount(1n * KAS), 3);
  assert.equal(giftRequestCoinCount(KAS / 2n), 2);
  assert.equal(giftRequestCoinCount(KAS / 5n), 1, "0.2 KAS: one");
});

await test("rebuild: the owner's coins back into the pot as equal coins, signed by the owner", () => {
  const spend = pot.rebuild({ coins: [coin(5n * KAS)], count: 5, key: ownerKey });
  assert.equal(spend.model.outputs.length, 5);
  assert.ok(spend.model.outputs.every((o) => hex(o.script) === hex(pot.lockingScript)), "all back to the pot");
  const values = spend.model.outputs.map((o) => o.amount);
  assert.ok(values.slice(0, 4).every((v) => v === values[0]) && values[4] >= values[0], "equal, the last takes the rest");
  assert.equal(giftRequestEntry(hex(spend.scripts[0])), "takeOut");
  assert.throws(() => pot.rebuild({ coins: [coin(KAS / 5n)], count: 5, key: ownerKey }), "too small to split five ways");
});

function ownerManager(coins, { daa = 100_000n } = {}) {
  const sent = [];
  const m = createGiftRequestManager({
    account: () => owner, scopedKey: (base) => `${owner}:${base}`, privateKey: () => ownerKey,
    utxos: async () => coins, virtualDaa: async () => daa, history: async () => ({ transactions: [], complete: true }),
    submit: async (spend) => { sent.push(spend); return spend.txId; }, markOwn: () => {}, verifiedUsername: async () => null, isBlocked: () => false, log: () => {},
  }, { storage: memoryStorage(), wait: async () => {} });
  return { m, sent };
}

await test("the owner's K splits a one-coin pot once, and leaves a pot of the right coins alone", async () => {
  const one = ownerManager([coin(3n * KAS)]);
  await one.m.refresh({ force: true });
  assert.equal(one.sent.length, 1);
  assert.equal(one.sent[0].model.outputs.length, 5, "a pot from before, as one coin: five");
  const five = ownerManager([0, 1, 2, 3, 4].map((i) => coin(60_000_000, 1n, i)));
  await five.m.refresh({ force: true });
  assert.equal(five.sent.length, 0, "already five: a split never splits again");
  // Kaspa just added (not ready yet) is folded in, the ready coins keep their clocks
  const added = ownerManager([...[0, 1].map((i) => coin(60_000_000, 1n, i)), coin(2n * KAS, 99_999n, 2, "d5")]);
  await added.m.refresh({ force: true });
  assert.equal(added.sent.length, 1);
  assert.equal(added.sent[0].model.inputs.length, 1, "only the new coin is redone");
  assert.ok(added.sent[0].model.outputs.length >= 2);
});

// MARK: - Requests as chats

await test("each waiting request goes to its asker's chat after a read; the asked row's id is fixed by the request", async () => {
  const sent = [];
  let waiting = null;
  const m = createGiftRequestManager({
    account: () => owner, scopedKey: (base) => `${owner}:${base}`, privateKey: () => ownerKey,
    utxos: async () => [], virtualDaa: async () => 1n, history: async () => ({ transactions: [], complete: true }),
    submit: async (spend) => { sent.push(spend); return spend.txId; }, markOwn: () => {}, verifiedUsername: async () => null, isBlocked: () => false, log: () => {},
    onWaiting: (list) => { waiting = list; },
  }, { storage: memoryStorage(), wait: async () => {} });
  await m.refresh({ force: true });
  assert.deepEqual(waiting, [], "told after every read");
  assert.equal(giftAskRowId(asker, owner, "hi"), giftAskRowId(asker.toUpperCase(), owner.toUpperCase(), "hi"), "case doesn't change it");
  assert.notEqual(giftAskRowId(asker, owner, "hi"), giftAskRowId(asker, owner, "hello"));
  assert.match(giftAskRowId(asker, owner, "hi"), /^[0-9a-f]{64}$/);
});

const app = read("ui/app.js"), screens = read("ui/gift-request-screens.js"), css = read("ui/gift-requests.css");

await test("the owner's side: the asker's chat, with a card and Send a Gift, then Gifted; no bell row (Message Requests first since K 65001a63)", () => {
  const post = fnSource(app, "postGiftRequestRow");
  assert.match(post, /if \(accepted\) acceptChat\(peer\);/);
  assert.match(post, /applyMessagePatch\(row, \{ txid: id, blockTime: Number\(at\) \|\| Date\.now\(\), messageType: "giftRequest" \}\);/);
  assert.match(post, /if \(incoming && !quiet && isLiveMessageTime\(row\.createdAt\)\) \{/, "it rings and counts like a message (a gift note is quiet, K 0e2946a6)");
  assert.match(post, /if \(tomb && !tomb\.reopened\) return;/, "a deleted chat stays deleted (K 65001a63)");
  assert.match(fnSource(app, "postWaitingGiftRequests"), /Date\.now\(\) - Number\(request\.at \|\| 0\) < 30 \* 86_400_000/);
  assert.match(app, /onWaiting: postWaitingGiftRequests,/);
  assert.ok(!app.includes("function announceGiftRequest("), "no bell row, no banner of its own");
  const card = fnSource(app, "buildGiftRequestCard");
  for (const words of ["You asked for a gift", "Asked you for a gift", "Send a Gift", "Gifted ", "Ignored", "Your gift request goes out the next time you open K."]) assert.ok(card.includes(words), words);
  assert.match(app, /\} else if \(giftCard\) \{\n\s+bubble\.classList\.add\("gift-request-bubble"\);/);
  assert.match(app, /markGiftRequestGifted\(conversationId, txid, amountSompi\);/);
  assert.match(fnSource(app, "markGiftRequestGifted"), /giftRequestManager\.answer\(request\.id, \{ kind: "gifted"/);
  assert.match(app, /: giftCard && giftCard\.kind !== "asked" \? null/, "Sent only once it has gone out");
  assert.match(css, /\.gift-request-card-send \{/);
});

await test("the asker's side: the owner's chat holds what they asked, counting down there; no toast", () => {
  assert.ok(!screens.includes("gr-countdown") && !css.includes(".gr-countdown"), "no toast");
  assert.match(fnSource(screens, "startGiftRequestCountdown"), /deps\.postAskRow\?\.\(request\.owner, request\.message, request\.account\);/);
  assert.match(fnSource(screens, "startGiftRequestCountdown"), /deps\.markAskFailed\?\.\(rowId, why, request\.account\);/);
  assert.match(app, /postAskRow: postAskedGiftRequestRow, markAskFailed: markGiftAskRowFailed, onCountdown: rerenderGiftRequestRows,/);
  assert.match(fnSource(app, "giftRequestSendingText"), /`Request your gift in \$\{Math\.floor\(left \/ 60\)\}:\$\{String\(left % 60\)\.padStart\(2, "0"\)\}`/);
  assert.ok(screens.includes("This link is busy right now. The next turn is in "));
});

await test("K reads the pot every two minutes or so while open, once the link has held Kaspa", () => {
  assert.match(app, /if \(document\.hidden \|\| !giftsOpen\(\) \|\| !engine\.privateKeyHex \|\| !state\.conversations \|\| !giftRequestManager\.registeredPot\(\)\) return;\n[^]*?giftRequestManager\.refresh\(\);\n\s+\}, 115_000\);/);
});

// MARK: - Referral Link

await test("Referral Link: Profile's button under the banner; the link, the pot, then Gifts You've Given; no Wallet square", () => {
  const posts = read("ui/kaposts.js");
  assert.match(posts, /data-kaposts-referral>\$\{REFERRAL_LINK_SVG\}Referral Link<\/button>/);
  assert.match(posts, /if \(event\.target\.closest\("\[data-kaposts-referral\]"\)\) \{ deps\.openReferralLink\?\.\(\); return; \}/);
  assert.match(app, /openReferralLink: \(\) => \{\n\s+if \(giftsOpen\(\) && giftRequestManager\) \{ openGiftRequests\(\); return; \}/);
  assert.match(screens, /title: "Referral Link", back: "close"/);
  assert.match(screens, /<strong>Your Referral Link<\/strong>/);
  assert.match(screens, /<h3 class="ss-question gifts-given-head">Gifts You've Given<\/h3>\n\s+\$\{givenGiftsSectionHtml\(\)\}/);
  assert.ok(!screens.includes("gr-tile"), "no Waiting / Gifted / Ignored squares");
  assert.ok(screens.includes("Your link takes its next request in "));
  assert.ok(screens.includes("It takes up to 5 requests back to back, then about one every 2 minutes. K keeps your pot as up to 5 coins."));
  assert.ok(screens.includes("about 1.8 KAS a day at most"));
  assert.doesNotMatch(read("index.html"), /data-wallet-gifts/);
  assert.doesNotMatch(read("index.html"), /data-dock-gifts/, "nor in the computer's left dock (owner, 2026-12-07)");
  assert.match(read("ui/gift-screens.js"), /row\("requests", HAND, "Share Your Referral Link"/);
});

// MARK: - Rooms, Invites

await test("a room's Share copies its link alone; creating one says messages aren't saved, and how to ask for a default room", () => {
  assert.match(fnSource(read("ui/broadcasts.js"), "roomShareText"), /return roomShareLink\(normalizeBroadcastChannel\(channel\)\);/);
  for (const words of ["Messages aren't saved. People only see what's said while they have the room open at the same time.",
    "To keep its history, a room needs an indexer. Set one in Room Info, and everyone using the same one sees the same history.",
    "No notifications while K is closed.\")", "Want a new room in the default list everyone can join? Ask <b>@kaspasilver</b>."]) assert.ok(app.includes(words), words);
  assert.match(app, /const DEFAULT_ROOMS_CONTACT = "kaspa:qzkwy29a6gh0969ae59d96ya80zevjtetdftcxd4veczp6p8fczfsadq6w977";/);
  assert.match(app, /if \(target\.closest\("\[data-add-room-ask\]"\)\) \{ closeNewChatSheet\(\); void openChatWithAddress\(\{ address: DEFAULT_ROOMS_CONTACT \}\); return; \}/);
});

await test("Invites reads ahead from Chats' Invite button, at most every two minutes", () => {
  const invites = read("ui/invite-manager.js");
  assert.match(invites, /if \(refreshedAt && now\(\) - refreshedAt < 120_000\) return;/);
  assert.match(fnSource(app, "renderChatsInviteButton"), /inviteManager\?\.refreshIfStale\?\.\(\)/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
