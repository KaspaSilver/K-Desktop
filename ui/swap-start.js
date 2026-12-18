// The Wallet's Swap and Buy (K 5d9bb760, owner 2026-12-01; they replaced Buy and Sell): each opens
// first as a full-height step sheet like Send's "What are you sending?" (K StepChoiceSheet: the
// title in the step header, the big question, the choices, Cancel at the bottom).
// - Swap asks "What do you want to swap?": Kaspa with kUSDT (an address of yours, then KAS ⇄ kUSDT
//   on it through Trestly, with a flip) or Kaspa with Other Cryptos (ChangeNOW: a coin on either
//   side, Kaspa always one of them, then where the Kaspa lands or is sold from).
// - Buy asks "What do you want to buy?": only the card purchases, Buy Kaspa with Debit Card and Buy
//   kUSDT with Debit Card; on testnet it says card buying is mainnet only.
// Pure, so tools/test-ios-5d9bb760-swap.mjs runs it in plain node; ui/swaps.js draws the sheets and
// ui/app.js opens what was picked. On Desktop a pick closes the sheet and its screen opens on the
// Wallet's Buy/Sell screen, as Send's chooser closes into Send (K slides it in within the sheet).

/** K's words, as K has them. */
export const WALLET_SWAP_TEXT = Object.freeze({
  title: "Swap",
  question: "What do you want to swap?",
  kusdtTitle: "Kaspa with kUSDT",
  kusdtSubtitle: "Swap between Kaspa and kUSDT, right on one of your addresses.",
  otherTitle: "Kaspa with Other Cryptos",
  otherSubtitle: "Swap between Kaspa and Bitcoin, Ethereum, USDT and more.",
});

export const WALLET_BUY_TEXT = Object.freeze({
  title: "Buy",
  question: "What do you want to buy?",
  kaspaCardTitle: "Buy Kaspa with Debit Card",
  kaspaCardSubtitle: "Pay by card. It lands as kUSDT, then you buy Kaspa with it.",
  kusdtCardTitle: "Buy kUSDT with Debit Card",
  kusdtCardSubtitle: "Pay by card. The kUSDT lands on one of your addresses.",
  mainnetOnly: "Buying with a debit card is only available on mainnet.",
});

/** The Wallet's Receive (K 4ae506da ReceiveSwitcherSheet, owner 2026-12-12; the Fresh Address / Chatting Address
 *  buttons of 2026-12-01 are gone): it asks first, as Swap and Buy do. */
export const WALLET_RECEIVE_TEXT = Object.freeze({
  title: "Receive",
  question: "What do you want to receive?",
  kaspaTitle: "Kaspa",
  kaspaSubtitle: "Your Chatting Address, or a fresh quantum-resistant address.",
  kusdtTitle: "kUSDT",
  kusdtSubtitle: "A fresh regular address, for kUSDT and Kaspa.",
  giftTitle: "Kaspa Gift",
  giftSubtitle: "Scan the gift's QR code, or paste its link",
});

/** Receive's choices (K 4ae506da, 95e4fc40): Kaspa on a fresh quantum-resistant address; kUSDT on a fresh regular one
 *  (it takes Kaspa too); a Kaspa Gift (the camera, or its link pasted), where gifts are open. The Chatting Address isn't
 *  a choice (K 95e4fc40): an account with no words here has no fresh address to make, and Receive goes straight to its
 *  Chatting Address (`null`). */
export function walletReceiveChoices({ hasWords = true, gifts = true } = {}) {
  if (!hasWords) return null;
  const T = WALLET_RECEIVE_TEXT;
  return [
    { id: "kaspa", title: T.kaspaTitle, subtitle: T.kaspaSubtitle, icon: "kaspa" },
    { id: "kusdt", title: T.kusdtTitle, subtitle: T.kusdtSubtitle, icon: "kusdt" },
    gifts ? { id: "gift", title: T.giftTitle, subtitle: T.giftSubtitle, icon: "gift" } : null,
  ].filter(Boolean);
}

/** Receive > Kaspa: which address it lands on, then its QR (K 5.6 1b1327c7 kaspaAddressChoice, owner 2026-12-14). */
export const WALLET_RECEIVE_KASPA_TEXT = Object.freeze({
  question: "Where should your Kaspa land?",
  chattingTitle: "Chatting Address",
  chattingSubtitle: "The address you chat from. It's the same every time.",
  freshTitle: "Fresh Quantum-Resistant Address",
  freshSubtitle: "A new address each time, for Kaspa only.",
});
/** Its two choices: "chatting" (the Chatting Address's QR) or "kaspa" (a fresh quantum-resistant address). */
export function walletReceiveKaspaChoices() {
  const T = WALLET_RECEIVE_KASPA_TEXT;
  return [
    { id: "chatting", title: T.chattingTitle, subtitle: T.chattingSubtitle, icon: "chats" },
    { id: "kaspa", title: T.freshTitle, subtitle: T.freshSubtitle, icon: "shield" },
  ];
}

/** What the Wallet's Swap opens (K SwapView.Start .swapKusdt / .swapOther). */
export const WALLET_SWAP_STARTS = Object.freeze({ kusdt: "swapKusdt", other: "swapOther" });

/** Swap's choices: `{ id, title, subtitle, icon }`, `icon` "kusdt" or "kaspa" (K customIcon). Other Cryptos is
 *  ChangeNOW, mainnet only: on testnet it would pay out to and refund a kaspatest: address (K 1c54aa68, audit
 *  2026-12-10-5 M2). */
export function walletSwapChoices(testnet = false) {
  return [
    { id: "kusdt", title: WALLET_SWAP_TEXT.kusdtTitle, subtitle: WALLET_SWAP_TEXT.kusdtSubtitle, icon: "kusdt" },
    testnet ? null : { id: "other", title: WALLET_SWAP_TEXT.otherTitle, subtitle: WALLET_SWAP_TEXT.otherSubtitle, icon: "kaspa" },
  ].filter(Boolean);
}

/** Buy's choices where the card is offered (mainnet, K DebitCardBuy.isOffered); none elsewhere,
 *  where the sheet says why (`walletBuyNote`). */
export function walletBuyChoices(cardOffered) {
  if (!cardOffered) return [];
  return [
    { id: "kaspaCard", title: WALLET_BUY_TEXT.kaspaCardTitle, subtitle: WALLET_BUY_TEXT.kaspaCardSubtitle, icon: "kaspa" },
    { id: "kusdtCard", title: WALLET_BUY_TEXT.kusdtCardTitle, subtitle: WALLET_BUY_TEXT.kusdtCardSubtitle, icon: "kusdt" },
  ];
}

/** The line under Buy's (empty) list on testnet (K BuyKaspaSheet offersNothing). */
export function walletBuyNote(cardOffered) {
  return cardOffered ? "" : WALLET_BUY_TEXT.mainnetOnly;
}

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
