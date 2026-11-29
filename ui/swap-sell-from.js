// Sell's first step and Buy kUSDT's address step (K 09c9e601 SwapSellFromStep, owner 2026-11-28):
// which address the Kaspa goes from, before the coin (Sell) or the order (Buy kUSDT). Pure, so
// tools/test-ios-09c9e601-swaps.mjs runs it in plain node; ui/swaps.js draws it.
//
// - Sell (`anyCoin`): every address holding Kaspa, the Chatting Address and quantum ones too.
// - Buy kUSDT: every regular address holding Kaspa or kUSDT, hidden ones too, never the Chatting
//   Address (buying kUSDT there is discouraged); funded quantum ones are listed with their tag but
//   can't be picked (kUSDT is never held on a quantum address).
// Also here: what Sell's coin list leaves out, the refund address a ChangeNOW sale sends (audit
// 2026-11-28 L6) and the red notes on the order (L5).

import { isQuantumIndex } from "../engine/quantum.js";
import { kasAmountLabel } from "../engine/kusdt-trade.js";

/** What a KAS-for-kUSDT buy keeps back (1.5 KAS in the new coin, 0.3 KAS for the fee); the same
 *  figure as ui/swaps.js KUSDT_BUY_KEEP_SOMPI. */
export const SELL_FROM_KAS_KEPT_FOR_BUY = 180_000_000n;

/** K's words, as K has them. */
export const SELL_FROM_TEXT = Object.freeze({
  sellTitle: "Sell Kaspa",
  buyKusdtTitle: "Buy kUSDT",
  sellQuestion: "Where are you selling from?",
  buyKusdtQuestion: "Which address pays for the kUSDT?",
  sellNote: "Your Kaspa is sent from this address.",
  buyKusdtNote: "Your Kaspa is sent from this address, and your kUSDT lands on that same address.",
  noneCanBuy: "None of your addresses other than the Chatting Address holds Kaspa. Send some to another of your addresses first: kUSDT isn't bought on the Chatting Address.",
  quantumBlocked: "kUSDT can't be held on a quantum-protected address, so it can't be sold from here.",
  sellCoinQuestion: "What do you want for your Kaspa?",
  noKusdtFootnote: "To sell for kUSDT, pick a regular address other than the Chatting Address.",
  continue: "Continue",
  buyKusdtRowTitle: "Buy kUSDT",
  buyKusdtRowSubtitle: "Pay with Kaspa from one of your addresses. The kUSDT lands on that address.",
});

const big = (value) => {
  try { return BigInt(value ?? 0); } catch { return 0n; }
};

/** "Needs more than 1.8 KAS to buy kUSDT." under a row with too little for a buy. */
export function needsMoreToBuyText(kept = SELL_FROM_KAS_KEPT_FOR_BUY) {
  return `Needs more than ${kasAmountLabel(kept)} to buy kUSDT.`;
}

/**
 * The step's rows, in K's order: Sell's Chatting Address first, then every regular address holding
 * Kaspa or kUSDT (hidden ones too), then the quantum ones holding Kaspa.
 *
 * `chatting`: { address, balanceSompi } or null. `entries`: [{ index, address, label, balanceSompi,
 * hidden }] (saved or live). `unitsOf(address)`: its kUSDT units. `quantumSpent(address)`: a spend
 * from this device put its key on chain. Each row: { target: { label, address, spendingIndex,
 * units }, kasSompi, quantum: null | "protected" | "revealedWithFunds", blocked }.
 */
export function sellFromChoices({ anyCoin = false, chatting = null, entries = [], unitsOf = () => 0n, quantumSpent = () => false } = {}) {
  const units = (address) => { try { return big(unitsOf(address)); } catch { return 0n; } };
  const list = [];
  if (anyCoin && chatting?.address) {
    list.push({
      target: { label: "Chatting Address", address: chatting.address, spendingIndex: null, units: units(chatting.address) },
      kasSompi: big(chatting.balanceSompi), quantum: null, blocked: false,
    });
  }
  const sorted = [...(entries || [])].filter((e) => e?.address && Number.isInteger(e.index)).sort((a, b) => a.index - b.index);
  for (const e of sorted) {
    if (isQuantumIndex(e.index)) continue;
    if (chatting?.address && e.address === chatting.address) continue;
    const kas = big(e.balanceSompi);
    const u = units(e.address);
    if (kas <= 0n && u <= 0n) continue;
    list.push({ target: { label: e.label, address: e.address, spendingIndex: e.index, units: u }, kasSompi: kas, quantum: null, blocked: false });
  }
  for (const e of sorted) {
    if (!isQuantumIndex(e.index) || big(e.balanceSompi) <= 0n) continue;
    let spent = false;
    try { spent = Boolean(quantumSpent(e.address)); } catch { spent = false; }
    list.push({
      target: { label: e.label, address: e.address, spendingIndex: e.index, units: 0n },
      kasSompi: big(e.balanceSompi), quantum: spent ? "revealedWithFunds" : "protected", blocked: !anyCoin,
    });
  }
  return list;
}

/** A pick that can go on: one of the listed addresses; for Buy kUSDT a regular one that isn't the
 *  Chatting Address (`target` is the swap's address, the Chatting Address when nothing is picked). */
export function hasValidSellPick({ anyCoin = false, target = null, choices = [] } = {}) {
  if (!target?.address) return false;
  if (anyCoin) return choices.some((c) => c.target.address === target.address);
  if (target.spendingIndex == null) return false;
  return choices.some((c) => c.target.address === target.address && !c.blocked);
}

/** Nothing picked yet, or a pick no longer listed: the first address that can buy (more than a buy
 *  keeps back), else the first one that can be picked. null: keep the pick as it is. */
export function defaultSellPick({ anyCoin = false, target = null, choices = [], kept = SELL_FROM_KAS_KEPT_FOR_BUY } = {}) {
  if (hasValidSellPick({ anyCoin, target, choices })) return null;
  const usable = choices.filter((c) => !c.blocked);
  const enough = anyCoin ? 0n : kept;
  const pick = usable.find((c) => c.kasSompi > enough) || usable[0];
  return pick ? pick.target : null;
}

/** Buy kUSDT with nothing that can be picked: the red note shows (once the live list is in). */
export function noAddressCanBuy(choices = []) {
  return !choices.some((c) => !c.blocked);
}

/** Sell's coin list offers kUSDT only from a regular address other than the Chatting Address. */
export function sellOffersKusdt(target) {
  return target?.spendingIndex != null && !isQuantumIndex(target.spendingIndex);
}

/** Where ChangeNOW refunds a Kaspa sale (audit 2026-11-28 L6): the address sold from when it's a
 *  regular one, else the Chatting Address. None when Kaspa isn't what's sold (paid from elsewhere). */
export function saleRefundAddress({ fromIsKas = false, target = null, chatting = "" } = {}) {
  if (!fromIsKas) return null;
  if (target?.address && target.spendingIndex != null && !isQuantumIndex(target.spendingIndex)) return target.address;
  return chatting || null;
}

/**
 * The red note on the order when the picked address can't cover it, or null:
 * - buying kUSDT with no more than what a buy keeps back (owner, 2026-11-28);
 * - a ChangeNOW sale bigger than the address holds (audit 2026-11-28 L5).
 * `kasSompi` null while the address's Kaspa isn't known: nothing is said.
 */
export function sellShortfallText({ kusdt = false, kasSends = false, kasSompi = null, typedSompi = null, label = "", kept = SELL_FROM_KAS_KEPT_FOR_BUY } = {}) {
  if (!kasSends || kasSompi == null) return null;
  const name = label || "This address";
  const kas = big(kasSompi);
  if (kusdt) {
    if (kas > kept) return null;
    return `${name} has ${kasAmountLabel(kas)}. Buying kUSDT needs more than ${kasAmountLabel(kept)} on this address, so this purchase can't be done.`;
  }
  if (typedSompi == null || big(typedSompi) <= kas) return null;
  return `${name} has ${kasAmountLabel(kas)}, less than this sale.`;
}

/** The address "Send KAS from K" sends a sale's deposit from (K sellSourceBySwapId): the send
 *  locked to it, the Chatting Address when none was kept (a sale from before, or after a reload). */
export function sellSendSource(target) {
  if (!target?.address) return { spendingIndex: null, address: null, locked: false };
  return { spendingIndex: target.spendingIndex ?? null, address: target.address, locked: true };
}
