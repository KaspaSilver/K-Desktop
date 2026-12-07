// Selling Kaspa (K 09c9e601 SwapSellFromStep, owner 2026-11-28; K bbb15042 the order's From row,
// owner 2026-12-04): which of K's addresses the Kaspa goes from. Every address holding Kaspa, the
// Chatting Address and quantum ones too, or another wallet. Pure, so tools/test-ios-09c9e601-swaps.mjs
// runs it in plain node; ui/swaps.js draws it. (Buy kUSDT's address step was here until Trestly
// closed, K cf8b57dd.)
// Also here: the refund address a ChangeNOW sale sends (audit 2026-11-28 L6) and the red notes on the
// order (L5).

import { isQuantumIndex } from "../engine/quantum.js";
import { kasTextFromSompi, groupedAmountText } from "../engine/amounts.js";

/** "1,234.5 KAS". */
export function kasAmountLabel(sompi) {
  return `${groupedAmountText(kasTextFromSompi(sompi))} KAS`;
}

/** K's words, as K has them. */
export const SELL_FROM_TEXT = Object.freeze({
  sellTitle: "Sell Kaspa",
  sellQuestion: "Where are you selling from?",
  sellNote: "Your Kaspa is sent from this address.",
  sellCoinQuestion: "What do you want for your Kaspa?",
  continue: "Continue",
  // Swap selling Kaspa: From is a row on the order (K bbb15042, owner 2026-12-04)
  from: "From",
  choose: "Choose an Address",
  anotherWallet: "Another Wallet",
  anotherWalletHint: "The Kaspa is in a wallet outside K. You pay an address and QR code from there.",
  anotherWalletNote: "Swap gives you an address and QR code to pay from your other wallet. If ChangeNOW has to send the Kaspa back, it goes to your Chatting Address.",
});

const big = (value) => {
  try { return BigInt(value ?? 0); } catch { return 0n; }
};

/**
 * The addresses a sale can go from, in K's order: the Chatting Address, then every regular address
 * holding Kaspa (hidden ones too), then the quantum ones holding Kaspa.
 *
 * `chatting`: { address, balanceSompi } or null. `entries`: [{ index, address, label, balanceSompi,
 * hidden }] (saved or live). `quantumSpent(address)`: a spend from this device put its key on chain.
 * Each row: { target: { label, address, spendingIndex }, kasSompi, quantum: null | "protected" |
 * "revealedWithFunds", blocked: false }.
 */
export function sellFromChoices({ chatting = null, entries = [], quantumSpent = () => false } = {}) {
  const list = [];
  if (chatting?.address) {
    list.push({ target: { label: "Chatting Address", address: chatting.address, spendingIndex: null }, kasSompi: big(chatting.balanceSompi), quantum: null, blocked: false });
  }
  const sorted = [...(entries || [])].filter((e) => e?.address && Number.isInteger(e.index)).sort((a, b) => a.index - b.index);
  for (const e of sorted) {
    if (isQuantumIndex(e.index)) continue;
    if (chatting?.address && e.address === chatting.address) continue;
    const kas = big(e.balanceSompi);
    if (kas <= 0n) continue;
    list.push({ target: { label: e.label, address: e.address, spendingIndex: e.index }, kasSompi: kas, quantum: null, blocked: false });
  }
  for (const e of sorted) {
    if (!isQuantumIndex(e.index) || big(e.balanceSompi) <= 0n) continue;
    let spent = false;
    try { spent = Boolean(quantumSpent(e.address)); } catch { spent = false; }
    list.push({ target: { label: e.label, address: e.address, spendingIndex: e.index }, kasSompi: big(e.balanceSompi), quantum: spent ? "revealedWithFunds" : "protected", blocked: false });
  }
  return list;
}

/** The From address can't send what's typed (K bbb15042 saleIsShort): more than its Max (what one transaction can
 *  send after the network fee), or than it holds while Max isn't known. Null figures: nothing is said. */
export function saleIsShort({ typedSompi = null, maxSompi = null, heldSompi = null } = {}) {
  const most = maxSompi ?? heldSompi;
  return typedSompi != null && most != null && big(typedSompi) > big(most);
}
/** "The most Address #2 can send is 3 KAS, after the network fee." */
export function saleMostText(label, sompi) {
  return `The most ${label || "this address"} can send is ${kasAmountLabel(big(sompi))}, after the network fee.`;
}

/** A pick that can go on: one of the listed addresses (`target` is the sale's address, the Chatting
 *  Address when nothing is picked). */
export function hasValidSellPick({ target = null, choices = [] } = {}) {
  if (!target?.address) return false;
  return choices.some((c) => c.target.address === target.address && !c.blocked);
}

/** Nothing picked yet, or a pick no longer listed: the first address holding Kaspa, else the first
 *  listed. null: keep the pick as it is. */
export function defaultSellPick({ target = null, choices = [] } = {}) {
  if (hasValidSellPick({ target, choices })) return null;
  const usable = choices.filter((c) => !c.blocked);
  const pick = usable.find((c) => c.kasSompi > 0n) || usable[0];
  return pick ? pick.target : null;
}

/** Where ChangeNOW refunds a Kaspa sale (audit 2026-11-28 L6): the address sold from when it's a
 *  regular one, else the Chatting Address. None when Kaspa isn't what's sold (paid from elsewhere).
 *  `addressAt(index)`: this account's regular address there (K e0ecf6ec isOwnRegularAddress): a
 *  pick that isn't it (carried over from another account, or stale) is never a refund address,
 *  and the Chatting Address stands in. */
export function saleRefundAddress({ fromIsKas = false, target = null, chatting = "", addressAt = null } = {}) {
  if (!fromIsKas) return null;
  if (target?.address && target.spendingIndex != null && !isQuantumIndex(target.spendingIndex)) {
    const own = typeof addressAt === "function" ? String(addressAt(target.spendingIndex) || "") : String(target.address);
    if (own && own.toLowerCase() === String(target.address).toLowerCase()) return target.address;
  }
  return chatting || null;
}

/** The red note on the order when a ChangeNOW sale is bigger than the picked address holds (audit
 *  2026-11-28 L5), or null. `kasSompi` null while the address's Kaspa isn't known: nothing is said. */
export function sellShortfallText({ kasSends = false, kasSompi = null, typedSompi = null, label = "" } = {}) {
  if (!kasSends || kasSompi == null) return null;
  const kas = big(kasSompi);
  if (typedSompi == null || big(typedSompi) <= kas) return null;
  return `${label || "This address"} has ${kasAmountLabel(kas)}, less than this sale.`;
}

/** The address "Send KAS from K" sends a sale's deposit from (K sellSourceBySwapId): the send
 *  locked to it, the Chatting Address when none was kept (a sale from before, or after a reload). */
export function sellSendSource(target) {
  if (!target?.address) return { spendingIndex: null, address: null, locked: false };
  return { spendingIndex: target.spendingIndex ?? null, address: target.address, locked: true };
}
