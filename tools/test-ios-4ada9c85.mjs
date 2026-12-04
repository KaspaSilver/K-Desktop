// K iOS 4ada9c85 ("Buy Kaspa with kUSDT: block Buy when there's none, show full coin names"), on
// Desktop. Pure logic from ui/swap-sell-from.js, plus the wiring in ui/swaps.js, ui/app.js and
// ui/swaps.css read as text. Nothing here reaches a network. Covers:
//   - the order for Buy Kaspa with kUSDT: with no kUSDT on the picked address, once balances are
//     known for the account, Buy Kaspa is off and K's red note (or the lookup-failed one) shows in
//     the note slot with Buy kUSDT, which goes to Buy kUSDT's address step, Back to the coin choice;
//   - "Where should your Kaspa land?" never blocks for kUSDT, and picks the address holding the most
//     kUSDT when the picked one holds none (the Chatting Address = none picked), never over a tap;
//   - the order's title and coin chip show the coin's whole name, on two lines (chip radius 18px).
// Run from the repo root:
//
//   node tools/test-ios-4ada9c85.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NO_KUSDT_TEXT, lacksKusdtToPay, noKusdtNoteText, kusdtHoldingPick, SELL_FROM_TEXT,
} from "../ui/swap-sell-from.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const read = (...p) => readFileSync(join(repo, ...p), "utf8");

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; } catch (error) { console.error(`FAIL ${name}`); throw error; }
};

// ---------------------------------------------------------------------------
// K's words
// ---------------------------------------------------------------------------
test("K's strings, as K has them", () => {
  assert.equal(NO_KUSDT_TEXT.none, "You don't have any kUSDT. Buy kUSDT first, then use it to buy Kaspa.");
  assert.equal(NO_KUSDT_TEXT.failed, "K couldn't check your kUSDT balance. Try again in a moment, or buy kUSDT first.");
  assert.equal(NO_KUSDT_TEXT.buyKusdt, "Buy kUSDT");
  assert.equal(noKusdtNoteText({ failed: false }), NO_KUSDT_TEXT.none);
  assert.equal(noKusdtNoteText({ failed: true }), NO_KUSDT_TEXT.failed);
  assert.equal(noKusdtNoteText(), NO_KUSDT_TEXT.none);
  assert.equal(SELL_FROM_TEXT.buyKusdtQuestion, "Which address pays for the kUSDT?");
});

// ---------------------------------------------------------------------------
// lacksKusdtToPay (K SwapView.lacksKusdtToPay)
// ---------------------------------------------------------------------------
test("none held, known: Buy Kaspa is off", () => {
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: false, holdingsKnown: true, units: 0n }), true);
  // no holding for that address at all counts as none (K kusdtFromUnits sums to 0)
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: false, holdingsKnown: true, units: null }), true);
});
test("not known yet: never blocked", () => {
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: false, holdingsKnown: false, units: 0n }), false);
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: false }), false);
});
test("some kUSDT held: allowed", () => {
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: false, holdingsKnown: true, units: 1n }), false);
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: false, holdingsKnown: true, units: 2_500_000n }), false);
});
test("only buying Kaspa with kUSDT", () => {
  // Buy kUSDT (Kaspa sent) and ChangeNOW coins never
  assert.equal(lacksKusdtToPay({ kusdt: true, kasIsSendSide: true, holdingsKnown: true, units: 0n }), false);
  assert.equal(lacksKusdtToPay({ kusdt: false, kasIsSendSide: false, holdingsKnown: true, units: 0n }), false);
});

// ---------------------------------------------------------------------------
// kusdtHoldingPick (K SwapDestinationStep.pickHoldingAddressIfNeeded)
// ---------------------------------------------------------------------------
const chatting = { label: "Chatting Address", address: "kaspa:chat", spendingIndex: null, units: 0n };
const a1 = { label: "Address #1", address: "kaspa:a1", spendingIndex: 0, units: 5n };
const a2 = { label: "Address #2", address: "kaspa:a2", spendingIndex: 1, units: 9n };

test("picked holds none, others do: the one holding most", () => {
  const r = kusdtHoldingPick({ choices: [chatting, a1, a2], pickedAddress: chatting.address });
  assert.deepEqual(r, { pick: a2 });
});
test("the Chatting Address holding most is 'none picked' (K setKusdtFrom(nil))", () => {
  const rich = { ...chatting, units: 50n };
  const r = kusdtHoldingPick({ choices: [rich, { ...a1, units: 0n }], pickedAddress: a1.address });
  assert.deepEqual(r, { pick: null });
});
test("picked holds some: kept", () => {
  assert.equal(kusdtHoldingPick({ choices: [chatting, a1, a2], pickedAddress: a1.address }), null);
});
test("nothing anywhere: kept, never blocked", () => {
  assert.equal(kusdtHoldingPick({ choices: [chatting], pickedAddress: chatting.address }), null);
  assert.equal(kusdtHoldingPick({ choices: [], pickedAddress: null }), null);
});
test("an address the person tapped is never overridden", () => {
  assert.equal(kusdtHoldingPick({ choices: [chatting, a1, a2], pickedAddress: chatting.address, pickedByPerson: true }), null);
});
test("units as numbers or strings are read as figures", () => {
  const r = kusdtHoldingPick({ choices: [chatting, { ...a1, units: "3" }, { ...a2, units: 7 }], pickedAddress: chatting.address });
  assert.equal(r.pick.address, a2.address);
});

// ---------------------------------------------------------------------------
// Wiring in ui/swaps.js and ui/app.js
// ---------------------------------------------------------------------------
const swaps = read("ui", "swaps.js");
const app = read("ui", "app.js");
const css = read("ui", "swaps.css");

test("the order: Buy Kaspa off, the note in the note slot, Buy kUSDT", () => {
  assert.match(swaps, /const lacksKusdt = lacksKusdtNow\(\);/);
  assert.match(swaps, /const canSwap = [^\n]*&& !lacksKusdt(?: && hasPayout)?\n/);
  assert.match(swaps, /lacksKusdt \? `<div class="swap-no-kusdt"/);
  assert.match(swaps, /noKusdtNoteText\(\{ failed: kusdtHoldingsState\(\)\.failed \}\)/);
  assert.match(swaps, /data-swap-buy-kusdt-first>\$\{esc\(NO_KUSDT_TEXT\.buyKusdt\)\}/);
  // between You Pay and You Get, where K puts it
  const form = swaps.slice(swaps.indexOf("function renderSwapForm()"));
  const pay = form.indexOf('label: "You Pay"');
  const note = form.indexOf("swap-no-kusdt");
  const get = form.indexOf('label: "You Get"');
  assert.ok(pay > 0 && pay < note && note < get);
});
test("lacksKusdtNow: the picked address's kUSDT, known for this account", () => {
  const fn = swaps.slice(swaps.indexOf("function lacksKusdtNow()"), swaps.indexOf("function lacksKusdtNow()") + 600);
  assert.match(fn, /if \(!isKusdt\(\) \|\| kasIsSendSide\) return false;/);
  assert.match(fn, /deps\.addressChoices\?\.kusdtUnitsOf\?\.\(address\)/);
  assert.match(fn, /holdingsKnown: kusdtHoldingsState\(\)\.known/);
  assert.match(app, /holdingsState: \(\) => \(\{ known: Boolean\(kusdtWallet\?\.lastRefreshed\), failed: Boolean\(kusdtWallet\?\.error\) \}\)/);
});
test("Buy kUSDT: KAS to kUSDT prepared, its address step, Back to what to pay with", () => {
  const fn = swaps.slice(swaps.indexOf("function buyKusdtInstead()"), swaps.indexOf("function buyKusdtInstead()") + 400);
  assert.match(fn, /preparePair\(KUSDT_COIN, true\);/);
  assert.match(fn, /kusdtFromPickedByPerson = false;/);
  assert.match(fn, /flowStart = "buy";/);
  // "How do you want to pay for kUSDT?" first where the card is offered (K 7dcef32f)
  assert.match(fn, /flowPath = \[\{ kind: buyKusdtFirstStep\(cardBuyOffered\(\)\) \}\];/);
  assert.match(swaps, /case "buy": return renderCoinChoice\("What do you want to pay with\?"\);/);
  assert.match(swaps, /case "buyKusdt": return renderSellFrom\(false\);/);
  // on the order only; Swap > kUSDT turns the order round instead (K 5d9bb760)
  assert.match(swaps, /\[data-swap-buy-kusdt-first\]"\)\) \{\n\s+if \(!isOrderStep\(currentStep\(\)\) \|\| !lacksKusdtNow\(\)\) return;\n[^\n]*\n\s+if \(swapMode === "kusdt"\) \{ flipDirection\(\); render\(\); \} else buyKusdtInstead\(\);/);
});
test("Where should your Kaspa land?: never blocked, the address holding most picked", () => {
  const dest = swaps.slice(swaps.indexOf("function renderDestination()"), swaps.indexOf("function destinationPickedAddress()"));
  assert.match(dest, /<button type="button" class="primary-button swap-continue" data-swap-continue>Continue<\/button>/);
  const load = swaps.slice(swaps.indexOf("async function loadKusdtDestinations()"), swaps.indexOf("function resetPickedAddressUnlessListed"));
  assert.match(load, /deps\.addressChoices\?\.refreshKusdt\?\.\(\)/);
  assert.ok(load.indexOf("refreshKusdt") < load.indexOf("fromChoices"));
  assert.match(load, /kusdtHoldingPick\(\{ choices: st\.choices, pickedAddress: kusdtTarget\(\)\?\.address, pickedByPerson: kusdtFromPickedByPerson \}\)/);
  assert.match(load, /if \(best\) setKusdtFrom\(best\.pick\);/);
  // a tap there is the person's
  const tap = swaps.slice(swaps.indexOf('closest("[data-swap-dest-kusdt]")'), swaps.indexOf('closest("[data-swap-continue]")'));
  assert.match(tap, /kusdtFromPickedByPerson = true;/);
});

// ---------------------------------------------------------------------------
// The coin's whole name
// ---------------------------------------------------------------------------
test("the order's title: whole name, two lines", () => {
  // the Wallet's Swap titles its order Swap (K 5d9bb760); Buy Kaspa with Crypto names the coin
  assert.match(swaps, /case "form":\n\s+if \(swapMode\) return WALLET_SWAP_TEXT\.title;\n\s+return kasIsSendSide \? `Sell Kaspa for \$\{otherCoin\.displayName\}` : `Buy Kaspa with \$\{otherCoin\.displayName\}`;/);
  assert.match(swaps, /class="kaposts-title\$\{isOrderStep\(step\) \? " swap-form-title" : ""\}"/);
  const rule = css.slice(css.indexOf(".swap-flow-header .kaposts-title.swap-form-title {"));
  assert.match(rule.slice(0, 300), /white-space: normal;/);
  assert.match(rule.slice(0, 300), /-webkit-line-clamp: 2;/);
});
test("the coin chip: whole name, wraps, rounded rectangle, the amount gives way first", () => {
  const badge = css.slice(css.indexOf(".swap-coin-badge {"), css.indexOf(".swap-coin-badge.pickable"));
  assert.match(badge, /border-radius: 18px;/);
  assert.doesNotMatch(badge, /white-space: nowrap/);
  assert.doesNotMatch(badge, /max-width/);
  assert.doesNotMatch(badge, /text-overflow: ellipsis/);
  assert.doesNotMatch(css, /\.swap-coin-badge \{ font-size: 14px; max-width/);
  assert.match(css, /\.swap-amount-input \{\n\s+flex: 1; min-width: 90px;/);
  assert.match(swaps, /<span class="swap-coin-badge">\$\{coinIcon\(coin\)\}<span>\$\{esc\(coin\.displayName\)\}<\/span><\/span>/);
});

console.log(`test-ios-4ada9c85: ${passed} passed`);
