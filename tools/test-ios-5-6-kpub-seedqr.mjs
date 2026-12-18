// K 5.6 f17b8a63 and 01fb2214 (owner 2026-12-15): Settings > Account > Extended Public Key (the account's kpubs, each
// checked against its own addresses), SeedQR for KasSigner (shown from View Words, scanned on import; KasSigner's
// spec/vectors/v107/seedqr) and Manage Addresses' Hide Empty Used Addresses. Plain node, from the repo root:
//   node tools/test-ios-5-6-kpub-seedqr.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { standardSeedQr, wordsFromStandard, wordsFromCompact, wordsFromPlainText, seedQrWords, seedQrWordsFromBytes } from "../engine/seedqr.js";
import { BIP39_ENGLISH } from "../ui/bip39-english.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(repo, file), "utf8");
const app = read("ui/app.js");
const html = read("index.html");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
const hex = (text) => Uint8Array.from(text.match(/../g), (b) => parseInt(b, 16));
const ascii = (bytes) => new TextDecoder().decode(bytes);

globalThis.WebSocket = globalThis.WebSocket || class {};
const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });
const { deriveAccountKpubs, importMnemonic, deriveSpendingWallet } = await import("../engine/wallet.js");

// BIP39's own test phrase: public, nobody's account
const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

await test("Extended Public Key: both branches, each checked against the account's own addresses", () => {
  const chatting = importMnemonic(kaspa, ABANDON).address;
  const k = deriveAccountKpubs(kaspa, ABANDON, "", { chattingAddress: chatting, networkId: "mainnet" });
  assert.match(k.chatting, /^kpub[1-9A-HJ-NP-Za-km-z]{100,}$/);
  assert.match(k.addresses, /^kpub/);
  assert.notEqual(k.chatting, k.addresses);
  // what each gives is the account's own: the Chatting Address, Manage Addresses' first
  assert.equal(kaspa.PublicKeyGenerator.fromXPub(k.chatting).receiveAddressAsStrings("mainnet", 0, 1)[0], chatting);
  assert.equal(kaspa.PublicKeyGenerator.fromXPub(k.addresses).receiveAddressAsStrings("mainnet", 0, 1)[0], deriveSpendingWallet(kaspa, ABANDON, 0).address);
  // a wrong chatting address, another wallet's path: no chatting kpub; Other Addresses still there
  assert.equal(deriveAccountKpubs(kaspa, ABANDON, "", { chattingAddress: "kaspa:qqwrong", networkId: "mainnet" }).chatting, null);
  assert.equal(deriveAccountKpubs(kaspa, ABANDON, "", { chattingAddress: chatting, sourceFamily: "kaspaLegacy972", networkId: "mainnet" }).chatting, null);
  // another chatting index: checked at that index
  const second = (kaspa.PublicKeyGenerator.fromXPub(k.chatting).receiveAddressAsStrings("mainnet", 1, 2))[0];
  assert.equal(deriveAccountKpubs(kaspa, ABANDON, "", { chattingAddress: second, chattingIndex: 1, networkId: "mainnet" }).chatting, k.chatting);
  // a passphrase is another account
  assert.notEqual(deriveAccountKpubs(kaspa, ABANDON, "x", { chattingAddress: chatting, networkId: "mainnet" }).addresses, k.addresses);
  assert.deepEqual(deriveAccountKpubs(kaspa, "", "", {}), { chatting: null, addresses: null });
});

await test("SeedQR: KasSigner's v1.0.7 vectors, round trips, refusals", () => {
  const abandon12 = [...Array(11).fill("abandon"), "about"];
  const abandon24 = [...Array(23).fill("abandon"), "art"];
  const zoo12 = [...Array(11).fill("zoo"), "wrong"];
  const vectors = [
    ["abandon12", abandon12, "00000000000000000000000000000000", "303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303033"],
    ["abandon24", abandon24, "0000000000000000000000000000000000000000000000000000000000000000", "303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030303030313032"],
    ["zoo12", zoo12, "ffffffffffffffffffffffffffffffff", "323034373230343732303437323034373230343732303437323034373230343732303437323034373230343732303337"],
  ];
  for (const [name, words, compact, standard] of vectors) {
    const digits = ascii(hex(standard));
    assert.deepEqual(wordsFromCompact(hex(compact), BIP39_ENGLISH), words, `${name}.compact`);
    assert.deepEqual(wordsFromStandard(digits, BIP39_ENGLISH), words, `${name}.standard`);
    assert.equal(standardSeedQr(words, BIP39_ENGLISH), digits, `encode ${name}`);
    assert.deepEqual(wordsFromPlainText(words.join(" "), BIP39_ENGLISH), words, `${name}.plain`);
    // as the scanner hands them over: the code's bytes
    assert.deepEqual(seedQrWordsFromBytes(hex(standard), BIP39_ENGLISH), words);
    assert.deepEqual(seedQrWordsFromBytes(hex(compact), BIP39_ENGLISH), words);
  }
  for (let n = 0; n < 300; n += 1) {
    const bytes = Uint8Array.from({ length: n % 2 ? 32 : 16 }, () => Math.floor(Math.random() * 256));
    if (bytes.every((b) => b >= 0x20 && b <= 0x7e)) continue;
    const words = wordsFromCompact(bytes, BIP39_ENGLISH);
    const digits = standardSeedQr(words, BIP39_ENGLISH);
    assert.deepEqual(wordsFromStandard(digits, BIP39_ENGLISH), words, `round trip ${n}`);
  }
  assert.equal(standardSeedQr(Array(12).fill("abandon"), BIP39_ENGLISH), null, "bad checksum");
  assert.equal(seedQrWords({ text: "0".repeat(47) }, BIP39_ENGLISH), null, "47 digits");
  assert.equal(seedQrWords({ text: "kaspa:qqxyz", payload: new Uint8Array(20).fill(1) }, BIP39_ENGLISH), null, "junk");
  assert.equal(wordsFromCompact(new TextEncoder().encode("abcdefghijklmnop"), BIP39_ENGLISH), null, "plain text is no seed");
  assert.equal(seedQrWords({ text: "9999" + "0".repeat(44) }, BIP39_ENGLISH), null, "an index past 2047");
});

await test("the SeedQR is a numeric code at L: 25 by 25 for 12 words, 29 by 29 for 24", () => {
  const q12 = QRCode.create([{ data: standardSeedQr([...Array(11).fill("abandon"), "about"], BIP39_ENGLISH), mode: "numeric" }], { errorCorrectionLevel: "L" });
  const q24 = QRCode.create([{ data: standardSeedQr([...Array(23).fill("abandon"), "art"], BIP39_ENGLISH), mode: "numeric" }], { errorCorrectionLevel: "L" });
  assert.equal(q12.modules.size, 25);
  assert.equal(q24.modules.size, 29);
  assert.match(read("engine/qr.js"), /QRCode\.toCanvas\(canvas, \[\{ data: String\(digits\), mode: "numeric" \}\], \{\n    errorCorrectionLevel: "L",/);
});

await test("Settings > Account > Extended Public Key, View Words' SeedQR, import's Scan", () => {
  assert.match(html, /data-settings-kpub><span[^]*?<strong>Extended Public Key<\/strong>/);
  assert.ok(html.indexOf("data-settings-kpub>") > html.indexOf("data-settings-view-words>"));
  assert.ok(html.indexOf("data-settings-kpub>") < html.indexOf('data-shell-action="delete-account"'));
  assert.match(app, /unlock: \(\) => unlockForSeedPhrase\(\),/);
  assert.match(app, /deriveAccountKpubs\(engine\.kaspa, mnemonic, activeAccountPassphrase\(\), \{/);
  const kpub = read("ui/account-kpub.js");
  assert.match(kpub, /errorCorrectionLevel: "L"/);
  assert.doesNotMatch(kpub, /textContent = kpub|\$\{esc\(kpubs\[page\]\)\}/, "never the kpub as text");
  assert.match(kpub, /copied: "kpub copied to clipboard\."/);
  assert.match(html, /data-show-seedqr hidden>Show SeedQR for KasSigner<\/button>/);
  assert.match(app, /openSeedQrScreen\(\{ words: revealedMnemonic, hasPassphrase: Boolean\(activeSavedAccountRecord\(\)\?\.passphrase\) \}\)/);
  const screen = read("ui/seedqr-screen.js");
  assert.match(screen, /const SHOWN_MS = 60_000;/);
  assert.match(screen, /Your passphrase isn't in the code\./);
  assert.match(html, /data-import-seed-scan>Scan<\/button>/);
  assert.match(app, /const found = seedQrWordsFromBytes\(bytes, BIP39_ENGLISH\);/);
});

await test("Manage Addresses' + hides every empty used address at once, keeping what holds anything", () => {
  assert.match(app, /title: "Hide Empty Used Addresses", hint: "Takes every used address with nothing on it off this list\.", showsHint: true, startsGroup: true/);
  const start = app.indexOf("async function hideEmptyUsedNow()");
  const body = app.slice(start, app.indexOf("\n}\n", start));
  assert.match(body, /spendingBalancesBatchSompi\(targets\.map/, "a node's answer now");
  assert.match(body, /readKachatOwnersOfNames/);
  assert.match(body, /kusdtListedSpendingIndices\(\)/);
  assert.match(body, /Still checking which addresses are used\. Try again in a moment\./);
  assert.match(body, /`Addresses hidden: \$\{targets\.length\}\.`/);
});

console.log(`ios 5.6 kpub/seedqr: ${passed} passed`);
