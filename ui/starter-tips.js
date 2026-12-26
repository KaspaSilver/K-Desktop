// Starter tips (K 63daa3ed StarterTipsPresenter, owner 2026-12-10): two tips in the app's panel when K opens. First, to
// an account with no username, that one makes it easier for people to recognize you; then that public chats are where
// to find other people to talk to. Each has Don't Show Again (per account) and shows at most once a day (20 hours).
// Never over the Setup Guide, a sheet or another panel, and never in the launch the Setup Guide ran in: someone new
// may have come with a gift to open. They first come once K has been closed and opened again (a page load here).
//
// The app hands in what it knows (`runStarterTips(deps)`); the rest is here, so node tests drive it.

export const TIP_USERNAME = "username";
export const TIP_PUBLIC_CHATS = "public_chats";
const DAY_MS = 20 * 60 * 60 * 1000;

const neverKey = (tip, account) => `kachat_tip_never_${tip}_${String(account || "").toLowerCase()}`;
const shownKey = (tip, account) => `kachat_tip_shown_${tip}_${String(account || "").toLowerCase()}`;

/** Not turned off for this account, and not shown in the last 20 hours. `always`: the test switch. */
export function tipIsDue(tip, account, { storage = globalThis.localStorage, now = Date.now(), always = false } = {}) {
  if (always) return true;
  if (!account) return false;
  try {
    if (storage.getItem(neverKey(tip, account)) === "1") return false;
    const last = Number(storage.getItem(shownKey(tip, account)) || 0);
    return !(now - last <= DAY_MS);
  } catch { return false; }
}
/** Counted as today's showing (not under the test switch). */
export function markTipShown(tip, account, { storage = globalThis.localStorage, now = Date.now(), always = false } = {}) {
  if (always || !account) return;
  try { storage.setItem(shownKey(tip, account), String(now)); } catch { /* shows again tomorrow anyway */ }
}
/** Don't Show Again, for this account. */
export function neverShowTip(tip, account, { storage = globalThis.localStorage } = {}) {
  if (!account) return;
  try { storage.setItem(neverKey(tip, account), "1"); } catch { /* best effort */ }
}

const ICON = {
  at: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/></svg>',
  eyeSlash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10.9 10.9 0 0 1 12 5c5 0 9 4 10 7a11.8 11.8 0 0 1-2.6 3.9M6.6 6.6C4.4 8 2.9 10 2 12c1 3 5 7 10 7a9.7 9.7 0 0 0 3.4-.6"/></svg>',
  xmark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  number: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h15M4 15h15M10 3 8 21M16 3l-2 18"/></svg>',
};

export const USERNAME_TIP = Object.freeze({
  title: "Get a Username",
  note: "A username makes it easier for people to recognize you and find you on K.",
  choices: [
    { id: "claim", title: "Claim a Username", icon: ICON.at },
    { id: "never", title: "Don't Show Again", icon: ICON.eyeSlash },
    { id: "later", title: "Not Now", icon: ICON.xmark },
  ],
});
export const PUBLIC_CHATS_TIP = Object.freeze({
  title: "Find People to Talk To",
  note: "Public chats are where to meet other people on K and talk about anything.",
  choices: [
    { id: "find", title: "Find Public Chats", icon: ICON.number },
    { id: "never", title: "Don't Show Again", icon: ICON.eyeSlash },
    { id: "later", title: "Not Now", icon: ICON.xmark },
  ],
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One launch's tips. deps:
 * - `account()`: the account open now ("" when none or locked);
 * - `held()`: the Setup Guide ran in this launch, or is up;
 * - `screenIsFree()`: nothing over the tabs (no sheet, panel or guide);
 * - `lacksUsername(account)`: true only once a complete read says it owns no name (false when unknown);
 * - `lacksPublicChat(account)`: true only while its own list holds no public chat (false when unknown);
 * - `isWaiting()`: the backup pop-up is being asked, or about to be: it goes first (K f4e704f4);
 * - `ask({title, note, choices})`: the panel, resolving with the choice's id;
 * - `claimUsername()`, `findPublicChats()`: where the first choices go;
 * - `always`: the test switch (both, every launch, nothing counted).
 * Resolves with the tips shown, in order (for tests and the log).
 */
export async function runStarterTips(deps, { settleMs = 3000, betweenMs = 600, waitMs = 700, storage = globalThis.localStorage, now = () => Date.now() } = {}) {
  const shown = [];
  const always = Boolean(deps.always);
  if (deps.held()) return shown;
  // the tabs settle first: a launch's routes, a notification's screen
  await pause(settleMs);
  while (deps.isWaiting?.()) await pause(waitMs);
  const account = deps.account();
  if (!account || deps.held()) return shown;
  const still = () => deps.account() === account && !deps.held() && deps.screenIsFree();
  const opts = () => ({ storage, now: now(), always });

  const askPublicChats = async () => {
    if (!tipIsDue(TIP_PUBLIC_CHATS, account, opts())) return;
    if (!(await deps.lacksPublicChat(account)) || !still()) return;
    markTipShown(TIP_PUBLIC_CHATS, account, opts());
    shown.push(TIP_PUBLIC_CHATS);
    const answer = await deps.ask(PUBLIC_CHATS_TIP);
    if (answer === "find") deps.findPublicChats();
    else if (answer === "never") neverShowTip(TIP_PUBLIC_CHATS, account, { storage });
  };

  if (tipIsDue(TIP_USERNAME, account, opts()) && (await deps.lacksUsername(account))) {
    if (!still()) return shown;
    markTipShown(TIP_USERNAME, account, opts());
    shown.push(TIP_USERNAME);
    const answer = await deps.ask(USERNAME_TIP);
    // Claim a Username leaves for Usernames: nothing follows it
    if (answer === "claim") { deps.claimUsername(); return shown; }
    if (answer === "never") neverShowTip(TIP_USERNAME, account, { storage });
    await pause(betweenMs);
    await askPublicChats();
    return shown;
  }
  await askPublicChats();
  return shown;
}
