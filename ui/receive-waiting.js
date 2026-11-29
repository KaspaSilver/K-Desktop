// A fresh receive address waits off Manage Addresses until its first payment (K 09c9e601, owner
// 2026-11-28): Receive's Fresh Address, Receive kUSDT's fresh one and the debit card buy's are
// revealed (so they're watched for payments) but hidden while they hold nothing, and come back by
// themselves once they hold Kaspa (WalletManager.hideWaitingReceiveAddress / revealSpendingAddress
// (shown:) / revealFreshReceiveAddress). Only a slot the call newly revealed, or one already
// hidden, is hidden: an address you picked or showed by hand stays as it is (audit 2026-11-28 M4,
// L1). Hiding or showing one by hand forgets it here; Hide All forgets them all (L14).
//
// Pure: app.js hands in the spending state (engine/quantum.js spendingStateFromRecord) and the
// storage. Tested by tools/test-ios-09c9e601-wallet.mjs.

import { QUANTUM_INDEX_BASE, isQuantumIndex, chainLocalIndex } from "../engine/quantum.js";

/** Per account, beside the spending state (K's spendingDefaultsKey("receiveWaiting")). */
export const RECEIVE_WAITING_KEY = "kachat-receive-waiting-v1";

/** The waiting indices stored under `key`, as a Set of public indices. */
export function readWaitingSet(storage, key) {
  try {
    const raw = JSON.parse(storage.getItem(key) || "[]");
    return new Set((Array.isArray(raw) ? raw : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0));
  } catch { return new Set(); }
}

/** Stores the set (sorted), removing the key once it's empty. */
export function writeWaitingSet(storage, key, set) {
  try {
    const list = [...set].map(Number).filter((n) => Number.isInteger(n) && n >= 0).sort((a, b) => a - b);
    if (list.length) storage.setItem(key, JSON.stringify(list));
    else storage.removeItem(key);
  } catch { /* best-effort: the address only shows sooner */ }
}

/** The slots already handed out to be paid (audit 2026-11-29 wallet 1): the waiting fresh receive
 *  addresses and Receive's stored pointer. Generate's recycling, Receive's own next slot, the debit
 *  card buy's and kUSDT's fresh one all skip these, so one address is never handed out twice. */
export function reservedReceiveIndices(waiting = [], pointer = null) {
  const set = new Set([...(waiting || [])].map(Number).filter((n) => Number.isInteger(n) && n >= 0));
  const p = Number(pointer);
  if (pointer != null && pointer !== "" && Number.isInteger(p) && p >= 0) set.add(p);
  return set;
}

/**
 * The reveal of `index` on its own chain (K revealSpendingAddress(at:owner:shown:)): the chain's
 * bound raised to it with the slots between hidden. `shown: true` shows the slot itself (Generate,
 * Discover, a send's change); `shown: false` (a receive address handed out) leaves it as it was,
 * and hides it as waiting only when this call newly revealed it or it was hidden already.
 * Returns { patch, waiting }: the spending-state patch (empty when nothing changes) and whether the
 * slot joins the waiting set.
 */
export function revealReceivePatch(state, index, { shown = true } = {}) {
  const quantum = isQuantumIndex(index);
  const local = chainLocalIndex(index);
  const bound = quantum ? state.qMaxIndex : state.maxIndex;
  const publicOf = (n) => (quantum ? QUANTUM_INDEX_BASE + n : n);
  const wasHidden = (state.hidden || []).map(Number).includes(index);
  const newlyRevealed = local > bound;
  const hidden = new Set((state.hidden || []).map(Number));
  const patch = {};
  if (newlyRevealed) {
    if (quantum) patch.qMaxIndex = local; else patch.maxIndex = local;
    for (let n = bound + 1; n < local; n += 1) hidden.add(publicOf(n));
  }
  const waiting = !shown && (newlyRevealed || wasHidden);
  if (shown) hidden.delete(index);
  else if (waiting) hidden.add(index);
  const before = new Set((state.hidden || []).map(Number));
  const changed = hidden.size !== before.size || [...hidden].some((n) => !before.has(n));
  if (changed) patch.hidden = [...hidden];
  return { patch, waiting };
}

/**
 * The waiting addresses that now hold Kaspa come back (K getSpendingAddressList): `kasOf(index)`
 * answers the balance (a number, or null when unknown; unknown never counts as funded). Returns
 * { released, waiting, hidden }: the indices shown again, and the sets after.
 */
export function releaseFundedWaiting(waiting, hidden, kasOf) {
  const released = [...waiting].filter((index) => {
    const kas = kasOf(index);
    return kas != null && Number(kas) > 0;
  });
  if (!released.length) return { released, waiting, hidden };
  const nextWaiting = new Set(waiting);
  const nextHidden = new Set((hidden || []).map(Number));
  for (const index of released) { nextWaiting.delete(index); nextHidden.delete(index); }
  return { released, waiting: nextWaiting, hidden: [...nextHidden] };
}

/** Whether the top bar shows Tap To Fund Your Chatting Address (K FundOrBalance): a chatting
 *  balance known to be exactly 0 (never "--" while it loads), or a fund flow still open from it
 *  (audit 2026-11-28 H1: the Kaspa arriving mustn't swap the button out under its own screens). */
export function showsFundButton(balanceKas, flowOpen = false) {
  if (flowOpen) return true;
  const text = String(balanceKas ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return false;
  return Number(text) === 0;
}

/** K's Receive half sheet (owner 2026-11-28): its title and rows, word for word. */
export const RECEIVE_CHOICE = Object.freeze({
  title: "Receive",
  options: Object.freeze([
    Object.freeze({ id: "chatting", title: "Chatting Address", subtitle: "The address people message and pay you on." }),
    Object.freeze({ id: "fresh", title: "Fresh Address", subtitle: "A new address that has never been used, so this payment stays apart from your username and chats." }),
  ]),
});

/** Receive's rows for this account (audit 2026-11-29 wallet 4): without 12 or 24 words there is no
 *  fresh address to make, so only the Chatting Address, which Receive then opens straight away. */
export function receiveChoiceOptions(hasWords) {
  return hasWords ? RECEIVE_CHOICE.options : RECEIVE_CHOICE.options.filter((o) => o.id !== "fresh");
}

/** The fund button's Buy half sheet row (K BuyKaspaSheet onReceive). */
export const FUND_RECEIVE_OPTION = Object.freeze({
  id: "receive", title: "Receive Kaspa", subtitle: "Show your Chatting Address's QR code to be paid, or copy the address.",
});
export const FUND_BUTTON_TEXT = "Tap To Fund Your Chatting Address";
