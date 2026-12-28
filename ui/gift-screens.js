// Kaspa Gifts' screens (K 7d1617b9 KaspaGiftViews.swift, owner 2026-12-04): Wallet's list of every gift given, one gift
// with its QR code and link, receiving one, and a gift link opened anywhere. Giving is Send Kaspa's (ui/app.js, `gift`).
import { presentStep, stepScreenHtml, escapeText as esc } from "./step-screen.js";
import { GIFT_LIFETIMES, GIFT_LONGEST, GIFT_SHORTEST, giftQuarter, parseGiftLink, giftLinkPreview } from "../engine/kaspa-gift.js";
import { isGiftOver } from "./gift-manager.js";
import { formatSompiPlain } from "./send-kaspa-components.js";
import { KAS_UNIT } from "../engine/network.js";
import { userFacingError } from "./dialogs.js";
import { askInPanel } from "./action-menu.js";
import { scanQrCode } from "./qr-scan.js";
import { kaspaCoinIconHtml } from "./kusdt-icons.js";
import { kDateText } from "./date-text.js";

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
export const GIFT_ICON = icon('<path d="M4 11.5h16V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM3 7.5h18v4H3zM12 7.5V21"/><path d="M12 7.5C9 7.5 7 6.2 7 4.7A2 2 0 0 1 9 2.8c2 0 3 2.2 3 4.7Zm0 0c3 0 5-1.3 5-2.8a2 2 0 0 0-2-1.9c-2 0-3 2.2-3 4.7Z"/>');
// K's gift.fill, large, on the empty page (audit 2026-12-18: Desktop drew the outline)
const GIFT_FILLED = '<svg viewBox="0 0 24 24" aria-hidden="true" class="gift-filled"><path d="M12 7.2C10.4 3.6 6.3 3.8 6.6 6.2c.2 1.5 2.6 1.9 5.4 1z" style="fill:none;stroke:currentColor;stroke-width:1.7"/><path d="M12 7.2c1.6-3.6 5.7-3.4 5.4-1-.2 1.5-2.6 1.9-5.4 1z" style="fill:none;stroke:currentColor;stroke-width:1.7"/><rect x="2.8" y="7.6" width="18.4" height="4.4" rx="1.2" style="fill:currentColor;stroke:none"/><path d="M4.2 13h15.6v6.6a1.6 1.6 0 0 1-1.6 1.6H5.8a1.6 1.6 0 0 1-1.6-1.6z" style="fill:currentColor;stroke:none"/><path d="M12 7.6v13.6" style="fill:none;stroke:var(--bg, #000);stroke-width:1.6"/></svg>';
const ICONS = {
  gift: GIFT_ICON, check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'), back: icon('<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="m8 4.5-4.5 4.5L8 13.5"/>'), close: icon('<path d="m6 6 12 12M18 6 6 18"/>'),
  up: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'), down: icon('<path d="M12 5v14M6 13l6 6 6-6"/>'), copy: icon('<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>'),
  chevron: icon('<path d="m9 5 7 7-7 7"/>'),
};
const kas = (sompi) => `${formatSompiPlain(sompi)} ${KAS_UNIT}`;

let deps = {}, manager = null;
/** `deps`: manager; drawQr(canvas, text); copyText(text); showToast(text, options); explorerTxUrl(txId); account();
 *  openSend(): Gift Kaspa; log(text). */
export function initGiftScreens(dependencies) { deps = dependencies; manager = deps.manager; }

// MARK: - Words

const dated = (ms, options) => kDateText(ms, options);
/** "Friday, December 11 at 3:00 PM" */
export const giftDay = (ms) => dated(ms, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
/** With the time when it's close. */
export const giftShortDay = (ms) => dated(ms, { month: "short", day: "numeric", ...(Math.abs(ms - Date.now()) < 2 * 86_400_000 ? { hour: "numeric", minute: "2-digit" } : {}) });
export function giftLength(ms) {
  const [count, unit] = ms >= 30 * 86_400_000 ? [1, "Month"] : ms === 7 * 86_400_000 ? [1, "Week"] : ms >= 86_400_000 ? [Math.round(ms / 86_400_000), "Day"]
    : ms >= 3_600_000 ? [Math.round(ms / 3_600_000), "Hour"] : [Math.round(ms / 60_000), "Minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
/** When it's yours again: its end, and the few minutes the network takes to let it go back (`isExpired`), the same on
 *  every screen (K audit 2026-12-06 L4). */
export const giftYoursAgainAt = (expiresAt) => Number(expiresAt) + 180_000;
export const giftReturnsText = (expiresAt) => `Not opened by ${giftDay(giftYoursAgainAt(expiresAt))}, it's yours again.`;
/** A gift of one's own, in a line. */
export function giftLine(item, state) {
  if (state.kind === "unknown") return "Checking…";
  if (state.kind === "empty") return "On its way…";
  if (state.kind === "waiting") return manager.isExpired(item.expiresAt) ? "Not opened. It's coming back to you." : `Not opened yet. Yours again on ${giftShortDay(giftYoursAgainAt(item.expiresAt))}.`;
  return state.kind === "opened" ? "Opened" : "Yours again";
}
/** Under Kaspa Gifts on Wallet: what's still waiting, else how many were given. */
export const giftsSquareText = () => { const locked = manager.lockedSompi(); return locked > 0n ? kas(locked) : String(manager.sent().length); };

// MARK: - The QR code and its link

/** Its Kaspa isn't in a block yet, so nobody can open it (K 47463893 KaspaGiftQR, owner 2026-12-17): Raise the Fee. */
function raiseFeeCardHtml(address) {
  const id = address ? deps.waitingSendTo?.(address) : null;
  return id ? `<button type="button" class="sk-card gift-raise-fee" data-step="raise-fee" data-slow-id="${esc(id)}">${HOURGLASS}<span><strong>Raise the Fee</strong><small>This payment is still waiting. A higher fee sends it sooner.</small></span>${CHEVRON}</button>` : "";
}
const HOURGLASS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/></svg>';
const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
/** For someone beside you with K, and for anyone else. `paintGiftQr` draws it. */
export const qrHtml = (link, copied, { label = "Gift Link", note = "Scan it in K with Transact > Receive > Kaspa Gift, or send the link: it works without K too. The first to open it gets the Kaspa." } = {}) => `
  <div class="gift-qr" data-gift-qr="${esc(link.url)}"><canvas width="480" height="480" role="img" aria-label="${esc(label)}"></canvas></div>
  <p class="gift-note">${esc(note)}</p>
  <button type="button" class="ss-continue gift-copy" data-step="copy">${copied ? ICONS.check : ICONS.copy}<span>${copied ? "Copied" : "Copy Link"}</span></button>`;
export function paintGiftQr(root) {
  const box = root.querySelector("[data-gift-qr]");
  if (box) Promise.resolve(deps.drawQr(box.querySelector("canvas"), box.dataset.giftQr)).catch((error) => deps.log?.(`Gift QR failed: ${error?.message || error}`));
}
/** Follows a screen's gift: asks every few seconds until it's over. */
function follow(screen, gift) {
  let timer = 0;
  let looks = 0;
  const ask = async () => {
    // a window out of sight asks nothing; it looks again once it's back
    if (typeof document !== "undefined" && document.hidden) { if (screen.open) timer = window.setTimeout(ask, 5_000); return; }
    looks += 1;
    const state = await manager.refresh(gift);
    if (!screen.open) return;
    screen.update();
    // unknown or not yet funded: every 3 s at first, then slower, at most once a minute, as an invite's screen (K
    // 1c54aa68, audit 2026-12-10 M11: it asked every 3 s for as long as it stayed open)
    if (!isGiftOver(state)) timer = window.setTimeout(ask, state.kind === "unknown" || state.kind === "empty" ? Math.min(60, looks < 10 ? 3 : looks * 2) * 1000 : 15_000);
  };
  const unsubscribe = manager.subscribe(() => screen.update());
  ask();
  return () => { window.clearTimeout(timer); unsubscribe(); };
}
export function copier(screen, text) {
  let copied = 0;
  return {
    get copied() { return copied > 0; },
    async run() {
      try { await deps.copyText(text()); } catch { deps.showToast("Couldn't copy it.", { style: "error" }); return; }
      copied += 1; screen().update();
      window.setTimeout(() => { copied -= 1; screen().update(); }, 2_000);
    },
  };
}

// MARK: - Wallet's Kaspa Gifts

const HAND = icon('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M11 10V4a1.5 1.5 0 0 1 3 0v6"/><path d="M14 10V5.5a1.5 1.5 0 0 1 3 0V13"/><path d="M17 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.3 14a1.5 1.5 0 0 1 2.3-1.9L8 13.5"/>');
const SCAN = icon('<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><rect x="8" y="8" width="8" height="8" rx="1.5"/>');
const TRAY = icon('<path d="M3.5 13.5 6 5.5h12l2.5 8V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/><path d="M3.5 13.5H9a3 3 0 0 0 6 0h5.5"/>');
/** What Wallet's Kaspa Gifts opens on (K b4ca4a7b KaspaGiftsHomeView, owner 2026-12-05): send a gift or receive one,
 *  your gift request link, and the gifts you've given under them. `deps.openGiftRequests` / `deps.waitingRequests` are
 *  Gift Requests'. */
export function openGifts() {
  if (!deps.account()) return;
  const row = (step, iconHtml, title, subtitle) => `<button type="button" class="gift-row" data-step="${step}"><span class="gift-row-icon">${iconHtml}</span><span class="gift-row-copy"><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></span>${ICONS.chevron}</button>`;
  const screen = presentStep("gifts-home", {
    label: "Kaspa Gifts", page: true,
    html() {
      const waiting = deps.waitingRequests?.() || 0, given = manager.sent().length, locked = manager.lockedSompi();
      return stepScreenHtml({
        title: "Kaspa Gifts", back: "close", cancelTitle: null, className: "gifts-page",
        body: `<h3 class="ss-question">What do you want to do?</h3>
          ${row("give", ICONS.gift, "Send a Kaspa Gift", "A link or QR code with Kaspa in it. The first to open it gets it.")}
          ${row("receive", SCAN, "Receive a Kaspa Gift", "Scan or paste a gift someone gave you.")}
          ${deps.openGiftRequests ? row("requests", HAND, "Share Your Referral Link", waiting ? `A permanent link for others to request a gift from you. ${waiting} waiting for you.` : "A permanent link for others to request a gift from you.") : ""}
          <h3 class="ss-question gifts-given-head">Gifts You've Given</h3>
          ${row("given", TRAY, given ? `${given} Given` : "None Yet", locked > 0n ? `${kas(locked)} waiting to be opened` : "Each gift shows here until it's opened, or yours again.")}`,
        bar: "",
      });
    },
    on: { give: () => deps.openSend(), receive: () => receiveGift(), requests: () => deps.openGiftRequests?.(), given: () => openGiftsGiven() },
    onClosed: () => { unsubscribe(); unsubscribeRequests?.(); },
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  const unsubscribeRequests = deps.subscribeRequests?.(() => screen.update());
  manager.run();
  return screen;
}

/** Every gift given, with what's still waiting to be opened: on Kaspa Gifts, under Covenants (K 52d9b709
 *  GivenGiftsSection; on the Referral Link screen for a day before). Each row is `data-step="gift"` with its address: openGift() shows it. */
export function givenGiftsSectionHtml() {
  const gifts = manager.sent();
  const rowHtml = (item) => {
    const state = manager.state(item.address), over = isGiftOver(state);
    return `<button type="button" class="gift-row${over ? " over" : ""}" data-step="gift" data-address="${esc(item.address)}">
      <span class="gift-row-icon">${state.kind === "opened" ? ICONS.check : state.kind === "returned" ? ICONS.back : GIFT_FILLED}</span>
      <span class="gift-row-copy"><strong>${esc(kas(state.sompi ?? item.amountSompi))}</strong><small>${esc(giftLine(item, state))}</small></span>
      <span class="gift-row-date">${esc(dated(item.createdAt, { month: "short", day: "numeric" }))}</span>${ICONS.chevron}</button>`;
  };
  return gifts.length ? `<div class="sk-card gift-total"><span>Waiting to Be Opened</span><strong>${manager.isChecking() ? "--" : esc(kas(manager.lockedSompi()))}</strong></div>${gifts.map(rowHtml).join("")}`
    : `<div class="gift-empty">${GIFT_FILLED}<strong>No Gifts Yet</strong><p>Give one with Send. It shows here until it's opened, or yours again.</p></div>`;
}

/** Kaspa Gifts, under Covenants (K 52d9b709 KaspaGiftsView, owner 2026-12-07: a gift is a covenant, so its Kaspa is
 *  seen there): every gift given, and how much is still out there. */
export function openGiftsGiven() {
  if (!deps.account()) return;
  const screen = presentStep("gifts", {
    label: "Kaspa Gifts", page: true,
    html() {
      return stepScreenHtml({
        title: "Kaspa Gifts", back: "close", cancelTitle: null, className: "gifts-page",
        body: givenGiftsSectionHtml(),
        bar: `<button type="button" class="ss-continue gift-bar" data-step="send">${ICONS.up}<span>Send</span></button><button type="button" class="ss-continue gift-bar quiet" data-step="receive">${ICONS.down}<span>Receive</span></button>`,
      });
    },
    on: { gift: (button) => openGift(button.dataset.address), send: () => deps.openSend(), receive: () => receiveGift() },
    onClosed: () => { window.clearInterval(timer); unsubscribe(); },
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  const timer = window.setInterval(() => { if (!document.hidden) manager.run(); }, 20_000);
  manager.run();
}
/** One gift given: its QR code and link again for as long as it opens something, and taking it back early. `isNew`: the
 *  end of giving it, straight from the swipe. */
export function openGift(address, { isNew = false } = {}) {
  const item = () => manager.given(address);
  if (!item()) return;
  const link = manager.ownLink(item().expiresAt);
  let problem = "";
  const copy = copier(() => screen, () => link.url);
  const screen = presentStep("gift", {
    label: "Kaspa Gift", mayClose: () => !manager.isBusy(address),
    html() {
      const gift = item(), state = manager.state(address), isBusy = manager.isBusy(address);
      if (!gift) return "";
      const canTakeBack = !isNew && state.kind === "waiting";
      return stepScreenHtml({
        title: isNew ? "Your Gift Is Ready" : "Kaspa Gift", cancelTitle: null, className: "gift-detail",
        body: `<strong class="gift-amount">${esc(kas(state.sompi ?? gift.amountSompi))}</strong>
          <p class="gift-line">${esc(isNew && !isGiftOver(state) ? giftReturnsText(gift.expiresAt) : giftLine(gift, state))}</p>
          ${link && !isGiftOver(state) ? `${raiseFeeCardHtml(address)}${qrHtml(link, copy.copied)}` : ""}
          ${isNew ? '<p class="gift-note">You\'ll find it again in Wallet > Covenants > Kaspa Gifts.</p>' : ""}
          ${problem ? `<p class="field-error gift-problem" role="alert">${esc(problem)}</p>` : ""}
          ${!isNew && gift.txId ? `<a class="gift-explorer" href="${esc(deps.explorerTxUrl(gift.txId))}" target="_blank" rel="noopener noreferrer">View in Explorer</a>` : ""}`,
        bar: `${canTakeBack ? `<button type="button" class="ss-bar-cancel" data-step="take-back"${isBusy ? " disabled" : ""}>Take It Back</button>` : ""}<button type="button" class="ss-continue" data-step="close"${isBusy ? " disabled" : ""}>${isBusy ? "Taking It Back…" : "Done"}</button>`,
      });
    },
    onPaint: paintGiftQr,
    on: {
      copy: () => copy.run(),
      "raise-fee": (button) => deps.openRaiseFee?.(button.dataset.slowId),
      "take-back": async () => {
        const answer = await askInPanel({
          title: "Take This Gift Back?", note: "Its link and QR code stop working, and the Kaspa goes to your Chatting Address.",
          choices: [{ id: "yes", title: "Take It Back", icon: ICONS.back }, { id: "no", title: "Cancel", icon: ICONS.close }],
        });
        if (answer !== "yes" || !screen.open) return;
        problem = "";
        try { await manager.open(link); } catch (error) { problem = userFacingError(error); }
        screen.update();
      },
    },
    onClosed: () => stop(),
  });
  const stop = link ? follow(screen, link.gift) : () => {};
}

// MARK: - Receiving one

const linkIn = (text) => parseGiftLink((/(?:https?:\/\/[^\s<>"']+|kachat:\/\/[^\s<>"']+)/i.exec(String(text || "")) || [""])[0].replace(/[.,;:!?)\]}'"]+$/, ""));
/** The camera on the gift's QR code, or its link pasted, then the gift itself. */
export async function receiveGift() {
  const found = await scanQrCode({
    title: "Receive Kaspa Gift", hint: "Scan the gift's QR code, or paste its link", manualTitle: "Paste it instead", manualLabel: "Gift link", manualPlaceholder: "https://share.kdigitalfreedom.app/gift/open#…",
    // an invite's link is a gift's with another code (K 7e0a520b)
    validate: (text) => (linkIn(text) || deps.inviteIn?.(text) ? null : "This isn't a Kaspa gift."),
  });
  const link = found && linkIn(found);
  if (link) openGiftLink(link);
  else if (found && deps.inviteIn?.(found)) deps.openInvite(deps.inviteIn(found));
}
/** A gift link clicked anywhere, or its QR code scanned: the gift, and Open. The one who made it can take it back here
 *  before its day. `onDone(leftUnopened)`: in a new account's Setup Guide (K d866f750 WelcomeGuideView.Step.gift), called
 *  as it closes; left unopened, the guide brings it back once it's done. */
export function openGiftLink(link, { onDone = null } = {}) {
  if (!deps.account()) return;
  const { gift } = link, { address } = gift, isOwn = gift.senderAddress === deps.account();
  let problem = "";
  // who gave it (K 68c27b0d, owner 2026-12-07: never just "Someone"): your name for them, else "@name" once confirmed on
  // chain; the giver's address is in the gift's own script
  let giverName = null;
  const amount = (state) => ((state.kind === "opened" && (isOwn || manager.wasOpenedHere(address))) || (isOwn && (state.kind === "returned" || state.kind === "waiting")) ? state.sompi : null);
  const line = ({ kind }) => {
    if (kind === "unknown") return "Checking…";
    if (kind === "empty") return "This gift is still on its way. Give it a moment.";
    if (kind === "waiting") return isOwn ? "This is your own gift link. Nobody has opened it yet." : giverName ? `${giverName} sent you a Kaspa gift.` : "Someone sent you a Kaspa gift.";
    if (kind === "opened") return isOwn ? "Opened" : manager.wasOpenedHere(address) ? "It's yours. It's on your Chatting Address." : "This gift has already been opened.";
    return isOwn ? "It's yours again." : "This gift wasn't opened in time, so it went back.";
  };
  const screen = presentStep("gift-link", {
    label: "Kaspa Gift", mayClose: () => !manager.isBusy(address),
    html() {
      const state = manager.state(address), isBusy = manager.isBusy(address), sompi = amount(state);
      return stepScreenHtml({
        title: "Kaspa Gift", cancelTitle: null, className: "gift-open",
        // the giver's picture on the gift, their own or the default one
        body: `<span class="gift-badge${state.kind === "opened" ? " opened" : ""}">${state.kind === "opened" ? kaspaCoinIconHtml(104) : GIFT_FILLED}${isOwn ? "" : `<span class="gift-giver">${deps.giverAvatarHtml?.(gift.senderAddress) || ""}</span>`}</span>
          ${sompi == null ? "" : `<strong class="gift-amount big">${esc(kas(sompi))}</strong>`}
          <p class="gift-line${sompi == null ? " alone" : ""}">${esc(line(state))}</p>
          ${problem ? `<p class="field-error gift-problem" role="alert">${esc(problem)}</p>` : ""}`,
        bar: state.kind === "waiting"
          ? `<button type="button" class="ss-bar-cancel" data-step="close"${isBusy ? " disabled" : ""}>Cancel</button><button type="button" class="ss-continue" data-step="open"${isBusy ? " disabled" : ""}>${isBusy ? "Opening…" : isOwn ? "Take It Back" : "Open"}</button>`
          : `<button type="button" class="ss-continue" data-step="close">${isGiftOver(state) ? "Done" : "Close"}</button>`,
      });
    },
    on: {
      open: async () => {
        // your own gift's link: Take It Back asks first, as the gift's own screen does (K 1c54aa68, audit 2026-12-10-4 M4)
        if (isOwn) {
          const answer = await askInPanel({
            title: "Take This Gift Back?", note: "Its link and QR code stop working, and the Kaspa goes to your Chatting Address.",
            choices: [{ id: "yes", title: "Take It Back", icon: ICONS.back }, { id: "no", title: "Cancel", icon: ICONS.close }],
          });
          if (answer !== "yes" || !screen.open) return;
        }
        problem = "";
        try { await manager.open(link); } catch (error) { problem = userFacingError(error); await manager.refresh(gift); }
        screen.update();
      },
    },
    onClosed: () => { stop(); onDone?.(!isGiftOver(manager.state(address))); },
  });
  const stop = follow(screen, gift);
  if (!isOwn && deps.giverName) {
    Promise.resolve(deps.giverName(gift.senderAddress)).then((name) => { if (name && screen.open) { giverName = name; screen.update(); } }).catch(() => { /* "Someone" */ });
  }
}
/** A gift link's card in a message. */
export function giftCardHtml() {
  return `<span class="internal-link-icon gift-link-icon">${ICONS.gift}</span>
    <span class="message-link-card-meta"><span class="message-link-card-site">Gift Link</span><strong>Kaspa Gift</strong><small>The first to open it gets it.</small></span>`;
}
export { giftLinkPreview };

// MARK: - How long someone has to open one, on Send Kaspa's amount step

/** Over the keypad: where the Kaspa leaves from and how long there is. `lifetime` null: a day picked instead. */
export function giftSetupHtml({ from, lifetime, expiresAt }) {
  // From and Expires, a pill each, a click on either going to its own step and back (K 7d3fc478, owner 2026-12-08: time
  // frames are never a row of pills)
  const pill = (attr, label, value) => `<button type="button" class="gift-from" ${attr}><span>${esc(label)}</span><strong>${esc(value)}</strong><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>`;
  return `${pill("data-gift-from", "From", from)}${pill("data-gift-expires", "Expires", giftExpiryTitle({ lifetime, expiresAt }))}`;
}
/** What the Expires pill says: the length picked, or the date (K 7d3fc478 giftExpiryTitle). */
export const giftExpiryTitle = ({ lifetime, expiresAt }) => (lifetime ? giftLength(lifetime) : giftShortDay(expiresAt));
/** Expires (K 7d3fc478 expiryStep): each length a row, a click picks it and goes back; Choose a Date opens the calendar
 *  here, Done takes it. Resolves `{ lifetime }`, `{ lifetime: null, day }`, or null on Back (what was set stays). */
export function pickGiftExpiry({ lifetime, day }) {
  const local = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const most = () => Date.now() + GIFT_LONGEST;
  return new Promise((resolve) => {
    let picked = null, choosingDate = lifetime == null;
    // no date picked yet: the calendar opens on today (K ecf192bc)
    let value = local(Math.max(lifetime == null ? day : earliestGiftDay(), earliestGiftDay()));
    const chosen = () => new Date(value).getTime();
    const ok = () => Number.isFinite(chosen()) && chosen() >= earliestGiftDay() - 15 * 60_000 && chosen() <= most();
    const ends = () => { const at = ok() ? manager.freeExpiry(pickedGiftDay(giftQuarter(chosen()))) : null; return at == null ? "" : giftReturnsText(at); };
    const row = (attr, title, on) => `<button type="button" class="gift-expiry-row${on ? " on" : ""}" ${attr} aria-pressed="${on}"><span>${esc(title)}</span>${on ? ICONS.check : ""}</button>`;
    const screen = presentStep("gift-expiry", {
      label: "Expires",
      html: () => stepScreenHtml({
        title: "Expires", back: "back", cancelTitle: "", continueTitle: "Done", canContinue: !choosingDate || ok(),
        body: `<h3 class="ss-question">How long do they have to open it?</h3>
          <div class="gift-expiry-rows">${GIFT_LIFETIMES.map((ms) => row(`data-step="length" data-gift-length="${ms}"`, giftLength(ms), !choosingDate && lifetime === ms)).join("")}
          ${row('data-step="date"', "Choose a Date", choosingDate)}</div>
          ${choosingDate ? `<input type="datetime-local" class="field-input gift-date" data-gift-date aria-label="Choose a Date" step="900" min="${local(earliestGiftDay())}" max="${local(most())}" value="${value}"><p class="ss-note" data-gift-date-note>${esc(ends())}</p>` : ""}`,
      }),
      onInput: (event) => {
        if (!event.target.matches("[data-gift-date]")) return;
        value = event.target.value;
        screen.layer.querySelector(".ss-continue").disabled = !ok();
        screen.layer.querySelector("[data-gift-date-note]").textContent = ends();
      },
      on: {
        back: () => screen.close(),
        length: (button) => { picked = { lifetime: Number(button.dataset.giftLength) }; screen.close(); },
        date: () => { if (!choosingDate) { choosingDate = true; screen.update(); screen.layer.querySelector("[data-gift-date]")?.focus(); } },
        // Done: a date once one is open, else the length as it was
        next: () => {
          if (!choosingDate) { picked = { lifetime }; screen.close(); return; }
          if (ok()) { picked = { lifetime: null, day: giftQuarter(chosen()) }; screen.close(); }
        },
      },
      onClosed: () => resolve(picked),
    });
  });
}
/** The first quarter of an hour at least five minutes away (K ecf192bc). */
export const earliestGiftDay = () => giftQuarter(Date.now() + GIFT_SHORTEST);
/** The day and time picked, unless it's all but here by now. */
export const pickedGiftDay = (day) => (day > Date.now() + GIFT_SHORTEST / 2 ? day : earliestGiftDay());
