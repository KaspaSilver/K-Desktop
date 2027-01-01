// K 5cea3c5d and 3ec67648: Gift Kaspa starts on From, then the amount; Wallet's Assets row says where it leads; User
// Info's name field is empty while you edit; Choose an Address asks the chain whether a quantum address has spent;
// Used / Unused only on an empty address (Manage Addresses, Choose an Address, Cold Storage, multisig, Manage kUSDT).
// (K's media and parts caches keyed by txid have no match here: Desktop's groupings are kept per messages array.)
//
//   node tools/test-ios-5cea3c5d.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const app = read("ui/app.js"), html = read("index.html"), css = read("ui/wallet-home.css");
globalThis.CSS ??= { escape: (s) => String(s) };
const SK = await import("../ui/send-kaspa-components.js");
const { QUANTUM_INDEX_BASE } = await import("../engine/quantum.js");

await test("Gift Kaspa opens on From; the amount goes back to it; From is the first step", () => {
  assert.match(app, /if \(sendKaspaGift\) \{ makeSendKaspaGift\(\); goSendKaspaStep\(sendKaspaSourceLocked \? "amount" : "from", \{ instant: true \}\); return opened; \}/);
  assert.match(app, /if \(sendKaspaGift\) return step === "amount" \? \(sendKaspaSourceLocked \? null : "from"\) : step === "review" \? "amount" : step === "from" && sendKaspaGift\.amountSeen \? "amount" : null;/);
  assert.match(app, /if \(event\.target\.closest\("\[data-gift-from\]"\)\) \{ goSendKaspaStep\("from"\); return; \}/, "the From chip goes back to it");
});

await test("Wallet's Assets row: \"Tap to Manage Addresses\" under its name", () => {
  assert.match(html, /<span class="wallet-assets-copy"><span class="wallet-assets-name">Assets<\/span><small class="wallet-assets-hint">Tap to Manage Addresses<\/small><\/span>/);
  assert.match(css, /\.wallet-assets-hint \{ font-size: 12px; color: var\(--muted\);/);
});

await test("User Info: the name field is empty while you edit; an address-only name is cleared", () => {
  assert.match(app, /chatInfoNamePlaceholder = chatInfoNameInput\.placeholder;\n  chatInfoNameInput\.placeholder = "";/);
  assert.match(app, /if \(address && chatInfoNameInput\.value\.trim\(\)\.toLowerCase\(\) === address\) \{ chatInfoNameInput\.value = ""; chatInfoShownName = ""; syncChatInfoSave\(\); \}/);
  assert.match(app, /if \(chatInfoNamePlaceholder != null && !chatInfoNameInput\.placeholder\) chatInfoNameInput\.placeholder = chatInfoNamePlaceholder;/);
});

/** A list element just enough for mountOwnAddressList: its HTML, and slots looked up by attribute. */
function fakeList() {
  const slots = new Map();
  const list = {
    isConnected: true, dataset: {}, html: "", addEventListener() {},
    set innerHTML(value) { this.html = value; slots.clear(); }, get innerHTML() { return this.html; },
    querySelector(selector) {
      const m = /^\[(data-sk-[a-z]+)="([^"]+)"\]$/.exec(selector);
      if (!m || !this.html.includes(`${m[1]}="${m[2]}"`)) return null;
      if (!slots.has(selector)) slots.set(selector, { innerHTML: null, outerHTML: null });
      return slots.get(selector);
    },
    querySelectorAll: () => [],
  };
  return { list, slots };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

await test("Choose an Address: Used / Unused only on an empty address; the chain's word on a quantum one", async () => {
  const quantumAddress = "kaspa:pqquantum", spentOne = "kaspa:pqspent";
  const loaded = {
    chatting: { address: "kaspa:qqchat", balanceSompi: 5_000_000_000 },
    spending: [
      { index: 1, address: "kaspa:qqfunded", balanceSompi: 100_000_000 },
      { index: 2, address: "kaspa:qqempty", balanceSompi: 0 },
      { index: QUANTUM_INDEX_BASE + 1, address: quantumAddress, balanceSompi: 0 },
      { index: QUANTUM_INDEX_BASE + 2, address: spentOne, balanceSompi: 200_000_000 },
    ],
  };
  const asked = [];
  const { list, slots } = fakeList();
  SK.mountOwnAddressList(list, {
    loadEntries: async () => loaded, cachedUsed: () => true, probeUsed: async () => true,
    quantumSpent: () => false, checkQuantumSpent: async (address) => { asked.push(address); return address === spentOne; },
  });
  await flush();
  const row = (key) => list.html.slice(list.html.indexOf(`data-sk-source-key="${key}"`)).split("</button>")[0];
  assert.doesNotMatch(row("chatting"), /sk-used-tag|>Used</, "the chatting address holds Kaspa: no tag");
  assert.doesNotMatch(row("spending-1"), />Used</, "a funded one: no tag");
  assert.match(row("spending-2"), />Used</, "an empty one says it");
  assert.deepEqual(asked, [quantumAddress, spentOne], "each quantum row read as protected is asked");
  const replaced = slots.get(`[data-sk-quantum="spending-${QUANTUM_INDEX_BASE + 2}"]`);
  assert.match(replaced.outerHTML, /class="quantum-tag warn">Not Quantum Protected</, "spent, holding Kaspa: the warning tag");
  assert.equal(slots.get(`[data-sk-quantum="spending-${QUANTUM_INDEX_BASE + 1}"]`)?.outerHTML ?? null, null, "unspent stays protected");
  assert.match(app, /checkQuantumSpent: quantumAddressSpentState,/);
});

await test("every address card: Used / Unused only when it holds nothing", () => {
  assert.match(app, /\$\{funded \? "" : addressCardUsageHtml\(used\)\}\$\{receiveNotifyTagHtml\(addressRingsOnReceive\(address\)\)\}/);
  assert.match(app, /\$\{funded \? "" : '<span class="address-card-usage used">Used<\/span>'\}\$\{receiveNotifyTagHtml\(addressRingsOnReceive\(engine\.address, \{ isChatting: true \}\)\)\}/);
  assert.match(read("ui/coldstorage.js"), /\$\{funded \? "" : `<span class="address-card-usage \$\{usage\}" data-cold-usage-cell=/);
  assert.match(read("ui/multisig-screens.js"), /\$\{item\.sompi > 0n \? "" : `<span class="address-card-usage/);
  assert.match(read("ui/kusdt-screens.js"), /\$\{h\.units > 0n \? "" : `<span class="address-card-usage/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
