// The keys a swap or a Kaspa transaction may be in a portfolio under (K 46bde0ad SwapService
// kaspaTxIds(of:), isInPortfolio, portfolioKeys(forKaspaTxId:), kaspaTxIdsHeldAsSwaps(keys:);
// audit 2026-12-01-2 M11 and 2026-12-01-3 W2). Buy/Sell History's Add to Portfolio records a swap
// as `changenow:<id>`; the same money can also come in from the address's history under its Kaspa
// txid (a Trestly trade's id is its Kaspa txid; a ChangeNOW sale K paid has its own kasSendTxId).
// Read from the account's saved swap history (ui/swaps.js writes it), so Portfolio never starts the
// swap screens. Pure, so tools/test-ios-46bde0ad-portfolio.mjs runs it under node.

import { swapSourceTxId } from "./swap-quote.js";

/** ui/swaps.js HISTORY_KEY: the account's Buy/Sell History, newest first. */
export const SWAP_HISTORY_KEY = "kachat-swap-history-v1";

const TXID = /^[0-9a-f]{64}$/i;

/** The saved swap history, read through `getItem(key)` (the account-scoped localStorage read); []
 *  when there's none or it can't be read. */
export function readStoredSwapHistory(getItem) {
  try {
    const parsed = JSON.parse(getItem(SWAP_HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((swap) => swap && typeof swap === "object" && swap.id != null) : [];
  } catch { return []; }
}

/** A swap's Kaspa transactions (K kaspaTxIds(of:)): a Trestly trade's own id, and the deposit K
 *  paid (kasSendTxId; "sent" when K doesn't know it isn't one). */
export function swapKaspaTxIds(swap) {
  const ids = [];
  if (swap?.provider === "trestly" && TXID.test(String(swap.id))) ids.push(String(swap.id));
  const sent = String(swap?.kasSendTxId || "");
  if (TXID.test(sent) && !ids.includes(sent)) ids.push(sent);
  return ids;
}

/** Whether a portfolio holding `keys` (its rows' sourceTxIds) holds this swap: under its swap key
 *  or one of its Kaspa transactions (K isInPortfolio). */
export function swapHeldUnderKeys(swap, keys) {
  if (!swap || !keys?.size) return false;
  return keys.has(swapSourceTxId(swap.id)) || swapKaspaTxIds(swap).some((id) => keys.has(id));
}

/** The other keys a Kaspa transaction may be in a portfolio under (K portfolioKeys(forKaspaTxId:)):
 *  the swap it was part of, added from Buy/Sell History - a Trestly trade with this txid, or a
 *  ChangeNOW sale whose deposit K paid with it. */
export function portfolioKeysForKaspaTxId(txId, history = []) {
  const id = String(txId || "").trim();
  if (!id) return [];
  const keys = [swapSourceTxId(id)];
  for (const swap of history || []) {
    if (String(swap?.id) !== id && String(swap?.kasSendTxId || "") === id) keys.push(swapSourceTxId(swap.id));
  }
  return keys;
}

/** The Kaspa transactions of the account's swaps that `keys` (one portfolio's sourceTxIds) already
 *  hold as a swap (K kaspaTxIdsHeldAsSwaps(keys:)): Import Address leaves these out, so a swap isn't
 *  counted twice (audit 2026-12-01-3 W2). */
export function kaspaTxIdsHeldAsSwaps(keys, history = []) {
  const ids = new Set();
  if (!keys?.size) return ids;
  for (const swap of history || []) {
    if (swapHeldUnderKeys(swap, keys)) for (const id of swapKaspaTxIds(swap)) ids.add(id);
  }
  return ids;
}
