// A Kaspa gift or invite opened from the share site's "Open K Desktop": https://desktop.kachat.app/#gift/open/<code>
// (K iPhone's request for the owner, 2026-12-05). Run: node tools/test-gift-launch-link.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KaspaGiftLink, parseGiftLink, isInviteCode } from "../engine/kaspa-gift.js";
import { InviteLink, parseInviteLink } from "../engine/invites.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
function fnSource(name) {
  const start = app.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} in app.js`);
  const open = app.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < app.length; i += 1) {
    if (app[i] === "{") depth += 1;
    else if (app[i] === "}") { depth -= 1; if (depth === 0) return app.slice(start, i + 1); }
  }
  throw new Error(`${name} not closed`);
}
const tests = [];
const test = (name, run) => tests.push([name, run]);

const giftLinkFromLaunchHash = new Function(`${fnSource("giftLinkFromLaunchHash")}; return giftLinkFromLaunchHash;`)();
const key = Uint8Array.from("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".match(/../g).map((h) => parseInt(h, 16)));
const gift = new KaspaGiftLink(new Uint8Array(16).fill(7), key, Math.ceil((Date.now() + 3 * 86_400_000) / 900_000) * 900_000);
const invite = new InviteLink(new Uint8Array(16).fill(9), key);

test("the launch address's code becomes the share site's link, which parses as the gift or the invite", () => {
  const giftText = giftLinkFromLaunchHash(`#gift/open/${gift.code}`);
  assert.equal(giftText, gift.url);
  assert.equal(parseGiftLink(giftText).code, gift.code);
  assert.equal(isInviteCode(giftText), false);
  const inviteText = giftLinkFromLaunchHash(`#gift/open/${invite.code}/`);
  assert.equal(inviteText, invite.url);
  assert.equal(isInviteCode(inviteText), true);
  assert.equal(parseInviteLink(inviteText).code, invite.code);
});
test("anything else is no link at all, so it's answered as not a gift", () => {
  for (const hash of ["#gift/open/", "#gift/open/abc def", "#gift/abc", "#gift/open/abc/extra", "#broadcast/kaspa", "", "#gift/open/%E0%A4%A"]) {
    assert.equal(giftLinkFromLaunchHash(hash), "", hash);
  }
  // a cut-off code is well-formed text but no gift: the opener's parse turns it down
  assert.equal(parseGiftLink(giftLinkFromLaunchHash(`#gift/open/${gift.code.slice(0, 30)}`)), null);
});
test("off the address bar at once, kept for this tab only, for 30 minutes", () => {
  const route = fnSource("routeLaunchGiftLink");
  assert.match(route, /history\.replaceState\(history\.state, "", `\$\{location\.pathname\}\$\{location\.search \|\| ""\}`\)/);
  assert.match(route, /sessionStorage\.setItem\(PENDING_GIFT_LINK_KEY/);
  assert.match(app, /const PENDING_GIFT_LINK_TTL_MS = 30 \* 60_000;/);
  assert.match(app, /window\.addEventListener\("hashchange", \(\) => \{ if \(GIFT_LAUNCH_HASH\.test\(location\.hash\)\) routeLaunchGiftLink\(\); \}\);/);
  assert.match(app, /try \{ routeLaunchGiftLink\(\); \} catch/);
});
test("it waits for sign-in, unlocking, a new account and the Setup Guide, then shows the gift's screen: never opens it by itself", () => {
  const open = fnSource("openPendingGiftLink");
  assert.match(open, /if \(!engine\.address \|\| isAppLocked\(\) \|\| \(loggedOutScreen && !loggedOutScreen\.hidden\) \|\| \(mainAppShell && mainAppShell\.hidden\)\s*\|\| isOnboardingRunPending\(\) \|\| \(setupGuideModal && !setupGuideModal\.hidden\)\)/);
  assert.match(open, /if \(invite\) openInviteLink\(parsed\);\s*else openGiftLink\(parsed\);/);
  // the screens themselves only open on the person's click
  assert.doesNotMatch(open, /manager\.open\(|\.claim\(|\.take\(|\.openNow\(/);
});
test("Receive Kaspa Gift takes a pasted invite link too", () => {
  assert.match(app, /inviteIn: inviteLinkIn, openInvite: openInviteLink,/);
  const inviteLinkIn = fnSource("inviteLinkIn");
  assert.match(inviteLinkIn, /if \(!invitesOpen\(\)\) return null;/);
  assert.match(inviteLinkIn, /return isInviteCode\(url\) \? parseInviteLink\(url\) : null;/);
});

test("a new account is asked \"Did you get invited to K? Claim your gift.\" after its guide, until its X", () => {
  const html = read("index.html");
  assert.match(html, /<span class="claim-gift-toast-text">Did you get invited to K\? Claim your gift\.<\/span>/);
  assert.match(html, /data-claim-gift-toast-claim>Claim<\/button>/);
  assert.match(html, /data-claim-gift-toast-close aria-label="Dismiss"/);
  // created accounts only, flagged before the guide
  assert.match(fnSource("enterNewAccount"), /setClaimGiftOffer\(engine\.address, "show"\);\s*openSetupGuide\(\{ onboardingRun: true \}\);/);
  assert.doesNotMatch(fnSource("commitImport"), /setClaimGiftOffer/);
  // shown only once the guide is done and nothing else is in the way, and not while a launch link is still on its way
  const paint = fnSource("paintClaimGiftToast");
  assert.match(paint, /claimGiftOffers\(\)\[address\] === "show"/);
  assert.match(paint, /!isOnboardingRunPending\(\) && !\(setupGuideModal && !setupGuideModal\.hidden\)/);
  assert.match(paint, /readPendingGiftLink\(\) == null/);
  // only the X takes it away; Claim opens Receive Kaspa Gift and leaves it; a launch link that opened takes it away
  assert.match(app, /\[data-claim-gift-toast-claim\]"\)\?\.addEventListener\("click", \(\) => \{ closeOpenSheets\(\); receiveGift\(\); \}\);/);
  assert.match(app, /\[data-claim-gift-toast-close\]"\)\?\.addEventListener\("click", \(\) => setClaimGiftOffer\(engine\.address, null\)\);/);
  assert.match(fnSource("openPendingGiftLink"), /setClaimGiftOffer\(engine\.address, null\);\s*closeOpenSheets\(\);\s*if \(invite\)/);
});
test("Kaspa Gifts is in the computer's left dock under Kasshi, while gifts are offered", () => {
  const html = read("index.html");
  assert.match(html, /<button class="sidebar-tab dock-gifts" type="button" data-dock-gifts aria-label="Kaspa Gifts"[^>]*hidden>/);
  const layout = fnSource("applyDockLayout");
  assert.match(layout, /if \(gifts && profileTab\) profileTab\.before\(gifts\);\s*if \(gifts\) gifts\.hidden = !isOffered\("gifts"\);/);
  assert.ok(read("ui/dock-arrangement.js").includes('"explorer", "apps", "kasshi",\n  "profile", "settings",'), "Kasshi is the last screen above Profile");
  assert.match(app, /querySelector\("\[data-dock-gifts\]"\)\?\.addEventListener\("click", \(\) => \{[\s\S]{0,200}openGifts\(\);/);
  const css = read("ui/styles.css");
  assert.match(css, /\.sidebar-tabbar \.dock-logout, \.sidebar-tabbar \.dock-gifts \{ display: none; \}/);
  assert.match(css, /body\.chats-tab \.sidebar-tabbar \.sidebar-tab\.dock-gifts:not\(\[hidden\]\) \{ display: flex; \}/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`gift launch link: ${tests.length} passed`);
