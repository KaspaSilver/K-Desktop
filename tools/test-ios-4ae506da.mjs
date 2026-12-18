// K 4ae506da (owner 2026-12-12): Receive asks first - Chatting Address, Kaspa (a fresh quantum-resistant address),
// kUSDT (a fresh regular one) or Kaspa Gift - then that QR with Back to the choice; and Account Name saves only to
// the account it was opened for. (K's Profile hold over Posts is the phone's dock; Desktop's amount entries already
// fetch the price each time they open.) K 95e4fc40: the Chatting Address left the choices, and Receive > Kaspa opens at
// once (no network ask until it's handed out, a slot warmed by the Wallet tab). Plain node, from the repo root:
//   node tools/test-ios-4ae506da.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WALLET_RECEIVE_TEXT, walletReceiveChoices } from "../ui/swap-start.js";
import { receiveNotesFor, RECEIVE_NOTES } from "../ui/kusdt-wallet.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const swaps = read("ui/swaps.js");
const html = read("index.html");
function fnOf(src, name) {
  const start = src.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = src.indexOf("{\n", start); i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("the choice, in K's words and order (no Chatting Address); Kaspa Gift only where gifts are open; no words, no choice", () => {
  assert.equal(WALLET_RECEIVE_TEXT.question, "What do you want to receive?");
  assert.deepEqual(walletReceiveChoices().map((c) => [c.id, c.title, c.subtitle, c.icon]), [
    ["kaspa", "Kaspa", "Your Chatting Address, or a fresh quantum-resistant address.", "kaspa"],
    ["kusdt", "kUSDT", "A fresh regular address, for kUSDT and Kaspa.", "kusdt"],
    ["gift", "Kaspa Gift", "Scan the gift's QR code, or paste its link", "gift"],
  ]);
  assert.deepEqual(walletReceiveChoices({ gifts: false }).map((c) => c.id), ["kaspa", "kusdt"]);
  assert.equal(walletReceiveChoices({ hasWords: false }), null);
  assert.match(swaps, /export function chooseWalletReceive\(\{ gifts = true \} = \{\}\) \{\n\s+return openStepChoiceSheet\(\{ title: WALLET_RECEIVE_TEXT\.title, question: WALLET_RECEIVE_TEXT\.question, choices: walletReceiveChoices\(\{ gifts \}\) \}\);/);
});

test("the Kaspa page's notes: fresh, quantum-resistant, Kaspa only", () => {
  assert.deepEqual(receiveNotesFor("wallet-quantum"), { privacy: RECEIVE_NOTES.fresh, notes: [RECEIVE_NOTES.quantum, RECEIVE_NOTES.kaspaOnly] });
  assert.match(fnOf(app, "quantumReceiveScreenOptions"), /notes: "wallet-quantum"[^\n]*switcher: "kaspa"/);
});

test("Back goes to the choice; the gift button and pills are gone", () => {
  assert.match(app, /if \(chattingAddressScreen\?\.classList\.contains\("receive-switcher"\) && walletReceivePages\.length > 1\) receiveBackToChoice\(\);\n\s+else closeChattingAddressScreen\(\);/);
  assert.match(fnOf(app, "receiveBackToChoice"), /closeChattingAddressScreen\(\);\n\s+openWalletReceive\(\);/);
  assert.ok(!html.includes("data-receive-gift") && !html.includes("data-receive-switcher-pills"));
  assert.match(html, /data-chatting-address-status-retry hidden>Try Again<\/button>/);
});

test("Kaspa's slot at once: its own pointer unless a use is known here, else the warmed slot, else a probe", () => {
  assert.match(app, /const QUANTUM_RECEIVE_INDEX_KEY = "kachat-quantum-receive-index-v1";/);
  const fresh = fnOf(app, "freshQuantumReceiveSlot");
  assert.match(fresh, /const pointer = quantumReceiveIndexOf\(owner\);\n\s+if \(pointer != null && !changeSlotClaimedNow\(owner, pointer\)\)/);
  assert.match(fresh, /if \(address && loadSpendingBalCache\(owner\)\[address\]\?\.used !== true\) return \{ index: pointer, address \};/);
  assert.doesNotMatch(fresh, /spendingAddressUsedState|spendingAddressHasHistory/, "nothing asked of the network to show it");
  assert.match(fresh, /const warm = quantumReceiveWarm\.get\(owner\);\n\s+if \(warm && quantumSlotStillFree\(owner, warm\.index\)\) return warm;/);
  assert.match(fresh, /const slot = await probedQuantumReceiveSlot\(account\);\n\s+if \(!slot \|\| engine\.address !== owner\) return null;\n\s+quantumReceiveWarm\.set\(owner, slot\);/);
  // an unanswered check doesn't stop the probe; the hand-out asks again
  assert.doesNotMatch(fnOf(app, "probedQuantumReceiveSlot"), /used === false/);
  assert.match(fnOf(app, "quantumSlotStillFree"), /local > getSpendingState\(owner\)\.qMaxIndex && local > claimedChangeBound\(owner\)\n\s+&& !handedOutReceiveIndices\(owner\)\.has\(index\) && !changeSlotClaimedNow\(owner, index\);/);
  // the Wallet tab warms it
  assert.match(fnOf(app, "warmReceiveAddressOnShow"), /freshQuantumReceiveSlot\(\)\.catch\(\(\) => null\);/);
  assert.match(fnOf(app, "probedQuantumReceiveSlot"), /const pick = changeSlotPicks\.then\(\(\) => freshQuantumSlotFor\(account\)\);/);
  assert.match(fnOf(app, "quantumReceiveIndexOf"), /Number\.isInteger\(stored\) && isQuantumIndex\(stored\)/);
});

test("Kaspa's hand-out: the one shown, unless taken or used; then another, or off the screen", () => {
  const hand = fnOf(app, "handOutQuantumReceive");
  assert.match(hand, /const stillOurs = \(\) => \(slot\.index === quantumReceiveIndexOf\(owner\) && !changeSlotClaimedNow\(owner, slot\.index\)\)\n\s+\|\| quantumSlotStillFree\(owner, slot\.index\);/);
  assert.match(hand, /keep = used !== true && stillOurs\(\);/);
  assert.match(hand, /if \(!next\) return \{ kind: engine\.address === owner \? "shownLost" : "notNow" \};/);
  assert.match(hand, /localStorage\.setItem\(accountScopedKey\(QUANTUM_RECEIVE_INDEX_KEY, owner\), String\(chosen\.index\)\);[^\n]*\n\s+revealWaitingReceiveAddress\(chosen\.index, owner\);/);
  const sheet = fnOf(app, "handOutWalletReceiveQuantum");
  assert.match(sheet, /if \(wasShowing\) setChattingAddressStatus\(QUANTUM_RECEIVE_FAILED, \{ retry: true \}\);/);
  assert.match(sheet, /sheet\.revealed = false; \/\/ not handed out/);
  // a second on screen, or a copy
  assert.match(fnOf(app, "scheduleQuantumReceiveHandOut"), /WALLET_RECEIVE_REVEAL_MS/);
  assert.match(app, /if \(walletReceiveQuantum\?\.slot\?\.address === target\) handOutWalletReceiveQuantum\(walletReceiveQuantum\);/);
});

test("Account Name: saved to the account the field was filled for, only when changed", () => {
  const save = fnOf(app, "saveProfileAccountName");
  assert.match(save, /const account = profileAccountName\.dataset\.account \|\| "";/);
  assert.match(save, /if \(cleanName === openedWith\) return;/);
  assert.match(save, /const index = accounts\.findIndex\(\(entry\) => entry\.address === account\);\n[^\n]*\n\s+if \(index < 0\) return;/);
  assert.match(save, /metadata\[account\] = \{/);
  assert.doesNotMatch(save, /metadata\[engine\.address\]/);
  assert.match(app, /profileAccountName\.dataset\.account = address \|\| "";\n\s+profileAccountName\.dataset\.openedWith = address \? accountName : "";/);
});

console.log(`ok - K 4ae506da (${passed} tests)`);
