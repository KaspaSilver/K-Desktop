// K e15d1503: a click on a link in any chat lifts the message with Open Link, Copy Link and Reply (never opens it by
// itself); "Your gift has returned" (app and push); the invite screen says when a check runs long; the post a thread
// opens on stays findable through a feed reload; the portfolio cards and the Value chart share one 24-hour figure; the
// gift request screen asks for the username again. (K's guide fix and the red Delete were already how Desktop works.)
//
//   node tools/test-ios-e15d1503.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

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
const app = read("ui/app.js"), rooms = read("ui/broadcasts.js"), posts = read("ui/kaposts.js"), portfolio = read("ui/portfolio.js");
const gifts = read("ui/gift-manager.js"), push = read("public/sw-push.js"), invites = read("ui/invite-screens.js"), asks = read("ui/gift-request-screens.js");

await test("a click on a chat's link: its choices, in private, group and public chats", () => {
  assert.match(app, /const host = anchor\.closest\("\.k-link-choices"\);\n      if \(typeof host\?\.kLinkChoices !== "function"\) return;\n      event\.preventDefault\(\);\n      host\.kLinkChoices\(event\);/);
  assert.match(app, /if \(\(anchor\.classList\.contains\("message-link"\) \|\| anchor\.classList\.contains\("message-link-card"\)\) && anchor\.closest\("\.k-link-choices"\)\) return;/, "the in-app router waits for Open Link");
  assert.match(app, /offerLinkChoices\(bubble, \(\) => bubble, directReplyAction\(conversationEntry, message\)\);/);
  assert.match(app, /offerLinkChoices\(bubble, \(\) => bubble, groupReplyAction\(message\)\);/);
  assert.match(rooms, /if \(deps\.openLinkActions\?\.\(held\(\), event, linkReply\)\) return;/, "a right-click on a room's link");
  assert.match(rooms, /deps\.offerLinkChoices\?\.\(el, held, linkReply\);/);
  assert.match(app, /const anchor = event\.target\?\.closest\?\.\("a\.message-link, a\.message-link-card"\);/);
  for (const words of ['label: "Open Link"', 'label: "Copy Link"', 'label: "Reply", hint: "Reply to this message instead."']) assert.ok(app.includes(words), words);
});

await test("a gift that came home: \"Your gift has returned\", in the bell and as a banner, once", () => {
  assert.ok(!app.includes("Your gift came back"));
  assert.match(app, /recordBack: announceGiftReturned,/);
  assert.match(app, /const title = byHand \? "Your gift was returned" : "Your gift has returned";/);
  assert.match(app, /tag: `kachat-gift-returned-\$\{txId\}`, key: txId, route: \{ kind: "gifts" \}/);
  // said once the chain shows it, from refresh, never at the take-back's send (K audit 2026-12-06 M13)
  assert.doesNotMatch(gifts, /sompi: next\.sompi, at: now\(\), txId: transaction\.txId/);
  assert.match(gifts, /deps\.recordBack\?\.\(\{ id: `gift-back-\$\{address\}`, sompi, at, txId:/);
});

await test("the push: a gift back on your own address says it has returned; an invite says it's back in the pot", () => {
  const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
  sandbox.self = sandbox;
  vm.runInNewContext(push, sandbox);
  const { notificationFromPush } = sandbox.KaChatPushMap;
  const ME = "kaspa:qqme", LINK = "kaspa:ppgift", INVITE = "kaspa:ppinvite", POT = "kaspa:pppot";
  const mirror = { account: ME, unit: "KAS", names: {}, giftLinks: { [LINK]: "gift", [INVITE]: "invite" }, invitePot: POT };
  const at = (address, to, extra = {}) => notificationFromPush({ type: "gift_opened", tx_id: "CD34", address, taken: "250000000", outputs: [{ address: to, amount: "249990000" }], ...extra }, mirror);
  const home = at(LINK, ME);
  assert.equal(home.title, "Your gift has returned");
  assert.equal(home.options.body, "Nobody opened your gift link, so 2.5 KAS is yours again.");
  assert.equal(home.options.data.key, "cd34");
  assert.equal(home.options.data.route.kind, "gifts");
  assert.equal(at(LINK, ME, { taken: undefined }).options.body, "Nobody opened your gift link, so KAS is yours again.", "no amount: never 0");
  assert.equal(at(INVITE, ME).suppress, true);
  assert.equal(at(INVITE, POT).title, "Your invite was canceled", "said since K 03fbc59c");
  assert.equal(at(LINK, POT).suppress, true);
  assert.equal(at(LINK, ME, { address: LINK }).suppress, false);
});

await test("the invite screen says when its check runs long", () => {
  assert.ok(invites.includes("Still checking. If this doesn't change, check your connection."));
  assert.match(invites, /const slowTimer = window\.setTimeout\(\(\) => \{ isSlow = true; if \(screen\.open\) screen\.update\(\); \}, 15_000\);/);
  assert.match(invites, /window\.clearTimeout\(slowTimer\);/);
});

await test("the post a thread opens on stays findable through a reload", () => {
  const ctx = vm.createContext({ localPosts: [], remotePosts: [], myContentPosts: [], activePanel: null, threadChains: new Map(), threadStack: ["p1"] });
  vm.runInContext(`const openedPosts = new Map();\n${fnSource(posts, "pinOpenedPost")}\n${fnSource(posts, "allPostLists")}\n${fnSource(posts, "findPostWhere")}\n${fnSource(posts, "findPost")}`, ctx);
  const post = { id: "p1", comments: [] };
  vm.runInContext("remotePosts = [post]", Object.assign(ctx, { post }));
  vm.runInContext("pinOpenedPost(post)", ctx);
  vm.runInContext("remotePosts = []", ctx); // the feed's reload
  assert.equal(vm.runInContext("findPost('p1')", ctx), post);
  // pins go once off the thread stack (K audit 2026-12-06 L22); the open one's pinned copy wins (M15)
  const reloaded = { id: "p1", comments: [] };
  vm.runInContext("remotePosts = [reloaded]", Object.assign(ctx, { reloaded }));
  assert.equal(vm.runInContext("findPost('p1')", ctx), post, "the pinned copy, with its replies, wins while open");
  vm.runInContext(`pinOpenedPost({ id: "x1", comments: [] })`, ctx);
  assert.equal(vm.runInContext("openedPosts.has('x1') && openedPosts.has('p1')", ctx), true);
  vm.runInContext(`threadStack = ["x2"]; pinOpenedPost({ id: "x2", comments: [] })`, ctx);
  assert.equal(vm.runInContext("[...openedPosts.keys()].join()", ctx), "x2", "the closed ones' pins went");
  assert.match(posts, /pinOpenedPost\(post\);\n  threadStack\.push\(post\.id\);/);
  assert.match(posts, /stashedFeeds\.clear\(\);\n  openedPosts\.clear\(\);/, "emptied on an account switch");
  assert.match(posts, /walk\(\[\.\.\.openedPosts\.values\(\)\]\);/, "kept current");
});

await test("one 24-hour figure: now's value at the live price against 24 hours ago", () => {
  const ctx = vm.createContext({});
  vm.runInContext(fnSource(portfolio, "computeTodayChange"), ctx);
  const now = 10 * 86_400_000;
  const points = [[now - 2 * 86_400_000, 100], [now - 86_400_000 - 1, 200], [now - 3_600_000, 250]];
  assert.deepEqual({ ...ctx.computeTodayChange(points, { now }) }, { amount: 50, percent: 25 }, "no live value: the last sample");
  assert.deepEqual({ ...ctx.computeTodayChange(points, { currentValue: 300, now }) }, { amount: 100, percent: 50 }, "the value shown now");
  assert.equal(ctx.computeTodayChange([[now - 3_600_000, 5]], { now }), null, "nothing a day back");
  assert.match(portfolio, /changePercent: \(rangeDays === 1 \? activeTodayChangePercent\(summary\) : null\) \?\? rangeChange\(valuePoints\)\?\.percent \?\? null,/);
  assert.match(portfolio, /const change = portfolioTodayChange\(portfolio, summary\);/);
});

await test("the gift request screen asks for the username again; Delete is red; the guide keeps its link", () => {
  assert.match(asks, /for \(let attempt = 0; !username && attempt < 5; attempt \+= 1\) \{\n      await new Promise\(\(resolve\) => window\.setTimeout\(resolve, \(5 \+ attempt \* 5\) \* 1_000\)\);/);
  assert.match(read("ui/gift-requests.css"), /\.gr-delete \{[^}]*color: var\(--ios-red, #ff453a\);/);
  assert.match(app, /\|\| isOnboardingRunPending\(\) \|\| \(setupGuideModal && !setupGuideModal\.hidden\)\) \{ pendingGiftLinkReadySince = 0; later\(\); return; \}/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
