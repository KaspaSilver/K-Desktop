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

/** Every receive address ever handed out to wait for its payment, per account (K e0ecf6ec
 *  `receiveHandedOut`): kept after it stops waiting (Hide All, a hide or show by hand), since unpaid
 *  it still reads unused on chain and recycling it would give the same address to a second payer.
 *  Removed with the account (it's account-scoped). */
export const RECEIVE_HANDED_OUT_KEY = "kachat-receive-handed-out-v1";

/** The slots already handed out to be paid (audit 2026-11-29 wallet 1): the waiting fresh receive
 *  addresses and Receive's stored pointer, plus `extra` (K e0ecf6ec isFreshRegularIndexTaken: the
 *  handed-out receive addresses and the fresh slots a screen holds). Generate's recycling, Receive's
 *  own next slot, the debit card buy's, kUSDT's fresh one and a swap's payout all skip these, so one
 *  address is never handed out twice. */
export function reservedReceiveIndices(waiting = [], pointer = null, extra = []) {
  const set = new Set([...(waiting || []), ...(extra || [])].map(Number).filter((n) => Number.isInteger(n) && n >= 0));
  const p = Number(pointer);
  if (pointer != null && pointer !== "" && Number.isInteger(p) && p >= 0) set.add(p);
  return set;
}

/** Who holds a fresh slot it shows but hasn't revealed yet (K e0ecf6ec FreshSlotPurpose): a swap's payout alone since
 *  the card buy and Receive kUSDT left with kUSDT (K cf8b57dd). */
export const FRESH_SLOT_PURPOSE = Object.freeze({ swapPayout: "swapPayout" });

/**
 * The fresh regular slots shown on a screen and not yet revealed (K e0ecf6ec holdFreshRegularIndex /
 * releaseFreshRegularIndex): in memory, one per purpose and account. Every other hand-out skips them
 * (`indices(owner, { except })`), so two flows open at once never show the same address.
 */
export function createFreshSlotHolds() {
  const holds = new Map(); // `${owner}|${purpose}` -> public index
  const keyOf = (owner, purpose) => `${owner}|${purpose}`;
  return {
    hold(owner, purpose, index) {
      if (!owner || !purpose || !Number.isInteger(index) || index < 0) return;
      holds.set(keyOf(owner, purpose), index);
    },
    held(owner, purpose) {
      const index = owner && purpose ? holds.get(keyOf(owner, purpose)) : undefined;
      return Number.isInteger(index) ? index : null;
    },
    release(owner, purpose) {
      if (owner && purpose) holds.delete(keyOf(owner, purpose));
    },
    /** The slots `owner`'s screens hold, but `except`'s own. */
    indices(owner, { except = null } = {}) {
      const out = new Set();
      if (!owner) return out;
      const prefix = `${owner}|`;
      const own = except ? keyOf(owner, except) : null;
      for (const [key, index] of holds) if (key.startsWith(prefix) && key !== own) out.add(index);
      return out;
    },
    clear() { holds.clear(); },
  };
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

/** Wallet's Receive (K 5d9bb760 ReceiveSwitcherSheet, owner 2026-12-01; it replaced 2026-11-28's
 *  half sheet asking which address first): a full-height sheet with the QR at once, a fresh address
 *  first, two buttons to switch - Fresh Address on the left, Chatting Address on the right - and
 *  Done at the bottom. */
export const RECEIVE_SWITCHER = Object.freeze({
  title: "Receive",
  pages: Object.freeze([
    Object.freeze({ id: "fresh", title: "Fresh Address" }),
    Object.freeze({ id: "chatting", title: "Chatting Address" }),
  ]),
  done: "Done",
});

/** Receive's pages for this account (audit 2026-11-29 wallet 4): without 12 or 24 words there is no
 *  fresh address to make, so only the Chatting Address, with no buttons to switch. The first page
 *  is the one Receive opens on. */
export function receiveSwitcherPages(hasWords) {
  return hasWords ? RECEIVE_SWITCHER.pages : RECEIVE_SWITCHER.pages.filter((p) => p.id !== "fresh");
}

/** Receive is one screen (K 5d9bb760 receiveFitsScreen): the QR takes the space left, up to the
 *  usual 240. `overflow` is how far the screen ran past its height with the QR at 240; the QR gives
 *  that back, down to 160 - below that phones struggle to scan it (K 46bde0ad, audit 2026-12-01-2
 *  M10). Past that the screen scrolls instead (ui/app.js fitReceiveSwitcherQr), so the notes never
 *  run under Done. */
export const RECEIVE_QR_MAX = 240;
export const RECEIVE_QR_MIN = 160;
export function receiveQrFitSize(overflow, { max = RECEIVE_QR_MAX, min = RECEIVE_QR_MIN } = {}) {
  const over = Number(overflow);
  if (!Number.isFinite(over) || over <= 0) return max;
  return Math.max(min, Math.floor(max - over));
}

/** The fund button's Buy half sheet row (K BuyKaspaSheet onReceive). */
export const FUND_RECEIVE_OPTION = Object.freeze({
  id: "receive", title: "Receive Kaspa", subtitle: "Show your Chatting Address's QR code to be paid, or copy the address.",
});
export const FUND_BUTTON_TEXT = "Tap To Fund Your Chatting Address";

/** The next fresh regular slot (Manage Addresses' Generate, a swap's payout): past every revealed regular slot, skipping
 *  the ones `takenIndices` names. Moved from ui/kusdt-wallet.js when kUSDT left K (K cf8b57dd). */
export function freshRegularIndex(maxIndex, takenIndices = []) {
  const taken = new Set(takenIndices.map(Number));
  let index = Math.max(-1, Number(maxIndex)) + 1;
  while (taken.has(index)) index += 1;
  return index;
}

/** Why no fresh slot was handed out (audit 2026-11-29 #4). */
export const FRESH_SLOT_UNCHECKED_MESSAGE = "K couldn't check that a fresh address was never used. Check your connection and try again.";
export const FRESH_SLOT_ALL_USED_MESSAGE = "K couldn't find a fresh address: the next ones have all been used. Choose an address instead.";

/** The first slot from `start` the network says was never used (audit 2026-11-29 #4), every candidate checked, the last
 *  one too: `usedState(index)` answers true (used), false (never used) or null (couldn't tell), and a null is asked once
 *  more before the search stops - a slot that can't be checked is never taken as fresh. `next(index)` is the candidate
 *  after `index`. Resolves { index } or { index: null, reason: "unchecked" | "allUsed" | "noAddress" } (`usedState`
 *  answering undefined: there's no address there). */
export async function firstVerifiedFreshIndex({ start, next = (i) => i + 1, usedState, tries = 20 } = {}) {
  let index = start;
  for (let n = 0; n < tries; n += 1) {
    let used = await usedState(index);
    if (used === undefined) return { index: null, reason: "noAddress" };
    if (typeof used !== "boolean") used = await usedState(index);
    if (typeof used !== "boolean") return { index: null, reason: "unchecked" };
    if (used === false) return { index };
    index = next(index);
  }
  return { index: null, reason: "allUsed" };
}
