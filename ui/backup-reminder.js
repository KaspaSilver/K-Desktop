// Asks for the backup in a pop-up with two choices (K f4e704f4 BackupReminderPresenter, owner 2026-12-25; a strip on every
// screen and Wallet's Backup Hygiene card before): an account made here whose words were never backed up, and the check
// six months after a finished backup. Do Later puts it off only until K is opened again, or come back to; nothing turns it
// off but doing it. It waits for the link an account was opened with, a sheet or another panel to be out of the way, and the starter tips wait
// for it (ui/starter-tips.js isWaiting).
//
// The app hands in what it knows (`createBackupReminder(deps)`); no DOM here, so node tests drive it.

const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const SHIELD = svg('<path d="M12 3l7.5 3v5.5c0 4.5-3 8.2-7.5 9.5-4.5-1.3-7.5-5-7.5-9.5V6z"/><path d="m8.6 12.2 2.4 2.4 4.4-4.6"/>');
const CLOCK = svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>');

export const BACKUP_QUESTION = Object.freeze({
  title: "Back Up Account",
  note: "If you lose this device, your 12 or 24 words are the only way back.",
  fundsWarning: "You now have funds that aren't backed up.",
  choices: [{ id: "now", title: "Back Up Now", icon: SHIELD }, { id: "later", title: "Do Later", icon: CLOCK }],
});
export const CHECK_QUESTION = Object.freeze({
  title: "Backup Hygiene",
  note: "Let's ensure your account is backed up in case you lose access to your device.",
  choices: [{ id: "now", title: "Check Now", icon: SHIELD }, { id: "later", title: "Do Later", icon: CLOCK }],
});
/** Away this long, coming back counts as opening K again: a browser's tab is left and come back to all day. */
export const BACKUP_AWAY_MS = 60_000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * deps: `account()` ("" with none open, or locked), `isPending(account)`, `isCheckDue(account)`, `hasFunds()`, `isHeld()`
 * (something else comes first), `screenIsFree()`, `ask({ title, note, warning, choices })` (the choice's id),
 * `backUpNow()`, `checkNow()`.
 */
export function createBackupReminder(deps, { settleMs = 1200, lookMs = 1000, awayMs = BACKUP_AWAY_MS, now = () => Date.now() } = {}) {
  let run = 0;
  let asking = false;
  let doing = 0; // its steps are open
  let leftAt = null;
  const isOwed = (account) => Boolean(account) && (deps.isPending(account) || deps.isCheckDue(account));

  /** Asks once for this opening of K, as soon as nothing is in the way. Resolves with the answer, or null. */
  async function opened() {
    if (!isOwed(deps.account())) return null;
    const mine = ++run;
    asking = true;
    try {
      await pause(settleMs);
      while (mine === run) {
        const account = deps.account();
        if (!isOwed(account)) return null;
        if (!deps.isHeld() && deps.screenIsFree()) {
          const pending = deps.isPending(account);
          const { fundsWarning = "", ...question } = pending ? BACKUP_QUESTION : CHECK_QUESTION;
          const answer = await deps.ask({ ...question, warning: pending && deps.hasFunds() ? fundsWarning : "" });
          if (mine !== run || deps.account() !== account) return null;
          // its sheet keeps the starter tips away by itself
          asking = false;
          if (answer === "now") {
            doing += 1;
            try { await (pending ? deps.backUpNow() : deps.checkNow()); } finally { doing = Math.max(0, doing - 1); }
          }
          return answer;
        }
        await pause(lookMs);
      }
      return null;
    } finally { if (mine === run) asking = false; }
  }
  return {
    opened,
    /** Being asked, or about to be. */
    isAsking: () => asking,
    /** Signed out, or another account in: whatever was waiting to be asked was the last one's. */
    reset() { run += 1; asking = false; doing = 0; },
    left() { leftAt = now(); },
    cameBack() {
      const away = leftAt == null ? 0 : now() - leftAt;
      leftAt = null;
      // not with its own steps open: it would ask again the moment they closed (K 03fbc59c)
      return !asking && !doing && away >= awayMs ? opened() : Promise.resolve(null);
    },
  };
}
