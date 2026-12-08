// Manage Addresses only grows when you add an address (K 46bde0ad, owner 2026-12-01: "It should only
// add an address to my list if I explicitly added one"):
// - A send, tip or chat payment from a spending address takes a new change slot only when it empties
//   the source (engine/transactions.js sendEmptiesSource); a quantum-safe source always does. Then the
//   new address takes the old one's place (`replaceSpendingPatch`: its name, primary and Tips From
//   move, the old one hides as a receive address waiting for a payment). A regular source that keeps
//   other coins gets its change back on itself, so no new address appears.
// - Fresh slots K hands out by itself (a payment request's Fresh Address, slots a probe skipped as used
//   elsewhere) are watched but hidden as waiting until paid (`quantumChainEndHiddenPatch`).
// - A one-time tidy per account hid the empty, used addresses already there (`emptyUsedTidyTargets`).
// Fixes from K's third 2026-12-01 audit: the replaced source stays shown when it holds a .kachat name
// or kUSDT (S3, `keepsReplacedShown`), and the tidy runs only on a complete names read (S2).
//
// Pure: ui/app.js hands in the spending state (engine/quantum.js spendingStateFromRecord's shape) and
// the waiting set (ui/receive-waiting.js). Tested by tools/test-ios-46bde0ad-send.mjs.

import { QUANTUM_INDEX_BASE, isQuantumIndex } from "../engine/quantum.js";

/** Where a spending send's change goes (K 46bde0ad sendPaymentInternal / sendFromSpendingAddress):
 *  FRESH - a fresh quantum-safe slot claimed before the build (a quantum-safe source: its spend puts
 *  its key on chain); IF_EMPTIED - back on the source unless the send empties it, then a fresh slot
 *  (a regular source of a chat payment or tip, or the regular primary of a Send Kaspa); null - back on
 *  the source (a regular address that isn't the primary, or a send to itself). */
export const CHANGE_MODE = Object.freeze({ fresh: "fresh", ifEmptied: "ifEmptied" });

export function spendingChangeMode({ purpose = "withdraw", sourceIndex, primaryIndex = null, selfSend = false } = {}) {
  if (sourceIndex == null || !Number.isInteger(Number(sourceIndex))) return null;
  // a quantum-safe address's Compound moves to a fresh slot through its own path (the caller's)
  if (selfSend) return null;
  if (isQuantumIndex(Number(sourceIndex))) return CHANGE_MODE.fresh;
  if (purpose === "payment") return CHANGE_MODE.ifEmptied;
  return Number(sourceIndex) === Number(primaryIndex) ? CHANGE_MODE.ifEmptied : null;
}

/** Whether a source a send emptied must stay on Manage Addresses (K 46bde0ad
 *  mustKeepReplacedAddressShown, audit 2026-12-01-3 S3): only a regular (P2PK) address holds a name
 *  or kUSDT; it stays when it holds a .kachat name, and when it holds or is listed for kUSDT - which
 *  is known only for the active account, so another account's is kept. */
export function keepsReplacedShown({ index, holdsName = false, activeOwner = true, kusdtListed = false } = {}) {
  if (isQuantumIndex(Number(index))) return false;
  if (holdsName) return true;
  if (!activeOwner) return true;
  return Boolean(kusdtListed);
}

/**
 * The writes that put `newIndex` in `oldIndex`'s place (K 46bde0ad WalletManager.replaceSpendingAddress):
 * the new one shown and no longer waiting; when `hidesOld`, the old one hidden as a receive address
 * waiting for a payment (so Kaspa landing there later brings it back) and its name moved to the new one
 * when that has none. The primary moves when it was the old one, whether or not that hides.
 * Returns { patch, waiting } (the spending-state patch and the waiting set after).
 */
export function replaceSpendingPatch(state, waiting, { oldIndex, newIndex, hidesOld }) {
  const hidden = new Set((state?.hidden || []).map(Number));
  const nextWaiting = new Set([...(waiting || [])].map(Number));
  nextWaiting.delete(newIndex);
  hidden.delete(newIndex);
  const patch = {};
  if (hidesOld) {
    hidden.add(oldIndex);
    nextWaiting.add(oldIndex);
    const labels = { ...(state?.labels || {}) };
    const oldName = String(labels[oldIndex] ?? "").trim();
    const newName = String(labels[newIndex] ?? "").trim();
    if (oldName && !newName) {
      labels[newIndex] = oldName;
      patch.labels = labels;
    }
  }
  patch.hidden = [...hidden];
  if (Number(state?.activeIndex) === oldIndex) patch.activeIndex = newIndex;
  return { patch, waiting: nextWaiting };
}

/**
 * The quantum chain's end raised to `value` (chain-local) with every slot it newly covers hidden as
 * waiting (K 46bde0ad raiseQuantumChainEndHidden): watched for payments, and back on the list by
 * itself once one holds Kaspa. Returns { patch, covered } (covered: the public indices newly hidden;
 * empty and no patch when the end is already there).
 */
export function quantumChainEndHiddenPatch(state, value) {
  const previous = Number.isInteger(state?.qMaxIndex) ? state.qMaxIndex : -1;
  const target = Math.floor(Number(value));
  if (!Number.isFinite(target) || target <= previous) return { patch: {}, covered: [] };
  const covered = [];
  for (let n = previous + 1; n <= target; n += 1) covered.push(QUANTUM_INDEX_BASE + n);
  const hidden = new Set((state?.hidden || []).map(Number));
  for (const index of covered) hidden.add(index);
  return { patch: { qMaxIndex: target, hidden: [...hidden] }, covered };
}

/** Per account: the one-time tidy ran (K kachat_spending_autoCleanupV1_<wallet>). */
export const SPENDING_TIDY_KEY = "kachat-spending-auto-cleanup-v1";

/**
 * The addresses the one-time tidy hides (K 46bde0ad hideEmptyUsedAddressesOnce): every shown spending
 * address that is used and holds nothing, except `keep` (the primary, Tips From, anything holding or
 * listed for kUSDT, an address holding a .kachat name). `entries`: { index, hidden, used, kas }.
 * Returns null (wait for a later load, nothing marked done) while any shown row's use or balance is
 * unknown; else the indices to hide (possibly none).
 */
export function emptyUsedTidyTargets(entries, keep = new Set()) {
  const shown = (entries || []).filter((entry) => !entry.hidden);
  if (shown.some((entry) => entry.used == null || entry.kas == null || !Number.isFinite(Number(entry.kas)))) return null;
  const kept = new Set([...keep].map(Number));
  return shown.filter((entry) => entry.used === true && Number(entry.kas) === 0 && !kept.has(entry.index)).map((entry) => entry.index);
}
