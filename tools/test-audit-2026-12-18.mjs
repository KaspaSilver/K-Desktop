// The side-by-side audit with K iPhone 5.6 on testnet (2026-12-18): what Desktop drew or did differently, fixed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { totalCardKasText } from "../ui/wallet-balance.js";
import { stepScreenHtml } from "../ui/step-screen.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), timed = read("ui/timed-vault-screens.js"), inheritance = read("ui/inheritance-screens.js");
const timedCss = read("ui/timed-vaults.css"), inheritanceCss = read("ui/inheritance-vaults.css"), push = read("public/sw-push.js");
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

test("Received notices: the sentence is the banner's body, with no title (K b5ca77e2)", () => {
  assert.equal((app.match(/title: "",\n\s*body: receivedTitle\(/g) || []).length, 2);
  assert.match(push, /out\.title = kas \? "" : "Funds received";/);
  assert.match(app, /showCopyToast\(title && body \? `\$\{title\}: \$\{body\}` : title \|\| body\)/);
});

test("Total Balance cards drop trailing zeros (K 47463893 groupedAmount)", () => {
  const en = { commaDecimal: false };
  assert.equal(totalCardKasText(1_000_000_000_000n, "TKAS", en), "10,000 TKAS");
  assert.equal(totalCardKasText(699_999_796_400n, "TKAS", en), "6,999.997964 TKAS");
  assert.match(read("ui/coldstorage.js"), /totalCardKasText\(BigInt\(sompi \|\| 0\), KAS_UNIT\)/);
});

test("a vault's first step: Cancel at the top left, Continue alone at the bottom", () => {
  const html = stepScreenHtml({ title: "Backup", body: "", continueTitle: "Continue", cancelOnTop: true });
  assert.match(html, /class="ss-cancel ss-cancel-left" data-step="close">Cancel/);
  assert.doesNotMatch(html, /ss-bar-cancel/);
  // everywhere else a first step keeps Cancel beside Continue
  assert.match(stepScreenHtml({ title: "Send", body: "", continueTitle: "Continue" }), /ss-bar-cancel/);
  for (const source of [timed, inheritance]) assert.match(source, /const stepScreenHtml = \(options\) => baseStepScreenHtml\(\{ cancelOnTop: true, \.\.\.options \}\);/);
});

test("Go to Manage Addresses: a 50-point capsule, in Inheritance too, and Manage Addresses opens over the vault", () => {
  assert.match(timedCss, /\[data-step-screen\^="tv-"\] \.ss-body > \.ss-continue \{ flex: 0 0 auto; width: 100%; height: 50px; \}/);
  assert.match(inheritance, /data-step="manage">Go to Manage Addresses<\/button>/);
  assert.match(app, /function openManageAddressesOverSteps\(\) \{[\s\S]*?querySelectorAll\("\.step-screen:not\(\[hidden\]\)"\)[\s\S]*?el\.hidden = true;/);
  assert.match(read("ui/gifts.css"), /\.step-screen\[hidden\] \{ display: none; \}/);
});

test("Vault Actions: K's pill with the sliders, Scanning… while it scans", () => {
  assert.match(timed, /class="tv-actions-pill" data-tv-actions[^`]*\$\{ICONS\.sliders\}<span>\$\{scanning \? "Scanning…" : "Vault Actions"\}/);
  assert.match(timed, /scanning = true;\n\s*pageScreen\?\.update\?\.\(\);/);
  for (const css of [timedCss, inheritanceCss]) assert.match(css, /background: var\(--sheet-bg, var\(--panel\)\);[^}]*color: var\(--kaspa-ink\)/);
});

test("payer rows: the check first, filled when picked, the address cut in the middle; both vault kinds", () => {
  for (const source of [timed, inheritance]) assert.match(source, /const middleCut = \(address\) => \{[^}]*text\.slice\(0, 18\)\}…\$\{text\.slice\(-19\)\}/);
  assert.match(inheritance, /<i>\$\{payer\.index === picked \? INHERITANCE_ICONS\.check : INHERITANCE_ICONS\.circle\}<\/i>/);
  assert.match(timedCss, /\.tv-payer\.picked i svg circle \{ fill: var\(--kaspa-ink\); \}/);
});

test("address fields: Send's Paste and Scan QR pills; Scan QR wired on both", () => {
  assert.match(timed, /class="sk-recipient-pill" data-step="scan-trusted">\$\{SEND_ICONS\.scan\}/);
  assert.match(inheritance, /class="sk-recipient-pill" data-step="scan" data-field=/);
  assert.match(app, /scanAddress: \(\) => scanKaspaAddress\(\),/);
  assert.match(app, /scanQr: \(\) => scanKaspaAddress\(\),/);
});

test("Recovery Phrase: the check in one row, the first box focused, on to the next on a whole word", () => {
  assert.match(timed, /class="tv-words tv-check-words"/);
  assert.match(timedCss, /\.tv-check-words \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(timed, /isBip39Word\(word\) && bip39Matches\(word, 2\)\.length === 1/);
  assert.match(timed, /<span class="tv-phrase-links">/);
});

test("a vault's Review: Back until something went, the amount on one line, K's icons, steps while sending", () => {
  assert.match(timed, /if \(onBack\) swipe\.setBack\?\.\(back\);/);
  assert.match(timed, /tried = true;\n\s*swipe\.setBack\?\.\(null\);/);
  assert.match(timed, /onBack: \(\) => \{ screen\.el\.hidden = false; \},/);
  assert.match(timed, /const bigAmountHtml = \(sompi\) =>/);
  assert.match(timed, /address: plan\.through, icon: "branch",/);
  assert.match(read("ui/send-kaspa-components.js"), /const showOutcome = Boolean\(outcomeHtml\);/);
});

test("Send: Your Other Addresses inside the To card, its menu under the pill; the Chatting card's Send has its From fixed", () => {
  assert.match(app, /const pillsRow = sendKaspaRecipientCard\?\.querySelector\("\.sk-recipient-pills"\);/);
  assert.match(app, /registerActionMenu\("\[data-send-kaspa-own\]", \{ label: "Your Other Addresses", width: 310, placement: "title"/);
  assert.match(read("ui/send-steps.css"), /\.sk-own-pill \{ flex: 0 0 auto;/);
  assert.match(app, /else if \(what === "send"\) openSendKaspaModal\(\{ lockSource: true, sourceAddress: engine\.address \}\);/);
  assert.doesNotMatch(app, /"No domain"/);
});

test("Wallet: Covenants counts both kinds of vault; Portfolio shows nothing on testnet", () => {
  assert.match(app, /sompi \+= BigInt\(timedVaults\.totalSompi\(\) \|\| 0n\)/);
  assert.match(app, /sompi \+= BigInt\(inheritanceVaults\.totalSompi\(\) \|\| 0n\)/);
  assert.match(read("ui/portfolio.js"), /if \(IS_TESTNET \|\| !state\.portfolios\.length \|\| !price\) return "";/);
});

console.log(`audit 2026-12-18: ${passed} passed`);
