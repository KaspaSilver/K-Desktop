// K 5d9bb760, Wallet's Receive: a full-height sheet with the QR at once (ReceiveSwitcherSheet): a fresh
// address first, Fresh Address (left) and Chatting Address (right) to switch, Done at the bottom, one
// screen that never scrolls (no title row, the QR shrinks to the space left, up to 240). Its kUSDT
// Address Visibility and Manage kUSDT parts left with kUSDT (K cf8b57dd). Plain node, from the repo root:
//
//   node tools/test-ios-5d9bb760-receive.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RECEIVE_SWITCHER, receiveSwitcherPages, receiveQrFitSize, RECEIVE_QR_MAX, RECEIVE_QR_MIN } from "../ui/receive-waiting.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const html = read("index.html");
const css = read("ui/styles.css");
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
  assert.match(chrome, /if \(bar\) \{ bar\.hidden = !switcher;/);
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

console.log(`\n${passed} passed`);
