// node tools/test-multisig-screens.mjs - multisig's screens (K e36493c5 MultisigViews): how they are wired into Cold
// Storage, what setup offers, and that nothing of it is in the chats any more.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (name) => readFileSync(new URL(`../ui/${name}`, import.meta.url), "utf8");
const screens = read("multisig-screens.js"), app = read("app.js"), cold = read("coldstorage.js"), styles = read("styles.css");
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

test("no chat integration (owner, 2026-12-03): only copy and paste", () => {
  assert.doesNotMatch(app, /multisigMessage|buildMultisigCard|sendMultisigInChat|signerChats/);
  assert.doesNotMatch(screens, /Send in Chat|deps\.sendInChat|Keys from a Chat|people\[/);
  for (const words of ["Copy Transaction", "Copy with Signatures", "Paste Reply", "Copy Instructions", "Copy My Key", "Copy Wallet"]) assert.ok(screens.includes(words), words);
});
test("setup asks where the keys are, and each way has its numbered steps", () => {
  for (const words of ["Where are the keys?", "One KasSigner, Several Seeds", "Several KasSigners", "Someone Else Is Making It", "It's Already Made", "Continue Your New Wallet"]) assert.ok(screens.includes(words), words);
  // in the order a KasSigner asks: signatures, then keys
  assert.ok(screens.indexOf('counter("required"') < screens.indexOf('counter("total"'));
  // the keys collected, and no wallet read in between (H3)
  assert.match(screens, /new MultisigGroup\(s\.required, keys\(\)\); Object\.assign\(s, \{ imported: null, allMine: false, own: s\.mine \}\)/);
  assert.match(screens, /if \(s\.route === "several" && !s\.imported\) manager\.setDraft\(null\);/);
});
test("its questions and notices are the app's panel, never an alert", () => {
  assert.doesNotMatch(screens, /alertDialog|confirmDialog|chooseDialog/);
  for (const words of ["Is This the Multisig Key?", "Start Over?", "Delete This Transaction?", "Remove Multisig Wallet?"]) assert.ok(screens.includes(words), words);
});
test("its page is a Cold Storage account's: a card for each address, Visibility, and its history without a public key", () => {
  assert.match(screens, /ui\.cardButtonsHtml\(\[[\s\S]{0,260}"Send", disabled: !\(item\.sompi > 0n\)/);
  for (const words of ["Address Visibility", "Paste Transaction", "Scan Transaction", "Send from All Addresses"]) assert.ok(screens.includes(words), words);
  assert.match(cold, /publicKey: !multisigAddress && !isColdQuantumIndex\(entry\.index\)/);
  assert.match(cold, /const canCompound = !multisigAddress &&/);
  assert.match(cold, /const own = multisigAddress \? multisigOwn :/);
});
test("a multisig key isn't an ordinary account's (M18)", () => {
  assert.match(cold, /if \(deps\.isMultisigKpub\?\.\(kpub\)\)/);
  assert.match(app, /isMultisigKpub: \(kpub\) => Boolean\(multisigManager\?\.knows\(kpub\)\)/);
});
test("a K link card keeps its small lines in a bubble, where the old message footer stays hidden", () => {
  assert.match(styles, /\.message-bubble small:not\(\.internal-link-card small\),\n\.message-bubble \.message-status \{\n\s*display: none !important/);
});
test("another account, or leaving the window, closes the multisig screens", () => {
  assert.match(app, /try \{ closeMultisigScreens\(\); closeStepScreens\(\); \}/);
  assert.match(app, /resetMultisig\(\)/);
});
test("not offered yet: no button and no import, but a wallet already here keeps working", () => {
  const from = screens.indexOf("const MULTISIG_OFFERED"), to = screens.indexOf("export function multisigWalletCount");
  const body = screens.slice(from, to).replace("export ", "").replace("import.meta.env?.DEV", "dev");
  const gate = (dev, wallets, available = true) => new Function("dev", "manager", "multisigAvailable", `${body}; return { button: multisigOffered(), opens: multisigOpens() };`)(dev, { wallets }, () => available);
  assert.deepEqual(gate(false, []), { button: false, opens: false });
  assert.deepEqual(gate(false, [{}]), { button: false, opens: true });
  assert.deepEqual(gate(true, []), { button: true, opens: true });
  assert.equal(gate(true, [{}], false).opens, false);
  assert.match(screens, /multisigButtonHtml = \(\) => \(multisigAvailable\(\) && multisigOffered\(\)/);
  assert.match(cold, /function beginMultisigImport\(text\) \{\n\s*if \(!multisigOpens\(\)\) return false;/);
});
test("a send from the wallet's page shows what it holds, whichever address page was open last", () => {
  const body = cold.slice(cold.indexOf("function sendAvailableSompi("), cold.indexOf("/// `index`: the address sending"));
  const available = (entry, activeAddressIndex) => new Function("addrUtxos", "activeAddressIndex", `${body}; return sendAvailableSompi;`)({ state: "ready", entries: [{ amount: 5n }] }, activeAddressIndex)(entry);
  assert.equal(available({ index: null, balanceSompi: 12050000000n }, null), 12050000000n);
  assert.equal(available({ index: 2, balanceSompi: 7 }, 2), 5n);
  assert.equal(available({ index: 3, balanceSompi: 7 }, 2), 7n);
});
console.log(`${passed} passed`);
