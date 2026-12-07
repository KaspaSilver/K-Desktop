// K 1e8a5e22: the 2026-12-06 audit's fixes that apply to Desktop, Gift Requests' countdown above the dock (one waiting
// request per account, checked before the Ask screen closes), and the link's owner joining the chat list.
// Not applicable here, and why: H2 (a readable copy already replaces a placeholder), H3/M7 (iOS background tasks),
// M6 (Desktop's pages are already the indexer's 50), M8/L19 (mentions don't scan links per row / never cut a URL),
// M10 (signOutGeneration), M16/M17 (stack and cover differ), L1/L5/L6, L15, L22 (capped), L25/L27.
//
//   node tools/test-ios-1e8a5e22.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { schnorr } from "@noble/curves/secp256k1.js";
import { GiftRequestPot, GIFT_REQUEST_LEAST, GIFT_REQUEST_MAX_FEE } from "../engine/gift-request.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { createGiftRequestManager } from "../ui/gift-request-manager.js";
import { roomCacheForStorage } from "../ui/room-cache-budget.js";
import { createChainHistory } from "../engine/chain-history.js";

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
const app = read("ui/app.js"), screens = read("ui/gift-request-screens.js"), posts = read("ui/kaposts.js");

// MARK: - Gift Requests

const ownerKey = new Uint8Array(32).fill(0x07), askerKey = new Uint8Array(32).fill(0x09), otherKey = new Uint8Array(32).fill(0x0b);
const owner = addressOf(schnorr.getPublicKey(ownerKey)), asker = addressOf(schnorr.getPublicKey(askerKey)), other = addressOf(schnorr.getPublicKey(otherKey));
const potAddress = GiftRequestPot.forAddress(owner).address;
const coin = (amount, daa = 1n) => ({ transactionId: "c4".repeat(32), index: 0, amountSompi: BigInt(amount), blockDaaScore: daa, covenantId: null });
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
function makeManager({ utxos, daa = async () => 100_000n, onAsked = () => {}, storage = memoryStorage(), wait = async () => {}, now } = {}) {
  const sent = [];
  const m = createGiftRequestManager({
    account: () => asker, scopedKey: (base) => `${asker}:${base}`, privateKey: () => askerKey,
    utxos: utxos || (async () => [coin(200_000_000)]), virtualDaa: daa,
    history: async () => ({ transactions: [], complete: true }),
    submit: async (spend) => { sent.push(spend); return spend.txId; }, markOwn: () => {}, verifiedUsername: async () => null,
    isBlocked: () => false, log: () => {}, onAsked,
  }, { storage, wait, ...(now ? { now } : {}) });
  return { m, sent, storage };
}

await test("checked and sealed before the screen closes; a second request while one waits is refused, not dropped", async () => {
  const { m } = makeManager({ utxos: async () => [coin(200_000_000)] });
  const request = await m.prepare(owner, "hi");
  assert.equal(request.owner, owner.toLowerCase());
  let release;
  const { m: slow } = makeManager({ wait: () => new Promise((resolve) => { release = resolve; }), daa: async () => 1n });
  const first = await slow.prepare(owner, "hi");
  const going = slow.start(first);
  assert.ok(going, "marked as going at once");
  assert.equal(slow.start(first), null, "two in one turn can't both go (L5)");
  await assert.rejects(slow.prepare(owner, "again"), (e) => e.code === "anotherWaiting", "another while one waits (M3)");
  assert.ok(slow.isRunning());
  await assert.rejects(m.prepare(asker, "me"), (e) => e.code === "ownLink");
  release?.();
});

await test("the waiting request is per account, keeps its first day, and a failed read or a missing DAA waits (L8, L9, L10)", async () => {
  const storage = memoryStorage();
  const since = Date.now() - 3_600_000;
  storage.setItem("kachat-gift-request-pending-v1", JSON.stringify({ account: asker.toLowerCase(), owner: owner.toLowerCase(), message: "m", since }));
  let reads = 0, daaReads = 0, waits = 0;
  const asked = [];
  const { m, sent } = makeManager({
    storage, onAsked: (o, a) => asked.push([o, a]),
    utxos: async () => { reads += 1; if (reads === 1) throw new Error("blip"); return [coin(200_000_000)]; },
    daa: async () => { daaReads += 1; if (daaReads === 1) throw new Error("no score"); return 100_000n; },
    wait: async () => { waits += 1; },
  });
  assert.equal(m.pending().since, since, "moved to its account's key");
  assert.equal(storage.getItem("kachat-gift-request-pending-v1"), null);
  const request = await m.resumePending();
  const seen = [];
  const sending = m.start(request, { onWait: (next) => seen.push(next) });
  // while it waits, its first time stays
  const txId = await sending;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].txId, txId);
  assert.ok(waits >= 2, "the failed read and the missing score each waited");
  assert.equal(seen[0], null, "no countdown from a missing score");
  assert.deepEqual(asked, [[owner.toLowerCase(), asker.toLowerCase()]], "the link's owner joins the chat list");
  assert.equal(m.pending(), null);
  // another account's waiting request isn't this one's
  storage.setItem(`kachat-gift-request-pending-v2:${other.toLowerCase()}`, JSON.stringify({ account: other.toLowerCase(), owner: owner.toLowerCase(), message: "x", since: Date.now() }));
  assert.equal(m.pending(), null);
});

await test("the Ask screen hands a far-off turn to the countdown and closes; the toast's words", () => {
  assert.match(screens, /if \(turnAt && turnAt - Date\.now\(\) > 5_000\) \{\n\s+if \(!startGiftRequestCountdown\(request, turnAt\)\)/);
  assert.match(screens, /leftUnopened = false;\n\s+screen\.close\(\);\n\s+return;/);
  for (const words of ["Request your gift in ", "Sending your gift request…", "Gift request sent", "Your gift request goes out the next time you open K.",
    "Your other gift request is still waiting for its turn. Try again once it's sent."]) assert.ok(screens.includes(words) || read("ui/gift-request-manager.js").includes(words), words);
  assert.match(screens, /hideCountdownAfter\(4_000\)/);
  assert.match(screens, /hideCountdownAfter\(6_000\)/);
  assert.match(read("ui/gift-requests.css"), /position: fixed; left: 50%; bottom: calc\(max\(var\(--dock-inset, 0px\), 72px\)/);
  assert.match(read("ui/gift-requests.css"), /pointer-events: none;/);
  assert.match(app, /\/\/ counted down above the dock, as when it was asked \(K 1e8a5e22\)\n\s+void resumeGiftRequest\(\);/);
  // kept through Log Out, gone with the account
  assert.doesNotMatch(fnSource(app, "performLogout"), /giftRequestManager\?\.forgetAccount/);
  assert.match(fnSource(app, "removeSavedAccountFromDevice"), /giftRequestManager\?\.forgetAccount\(address\)/);
});

await test("the link's owner joins the chat list, accepted, unless blocked or deleted (L11)", () => {
  const add = fnSource(app, "addGiftRequestOwnersChat");
  assert.match(add, /if \(isChatBlocked\(address\) \|\| loadDeletedContactAddresses\(\)\.has\(address\)\) return;/);
  assert.match(add, /acceptChat\(address\);/);
  assert.match(add, /nameIsCustom: false/);
  assert.match(app, /onAsked: addGiftRequestOwnersChat,/);
});

await test("the pot takes no less than a request needs (L3); a request's gift is titled Gift Kaspa", () => {
  assert.match(app, /if \(sendKaspaGiftRequestPot && BigInt\(amount\) < GIFT_REQUEST_LEAST \+ GIFT_REQUEST_MAX_FEE\)/);
  assert.equal(Number(GIFT_REQUEST_LEAST + GIFT_REQUEST_MAX_FEE) / 1e8, 0.1025);
  assert.match(screens, /giftRequestPot: true, onSubmitted: \(\) => manager\.addedToPot\(\)/);
  assert.match(screens, /title: "Gift Kaspa",/);
});

// MARK: - Gifts

await test("returned only once the chain shows it; a take-back by hand is silent in the push (M11, M13)", () => {
  const gifts = read("ui/gift-manager.js");
  assert.doesNotMatch(gifts, /sompi: next\.sompi, at: now\(\)/);
  assert.match(gifts, /if \(entry === "open" && gift\.senderAddress === owner\) deps\.noteTakenBack\?\.\(transaction\.txId\);/);
  const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map, Date };
  sandbox.self = sandbox;
  vm.runInNewContext(read("public/sw-push.js"), sandbox);
  const { notificationFromPush } = sandbox.KaChatPushMap;
  const ME = "kaspa:qqme", LINK = "kaspa:ppgift";
  const push = (mirror, tx = "AB12") => notificationFromPush({ type: "gift_opened", tx_id: tx, address: LINK, taken: "500000000", outputs: [{ address: ME, amount: "499990000" }] },
    { account: ME, unit: "KAS", names: {}, giftLinks: { [LINK]: "gift" }, ...mirror });
  assert.equal(push({}).title, "Your gift has returned", "its time ran out");
  assert.equal(push({ giftTakenBack: ["ab12"] }).suppress, true, "taken back by hand here");
  assert.equal(push({ giftExpiries: { [LINK]: Date.now() + 3_600_000 } }).suppress, true, "back before its end: by hand");
  assert.equal(push({ giftExpiries: { [LINK]: Date.now() - 60_000 } }).suppress, false);
  assert.match(app, /giftTakenBack: giftTakenBackForPush\(\),\n\s+giftExpiries: giftExpiriesForPush\(\),/);
});

await test("gift banners follow the sound switch (M12); one return time on every screen (L4); Back from From (L12); a failed check stops (L13)", () => {
  assert.equal((app.match(/silent: giftBannerSilent\(\)/g) || []).length, 3);
  assert.match(read("ui/gift-screens.js"), /export const giftYoursAgainAt = \(expiresAt\) => Number\(expiresAt\) \+ 180_000;/);
  assert.match(read("ui/gift-screens.js"), /Yours again on \$\{giftShortDay\(giftYoursAgainAt\(item\.expiresAt\)\)\}/);
  assert.match(app, /step === "from" && sendKaspaGift\.amountSeen \? "amount" : null;/);
  assert.match(app, /if \(used == null\) throw new Error\("Couldn't reach the network\. Try again in a moment\."\);/);
});

// MARK: - Chats, wallet, Posts

await test("a link card in a chat shows its choices; Posts' cards open; no Copy Link for a Nextcloud share; a phone's double-tap waits (M9, L16, L18)", () => {
  const card = fnSource(app, "buildRichLinkCard");
  assert.match(card, /const host = card\.closest\("\.k-link-choices"\);\n\s+if \(typeof host\?\.kLinkChoices !== "function"\) return;/);
  assert.match(app, /closest\?\.\("a\.message-link, a\.message-link-card"\)/);
  assert.match(app, /offerLinkChoices\(card, \(\) => card, \(\) => startReplyTo\(message\.id\)\);/);
  assert.match(app, /offerLinkChoices\(card, \(\) => card, \(\) => startGroupReply\(message\)\);/);
  assert.match(app, /isNextcloudShareLink\(url\) \? null : \{ label: "Copy Link"/);
  assert.match(fnSource(app, "offerLinkChoices"), /host\.addEventListener\("touchstart", second, \{ once: true, passive: true \}\);/);
});

await test("an unknown balance is \"--\" with no tag (L2)", async () => {
  const SK = await import("../ui/send-kaspa-components.js");
  const rows = SK.ownAddressListRows({ chatting: { address: "kaspa:qqc", balanceSompi: null }, spending: [{ index: 1, address: "kaspa:qq1", balanceSompi: null }, { index: 2, address: "kaspa:qq2", balanceSompi: 0n }] });
  assert.equal(rows.chatting[0].balanceSompi, null);
  assert.equal(rows.spending[0].balanceSompi, null);
  assert.equal(rows.spending[1].balanceSompi, 0n);
  const src = read("ui/send-kaspa-components.js");
  assert.match(src, /\$\{esc\(known \? formatSompiPlain\(r\.balanceSompi\) : "--"\)\}/);
  assert.match(src, /const toProbe = rows\.filter\(\(r\) => r\.balanceSompi != null && !used\.has\(r\.address\)\);/);
});

await test("a room's saved cache keeps a voice note's parts together (H1)", () => {
  const part = (i, n = 3) => JSON.stringify({ mimeType: "audio/webm", voicePart: { id: "ab".repeat(16), index: i, count: n }, data: "x".repeat(400) });
  const rows = [1, 2, 3].map((i) => ({ txId: `t${i}`, senderAddress: "kaspa:qqs", content: part(i), blockTime: i }))
    .concat(Array.from({ length: 5 }, (_, i) => ({ txId: `p${i}`, senderAddress: "kaspa:qqs", content: "hello", blockTime: 10 + i })));
  const sizes = rows.map((row) => JSON.stringify(row).length + 1);
  // room for everything but the oldest part
  const roomMax = sizes.reduce((a, b) => a + b, 0) - sizes[0];
  const kept = roomCacheForStorage({ r: rows }, { roomMax, totalMax: 10_000_000 }).r.map((row) => row.txId);
  assert.ok(!kept.includes("t2") && !kept.includes("t3"), "the rest of its parts went with it");
  assert.ok(kept.includes("p0"));
});

await test("a REST answer that isn't a list is a failed read (L26)", async () => {
  const history = createChainHistory({ sleep: async () => {}, restBase: () => "https://rest.test", fetchImpl: async () => new Response(JSON.stringify({ error: "x" }), { status: 200 }) });
  const read = history.chainTransactions || history.transactions || Object.values(history).find((v) => typeof v === "function");
  await assert.rejects(Promise.resolve().then(() => history.chainTransactions("kaspa:qqx")), /couldn't be read/);
  void read;
});

await test("Portfolio's 24h has no base from an old saved copy (M1)", () => {
  const ctx = vm.createContext({});
  vm.runInContext(fnSource(read("ui/portfolio.js"), "computeTodayChange"), ctx);
  const now = 10 * 86_400_000;
  assert.equal(ctx.computeTodayChange([[now - 3 * 86_400_000, 100], [now - 3_600_000, 120]], { now }), null, "the series stops days back");
  assert.equal(Math.round(ctx.computeTodayChange([[now - 86_400_000 - 600_000, 100], [now - 3_600_000, 120]], { now }).percent), 20);
});

await test("the open post's pinned copy wins (M15); a stuck part group is fetched again once (L20); links wait for their account (L23); an early post notification waits (L24)", () => {
  assert.match(fnSource(posts, "findPost"), /if \(threadStack\.includes\(id\) && openedPosts\.has\(id\)\) return openedPosts\.get\(id\);/);
  const refetch = fnSource(app, "scheduleIncompletePartsRefetch");
  assert.match(refetch, /if \(Date\.now\(\) - first < 60_000\) continue;/);
  assert.match(refetch, /incompletePartsAttempted\.add\(cluster\.noteKey\);/);
  assert.match(app, /else scheduleIncompletePartsRefetch\(conversationEntry\);/);
  assert.match(fnSource(app, "dropPendingLinksOfAccount"), /\?\.owner\) sessionStorage\.removeItem\(key\)/);
  assert.match(fnSource(app, "performLogout"), /dropPendingLinksOfAccount\(\);/);
  assert.match(posts, /if \(!deps\) \{ pendingNotificationPost = txId \|\| null; return; \}/);
});

await test("User Info: clearing an address-only name doesn't offer Save (L17); the fund button wraps", () => {
  assert.match(app, /chatInfoNameInput\.value = ""; chatInfoShownName = ""; syncChatInfoSave\(\);/);
  assert.match(read("ui/styles.css"), /\.toolbar-balance\.toolbar-fund \[data-toolbar-balance-value\] \{[^}]*white-space: normal; text-align: center;[^}]*-webkit-line-clamp: 2;/);
  assert.match(read("index.html"), /styles\.css\?v=511/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
