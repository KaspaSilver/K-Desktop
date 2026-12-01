// node tools/test-ios-ad71d70b.mjs - K ad71d70b (owner 2026-11-30), "Quantum tags: spent Cold
// Storage addresses lose theirs; Explorer shows key exposure":
// - Cold Storage: a quantum address that sent something out reads Not Quantum Protected at once
//   (marked at broadcast, checked on every reload, the one after coins move too); receiving or being
//   Used never changes it.
// - Address cards: the quantum tag has its own line under the name, above the balance.
// - Explorer: a small tag under the address says Public Key Exposed (a regular address, or a quantum
//   one that has spent) or Quantum Resistant; a link opened over another address page shows the new
//   address.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addressKeyKind, spendsFrom, keyExposure as rememberingKeyExposure, keyExposureTag, KEY_EXPOSURE_MAX_PAGES,
} from "../engine/explorer.js";
import { quantumRedeemScript, quantumAddressForRedeem } from "../engine/quantum.js";
import { encodeAddress, AddressVersion } from "../engine/kachat-names/registry-state.js";
import { coldQuantumTone } from "../ui/cold-cards.js";

// K 5d9bb760 L15 remembers answers per address; these checks each walk afresh.
const keyExposure = (options) => rememberingKeyExposure({ memory: null, ...options });

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const app = read("ui/app.js");
const cold = read("ui/coldstorage.js");
const explorerUi = read("ui/explorer.js");
const explorerCss = read("ui/explorer.css");
const css = read("ui/styles.css");
const inlineRename = read("ui/inline-rename.js");

// --- source extraction (as tools/test-wallet-screen-races.mjs) ---------------------------------
function skipLiteral(src, i) {
  const c = src[i];
  if (c === "/" && src[i + 1] === "/") { const end = src.indexOf("\n", i); return end < 0 ? src.length : end; }
  if (c === "/" && src[i + 1] === "*") return src.indexOf("*/", i + 2) + 2;
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < src.length; j += 1) { if (src[j] === "\\") { j += 1; continue; } if (src[j] === c) return j + 1; }
  }
  if (c === "`") {
    for (let j = i + 1; j < src.length; j += 1) {
      if (src[j] === "\\") { j += 1; continue; }
      if (src[j] === "`") return j + 1;
      if (src[j] === "$" && src[j + 1] === "{") j = matchClose(src, j + 1, "{", "}") - 1;
    }
  }
  return i;
}
function matchClose(src, open, a, b) {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const next = skipLiteral(src, i);
    if (next !== i) { i = next - 1; continue; }
    if (src[i] === a) depth += 1;
    else if (src[i] === b) { depth -= 1; if (depth === 0) return i + 1; }
  }
  throw new Error("unbalanced source");
}
/** A function's source, by name. */
function fnOf(src, name) {
  const match = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
  assert.ok(match, `function ${name} in the source`);
  const paramsEnd = matchClose(src, match.index + match[0].length - 1, "(", ")");
  const bodyStart = src.indexOf("{", paramsEnd);
  return src.slice(match.index, matchClose(src, bodyStart, "{", "}"));
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
}

const bytes = (fill, length = 32) => new Uint8Array(length).fill(fill);
const regular = encodeAddress("kaspa", AddressVersion.pubKey, bytes(0x33));
const ecdsa = encodeAddress("kaspa", AddressVersion.pubKeyECDSA, bytes(0x02, 33));
const quantum = quantumAddressForRedeem(quantumRedeemScript(bytes(0x11)), "kaspa");
const testnetQuantum = quantumAddressForRedeem(quantumRedeemScript(bytes(0x12)), "kaspatest");
const other = encodeAddress("kaspa", AddressVersion.pubKey, bytes(0x44));
const tx = (id, { from = [], to = [] } = {}) => ({
  id,
  inputs: from.map((address) => ({ address, amount: 1 })),
  outputs: to.map((address) => ({ address, amount: 1 })),
});

// --- Explorer: the key-exposure tag (K ExplorerKeyExposureTag) ----------------------------------

await test("explorer: a regular address is its key; a script hash is P2SH; anything else can't be read", () => {
  assert.equal(addressKeyKind(regular), "regular");
  assert.equal(addressKeyKind(ecdsa), "regular", "an ECDSA key address shows its key too");
  assert.equal(addressKeyKind(quantum), "scriptHash");
  assert.equal(addressKeyKind(testnetQuantum), "scriptHash");
  assert.equal(addressKeyKind(quantum.toUpperCase()), "scriptHash", "a compact QR's upper case");
  assert.equal(addressKeyKind("kaspa:not-an-address"), null);
  assert.equal(addressKeyKind(""), null);
  assert.equal(addressKeyKind(`${quantum.slice(0, -1)}x`), null, "a bad checksum");
});

await test("explorer: only an input spending from the address counts, accepted or not", () => {
  assert.equal(spendsFrom([tx("a", { to: [quantum] })], quantum), false, "receiving reveals nothing");
  assert.equal(spendsFrom([tx("b", { from: [quantum], to: [other] })], quantum), true);
  assert.equal(spendsFrom([{ ...tx("c", { from: [quantum.toUpperCase()] }), isAccepted: false }], quantum), true);
  assert.equal(spendsFrom([], quantum), false);
});

await test("explorer: a regular address is Public Key Exposed without reading any history", async () => {
  let reads = 0;
  const fetchPage = async () => { reads += 1; return { transactions: [], next: null }; };
  assert.equal(await keyExposure({ address: regular, loaded: [], nextPageBefore: 5, fetchPage }), "regular");
  assert.equal(await keyExposure({ address: ecdsa, fetchPage }), "regular");
  assert.equal(reads, 0);
  assert.equal(await keyExposure({ address: "kaspa:nope", fetchPage }), "unknown");
});

await test("explorer: a quantum address stays Quantum Resistant until it sends, however often it receives", async () => {
  const received = [tx("r1", { to: [quantum] }), tx("r2", { from: [other], to: [quantum] })];
  assert.equal(await keyExposure({ address: quantum, loaded: received, nextPageBefore: null, fetchPage: () => assert.fail("no more pages") }), "hidden");
  assert.equal(await keyExposure({ address: quantum, loaded: [...received, tx("s", { from: [quantum], to: [other] })], nextPageBefore: 9, fetchPage: () => assert.fail("the first page answers") }), "exposedBySpend");
});

await test("explorer: the history is walked for a spend, up to 25 more pages, then Couldn't Check", async () => {
  // a spend on the third page
  const asked = [];
  const pages = new Map([[100, { transactions: [tx("p1", { to: [quantum] })], next: 90 }], [90, { transactions: [], next: 80 }], [80, { transactions: [tx("p3", { from: [quantum] })], next: 70 }]]);
  assert.equal(await keyExposure({ address: quantum, loaded: [], nextPageBefore: 100, fetchPage: async (before) => { asked.push(before); return pages.get(before); } }), "exposedBySpend");
  assert.deepEqual(asked, [100, 90, 80]);
  // the end of the history with no spend
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 1, fetchPage: async () => ({ transactions: [tx("x", { to: [quantum] })], next: null }) }), "hidden");
  // deeper than the walk goes
  let reads = 0;
  const endless = async (before) => { reads += 1; return { transactions: [tx(`e${before}`, { to: [quantum] })], next: before - 1 }; };
  assert.equal(KEY_EXPOSURE_MAX_PAGES, 25);
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 1000, fetchPage: endless }), "unknown");
  assert.equal(reads, 25);
  // exactly 25 more pages, the last one ending the history: an answer
  reads = 0;
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 25, fetchPage: async (before) => { reads += 1; return { transactions: [], next: before > 1 ? before - 1 : null }; } }), "hidden");
  assert.equal(reads, 25);
  // a page that can't be read, or the page gone: never "Quantum Resistant"
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 3, fetchPage: async () => { throw new Error("offline"); } }), "unknown");
  assert.equal(await keyExposure({ address: quantum, nextPageBefore: 3, fetchPage: async () => ({ transactions: [], next: 2 }), cancelled: () => true }), "unknown");
});

await test("explorer: the tag's words and tones", () => {
  assert.deepEqual(keyExposureTag("regular"), { title: "Public Key Exposed", tone: "red", icon: "lockOpen" });
  assert.deepEqual(keyExposureTag("exposedBySpend"), { title: "Public Key Exposed", tone: "orange", icon: "lockOpen" });
  assert.deepEqual(keyExposureTag("hidden"), { title: "Quantum Resistant", tone: "green", icon: "lockShield" });
  assert.deepEqual(keyExposureTag("unknown"), { title: "Couldn't Check", tone: "gray", icon: "questionCircle" });
  assert.deepEqual(keyExposureTag(null), { title: "Checking…", tone: "gray", icon: "shield" });
});

await test("explorer: the tag sits under the address, above Copy / QR Code, and is asked once per loaded page", () => {
  const page = fnOf(explorerUi, "addressPageHtml");
  assert.match(page, /<span class="kx-two-lines kx-mono">\$\{esc\(twoLines\(info\.address\)\)\}<\/span>\n\s+\$\{keyExposureHtml\(entry\)\}\n\s+<span class="kx-chips">/);
  assert.match(fnOf(explorerUi, "keyExposureHtml"), /data-kx-key-exposure>\$\{ICONS\[tag\.icon\]\}<span>\$\{esc\(tag\.title\)\}<\/span>/);
  for (const icon of ["lockOpen", "lockShield", "shield", "questionCircle"]) assert.match(explorerUi, new RegExp(`\\n  ${icon}: svg\\(`));
  const load = fnOf(explorerUi, "loadRoute");
  assert.match(load, /\[entry\.value\] = await Promise\.all\(\[fetchAddress\(entry\.id\), ensureStats\(\)\]\);\n\s+checkKeyExposure\(entry\);/);
  const check = fnOf(explorerUi, "checkKeyExposure");
  assert.match(check, /if \(!info \|\| entry\.exposureOf === info\) return;/);
  assert.match(check, /const mine = \(\) => routes\.includes\(entry\) && entry\.value === info;/);
  assert.match(check, /fetchPage: \(before\) => fetchAddressPage\(info\.address, before\),/);
  assert.match(check, /cancelled: \(\) => !mine\(\),/);
  // the answer goes to its own page only, and only that page's tag is drawn again
  assert.match(check, /if \(!mine\(\)\) return;\n\s+entry\.exposure = exposure;\n\s+if \(routes\.at\(-1\) !== entry\) return;/);
  assert.match(check, /tagEl\.outerHTML = keyExposureHtml\(entry\);/);
  for (const tone of ["red", "orange", "green", "gray"]) assert.match(explorerCss, new RegExp(`\\.kx-key-${tone} \\{ color:`));
  assert.match(explorerCss, /\.kx-key-tag \{ display: inline-flex;[^}]*background: color-mix\(in srgb, currentColor 15%, transparent\); \}/);
});

await test("explorer: a link opened over another address page is a page of its own, loaded for its route", () => {
  const open = fnOf(explorerUi, "openRoute");
  assert.match(open, /const entry = \{ \.\.\.route, value: null, failure: null, scrollTop: 0 \};/);
  assert.match(open, /routes\.push\(entry\);\n\s+updateLive\(\);\n\s+showPage\(\);\n\s+loadRoute\(entry\);/);
  // a slow answer for the page underneath never draws over the one on top
  assert.match(fnOf(explorerUi, "loadRoute"), /if \(routes\.at\(-1\) === entry\) renderPage\(\);\n\}$/);
  assert.match(fnOf(explorerUi, "openExplorerRoute"), /openRoute\(\{ type: route\.type, id: String\(route\.id\) \}\);/);
});

// --- Address cards: the quantum tag on its own line --------------------------------------------

await test("cards: the quantum tag has its own line under the name, above the balance", () => {
  const row = fnOf(app, "spendingRowHtml");
  assert.match(row, /<span class="address-card-head"><strong class="address-card-name">\$\{escapeHtml\(label\)\}<\/strong>\n\s+<span class="spending-address-row-menu-wrap">/);
  assert.match(row, /<\/span>\n\s+<\/span>\n\s+\$\{tag\}\n\s+<span class="address-card-amount" data-spending-balance-cell="\$\{index\}">/);
  const chatting = fnOf(app, "chattingAddressRowHtml");
  assert.match(chatting, /<\/span>\n\s+<span class="quantum-tag plain">Not Quantum Protected<\/span>\n\s+<span class="address-card-amount" data-chatting-row-balance>/);
  const coldCard = fnOf(cold, "addressCardHtml");
  assert.match(coldCard, /<span class="address-card-head"><strong class="address-card-name">\$\{label\}<\/strong>\$\{corner\}<\/span>\n\s+\$\{coldQuantumTagHtml\(entry\)\}\n\s+<span class="address-card-amount"/);
  // nothing shrinks or wraps it any more, and it stays while the name is typed
  assert.doesNotMatch(app, /fitAddressCardTags|addressTagFitTimer/);
  assert.doesNotMatch(css, /tag-wraps|\.address-card-head \.quantum-tag|\.address-card\.renaming \.quantum-tag/);
  assert.match(css, /\/\* K ad71d70b: an address card's quantum tag has its own line under the name, above the balance/);
  assert.match(css, /\.address-card-body > \.quantum-tag \{ max-width: 100%; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.doesNotMatch(inlineRename, /the quantum tag steps aside/);
});

// --- Cold Storage: a spent quantum address loses its tag at once --------------------------------

await test("cold: receiving or being Used never takes the tag; only a spend does", () => {
  assert.equal(coldQuantumTone({ quantum: true, spent: false, funded: true }), "safe", "a used, funded quantum address that never sent");
  assert.equal(coldQuantumTone({ quantum: true, spent: false, funded: false }), "safe");
  assert.notEqual(coldQuantumTone({ quantum: true, spent: true, funded: false }), "safe");
  assert.notEqual(coldQuantumTone({ quantum: true, spent: true, funded: true }), "safe");
  // the tag reads only the spent marks, never the Used marks
  const tag = fnOf(cold, "coldQuantumTagHtml");
  assert.match(tag, /spent: detailQuantumSpent\.has\(String\(entry\.address \|\| ""\)\.toLowerCase\(\)\),/);
  assert.doesNotMatch(tag, /everUsed|marks\.used/);
});

await test("cold: marked at its own broadcast, so the tag goes at once", () => {
  const broadcast = fnOf(cold, "sendBroadcast");
  assert.match(broadcast, /if \(flow\.unsigned\.isQuantumSource\) \{[\s\S]*markQuantumAddress\("spent", flow\.fromAddress, owner\);[\s\S]*?detailQuantumSpent\.add\(String\(flow\.fromAddress\)\.toLowerCase\(\)\);/); // owner: K 5d9bb760 L3
});

await test("cold: every reload checks again, the one after coins move too; a mark is never taken back", () => {
  const load = fnOf(cold, "loadDetail");
  // local marks show at once, added to what's known, never a fresh set that drops a found spend
  assert.match(load, /for \(const address of quantum\) \{\n\s+if \(loadQuantumMarks\(\)\.spent\.has\(address\)\) detailQuantumSpent\.add\(address\);\n\s+\}/);
  assert.doesNotMatch(load, /detailQuantumSpent = new Set/);
  assert.match(load, /const toCheck = quantum\.filter\(\(address\) => !detailQuantumSpent\.has\(address\)\);/);
  assert.match(load, /const spent = await coldQuantumSpentState\(address\);\n\s+if \(detailToken !== token\) return;\n\s+if \(spent === true\) \{ detailQuantumSpent\.add\(address\); render\(\); \}/);
  // the reload after activity is loadDetail, so it checks too (K: the balances-only one as well)
  assert.match(cold, /const coldReloadAfterActivity = coldActivityReloader\(async \(\) => \{\n\s+if \(!deps \|\| !activeAccountId \|\| showingVisibility \|\| detailBusy\) return;\n\s+await loadDetail\(\);/);
  // asked on every reload, as K's quantumAddressSpentState (a "not spent" is reused for 10 minutes
  // since K ad477625: tools/test-ios-ad477625.mjs)
  const state = fnOf(cold, "coldQuantumSpentState");
  assert.doesNotMatch(cold, /coldQuantumUnspentSeenAt/);
  assert.match(state, /if \(loadQuantumMarks\(\)\.spent\.has\(lowered\)\) return true;/);
  assert.match(state, /if \(spent === true\) markQuantumAddress\("spent", lowered\);/);
  // another account starts from its own marks
  assert.match(fnOf(cold, "resetColdStorageForAccount"), /detailQuantumSpent = new Set\(\);/);
});

console.log(`\nios ad71d70b: ${passed} passed`);
