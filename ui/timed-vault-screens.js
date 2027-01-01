// Timed Vaults' screens (K 5.6 MoneyRulesViews.swift and VaultActionViews.swift, owner 2026-12-14 to 12-17; K's English
// wording verbatim): the Timed Vaults page (intro, On Hold, a card for each vault, the Safe Address row, Vault Actions),
// creating a vault (Recovery Phrase, Trusted Address, backup, the days / hours / minutes wait, its backup coin), Receive,
// Send and Take Out, each action's Review of its exact transactions before a swipe sends them, a vault's History, Timed
// Vault Details, Vault Backup, Vault Addresses, Move from Safe Address, I Lost My Recovery Phrase, and Reset.
//
// ─── API ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// openTimedVaultsScreen(host, manager, deps) -> { close() }: the Timed Vaults page, a step screen (ui/step-screen.js) over
//   the page. `host`: unused (step screens sit over everything); pass the Covenants element or null.
// timedVaultsCovenantRowHtml(manager) -> "": the Covenants list's row, `data-covenant-row="timed-vaults"`; a red dot
//   (`data-red-dot`) while Kaspa is on hold to send. "" on mainnet unless something is still in a vault.
// holdBannerHtml(manager, now) -> "": "Kaspa Is on Hold to Send", `data-vault-hold-banner` (the app drops it in over any tab
//   and opens Timed Vaults on a click; nothing while the Timed Vaults page is up: `manager.isListShown()`).
// timedVaultsPageHtml(manager, now), chainEndNoteHtml(left, holdsKaspa), reviewHtml(plan, run), waitDetail(wait),
//   waitProblem(wait, vaults): the pieces, as HTML or words, for tests.
// deps (all optional): openDeposit({ address, name, vault }) - the app's Send Kaspa to this address, the Chatting Address
//   left out (K "Add Kaspa"); explorerTxUrl(txId), explorerAddressUrl(address), openUrl(url); copy(text); toast(text);
//   scanSeedQr() -> Promise<string[]|null> (a SeedQR of the Recovery Phrase); scanAddress() -> Promise<string|null>;
//   worth(sompi) -> "" (mainnet's money); labelOf(address); openManageAddresses().
import { presentStep, stepScreenHtml as baseStepScreenHtml, escapeText as esc } from "./step-screen.js";
// K's vault screens keep Cancel at the top (SendStepHeader with onCancel), Continue alone at the bottom (audit 2026-12-18)
const stepScreenHtml = (options) => baseStepScreenHtml({ cancelOnTop: true, ...options });
import { askInPanel, noticeInPanel, registerActionMenu } from "./action-menu.js";
import { createSwipeUpScreen, SWIPE_UP_LABELS, SEND_ICONS } from "./send-kaspa-components.js";
import { reviewRowHtml, reviewPartyHtml } from "./send-steps.js";
import { isBip39Word, bip39Matches } from "./bip39-english.js";
import {
  vaultAmount, vaultWaitTitle, vaultWaitHeading, vaultWaitLength, vaultTimeLeft, holdIsKnown, holdWasStartedHere, holdLetsThroughBySelf, holdOutcome, holdLeavesAt, FAILURES,
} from "./timed-vaults.js";
import { VAULT_MINIMUM_WAIT, VAULT_MAXIMUM_WAIT, VAULT_RECOVERY_WORD_COUNT, VAULT_MINIMUM_DEPOSIT_SOMPI } from "../engine/timed-vault.js";
import { VAULT_MARKER_PAYER_SOMPI } from "../engine/timed-vault-data.js";
import { KAS_UNIT, IS_TESTNET } from "../engine/network.js";
import { SEND_OUTCOME_UNKNOWN_MESSAGE } from "../engine/transactions.js";
import { kDateText } from "./date-text.js";
import { FILLED_MARKS } from "./vault-marks.js";

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  vault: icon('<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><rect x="9" y="10.5" width="6" height="5" rx="1"/><path d="M10.2 10.5V9a1.8 1.8 0 0 1 3.6 0v1.5"/>'),
  hourglass: icon('<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>'),
  key: icon('<circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M21 12v2"/>'), check: icon('<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><path d="m8.8 12 2.3 2.3 4.2-4.5"/>'),
  trusted: icon('<circle cx="9" cy="8" r="3.5"/><path d="M3 20c.6-3.6 3-5.5 6-5.5 1.3 0 2.5.4 3.4 1"/><path d="M17.5 13 14 14.4v2.4c0 2 1.5 3.6 3.5 4.2 2-.6 3.5-2.2 3.5-4.2v-2.4z"/>'),
  coin: icon('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'), up: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'), down: icon('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  out: icon('<path d="M4 13.5h4.5l1 2h5l1-2H20V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18zM12 12V3.5M8.5 7 12 3.5 15.5 7"/>'),
  // K's lock.shield.fill: the shield in the colour, its lock cut out
  sweep: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6 4.3 5.7v5.8c0 4.8 3.3 8.8 7.7 9.9 4.4-1.1 7.7-5.1 7.7-9.9V5.7z" style="fill:currentColor;stroke:none"/><rect x="9" y="10.6" width="6" height="4.8" rx="1" style="fill:var(--bg, #000);stroke:none"/><path d="M10.3 10.6V9.3a1.7 1.7 0 0 1 3.4 0v1.3" style="fill:none;stroke:var(--bg, #000);stroke-width:1.4"/></svg>', chevron: icon('<path d="m9 5 7 7-7 7"/>'),
  dots: icon('<path d="M5 12h.01M12 12h.01M19 12h.01"/>'), trash: icon('<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'), scan: icon('<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4M7 12h10"/>'), info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/>'),
  list: icon('<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>'), question: icon('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17v.1"/>'),
  reset: icon('<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4"/>'), back: icon('<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="m8 4.5-4.5 4.5L8 13.5"/>'), stop: icon('<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>'),
  warn: icon('<path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/>'), copy: icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>'),
  open: icon('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'), wallet: icon('<path d="M9.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-2.5a2.5 2.5 0 0 1-5 0Z"/><path d="M9 11h6M9 15h6"/>'),
  branch: icon('<path d="M12 21v-7M12 14 6 8M12 14l6-6M6 8V3.5M6 3.5 3.5 6M6 3.5 8.5 6M18 8V3.5M18 3.5 15.5 6M18 3.5 20.5 6"/>'),
  person: icon('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.7-4 3.4-6 7-6s6.3 2 7 6"/>'), circle: icon('<circle cx="12" cy="12" r="8"/>'), done: icon('<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9.6"/>'),
  sliders: icon('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
  xmark: icon('<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>'),
  // K's list.number
  numberedList: icon('<path d="M10 6.5h10M10 12h10M10 17.5h10M4.6 4.8 5.6 4.2v4.3M4.3 10.6c.3-.5.8-.8 1.3-.8.7 0 1.2.5 1.2 1.1 0 .9-1.1 1.6-2.5 2.9h2.5M4.4 15.9c.3-.4.8-.6 1.3-.6.7 0 1.1.4 1.1 1 0 .5-.5.9-1.1.9.7 0 1.2.4 1.2 1s-.5 1.1-1.3 1.1c-.5 0-1-.3-1.3-.7"/>'),
  // K's person.badge.shield.checkmark.fill and externaldrive.fill.badge.checkmark, filled; arrow.up.right; arrow.up.forward
  trustedFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="7.5" r="3.6" style="fill:currentColor;stroke:none"/><path d="M2.5 19.5c.5-4 3.2-6.3 6.5-6.3 1.4 0 2.7.4 3.7 1.1v5.2z" style="fill:currentColor;stroke:none"/><path d="M18 11.5 14 13v3.2c0 2.6 1.7 4.4 4 5.2 2.3-.8 4-2.6 4-5.2V13z" style="fill:currentColor;stroke:none"/><path d="m16.3 16.4 1.3 1.3 2.3-2.4" style="fill:none;stroke:var(--bg, #000);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round"/></svg>',
  driveCheck: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.2 8h11.6l3 5.2v3.3a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5v-3.3z" style="fill:currentColor;stroke:none"/><circle cx="7" cy="15.2" r="2.9" style="fill:currentColor;stroke:var(--bg, #000);stroke-width:1.2"/><path d="m5.7 15.2.9.9 1.7-1.8" style="fill:none;stroke:var(--bg, #000);stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round"/></svg>',
  arrowUpRight: icon('<path d="M7 17 17 7M8.5 7H17v8.5"/>'), arrowUpForward: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  check2: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  // K's wallet.pass.fill: the pass filled, its lines cut out
  walletFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2.8" width="14" height="18.4" rx="2.6" style="fill:currentColor;stroke:none"/><path d="M8.6 8.2h6.8M8.6 11.6h6.8" style="fill:none;stroke:var(--bg, #000);stroke-width:1.6;stroke-linecap:round"/></svg>',
  // K's checkmark.shield.fill
  shieldCheck: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6 4.3 5.7v5.8c0 4.8 3.3 8.8 7.7 9.9 4.4-1.1 7.7-5.1 7.7-9.9V5.7z" style="fill:currentColor;stroke:none"/><path d="m8.4 12.2 2.6 2.6 4.8-5" style="fill:none;stroke:var(--bg, #000);stroke-width:2;stroke-linecap:round;stroke-linejoin:round"/></svg>',
  // K's key.fill and exclamationmark.triangle.fill
  keyFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="4.8" style="fill:currentColor;stroke:none"/><path d="M10.6 11.6h2.8v9.2l-1.4 1.4-1.4-1.4v-1.4l1-1-1-1v-1l1-1-1-1z" style="fill:currentColor;stroke:none"/><circle cx="12" cy="6.2" r="1.4" style="fill:var(--bg, #000);stroke:none"/></svg>',
  warnFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.7a2 2 0 0 1 3.4 0l8.3 14.4a2 2 0 0 1-1.7 3H3.7a2 2 0 0 1-1.7-3z" style="fill:currentColor;stroke:none"/><path d="M12 9v5M12 17.3v.1" style="fill:none;stroke:var(--bg, #fff);stroke-width:2.2;stroke-linecap:round"/></svg>',
  pasteDoc: icon('<rect x="6" y="5" width="12" height="15" rx="2"/><path d="M9.5 5V3.8h5V5M9.5 10h5M9.5 13.5h5"/>'),
  chevronDown: icon('<path d="m6 9 6 6 6-6"/>'), chevronUp: icon('<path d="m6 15 6-6 6 6"/>'),
  octagonX: icon('<path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2z"/><path d="m9.5 9.5 5 5M14.5 9.5l-5 5"/>'),
  qr: icon('<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1"/><path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM14 18.5v2M18.5 14h2"/>'),
  unsure: icon('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17v.1"/>'),
};
// K's wallet.pass for an address of yours, arrow.triangle.branch for the temporary address between (audit 2026-12-18)
// K fills them: lock.shield.fill for the vault, person.badge.shield.checkmark.fill for the Trusted Address, wallet.pass.fill
const PARTY_ICONS = { vault: ICONS.sweep, lock: ICONS.sweep, wallet: ICONS.walletFill, hourglass: ICONS.hourglass, person: ICONS.person, trusted: ICONS.trustedFill, branch: ICONS.branch, back: ICONS.back, more: ICONS.dots };
let stylesLoaded = false;
/** The page's styles, the first time a screen opens (never in node). */
function ensureStyles() { if (!stylesLoaded) { stylesLoaded = true; import("./timed-vaults.css").catch(() => {}); } }
const day = (at) => kDateText(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dayWithYear = (at) => kDateText(at, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const shortDay = (at) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(at));
const message = (error) => String(error?.message || error || "Something went wrong. Please try again.").replace(/^(Error|RPC error|API error): /, "");

// MARK: - Words (K WaitingPeriodSetUpView, WaitingPeriodText)

/** Under the wait picked (K WaitingPeriodSetUpView.detail). */
export const waitDetail = (wait) => (wait < 3600 ? "Catch a wrong address or amount." : wait < 43_200 ? "Time to look again." : wait < 86_400 ? "Sleep on it." : wait < 259_200 ? "A good fit for savings." : wait < 604_800 ? "For Kaspa you rarely move." : "For Kaspa you plan to leave alone.");
/** Why Continue is off, or null. */
export function waitProblem(wait, vaults) {
  if (wait < VAULT_MINIMUM_WAIT) return "A wait is at least 10 minutes.";
  if (wait > VAULT_MAXIMUM_WAIT) return "A wait is at most 30 days.";
  if (vaults.some((vault) => vault.wait === wait)) return "You already have a vault with this wait.";
  return null;
}
/** Near the end of a vault's 1,000 addresses, and once it's used up (owner, 2026-12-14): one address goes with every send. */
export function chainEndNoteHtml(left, holdsKaspa) {
  const usedUp = left === 0;
  const text = usedUp
    ? (holdsKaspa ? "This vault is used up, and its last address's key is on chain. Sweep its Kaspa to your Safe Address, and make a new Timed Vault." : "This vault is used up. Make a new Timed Vault for more Kaspa.")
    : left === 1 ? "Last address left: the next send must send everything. Make a new Timed Vault soon." : `${left} addresses left: each send uses one. Make a new Timed Vault soon.`;
  return `<p class="tv-chain-end${usedUp && holdsKaspa ? " red" : ""}">${ICONS.warn}<span>${esc(text)}</span></p>`;
}
const POINTS = [
  ["hourglass", "Every withdrawal waits first, from 10 minutes to 30 days."],
  ["key", "Your 12-word Recovery Phrase can stop one, or send it right away. Keep it apart from your account's words."],
  ["check", "Someone with your phone or your words can't get your Kaspa out before you stop them."],
  ["trusted", "If you lose your Recovery Phrase, everything can go to your Trusted Address."],
  ["coin", "About 10 KAS is kept on chain as a backup, so your account's words alone restore your vaults. It comes back when you reset."],
];
const introHtml = () => `<div class="tv-intro"><span class="tv-intro-icon">${ICONS.vault}</span><h3 class="tv-intro-title">A Timed Vault for Your Kaspa</h3>
  <ul class="sk-card tv-points">${POINTS.map(([glyph, text]) => `<li>${ICONS[glyph]}<span>${esc(text)}</span></li>`).join("")}</ul></div>`;

// MARK: - The Covenants row and the banner

/** Covenants' Timed Vaults row (K MoneyRulesView): its total, and a red dot while Kaspa is on hold to send. */
export function timedVaultsCovenantRowHtml(manager) {
  if (!manager || (manager.isComingSoon() && !manager.hasKaspaUnderRules())) return "";
  const total = manager.totalSompi(), dot = manager.onHold() > 0;
  return `<button type="button" class="gift-row covenant-kind tv-covenant-row" data-covenant-row="timed-vaults"><span class="gift-row-icon tv-row-icon">${ICONS.vault}${dot ? '<i class="tv-red-dot" data-red-dot aria-hidden="true"></i>' : ""}</span><span class="gift-row-copy"><strong>Timed Vaults</strong>${total > 0n ? `<em>${esc(vaultAmount(total))}</em>` : ""}</span>${ICONS.chevron}</button>`;
}
/** On mainnet (K 7ad2f09c, owner 2026-12-20): Timed Vaults there to see, dimmed with a Testnet Only tag, opening nothing. */
export const timedVaultsTestnetOnlyRowHtml = () => `<div class="gift-row covenant-kind covenant-testnet-only" data-covenant-testnet-only="timed-vaults"><span class="gift-row-icon">${ICONS.vault}</span><span class="gift-row-copy"><strong>Timed Vaults</strong></span><span class="covenant-testnet-tag">Testnet Only</span></div>`;
/** "Kaspa Is on Hold to Send" (K VaultHoldDropBanner): "" with nothing on hold, or while Timed Vaults is up. */
export function holdBannerHtml(manager, now = Date.now()) {
  const waiting = manager?.waiting() || [];
  if (!waiting.length || manager.isListShown()) return "";
  const first = waiting[0], total = waiting.reduce((sum, hold) => sum + hold.sompi, 0n);
  const time = holdLeavesAt(first) <= now ? (holdLetsThroughBySelf(first) ? "Ready to leave the next time K is open." : holdWasStartedHere(first) ? "Its wait is over, so it can leave at any moment." : "Not started on this device")
    : `${waiting.length > 1 ? "Next one sends" : "Sends"} in ${vaultTimeLeft(holdLeavesAt(first), now)}.`;
  return `<button type="button" class="tv-hold-banner" data-vault-hold-banner><span class="tv-hold-banner-icon">${ICONS.hourglass}</span><span class="tv-hold-banner-copy"><strong>Kaspa Is on Hold to Send</strong><em>${esc(time)}</em><small>${esc(`${vaultAmount(total)} waiting to leave your Timed Vault. Tap to see it or cancel it.`)}</small></span></button>`;
}

// MARK: - The page (K WaitingPeriodsView)

function holdLine(manager, hold, now) {
  if (!holdIsKnown(hold)) return FAILURES.unknownRecipient;
  if (hold.isUnsure) return "Checking…";
  const left = vaultTimeLeft(holdLeavesAt(hold), now);
  if (!left) return holdLetsThroughBySelf(hold) ? "Its wait is over. K is sending it." : "Its wait is over, so it can leave at any moment.";
  return `Leaves in ${left}`;
}
/** K never lets through by itself what it didn't start, nor what a stop was tried on (K audit 2026-12-20 M10): Send It instead. */
function holdCardHtml(manager, hold, now) {
  const isBusy = manager.isBusy(hold.txId), done = Math.min(100, Math.max(0, ((now - hold.startedAt) / (hold.wait * 10))));
  const leading = holdIsKnown(hold) ? (!holdLetsThroughBySelf(hold) && holdLeavesAt(hold) <= now ? '<button type="button" class="tv-hold-button" data-step="send-it" data-tx="TX">Send It</button>' : '<button type="button" class="tv-hold-button" data-step="hurry" data-tx="TX">Speed Up</button>') : "";
  // someone else's coin on the hold address: no countdown and no alarm, only a way to move it (K audit 2026-12-21)
  return `<div class="sk-card tv-hold"><span class="tv-hold-top"><strong>${esc(vaultAmount(hold.sompi))}</strong>${ICONS.hourglass}</span>
    <span class="tv-hold-to">${hold.stray ? "Someone else sent this here. It isn't a withdrawal of yours, and it's yours to move." : `To <b>${esc(manager.titleOf(hold))}</b>`}</span>
    ${hold.stray ? "" : `<span class="tv-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(done)}"><i style="width:${done.toFixed(1)}%"></i></span>
    <span class="tv-hold-line">${esc(holdLine(manager, hold, now))}</span>`}
    ${holdWasStartedHere(hold) || hold.stray ? "" : `<p class="tv-hold-warn">${ICONS.warn}<span>This wasn't started on this device. If it wasn't you, cancel it now.</span></p>`}
    <span class="tv-hold-buttons">${leading.replaceAll("TX", esc(hold.txId))}<button type="button" class="tv-hold-button${hold.stray ? "" : " red"}" data-step="cancel" data-tx="${esc(hold.txId)}"${isBusy ? " disabled" : ""}>${isBusy ? '<span class="sk-spinner" aria-hidden="true"></span>' : hold.stray ? "Move It" : "Cancel"}</button></span></div>`;
}
const leftCardHtml = (hold) => `<div class="sk-card tv-left"><span class="sk-spinner" aria-hidden="true"></span><span><strong>${esc(vaultAmount(hold.sompi))}</strong><small>It left your vault. K is finding out where it went.</small></span></div>`;
function vaultCardHtml(manager, vault, deps) {
  const held = manager.balance(vault), isWaiting = manager.waiting().some((hold) => hold.vaultRaw === vault.raw), isEmpty = held === 0n && !isWaiting;
  const left = manager.addressesLeft(vault), holds = (held ?? 0n) > 0n;
  const tag = left > 0 ? '<span class="quantum-tag safe">Quantum Protected</span>' : holds ? '<span class="quantum-tag revealed">Key Revealed</span>' : '<span class="quantum-tag">Not Protected</span>';
  const button = (step, glyph, title, disabled) => `<button type="button" class="address-card-action" data-step="${step}" data-vault="${vault.raw}"${disabled ? " disabled" : ""}><span class="address-card-action-circle">${ICONS[glyph]}</span><span>${title}</span></button>`;
  const worth = held != null && deps?.worth ? deps.worth(held) : "";
  let actions;
  if (manager.isRetired(vault)) {
    actions = holds || isWaiting || manager.retiredSafe(vault) > 0n ? `<button type="button" class="ss-continue tv-trusted-button" data-step="escape" data-vault="${vault.raw}">Send to Trusted Address</button>` : "";
  } else {
    actions = `<span class="address-card-actions">${button("send", "up", "Send", !holds)}${manager.isComingSoon() ? "" : button("receive", "down", "Receive", left === 0)}${button("take-out", "out", "Take Out", !holds)}${button("sweep", "sweep", "Sweep", !holds && !isWaiting && !manager.isMissingKaspa(vault))}</span>`;
  }
  return `<div class="spending-address-row address-card tv-card" data-step="history" data-vault="${vault.raw}" role="button" tabindex="0">
    <span class="address-card-head"><strong class="address-card-name">${esc(vaultWaitTitle(vault.wait))}</strong>${isEmpty ? `<button type="button" class="tv-dots" data-tv-menu="${vault.raw}" data-action-menu-button aria-haspopup="menu" aria-label="More">${ICONS.dots}</button>` : ""}</span>
    ${tag}<span class="address-card-amount">${esc(held == null ? `-- ${KAS_UNIT}` : vaultAmount(held))}</span>${worth ? `<span class="tv-worth">${esc(worth)}</span>` : ""}
    ${left <= 10 ? chainEndNoteHtml(left, holds) : ""}${actions}
    <span class="tv-card-history">Tap to View History${ICONS.chevron}</span></div>`;
}
const backupCardHtml = (isGone) => `<div class="sk-card tv-backup-card">${ICONS.warn}<span><strong>${isGone ? "Your Vaults' Backup Is Gone" : "Not Restorable Yet"}</strong><small>${esc(isGone ? "If you reset your vaults on another phone, reset them here too. Don't put more Kaspa in them." : "Part of your vaults' backup isn't on chain, so your account's words alone wouldn't bring them all back.")}</small><button type="button" class="tv-link" data-step="${isGone ? "reset" : "repair"}">${isGone ? "Reset Timed Vaults" : "Back Up Again"}</button></span></div>`;
/** The whole page, as it is now. */
export function timedVaultsPageHtml(manager, now = Date.now(), deps = {}) {
  const vaults = manager.vaults();
  let body;
  if (!vaults.length) body = `${introHtml()}${!manager.hasSetup() && !manager.hasLooked() ? '<p class="tv-scanning"><span class="sk-spinner" aria-hidden="true"></span>Scanning…</p>' : ""}`;
  else {
    // a stranger's coin at a hold address too, to put back or send to the Safe Address (K audit 2026-12-21 M2)
    const waiting = [...manager.waiting(), ...(manager.strays?.() || [])];
    body = `${manager.isBackupGone() ? backupCardHtml(true) : ""}${manager.needsBackup() ? backupCardHtml(false) : ""}
      ${waiting.length ? `<h3 class="tv-heading">On Hold</h3>${waiting.map((hold) => holdCardHtml(manager, hold, now)).join("")}` : ""}
      ${manager.left().map(leftCardHtml).join("")}${vaults.map((vault) => vaultCardHtml(manager, vault, deps)).join("")}
      ${manager.onSafe() > 0n ? `<button type="button" class="sk-card tv-safe-row" data-step="details">${ICONS.vault}<span><strong>Safe Address</strong><small>Move from Safe Address</small></span><b>${esc(vaultAmount(manager.onSafe()))}</b>${ICONS.chevron}</button>` : ""}`;
  }
  // K's FloatingActionMenu: the sliders and "Vault Actions" (or "Scanning…") on a pill like Wallet's Transact (audit 2026-12-18)
  const actions = `<button type="button" class="tv-actions-pill" data-tv-actions data-action-menu-button aria-haspopup="menu"${scanning ? " disabled" : ""}>${ICONS.sliders}<span>${scanning ? "Scanning…" : "Vault Actions"}</span></button>`;
  return stepScreenHtml({ title: "Timed Vaults", back: "close", cancelTitle: null, className: `tv-page${vaults.length ? "" : " tv-empty"}`, body, bar: actions });
}

// MARK: - A plan's Review (K VaultActionView, VaultStepsList)

const amountText = (sompi) => esc(vaultAmount(sompi));
/** The Review's big amount on one line, smaller as it grows (K's minimumScaleFactor; audit 2026-12-18: "TKAS" wrapped). */
const bigAmountHtml = (sompi) => { const text = vaultAmount(sompi); const size = text.length <= 12 ? 40 : text.length <= 16 ? 34 : text.length <= 20 ? 28 : 24; return `<p class="tv-review-amount" style="font-size:${size}px">${esc(text)}</p>`; };
/** The lines of several transactions shown open (K VaultActionView `opened`): shut to start with, a tap on its chevron opens it. */
const openedStepGroups = new Set();
function stepsListHtml(plan, run) {
  const stateOf = (index) => run?.states?.[index] ?? "waiting";
  const lines = plan.groups.map((title, group) => ({ title, group, steps: plan.steps.map((entry, index) => (entry.group === group ? index : -1)).filter((index) => index >= 0) })).filter((line) => line.steps.length);
  return `<div class="sk-card tv-steps">${lines.map((line) => {
    const sent = line.steps.map(stateOf).filter((state) => state?.sent).map((state) => state.sent);
    const failure = line.steps.map(stateOf).find((state) => state?.failed)?.failed;
    const isUnsure = failure === SEND_OUTCOME_UNKNOWN_MESSAGE, working = line.steps.some((index) => stateOf(index) === "working");
    const mark = isUnsure ? `<i class="tv-step-mark unsure">${FILLED_MARKS.question}</i>` : failure ? `<i class="tv-step-mark failed">${FILLED_MARKS.x}</i>` : sent.length === line.steps.length ? `<i class="tv-step-mark done">${FILLED_MARKS.check}</i>` : working || sent.length ? '<span class="sk-spinner" aria-hidden="true"></span>' : `<i class="tv-step-mark">${ICONS.circle}</i>`;
    const count = line.steps.length > 1 ? `<em>${sent.length || working || failure ? `${sent.length} of ${line.steps.length}` : line.steps.length}</em>` : "";
    // several: a bar in the accent (orange once one failed) and a chevron that opens its transactions, shut to start with (K)
    const many = line.steps.length > 1, open = !many || openedStepGroups.has(line.group);
    const toggle = many && sent.length ? `<button type="button" class="tv-step-toggle" data-tv-toggle="${line.group}" aria-expanded="${open}" aria-label="${open ? "Hide" : "Show"} transactions">${open ? ICONS.chevronUp : ICONS.chevronDown}</button>` : "";
    return `<div class="tv-step">${mark}<span class="tv-step-title">${esc(line.title)}</span>${count}${toggle}
      ${many && (sent.length || working) ? `<span class="tv-step-progress${failure ? " failed" : ""}"><i style="width:${((sent.length / line.steps.length) * 100).toFixed(1)}%"></i></span>` : ""}
      ${working && run?.isSlow ? '<p class="tv-step-note">The network is busy. K is waiting for it, so keep this screen open.</p>' : ""}
      ${failure && !isUnsure ? `<p class="tv-step-note red">${esc(failure)}</p>` : ""}
      ${(open ? sent : []).map((txId) => `<button type="button" class="tv-tx" data-tv-tx="${esc(txId)}"><code>${esc(txId)}</code>${ICONS.open}</button>`).join("")}</div>`;
  }).join("")}</div>`;
}
function partyHtml(label, party, { change = false } = {}) {
  return `<div class="ss-review-row ss-review-party tv-party"><span class="tv-party-icon">${PARTY_ICONS[party.icon] || ICONS.vault}</span><span class="ss-review-party-text"><span class="ss-review-label">${esc(label)}${change ? '<button type="button" class="tv-change" data-tv-change>Change</button>' : ""}</span>${party.name ? `<strong class="ss-review-party-name">${esc(party.name)}</strong>` : ""}${party.address ? `<code class="ss-review-party-address">${esc(party.address)}</code>` : ""}${party.detail ? `<small>${esc(party.detail)}</small>` : ""}</span></div>`;
}
/** What a plan puts on chain: who pays what to whom, and every transaction (K VaultActionView.review). `run`: as it goes. */
export function reviewHtml(plan, run, { canChange = false } = {}) {
  if (!plan.steps.length) return `<div class="tv-review"><p class="tv-review-headline">${esc(plan.headline)}</p><p class="tv-review-none">Nothing is sent: no transaction is needed.</p>${plan.note ? `<p class="tv-note">${esc(plan.note)}</p>` : ""}</div>`;
  return `<div class="tv-review"><p class="tv-review-headline">${esc(plan.headline)}</p>${bigAmountHtml(plan.sompi)}
    ${plan.paidBy ? `<div class="tv-paid-by">${ICONS.vault}<span><strong>Paid by the Vault's Own Backup</strong><small>${esc(plan.paidBy)}</small><small>Nothing is taken from your addresses. See it in Timed Vault Details &gt; Vault Backup.</small></span></div>` : ""}
    <div class="sk-card ss-review-card">${partyHtml("To", plan.to)}${plan.from.map((from) => partyHtml("From", from, { change: canChange && plan.fromCanChange })).join("")}
      ${plan.through ? partyHtml("Through", { name: "A temporary address made from your account's words", address: plan.through, icon: "branch", detail: "Only your words can spend from it. Your address pays it once, and it pays each backup coin, so your address isn't tied directly to your vault." }) : ""}
      ${reviewRowHtml("Network Fee", amountText(plan.fee))}${plan.leavesYou ? reviewRowHtml("Total", `<strong>${amountText(plan.sompi + plan.fee)}</strong>`) : ""}</div>
    <h3 class="tv-heading">Transactions <em>${plan.steps.length}</em></h3>${stepsListHtml(plan, run)}
    ${plan.note ? `<p class="tv-note">${esc(plan.note)}</p>` : ""}</div>`;
}
function outcomeHtml(plan, run) {
  return `${plan.steps.length ? stepsListHtml(plan, run) : ""}${!run.isBusy && !run.allSent && !run.isUnsure ? '<p class="tv-note orange">Some transactions didn\'t go out. What didn\'t go is still where it was.</p>' : ""}${run.outcome ? `<p class="tv-note">${esc(run.outcome)}</p>` : ""}`;
}

/** One vault action: its Review, then its transactions going out (K VaultActionView). `make()` works the plan out (again after a
 *  failed try); `ready`: one already made. `onChangeFrom`: Change on the From row, until something went. `onDone(plan, allSent)`. */
export function openPlanReview(manager, deps, { make, ready = null, onChangeFrom = null, onBack = null, onDone = () => {}, onClose = () => {} }) {
  ensureStyles();
  openedStepGroups.clear();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop tv-review-backdrop";
  backdrop.innerHTML = '<section class="contact-modal send-kaspa-modal tv-review-modal" role="dialog" aria-modal="true" aria-label="Review"><div class="tv-review-body" data-tv-review-body></div></section>';
  document.body.append(backdrop);
  const card = backdrop.querySelector(".tv-review-modal"), body = backdrop.querySelector("[data-tv-review-body]");
  let plan = ready, problem = "", planning = false, run = null, tried = false, closed = false;
  const close = () => { if (closed || run?.isBusy) return; closed = true; backdrop.remove(); onClose(); };
  // "Done" when it's over, whatever went (K VaultActionView: SwipeUpLabels(done: "Done"))
  const labels = () => ({ ...SWIPE_UP_LABELS.send, release: plan && !plan.steps.length ? "Release to Confirm" : "Release to Send", done: "Done" });
  const swipe = createSwipeUpScreen(card, {
    screenTitle: "Review", barTitle: "Swipe up to Send", labels: labels(), kasUnit: KAS_UNIT,
    getPreview: () => ({ amountSompi: plan?.steps.length ? plan.sompi : null, recipient: plan?.steps.length ? plan.to.name || plan.to.address : null }),
    getFailureMessage: () => run?.error || problem || null,
    onCancel: close, onDone: () => { const done = plan; const sent = run?.allSent; closed = false; close(); onDone(done, sent); }, onAction: go,
  });
  // Back to the step before, until something has been sent (K VaultActionView onBack, audit 2026-12-18)
  const back = () => { if (closed || tried || run?.isBusy) return; closed = true; backdrop.remove(); onBack(); };
  if (onBack) swipe.setBack?.(back);
  function render() {
    if (closed) return;
    if (!plan) body.innerHTML = `<div class="tv-working">${problem ? `${ICONS.warn}<p>${esc(problem)}</p><button type="button" class="tv-link" data-tv-again>Try Again</button>${onChangeFrom && !tried ? '<button type="button" class="tv-link" data-tv-change>Change</button>' : ""}` : '<span class="sk-spinner" aria-hidden="true"></span><p>Working out the transactions…</p>'}</div>`;
    else body.innerHTML = `${reviewHtml(plan, run, { canChange: Boolean(onChangeFrom) && !tried })}${planning ? '<span class="sk-spinner" aria-hidden="true"></span>' : ""}${problem ? `<p class="tv-note red">${esc(problem)}</p><button type="button" class="tv-link" data-tv-again>Try Again</button>` : ""}`;
    swipe.setBarTitle?.(plan && !plan.steps.length ? "Swipe up to Confirm" : "Swipe up to Send");
    swipe.setLabels?.(labels());
    swipe.setEnabled(Boolean(plan) && !planning && !problem);
  }
  async function work() {
    if (planning) return;
    planning = true; problem = ""; render();
    try { plan = await make(); } catch (error) { problem = message(error); }
    planning = false; render();
  }
  async function go() {
    if (!plan || run?.isBusy) return;
    tried = true;
    swipe.setBack?.(null);
    swipe.setBusy(true);
    run = await manager.runPlan(plan, (state) => { run = state; if (swipe.sending) swipe.setOutcome?.(outcomeHtml(plan, state)); });
    if (run.succeeded) swipe.setSucceeded(outcomeHtml(plan, run));
    swipe.setBusy(false);
    // a try that failed is worked out again: what did go isn't sent twice
    if (!run.succeeded) { if (run.nothingWent) tried = false; plan = null; run = null; work(); }
  }
  body.addEventListener("click", (event) => {
    if (event.target.closest("[data-tv-again]")) work();
    else if (event.target.closest("[data-tv-change]") && onChangeFrom && !tried) { closed = true; backdrop.remove(); onChangeFrom(); }
    else { const tx = event.target.closest("[data-tv-tx]"); if (tx && !run?.isBusy) openTx(deps, tx.dataset.tvTx); }
  });
  backdrop.addEventListener("click", (event) => {
    const tx = event.target.closest("[data-tv-tx]");
    if (tx && !body.contains(tx)) { openTx(deps, tx.dataset.tvTx); return; }
    const toggle = event.target.closest("[data-tv-toggle]");
    if (!toggle) return;
    const group = Number(toggle.dataset.tvToggle);
    if (openedStepGroups.has(group)) openedStepGroups.delete(group); else openedStepGroups.add(group);
    if (body.contains(toggle)) render();
    else if (run && plan) { const html = outcomeHtml(plan, run); if (run.succeeded) swipe.setSucceeded(html); else swipe.setOutcome?.(html); }
  });
  if (plan) render(); else work();
  return { close };
}
function openTx(deps, txId) { const url = deps.explorerTxUrl?.(txId); if (url) (deps.openUrl || ((link) => window.open(link, "_blank", "noopener")))(url); }
function openAddress(deps, address) { const url = deps.explorerAddressUrl?.(address); if (url) (deps.openUrl || ((link) => window.open(link, "_blank", "noopener")))(url); }

// MARK: - The Recovery Phrase typed in (K RecoveryPhraseEntryView, VaultPhraseActionView)

/** Splits pasted or scanned words: numbers, commas and dots out. */
const pastedWords = (text) => String(text || "").toLowerCase().split(/[\s,]+/).map((word) => word.replace(/[.)]/g, "")).filter((word) => word && !/^\d+$/.test(word));
/** An action only the Recovery Phrase can sign: the phrase first, checked against the vault and never kept, then its Review.
 *  `header`: HTML above the phrase (Move from Safe Address: where it goes), with `readHeader(root)`. */
function openPhraseAction(manager, deps, { title, make, headerHtml = "", onHeader = null, onDone = () => {} }) {
  ensureStyles();
  let slots = Array(VAULT_RECOVERY_WORD_COUNT).fill(""), working = false, failure = "";
  const words = () => slots.map((word) => word.trim().toLowerCase()).filter(Boolean);
  const allValid = () => words().length === VAULT_RECOVERY_WORD_COUNT && words().every(isBip39Word);
  const paint = (root) => {
    root.querySelectorAll("[data-tv-word]").forEach((input) => { const word = input.value.trim().toLowerCase(); input.classList.toggle("invalid", Boolean(word) && !isBip39Word(word)); });
    const count = root.querySelector("[data-tv-count]");
    if (count) { count.textContent = `${words().length}/${VAULT_RECOVERY_WORD_COUNT}`; count.classList.toggle("ok", allValid()); }
    const next = root.querySelector('[data-step="go"]');
    if (next) next.disabled = !allValid() || working;
  };
  const screen = presentStep("tv-phrase", {
    label: title,
    html: () => stepScreenHtml({
      title, body: `${headerHtml}<h3 class="ss-question">Enter Your Recovery Phrase</h3>
        <div class="tv-phrase-head"><p class="tv-sub">Type the 12 words of your vault's Recovery Phrase.</p><button type="button" class="tv-pill" data-step="paste">${ICONS.pasteDoc}Paste</button>${deps.scanSeedQr ? `<button type="button" class="tv-pill" data-step="scan" aria-label="Scan SeedQR">${ICONS.qr}Scan</button>` : ""}<b class="tv-count" data-tv-count>0/12</b></div>
        <div class="tv-words tv-entry-words">${slots.map((word, i) => `<label><span>${i + 1}</span><input data-tv-word="${i}" value="${esc(word)}" aria-label="Word ${i + 1}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`).join("")}</div>
        ${failure ? `<p class="tv-note red" role="alert">${esc(failure)}</p>` : ""}`,
      continueTitle: working ? "Working…" : "Continue", continueOn: "go", canContinue: allValid() && !working,
    }),
    onPaint: (root) => { paint(root); onHeader?.(root); },
    onInput: (event) => {
      const input = event.target.closest("[data-tv-word]");
      if (!input) return;
      const typed = pastedWords(input.value);
      // a whole phrase typed or dropped into one box fills them all
      if (typed.length === VAULT_RECOVERY_WORD_COUNT) { slots = typed; screen.update(); return; }
      slots[Number(input.dataset.tvWord)] = input.value;
      paint(screen.layer);
    },
    on: {
      async paste() {
        let text = "";
        try { text = await navigator.clipboard.readText(); } catch { failure = "Nothing to paste."; screen.update(); return; }
        // the clipboard is cleared either way, as importing an account does
        try { await navigator.clipboard.writeText(""); } catch { /* not allowed */ }
        const pasted = pastedWords(text);
        if (pasted.length !== VAULT_RECOVERY_WORD_COUNT || !pasted.every(isBip39Word)) { failure = "Type the 12 words of your vault's Recovery Phrase."; screen.update(); return; }
        failure = ""; slots = pasted; screen.update();
      },
      async scan() {
        const scanned = await deps.scanSeedQr?.().catch(() => null);
        if (!scanned) return;
        // a Recovery Phrase is 12 words: a 24-word code is an account's, not this
        if (scanned.length !== VAULT_RECOVERY_WORD_COUNT) { failure = "Type the 12 words of your vault's Recovery Phrase."; screen.update(); return; }
        failure = ""; slots = [...scanned]; screen.update();
      },
      async go() {
        if (!allValid() || working) return;
        working = true; failure = ""; screen.update();
        const typed = words();
        try {
          const plan = await make(typed);
          slots = Array(VAULT_RECOVERY_WORD_COUNT).fill("");
          screen.close();
          openPlanReview(manager, deps, { make: () => make(typed), ready: plan, onDone });
        } catch (error) { failure = message(error); working = false; screen.update(); }
      },
    },
    onClosed: () => { slots = []; },
  });
  return screen;
}

// MARK: - The Timed Vaults page

let pageScreen = null;
/** Timed Vaults (K WaitingPeriodsView). */
export function openTimedVaultsScreen(host, manager, deps = {}) {
  ensureStyles();
  pageScreen?.close();
  const vaultOf = (button) => manager.vaults().find((vault) => vault.raw === Number(button.dataset.vault));
  const holdOf = (button) => [...manager.waiting(), ...(manager.strays?.() || [])].find((hold) => hold.txId === button.dataset.tx);
  const screen = presentStep("timed-vaults", {
    label: "Timed Vaults", page: true,
    html: () => timedVaultsPageHtml(manager, Date.now(), deps),
    on: {
      history: (el, event) => { if (event.target.closest("button")) return; const vault = vaultOf(el); if (vault) openHistory(manager, deps, vault); },
      // Send Kaspa's own steps, the vault as From (K WithdrawKaspaView(rule: vault)); this page's form where there's none
      send: (button) => { const vault = vaultOf(button); if (!vault) return; if (deps.openVaultSend) deps.openVaultSend(vault, { toSelf: false }); else openSend(manager, deps, vault, { toSelf: false }); },
      "take-out": (button) => { const vault = vaultOf(button); if (!vault) return; if (deps.openVaultSend) deps.openVaultSend(vault, { toSelf: true }); else openSend(manager, deps, vault, { toSelf: true }); },
      receive: (button) => { const vault = vaultOf(button); if (vault) openReceive(manager, deps, vault); },
      sweep: async (button) => {
        const vault = vaultOf(button);
        if (!vault) return;
        const answer = await askInPanel({ title: "Sweep Everything to Your Safe Address?", note: "Every withdrawal on hold is cancelled and everything in the vault goes to your Safe Address. Do this if your account's words may have leaked.", choices: [{ id: "sweep", title: "Sweep to Safe Address", icon: ICONS.sweep, destructive: true }, { id: "no", title: "Cancel", icon: ICONS.xmark, startsGroup: true }] });
        if (answer === "sweep") openPhraseAction(manager, deps, { title: "Sweep to Safe Address", make: (words) => manager.planSweep(vault, words) });
      },
      escape: (button) => { const vault = vaultOf(button); if (vault) openPlanReview(manager, deps, { make: () => manager.planEscape(vault) }); },
      hurry: (button) => { const hold = holdOf(button); if (hold) openPhraseAction(manager, deps, { title: "Speed Up", make: (words) => manager.planHurry(hold, words) }); },
      "send-it": async (button) => {
        const hold = holdOf(button);
        if (!hold) return;
        const answer = await askInPanel({ title: "Send This Now?", note: `${vaultAmount(hold.sompi)} goes to ${manager.titleOf(hold)} and can't be cancelled after that.${holdWasStartedHere(hold) ? "" : " It wasn't started on this device."}`, choices: [{ id: "send", title: "Send It", icon: ICONS.up }, { id: "no", title: "Cancel", icon: ICONS.xmark, startsGroup: true }] });
        if (answer !== "send") return;
        const problem = await manager.sendNow(hold);
        if (problem) noticeInPanel("Not Sent Yet", problem);
      },
      cancel: async (button) => {
        const hold = holdOf(button);
        if (!hold) return;
        const answer = await askInPanel({
          title: hold.stray ? "Where should this Kaspa go?" : "Cancel This Send?",
          note: hold.stray ? "" : `${vaultAmount(hold.sompi)} never reaches ${manager.titleOf(hold)}. Put it back in the vault, or, if your account's words may have leaked, send it to a Safe Address with your Recovery Phrase.`,
          // none on the last rule: there's no address after it (K audit 2026-12-21 L-Vaults)
          choices: [...(manager.canPutBack?.(hold) === false ? [] : [{ id: "back", title: "Put Back in Vault", icon: ICONS.back }]), { id: "safe", title: "Send to Safe Address", icon: ICONS.sweep, destructive: true },
            hold.stray ? { id: "keep", title: "Cancel", icon: ICONS.xmark, startsGroup: true } : { id: "keep", title: "Let It Go Ahead", icon: ICONS.hourglass, startsGroup: true }],
        });
        if (answer === "back") openPlanReview(manager, deps, { make: () => manager.planBack(hold) });
        else if (answer === "safe") openPhraseAction(manager, deps, { title: "Cancel the Send", make: (words) => manager.planCancel(hold, words) });
      },
      details: () => openDetails(manager, deps),
      repair: () => openPlanReview(manager, deps, { make: () => manager.planRepair() }),
      reset: () => openReset(manager, deps),
    },
    onClosed: () => { manager.setListShown(false); clearInterval(timer); unsubscribe(); pageScreen = null; },
  });
  pageScreen = screen;
  screen.actions = { manager, deps };
  manager.setListShown(true);
  const unsubscribe = manager.subscribe(() => screen.update());
  // after the first look, on the manager's own pace (K audit 2026-12-21 B8)
  const timer = setInterval(() => { screen.update(); if (!document.hidden && (manager.isDueOnBeat?.() ?? true)) { manager.run(); manager.safeHoldings(); } }, 30_000);
  manager.run({ look: true }).then(() => manager.safeHoldings()).then(() => screen.update());
  return { close: () => screen.close() };
}
registerActionMenu("[data-tv-actions]", {
  label: "Vault Actions", placement: "pill", width: 280,
  items: () => {
    const { manager, deps } = pageScreen?.actions || {};
    if (!manager) return [];
    const has = manager.vaults().length > 0, items = [];
    if (manager.canAdd()) items.push({ id: "add", title: has ? "Add Timed Vault" : "Create a Timed Vault", icon: ICONS.plus, action: () => openCreate(manager, deps) });
    if (!manager.hasSetup() && !manager.isComingSoon()) items.push({ id: "scan", title: "Scan for Past Vaults", icon: ICONS.reset, action: () => scanForPast(manager) });
    if (manager.hasSetup() || manager.past().length) items.push({ id: "details", title: "Timed Vault Details", icon: ICONS.info, action: () => openDetails(manager, deps) });
    if (has) items.push({ id: "addresses", title: "Vault Addresses", icon: ICONS.numberedList, action: () => openAddresses(manager, deps) });
    if (has) items.push({ id: "about", title: "How Timed Vaults Work", icon: ICONS.question, action: () => openAbout() });
    if (manager.hasSetup()) items.push({ id: "reset", title: "Reset Timed Vaults", icon: ICONS.reset, destructive: true, startsGroup: true, action: () => openReset(manager, deps) });
    return items;
  },
});
registerActionMenu("[data-tv-menu]", {
  label: "More", placement: "card",
  items: (button) => [{ id: "delete", title: "Delete for Good", icon: ICONS.trash, destructive: true, action: () => {
    const { manager, deps } = pageScreen?.actions || {}, vault = manager?.vaults().find((entry) => entry.raw === Number(button.dataset.tvMenu));
    if (vault) openPlanReview(manager, deps, { make: () => manager.planDelete(vault) });
  } }],
});
/** Scan for Past Vaults is running: the pill says "Scanning…" and waits (K isScanning). */
let scanning = false;
async function scanForPast(manager) {
  let result;
  scanning = true;
  pageScreen?.update?.();
  try { result = await manager.scanForPast(); } catch (error) { noticeInPanel("Scan for Past Vaults", message(error)); return; }
  finally { scanning = false; pageScreen?.update?.(); }
  const said = { nothing: "This account has no past vaults on the Kaspa network.", returning: "K found a vault backup that was never finished. Its Kaspa is coming back to you.", recent: "K found a vault backup that isn't finished, paid for a short while ago. If you're not making it on another phone, scan again in half an hour and its Kaspa comes back." }[result];
  if (said) noticeInPanel("Scan for Past Vaults", said);
}
function openAbout() {
  ensureStyles();
  presentStep("tv-about", { label: "Timed Vaults", html: () => stepScreenHtml({ title: "Timed Vaults", body: introHtml(), back: "close", cancelTitle: null, bar: "" }) });
}

// MARK: - Creating one (K VaultRecoverySetupView, WaitingPeriodSetUpView)

/** Create a Vault: the Recovery Phrase first, unless this account has one. */
function openCreate(manager, deps) { if (manager.hasSetup()) openSetUp(manager, deps); else openRecoverySetup(manager, deps, () => openSetUp(manager, deps)); }
/** An address cut once in the middle (K VaultPayerList: truncationMode(.middle)). */
const middleCut = (address) => { const text = String(address || ""); return text.length > 40 ? `${text.slice(0, 18)}…${text.slice(-19)}` : text; };
const payerRowsHtml = (payers, picked, enough) => payers.filter((payer) => payer.balanceSompi >= enough).map((payer) => `<button type="button" class="sk-card tv-payer${payer.index === picked ? " picked" : ""}" data-step="payer" data-index="${payer.index}" aria-pressed="${payer.index === picked}"><i>${payer.index === picked ? ICONS.done : ICONS.circle}</i><span><strong>${esc(payer.label || `Address #${payer.index + 1}`)}</strong><b>${esc(vaultAmount(payer.balanceSompi))}</b><code>${esc(middleCut(payer.address))}</code></span></button>`).join("");
/** Setting up Timed Vaults: who pays for the backup, the Trusted Address, the Recovery Phrase's 12 words once, three of them
 *  typed back, then the Review. Only Cancel closes it. */
function openRecoverySetup(manager, deps, onDone) {
  ensureStyles();
  let step = "payer", made = manager.makeRecovery(), trustedText = "", asked = [], typed = ["", "", ""], wrong = false, failure = "";
  let payers = [], loaded = false, payerIndex = null, needs = 0n, copied = false;
  if (!made) { noticeInPanel("Timed Vaults", FAILURES.signedOut); return; }
  manager.setSettingUp(true);
  const trusted = () => (trustedText.trim() ? manager.trustedCheck(trustedText) : { script: null, problem: null });
  const canPay = () => payers.some((payer) => payer.index === payerIndex && payer.balanceSompi >= needs);
  const load = async () => {
    needs = await manager.backupNeeds();
    payers = await manager.backupPayers();
    loaded = true;
    if (payerIndex == null || !payers.some((payer) => payer.index === payerIndex)) payerIndex = (payers.find((payer) => payer.balanceSompi >= needs) || payers[0])?.index ?? null;
    if (screen.open && step === "payer") screen.update();
  };
  const body = () => {
    if (step === "payer") return `<h3 class="ss-question">Back Up Your Vault</h3><p class="tv-lead">You need around 15 ${esc(KAS_UNIT)} in an address that is not your Chatting Address.</p>${loaded ? payerRowsHtml(payers, payerIndex, needs) || (deps.openManageAddresses && deps.hasManageAddresses?.() !== false ? '<button type="button" class="ss-continue" data-step="manage">Go to Manage Addresses</button>' : "") : '<span class="sk-spinner" aria-hidden="true"></span>'}`;
    if (step === "trusted") {
      const problem = trusted().problem;
      return `<h3 class="ss-question">Choose a Trusted Address</h3><p class="tv-sub">If you ever lose your Recovery Phrase, your account's words can send everything in this vault here, and nowhere else. Use an address this account's words can't reach, like your KasSigner's or another wallet's. It can't be changed later.</p>
        <textarea class="tv-address-field" data-tv-trusted rows="2" placeholder="${IS_TESTNET ? "kaspatest:…" : "kaspa:…"}" spellcheck="false" autocapitalize="off">${esc(trustedText)}</textarea>
        <span class="tv-chips"><button type="button" class="sk-recipient-pill" data-step="paste-trusted">${SEND_ICONS.paste}<span>Paste</span></button>${deps.scanAddress ? `<button type="button" class="sk-recipient-pill" data-step="scan-trusted">${SEND_ICONS.scan}<span>Scan QR</span></button>` : ""}</span>
        <p class="tv-note red" data-tv-trusted-problem${problem ? "" : " hidden"}>${esc(problem || "")}</p>`;
    }
    if (step === "words") return `<h3 class="ss-question">Write Down Your Recovery Phrase</h3><p class="tv-sub">These 12 words cancel withdrawals and sweep your vault. K doesn't keep them. Write them down and keep them apart from your account's words.</p>
      <ol class="tv-phrase">${made.words.map((word, i) => `<li><span>${i + 1}</span><b>${esc(word)}</b></li>`).join("")}</ol>
      <span class="tv-phrase-links">${IS_TESTNET ? `<button type="button" class="tv-link" data-step="copy-words">${ICONS.copy}<span>${copied ? "Copied" : "Copy"}</span></button>` : ""}<button type="button" class="tv-link" data-step="seedqr">${ICONS.qr}<span>Show SeedQR for KasSigner</span></button></span>`;
    return `<h3 class="ss-question">Check Your Recovery Phrase</h3><p class="tv-sub">Tap each box and type that word from what you wrote down, to be sure your copy is right.</p>
      <div class="tv-words tv-check-words">${asked.map((at, i) => `<label><span>${at + 1}</span><input data-tv-check="${i}" value="${esc(typed[i])}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`).join("")}</div>
      ${wrong ? '<p class="tv-note red">Those aren\'t the words. Look at what you wrote down.</p>' : ""}${failure ? `<p class="tv-note red">${esc(failure)}</p>` : ""}`;
  };
  const titles = { payer: "Backup", trusted: "Trusted Address", words: "Recovery Phrase", check: "Recovery Phrase" };
  const canContinue = () => (step === "payer" ? canPay() : step === "trusted" ? Boolean(trusted().script) && canPay() : step === "words" ? true : typed.every((word) => word.trim()));
  const screen = presentStep("tv-recovery", {
    label: "Recovery Phrase", mayClose: () => false,
    html: () => stepScreenHtml({ title: titles[step], back: step === "payer" ? null : "back", cancelTitle: "Cancel", body: body(), continueTitle: step === "words" ? "I Wrote It Down" : "Continue", canContinue: canContinue(), bar: null }).replaceAll('data-step="close"', 'data-step="cancel"'),
    onInput: (event) => {
      const field = event.target.closest("[data-tv-trusted]");
      if (field) {
        // read from the field itself: typing fast left an earlier letter's problem on screen (audit 2026-12-17)
        trustedText = field.value;
        const problem = trusted().problem, line = screen.layer.querySelector("[data-tv-trusted-problem]");
        if (line) { line.hidden = !problem; line.textContent = problem || ""; }
        const next = screen.layer.querySelector('[data-step="next"]');
        if (next) next.disabled = !canContinue();
        return;
      }
      const check = event.target.closest("[data-tv-check]");
      if (check) {
        typed[Number(check.dataset.tvCheck)] = check.value;
        const next = screen.layer.querySelector('[data-step="next"]'); if (next) next.disabled = !canContinue();
        // a whole word that no other word goes on from: on to the next box, as K's keyboard does
        const word = check.value.trim().toLowerCase();
        if (isBip39Word(word) && bip39Matches(word, 2).length === 1) screen.layer.querySelector(`[data-tv-check="${Number(check.dataset.tvCheck) + 1}"]`)?.focus();
      }
    },
    // the first empty box has the cursor, as K's check opens
    onPaint: (root) => { if (step === "check") [...root.querySelectorAll("[data-tv-check]")].find((field) => !field.value)?.focus(); },
    on: {
      cancel: () => close(), payer: (button) => { payerIndex = Number(button.dataset.index); screen.update(); },
      manage: () => { close(); deps.openManageAddresses?.(); },
      back: () => { step = step === "check" ? "words" : step === "words" ? "trusted" : "payer"; wrong = false; screen.update(); },
      async "paste-trusted"() { try { trustedText = String(await navigator.clipboard.readText()).trim(); } catch { /* nothing */ } screen.update(); },
      async "scan-trusted"() { const scanned = await deps.scanAddress?.().catch(() => null); if (scanned) { trustedText = String(scanned).trim().split("?")[0]; screen.update(); } },
      async "copy-words"() {
        // testnet only (owner, 2026-12-17), to try vaults without writing words down. Off the clipboard again after a minute, unless
        // something else was copied since (K audit 2026-12-20)
        const text = made.words.map((word, i) => `${i + 1}. ${word}`).join("\n");
        try { await navigator.clipboard.writeText(text); copied = true; screen.update(); setTimeout(() => { copied = false; if (screen.open) screen.update(); }, 2000); } catch { return; /* not allowed */ }
        setTimeout(async () => {
          let there = null;
          try { there = await navigator.clipboard.readText(); } catch { /* it won't say: cleared all the same */ }
          if (there === null || there === text) { try { await navigator.clipboard.writeText(""); } catch { /* not allowed */ } }
        }, 60_000);
      },
      async seedqr() { const { openSeedQrScreen } = await import("./seedqr-screen.js"); openSeedQrScreen({ words: made.words, warning: "This code is your vault's Recovery Phrase. Anyone who scans it can sweep your vault and take it. Show it only to your KasSigner." }); },
      next: () => {
        if (step === "payer") step = "trusted";
        else if (step === "trusted") step = "words";
        else if (step === "words") { asked = [...Array(VAULT_RECOVERY_WORD_COUNT).keys()].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b); typed = ["", "", ""]; wrong = false; step = "check"; } else {
          const right = asked.every((at, i) => made.words[at] === typed[i].trim().toLowerCase());
          if (!right) { wrong = true; screen.update(); return; }
          const script = trusted().script;
          // an address that won't do any more: picked again
          if (!script) { step = "trusted"; screen.update(); return; }
          const keys = { ...made.keys, trusted: script }, payer = payerIndex;
          // kept under its Review, for Back
          screen.el.hidden = true;
          openPlanReview(manager, deps, {
            make: () => manager.planBackup(keys, payer),
            onBack: () => { screen.el.hidden = false; },
            onChangeFrom: () => { close(); openRecoverySetup(manager, deps, onDone); },
            onDone: (_, allSent) => { manager.setSettingUp(false); if (allSent) setTimeout(onDone, 300); },
            onClose: () => close(),
          });
          return;
        }
        screen.update();
      },
    },
  });
  function close() { manager.setSettingUp(false); made = null; screen.mayClose = () => true; screen.close(); clearInterval(poll); }
  // the balances, again every 30 s while it's up, so Kaspa sent to one shows (K audit 2026-12-20: every 10 s before)
  const poll = setInterval(() => { if (!screen.open) { clearInterval(poll); return; } if (step === "payer" && !document.hidden) load(); }, 30_000);
  load();
}
const WHEEL = { days: [0, 30], hours: [0, 23], minutes: [0, 59] };
/** How long every withdrawal should wait (a day to start with: owner, 2026-12-14), then who pays its backup coin, its Review, and
 *  Receive. Only Cancel closes it until the vault is made. */
function openSetUp(manager, deps) {
  ensureStyles();
  let wait = { days: 1, hours: 0, minutes: 0 }, step = "wait", payers = [], loaded = false, payerIndex = null;
  const picked = () => wait.days * 86_400 + wait.hours * 3600 + wait.minutes * 60;
  const unit = { days: (n) => `${n} ${n === 1 ? "day" : "days"}`, hours: (n) => `${n} hr`, minutes: (n) => `${n} min` };
  const wheel = (name) => `<label class="tv-wheel"><select data-tv-wheel="${name}" aria-label="${name}">${Array.from({ length: WHEEL[name][1] + 1 }, (_, n) => `<option value="${n}"${n === wait[name] ? " selected" : ""}>${unit[name](n)}</option>`).join("")}</select></label>`;
  const canPay = () => payers.some((payer) => payer.index === payerIndex && payer.balanceSompi >= VAULT_MARKER_PAYER_SOMPI);
  const body = () => {
    if (step === "wait") {
      const problem = waitProblem(picked(), manager.vaults());
      return `<h3 class="ss-question">How long should every withdrawal wait?</h3><div class="sk-card tv-wheels">${wheel("days")}${wheel("hours")}${wheel("minutes")}</div>
        <div class="sk-card tv-wait-said"><strong data-tv-heading>${esc(picked() > 0 ? vaultWaitHeading(picked()) : "–")}</strong><small data-tv-detail class="${problem ? "red" : ""}">${esc(problem || waitDetail(picked()))}</small></div>`;
    }
    return `<h3 class="ss-question">Which address pays for this vault's backup?</h3><p class="tv-sub">This small coin stays on chain so your account's words can always find this vault. It comes back when you delete the vault.</p>
      ${loaded ? payerRowsHtml(payers, payerIndex, VAULT_MARKER_PAYER_SOMPI) || `<p class="tv-lead">You need around 1 ${esc(KAS_UNIT)} in an address that is not your Chatting Address.</p>${deps.openManageAddresses && deps.hasManageAddresses?.() !== false ? '<button type="button" class="ss-continue" data-step="manage">Go to Manage Addresses</button>' : ""}` : '<span class="sk-spinner" aria-hidden="true"></span>'}`;
  };
  const screen = presentStep("tv-set-up", {
    label: "Timed Vault", mayClose: () => false,
    // the wait is K's one vault step with Cancel beside Continue (SendStepScreen); the rest have it at the top
    html: () => stepScreenHtml({ cancelOnTop: step !== "wait", title: step === "wait" ? "Timed Vault" : "Backup", back: step === "wait" ? null : "back", body: body(), continueTitle: step === "wait" ? "Continue" : "Review", canContinue: step === "wait" ? !waitProblem(picked(), manager.vaults()) : canPay() }).replaceAll('data-step="close"', 'data-step="cancel"'),
    onInput: () => {},
    on: {
      cancel: () => close(), back: () => { step = "wait"; screen.update(); }, payer: (button) => { payerIndex = Number(button.dataset.index); screen.update(); },
      manage: () => { close(); deps.openManageAddresses?.(); },
      next: () => {
        if (step === "wait") { step = "payer"; screen.update(); load(); return; }
        const chosen = picked(), payer = payerIndex;
        screen.el.hidden = true;
        openPlanReview(manager, deps, {
          make: () => manager.planCreate(chosen, payer),
          onBack: () => { screen.el.hidden = false; },
          onChangeFrom: () => { close(); openSetUp(manager, deps); },
          onDone: (plan, allSent) => { if (allSent && plan?.made) openReceive(manager, deps, plan.made); },
          onClose: () => close(),
        });
      },
    },
  });
  screen.el.addEventListener("change", (event) => {
    const select = event.target.closest("[data-tv-wheel]");
    if (!select) return;
    wait[select.dataset.tvWheel] = Number(select.value);
    screen.update();
  });
  const load = async () => {
    payers = await manager.backupPayers();
    loaded = true;
    if (screen.open) screen.update();
  };
  const poll = setInterval(() => { if (!screen.open) { clearInterval(poll); return; } if (step === "payer" && !document.hidden) load(); }, 30_000);
  function close() { screen.mayClose = () => true; screen.close(); clearInterval(poll); }
}

// MARK: - Receive (K WaitingPeriodReceiveView)

const DEPOSIT_SAID = {
  unreachable: "Couldn't reach the network. Try again in a moment.", usedUp: "This vault is used up. Make a new Timed Vault for more Kaspa.",
  backingUp: "This vault's backup is still on its way to the network. Receive opens by itself once it's there.",
  notBackedUp: "Part of your vaults' backup isn't on chain, so your account's words alone wouldn't bring them all back.", signedOut: FAILURES.signedOut,
};
function openReceive(manager, deps, vault) {
  ensureStyles();
  let deposit = null;
  const screen = presentStep("tv-receive", {
    label: "Receive Kaspa",
    html: () => {
      if (!deposit) return stepScreenHtml({ title: "Receive Kaspa", back: "close", cancelTitle: null, bar: "", body: '<span class="sk-spinner" aria-hidden="true"></span>' });
      if (deposit.kind !== "address") return stepScreenHtml({ title: "Timed Vault", back: "close", cancelTitle: null, bar: "", body: `<h3 class="ss-question">${esc(DEPOSIT_SAID[deposit.kind])}</h3>` });
      const held = manager.balance(vault);
      // K's AddressReceiveView: Done at the top right, the vault's name and balance, a white QR, the address in full and
      // "Tap anywhere to copy", then the notes with their icons; Add Kaspa at the bottom (audit 2026-12-18)
      const noteIcon = { allowed: FILLED_MARKS.check, info: FILLED_MARKS.info, warning: FILLED_MARKS.octagonX };
      const note = (kind, text) => `<span class="receive-note" data-kind="${kind}"><span class="receive-note-icon">${noteIcon[kind]}</span><span>${esc(text)}</span></span>`;
      return stepScreenHtml({
        title: "Receive Kaspa", back: null, cancelTitle: null, headRight: '<button type="button" class="ss-cancel" data-step="close">Done</button>',
        bar: deps.openDeposit ? `<button type="button" class="ss-continue tv-add-kaspa" data-step="add">${ICONS.plus}<span>Add Kaspa</span></button>` : "",
        body: `<div class="tv-receive" data-step="copy" role="button" tabindex="0" aria-label="Copy the address"><strong>${esc(vaultWaitTitle(vault.wait))}</strong>${held != null ? `<em>${esc(vaultAmount(held))}</em>` : ""}<div class="tv-qr-frame"><canvas class="tv-qr" width="512" height="512" data-tv-qr></canvas></div><code>${esc(deposit.address)}</code><p class="tv-tap-hint">Tap anywhere to copy</p></div>
          <div class="receive-notes tv-receive-notes">${note("allowed", "Only Kaspa can be sent here.")}${note("info", "What arrives here can only leave after this vault's wait. That goes for you too.")}${note("warning", "This address changes after every withdrawal. Don't use it once you've deleted this vault.")}</div>`,
      });
    },
    onPaint: async (root) => {
      const canvas = root.querySelector("[data-tv-qr]");
      if (canvas && deposit?.address) { const { drawKaspaQr, makeQrPayload } = await import("../engine/qr.js"); drawKaspaQr(canvas, makeQrPayload(deposit.address), { dark: "#000000", light: "#ffffff" }).catch(() => {}); }
    },
    on: {
      copy: async () => { try { await (deps.copy ? deps.copy(deposit.address) : navigator.clipboard.writeText(deposit.address)); deps.toast?.("Copied"); } catch { /* not allowed */ } },
      // the address of this moment, not the one the sheet opened on: another device may have moved the vault on meanwhile
      add: async () => {
        await manager.refresh().catch(() => {});
        if (resolving) await resolving; else if (moved()) await resolve();
        if (screen.open && deposit?.kind === "address") deps.openDeposit?.({ address: deposit.address, name: vaultWaitTitle(vault.wait), vault });
      },
    },
    onClosed: () => { clearInterval(timer); unsubscribe(); },
  });
  // the vault moved on to its next address (a withdrawal here or on another device): the old one is never shown to pay into
  const moved = () => deposit?.kind === "address" && Boolean(manager.knownAddress(vault)) && manager.knownAddress(vault) !== deposit.address;
  let resolving = null;
  function resolve() {
    resolving ??= (async () => {
      deposit = null;
      screen.update();
      // for as long as this is up: its backup may take a moment to land, the network may be back in one (K audit 2026-12-31-2)
      const mayCome = () => !deposit || ["backingUp", "unreachable", "notBackedUp"].includes(deposit.kind);
      while (screen.open && mayCome()) {
        deposit = await manager.depositAddress(vault);
        screen.update();
        if (mayCome()) do await new Promise((done) => setTimeout(done, 3000)); while (document.hidden && screen.open);
      }
    })().finally(() => { resolving = null; });
    return resolving;
  }
  const unsubscribe = manager.subscribe(() => { if (screen.open && !resolving && moved()) resolve(); });
  // what arrives shows while it's up, and where it goes now
  const timer = setInterval(() => {
    if (deposit?.kind !== "address" || document.hidden || resolving) return;
    manager.refresh().then(() => { if (moved()) resolve(); else screen.update(); });
  }, 8_000);
  resolve();
}

// MARK: - Send and Take Out (K WithdrawKaspaView with a rule)

/** A withdrawal: to anyone (Send) or to a fresh quantum-resistant address of this account (Take Out, never the Chatting
 *  Address). Its Review, then a swipe puts it on hold. */
function openSend(manager, deps, vault, { toSelf }) {
  ensureStyles();
  let to = "", name = null, amountText = "", quote = null, problem = "", busy = false, maxing = false, ready = !toSelf;
  const amount = () => { const text = amountText.trim().replace(",", "."); if (!/^\d*(\.\d{0,8})?$/.test(text) || !text || text === ".") return null; const [whole, part = ""] = text.split("."); return BigInt(whole || "0") * 100_000_000n + BigInt((part + "00000000").slice(0, 8)); };
  const screen = presentStep("tv-send", {
    label: toSelf ? "Take Out" : "Send",
    html: () => stepScreenHtml({
      title: toSelf ? "Take Out" : "Send Kaspa", back: "close", cancelTitle: null, continueTitle: busy ? "Working…" : "Review", canContinue: ready && !busy && Boolean(to.trim()) && amount() != null,
      body: !ready ? (problem ? `<h3 class="ss-question">${esc(problem)}</h3>` : '<span class="sk-spinner" aria-hidden="true"></span>') : `<p class="tv-sub">From <b>${esc(vaultWaitTitle(vault.wait))}</b> · ${esc(vaultAmount(manager.balance(vault) ?? 0n))}</p>
        <label class="tv-field"><span>To</span>${toSelf ? `<strong>${esc(name)}</strong><code>${esc(to)}</code>` : `<textarea class="tv-address-field" data-tv-to rows="2" spellcheck="false" autocapitalize="off" placeholder="${IS_TESTNET ? "kaspatest:…" : "kaspa:…"}">${esc(to)}</textarea>`}</label>
        <label class="tv-field"><span>Amount</span><span class="tv-amount"><input data-tv-amount inputmode="decimal" value="${esc(amountText)}" placeholder="0"><b>${esc(KAS_UNIT)}</b><button type="button" class="tv-chip" data-step="max"${maxing ? " disabled" : ""}>Max</button></span></label>
        <p class="tv-note red" data-tv-problem${problem ? "" : " hidden"}>${esc(problem)}</p>`,
    }),
    onInput: (event) => {
      if (event.target.closest("[data-tv-to]")) to = event.target.value.trim().split("?")[0];
      if (event.target.closest("[data-tv-amount]")) amountText = event.target.value;
      problem = to ? manager.refusal(to, { vault }) || "" : "";
      const line = screen.layer.querySelector("[data-tv-problem]");
      if (line) { line.hidden = !problem; line.textContent = problem; }
      const next = screen.layer.querySelector('[data-step="next"]');
      if (next) next.disabled = !to || amount() == null || Boolean(problem);
    },
    on: {
      async max() {
        if (!to) return;
        maxing = true; screen.update();
        try { const most = await manager.quote(vault, { amount: null, to }); amountText = (Number(most.amount) / 1e8).toFixed(8).replace(/\.?0+$/, ""); problem = ""; } catch (error) { problem = message(error); }
        maxing = false; screen.update();
      },
      async next() {
        const sompi = amount();
        if (!to || sompi == null) return;
        busy = true; problem = ""; screen.update();
        try { quote = await manager.quote(vault, { amount: sompi, to }); } catch (error) { problem = message(error); busy = false; screen.update(); return; }
        busy = false; screen.update();
        openSendReview(manager, deps, vault, { to, name, quote, onSent: () => screen.close() });
      },
    },
  });
  if (toSelf) {
    manager.freshTakeOutAddress().then((address) => {
      if (!address) { problem = "Couldn't reach the network. Try again in a moment."; screen.update(); return; }
      to = address; name = "Fresh Quantum-Resistant Address"; ready = true; screen.update();
    });
  }
}
function openSendReview(manager, deps, vault, { to, name, quote, onSent }) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop tv-review-backdrop";
  backdrop.innerHTML = '<section class="contact-modal send-kaspa-modal tv-review-modal" role="dialog" aria-modal="true" aria-label="Review"><div class="tv-review-body" data-tv-review-body></div></section>';
  document.body.append(backdrop);
  const card = backdrop.querySelector(".tv-review-modal"), body = backdrop.querySelector("[data-tv-review-body]");
  let error = "";
  const close = () => backdrop.remove();
  const swipe = createSwipeUpScreen(card, {
    screenTitle: "Review", barTitle: "Swipe up to Send", labels: SWIPE_UP_LABELS.hold, kasUnit: KAS_UNIT,
    getPreview: () => ({ amountSompi: quote.amount, recipient: name || to }), getFailureMessage: () => error || null,
    onCancel: close, onDone: () => { close(); onSent?.(); },
    async onAction() {
      swipe.setBusy(true);
      try {
        const hold = await manager.start(vault, { amount: quote.amount, to, name, expectedFee: quote.fee, feeRate: quote.feeRate });
        if (name) manager.usedTakeOutAddress(to);
        swipe.setSucceeded(`<div class="tv-outcome"><strong>Leaves ${esc(day(holdLeavesAt(hold)))}</strong><p>Changed your mind? Cancel it in Covenants &gt; Timed Vaults before then. K sends it on when it's open after that.</p></div>`);
      } catch (failure) { error = message(failure); }
      swipe.setBusy(false);
    },
  });
  body.innerHTML = `<div class="tv-review">${bigAmountHtml(quote.amount)}<div class="sk-card ss-review-card">${reviewPartyHtml({ label: "To", address: to, name: name || deps.labelOf?.(to) || null })}${reviewRowHtml("From", `<strong>${esc(vaultWaitTitle(vault.wait))}</strong>`)}${reviewRowHtml("Network Fee", amountText(quote.fee))}${reviewRowHtml("Total", `<strong>${amountText(quote.amount + quote.fee)}</strong>`)}</div>
    <p class="tv-note">${esc(`It waits for ${vaultWaitLength(vault.wait)} first. Until it leaves you can cancel it in Covenants > Timed Vaults.`)}</p></div>`;
  swipe.setEnabled(true);
}

// MARK: - A vault's History (K VaultHistoryView)

const MOVE_TITLES = { received: "Received", started: "Withdrawal Started", sent: "Sent", cancelled: "Withdrawal Cancelled", swept: "Swept", escaped: "Sent", moved: "Moved", back: "Put Back in Vault" };
function movePlace(move, deps) {
  if (move.kind === "received") return "";
  if (move.kind === "started" || move.kind === "sent") return move.to ? `To ${deps.labelOf?.(move.to) || `${move.to.slice(0, 12)}...${move.to.slice(-6)}`}` : "";
  if (move.kind === "cancelled" || move.kind === "swept") return "To Safe Address";
  if (move.kind === "escaped") return "To Trusted Address";
  // straight to the address the vault is on now, which may be several on
  if (move.kind === "back") return "To the vault's current address";
  return "To the vault's next address";
}
function openHistory(manager, deps, vault) {
  ensureStyles();
  let moves = manager.knownHistory(vault) || [], incomplete = false, loading = true;
  // K VaultHistoryView's row: its filled symbol, title, where it went, the txid cut in the middle, the day with its year;
  // the amount with the fee under it and the explorer mark (audit 2026-12-18)
  const row = (move) => {
    const isIn = move.kind === "received", stays = ["started", "moved", "back"].includes(move.kind), tone = isIn ? "in" : move.kind === "started" ? "hold" : stays ? "stays" : "out";
    const at = Number(move.tx.block_time), txId = String(move.tx.transaction_id || ""), fee = deps.feeText?.(move.tx) || "";
    const mark = isIn ? FILLED_MARKS.down : move.kind === "started" ? FILLED_MARKS.hourglass : stays ? FILLED_MARKS.swap : FILLED_MARKS.up;
    return `<button type="button" class="tv-move ${tone}" data-step="tx" data-tx="${esc(txId)}"><i class="tv-move-icon">${mark}</i><span><strong>${esc(MOVE_TITLES[move.kind])}</strong>${movePlace(move, deps) ? `<em>${esc(movePlace(move, deps))}</em>` : ""}<code class="tv-move-tx"><span class="sk-mid-head">${esc(txId.slice(0, -10))}</span><span class="sk-mid-tail">${esc(txId.slice(-10))}</span></code>${at > 0 ? `<small>${esc(dayWithYear(at))}</small>` : ""}</span><span class="tv-move-amount"><b>${stays ? "" : isIn ? "+" : "-"}${esc(vaultAmount(move.sompi))}</b>${fee ? `<small>${esc(fee)}</small>` : ""}${ICONS.open}</span></button>`;
  };

  const screen = presentStep("tv-history", {
    label: "History",
    html: () => {
      const address = manager.knownAddress(vault);
      // in a card, as K's List (.insetGrouped), its spinner on top while a read runs
      const spinner = '<span class="tv-moves-loading"><span class="sk-spinner" aria-hidden="true"></span></span>';
      const list = loading && !moves.length ? `<div class="sk-card tv-moves">${spinner}</div>`
        : !moves.length && incomplete ? '<p class="tv-sub">Could not load transactions.</p><button type="button" class="tv-link" data-step="again">Try Again</button>'
          : !moves.length ? '<p class="tv-sub">No transactions yet.</p>' : `<div class="sk-card tv-moves">${loading ? spinner : incomplete ? '<p class="tv-note orange">Some transactions could not be loaded. Pull to refresh to try again.</p>' : ""}${moves.map(row).join("")}</div>`;
      return stepScreenHtml({ title: "History", back: "close", cancelTitle: null, bar: "", body: `<div class="address-balance-card vault-balance-card"><p class="address-balance-card-label">${esc(vaultWaitTitle(vault.wait))}</p>${address ? `<code class="address-balance-card-address">${esc(address)}</code>` : ""}<p class="address-balance-card-amount">${esc(vaultAmount(manager.balance(vault) ?? 0n))}</p></div>${list}` });
    },
    on: { tx: (button) => openTx(deps, button.dataset.tx), again: () => load() },
  });
  async function load() {
    loading = true; screen.update();
    const read = await manager.history(vault);
    // a read that failed with nothing keeps what's shown
    if (read.complete || read.moves.length) moves = read.moves;
    incomplete = !read.complete; loading = false;
    await manager.currentAddress(vault);
    screen.update();
  }
  load();
}

// MARK: - Timed Vault Details (K VaultDetailsView), Vault Backup, Vault Addresses

function openDetails(manager, deps) {
  ensureStyles();
  let onSafe = null;
  const pastRow = (hold) => {
    const outcome = holdOutcome(hold);
    const said = outcome === "sent" ? `Sent to ${manager.titleOf(hold)}` : outcome === "escaped" ? "Sent to your Trusted Address." : outcome === "back" ? "Put back in your vault." : "Cancelled. Now in your Safe Address.";
    // K pastRowContent: a grey circle with what became of it (sent ✓, to the Trusted Address ↑, back ↶, cancelled: the shield)
    const symbol = outcome === "sent" ? ICONS.check2 : outcome === "escaped" ? ICONS.arrowUpForward : outcome === "back" ? ICONS.back : ICONS.sweep;
    return `<button type="button" class="sk-card tv-past" data-step="tx" data-tx="${esc(hold.endTxId || hold.txId)}"><i class="tv-past-icon">${symbol}</i><span><strong>${esc(vaultAmount(hold.sompi))}</strong><small>${esc(said)}</small></span><em>${esc(shortDay(hold.endedAt ?? hold.pendingAt ?? hold.startedAt))}</em>${ICONS.chevron}</button>`;
  };
  const screen = presentStep("tv-details", {
    label: "Timed Vault Details",
    html: () => {
      const trusted = manager.trustedAddress(), past = manager.past();
      const safe = manager.hasSetup() ? `<div class="sk-card tv-detail-card"><span class="tv-detail-head">${ICONS.sweep}<strong>Safe Address</strong><b>${onSafe ? esc(vaultAmount(onSafe.reduce((sum, entry) => sum + entry.sompi, 0n))) : "--"}</b></span>
        ${(onSafe || []).map((entry) => `<span class="tv-detail-address"><code>${esc(entry.address)}</code><button type="button" class="tv-icon-button" data-step="copy" data-address="${esc(entry.address)}" aria-label="Copy Address">${ICONS.copy}</button></span>`).join("")}
        <p class="tv-sub">Every cancel or sweep goes to a new Safe Address from your Recovery Phrase. Only that phrase can move Kaspa from there, or your account's words to your Trusted Address.</p>
        <button type="button" class="tv-link" data-step="move-safe"${onSafe && !onSafe.length ? " disabled" : ""}>${ICONS.arrowUpRight}Move from Safe Address</button></div>` : "";
      const trustedCard = trusted ? `<div class="sk-card tv-detail-card"><span class="tv-detail-head">${ICONS.trustedFill}<strong>Trusted Address</strong><button type="button" class="tv-icon-button" data-step="copy" data-address="${esc(trusted)}" aria-label="Copy Address">${ICONS.copy}</button></span><code>${esc(trusted)}</code>
        <p class="tv-sub">If your Recovery Phrase is lost, your account's words can send everything in your vaults here at once, and nowhere else.</p><button type="button" class="tv-link orange" data-step="lost">${ICONS.warn}I Lost My Recovery Phrase</button></div>` : "";
      const backup = manager.hasSetup() || manager.vaults().length ? `<button type="button" class="sk-card tv-link-row" data-step="backup">${ICONS.driveCheck}<span><strong>Vault Backup</strong><small>Your Kaspa kept on chain so your words restore your vaults, and its addresses.</small></span>${ICONS.chevron}</button>` : "";
      return stepScreenHtml({
        title: "Timed Vault Details", back: "close", cancelTitle: null, bar: "",
        body: `${safe}${trustedCard}${manager.isBackupGone() ? backupCardHtml(true) : ""}${manager.needsBackup() ? backupCardHtml(false) : ""}${backup}<h3 class="tv-heading">History</h3>${past.length ? past.map(pastRow).join("") : '<p class="tv-sub">No history yet.</p>'}`,
      });
    },
    on: {
      tx: (button) => openTx(deps, button.dataset.tx),
      copy: async (button) => { try { await (deps.copy ? deps.copy(button.dataset.address) : navigator.clipboard.writeText(button.dataset.address)); deps.toast?.("Copied"); } catch { /* not allowed */ } },
      "move-safe": () => openMoveFromSafe(manager, deps),
      // I Lost My Recovery Phrase: everything to the Trusted Address, then the reset, only once nothing is left behind
      lost: () => openPlanReview(manager, deps, { make: () => manager.planEscape(null), onDone: (_, allSent) => { if (allSent) setTimeout(() => openReset(manager, deps), 400); } }),
      repair: () => openPlanReview(manager, deps, { make: () => manager.planRepair() }),
      reset: () => openReset(manager, deps), backup: () => openBackup(manager, deps),
    },
    onClosed: () => { clearInterval(timer); unsubscribe(); },
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  const read = async () => { const found = await manager.safeHoldings(); if (found) { onSafe = found; screen.update(); } };
  const timer = setInterval(() => { if (!document.hidden) read(); }, 30_000);
  manager.checkBackup().then(() => screen.update());
  read();
}
function openBackup(manager, deps) {
  ensureStyles();
  let entries = null, failed = false;
  const screen = presentStep("tv-backup", {
    label: "Vault Backup",
    html: () => stepScreenHtml({
      title: "Vault Backup", back: "close", cancelTitle: null, bar: "",
      body: entries ? `<div class="sk-card tv-detail-card"><small>Kept on Chain</small><b class="tv-big">${esc(vaultAmount(entries.reduce((sum, entry) => sum + entry.sompi, 0n)))}</b><p class="tv-sub">This is your Kaspa, paid when you made your vaults. It lets your account's words alone restore them on any phone. A vault's coin comes back when you delete that vault, and the rest when you reset.</p></div>
        ${entries.length ? entries.map((entry) => `<div class="sk-card tv-detail-card"><span class="tv-detail-head">${entry.vault ? ICONS.vault : ICONS.key}<strong>${esc(entry.vault ? vaultWaitTitle(entry.vault.wait) : "Recovery Phrase and Trusted Address")}</strong><b>${esc(vaultAmount(entry.sompi))}</b></span>${entry.vault ? "" : '<small>Only their public part, scrambled with your account\'s words.</small>'}
          ${entry.coins.length > 1 ? `<details><summary>${entry.coins.length} addresses</summary>${entry.coins.map((coin) => `<button type="button" class="tv-tx" data-step="address" data-address="${esc(coin.address)}"><code>${esc(coin.address)}</code><em>${esc(vaultAmount(coin.sompi))}</em>${ICONS.open}</button>`).join("")}</details>` : entry.coins.map((coin) => `<button type="button" class="tv-tx" data-step="address" data-address="${esc(coin.address)}"><code>${esc(coin.address)}</code>${ICONS.open}</button>`).join("")}</div>`).join("") : '<p class="tv-sub">No vault backup yet.</p>'}`
        : failed ? `<p class="tv-sub">${esc(FAILURES.noNode)}</p><button type="button" class="tv-link" data-step="again">Try Again</button>` : '<span class="sk-spinner" aria-hidden="true"></span>',
    }),
    on: { address: (button) => openAddress(deps, button.dataset.address), again: () => load() },
  });
  async function load() { failed = false; screen.update(); const found = await manager.backupEntries(); if (found) entries = found; else failed = !entries; screen.update(); }
  load();
}
const STATE_NAMES = { used: "Used", current: "Current", unused: "Unused", onHold: "On Hold", safe: "Safe Address" };
function openAddresses(manager, deps, only = null) {
  ensureStyles();
  const vaults = manager.vaults();
  if (!only && vaults.length > 1) {
    presentStep("tv-addresses-pick", {
      label: "Vault Addresses",
      html: () => stepScreenHtml({ title: "Vault Addresses", back: "close", cancelTitle: null, bar: "", body: vaults.map((vault) => `<button type="button" class="sk-card tv-link-row" data-step="pick" data-vault="${vault.raw}"><span><strong>${esc(vaultWaitTitle(vault.wait))}</strong></span>${ICONS.chevron}</button>`).join("") }),
      on: { pick: (button) => openAddresses(manager, deps, vaults.find((vault) => vault.raw === Number(button.dataset.vault))) },
    });
    return;
  }
  const vault = only || vaults[0];
  if (!vault) return;
  let lines = [], extra = [], held = null, problem = "", checking = true;
  const row = (line) => `<button type="button" class="tv-address-line" data-step="address" data-address="${esc(line.address)}"><span><strong>${esc(line.title)}</strong>${line.state ? `<em class="${line.state}">${esc(STATE_NAMES[line.state])}</em>` : ""}${held?.has(line.address) ? `<b>${esc(vaultAmount(held.get(line.address)))}</b>` : ""}</span><code>${esc(line.address)}</code></button>`;
  const screen = presentStep("tv-addresses", {
    label: "Vault Addresses",
    html: () => {
      const holding = [...extra, ...lines].filter((line) => held?.has(line.address));
      const top = checking ? '<p class="tv-sub"><span class="sk-spinner" aria-hidden="true"></span>Checking…</p>' : problem ? `<p class="tv-note red">${esc(problem)}</p><button type="button" class="tv-link" data-step="again">Try Again</button>` : `<b class="tv-big">${esc(vaultAmount(holding.reduce((sum, line) => sum + (held?.get(line.address) || 0n), 0n)))}</b>`;
      return stepScreenHtml({
        title: vaultWaitTitle(vault.wait), back: "close", cancelTitle: null, bar: "",
        body: `<div class="sk-card tv-detail-card">${top}<p class="tv-sub">All 1,000 addresses this vault can use. Opening this page checks them all, and any Kaspa found is part of your vault again. To add Kaspa, always use Receive.</p></div>
          ${holding.length ? `<h3 class="tv-heading">Holding Kaspa</h3>${holding.map(row).join("")}` : ""}<h3 class="tv-heading">All Addresses</h3>${lines.map(row).join("")}`,
      });
    },
    on: { address: (button) => openAddress(deps, button.dataset.address), again: () => check() },
  });
  async function check() {
    checking = true; screen.update();
    try { const found = await manager.addressBalances(vault); problem = ""; held = found.at; extra = found.lines; lines = await manager.addressLines(vault); } catch (error) { problem = message(error); }
    checking = false; screen.update();
  }
  manager.addressLines(vault).then((found) => { lines = found; screen.update(); check(); });
}

// MARK: - Move from Safe Address (K SafeAddressMoveView)

function openMoveFromSafe(manager, deps) {
  let destination = "";
  const header = `<p class="tv-sub"><b>Where should it go?</b></p><textarea class="tv-address-field" data-tv-destination rows="2" spellcheck="false" autocapitalize="off" placeholder="${IS_TESTNET ? "kaspatest:…" : "kaspa:…"}"></textarea>
    <span class="tv-chips"><button type="button" class="tv-chip" data-tv-paste-destination>Paste</button><button type="button" class="tv-chip" data-tv-fresh-destination>Fresh Quantum-Resistant Address</button></span>`;
  openPhraseAction(manager, deps, {
    title: "Move from Safe Address", headerHtml: header,
    onHeader: (root) => {
      const field = root.querySelector("[data-tv-destination]");
      if (!field || field.dataset.wired) return;
      field.dataset.wired = "1";
      field.value = destination;
      field.addEventListener("input", () => { destination = field.value.trim(); });
      root.querySelector("[data-tv-paste-destination]")?.addEventListener("click", async () => { try { destination = String(await navigator.clipboard.readText()).trim(); field.value = destination; } catch { /* nothing */ } });
      // never the Chatting Address: it would tie it to the vault (owner, 2026-12-15)
      root.querySelector("[data-tv-fresh-destination]")?.addEventListener("click", async (event) => { event.currentTarget.disabled = true; const fresh = await manager.freshTakeOutAddress(); if (fresh) { destination = fresh; field.value = fresh; } event.currentTarget.disabled = false; });
    },
    make: (words) => manager.planMoveFromSafe(destination.trim(), words),
  });
}

// MARK: - Reset (K VaultResetView, VaultLossWarning)

/** After a reset (K VaultResetView `done`): the shield, "Start a New Timed Vault?", Create a Timed Vault or Not Now. */
function openResetDone(manager, deps) {
  ensureStyles();
  const screen = presentStep("tv-reset-done", {
    label: "Reset Timed Vaults",
    html: () => stepScreenHtml({
      title: "Reset Timed Vaults", cancelTitle: null, className: "tv-reset-done",
      body: `<div class="tv-reset-done-body">${ICONS.shieldCheck}<h3>Start a New Timed Vault?</h3><p>Your new vault gets its own Recovery Phrase and Trusted Address. You can also do this later.</p></div>`,
      bar: '<button type="button" class="ss-continue" data-step="create">Create a Timed Vault</button><button type="button" class="ss-bar-cancel" data-step="close">Not Now</button>',
    }),
    on: { create: () => { screen.close(); openCreate(manager, deps); } },
  });
}
function openReset(manager, deps) {
  ensureStyles();
  let places = null, failed = false, understands = false;
  const isClear = () => Boolean(places?.length) && places.every((place) => place.isClear);
  const row = (place) => `<div class="tv-reset-row${place.isClear ? " clear" : ""}">${place.isClear ? FILLED_MARKS.check : FILLED_MARKS.exclamation}<span><strong>${esc(place.title)}</strong>${place.isClear ? "" : `<small>${esc(place.kind === "safe" ? "Use Move from Safe Address in Timed Vault Details." : place.isWaiting ? "A withdrawal is waiting. It leaves once its wait is over." : "Use Take Out on this vault.")}</small>`}</span><b>${esc(vaultAmount(place.sompi))}</b></div>`;
  const screen = presentStep("tv-reset", {
    label: "Reset Timed Vaults",
    html: () => stepScreenHtml({
      // K VaultResetView: Cancel at the top, its rows with K's filled marks and the amounts in grey once clear, the red loss card
      title: "Reset Timed Vaults", continueTitle: "Continue", canContinue: isClear() && understands,
      body: `<h3 class="ss-question">${isClear() ? "Ready to Reset" : "Move All Kaspa Out First"}</h3>
        ${places ? `<div class="sk-card">${places.map(row).join("")}</div>` : `<p class="tv-sub">${failed ? "" : '<span class="sk-spinner" aria-hidden="true"></span>'}${esc(failed ? FAILURES.noNode : "Checking…")}</p>`}
        <ul class="sk-card tv-points"><li>${ICONS.back}<span>The Kaspa used for your backup comes back to you, about 10 KAS.</span></li><li>${ICONS.keyFill}<span>Then you write down a new Recovery Phrase and pick a Trusted Address for your next vault.</span></li></ul>
        <div class="sk-card tv-loss">${ICONS.warnFill}<span><strong>You Can't Recover These Vaults After This</strong><small>K and your account's words can't find them again. Kaspa sent to one of their addresses later can be lost for good.</small></span>
          ${isClear() ? `<label class="tv-understand"><input type="checkbox" data-tv-understand${understands ? " checked" : ""}> I understand that I can't recover these vaults.</label>` : ""}</div>`,
    }),
    onInput: (event) => { if (event.target.closest("[data-tv-understand]")) { understands = event.target.checked; screen.update(); } },
    on: {
      next: () => {
        if (!isClear() || !understands) return;
        screen.close();
        openPlanReview(manager, deps, {
          make: () => manager.planReset(),
          // Back to the check (K VaultResetView's review step), until it has started
          onBack: () => openReset(manager, deps),
          // the old setup gone: K's own step, on to the new one or later (VaultResetView `done`)
          onDone: (_, allSent) => { if (allSent) openResetDone(manager, deps); },
        });
      },
    },
    onClosed: () => clearInterval(timer),
  });
  // again every 30 s while it's up (K audit 2026-12-20: every 10 s before): Kaspa on its way out is seen to have gone
  const read = async () => { const found = await manager.resetPlaces(); if (!screen.open) return; if (found) places = found; failed = !found; screen.update(); };
  const timer = setInterval(() => { if (!document.hidden) read(); }, 30_000);
  read();
}
