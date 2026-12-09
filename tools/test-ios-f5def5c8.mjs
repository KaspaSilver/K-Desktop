// K f5def5c8 (the 2026-12-05 audit and the sister apps' findings) on Desktop. Run: node tools/test-ios-f5def5c8.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { hasGiftLink, isInviteCode, giftSecretName, KaspaGiftLink } from "../engine/kaspa-gift.js";
import { changeRank } from "../ui/cold-quantum.js";
import { answerMatches } from "../ui/swap-quote.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const tests = [];
const test = (name, run) => tests.push([name, run]);

test("a submit answer counts only with this transaction's id: an empty one is checked like a lost one", () => {
  assert.match(read("engine/transactions.js"), /return String\(returned \|\| ""\);/);
});
test("gift and invite links are found in any case; the code keeps its own", () => {
  assert.equal(hasGiftLink("HTTPS://SHARE.KDIGITALFREEDOM.APP/GIFT/OPEN#AbC"), true);
  assert.equal(isInviteCode("https://share.kdigitalfreedom.app/GIFT/Open#Ay4B"), true);
  assert.equal(isInviteCode("https://share.kdigitalfreedom.app/GIFT/Open#ay4B"), false, "the code's case is its own");
});
test("testnet gifts have their own secret; mainnet's never change", () => {
  assert.equal(giftSecretName(1_800_000_000_000, false), "gift:1800000000000");
  assert.equal(giftSecretName(1_800_000_000_000, true), "gift-testnet:1800000000000");
  const root = new Uint8Array(32).fill(3);
  const sender = Uint8Array.from("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".match(/../g).map((h) => parseInt(h, 16)));
  const at = Math.ceil((Date.now() + 86_400_000) / 900_000) * 900_000;
  assert.notEqual(KaspaGiftLink.own(root, sender, at, { testnet: true }).gift.address, KaspaGiftLink.own(root, sender, at, { testnet: false }).gift.address);
  assert.match(read("ui/gift-manager.js"), /KaspaGiftLink\.own\(root, sender, expiresAt, \{ testnet: false \}\)/, "an older testnet one is still found");
  assert.match(read("engine/covenant-work.js"), /const options = testnet == null \? \{\} : \{ testnet: Boolean\(testnet\) \};/);
});
test("no gift goes to an address with history; a speck on an opened gift isn't it waiting", () => {
  // a failed read stops the send rather than count as no history (K audit 2026-12-06 L13)
  assert.match(app, /for \(let tries = 0; await hasHistory\(destination\); tries \+= 1\) \{\n\s+if \(tries === 4\) return Promise\.reject/);
  assert.match(read("ui/gift-manager.js"), /if \(coins\.length && sumOf\(coins\) >= least\) return setState/);
});
test("a room push never shows a gift's link", () => {
  const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
  sandbox.self = sandbox;
  vm.runInNewContext(read("public/sw-push.js"), sandbox);
  const out = sandbox.KaChatPushMap.notificationFromPush({ type: "broadcast", channel: "kaspa", sender: "kaspa:qqx", tx_id: "t", subtitle: "bob", body: "here https://share.kdigitalfreedom.app/gift/open#AbCdEf" }, { account: "kaspa:qqme", rooms: ["kaspa"] });
  assert.equal(out.options.body, "bob: 🎁 Sent you a Kaspa gift");
});
test("a held group invite is capped: 128 members, 256-byte fields, the newest 8 roots", () => {
  const store = read("engine/group-store.js");
  assert.match(store, /const MAX_ROOTS_PER_PENDING_INVITE = 8;/);
  assert.match(store, /const MAX_PENDING_INVITE_MEMBERS = 128;/);
  assert.match(store, /if \(!pendingInviteRootIsReasonable\(payload\)\) \{/);
  assert.match(store, /invite\.roots\.splice\(0, invite\.roots\.length - MAX_ROOTS_PER_PENDING_INVITE\)/);
});
test("Cold Storage change: never a multisig's address, and one with no unit number last", () => {
  assert.equal(changeRank({ chain: 0, unitIndex: 5 }), 2);
  assert.equal(changeRank({ chain: 0, unitIndex: null }), 3);
  assert.equal(changeRank({ chain: 1, unitIndex: null }), 3);
  assert.match(read("ui/coldstorage.js"), /&& !\(deps\.multisigWatched\?\.\(\) \|\| \[\]\)\.some/);
});
test("Receive keeps its address on an unanswered check; a handed-out address's first payment rings", () => {
  assert.match(app, /return usage\.used !== true;/);
  assert.match(app, /function noteFreshAddressesHandedOut\(addresses\) \{[\s\S]{0,700}baselines\[address\] = "0";/);
  assert.match(app, /noteFreshAddressesHandedOut\(\[deriveSpendingAddressAt\(index\)\]\)/);
});
test("invites: a link tried here is read by its spend first; the mark only for one tried here; a cut-off history says nothing", () => {
  const manager = read("ui/invite-manager.js");
  assert.match(manager, /if \(openedHere\.has\(address\) \|\| tried\.has\(address\)\) \{\s*earlier = await spendOf\(address\);/);
  assert.match(manager, /if \(isOurs && tried\.has\(address\) && !deps\.mark\(\)\)/);
  assert.match(manager, /\(history\.transactions \|\| \[\]\)\.length >= 1000\) return undefined;/);
});
test("a tip goes only to the post's signed author", () => {
  const posts = read("ui/kaposts.js");
  assert.match(posts, /const readPost = \(\) => Promise\.resolve\(\)\.then\(\(\) => fetchChainPost\(p\.remoteId\)\)\.catch\(\(\) => null\);/);
  assert.match(posts, /record = await readPost\(\);/);
  assert.match(posts, /signer !== claimed \|\| String\(kaspaAddressFromPubkey\(deps\.engine, record\.authorPubkey\)/);
  assert.match(posts, /"Tip didn't send\. Try again in a moment\."/);
});
test("the Review shows a username only once confirmed on chain, as @name", () => {
  assert.match(app, /const label = kachatVerifiedLabel\(address\);\s*if \(label\) return `@\$\{label\}`;/);
  assert.match(app, /typed === reviewSavedName\(clean\) \|\| !reviewClaimedUsername\(typed\)/);
});
test("ChangeNOW: its answer names our refund address and keeps within 2% of the quote; a new amount waits for its quote", () => {
  const coin = { ticker: "kas", network: "kas" }, xrp = { ticker: "xrp", network: "xrp" };
  const base = { payoutAddress: "rPay", fromAmount: "5" };
  assert.equal(answerMatches({ ...base, refundAddress: "kaspa:qrefund" }, { from: coin, to: xrp, amountText: "5", payoutAddress: "rPay", refundAddress: "kaspa:qrefund" }), true);
  assert.equal(answerMatches({ ...base, refundAddress: "kaspa:qsomeoneelse" }, { from: coin, to: xrp, amountText: "5", payoutAddress: "rPay", refundAddress: "kaspa:qrefund" }), false);
  const swaps = read("ui/swaps.js");
  assert.match(swaps, /answeredTo \/ answeredFrom >= quotedRate \* 0\.98/);
  assert.match(swaps, /\/\/ loading at once, not after the pause[^\n]*\n\s*estimateState = \{ \.\.\.IDLE_ESTIMATE, status: "loading" \};/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`ios f5def5c8: ${tests.length} passed`);
