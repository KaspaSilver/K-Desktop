// K d866f750 on Desktop: "alice opened your gift: 5 KAS" (the push worker and the app), the waiting links in the push
// registration, a new account's gift as a Setup Guide step, and no pin badge on pinned circles.
// Run: node tools/test-gift-opened.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildRegistrationFields } from "../ui/web-push-core.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
function fnSource(name) {
  const start = app.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} in app.js`);
  const open = app.indexOf(") {", start) + 2;
  let depth = 0;
  for (let i = open; i < app.length; i += 1) {
    if (app[i] === "{") depth += 1;
    else if (app[i] === "}") { depth -= 1; if (depth === 0) return app.slice(start, i + 1); }
  }
  throw new Error(`${name} not closed`);
}
const tests = [];
const test = (name, run) => tests.push([name, run]);

const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
sandbox.self = sandbox;
vm.runInNewContext(read("public/sw-push.js"), sandbox);
const { notificationFromPush } = sandbox.KaChatPushMap;
const ME = "kaspa:qqme", LINK = "kaspa:ppgift", INVITE = "kaspa:ppinvite", FRIEND = "kaspa:qqfriend", POT = "kaspa:pppot";
const mirror = { account: ME, unit: "KAS", names: { [FRIEND]: "alice" }, giftLinks: { [LINK]: "gift", [INVITE]: "invite" }, invitePot: POT };
const push = (address, outputs, extra = {}) => notificationFromPush({ type: "gift_opened", tx_id: "AB12", address, taken: "500000000", outputs, ...extra }, mirror);

test("the worker names who opened it, as K's extension does", () => {
  const named = push(LINK, JSON.stringify([{ address: FRIEND, amount: "499990000" }]));
  assert.equal(named.title, "Your gift was opened");
  assert.equal(named.options.body, "alice opened your gift: 5 KAS");
  assert.equal(named.options.tag, "kachat-gift-opened-ab12");
  assert.equal(named.options.data.key, "ab12");
  assert.equal(push(LINK, [{ address: "kaspa:qqstranger", amount: "499990000" }]).options.body, "Someone opened your gift: 5 KAS");
  const invite = push(INVITE, [{ address: FRIEND, amount: "19990000" }], { taken: "20000000" });
  assert.equal(invite.title, "Your invite was opened");
  assert.equal(invite.options.body, "alice joined K with your invite.");
  assert.equal(push(INVITE, [{ address: "kaspa:qqnew", amount: "19990000" }]).options.body, "Someone new is on K because of you.");
});
test("a take-back says the gift has returned (K e15d1503); an invite gone back to the pot says so", () => {
  const home = push(LINK, [{ address: ME, amount: "499990000" }]);
  assert.equal(home.suppress, false);
  assert.equal(home.title, "Your gift has returned");
  assert.equal(home.options.body, "Nobody opened your gift link, so 5 KAS is yours again.");
  assert.equal(home.options.tag, "kachat-gift-returned-ab12");
  assert.equal(push(INVITE, [{ address: ME, amount: "19990000" }]).suppress, true, "an invite never comes back to you");
  // back in the shared pot: canceled, or nobody opened it once its end has passed (K 03fbc59c)
  const canceled = push(INVITE, [{ address: POT, amount: "19990000" }]);
  assert.equal(canceled.suppress, false);
  assert.equal(canceled.title, "Your invite was canceled");
  assert.equal(canceled.options.body, "Its Kaspa went back to the shared pot.");
  assert.equal(canceled.options.tag, "kachat-invite-returned-ab12");
  assert.equal(canceled.options.data.route.kind, "invites");
  const ended = (at) => notificationFromPush({ type: "gift_opened", tx_id: "AB12", address: INVITE, taken: "20000000", outputs: [{ address: POT, amount: "19990000" }] }, { ...mirror, giftExpiries: { [INVITE]: at } }).title;
  assert.equal(ended(Date.now() - 1000), "Nobody opened your invite");
  assert.equal(ended(Date.now() + 60_000), "Your invite was canceled");
  assert.equal(push(LINK, [{ address: POT, amount: "1" }]).suppress, true, "a gift never pays the pot");
  assert.equal(push(LINK, [{ address: FRIEND, amount: "1" }]).suppress, false);
});
test("a gift taken back on this device is never announced as opened (K 7aea37ee)", () => {
  // the manager counts a spend noted here as gone home, whatever the REST answer names
  assert.match(read("ui/gift-manager.js"), /const wentHome = entry === "takeBack"\n\s*\|\| Boolean\(deps\.wasTakenBackHere\?\.\(String\(spend\.transaction_id \|\| ""\)\.toLowerCase\(\)\)\)/);
  assert.match(app, /noteTakenBack: noteGiftTakenBack, wasTakenBackHere: giftWasTakenBackHere,/);
  // and the announcement itself never says "opened" for one
  assert.match(fnSource("announceGiftOpened"), /if \(giftWasTakenBackHere\(txId\)\) return;/);
  // the check reads the same list the push worker is sent
  const check = fnSource("giftWasTakenBackHere");
  assert.match(check, /giftTakenBackForPush\(\)\.includes\(id\)/);
  const list = ["ab12"];
  const run = new Function("giftTakenBackForPush", `${check}; return giftWasTakenBackHere;`)(() => list);
  assert.equal(run("AB12"), true);
  assert.equal(run("cd34"), false);
  assert.equal(run(""), false);
  // the push says it was returned, outputs named or not (K 5f571d4d; silent before)
  const taken = notificationFromPush({ type: "gift_opened", tx_id: "AB12", address: LINK, taken: "500000000", outputs: [] }, { ...mirror, giftTakenBack: ["ab12"] });
  assert.equal(taken.suppress, false);
  assert.equal(taken.title, "Your gift was returned");
  assert.equal(taken.options.body, "5 KAS is yours again.");
  const invite = notificationFromPush({ type: "gift_opened", tx_id: "AB12", address: INVITE, taken: "20000000", outputs: [] }, { ...mirror, giftTakenBack: ["ab12"] });
  assert.equal(invite.suppress, false);
  assert.equal(invite.title, "Your invite was canceled");
});
test("the registration carries the waiting links, sorted, at most 100, lower case", () => {
  const many = Array.from({ length: 130 }, (_, i) => `kaspa:PP${String(i).padStart(3, "0")}`);
  const fields = buildRegistrationFields({ endpoint: "https://push.example/x", giftAddresses: many });
  assert.equal(fields.gift_addresses.length, 100);
  assert.equal(fields.gift_addresses[0], "kaspa:pp000");
  assert.deepEqual(buildRegistrationFields({ endpoint: "https://push.example/x" }).gift_addresses, []);
  // newest first, gifts and invites in turn (K b4ca4a7b, audit 2026-12-05-2 L10)
  assert.match(fnSource("collectWebPushRegistration"), /giftAddresses: waitingGiftLinksNewestFirst\(\)\.slice\(0, PUSH_LIMITS\.giftAddresses\)/);
  assert.match(fnSource("webPushMirror"), /giftLinks: giftLinkKindsForPush\(\),/);
});
test("the app files it in the bell (a day back) and as a banner (3 minutes), naming the opener as K does", () => {
  const announce = fnSource("announceGiftOpened");
  assert.match(announce, /if \(engine\.address !== account\) return;/);
  assert.match(announce, /if \(age < 86_400_000\) recordGlobalNotification\(\{ id: `\$\{kind\}-opened-\$\{txId\}`/);
  // the row and the banner open Kaspa Gifts, and no amount says none (K b4ca4a7b, audit 2026-12-05-2 M2, L8, L13)
  assert.match(announce, /if \(age < 3 \* 60_000\) void showAppNotification\(\{ title, body, tag: `kachat-gift-opened-\$\{txId\}`, key: txId, route: \{ kind: "giftOpened", txId \}, silent: giftBannerSilent\(\) \}\);/, "that person's chat (K 46d49917)");
  assert.match(announce, /timestamp: when, targetKind: "giftOpened", targetId: txId \}\)/);
  assert.match(announce, /\(amount \? `Someone opened your gift: \$\{amount\}` : "Someone opened your gift\."\)/);
  const name = fnSource("giftOpenerName");
  assert.match(name, /contact\?\.nameIsCustom[\s\S]*addressBookName\(lower\)[\s\S]*verifyKachatLabel\(lower\)/);
  assert.match(read("ui/gift-manager.js"), /if \(!wentHome && !isOurs && find\(address\)\) \{[\s\S]{0,400}deps\.onOpened\?\.\(\{ kind: "gift"/);
  assert.match(read("ui/invite-manager.js"), /deps\.onOpened\?\.\(\{ kind: "invite"/);
  // a push while K is open reads what became of them
  // read now and again over the next minutes (K 68c27b0d followOpened)
  assert.match(app, /if \(data\.type === "gift_opened"\) \{[\s\S]{0,160}followGiftsOpened\(\);\n\s+return;/);
});
test("a new account's gift link is a Setup Guide step after Choose Your Currency, and comes back if left unopened", () => {
  assert.match(app, /if \(setupStepIndex >= SETUP_STEPS\.length - 1\) \{\s*if \(setupGuideGift \|\| takeSetupGuideGift\(\)\) showSetupGuideGift\(\(\) => closeSetupGuide\(\{ completed: true \}\)\);\s*else closeSetupGuide\(\{ completed: true \}\);/);
  assert.match(fnSource("takeSetupGuideGift"), /if \(!setupGuideIsOnboardingRun \|\| setupGuideGift\) return/);
  // another link that came in during the guide keeps its place (K b4ca4a7b, audit 2026-12-05-2 L14)
  assert.match(app, /const another = waiting != null && waiting !== setupGuideGift\.link;\s*if \(setupGuideGiftLeftUnopened\) \{\s*if \(!another\)[\s\S]{0,260}openPendingGiftLink\(\);\s*\} else \{\s*if \(!another\) dropPendingGiftLink\(\);\s*setClaimGiftOffer\(engine\.address, null\);/);
  assert.match(read("ui/gift-screens.js"), /onClosed: \(\) => \{ stop\(\); onDone\?\.\(!isGiftOver\(manager\.state\(address\)\)\); \},/);
  // Say Hi in the guide too: their chat once the guide is done (K b4ca4a7b, audit 2026-12-05-2 M14)
  assert.match(read("ui/invite-screens.js"), /: isOurs \? `<button type="button" class="ss-bar-cancel invite-say-hi"/);
  assert.match(read("ui/invite-screens.js"), /if \(onDone\) \{ sayHi = link\.inviterAddress \|\| null; screen\.close\(\); return; \}/);
  assert.match(app, /window\.setTimeout\(\(\) => \{ try \{ openChatWithAddress\(\{ address \}\); \} catch \{ \/\* signed out meanwhile \*\/ \} \}, 900\);/);
});
test("pinned circles have no pin badge", () => {
  assert.doesNotMatch(app, /class="chat-circle-pin"|CHAT_CIRCLE_PIN_SVG/);
  assert.doesNotMatch(read("ui/styles.css"), /\.chat-circle-pin/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`gift opened: ${tests.length} passed`);
