// K 63daa3ed (5.5.1 (9), owner 2026-12-10): Light back beside Dark (Settings > Appearance > Theme), Kaspa Hub as its
// own page of cards, Covenants a Wallet square again with Buy/Sell History the clock at the top left, the two starter
// tips, the Setup Guide restyled (the fee step as three cards, the address explainer in two steps), bots shared by
// their link (drawn as the bot's card, opening its chat), Received notices naming the address, a send's leftover read
// as Leftover Kaspa Moved, and the Usernames and Websites lines.
//
//   node tools/test-ios-63daa3ed.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runStarterTips, tipIsDue, markTipShown, neverShowTip, TIP_USERNAME, TIP_PUBLIC_CHATS, USERNAME_TIP, PUBLIC_CHATS_TIP } from "../ui/starter-tips.js";
import { INSIDE_TABS, hubAwareDockLayout } from "../ui/dock-arrangement.js";
import { HUB_LINK_SLUGS } from "../ui/hub-links.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), html = read("index.html"), engine = read("engine/transactions.js"), sw = read("public/sw-push.js");
const fnSource = (src, name) => { const i = src.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return src.slice(i, src.indexOf("\n}\n", i) + 2); };
const memory = () => { const map = new Map(); return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map }; };
const ME = "kaspa:qme";

/** One launch of the tips with stand-ins; `answers` are the panel's replies in order. */
async function launch({ storage = memory(), answers = [], lacksUsername = true, lacksPublicChat = true, held = false, free = true, always = false, now = 1_000_000_000 } = {}) {
  const asked = [], went = [];
  const shown = await runStarterTips({
    always, account: () => ME, held: () => held, screenIsFree: () => free,
    lacksUsername: async () => lacksUsername, lacksPublicChat: async () => lacksPublicChat,
    ask: async (tip) => { asked.push(tip.title); return answers.shift() ?? "later"; },
    claimUsername: () => went.push("usernames"), findPublicChats: () => went.push("public chats"),
  }, { settleMs: 0, betweenMs: 0, storage, now: () => now });
  return { shown, asked, went, storage };
}

await test("starter tips: Get a Username first, then Find People to Talk To; each once a day, per account", async () => {
  const first = await launch({ answers: ["later", "later"] });
  assert.deepEqual(first.asked, ["Get a Username", "Find People to Talk To"]);
  assert.deepEqual(first.shown, [TIP_USERNAME, TIP_PUBLIC_CHATS]);
  // the same day: nothing; 20 hours on: both again
  assert.deepEqual((await launch({ storage: first.storage, now: 1_000_000_000 + 3_600_000 })).asked, []);
  assert.deepEqual((await launch({ storage: first.storage, now: 1_000_000_000 + 20 * 3_600_000 + 1 })).asked.length, 2);
  assert.equal(tipIsDue(TIP_USERNAME, "kaspa:qother", { storage: first.storage, now: 1_000_000_000 }), true, "another account's own count");
});

await test("starter tips: Claim a Username leaves for Usernames, nothing after it; Find Public Chats opens them", async () => {
  const claim = await launch({ answers: ["claim"] });
  assert.deepEqual(claim.asked, ["Get a Username"]);
  assert.deepEqual(claim.went, ["usernames"]);
  const find = await launch({ lacksUsername: false, answers: ["find"] });
  assert.deepEqual(find.asked, ["Find People to Talk To"]);
  assert.deepEqual(find.went, ["public chats"]);
});

await test("starter tips: Don't Show Again for good; none in the Setup Guide's launch, over a sheet, or when unknown", async () => {
  const never = await launch({ answers: ["never", "never"] });
  assert.deepEqual((await launch({ storage: never.storage, now: 9e12 })).asked, [], "never again, whatever the day");
  assert.deepEqual((await launch({ held: true })).asked, []);
  assert.deepEqual((await launch({ free: false })).asked, []);
  assert.deepEqual((await launch({ lacksUsername: false, lacksPublicChat: false })).asked, [], "a username and a public chat: nothing");
  // the test switch shows both and counts nothing
  const storage = memory();
  await launch({ storage, always: true, lacksUsername: false, lacksPublicChat: false });
  assert.equal(storage.map.size, 0);
  // the wording and the choices, as K's
  assert.equal(USERNAME_TIP.note, "A username makes it easier for people to recognize you and find you on K.");
  assert.deepEqual(USERNAME_TIP.choices.map((c) => c.title), ["Claim a Username", "Don't Show Again", "Not Now"]);
  assert.equal(PUBLIC_CHATS_TIP.note, "Public chats are where to meet other people on K and talk about anything.");
  assert.deepEqual(PUBLIC_CHATS_TIP.choices.map((c) => c.title), ["Find Public Chats", "Don't Show Again", "Not Now"]);
  markTipShown(TIP_USERNAME, ME, { storage, now: 5 }); neverShowTip(TIP_PUBLIC_CHATS, ME, { storage });
  assert.ok(storage.map.has(`kachat_tip_shown_username_${ME}`) && storage.map.has(`kachat_tip_never_public_chats_${ME}`));
});

await test("starter tips run once a launch with an open account; the guide's launch holds them", () => {
  assert.match(app, /if \(accountOpen\) scheduleStarterTips\(\);/);
  assert.match(fnSource(app, "openSetupGuide"), /if \(setupGuideIsOnboardingRun\) starterTipsHeldThisLaunch = true;/);
  assert.match(app, /if \(!kachatNamesLaunched\(\)\) return false;/, "the username tip only where usernames are live");
  assert.match(read("ui/broadcasts.js"), /export function joinedPublicChatCount\(\) \{[\s\S]*?!isServiceBroadcastChannel\(name\)/);
});

await test("Received notices name the address, nothing under them; a send's leftover is Leftover Kaspa Moved", () => {
  assert.match(fnSource(app, "receivedTitle"), /return `Received \$\{formatSompiForNotification\(sompi\)\} \$\{KAS_UNIT\} on \$\{shortAddress\(address\)\}`;/);
  // the bell rows keep it as their title; the banners carry it as their body, with no title (K b5ca77e2)
  assert.equal((app.match(/title: receivedTitle\(/g) || []).length, 2);
  assert.equal((app.match(/title: "",\n\s*body: receivedTitle\(/g) || []).length, 2);
  assert.doesNotMatch(app, /body: describeActivityAddress\(kind, address\)/);
  assert.match(app, /title: `Balance increased by \$\{formatSompiForNotification\(delta - found\.filed\)\} \$\{KAS_UNIT\} on \$\{shortAddress\(address\)\}`/);
  // noted before each send goes out, all three send paths (the generator's, a quantum-safe source's, and a payment
  // the generator refuses for storage mass), and handed to the worker
  assert.equal((engine.match(/tellOwnChange\(/g) || []).length, 4, "the helper and its three calls");
  assert.ok(engine.indexOf("tellOwnChange(localId, changeElsewhere)") < engine.indexOf("txid = await submitConfirmingAcceptance({ rpc, withRpc, submit: submitSignedTransaction"));
  assert.match(app, /onOwnChange\(noteOwnChange\);/);
  assert.match(app, /ownChange: Object\.keys\(ownChangeLedger\(\)\),/);
  assert.match(sw, /out\.title = "Leftover Kaspa Moved";/);
  // two hours, the newest 200
  const ledger = fnSource(app, "ownChangeLedger") + fnSource(app, "noteOwnChange");
  assert.match(app, /const OWN_CHANGE_KEEP_MS = 2 \* 60 \* 60 \* 1000;/);
  assert.match(ledger, /\.slice\(0, 200\)/);
});

await test("bots share their link; it draws as the bot's card and opens its chat", () => {
  assert.match(fnSource(app, "shareKachatBot"), /copyTextToClipboard\(profileUniversalLink\(bot\.address\)\)/);
  assert.match(fnSource(app, "botHoldMenu"), /\{ id: "share", title: "Share", icon: ACTION_TILE_ICONS\.share \}/);
  assert.match(html, /data-chat-info-share-bot hidden>/);
  const card = fnSource(app, "buildInternalLinkCard");
  assert.match(card, /const bot = isProfile \? kachatBotFor\(link\.address\) : null;/);
  assert.match(card, /const eyebrow = bot \? "Bot" :/);
  assert.match(card, /const title = bot \? bot\.name :/);
  assert.match(card, /const subtitle = bot \? bot\.summary :/);
  assert.match(fnSource(app, "openProfileLink"), /if \(bot && engine\.address\) \{ openKachatBotChat\(bot\); return; \}/);
  assert.match(app, /return kachatBotFor\(internal\.address\) \? `Bot: \$\{kachatBotFor\(internal\.address\)\.name\}` : "Shared a KaChat profile";/);
});

await test("Kaspa Hub is its own page of cards; Covenants is Wallet's again, Buy/Sell History the clock", () => {
  assert.equal(INSIDE_TABS.covenants, "wallet");
  assert.ok(!hubAwareDockLayout(false, { nameOf: (t) => t }).hub.includes("covenants"), "not under More on a phone");
  assert.ok(hubAwareDockLayout(true, { nameOf: (t) => t }).dock.includes("covenants"), "a computer's dock keeps it");
  assert.equal(HUB_LINK_SLUGS.usernames.blurb, "Claim, buy and sell usernames.");
  assert.equal(HUB_LINK_SLUGS.websites.blurb, "Kaspa based websites.");
  const tile = fnSource(app, "hubTileMarkup");
  assert.match(tile, /class="wallet-square hub-square"/);
  assert.match(tile, /HUB_LINK_SLUGS\[hubSlugForAppTab\(tab\)\]\?\.blurb/);
  assert.match(html, /<h1 class="kaposts-title">Kaspa Hub<\/h1>\s*<button[^>]*data-hub-page-settings/);
  assert.match(html, /data-wallet-open="covenants"[\s\S]*?data-wallet-covenants-held/);
  assert.match(fnSource(app, "paintCovenantsSquare"), /walletValuesHidden \? WALLET_MASKED/);
});

await test("the Setup Guide: three fee cards, dots for the steps", () => {
  assert.match(app, /title: "How K Uses Kaspa", body: "K lets you send and receive messages on the Kaspa network itself\.", extra: "change-address" \}/);
  for (const card of ["Messages Cost a Tiny Fee", "Fees Secure the Network", "A Little Goes a Long Way", "How People Reach You", "Get a Username"]) assert.match(app, new RegExp(`title: "${card}"`), card);
  // the How Your Address Works step went again in K a7670f6b (tools/test-ios-a7670f6b.mjs)
  assert.match(app, /setupProgressEl\.innerHTML = SETUP_STEPS\.map/);
  assert.match(fnSource(app, "fitSetupStep"), /card\.classList\.add\("compact"\);[\s\S]*card\.classList\.add\("no-hero"\);/);
});

await test("Light is back: Theme in Appearance (System, Light, Dark), K's light accent, QR screens dark only in Dark", () => {
  assert.match(html, /<select class="settings-menu-select" data-theme-select aria-label="Theme">\s*<option value="system"[^>]*>System<\/option>\s*<option value="light"[^>]*>Light<\/option>\s*<option value="dark"[^>]*>Dark<\/option>/);
  const apply = fnSource(app, "applyThemePreference");
  assert.match(apply, /document\.documentElement\.setAttribute\("data-theme", effective\);/);
  assert.match(app, /localStorage\.getItem\(THEME_PREF_KEY\) \|\| "system"/, "System is the default");
  const light = read("ui/theme-light.css");
  assert.match(light, /:root\[data-theme="light"\] \{\n  color-scheme: light;/);
  assert.match(light, /--kaspa-ink: #0e8c80;/);
  assert.match(light, /:root\[data-theme="light"\] \.logged-out-screen \{/);
  assert.match(read("ui/styles.css"), /:root:not\(\[data-theme="light"\]\) :is\(\.chatting-address-card, \.cold-qr-card\) \{/);
  assert.match(app, /import "\.\/theme-light\.css";/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
