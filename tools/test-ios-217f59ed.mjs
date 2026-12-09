// K 217f59ed (5.5.1), the parts Desktop shares:
// - Wallet's eye hides the top bar's balance, Assets' worth and Portfolio's value, never Kaspa's price; kept on this
//   device, apart from Portfolio's own eye.
// - Gift, invite and referral links in a post are K's own cards (who it's from, Open / Ask for a Gift, Opened / Expired
//   as the node says, a gift's amount only to its giver); profile and post links are the chats' card. In the composer too.
// - Repost on a plain repost's row reposts the post it reposted; the feed shows one row per person per reposted post.
//
//   node tools/test-ios-217f59ed.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { giftCardText, inviteCardText, giftAskCardText, covenantPersonName } from "../ui/kapost-covenant-cards.js";
import { repostSubjectOf, presentingReposts } from "../ui/kaposts-repost-origins.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), posts = read("ui/kaposts.js"), html = read("index.html");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const kasText = (sompi) => `${Number(sompi) / 1e8} KAS`;

await test("Wallet: an eye beside Refresh, kept on this device", () => {
  assert.match(html, /<button class="chatting-address-back wallet-eye" type="button" data-wallet-eye aria-label="Hide amounts"/);
  assert.match(app, /const WALLET_VALUES_HIDDEN_KEY = "kachat-wallet-values-hidden";/);
  assert.match(app, /localStorage\.setItem\(WALLET_VALUES_HIDDEN_KEY, walletValuesHidden \? "1" : "0"\)/);
  assert.notEqual(app.indexOf("WALLET_VALUES_HIDDEN_KEY"), app.indexOf("kachat-portfolio-hide-amounts"));
});
await test("Wallet's eye masks the top bar over Wallet, Assets' worth and Portfolio's value", () => {
  assert.match(app, /masked \|\|= toolbarBalanceScreen === "wallet" && walletValuesHidden;/);
  assert.match(app, /if \(walletValuesHidden && !IS_TESTNET\) \{ el\.textContent = WALLET_MASKED; return; \}/);
  assert.match(app, /value\.textContent = text && walletValuesHidden \? WALLET_MASKED : text;/);
  // Kaspa's price card (ui/portfolio.js renderWalletPrice) is never touched by it
  assert.doesNotMatch(read("ui/portfolio.js"), /walletValuesHidden/);
});

await test("a gift card: someone else's, from a named giver, still there", () => {
  const card = giftCardText({ kind: "waiting", sompi: 500_000_000n }, { isOwn: false, name: "@alice", openedHere: false, kasText });
  assert.deepEqual(card, { title: "From @alice", detail: "The first to open it gets it.", button: "Open", live: true });
});
await test("a gift card: the amount only to its giver", () => {
  const own = giftCardText({ kind: "waiting", sompi: 500_000_000n }, { isOwn: true, name: null, openedHere: false, kasText });
  assert.deepEqual(own, { title: "5 KAS", detail: "This is your own gift link. Nobody has opened it yet.", button: "View", live: true });
  const theirs = giftCardText({ kind: "waiting", sompi: 500_000_000n }, { isOwn: false, name: null, openedHere: false, kasText });
  assert.ok(!JSON.stringify(theirs).includes("KAS"));
  assert.equal(theirs.title, "The first to open it gets it.");
});
await test("a gift card: Opened, Expired and Checking as the node says", () => {
  assert.deepEqual(giftCardText({ kind: "opened", sompi: 1n }, { isOwn: false, name: "@bob", openedHere: true, kasText }),
    { title: "From @bob", detail: "It's yours. It's on your Chatting Address.", button: "Opened", live: false });
  assert.deepEqual(giftCardText({ kind: "opened" }, { isOwn: false, name: null, openedHere: false, kasText }),
    { title: "This gift has already been opened.", detail: null, button: "Opened", live: false });
  assert.deepEqual(giftCardText({ kind: "returned" }, { isOwn: false, name: null, openedHere: false, kasText }),
    { title: "This gift wasn't opened in time, so it went back.", detail: null, button: "Expired", live: false });
  assert.deepEqual(giftCardText({ kind: "unknown" }, { isOwn: false, name: null, openedHere: false, kasText }),
    { title: "The first to open it gets it.", detail: "Checking…", button: "Open", live: true });
  assert.equal(giftCardText({ kind: "empty" }, { isOwn: false, name: "@c", openedHere: false, kasText }).detail, "This gift is still on its way. Give it a moment.");
});
await test("an invite card: your own, someone's, opened", () => {
  assert.deepEqual(inviteCardText({ kind: "waiting" }, { isOwn: true, name: null, openedHere: false }),
    { title: "This is your own invite. Send it to someone new.", detail: null, button: "View", live: true });
  assert.deepEqual(inviteCardText({ kind: "waiting" }, { isOwn: false, name: "@dan", openedHere: false }),
    { title: "From @dan", detail: "For someone new. The first to open it gets it.", button: "Open", live: true });
  assert.deepEqual(inviteCardText({ kind: "opened" }, { isOwn: false, name: null, openedHere: false }),
    { title: "This invite has already been opened.", detail: null, button: "Opened", live: false });
  assert.equal(inviteCardText({ kind: "returned" }, { isOwn: false, name: "@e", openedHere: false }).button, "Expired");
});
await test("a referral card: whose it is and Ask for a Gift; your own says View", () => {
  assert.deepEqual(giftAskCardText({ isOwn: false, name: "@fay" }), { title: "@fay", detail: "New to K? Ask them for a gift.", button: "Ask for a Gift", live: true });
  assert.equal(giftAskCardText({ isOwn: true, name: "Me" }).button, "View");
});
await test("who a card names: the post's own name for its author, else yours for them, else their username", () => {
  const naming = { author: "kaspa:qa", authorName: "Alice", savedName: (a) => (a === "kaspa:qb" ? "Bobby" : null), cachedName: (a) => (a === "kaspa:qc" ? "@carol" : null) };
  assert.equal(covenantPersonName("KASPA:QA", naming), "Alice");
  assert.equal(covenantPersonName("kaspa:qb", naming), "Bobby");
  assert.equal(covenantPersonName("kaspa:qc", naming), "@carol");
  assert.equal(covenantPersonName("kaspa:qd", naming), null);
});
await test("posts: K's share links are cards in the post and the composer, the link out of the text", () => {
  assert.match(app, /const KAPOST_K_LINK_KINDS = new Set\(\["gift", "invite", "giftAsk", "profile", "kapost"\]\);/);
  assert.match(app, /kLinkIn: kaPostKLinkIn,\n\s*buildKaPostKCard,/);
  assert.match(app, /return kaPostCovenantCard\(link, \{ author, authorName, interactive \}\);/);
  assert.match(posts, /const kLink = deps\.kLinkIn\?\.\(textBeforeK\) \|\| null;\n\s*const textWithoutCards = kLink \? kLink\.bodyText : textBeforeK;/);
  assert.match(posts, /\$\{kLink \? kLinkHolderHtml\(kLink\.raw, post\.posterAddress, name\) : ""\}/);
  assert.match(posts, /function fillSiteLinkCards\(root\) \{\n\s*fillKLinkCards\(root\);/);
  assert.match(posts, /renderComposerRoomCard\(\);\n\s*renderComposerKCard\(\);/);
});
await test("posts: the link finder takes the link out of the text (run as it ships)", () => {
  const start = app.indexOf("function kaPostKLinkIn(");
  const end = app.indexOf("\n}\n", start) + 2;
  const parse = (raw) => (/\/gift\//.test(raw) ? { kind: "gift" } : /\/broadcast\//.test(raw) ? { kind: "broadcast" } : null);
  const kaPostKLinkIn = new Function("INTERNAL_LINK_IN_TEXT_RE", "trimLinkPunctuation", "parseKaChatInternalLink", "KAPOST_K_LINK_KINDS",
    `${app.slice(start, end)}; return kaPostKLinkIn;`)(/https?:\/\/share\.kdigitalfreedom\.app\/(?:gift|broadcast)\/[^\s]+/i,
    (url) => url.replace(/[.,;:!?)\]}'"]+$/, ""), parse, new Set(["gift", "invite", "giftAsk", "profile", "kapost"]));
  const found = kaPostKLinkIn("A gift for the first one:\nhttps://share.kdigitalfreedom.app/gift/abc123.");
  assert.equal(found.raw, "https://share.kdigitalfreedom.app/gift/abc123");
  assert.equal(found.bodyText, "A gift for the first one:\n.");
  // a room's link is drawn by its own card, so it's passed over for a gift link after it
  const after = kaPostKLinkIn("https://share.kdigitalfreedom.app/broadcast/kaspa then https://share.kdigitalfreedom.app/gift/xyz");
  assert.equal(after.raw, "https://share.kdigitalfreedom.app/gift/xyz");
  assert.equal(kaPostKLinkIn("no links here"), null);
});

const post = (over) => ({ id: over.id || "p", remoteId: over.remoteId ?? null, posterAddress: over.by || "kaspa:a", posterPubkey: over.pubkey || "02aa", text: over.text ?? "", poll: null, quoted: over.quoted ?? null });
await test("Repost on a plain repost's row acts on the post it reposted", () => {
  const original = { remoteId: "orig", text: "hello", posterAddress: "kaspa:o", posterPubkey: "02oo" };
  const repost = post({ remoteId: "rp1", quoted: original });
  assert.deepEqual(repostSubjectOf(repost), { id: "orig", pubkey: "02oo" });
  // a quote with words, or any other post, is itself
  assert.deepEqual(repostSubjectOf(post({ remoteId: "q1", text: "look", quoted: original, pubkey: "02qq" })), { id: "q1", pubkey: "02qq" });
  assert.deepEqual(repostSubjectOf(post({ remoteId: "x", pubkey: "02xx" })), { id: "x", pubkey: "02xx" });
});
await test("a repost of a repost acts on the first post with words, once it's found", () => {
  const middle = { remoteId: "mid", text: "", posterAddress: "kaspa:m", posterPubkey: "02mm" };
  const repost = post({ remoteId: "rp2", quoted: middle });
  assert.deepEqual(repostSubjectOf(repost), { id: "mid", pubkey: "02mm" });
  assert.deepEqual(repostSubjectOf(repost, { remoteId: "orig", text: "hi", posterPubkey: "02oo" }), { id: "orig", pubkey: "02oo" });
});
await test("the feed: each reposted post shows once (K 1d15c7e6 draws it as the post, under the newest reposter)", () => {
  const original = { remoteId: "orig", text: "hello", posterAddress: "kaspa:o", posterPubkey: "02oo" };
  const list = [
    post({ id: "new", remoteId: "r3", by: "kaspa:a", quoted: original }),
    post({ id: "other", remoteId: "r2", by: "kaspa:b", quoted: original }),
    post({ id: "old", remoteId: "r1", by: "kaspa:A", quoted: original }),
    post({ id: "quote", remoteId: "q", by: "kaspa:a", text: "my words", quoted: original }),
    post({ id: "plain", remoteId: "orig", by: "kaspa:o" }),
  ];
  const shown = presentingReposts(list);
  assert.deepEqual(shown.map((p) => p.id), ["plain", "quote"]);
  assert.equal(shown[0].repostedBy.address, "kaspa:a");
});
await test("Repost and Undo Repost send for the subject, and every row standing for it moves together", () => {
  assert.match(posts, /const subject = repostSubject\(findPost\(target\.id\) \|\| target\);/);
  assert.match(posts, /submitKaPostUnquote\(\{ engine: deps\.engine, contentId: subject\.id \}\)/);
  assert.match(posts, /submitKaPostQuote\(\{ engine: deps\.engine, text: "", contentId: subject\.id, quotedAuthorPubkey: subject\.pubkey \}\)/);
  assert.match(posts, /mutateRepostSubject\(subject\.id, \(p\) => restoreKaPostRepost\(p, wasReposted\)\);/);
  assert.match(posts, /const combined = presentedReposts\(unhidden\);/);
  // the quoted post's key comes along, from the indexer and from the chain
  assert.match(posts, /posterPubkey: post\.quote\.referencedSenderPubkey,/);
  assert.match(posts, /timestamp: q\.blockTimeMillis, posterPubkey: q\.authorPubkey \};/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
