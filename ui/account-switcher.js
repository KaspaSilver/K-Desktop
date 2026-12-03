// Switching accounts (K 1de489f0 AccountMenu, held from the dock's Profile): the pieces that need no
// page. app.js has the menu, and switches with the sign-in screen's own steps.

/** The menu's order (K AccountMenu.accounts): the signed-in account first, then the
 *  rest as the sign-in screen lists them. */
export function switcherAccounts(accounts, isCurrent) {
  const all = Array.isArray(accounts) ? accounts.filter(Boolean) : [];
  return [...all.filter((account) => isCurrent(account)), ...all.filter((account) => !isCurrent(account))];
}

/** Switching accounts (K 961fc05a WalletManager.isSwitchingAccount): Log Out, then the sign-in, with
 *  the loading globe over the gap between them, never the sign-in screen (owner, 2026-11-25: "it
 *  should be a seamless transfer to another profile"). `setSwitching(true)` before Log Out; it stays
 *  on once the sign-in has started the reload (the next page's launch screen takes over), and goes
 *  off when the switch ends here: Log Out didn't finish, or the sign-in was cancelled or failed,
 *  which leaves the sign-in screen showing, with why. Answers whether the sign-in started. */
export async function runAccountSwitch({ setSwitching, logOut, signedOut, signIn }) {
  setSwitching(true);
  let signingIn = false;
  try {
    await logOut();
    if (!signedOut()) return false;
    signingIn = Boolean(await signIn());
    return signingIn;
  } finally {
    if (!signingIn) setSwitching(false);
  }
}

/** Whether this device holds `account`'s keys (iOS WalletManager.hasKeysOnThisPhone): in the clear,
 *  or sealed under a password. Without them signing in needs its recovery phrase. */
export function hasKeysOnThisDevice(account) {
  if (!account || typeof account !== "object") return false;
  return Boolean(String(account.privateKeyHex || "").trim() || account.sealed);
}
