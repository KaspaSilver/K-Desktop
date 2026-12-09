// K 1d15c7e6 (5.5.1 (4)): reposts drawn as X draws them. A plain repost's row is the post it reposted (its author,
// words, counts and time; every action acts on it) under "Alice reposted" / "You reposted", which opens the reposter.
// Its full copy is the list's own, else fetched once, else built from the repost's quote. Each post shows once per
// list. Feeds (after Following's filter) and profiles' Posts; a quote with words stays a quote card.
//
//   node tools/test-ios-1d15c7e6.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { presentingReposts, repostOriginalsWanted, isPlainRepostRow } from "../ui/kaposts-repost-origins.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const posts = read("ui/kaposts.js"), css = read("ui/kaposts-conversation.css");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

const row = (o) => ({ id: o.id || `remote-${o.remoteId}`, remoteId: o.remoteId ?? null, posterAddress: o.by || "kaspa:a",
  posterPubkey: o.pubkey || "02aa", text: o.text ?? "", poll: o.poll ?? null, quoted: o.quoted ?? null, timestamp: o.at ?? 1000,
  likes: o.likes ?? 0, comments: [] });
const ref = (remoteId, text, by = "kaspa:o") => ({ remoteId, text, posterAddress: by, posterPubkey: "02oo", timestamp: 500 });

await test("a plain repost is drawn as the post it reposted, under its reposter", () => {
  const list = [row({ remoteId: "r1", by: "kaspa:alice", quoted: ref("orig", "hello"), at: 2000 })];
  const [shown] = presentingReposts(list);
  assert.equal(shown.remoteId, "orig");
  assert.equal(shown.id, "remote-orig");
  assert.equal(shown.text, "hello");
  assert.equal(shown.posterAddress, "kaspa:o");
  assert.equal(shown.timestamp, 500);
  assert.deepEqual(shown.repostedBy, { address: "kaspa:alice", pubkey: "02aa", repostId: "r1", at: 2000 });
});

await test("its full copy: the list's own first, else the fetched one, else a stand-in", () => {
  const own = row({ remoteId: "orig", by: "kaspa:o", text: "hello", likes: 7 });
  const repost = row({ remoteId: "r1", quoted: ref("orig", "hello") });
  assert.equal(presentingReposts([repost, own])[0].likes, 7);
  const fetched = new Map([["orig", { ...own, likes: 9 }]]);
  assert.equal(presentingReposts([repost], { originals: fetched })[0].likes, 9);
  let built = 0;
  const standIn = (origin) => { built += 1; return { id: `remote-${origin.remoteId}`, remoteId: origin.remoteId, posterAddress: origin.posterAddress, text: origin.text, likes: 0 }; };
  assert.equal(presentingReposts([repost], { standIn })[0].likes, 0);
  assert.equal(built, 1);
});

await test("each post shows once, where it first shows; the lists' own posts are never changed", () => {
  const own = row({ remoteId: "orig", by: "kaspa:o", text: "hello" });
  const list = [
    row({ remoteId: "r3", by: "kaspa:a", quoted: ref("orig", "hello") }),
    row({ remoteId: "r2", by: "kaspa:b", quoted: ref("orig", "hello") }),
    row({ remoteId: "q", by: "kaspa:a", text: "my words", quoted: ref("orig", "hello") }),
    own,
    row({ remoteId: "q", by: "kaspa:a", text: "my words", quoted: ref("orig", "hello") }),
  ];
  const shown = presentingReposts(list);
  assert.deepEqual(shown.map((p) => p.remoteId), ["orig", "q"]);
  assert.equal(shown[0].repostedBy.address, "kaspa:a");
  assert.equal(own.repostedBy, undefined);
  // a quote with words stays a quote card
  assert.equal(shown[1].repostedBy, undefined);
});

await test("a repost of a repost waits until its post is known, then folds", () => {
  const middle = ref("mid", "", "kaspa:m");
  const list = [row({ remoteId: "r1", quoted: middle })];
  assert.equal(presentingReposts(list)[0].remoteId, "r1");
  const shown = presentingReposts(list, { cachedOriginOf: () => ref("orig", "hello") });
  assert.equal(shown[0].remoteId, "orig");
});

await test("a muted or blocked author's reposted post is gone; a poll or words aren't a repost", () => {
  const list = [row({ remoteId: "r1", quoted: ref("orig", "hello", "kaspa:muted") })];
  assert.deepEqual(presentingReposts(list, { isHidden: (a) => a === "kaspa:muted" }), []);
  assert.equal(isPlainRepostRow(row({ remoteId: "p", quoted: ref("o", "x"), poll: { options: ["a", "b"] } })), false);
  assert.equal(isPlainRepostRow(row({ remoteId: "p", text: "hi", quoted: ref("o", "x") })), false);
  assert.equal(isPlainRepostRow({ ...row({ remoteId: "p", quoted: ref("o", "x") }), repostedBy: { address: "kaspa:a" } }), false);
});

await test("the copies to fetch: reposted posts the list doesn't hold and nothing already known", () => {
  const list = [
    row({ remoteId: "r1", quoted: ref("a1", "x") }),
    row({ remoteId: "r2", quoted: ref("a1", "x") }),
    row({ remoteId: "r3", quoted: ref("held", "y") }),
    row({ remoteId: "held", text: "y" }),
    row({ remoteId: "r4", quoted: ref("known", "z") }),
    row({ remoteId: "r5", quoted: ref("mid", "") }),
  ];
  assert.deepEqual(repostOriginalsWanted(list, { known: (id) => id === "known" }), ["a1"]);
  assert.deepEqual(repostOriginalsWanted(list, { known: (id) => id === "known", cachedOriginOf: (q) => (q.remoteId === "mid" ? ref("deep", "w") : null) }), ["a1", "deep"]);
});

await test("Desktop draws it: feeds after Following's filter, profiles' Posts, the line opens the reposter", () => {
  assert.match(posts, /if \(activeFeedTab === "following"\) return presentedReposts\(unhidden\.filter\(\(p\) => prefs\.following\.includes\(p\.posterAddress\)\)\);/);
  assert.match(posts, /const combined = presentedReposts\(unhidden\);/);
  assert.match(posts, /panel\.tab === "replies" \? feedItems : presentedReposts\(feedItems\)/);
  assert.match(posts, /\$\{repostLineHtml\(post\)\}\n      \$\{avatarHtml\}/);
  assert.match(posts, /"You reposted" : `\$\{posterName\(by\.address\)\} reposted`/);
  assert.match(posts, /const reposterTap = event\.target\.closest\("\[data-kaposts-reposter\]"\);/);
  assert.match(posts, /openProfileFromTap\(address, reposterTap\.dataset\.kapostsReposterPubkey \|\| null\)/);
  // actions find the copies the rows stand for, and an account switch forgets them
  assert.match(posts, /\.\.\.repostOriginals\.values\(\), \.\.\.repostStandIns\.values\(\)\];/);
  assert.match(posts, /repostOriginals\.clear\(\);\n  repostStandIns\.clear\(\);\n  repostOriginalsFetching\.clear\(\);/);
  assert.match(posts, /fetchPost\(\{ engine: deps\.engine, id \}\)/);
  assert.match(css, /\.kaposts-cell\.reposted \{ flex-wrap: wrap;/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
