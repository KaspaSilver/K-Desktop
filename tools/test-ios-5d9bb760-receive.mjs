// K 5d9bb760, Wallet's Receive and kUSDT's Address Visibility / Manage kUSDT:
//   - Receive opens a full-height sheet with the QR at once (ReceiveSwitcherSheet): a fresh address
//     first, Fresh Address (left) and Chatting Address (right) to switch, Done at the bottom, one
//     screen that never scrolls (no title row, the QR shrinks to the space left, up to 240).
//   - kUSDT Address Visibility is laid out as Kaspa's: each row's name, its kUSDT, its KAS and Used /
//     Unused; a balance not known shows nothing, never 0.
//   - Manage kUSDT's rows swipe left to hide, as Manage Addresses' do; never the Chatting Address.
// Desktop had no Open Trestly row in Manage kUSDT, so none was added then (K 46bde0ad's pill on the
// Total Balance card came later: tools/test-ios-46bde0ad-swap.mjs). Plain node, from the repo root:
//
//   node tools/test-ios-5d9bb760-receive.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RECEIVE_SWITCHER, receiveSwitcherPages, receiveQrFitSize, RECEIVE_QR_MAX, RECEIVE_QR_MIN } from "../ui/receive-waiting.js";
import { visibilityKnownUsed, visibilityBalanceTags, makeHolding } from "../ui/kusdt-wallet.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const html = read("index.html");
const css = read("ui/styles.css");
const screens = read("ui/kusdt-screens.js");
function fnOf(src, name) {
  const start = src.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  const body = src.indexOf("{\n", start);
  let depth = 0;
  for (let i = body; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
}
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

// MARK: - Receive

test("Receive's pages: Fresh Address first (left), Chatting Address (right); no words, the Chatting Address alone", () => {
  assert.equal(RECEIVE_SWITCHER.title, "Receive");
  assert.equal(RECEIVE_SWITCHER.done, "Done");
  assert.deepEqual(RECEIVE_SWITCHER.pages.map((p) => p.id), ["fresh", "chatting"]);
  assert.deepEqual(RECEIVE_SWITCHER.pages.map((p) => p.title), ["Fresh Address", "Chatting Address"]);
  assert.deepEqual(receiveSwitcherPages(true).map((p) => p.id), ["fresh", "chatting"]);
  assert.deepEqual(receiveSwitcherPages(false).map((p) => p.id), ["chatting"]);
});

test("the QR takes the space left, up to 240, never under the floor", () => {
  assert.equal(RECEIVE_QR_MAX, 240);
  assert.equal(receiveQrFitSize(0), 240);
  assert.equal(receiveQrFitSize(-40), 240, "room to spare: the usual 240, never bigger");
  assert.equal(receiveQrFitSize(30), 210);
  assert.equal(receiveQrFitSize(30.6), 209);
  assert.equal(receiveQrFitSize(1000), RECEIVE_QR_MIN);
  assert.equal(receiveQrFitSize(Number.NaN), 240);
});

test("app.js: Receive opens its first page at once, no half sheet asking first", () => {
  const open = fnOf(app, "openWalletReceive");
  assert.doesNotMatch(open, /chooseDialog/);
  assert.match(open, /walletReceivePages = receiveSwitcherPages\(Boolean\(activeAccountMnemonic\(\)\)\);/);
  assert.match(open, /showWalletReceivePage\(walletReceivePages\[0\]\.id\);/);
  const page = fnOf(app, "showWalletReceivePage");
  assert.match(page, /if \(page === "fresh"\) \{ openReceiveKaspaScreen\(\{ switcher: "fresh" \}\); return; \}/);
  // switching away stops a fresh address still being decided from painting over the page
  assert.match(page, /receiveScreenRun \+= 1;[\s\S]*const balance = kasExact8Label\(currentBalanceKas\);\n\s+openChattingAddressScreen\(\{ title: RECEIVE_SWITCHER\.title, switcher: "chatting", label: balance === "--" \? null : balance \}\);/);
  // the pills switch, Done closes
  assert.match(app, /querySelector\("\[data-receive-switcher-pills\]"\)\?\.addEventListener\("click"/);
  assert.match(app, /if \(pill && !pill\.classList\.contains\("selected"\)\) showWalletReceivePage\(pill\.dataset\.receivePage\);/);
  assert.match(app, /querySelector\("\[data-receive-switcher-done\]"\)\?\.addEventListener\("click", \(\) => closeChattingAddressScreen\(\)\);/);
});

test("app.js: the fresh page is Receive Kaspa's, titled Receive, with the address's name above the QR", () => {
  const fresh = fnOf(app, "openReceiveKaspaScreen");
  assert.match(fresh, /async function openReceiveKaspaScreen\(\{ switcher = null \} = \{\}\)/);
  assert.match(fresh, /\{ \.\.\.RECEIVE_SCREEN_OPTIONS, title: RECEIVE_SWITCHER\.title, switcher, label: \(address\) => ownAddressLabelFor\(address\) \}/);
  assert.equal((fresh.match(/screenOptions/g) || []).length, 5, "every paint of the screen uses the same options");
  assert.doesNotMatch(fresh, /\.\.\.RECEIVE_SCREEN_OPTIONS \}/);
});

test("app.js: the switcher chrome - title alone up top, pills when there are two pages, Done at the bottom", () => {
  const chrome = fnOf(app, "setChattingAddressChrome");
  assert.match(chrome, /header\.querySelector\("\[data-chatting-address-done\]"\)\.hidden = !title \|\| Boolean\(switcher\);/);
  assert.match(chrome, /chattingAddressScreen\.classList\.toggle\("receive-switcher", Boolean\(switcher\)\);/);
  assert.match(chrome, /pills\.hidden = !switcher \|\| walletReceivePages\.length < 2;/);
  assert.match(chrome, /setSelectedPill\(pills, "receive-page", switcher\);/);
  assert.match(chrome, /if \(bar\) bar\.hidden = !switcher;/);
  // any other opening (Profile's row, the fund button) clears it
  assert.match(chrome, /if \(!switcher\) chattingAddressScreen\.querySelector\("\.chatting-address-card"\)\?\.style\.removeProperty\("--receive-qr-size"\);/);
});

test("app.js: the label line and the QR fitted after every paint", () => {
  assert.match(fnOf(app, "openChattingAddressScreen"), /setChattingAddressLabel\(options\.label, address\);/);
  const label = fnOf(app, "setChattingAddressLabel");
  assert.match(label, /const label = typeof labelOrFn === "function" \? labelOrFn\(address\) : labelOrFn;/);
  assert.match(label, /labelEl\.hidden = !label;/);
  assert.match(label, /fitReceiveSwitcherQr\(\);/);
  // a warmed fresh address gets its name once it's on the list
  assert.match(fnOf(app, "openReceiveKaspaScreen"), /\} else if \(switcher\) \{\n[^\n]*\n\s+setChattingAddressLabel\(screenOptions\.label, resolved\);/);
  const fit = fnOf(app, "fitReceiveSwitcherQr");
  assert.match(fit, /classList\.contains\("receive-switcher"\)/);
  assert.match(fit, /card\.style\.setProperty\("--receive-qr-size", `\$\{RECEIVE_QR_MAX\}px`\);\n\s+card\.style\.setProperty\("--receive-qr-size", `\$\{receiveQrFitSize\(body\.scrollHeight - body\.clientHeight\)\}px`\);/);
  assert.match(app, /window\.addEventListener\("resize", \(\) => fitReceiveSwitcherQr\(\), \{ passive: true \}\);/);
});

test("index.html: pills Fresh then Chatting under the header, the label above the QR, Done after the body", () => {
  const start = html.indexOf("data-chatting-address-screen");
  const screen = html.slice(start, html.indexOf("<!-- Profile > Apps", start));
  const header = screen.indexOf("</header>");
  const pills = screen.indexOf("data-receive-switcher-pills");
  const body = screen.indexOf('class="chatting-address-body"');
  assert.ok(header < pills && pills < body, "pills between the header and the body");
  assert.ok(screen.indexOf('data-receive-page="fresh"') < screen.indexOf('data-receive-page="chatting"'), "Fresh Address on the left");
  assert.match(screen, /<button type="button" class="sk-select-pill" data-receive-page="fresh" aria-pressed="false">Fresh Address<\/button>/);
  assert.match(screen, /<button type="button" class="sk-select-pill" data-receive-page="chatting" aria-pressed="false">Chatting Address<\/button>/);
  assert.ok(screen.indexOf("data-chatting-address-label") < screen.indexOf("chatting-address-qr-frame"), "label above the QR");
  assert.ok(screen.indexOf("data-receive-switcher-bar") > screen.indexOf("data-chatting-address-status"), "Done at the bottom");
  assert.match(screen, /<button type="button" class="receive-switcher-done" data-receive-switcher-done>Done<\/button>/);
  for (const marker of ["data-receive-switcher-pills hidden", "data-chatting-address-label hidden", "data-receive-switcher-bar hidden"]) {
    assert.ok(screen.includes(marker), `${marker}: off until Wallet's Receive`);
  }
});

test("styles.css: full height, never scrolls, the QR at --receive-qr-size", () => {
  assert.match(css, /K 5d9bb760: Wallet's Receive/);
  assert.match(css, /\.chatting-address-screen\.receive-switcher \.chatting-address-card \{ height: min\(780px, calc\(var\(--app-h, 100dvh\) - 44px\)\); max-height: none; \}/);
  assert.match(css, /\.chatting-address-screen\.receive-switcher \.chatting-address-body \{ overflow: hidden; justify-content: flex-start;/);
  assert.match(css, /\.chatting-address-screen\.receive-switcher \.chatting-address-qr-frame canvas \{ width: var\(--receive-qr-size, 240px\) !important; height: var\(--receive-qr-size, 240px\) !important;/);
  assert.match(css, /\.receive-switcher-pills\[hidden\], \.receive-switcher-bar\[hidden\], \.chatting-address-label\[hidden\] \{ display: none; \}/);
});

// MARK: - kUSDT Address Visibility

test("Used: anything known says so, else unknown (a probe answers); the Chatting Address always", () => {
  const empty = makeHolding(3, "kaspa:qtest", 0n, 0);
  assert.equal(visibilityKnownUsed(makeHolding(null, "kaspa:qchat", 0n, 0)), true);
  assert.equal(visibilityKnownUsed(empty), null);
  assert.equal(visibilityKnownUsed(makeHolding(3, "kaspa:qtest", 5n, 1)), true);
  assert.equal(visibilityKnownUsed(makeHolding(3, "kaspa:qtest", 0n, 2)), true, "coins");
  assert.equal(visibilityKnownUsed(empty, { usedIndices: new Set([3]) }), true);
  assert.equal(visibilityKnownUsed(empty, { kasSompi: 1n }), true);
  assert.equal(visibilityKnownUsed(empty, { kasSompi: 0n }), null);
  assert.equal(visibilityKnownUsed(empty, { activity: [{ holdingId: empty.id }] }), true);
  assert.equal(visibilityKnownUsed(empty, { activity: [{ holdingId: "s9" }] }), null);
});

// K 46bde0ad (owner 2026-12-01) changed the right side: kUSDT when it holds some, else Used / Unused
// as Kaspa's list says it, no KAS (tools/test-ios-46bde0ad-swap.mjs covers it).
test("a row's right side: kUSDT when held, else Used / Unused / checking; unknown or zero amounts blank", () => {
  assert.deepEqual(visibilityBalanceTags({ units: 1_500_000n, used: true }), [{ kind: "kusdt", units: 1_500_000n }]);
  assert.deepEqual(visibilityBalanceTags({ units: null, used: null }), [{ kind: "checking" }], "never a guessed 0");
  assert.deepEqual(visibilityBalanceTags({ units: 0n, used: false }), [{ kind: "unused" }]);
  assert.deepEqual(visibilityBalanceTags({ units: 0n, used: true }), [{ kind: "used" }]);
});

test("kusdt-screens.js: Visibility rows as Kaspa's - name, tags, the empty page first, probes kept", () => {
  const render = fnOf(screens, "renderVisibility");
  assert.match(render, /const name = String\(deps\.customLabel\?\.\(h\.spendingIndex\) \|\| ""\)\.trim\(\);/);
  assert.match(render, /\$\{name \? `<span class="spending-visibility-label">\$\{esc\(name\)\}<\/span>` : ""\}/);
  assert.match(render, /data-kusdt-vis-tags="\$\{h\.spendingIndex\}"/);
  // amounts stay blank until kUSDT has been looked up
  assert.match(render, /units: heldList == null \? null : h\.units/);
  // the Chatting Address: its kUSDT, always Used (no KAS since K 46bde0ad)
  assert.match(render, /units: heldList == null \? null : \(chatting\?\.units \?\? 0n\), used: true/);
  // the page that couldn't be derived says so first, then the Chatting Address
  assert.match(render, /list\.innerHTML = \(rows\.length \? "" : `<p class="spending-address-empty">\$\{esc\(KUSDT_TEXT\.visibilityEmptyPage\)\}<\/p>`\) \+ chattingRow \+ rows\.map/);
  // filled in five at a time (only rows on screen since K 46bde0ad), kept for repaints, dropped
  // after a switch
  assert.match(render, /while \(running < 5 && queue\.length && token === visToken\)/);
  assert.match(render, /await deps\.spendingUsage\?\.\(h\.address\)/);
  assert.match(render, /if \(!usage \|\| token !== visToken \|\| deps\.account\(\) !== owner\) return;/);
  assert.match(render, /visProbed\.set\(h\.address,/);
  const state = fnOf(screens, "visibilityRowState");
  assert.match(state, /const kasSompi = cached\.kasSompi \?\? probed\.kasSompi \?\? null;/);
  const open = fnOf(screens, "openVisibility");
  assert.match(open, /visProbed = new Map\(\);\n\s+deps\.resetSpendingUsage\?\.\(\);/);
  assert.doesNotMatch(screens, /amountTagHtml/);
});

test("app.js: Visibility's KAS and Used from Manage Addresses' cache, then the row's own read", () => {
  assert.match(app, /spendingKasInfo: \(address\) => \{\n\s+const entry = loadSpendingBalCache\(\)\[address\];/);
  assert.match(app, /return \{ kasSompi: kas == null \? null : kasToSompi\(kas\), used: entry\?\.used === true \? true : null \};/);
  assert.match(app, /spendingUsage: async \(address\) => \{\n\s+const usage = await spendingUsageFor\(address\);/);
  assert.match(app, /resetSpendingUsage: \(\) => spendingUsageCache\.clear\(\),/);
  assert.match(app, /chattingKasSompi: \(\) => sompiFromUserText\(String\(currentBalanceKas \?\? ""\)\),/);
});

// MARK: - Manage kUSDT swipe to hide

test("kusdt-screens.js: Manage kUSDT rows swipe left to hide, never the Chatting Address", () => {
  const row = fnOf(screens, "holdingRowHtml");
  assert.match(row, /\$\{chatting \? "" : ` data-kusdt-swipe-row="\$\{id\}"`\}/);
  const mount = fnOf(screens, "mountManage");
  assert.match(mount, /manageSwipes = attachRowSwipes\(listEl, \{\n\s+rowAttr: "data-kusdt-swipe-row",/);
  assert.match(mount, /enabled: \(\) => !manageEl\.hidden && !inlineRenameActive\(\),/);
  assert.match(mount, /actionsFor: \(\) => \(\{ left: \[\{ id: "hide", title: "Hide", icon: "eyeSlash", tint: "orange" \}\], right: \[\], fullLeft: true \}\),/);
  assert.match(mount, /onAction\(id\) \{ hideHolding\(wallet\.holdingById\(id\)\); \},/);
  assert.match(fnOf(screens, "renderManage"), /manageSwipes\?\.refresh\(\);/);
  // the ⋮'s Hide Address and the swipe share one rule
  const hide = fnOf(screens, "hideHolding");
  assert.match(hide, /if \(!h \|\| h\.spendingIndex == null\) return;/);
  assert.match(hide, /if \(wallet\.isListed\(h\)\) wallet\.toggleListed\(h\);/);
  assert.match(fnOf(screens, "openRowMenu"), /\} else if \(choice === "hide"\) \{\n\s+hideHolding\(h\);/);
  assert.match(css, /\.kusdt-holding-list > \.spending-address-row\[data-kusdt-swipe-row\] \{ touch-action: pan-y pinch-zoom; \}/);
  assert.match(css, /\.kusdt-holding-list \{ position: relative; \}/);
});

test("no Open Trestly row under the card: since K 46bde0ad it's a pill on the Total Balance card", () => {
  assert.doesNotMatch(screens, /class="[^"]*open-trestly-row/);
  assert.match(fnOf(screens, "summaryHtml"), /\$\{openTrestlyPillHtml\(\)\}/);
});

console.log(`\n${passed} passed`);
