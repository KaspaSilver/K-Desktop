// K 52d9b709 (owner, 2026-12-07): Covenants is a Kaspa Hub section of its own holding Kaspa Gifts (a Wallet square
// before), Wallet's four squares are two across in K's green, and a chat's + Send asks Kaspa or Kaspa Gift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
// ui/covenant-screens.js reaches modules that import their CSS and images (Vite's); here they are nothing
const STUB_LOADER = String.raw`export async function load(url, context, next) {
  if (/\.css$/.test(url)) return { format: "module", source: "", shortCircuit: true };
  if (/\.(png|svg|jpg)$/.test(url)) return { format: "module", source: "export default '';", shortCircuit: true };
  return next(url, context);
}`;
register(`data:text/javascript,${encodeURIComponent(STUB_LOADER)}`);
import { RAIL_ORDER, HUB_SECTIONS, PHONE_BAR } from "../ui/dock-arrangement.js";
import { hubCardForSlug, parseHubLink } from "../ui/hub-links.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const html = read("index.html"), app = read("ui/app.js"), css = read("ui/wallet-home.css");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`no ${name}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

await test("Covenants: a Hub section (More on a phone, the dock on a computer), its link hub/covenants", () => {
  assert.ok(RAIL_ORDER.includes("covenants") && HUB_SECTIONS.includes("covenants") && !PHONE_BAR.includes("covenants"));
  assert.equal(hubCardForSlug("covenants").tab, "covenants");
  assert.equal(hubCardForSlug("covenants").blurb, "Rules for your Kaspa that Kaspa's network itself keeps, so nobody can get around them.");
  assert.deepEqual(parseHubLink("https://share.kdigitalfreedom.app/hub/covenants"), { kind: "hub", slug: "covenants", tab: "covenants" });
  assert.match(html, /<button class="sidebar-tab" type="button" data-app-tab="covenants" hidden>[\s\S]*?<span>Covenants<\/span>/);
  assert.match(html, /data-app-tab-screen="covenants" hidden>[\s\S]*?<h1 class="kaposts-title">Covenants<\/h1>[\s\S]*?data-covenants-tab/);
  assert.match(app, /if \(screenTab === "covenants"\) showCovenantsTab\(\);/);
  // started on it (the restored spot): drawn once the covenants are there
  assert.match(fnSource(app, "initCovenants"), /if \(covenantsTabEl && !covenantsTabEl\.closest\("\[data-app-tab-screen\]"\)\?\.hidden\) showCovenantsTab\(\);/);
});

await test("Covenants lists Kaspa Gifts first; Waiting Period only once it's out or while it holds Kaspa", async () => {
  globalThis.window ??= globalThis;
  const { initCovenantScreens, covenantsTabHtml } = await import("../ui/covenant-screens.js");
  let waits = [], balance = 0n;
  initCovenantScreens({ manager: { total: () => balance, waiting: () => [], waits: () => waits, balance: () => balance }, account: () => "kaspa:me" });
  const rows = (out) => [...out.matchAll(/data-covenant-row="(\w+)"/g)].map((m) => m[1]);
  let out = covenantsTabHtml({ gifts: { lockedSompi: 0n, count: 0 } });
  assert.deepEqual(rows(out), ["gifts"]);
  assert.match(out, /Rules for your Kaspa that Kaspa's network itself keeps, so nobody can get around them\./);
  assert.doesNotMatch(out, /<em>/, "nothing given yet: no line");
  assert.match(covenantsTabHtml({ gifts: { lockedSompi: 0n, count: 3 } }), /<em>3 Given<\/em>/);
  assert.match(covenantsTabHtml({ gifts: { lockedSompi: 150_000_000n, count: 3 } }), /<em>1\.5 \w+ waiting to be opened<\/em>/);
  waits = [600]; balance = 200_000_000n;
  out = covenantsTabHtml({ gifts: { lockedSompi: 0n, count: 0 } });
  assert.deepEqual(rows(out), ["gifts", "waiting"]);
  assert.match(out, /<strong>Waiting Period<\/strong><em>2 \w+<\/em>/);
});

await test("its rows open Kaspa Gifts (the gifts given, Send and Receive under them) and Waiting Period", () => {
  assert.match(app, /if \(row\.dataset\.covenantRow === "gifts"\) openGiftsGiven\(\);\n\s+else if \(row\.dataset\.covenantRow === "waiting"\) openWaitingPeriods\(\);/);
  const gifts = read("ui/gift-screens.js");
  assert.match(fnSource(gifts, "openGiftsGiven"), /title: "Kaspa Gifts"/);
  // a send started elsewhere: its notice opens Covenants, and every line points there
  assert.match(app, /onClick: \(\) => \{ if \(chatOnlyActive\(\) \|\| setActiveAppTab\("covenants"\)\) openWaitingPeriods\(\); \}/);
  assert.doesNotMatch(app + read("ui/covenant-screens.js"), /Wallet, Covenants/);
});

await test("the Referral Link keeps the link and the pot; the gifts given left it", () => {
  const screens = read("ui/gift-request-screens.js");
  assert.doesNotMatch(screens, /Gifts You've Given|givenGiftsSectionHtml|followGivenGifts/);
});

await test("Wallet: four squares two across, the value big over the name, K's green", () => {
  const wallet = html.slice(html.indexOf('data-app-tab-screen="wallet"'), html.indexOf("data-wallet-transact"));
  assert.deepEqual([...wallet.matchAll(/<span class="wallet-square-name">([^<]+)<\/span>/g)].map((m) => m[1]), ["Portfolio", "Cold Storage", "Your Usernames", "Covenants"] /* K 63daa3ed */);
  // Covenants is a square again (K 63daa3ed), one square of what it holds, not the old three-across set
  assert.doesNotMatch(wallet + app, /renderCovenantSquares/);
  assert.match(wallet, /data-wallet-open="covenants"[\s\S]*?data-wallet-covenants-held/);
  assert.match(css, /\.wallet-squares \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 10px; \}/);
  assert.doesNotMatch(css, /\.wallet-squares\.three/);
  assert.match(css, /\.wallet-square-detail \{ order: 1;[^}]*font-size: 20px; font-weight: 700;/);
  assert.match(css, /\.wallet-square-name \{ order: 2;[^}]*color: var\(--muted\)/);
  assert.match(css, /\.wallet-square:active \{ transform: scale\(\.96\);/);
  assert.match(css, /\.wallet-square-top:has\(\.profile-domains-expired:not\(\[hidden\]\)\) \.wallet-square-arrow \{ display: none; \}/);
  assert.match(fnSource(app, "renderWalletSquares"), /wallet-square-ghost/);
});

await test("a chat's + Send asks Kaspa, kUSDT or Kaspa Gift (K 7d3fc478); a bot's chat has Send Kaspa alone", () => {
  const plus = fnSource(app, "composerPlusItems");
  assert.match(plus, /if \(isKachatBot\(contact\?\.address\)\) return \[sendKaspa\];/);
  assert.match(plus, /const canGift = giftsOpen\(\) && Boolean\(activeAccountMnemonic\(\)\);/);
  assert.match(plus, /title: "Send", hint: dollarsHere\(\) \? "Send Kaspa, kUSDT or a Kaspa Gift\." : "Send Kaspa or a Kaspa Gift\.", picture: composerSendLogosHtml\(\), next \}/);
  assert.match(plus, /title: "Kaspa Gift", hint: "A QR code or link anyone can open\. Yours again if they don't\.", icon: GIFT_ICON, showsHint: true, action: \(\) => openChatGift\(\)/);
});

console.log(`\n${passed} passed`);
