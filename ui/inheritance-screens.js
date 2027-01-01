// Inheritance Vaults' screens (K 5.6 InheritanceViews.swift, VaultActionViews.swift, MoneyRulesViews.swift; owner 2026-12-16,
// Wallet > Covenants, testnet first): the vaults, what's been left to someone here, making one, Receive, Look Up, History,
// Details, Vault Backup, Vault Addresses, Back Up Again and Reset. Every action shows its transactions on a Review first
// (K VaultActionView), then a swipe up sends exactly those. ui/inheritance-vaults.js does the work.
//
// Wiring:
//   initInheritanceScreens({
//     manager,                                 // createInheritanceVaults(...)
//     account: () => address | null,
//     worth: (sompi) => "≈ $1.20" | "",        // fiat, "" on testnet
//     openSend: ({ prefillAddress, prefillName, recipientIsFixed, onClosed }) => {},   // Send Kaspa, its To fixed
//     drawQr: (canvas, text) => Promise,       // engine/qr.js drawKaspaQr
//     scanQr: () => Promise<string | null>,    // optional: ui/qr-scan.js
//     copy: (text) => Promise, toast: (text) => {},
//     explorerTxUrl: (txId) => url, explorerAddressUrl: (address) => url, openUrl: (url) => {},
//     payers: async () => [{ index, address, balanceSompi, label }],   // never the Chatting Address
//     who: (address) => name | null,           // a contact's or an own address's name
//     isTestnet: boolean,
//   });
//   Covenants list: `inheritanceCovenantRowHtml()` (a `data-covenant-row="inheritance"` row) opens `openInheritanceVaults()`.
//   Entry points: openInheritanceVaults, openInheritanceCreate, openInheritanceLookUp, openInheritanceReceive(raw),
//   openInheritanceHistory(raw), openInheritanceDetails, openInheritanceAddresses, openInheritanceBackup,
//   openInheritanceReset, openInheritanceRepair, openInheritanceClaim(leftId). A notice's tap: openInheritanceVaults().
import { presentStep, stepScreenHtml as baseStepScreenHtml, escapeText as esc } from "./step-screen.js";
// K's vault screens keep Cancel at the top (SendStepHeader with onCancel), Continue alone at the bottom (audit 2026-12-18)
const stepScreenHtml = (options) => baseStepScreenHtml({ cancelOnTop: true, ...options });
import { actionMenuIsOpen, askInPanel, noticeInPanel, registerActionMenu } from "./action-menu.js";
import { userFacingError } from "./dialogs.js";
import { createSwipeUpScreen, SEND_ICONS } from "./send-kaspa-components.js";
import { InheritanceID, InheritanceClock } from "../engine/inheritance-vault.js";
import { inheritanceText, inheritanceAmount, INHERITANCE_TEXT } from "./inheritance-vaults.js";
import { KAS_UNIT } from "../engine/network.js";
import { FILLED_MARKS } from "./vault-marks.js";
import { kDateText } from "./date-text.js";

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
export const INHERITANCE_ICONS = {
  people: icon('<circle cx="9" cy="8" r="3.2"/><circle cx="17" cy="9" r="2.6"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M14.5 14.6c.8-.4 1.6-.6 2.5-.6 2.2 0 3.8 1.5 4.3 4"/>'),
  hourglass: icon('<path d="M6 3h12M6 21h12M7.5 3v3.5L12 12l4.5-5.5V3M7.5 21v-3.5L12 12l4.5 5.5V21"/>'),
  check: icon('<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9.6"/>'),
  circle: icon('<circle cx="12" cy="12" r="9"/>'),
  trusted: icon('<circle cx="10" cy="8" r="3.4"/><path d="M3.5 20c.7-3.6 3.3-5.6 6.5-5.6 1.3 0 2.5.3 3.5.9"/><path d="M17.5 13.5 20.5 15v2.4c0 1.8-1.3 3.1-3 3.6-1.7-.5-3-1.8-3-3.6V15z"/>'),
  back: icon('<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="m8 4.5-4.5 4.5L8 13.5"/>'),
  search: icon('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  coin: icon('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/>'),
  down: icon('<path d="M12 4v15M6 13l6 6 6-6"/>'), plus: icon('<path d="M12 5v14M5 12h14"/>'),
  chevron: icon('<path d="m9 5 7 7-7 7"/>'), dots: icon('<path d="M5 12h.01M12 12h.01M19 12h.01"/>'),
  trash: icon('<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>'),
  info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/>'), list: icon('<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>'),
  question: icon('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 1 1 3.6 2.4c-.7.3-1.1.9-1.1 1.7v.4M12 16.8v.1"/>'),
  refresh: icon('<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4.5h-4.5"/>'), reset: icon('<path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4.5h4.5"/>'),
  sliders: icon('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
  lock: icon('<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'),
  // K's wallet.pass and lock.shield (audit 2026-12-18)
  wallet: icon('<path d="M9.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-2.5a2.5 2.5 0 0 1-5 0Z"/><path d="M9 11h6M9 15h6"/>'),
  octagonX: icon('<path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2z"/><path d="m9.5 9.5 5 5M14.5 9.5l-5 5"/>'),
  // person.badge.shield.checkmark.fill
  trustedFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="7.5" r="3.6" style="fill:currentColor;stroke:none"/><path d="M2.5 19.5c.5-4 3.2-6.3 6.5-6.3 1.4 0 2.7.4 3.7 1.1v5.2z" style="fill:currentColor;stroke:none"/><path d="M18 11.5 14 13v3.2c0 2.6 1.7 4.4 4 5.2 2.3-.8 4-2.6 4-5.2V13z" style="fill:currentColor;stroke:none"/><path d="m16.3 16.4 1.3 1.3 2.3-2.4" style="fill:none;stroke:var(--bg, #000);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round"/></svg>',
  // K's wallet.pass.fill and lock.shield.fill, filled as K draws them in a Review
  walletFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2.8" width="14" height="18.4" rx="2.6" style="fill:currentColor;stroke:none"/><path d="M8.6 8.2h6.8M8.6 11.6h6.8" style="fill:none;stroke:var(--bg, #000);stroke-width:1.6;stroke-linecap:round"/></svg>',
  shieldLockFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6 4.3 5.7v5.8c0 4.8 3.3 8.8 7.7 9.9 4.4-1.1 7.7-5.1 7.7-9.9V5.7z" style="fill:currentColor;stroke:none"/><rect x="9" y="10.6" width="6" height="4.8" rx="1" style="fill:var(--bg, #000);stroke:none"/><path d="M10.3 10.6V9.3a1.7 1.7 0 0 1 3.4 0v1.3" style="fill:none;stroke:var(--bg, #000);stroke-width:1.4"/></svg>',
  // K's externaldrive.fill.badge.checkmark (VaultBackupLink)
  driveCheck: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.2 8h11.6l3 5.2v3.3a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5v-3.3z" style="fill:currentColor;stroke:none"/><circle cx="7" cy="15.2" r="2.9" style="fill:currentColor;stroke:var(--bg, #000);stroke-width:1.2"/><path d="m5.7 15.2.9.9 1.7-1.8" style="fill:none;stroke:var(--bg, #000);stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round"/></svg>',
  // K's list.number
  numberedList: icon('<path d="M10 6.5h10M10 12h10M10 17.5h10M4.6 4.8 5.6 4.2v4.3M4.3 10.6c.3-.5.8-.8 1.3-.8.7 0 1.2.5 1.2 1.1 0 .9-1.1 1.6-2.5 2.9h2.5M4.4 15.9c.3-.4.8-.6 1.3-.6.7 0 1.1.4 1.1 1 0 .5-.5.9-1.1.9.7 0 1.2.4 1.2 1s-.5 1.1-1.3 1.1c-.5 0-1-.3-1.3-.7"/>'),
  xmark: icon('<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>'),
  chevronDown: icon('<path d="m6 9 6 6 6-6"/>'), chevronUp: icon('<path d="m6 15 6-6 6 6"/>'),
  shieldLock: icon('<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><rect x="9" y="10.5" width="6" height="5" rx="1"/><path d="M10.2 10.5V9a1.8 1.8 0 0 1 3.6 0v1.5"/>'),
  branch: icon('<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="18.5" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7.5v9M18 10c0 4-6 3-11 7"/>'),
  copy: icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>'),
  open: icon('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'),
  warning: icon('<path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/>'),
  x: icon('<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>'), up: icon('<circle cx="12" cy="12" r="9"/><path d="M12 16V8M8.5 11.5 12 8l3.5 3.5"/>'),
  backup: icon('<rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="M4 12h16M8.5 15.5l2 2 4-4"/>'),
};
const ICON_OF = { hourglass: "hourglass", trusted: "trustedFill", back: "back", wallet: "walletFill", lock: "shieldLockFill" };

/** K's words, in one place. */
export const INHERITANCE_SCREEN_TEXT = Object.freeze({
  title: "Inheritance Vaults",
  introTitle: "Leave Your Kaspa to Someone",
  introPoints: [
    ["hourglass", "Pick a limit, from 1 month to 2 years. Until it ends, the Kaspa can't be spent."],
    ["check", "Check in any time to start the limit again."],
    ["trusted", "If you stop checking in, it can go to the Trusted Address you chose for that vault, and nowhere else."],
    ["back", "Changed your mind? End early sends it to your Reset Address."],
    ["search", "There's nothing to hand over. K finds the vault from the Trusted Address alone, on the Kaspa network, and it can be claimed there."],
    ["coin", "About 8 KAS is kept on chain for each vault as its backup, and about 3 KAS more for the first one. It comes back when you delete the vault or reset."],
  ],
  rowIntro: "Rules for your Kaspa that Kaspa's network itself keeps, so nobody can get around them.",
  leftToYou: "Left to You",
  addToStart: "Add Kaspa to start.",
  tapHistory: "Tap to View History",
  sendToTrusted: "Send to Trusted Address",
  endedAll: "It has ended and can go to your Trusted Address now. Check in to keep it.",
  endedSome: (amount) => `${amount} of it has ended and can go to your Trusted Address now. Check in to keep it.`,
  sooner: (amount, day) => `${amount} of it ends sooner, on ${day}.`,
  clockBehind: (wait) => `The Kaspa network's clock runs a little behind. It can be claimed in ${wait}.`,
  goesTo: (who) => `Goes to ${who}`,
  leftRunning: "It can be claimed once it ends, unless its owner checks in again.",
  leftAll: "Its owner didn't check in. You can claim it now.",
  leftSome: (amount) => `${amount} has ended and can be claimed now. The rest can be claimed once it ends, unless its owner checks in again.`,
  nothingYet: "Nothing to Check In Yet",
  testDayHint: "To try it now, receive a little more Kaspa here. In a test vault it ends a day sooner, so you can check it in right away.",
  endQuestion: "End This Vault Early?",
  endNote: "Everything in this vault goes to your Reset Address now.",
  removeQuestion: "Remove This Inheritance?",
  removeNote: "K stops following it. You can look up its Trusted Address again later.",
  scanTitle: "Scan for Past Vaults",
  vaultAddressesNote: "Every address this vault has had, one for each end date. Opening this page checks them all, and any Kaspa found is part of your vault again. To add Kaspa, always use Receive.",
  lookUpQuestion: "Look Up a Trusted Address",
  lookUpNote: "K already checks this account's addresses, its Cold Storage and its multisig wallets. This is for an address in another wallet. An ended vault can be sent on from any K: it can only go to its Trusted Address.",
  payerQuestion: "Back Up Your Vault",
  need: (kas) => `You need around ${kas} ${KAS_UNIT} in an address that is not your Chatting Address.`,
  keepApart: "To keep your vaults apart, pay from an address that hasn't paid for another vault.",
  trustedQuestion: "Who will inherit the Kaspa?",
  trustedNotes: [
    "If you stop checking in, your Kaspa can go to this Trusted Address, and nowhere else. Use an address of the person you're leaving it to. It can't be changed later.",
    "Every vault has its own Trusted Address, so you can leave each one to someone else.",
    "They don't need anything from you: K finds the vault from this address alone. Anyone who knows the address can see what the vault holds and when it ends.",
  ],
  resetQuestion: "Choose a Reset Address",
  resetNotes: [
    "End Early sends everything here, and nowhere else. Best is an address this account's words can't reach, like your KasSigner's or another wallet's. It can't be changed later.",
    "You only choose this once: it works for all your vaults. The first check-in or early end shows it to everyone, so vaults that share it can then be linked by anyone who looks.",
  ],
  resetOwn: "This address is on this account. Anyone with your account's words could end the vault early and take the Kaspa from here.",
  limitQuestion: "How long without a check-in?",
  testToggle: "End after 5 minutes, for testing",
  atLeast: "A limit is at least 1 month.",
  atMost: "A limit is at most 2 years.",
  madeToday: (day) => `Made today, it would end on ${day}. Every check-in starts it again.`,
  receiveOnly: "Only Kaspa can be sent here.",
  receiveChanges: "This address changes after every check-in. Don't save it for later.",
  trustedCardNote: "Where this vault goes if you stop checking in.",
  resetCardNote: "Where End Early sends a vault. It works for all your vaults.",
  backupLinkNote: "Your Kaspa kept on chain so your words and each vault's Trusted Address can find it, and what each part is for.",
  backupNote: "This is your Kaspa, paid when you made your vaults. With it, your account's words find every vault on any Kaspa full node, and a vault's Trusted Address finds that vault. Your words and keys are never in it. A vault's part comes back when you delete it, and the rest when you reset.",
  backupReset: "Scrambled with your account's words, so only you can read it. It works for all your vaults.",
  backupVault: "Its Trusted Address, scrambled so only you can read it, its limit and the day it was made, and what lets its Trusted Address find it.",
  notRestorable: "Not Restorable Yet",
  notRestorableNote: "Part of your vaults' backup isn't on chain, so your account's words alone wouldn't bring them all back.",
  resetPoint: "The Kaspa used for your backup comes back to you. Your next vault starts with a new Reset Address.",
  lossTitle: "You Can't Recover These Vaults After This",
  lossNote: "K and your account's words can't find them again. Kaspa sent to one of their addresses later can be lost for good.",
  lossTick: "I understand that I can't recover these vaults.",
  useEndEarly: "Use End Early on this vault.",
  through: "A temporary address made from your account's words",
  throughNote: "Only your words can spend from it. Your address pays it once, and it pays each backup coin, so your address isn't tied directly to your vault.",
  nothingSent: "Nothing is sent: no transaction is needed.",
  notAllWent: "Some transactions didn't go out. What didn't go is still where it was.",
  working: "Working out the transactions…",
  busy: "The network is busy. K is waiting for it, so keep this screen open.",
});
const T = INHERITANCE_SCREEN_TEXT;

let deps = {}, manager = null;
export function initInheritanceScreens(dependencies) { deps = dependencies; manager = deps.manager; }
const kas = (sompi) => inheritanceAmount(sompi);
/** A balance as K's payer list writes it (KaspaUnit.plain): trailing zeros dropped, no grouping. */
const ungroupedKas = (sompi) => inheritanceAmount(sompi).replace(/,/g, "");
const worth = (sompi) => { try { return deps.worth?.(sompi) || ""; } catch { return ""; } };
/** An address cut once in the middle (K VaultPayerList: truncationMode(.middle)). */
const middleCut = (address) => { const text = String(address || ""); return text.length > 40 ? `${text.slice(0, 18)}…${text.slice(-19)}` : text; };
const short = (address) => `${String(address).slice(0, 16)}…${String(address).slice(-6)}`;
const who = (address) => deps.who?.(address) || short(address);
const glyph = (name) => INHERITANCE_ICONS[ICON_OF[name] || name] || INHERITANCE_ICONS.hourglass;
const dateTime = (ms) => kDateText(ms, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, "en-US");
const plainKas = (sompi) => kas(sompi).replace(` ${KAS_UNIT}`, "");
const wholeKas = (sompi) => Number((BigInt(sompi) + 99_999_999n) / 100_000_000n);
async function copy(text) { try { await deps.copy?.(text); deps.toast?.("Copied"); } catch { /* blocked */ } }
const openTx = (txId) => { const url = deps.explorerTxUrl?.(txId); if (url) deps.openUrl?.(url); };
const openAddress = (address) => { const url = deps.explorerAddressUrl?.(address); if (url) deps.openUrl?.(url); };

// MARK: - Covenants' row (K MoneyRulesView)

/** Covenants' row for Inheritance Vaults: what's in them, and a dot when one has ended. `data-covenant-row="inheritance"`. */
export function inheritanceCovenantRowHtml() {
  if (!manager) return "";
  const total = manager.totalSompi(), dot = manager.needsLook();
  return `<button type="button" class="gift-row covenant-kind inh-row" data-covenant-row="inheritance"><span class="gift-row-icon inh-row-icon">${INHERITANCE_ICONS.people}${dot ? '<i class="inh-dot" aria-label="Needs a look"></i>' : ""}</span><span class="gift-row-copy"><strong>${esc(T.title)}</strong>${total > 0n ? `<em>${esc(kas(total))}</em>` : ""}</span>${INHERITANCE_ICONS.chevron}</button>`;
}

/** On mainnet (K 7ad2f09c, owner 2026-12-20): Inheritance Vaults there to see, dimmed with a Testnet Only tag, opening nothing. */
export const inheritanceTestnetOnlyRowHtml = () => `<div class="gift-row covenant-kind covenant-testnet-only" data-covenant-testnet-only="inheritance"><span class="gift-row-icon">${INHERITANCE_ICONS.people}</span><span class="gift-row-copy"><strong>${esc(T.title)}</strong></span><span class="covenant-testnet-tag">Testnet Only</span></div>`;

// MARK: - The vaults, and what's been left to someone here (K InheritanceView)

export const inheritanceIntroHtml = () => `
  <div class="inh-intro"><span class="gift-badge inh-badge">${INHERITANCE_ICONS.people}</span><h3 class="covenant-title">${esc(T.introTitle)}</h3>
  <ul class="sk-card covenant-points inh-points">${T.introPoints.map(([name, text]) => `<li>${INHERITANCE_ICONS[name]}<span>${esc(text)}</span></li>`).join("")}</ul></div>`;

/** "Ends Jun 18, 2028" with what's left, and how much of the limit has gone. */
function endLineHtml(day, id, at = Date.now()) {
  const left = inheritanceText.left(day, id.clock, at), whole = Math.max(1, InheritanceID.firstDays(id.months)) * id.clock.millis;
  const gone = left == null ? 1 : 1 - (id.clock.date(day) - at) / whole, isNear = day - id.clock.now(at) <= Math.min(30, id.limitDays / 3);
  const wait = left == null ? inheritanceText.wait(day, id.clock, at) : null;
  return `<div class="inh-end" data-inh-end="${day}:${id.raw}" data-inh-over="${left != null ? 0 : wait ? 1 : 2}"><span class="inh-end-top"><strong>${esc(`${left == null ? "Ended" : "Ends"} ${inheritanceText.day(day, id.clock)}`)}</strong>${left ? `<small class="${isNear ? "near" : ""}">${esc(left)}</small>` : ""}</span>
    <span class="covenant-progress inh-progress${left == null ? " over" : isNear ? " near" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(Math.min(1, Math.max(0, gone)) * 100)}"><i style="width:${(Math.min(1, Math.max(0, gone)) * 100).toFixed(1)}%"></i></span>
    ${wait ? `<p class="inh-warn">${esc(T.clockBehind(wait))}</p>` : ""}</div>`;
}
const soonerHtml = (standing, id) => (standing?.soonerDay != null && standing.sooner > 0n ? `<p class="inh-warn">${esc(T.sooner(kas(standing.sooner), inheritanceText.day(standing.soonerDay, id.clock)))}</p>` : "");

/** One of the account's vaults: its card. */
export function inheritanceVaultCardHtml(id, at = Date.now()) {
  const balance = manager.balance(id), standing = manager.standing(id), day = standing?.day, ended = standing?.ended ?? 0n, holds = (balance ?? 0n) > 0n, trusted = manager.trustedAddress(id);
  const action = (step, name, title, disabled = false) => `<button type="button" class="address-card-action" data-step="${step}" data-vault="${id.raw}"${disabled ? " disabled" : ""}><span class="address-card-action-circle">${INHERITANCE_ICONS[name]}</span><span>${esc(title)}</span></button>`;
  return `<div class="spending-address-row address-card covenant-card inh-card" data-step="history" data-vault="${id.raw}" role="button" tabindex="0" aria-label="${esc(T.tapHistory)}">
    <span class="address-card-head"><strong class="address-card-name">${esc(inheritanceText.title(id))}</strong>${balance === 0n ? `<button type="button" class="covenant-dots" data-inheritance-menu="${id.raw}" data-action-menu-button aria-haspopup="menu" aria-label="More">${INHERITANCE_ICONS.dots}</button>` : ""}</span>
    <span class="address-card-amount">${esc(balance == null ? `-- ${KAS_UNIT}` : kas(balance))}</span>${balance != null && worth(balance) ? `<span class="covenant-worth">${esc(worth(balance))}</span>` : ""}
    ${trusted ? `<small class="inh-goes">${esc(T.goesTo(who(trusted)))}</small>` : ""}
    ${day != null && holds ? `${endLineHtml(day, id, at)}${soonerHtml(standing, id)}${ended > 0n ? `<p class="inh-ended">${esc(ended === balance ? T.endedAll : T.endedSome(kas(ended)))}</p>` : ""}` : balance === 0n ? `<small class="inh-goes">${esc(T.addToStart)}</small>` : ""}
    <span class="address-card-actions">${action("check-in", "check", "Check In", !holds)}${action("receive", "down", "Receive")}${action("end", "back", "End Early", !holds)}</span>
    ${ended > 0n ? `<button type="button" class="inh-link" data-step="claim-own" data-vault="${id.raw}">${esc(T.sendToTrusted)}</button>` : ""}
    <span class="inh-tap">${esc(T.tapHistory)}${INHERITANCE_ICONS.chevron}</span></div>`;
}
/** One left to someone here. */
export function inheritanceLeftCardHtml(item, at = Date.now()) {
  const held = manager.leftHeld(item), sompi = held ? [...held.values()].reduce((a, b) => a + b, 0n) : null, standing = manager.leftStanding(item), vault = manager.leftVault(item);
  const day = standing?.day, ended = standing?.ended ?? 0n, isOver = ended > 0n, trusted = manager.leftContract(item)?.trustedAddress;
  const isWaiting = !isOver && day != null && vault.clock.date(day) <= at, id = manager.leftId(item);
  return `<div class="sk-card inh-left">
    <span class="address-card-head"><strong class="inh-left-amount">${esc(sompi == null ? `-- ${KAS_UNIT}` : kas(sompi))}</strong>${manager.isWatched(item) ? `<button type="button" class="covenant-dots" data-inheritance-left-menu="${esc(id)}" data-action-menu-button aria-haspopup="menu" aria-label="More">${INHERITANCE_ICONS.dots}</button>` : ""}</span>
    ${day != null ? endLineHtml(day, vault, at) : ""}${soonerHtml(standing, vault)}
    ${trusted ? `<small class="inh-goes mono">${esc(T.goesTo(short(trusted)))}</small>` : ""}
    ${isWaiting ? "" : `<p class="inh-note">${esc(!isOver ? T.leftRunning : ended === sompi ? T.leftAll : T.leftSome(kas(ended)))}</p>`}
    ${(isOver || isWaiting) && (sompi ?? 0n) > 0n ? `<button type="button" class="ss-continue inh-claim" data-step="claim" data-left="${esc(id)}"${isWaiting ? " disabled" : ""}>Claim</button>` : ""}</div>`;
}
const backupCardHtml = () => `<div class="sk-card inh-backup-card"><span class="inh-backup-icon">${INHERITANCE_ICONS.warning}</span><span><strong>${esc(T.notRestorable)}</strong><p>${esc(T.notRestorableNote)}</p><button type="button" class="inh-link" data-step="repair">Back Up Again</button></span></div>`;

/** What's on the Vault Actions button (K options). */
export function inheritanceVaultOptions({ isScanning = false } = {}) {
  const soon = manager.isComingSoon(), vaults = manager.vaults(), empty = !vaults.length && !manager.left().length, items = [];
  if (!soon) items.push({ id: "create", title: "Create an Inheritance Vault", icon: INHERITANCE_ICONS.plus, action: () => openInheritanceCreate() });
  if (!manager.hasSetup() && !soon) items.push({ id: "scan", title: isScanning ? "Scanning…" : T.scanTitle, icon: INHERITANCE_ICONS.refresh, action: () => scan() });
  if (!soon) items.push({ id: "look-up", title: "Look Up a Trusted Address", icon: INHERITANCE_ICONS.search, action: () => openInheritanceLookUp() });
  if (manager.hasSetup()) items.push({ id: "details", title: "Inheritance Vault Details", icon: INHERITANCE_ICONS.info, action: () => openInheritanceDetails() });
  if (vaults.length) items.push({ id: "addresses", title: "Vault Addresses", icon: INHERITANCE_ICONS.numberedList, action: () => openInheritanceAddresses() });
  if (!empty) items.push({ id: "about", title: "How Inheritance Vaults Work", icon: INHERITANCE_ICONS.question, action: () => openAbout() });
  if (manager.hasSetup()) items.push({ id: "reset", title: "Reset Inheritance Vaults", icon: INHERITANCE_ICONS.reset, startsGroup: true, destructive: true, action: () => openInheritanceReset() });
  return items;
}
let isScanning = false, mainScreen = null;
registerActionMenu("[data-inheritance-actions]", { label: "Vault Actions", placement: "pill", width: 300, items: () => inheritanceVaultOptions({ isScanning }) });
registerActionMenu("[data-inheritance-menu]", { label: "More", placement: "card", items: (button) => [{ id: "delete", title: "Delete for Good", icon: INHERITANCE_ICONS.trash, destructive: true, action: () => openPlan({ make: () => manager.planDelete(new InheritanceID(Number(button.dataset.inheritanceMenu))) }) }] });
registerActionMenu("[data-inheritance-left-menu]", {
  label: "More", placement: "card",
  items: (button) => [{ id: "remove", title: "Remove", icon: INHERITANCE_ICONS.trash, destructive: true, action: () => removeLeft(button.dataset.inheritanceLeftMenu) }],
});

/** The whole screen's body. */
export function inheritanceMainHtml(at = Date.now()) {
  const vaults = manager.vaults(), left = manager.left(), empty = !vaults.length && !left.length, soon = manager.isComingSoon();
  const body = empty ? `${inheritanceIntroHtml()}${!soon && !manager.hasSetup() && !manager.hasLooked() && !isScanning ? '<span class="covenant-loading inh-scanning"><span class="sk-spinner" aria-hidden="true"></span>Scanning…</span>' : ""}`
    : `${manager.needsBackup() ? backupCardHtml() : ""}${vaults.map((id) => inheritanceVaultCardHtml(id, at)).join("")}${left.length ? `<h3 class="covenant-heading">${esc(T.leftToYou)}</h3>${left.map((item) => inheritanceLeftCardHtml(item, at)).join("")}` : ""}`;
  const pill = !empty || !soon ? `<button type="button" class="inh-actions-pill" data-inheritance-actions data-action-menu-button aria-haspopup="menu"${isScanning ? " disabled" : ""}>${INHERITANCE_ICONS.sliders}<span>${isScanning ? "Scanning…" : "Vault Actions"}</span></button>` : "";
  return stepScreenHtml({ title: T.title, back: "close", cancelTitle: null, className: `covenants-page inh-page${empty ? " covenants-empty" : ""}`, body, bar: pill });
}
export function openInheritanceVaults() {
  if (!deps.account?.() || !manager) return;
  if (mainScreen?.open) { mainScreen.update(); return; }
  const screen = presentStep("inheritance-vaults", {
    label: T.title, page: true, html: () => inheritanceMainHtml(),
    on: {
      history: (el, event) => { if (event.target.closest("button")) return; openInheritanceHistory(Number(el.dataset.vault)); },
      "check-in": (button) => checkIn(new InheritanceID(Number(button.dataset.vault))),
      receive: (button) => openInheritanceReceive(Number(button.dataset.vault)),
      end: (button) => endEarly(new InheritanceID(Number(button.dataset.vault))),
      "claim-own": (button) => { const id = new InheritanceID(Number(button.dataset.vault)); openPlan({ make: () => manager.planClaim({ id }) }); },
      claim: (button) => openInheritanceClaim(button.dataset.left),
      repair: () => openInheritanceRepair(),
    },
    onClosed: () => { clearInterval(timer); clearInterval(fast); clearInterval(tick); unsubscribe(); mainScreen = null; },
  });
  mainScreen = screen;
  const unsubscribe = manager.subscribe(() => screen.update());
  // what a node holds now, whatever a run in progress is still busy with: another device's check-in or End Early shows
  // within a beat (test 2026-12-20: the old balance stayed for minutes, also after opening again)
  const reread = () => manager.refresh().then(() => manager.refreshLeft()).then(() => screen.update()).catch(() => {});
  const timer = setInterval(() => { screen.update(); if (!document.hidden) { manager.run(); reread(); } }, 20_000);
  const inMinutes = () => [...manager.vaults(), ...manager.left().map(manager.leftVault)].some((id) => id.clock === InheritanceClock.minutes);
  // a testnet vault counted in minutes: its card keeps up
  const fast = setInterval(() => {
    if (document.hidden || !inMinutes()) return;
    reread();
  }, 5_000);
  // and its countdown counts each second to the end, not only when a read comes back (it sat at "3 seconds" past it)
  // (only that line is redrawn, so a button being pressed isn't replaced under the pointer; the whole card once it ends)
  const tick = setInterval(() => {
    if (document.hidden || !inMinutes()) return;
    for (const line of screen.layer.querySelectorAll("[data-inh-end]")) {
      const [day, raw] = line.dataset.inhEnd.split(":").map(Number);
      const id = new InheritanceID(raw);
      if (id.clock !== InheritanceClock.minutes) continue;
      const fresh = endLineHtml(day, id);
      if (!fresh.includes(`data-inh-over="${line.dataset.inhOver}"`)) { if (!actionMenuIsOpen()) screen.update(); return; }
      line.outerHTML = fresh;
    }
  }, 1_000);
  manager.run({ look: true });
  reread();
}
async function scan() {
  if (isScanning) return;
  isScanning = true; mainScreen?.update();
  let message = null;
  try { const found = await manager.scanForPast(); message = found === "found" ? null : INHERITANCE_TEXT.scan[found] || null; } catch (error) { message = userFacingError(error); }
  isScanning = false; mainScreen?.update();
  if (message) noticeInPanel(T.scanTitle, message);
}
async function checkIn(id) {
  if (manager.canCheckIn(id)) { openPlan({ make: () => manager.planCheckIn(id) }); return; }
  const isTestDay = id.months === InheritanceID.testDay;
  const answer = await askInPanel({
    title: T.nothingYet, note: inheritanceText.nextCheckIn(id.clock) + (isTestDay ? `\n\n${T.testDayHint}` : ""),
    choices: [...(isTestDay ? [{ id: "receive", title: "Receive", icon: INHERITANCE_ICONS.down }] : []), { id: "ok", title: "OK", icon: INHERITANCE_ICONS.check, startsGroup: isTestDay }],
  });
  if (answer === "receive") openInheritanceReceive(id.raw);
}
async function endEarly(id) {
  const answer = await askInPanel({ title: T.endQuestion, note: T.endNote, choices: [{ id: "end", title: "End Early", icon: INHERITANCE_ICONS.back, destructive: true }, { id: "cancel", title: "Cancel", icon: INHERITANCE_ICONS.xmarkmark, startsGroup: true }] });
  if (answer === "end") openPlan({ make: () => manager.planEnd(id) });
}
async function removeLeft(leftKey) {
  const item = manager.left().find((entry) => manager.leftId(entry) === leftKey);
  if (!item) return;
  const answer = await askInPanel({ title: T.removeQuestion, note: T.removeNote, choices: [{ id: "remove", title: "Remove", icon: INHERITANCE_ICONS.trash, destructive: true }, { id: "cancel", title: "Cancel", icon: INHERITANCE_ICONS.xmarkmark, startsGroup: true }] });
  if (answer === "remove") manager.stopFollowing(item);
}
export function openInheritanceClaim(leftKey) {
  const item = manager.left().find((entry) => manager.leftId(entry) === leftKey);
  if (item) openPlan({ make: () => manager.planClaim({ left: item }) });
}
function openAbout() {
  presentStep("inheritance-about", { label: T.title, html: () => stepScreenHtml({ title: T.title, body: inheritanceIntroHtml(), bar: "" }) });
}

// MARK: - The Review, then its transactions going out (K VaultActionView, VaultStepsList)

const LABELS = (none) => ({
  release: none ? "Release to Confirm" : "Release to Send", working: none ? "Confirming" : "Sending", workingDetail: "Broadcasting to the Kaspa BlockDAG...",
  done: "Done", hint: none ? "Swipe up, then let go to confirm." : "Swipe up, then let go to send.", recipientWord: "to", failedFallback: "The send didn't go out.",
});
const partyHtml = (label, party, change = false) => `<div class="inh-party"><span class="inh-party-icon">${glyph(party.icon)}</span><span class="inh-party-copy">
  <span class="inh-party-label">${esc(label)}${change ? '<button type="button" class="inh-change" data-plan="change" aria-label="Change Address">Change</button>' : ""}</span>
  ${party.name ? `<strong>${esc(party.name)}</strong>` : ""}${party.address ? `<code class="inh-address">${esc(party.address)}</code>` : ""}${party.detail ? `<small>${esc(party.detail)}</small>` : ""}</span></div>`;
/** A plan's transactions, a line for each kind, as each goes out (`run`: `runPlan`'s state, or null before). */
/** The lines of several transactions shown open (K VaultActionView `opened`): shut to start with, a tap on its chevron opens it. */
const openedStepLines = new Set();
export function inheritanceStepsHtml(plan, run = null) {
  const lines = plan.groups.map((title, group) => ({ title, steps: plan.steps.map((step, index) => (step.group === group ? index : -1)).filter((index) => index >= 0) })).filter((line) => line.steps.length);
  return `<div class="sk-card inh-steps">${lines.map((line) => {
    const states = line.steps.map((index) => run?.states[index] ?? "waiting"), sent = states.filter((state) => state?.sent).map((state) => state.sent);
    const failure = states.find((state) => state?.failed)?.failed, isWorking = states.includes("working"), isUnsure = Boolean(failure && run?.isUnsure);
    const mark = isUnsure ? FILLED_MARKS.question : failure ? FILLED_MARKS.x : sent.length === line.steps.length ? FILLED_MARKS.check : isWorking || sent.length ? '<span class="sk-spinner" aria-hidden="true"></span>' : '<i class="inh-step-dot"></i>';
    const count = line.steps.length > 1 ? `<small>${sent.length || isWorking || failure ? `${sent.length} of ${line.steps.length}` : line.steps.length}</small>` : "";
    // several: the chevron opens its transactions (K: shut to start with); the bar in the accent, orange once one failed
    const many = line.steps.length > 1, open = !many || openedStepLines.has(line.title);
    const toggle = many && sent.length ? `<button type="button" class="inh-step-toggle" data-plan="toggle" data-line="${esc(line.title)}" aria-expanded="${open}" aria-label="${open ? "Hide" : "Show"} transactions">${open ? INHERITANCE_ICONS.chevronUp : INHERITANCE_ICONS.chevronDown}</button>` : "";
    return `<div class="inh-step${failure ? " failed" : sent.length === line.steps.length ? " done" : ""}${isUnsure ? " unsure" : ""}"><span class="inh-step-top"><span class="inh-step-mark">${mark}</span><span class="inh-step-title">${esc(line.title)}</span>${count}${toggle}</span>
      ${many && (sent.length || isWorking) ? `<span class="covenant-progress inh-step-progress${failure ? " failed" : ""}"><i style="width:${((sent.length / line.steps.length) * 100).toFixed(1)}%"></i></span>` : ""}
      ${isWorking && run?.isSlow ? `<small class="inh-step-note">${esc(T.busy)}</small>` : ""}${failure && !isUnsure ? `<small class="inh-step-failure">${esc(failure)}</small>` : ""}
      ${(open ? sent : []).map((txId) => `<button type="button" class="inh-tx" data-plan="tx" data-tx="${esc(txId)}"${run?.isBusy ? " disabled" : ""}><code>${esc(txId)}</code>${INHERITANCE_ICONS.open}</button>`).join("")}</div>`;
  }).join("")}</div>`;
}
/** The Review: what goes, from where, to where, what it costs, and its transactions. */
/** The Review's amount on one line, smaller as it grows (K's minimumScaleFactor). */
const reviewAmountSize = (text) => (text.length <= 12 ? 40 : text.length <= 16 ? 34 : text.length <= 20 ? 28 : 24);
export function inheritancePlanHtml(plan, { run = null, canChange = false, problem = "" } = {}) {
  const none = !plan.steps.length, fiat = none ? "" : worth(plan.sompi);
  return `<div class="inh-review"><div class="inh-review-head"><p>${esc(plan.headline)}</p>${none ? "" : `<strong class="inh-review-amount" style="font-size:${reviewAmountSize(kas(plan.sompi))}px">${esc(kas(plan.sompi))}</strong>${fiat ? `<small>${esc(fiat)}</small>` : ""}`}</div>
    ${none ? `<p class="inh-review-none">${esc(T.nothingSent)}</p>` : `<div class="sk-card inh-parties">${partyHtml("To", plan.to)}${plan.from.map((from) => partyHtml("From", from, plan.fromCanChange && canChange)).join("")}
      ${plan.through ? partyHtml("Through", { name: T.through, address: plan.through, icon: "branch", detail: T.throughNote }) : ""}
      <div class="inh-review-row"><span>Network Fee</span><span>${esc(kas(plan.fee))}</span></div>${plan.leavesYou ? `<div class="inh-review-row strong"><span>Total</span><span>${esc(kas(plan.sompi + plan.fee))}</span></div>` : ""}</div>
      <h4 class="inh-review-steps"><span>Transactions</span><span>${plan.steps.length}</span></h4>${inheritanceStepsHtml(plan, run)}`}
    ${plan.note ? `<p class="inh-review-note">${esc(plan.note)}</p>` : ""}${problem ? `<p class="inh-problem" role="alert">${esc(problem)}</p><button type="button" class="inh-link" data-plan="again">Try Again</button>` : ""}</div>`;
}
const outcomeHtml = (plan, run) => `${plan.steps.length ? inheritanceStepsHtml(plan, run) : ""}${!run.isBusy && !run.allSent && !run.isUnsure ? `<p class="inh-warn">${esc(T.notAllWent)}</p>` : ""}${run.outcome ? `<p class="inh-note">${esc(run.outcome)}</p>` : ""}`;

/**
 * One vault action: worked out (`make()`), its Review, a swipe up, each transaction as it goes out. `onBack`, `onChangeFrom`:
 * the steps before it (a create's). `onDone(plan, allSent)`.
 */
export function openPlan({ make, onBack = null, onChangeFrom = null, onDone = null }) {
  openedStepLines.clear();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop inh-plan-backdrop";
  backdrop.innerHTML = `<section class="contact-modal send-kaspa-modal inh-plan-modal" role="dialog" aria-modal="true" aria-label="Review"><div class="inh-plan-body" data-inh-plan-body></div></section>`;
  document.body.append(backdrop);
  const card = backdrop.querySelector(".inh-plan-modal"), body = backdrop.querySelector("[data-inh-plan-body]");
  let plan = null, problem = "", planning = false, run = null, tried = false, payerTried = false, closed = false;
  const close = () => { if (closed) return; closed = true; backdrop.remove(); };
  const swipe = createSwipeUpScreen(card, {
    screenTitle: "Review", barTitle: "Swipe up to Send", labels: LABELS(false), kasUnit: KAS_UNIT,
    getPreview: () => ({ amountSompi: plan && plan.steps.length ? plan.sompi : null, recipient: plan && plan.steps.length ? plan.to.name || plan.to.address : null }),
    getFailureMessage: () => run?.error || null, onCancel: close, onDone: () => { close(); onDone?.(plan, Boolean(run?.allSent)); }, onAction: start,
  });
  const paint = () => {
    if (closed) return;
    swipe.setBack(onBack && !payerTried ? () => { close(); onBack(); } : null);
    if (!plan) body.innerHTML = problem ? `<div class="inh-plan-problem">${INHERITANCE_ICONS.warning}<p>${esc(problem)}</p><button type="button" class="inh-link" data-plan="again">Try Again</button>${onChangeFrom && !tried ? '<button type="button" class="inh-link" data-plan="change">Change</button>' : ""}</div>`
      : `<span class="covenant-loading inh-plan-working"><span class="sk-spinner" aria-hidden="true"></span>${esc(T.working)}</span>`;
    else body.innerHTML = inheritancePlanHtml(plan, { run, canChange: Boolean(onChangeFrom) && !tried, problem });
    swipe.setBarTitle(plan && !plan.steps.length ? "Swipe up to Confirm" : "Swipe up to Send");
    swipe.setLabels(LABELS(Boolean(plan && !plan.steps.length)));
    swipe.setEnabled(Boolean(plan) && !planning && !problem);
  };
  async function work() {
    if (planning) return;
    planning = true; problem = ""; paint();
    try { plan = await make(); run = null; } catch (error) { problem = userFacingError(error); }
    planning = false; paint();
  }
  async function start() {
    if (!plan || run?.isBusy) return;
    tried = true;
    if (plan.fromCanChange) payerTried = true;
    swipe.setBusy(true);
    const result = await manager.runPlan(plan, (state) => { run = state; if (!closed && swipe.sending) swipe.setOutcome(outcomeHtml(plan, state)); });
    run = result;
    if (result.succeeded) { swipe.setSucceeded(outcomeHtml(plan, result)); swipe.setBusy(false); return; }
    swipe.setBusy(false);
    // refused outright: it can be paid from somewhere else; a try that failed is worked out again, and what did go isn't sent twice
    if (result.nothingWent) { tried = false; payerTried = false; }
    const failedPlan = plan;
    plan = null;
    await work();
    if (!plan) plan = failedPlan;
    paint();
  }
  body.addEventListener("click", (event) => {
    const button = event.target.closest("[data-plan]");
    if (!button || button.disabled) return;
    if (button.dataset.plan === "again") void work();
    else if (button.dataset.plan === "change" && onChangeFrom && !tried) { close(); onChangeFrom(); }
    else if (button.dataset.plan === "tx") openTx(button.dataset.tx);
    else if (button.dataset.plan === "toggle") { toggleLine(button.dataset.line); paint(); }
  });
  const toggleLine = (title) => { if (openedStepLines.has(title)) openedStepLines.delete(title); else openedStepLines.add(title); };
  card.addEventListener("click", (event) => {
    const tx = event.target.closest(".sk-swipe-outcome [data-plan='tx']");
    if (tx) { openTx(tx.dataset.tx); return; }
    const toggle = event.target.closest(".sk-swipe-outcome [data-plan='toggle']");
    if (toggle && run) { toggleLine(toggle.dataset.line); const html = outcomeHtml(plan, run); if (run.succeeded) swipe.setSucceeded(html); else swipe.setOutcome(html); }
  });
  paint();
  void work();
  return { close };
}

// MARK: - Making one (K InheritanceCreateView): who pays for its backup, who it's left to, the Reset Address the first
// time, the limit, one Review for everything, and where Kaspa goes in

const MONTHS = Array.from({ length: 12 }, (_, n) => n), YEARS = Array.from({ length: InheritanceID.longestNewMonths / 12 + 1 }, (_, n) => n);
/** One step of it, as HTML (`state`: `{ step, isFirst, payers, loaded, payer, most, trusted, reset, years, months, isTest }`). */
export function inheritanceCreateHtml(state) {
  const frame = (title, body, { back = null, next = "next", continueTitle = "Continue", enabled = true } = {}) => stepScreenHtml({ title, body, back, cancelTitle: "Cancel", continueTitle, continueOn: next, canContinue: enabled, className: "inh-create" });
  const explain = (text) => `<p class="inh-explain">${esc(text)}</p>`;
  if (state.step === "payer") {
    const most = state.most, list = state.payers.filter((payer) => BigInt(payer.balanceSompi) >= most);
    return frame("Backup", `<h3 class="ss-question">${esc(T.payerQuestion)}</h3><p class="inh-need">${esc(T.need(wholeKas(most)))}</p>${state.isFirst ? "" : explain(T.keepApart)}
      ${payerListHtml(list, state.loaded, state.payer)}`, { back: state.changingPayer ? "back" : null, enabled: list.some((payer) => payer.index === state.payer) });
  }
  if (state.step === "trusted") {
    const check = manager.trustedCheck(state.trusted, { reset: state.isFirst ? manager.resetCheck(state.reset).script : scriptOf(manager.resetAddress()) });
    return frame("Trusted Address", `<h3 class="ss-question">${esc(T.trustedQuestion)}</h3>${T.trustedNotes.map(explain).join("")}${addressFieldHtml("trusted", state.trusted, check.problem)}`, { back: "back", enabled: Boolean(check.script) });
  }
  if (state.step === "reset") {
    const check = manager.resetCheck(state.reset, state.trusted);
    return frame("Reset Address", `<h3 class="ss-question">${esc(T.resetQuestion)}</h3>${T.resetNotes.map(explain).join("")}${addressFieldHtml("reset", state.reset, check.problem, check.script && check.isOwn ? T.resetOwn : "")}`, { back: "back", enabled: Boolean(check.script) });
  }
  const limit = state.isTest ? InheritanceID.testMinutes : state.years * 12 + state.months, valid = state.isTest || (limit >= 1 && limit <= InheritanceID.longestNewMonths);
  const clock = InheritanceID.clock(limit);
  const select = (name, values, value, unit) => `<select class="inh-select" data-inh-field="${name}"${state.isTest ? " disabled" : ""}>${values.map((n) => `<option value="${n}"${n === value ? " selected" : ""}>${n} ${unit}${n === 1 ? "" : "s"}</option>`).join("")}</select>`;
  return frame("Inheritance Vaults", `<h3 class="ss-question">${esc(T.limitQuestion)}</h3>
    <div class="sk-card inh-wheels${state.isTest ? " off" : ""}">${select("years", YEARS, state.years, "year")}${select("months", MONTHS, state.months, "month")}</div>
    ${deps.isTestnet ? `<div class="sk-card inh-toggle"><span>${esc(T.testToggle)}</span><label class="switch-control"><input type="checkbox" data-inh-field="test" aria-label="${esc(T.testToggle)}"${state.isTest ? " checked" : ""}><span></span></label></div>` : ""}
    <div class="sk-card inh-limit">${limit < 1 && !state.isTest ? `<p class="inh-problem">${esc(T.atLeast)}</p>` : !valid ? `<p class="inh-problem">${esc(T.atMost)}</p>`
      : `<strong>${esc(inheritanceText.length(limit))}</strong><p>${esc(T.madeToday(inheritanceText.day(clock.now() + InheritanceID.firstDays(limit), clock)))}</p>`}</div>`, { back: "back", continueTitle: "Review", enabled: valid });
}
const scriptOf = (address) => (address ? manager.resetCheck(address).script || null : null);
function payerListHtml(list, loaded, picked) {
  if (!loaded) return '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span>Checking…</span>';
  // none holds enough: the way to Manage Addresses, where Kaspa is moved between them (K VaultPayerList, audit 2026-12-18)
  if (!list.length) return deps.openManageAddresses && deps.hasManageAddresses?.() !== false ? '<button type="button" class="ss-continue inh-manage" data-step="manage">Go to Manage Addresses</button>' : `<p class="inh-explain">${esc("No address holds enough yet.")}</p>`;
  // K's VaultPayerList, as Timed Vaults draws it: a card each, the check (filled when picked) first, then the name, the
  // balance under it and the address cut in the middle (audit 2026-12-18: a list with the check at the end)
  return `<div class="inh-payers">${list.map((payer) => `<button type="button" class="sk-card inh-payer${payer.index === picked ? " picked" : ""}" data-step="pick" data-index="${payer.index}" aria-pressed="${payer.index === picked}">
    <i>${payer.index === picked ? INHERITANCE_ICONS.check : INHERITANCE_ICONS.circle}</i><span class="inh-payer-copy"><strong>${esc(payer.label || `Address #${payer.index + 1}`)}</strong><b>${esc(ungroupedKas(payer.balanceSompi))}</b><code>${esc(middleCut(payer.address))}</code></span></button>`).join("")}</div>`;
}
function addressFieldHtml(name, value, problem, warning = "") {
  return `<textarea class="inh-field" data-inh-field="${name}" rows="2" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="${esc(`${deps.isTestnet ? "kaspatest" : "kaspa"}:…`)}">${esc(value)}</textarea>
    <span class="inh-field-buttons"><button type="button" class="sk-recipient-pill" data-step="paste" data-field="${name}">${SEND_ICONS.paste}<span>Paste</span></button>${deps.scanQr ? `<button type="button" class="sk-recipient-pill" data-step="scan" data-field="${name}">${SEND_ICONS.scan}<span>Scan QR</span></button>` : ""}</span>
    <p class="inh-problem" data-inh-problem${problem ? "" : " hidden"}>${esc(problem || "")}</p>${warning ? `<p class="inh-warn">${INHERITANCE_ICONS.warning}<span>${esc(warning)}</span></p>` : ""}`;
}
const cleanAddress = (text) => String(text || "").trim().split("?")[0].replace(/^(kaspa(test)?:)?/i, (prefix) => prefix.toLowerCase());

export function openInheritanceCreate() {
  if (!manager || manager.isComingSoon()) return;
  const state = { step: "payer", isFirst: !manager.hasSetup(), changingPayer: false, payers: [], loaded: false, payer: null, busyExtra: 0n, trusted: "", reset: "", years: 1, months: 0, isTest: false };
  state.most = manager.mostSompi(state.isFirst);
  let timer = null;
  const screen = presentStep("inheritance-create", {
    label: T.title, html: () => inheritanceCreateHtml(state),
    on: {
      pick: (button) => { state.payer = Number(button.dataset.index); screen.update(); },
      manage: () => { screen.close(); deps.openManageAddresses?.(); },
      next: () => {
        if (state.step === "payer") { go(state.changingPayer ? "review" : "trusted"); state.changingPayer = false; }
        else if (state.step === "trusted") go(state.isFirst ? "reset" : "limit");
        else if (state.step === "reset") go("limit");
        else go("review");
      },
      back: () => { if (state.step === "payer") { state.changingPayer = false; go("review"); } else go({ trusted: "payer", reset: "trusted", limit: state.isFirst ? "reset" : "trusted" }[state.step] || "payer"); },
      paste: async (button) => { try { const text = await navigator.clipboard.readText(); state[button.dataset.field] = cleanAddress(text); screen.update(); } catch { /* not allowed */ } },
      scan: async (button) => { const text = await deps.scanQr?.().catch(() => null); if (text) { state[button.dataset.field] = cleanAddress(text); screen.update(); } },
    },
    onInput: (event) => {
      const field = event.target.closest("[data-inh-field]");
      if (!field) return;
      const name = field.dataset.inhField;
      if (name === "test") state.isTest = field.checked; else if (name === "years" || name === "months") state[name] = Number(field.value); else state[name] = field.value.trim();
      if (name === "trusted" || name === "reset") patchField(); else screen.update();
    },
    mayClose: () => true,
    onClosed: () => clearInterval(timer),
  });
  // only Continue and the problem change while typing: the field keeps its place
  function patchField() {
    const html = inheritanceCreateHtml(state), template = document.createElement("template");
    template.innerHTML = html;
    const problem = template.content.querySelector("[data-inh-problem]"), now = screen.layer.querySelector("[data-inh-problem]");
    if (problem && now) { now.textContent = problem.textContent; now.hidden = problem.hidden; }
    const next = template.content.querySelector(".ss-continue"), button = screen.layer.querySelector(".ss-continue");
    if (next && button) button.disabled = next.disabled;
    const warning = template.content.querySelector(".inh-warn"), shown = screen.layer.querySelector(".inh-warn");
    if (Boolean(warning) !== Boolean(shown)) screen.update();
  }
  async function loadPayers() {
    if (state.step !== "payer" || !screen.open) return;
    state.payers = (await Promise.resolve(deps.payers?.()).catch(() => [])) || [];
    // the Trusted Address's coins, what tells it and the marker, and the Reset Address's the first time
    state.busyExtra = await manager.busyExtra(state.isFirst ? 33 : 21).catch(() => 0n);
    state.most = manager.mostSompi(state.isFirst) + state.busyExtra;
    state.loaded = true;
    screen.update();
  }
  function go(step) {
    if (step === "review") { review(); return; }
    state.step = step;
    screen.update();
    screen.layer.querySelector("[data-inh-field]")?.focus?.();
  }
  function review() {
    const limit = state.isTest ? InheritanceID.testMinutes : state.years * 12 + state.months;
    const trusted = manager.trustedCheck(state.trusted).script, reset = state.isFirst ? manager.resetCheck(state.reset, state.trusted).script : null;
    openPlan({
      make: async () => { if (!trusted || state.payer == null) throw new Error("That address doesn't hold enough. Pick another, or add Kaspa to it."); return manager.planCreate({ trusted, reset, months: limit, payerIndex: state.payer }); },
      onBack: () => {}, onChangeFrom: () => { state.changingPayer = true; state.step = "payer"; screen.update(); loadPayers(); },
      onDone: (plan, allSent) => { screen.close(); if (allSent && plan?.madeInheritance) openInheritanceReceive(plan.madeInheritance.raw); },
    });
  }
  timer = setInterval(loadPayers, 30_000); // every 10 s before (K audit 2026-12-20)
  loadPayers();
}

// MARK: - Kaspa in (K InheritanceReceiveView): the address changes with the end date, so it's worked out each time

export function inheritanceReceiveHtml(id, { deposit = null, problem = "" } = {}) {
  if (!deposit) return stepScreenHtml({ title: problem ? T.title : "Receive Kaspa", body: problem ? `<h3 class="ss-question">${esc(problem)}</h3>` : '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span>Finding its address…</span>', bar: "" });
  const balance = manager.balance(id);
  // K's AddressReceiveView, as Timed Vaults draws it: Done at the top right, the vault's name and balance, a white QR, the
  // address in full and "Tap anywhere to copy", the notes with their icons, + Add Kaspa (audit 2026-12-18)
  const note = (kind, icon, text) => `<span class="receive-note" data-kind="${kind}"><span class="receive-note-icon">${icon}</span><span>${esc(text)}</span></span>`;
  return stepScreenHtml({
    title: "Receive Kaspa", className: "inh-receive", back: null, cancelTitle: null,
    headRight: '<button type="button" class="ss-cancel" data-step="close">Done</button>',
    body: `<div class="inh-receive-top" data-step="copy" data-address="${esc(deposit.address)}" role="button" tabindex="0" aria-label="Copy the address"><strong class="inh-receive-name">${esc(inheritanceText.title(id))}</strong>${balance != null ? `<small class="inh-receive-balance">${esc(kas(balance))}</small>` : ""}
      <div class="inh-qr"><canvas width="512" height="512" data-inh-qr="${esc(deposit.address)}" role="img" aria-label="${esc(inheritanceText.title(id))}"></canvas></div>
      <code class="inh-receive-address">${esc(deposit.address)}</code><p class="inh-tap-hint">Tap anywhere to copy</p></div>
      <div class="receive-notes inh-receive-notes">${note("allowed", FILLED_MARKS.check, T.receiveOnly)}${note("info", FILLED_MARKS.info, INHERITANCE_TEXT.depositNote(inheritanceText.day(deposit.day, id.clock)))}${note("warning", FILLED_MARKS.octagonX, T.receiveChanges)}</div>`,
    bar: `<button type="button" class="ss-continue inh-add-kaspa" data-step="add">${INHERITANCE_ICONS.plus}<span>Add Kaspa</span></button>`,
  });
}
export function openInheritanceReceive(raw) {
  const id = new InheritanceID(raw);
  let deposit = null, problem = "", refresher = null;
  const screen = presentStep("inheritance-receive", {
    label: "Receive Kaspa", html: () => inheritanceReceiveHtml(id, { deposit, problem }),
    onPaint: (root) => { const canvas = root.querySelector("[data-inh-qr]"); if (canvas) Promise.resolve(deps.drawQr?.(canvas, canvas.dataset.inhQr)).catch(() => {}); },
    on: {
      copy: (button) => copy(button.dataset.address),
      // the address of this moment, not the one the sheet opened on: a check-in on another device moves it
      add: async () => {
        await manager.refresh().catch(() => {});
        if (resolving) await resolving; else if (moved()) await resolve();
        if (!screen.open || !deposit) return;
        deps.openSend?.({ prefillAddress: deposit.address, prefillName: inheritanceText.title(id), recipientIsFixed: true, onClosed: () => manager.refresh().then(() => screen.update()) });
      },
    },
    onClosed: () => { clearInterval(refresher); unsubscribe(); },
  });
  // what's held now ends on another day than the one shown (a check-in here or elsewhere, or the day turned): its address is
  // worked out again, never left up to be paid into
  const moved = () => Boolean(deposit) && manager.depositDay(id) != null && manager.depositDay(id) !== deposit.day;
  let resolving = null;
  function resolve() {
    resolving ??= (async () => {
      deposit = null; problem = "";
      screen.update();
      while (!deposit && screen.open) {
        try { deposit = await manager.depositAddress(id); problem = ""; } catch (error) {
          problem = userFacingError(error);
          screen.update();
          // for as long as this is up: its backup may take a moment to land, the network may be back in one (K audit 2026-12-31-2)
          do await new Promise((done) => setTimeout(done, 3_000)); while (document.hidden && screen.open);
        }
      }
      screen.update();
    })().finally(() => { resolving = null; });
    return resolving;
  }
  const unsubscribe = manager.subscribe(() => { if (screen.open && !resolving && moved()) resolve(); });
  refresher = setInterval(() => {
    if (document.hidden || resolving || !deposit) return;
    manager.refresh().then(() => { if (moved()) resolve(); else screen.update(); });
  }, 8_000);
  resolve();
}

// MARK: - What's left to an address that isn't in K (K InheritanceLookUpView)

export const inheritanceLookUpHtml = ({ text = "", problem = "", looking = false } = {}) => stepScreenHtml({
  title: T.title, continueTitle: "Look Up", continueOn: "look", canContinue: Boolean(text) && !looking, className: "inh-look-up",
  body: `<h3 class="ss-question">${esc(T.lookUpQuestion)}</h3><p class="inh-explain">${esc(T.lookUpNote)}</p>${addressFieldHtml("look", text, problem)}${looking ? '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span></span>' : ""}`,
});
export function openInheritanceLookUp() {
  const state = { text: "", problem: "", looking: false };
  const screen = presentStep("inheritance-look-up", {
    label: T.title, html: () => inheritanceLookUpHtml(state),
    onInput: (event) => {
      const field = event.target.closest("[data-inh-field='look']");
      if (!field) return;
      state.text = field.value.trim(); state.problem = "";
      const button = screen.layer.querySelector(".ss-continue"), problem = screen.layer.querySelector("[data-inh-problem]");
      if (button) button.disabled = !state.text || state.looking;
      if (problem) problem.hidden = true;
    },
    on: {
      paste: async () => { try { state.text = cleanAddress(await navigator.clipboard.readText()); screen.update(); } catch { /* not allowed */ } },
      scan: async () => { const text = await deps.scanQr?.().catch(() => null); if (text) { state.text = cleanAddress(text); screen.update(); } },
      look: async () => {
        state.looking = true; screen.update();
        try { await manager.lookUp(state.text); screen.close(); } catch (error) { state.problem = userFacingError(error); } finally { state.looking = false; if (screen.open) screen.update(); }
      },
    },
  });
}

// MARK: - History (K InheritanceHistoryView, InheritanceMoveRow)

const MOVE = {
  received: { title: "Received", icon: "down", sign: "+", tint: "in" }, checkedIn: { title: "Checked In", icon: "check", sign: "", tint: "accent" },
  claimed: { title: "Claimed", icon: "up", sign: "-", tint: "out" }, ended: { title: "Ended Early", icon: "up", sign: "-", tint: "out" },
};
export function inheritanceMoveRowHtml(move, showsVault = false) {
  const kind = MOVE[move.kind] || MOVE.received, vault = new InheritanceID(move.vault);
  const place = move.kind === "checkedIn" ? (move.day != null ? `Ends ${inheritanceText.day(move.day, vault.clock)}` : null) : move.kind === "claimed" ? "To Trusted Address" : move.kind === "ended" ? "To Reset Address" : null;
  // K: arrow.down / checkmark / arrow.up .circle.fill, the txid cut in the middle (audit 2026-12-18)
  const txId = String(move.txId || "");
  return `<button type="button" class="inh-move ${kind.tint}" data-step="tx" data-tx="${esc(txId)}" aria-description="View in Explorer"><span class="inh-move-icon">${FILLED_MARKS[kind.icon]}</span>
    <span class="inh-move-copy"><strong>${esc(kind.title)}</strong>${showsVault ? `<small class="inh-move-vault">${esc(inheritanceText.title(vault))}</small>` : ""}${place ? `<small>${esc(place)}</small>` : ""}<code class="inh-move-tx"><span class="sk-mid-head">${esc(txId.slice(0, -10))}</span><span class="sk-mid-tail">${esc(txId.slice(-10))}</span></code>${move.at ? `<small>${esc(dateTime(move.at))}</small>` : ""}</span>
    <span class="inh-move-amount">${esc(`${kind.sign}${plainKas(move.sompi)} ${KAS_UNIT}`)}${INHERITANCE_ICONS.open}</span></button>`;
}
export function inheritanceHistoryHtml(id, { loading = false, incomplete = false } = {}) {
  const moves = manager.moves(id), trusted = manager.trustedAddress(id), day = manager.endDay(id), made = manager.contract(id), current = day != null && made ? made.address(day) : null;
  const list = loading && !moves.length ? '<div class="sk-card inh-moves"><span class="inh-moves-loading"><span class="sk-spinner" aria-hidden="true"></span></span></div>'
    : !moves.length && incomplete ? '<p class="inh-explain">Could not load transactions.</p><button type="button" class="inh-link" data-step="reload">Try Again</button>'
      : !moves.length ? '<p class="inh-explain">No transactions yet.</p>'
        : `<div class="sk-card inh-moves">${loading ? '<span class="inh-moves-loading"><span class="sk-spinner" aria-hidden="true"></span></span>' : incomplete ? '<p class="inh-warn">Some transactions could not be loaded. Pull to refresh to try again.</p>' : ""}${moves.map((move) => inheritanceMoveRowHtml(move)).join("")}</div>`;
  return stepScreenHtml({
    title: "History", back: "close", cancelTitle: null, bar: "", className: "inh-history",
    // K's InheritanceHistoryView: the balance card (name, where its Kaspa is now, the amount), the Trusted Address row
    // (its icon, the address, copy at the right), then the list with its spinner on top (audit 2026-12-18)
    body: `${vaultBalanceCardHtml(inheritanceText.title(id), current, kas(manager.balance(id) ?? 0n))}
      ${trusted ? `<button type="button" class="sk-card inh-trusted" data-step="copy" data-address="${esc(trusted)}" aria-label="Copy Address"><span class="inh-trusted-icon">${INHERITANCE_ICONS.trustedFill}</span><span class="inh-party-copy"><strong>Trusted Address</strong><code class="inh-address">${esc(trusted)}</code><small>Where this vault goes if you stop checking in.</small></span><span class="inh-trusted-copy">${INHERITANCE_ICONS.copy}</span></button>` : ""}
      ${list}`,
  });
}
/** K's KaspaAddressBalanceCard: its name, the address in full, the amount large. */
export const vaultBalanceCardHtml = (label, address, amount) => `<div class="address-balance-card vault-balance-card"><p class="address-balance-card-label">${esc(label)}</p>${address ? `<code class="address-balance-card-address">${esc(address)}</code>` : ""}<p class="address-balance-card-amount">${esc(amount)}</p></div>`;
export function openInheritanceHistory(raw) {
  const id = new InheritanceID(raw), state = { loading: true, incomplete: false };
  const screen = presentStep("inheritance-history", {
    label: "History", page: true, html: () => inheritanceHistoryHtml(id, state),
    on: { tx: (button) => openTx(button.dataset.tx), copy: (button) => copy(button.dataset.address), reload: () => load() },
    onClosed: () => unsubscribe(),
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  async function load() { state.loading = true; screen.update(); state.incomplete = !(await manager.readHistory(id)); state.loading = false; screen.update(); }
  load();
}

// MARK: - Details, the backup, and Vault Addresses

export function inheritanceDetailsHtml() {
  const reset = manager.resetAddress(), moves = manager.allMoves();
  return stepScreenHtml({
    title: "Inheritance Vault Details", back: "close", cancelTitle: null, bar: "", className: "inh-details",
    body: `${manager.needsBackup() ? backupCardHtml() : ""}${reset ? `<div class="sk-card inh-reset-card"><span class="address-card-head"><span class="inh-party-icon">${INHERITANCE_ICONS.back}</span><strong>Reset Address</strong><button type="button" class="inh-icon-button" data-step="copy" data-address="${esc(reset)}" aria-label="Copy Address">${INHERITANCE_ICONS.copy}</button></span><code class="inh-address">${esc(reset)}</code><small>${esc(T.resetCardNote)}</small></div>` : ""}
      ${manager.hasSetup() ? `<button type="button" class="gift-row inh-backup-link" data-step="backup"><span class="gift-row-icon">${INHERITANCE_ICONS.driveCheck}</span><span class="gift-row-copy"><strong>Vault Backup</strong><small>${esc(T.backupLinkNote)}</small></span>${INHERITANCE_ICONS.chevron}</button>` : ""}
      <h3 class="covenant-heading">History</h3>${moves.length ? `<div class="sk-card inh-moves">${moves.map((move) => inheritanceMoveRowHtml(move, true)).join("")}</div>` : '<p class="inh-explain">No history yet.</p>'}`,
  });
}
export function openInheritanceDetails() {
  const screen = presentStep("inheritance-details", {
    label: "Inheritance Vault Details", page: true, html: inheritanceDetailsHtml,
    on: { copy: (button) => copy(button.dataset.address), backup: () => openInheritanceBackup(), repair: () => openInheritanceRepair(), tx: (button) => openTx(button.dataset.tx) },
    onClosed: () => unsubscribe(),
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  (async () => { for (const id of manager.vaults()) await manager.readHistory(id); })();
}
export function inheritanceBackupHtml(lines, { failed = false, opened = new Set() } = {}) {
  const body = lines ? `<div class="sk-card inh-balance"><small>Kept on Chain</small><strong>${esc(kas(lines.reduce((total, line) => total + line.sompi, 0n)))}</strong><p>${esc(T.backupNote)}</p></div>
    ${lines.length ? "" : '<p class="inh-explain">No vault backup yet.</p>'}${lines.map((line) => {
      const isOpen = line.coins.length === 1 || opened.has(line.id);
      return `<div class="sk-card inh-backup-line"><span class="address-card-head"><span class="inh-party-icon">${line.kind === "reset" ? INHERITANCE_ICONS.back : INHERITANCE_ICONS.hourglass}</span><span class="inh-party-copy"><strong>${esc(line.kind === "reset" ? "Reset Address" : inheritanceText.title(line.vault))}</strong><small>${esc(line.kind === "reset" ? T.backupReset : T.backupVault)}</small></span><span>${esc(kas(line.sompi))}</span></span>
        ${line.coins.length > 1 ? `<button type="button" class="inh-link" data-step="open-line" data-line="${esc(line.id)}">${line.coins.length} addresses</button>` : ""}
        ${isOpen ? line.coins.map((coin) => `<button type="button" class="inh-tx" data-step="address" data-address="${esc(coin.address)}"><code>${esc(coin.address)}</code>${line.coins.length > 1 ? `<small>${esc(kas(coin.sompi))}</small>` : ""}${INHERITANCE_ICONS.open}</button>`).join("") : ""}</div>`;
    }).join("")}`
    : failed ? '<p class="inh-explain">No Kaspa node answered. Try again in a moment.</p><button type="button" class="inh-link" data-step="reload">Try Again</button>' : '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span></span>';
  return stepScreenHtml({ title: "Vault Backup", back: "close", cancelTitle: null, bar: "", className: "inh-backup", body });
}
export function openInheritanceBackup() {
  let lines = null, failed = false;
  const opened = new Set();
  const screen = presentStep("inheritance-backup", {
    label: "Vault Backup", html: () => inheritanceBackupHtml(lines, { failed, opened }),
    on: { reload: () => load(), address: (button) => openAddress(button.dataset.address), "open-line": (button) => { const line = button.dataset.line; if (opened.has(line)) opened.delete(line); else opened.add(line); screen.update(); } },
  });
  async function load() { failed = false; screen.update(); const found = await manager.backupLines(); if (found) lines = found; else failed = lines == null; screen.update(); }
  load();
}

/** One vault's addresses (K VaultAddressList): what holds Kaspa, then all of them. */
export function inheritanceAddressListHtml(title, { lines = [], held = null, checking = false, problem = "", back = "close" } = {}) {
  const holding = lines.filter((line) => held?.has(line.address));
  const row = (line) => `<button type="button" class="inh-address-row" data-step="address" data-address="${esc(line.address)}"><span class="inh-address-top"><strong>${esc(line.title)}</strong>${line.state === "current" ? '<em class="current">Current</em>' : ""}${held?.has(line.address) ? `<span>${esc(kas(held.get(line.address)))}</span>` : ""}</span><code>${esc(line.address)}</code></button>`;
  return stepScreenHtml({
    title, back, cancelTitle: null, bar: "", className: "inh-addresses",
    body: `<div class="sk-card inh-balance">${checking ? '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span>Checking…</span>' : problem ? `<p class="inh-problem">${esc(problem)}</p><button type="button" class="inh-link" data-step="reload">Try Again</button>` : `<strong>${esc(kas(holding.reduce((total, line) => total + held.get(line.address), 0n)))}</strong>`}<p>${esc(T.vaultAddressesNote)}</p></div>
      ${holding.length ? `<h3 class="covenant-heading">Holding Kaspa</h3><div class="sk-card inh-address-list">${holding.map(row).join("")}</div>` : ""}
      <h3 class="covenant-heading">All Addresses</h3><div class="sk-card inh-address-list">${lines.map(row).join("")}</div>`,
  });
}
/** Vault Addresses (K Vault Options > Vault Addresses): which vault first when there are several. */
export function openInheritanceAddresses() {
  const vaults = manager.vaults();
  if (vaults.length === 1) { openAddressList(vaults[0]); return; }
  presentStep("inheritance-addresses", {
    label: "Vault Addresses", page: true,
    html: () => stepScreenHtml({ title: "Vault Addresses", back: "close", cancelTitle: null, bar: "", body: vaults.map((id) => `<button type="button" class="gift-row" data-step="vault" data-vault="${id.raw}"><span class="gift-row-copy"><strong>${esc(inheritanceText.title(id))}</strong></span>${INHERITANCE_ICONS.chevron}</button>`).join("") }),
    on: { vault: (button) => openAddressList(new InheritanceID(Number(button.dataset.vault))) },
  });
}
function openAddressList(id) {
  const state = { lines: [], held: null, checking: true, problem: "" };
  const screen = presentStep("inheritance-address-list", {
    label: inheritanceText.title(id), page: true, html: () => inheritanceAddressListHtml(inheritanceText.title(id), state),
    on: { address: (button) => openAddress(button.dataset.address), reload: () => check() },
  });
  async function check() {
    state.checking = true; screen.update();
    try { state.held = await manager.addressBalances(id); state.problem = ""; state.lines = manager.addressLines(id); } catch (error) { state.problem = userFacingError(error); }
    state.checking = false; screen.update();
  }
  setTimeout(() => { state.lines = manager.addressLines(id); screen.update(); check(); }, 0);
}

// MARK: - Back Up Again, and Reset

export function openInheritanceRepair() {
  const state = { payers: [], loaded: false, payer: null };
  const need = () => { const missing = manager.missingSompi(); return missing > 100_000_000n ? missing : 100_000_000n; };
  const screen = presentStep("inheritance-repair", {
    label: "Back Up Again",
    html: () => stepScreenHtml({ title: "Back Up Again", continueTitle: "Review", continueOn: "review", canContinue: state.payer != null, body: `<p class="inh-need">${esc(T.need(wholeKas(need())))}</p>${payerListHtml(state.payers.filter((payer) => BigInt(payer.balanceSompi) >= need()), state.loaded, state.payer)}` }),
    on: {
      pick: (button) => { state.payer = Number(button.dataset.index); screen.update(); },
      manage: () => { screen.close(); deps.openManageAddresses?.(); },
      review: () => openPlan({ make: () => manager.planRepair(state.payer), onBack: () => {}, onDone: () => { screen.close(); manager.run(); } }),
    },
  });
  (async () => { state.payers = (await Promise.resolve(deps.payers?.()).catch(() => [])) || []; state.loaded = true; screen.update(); })();
}
export function inheritanceResetHtml({ understands = false } = {}) {
  const own = manager.vaults(), isClear = own.every((id) => manager.balance(id) === 0n);
  return stepScreenHtml({
    title: "Reset Inheritance Vaults", continueTitle: "Continue", continueOn: "review", canContinue: isClear && understands, className: "inh-reset",
    body: `<h3 class="ss-question">${isClear ? "Ready to Reset" : "Move All Kaspa Out First"}</h3>
      ${own.length ? `<div class="sk-card inh-reset-list">${own.map((id) => { const balance = manager.balance(id), clear = balance === 0n; return `<div class="inh-reset-row${clear ? " clear" : ""}"><span class="inh-step-mark">${clear ? INHERITANCE_ICONS.check : INHERITANCE_ICONS.warning}</span><span class="inh-party-copy"><strong>${esc(inheritanceText.title(id))}</strong>${clear ? "" : `<small>${esc(T.useEndEarly)}</small>`}</span><span>${esc(balance == null ? "--" : kas(balance))}</span></div>`; }).join("")}</div>` : ""}
      <p class="sk-card inh-point">${INHERITANCE_ICONS.back}<span>${esc(T.resetPoint)}</span></p>
      <div class="inh-loss"><p class="inh-loss-head">${INHERITANCE_ICONS.warning}<span><strong>${esc(T.lossTitle)}</strong>${esc(T.lossNote)}</span></p>
      ${isClear ? `<label class="inh-loss-tick"><input type="checkbox" data-inh-field="understands"${understands ? " checked" : ""}><span>${esc(T.lossTick)}</span></label>` : ""}</div>`,
  });
}
export function openInheritanceReset() {
  const state = { understands: false };
  const screen = presentStep("inheritance-reset", {
    label: "Reset Inheritance Vaults", html: () => inheritanceResetHtml(state),
    onInput: (event) => { if (event.target.closest("[data-inh-field='understands']")) { state.understands = event.target.checked; screen.update(); } },
    on: { review: () => openPlan({ make: () => manager.planReset(), onBack: () => {}, onDone: () => screen.close() }) },
    onClosed: () => unsubscribe(),
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  manager.lookAgain();
}
