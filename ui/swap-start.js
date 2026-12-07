// The Wallet's Swap and Buy (K 5d9bb760, owner 2026-12-01; they replaced Buy and Sell). Since Trestly
// closed (K cf8b57dd, 2026-12-07) there is nothing to choose between: Swap opens ChangeNOW's swap (a coin
// on either side, Kaspa always one of them, then where the Kaspa lands or is sold from) and Buy opens
// Buy Kaspa with Crypto. Before, each asked first in a step sheet (Kaspa with kUSDT or Other Cryptos;
// the debit card purchases).
// Pure, so tools/test-ios-5d9bb760-swap.mjs runs it in plain node; ui/swaps.js draws the screens.

/** K's words, as K has them. */
export const WALLET_SWAP_TEXT = Object.freeze({
  title: "Swap",
});

/** What the Wallet's Swap and Buy open (K SwapView.Start .swap / .buy). */
export const WALLET_SWAP_STARTS = Object.freeze({ other: "swapOther", buy: "buy" });

/** A coin picked for one side of Other Cryptos (K 5d9bb760 SwapView.pickCoin). Kaspa is always one
 *  side: picking it moves it to that side, and picking another coin there moves Kaspa to the
 *  other. Answers `{ flip, otherCoin }`: whether the direction turns, and the coin to set (null: it
 *  stays). `side` "pay" | "get"; `kasIsSendSide` as the order stands. */
export function sideCoinPick({ coin, side, kasIsSendSide }) {
  const kasOnPickedSide = (side === "pay") === Boolean(kasIsSendSide);
  if (coin?.ticker === "kas") return { flip: !kasOnPickedSide, otherCoin: null };
  return { flip: kasOnPickedSide, otherCoin: coin || null };
}

/** The question over the side's coin list (K coinPickerSide). */
export function sideCoinQuestion(side) {
  return side === "pay" ? "What do you want to pay with?" : "What do you want to get?";
}

/** Buy/Sell History's Select (K 5d9bb760): the delete confirmation's title, one or many. */
export function deleteSwapsTitle(count) {
  return count === 1 ? "Delete this swap?" : `Delete ${count} Swaps?`;
}
export const DELETE_SWAPS_MESSAGE = "This only removes it from your local history - it doesn't affect the actual exchange.";
