// Invites' screens (K 7e0a520b / fb6829bf InviteViews.swift, owner 2026-12-04; K INVITES.md): how many a username has
// ready, the links made, and the pot they come out of; one invite's QR code and link; and an invite someone sent, with
// Open and then Say Hi. Chats' Invite opens them, for username owners only. ui/invite-manager.js keeps them.
import { presentStep, stepScreenHtml, escapeText as esc } from "./step-screen.js";
import { isInviteOver } from "./invite-manager.js";
import { INVITES, INVITE_GIVEN_SOMPI } from "../engine/invites.js";
import { formatSompiPlain } from "./send-kaspa-components.js";
import { KAS_UNIT } from "../engine/network.js";
import { userFacingError } from "./dialogs.js";
import { askInPanel, noticeInPanel } from "./action-menu.js";
import { kaspaCoinIconHtml } from "./kusdt-icons.js";
import { qrHtml, paintGiftQr, copier, giftShortDay, GIFT_ICON } from "./gift-screens.js";

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
export const INVITE_ICON = icon('<rect x="3" y="5.5" width="18" height="13" rx="2.2"/><path d="m3.8 7 8.2 6 8.2-6"/>');
const ICONS = {
  envelope: INVITE_ICON, check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'), back: icon('<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="m8 4.5-4.5 4.5L8 13.5"/>'),
  close: icon('<path d="m6 6 12 12M18 6 6 18"/>'), plus: icon('<path d="M12 5v14M5 12h14"/>'), info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1"/>'),
  globe: icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  chevron: icon('<path d="m9 5 7 7-7 7"/>'), chat: icon('<path d="M5 18.5 3.5 21l3.8-1.3A9 9 0 1 0 5 18.5Z"/>'), gift: GIFT_ICON,
};
const kas = (sompi) => `${formatSompiPlain(sompi)} ${KAS_UNIT}`;
const dated = (ms, options) => new Intl.DateTimeFormat(undefined, options).format(new Date(ms));
const GIVEN = () => kas(INVITE_GIVEN_SOMPI);

let deps = {}, manager = null;
/** `deps`: manager; account(); explorerTxUrl(txId); explorerAddressUrl(address); openAddToPot(); openGiftKaspa(); openUsernames(); openChat(address);
 *  inviterName(address): a username, or null; log(text). The QR code and copying are the gift screens'. */
export function initInviteScreens(dependencies) { deps = dependencies; manager = deps.manager; }

/** A link of one's own, in a line. */
export function inviteLine(item, state) {
  if (state.kind === "unknown") return "Checking…";
  if (state.kind === "empty") return "On its way…";
  if (state.kind === "waiting") {
    const ends = item.createdAt + Number(INVITES.linkBack) * 100;
    return ends > Date.now() ? `Not opened yet. Back to the pot on ${giftShortDay(ends)}.` : "Not opened. It's going back to the pot.";
  }
  return state.kind === "opened" ? "Opened" : "Back in the pot";
}

// MARK: - Invites: how many, the pot, and the links made

export function openInvites() {
  if (!deps.account()) return;
  let problem = "";
  const line = () => {
    const what = `Each gives someone new ${GIVEN()} to start with, out of the shared pot.`;
    if (!manager.isLoaded) return what;
    if (!manager.hasUsername && manager.savedCount === 0) return `${what}\nOwn a username to make them: one a week, up to 5 saved.`;
    const next = manager.nextDate;
    return next ? `${what}\nThe next one comes ${giftShortDay(next)}.` : what;
  };
  const rowHtml = (item) => {
    const state = manager.state(item.address), over = isInviteOver(state);
    return `<button type="button" class="gift-row${over ? " over" : ""}" data-step="invite" data-address="${esc(item.address)}">
      <span class="gift-row-icon">${state.kind === "opened" ? ICONS.check : state.kind === "returned" ? ICONS.back : ICONS.envelope}</span>
      <span class="gift-row-copy"><small class="invite-row-line">${esc(inviteLine(item, state))}</small></span>
      <span class="gift-row-date">${esc(dated(item.createdAt, { month: "short", day: "numeric" }))}</span>${ICONS.chevron}</button>`;
  };
  const bar = () => {
    if (manager.isLoaded && !manager.hasUsername && manager.savedCount === 0) return '<button type="button" class="ss-continue" data-step="usernames">Get a Username</button>';
    // the same thing out of one's own Kaspa, which needs no pot
    if (manager.isLoaded && manager.potIsLow) return `<button type="button" class="ss-continue gift-bar quiet" data-step="gift">${ICONS.gift}<span>Gift Kaspa</span></button><button type="button" class="ss-continue gift-bar" data-step="add">Add to the Pot</button>`;
    const isOff = manager.readyCount <= 0 || manager.isMaking;
    return `<button type="button" class="ss-continue" data-step="make"${isOff ? " disabled" : ""}>${manager.isMaking ? "Making…" : "Invite Someone"}</button>`;
  };
  const screen = presentStep("invites", {
    label: "Invites", page: true, mayClose: () => !manager.isMaking,
    html() {
      const sent = manager.sent;
      return stepScreenHtml({
        title: "Invites", back: "close", cancelTitle: null, className: "invites-page",
        body: `<div class="sk-card invite-ready"><span>Invites Ready</span><strong>${manager.isLoaded || manager.readyCount > 0 ? manager.readyCount : "…"}</strong><p>${esc(line())}</p></div>
          <div class="sk-card invite-pot"><button type="button" class="invite-pot-about" data-step="about"><span>Shared Pot ${ICONS.info}</span><strong>${esc(manager.potSompi == null ? "…" : kas(manager.potSompi))}</strong></button>
            <button type="button" class="invite-pot-add" data-step="add">${ICONS.plus}<span>Add</span></button></div>
          ${problem ? `<p class="field-error gift-problem" role="alert">${esc(problem)}</p>` : ""}
          ${sent.length ? `<h3 class="covenant-heading">Your Invites</h3>${sent.map(rowHtml).join("")}` : ""}`,
        bar: bar(),
      });
    },
    on: {
      invite: (button) => openInvite(button.dataset.address),
      about: async () => {
        // the pot's address in the chosen explorer, then OK (K bfe54a84, owner 2026-12-09)
        const address = manager.potAddress;
        const url = address ? deps.explorerAddressUrl?.(address) : null;
        const answer = await askInPanel({
          title: "Shared Pot",
          note: "Every invite comes out of it. Anyone can add to it, and the network lets nothing out of it but invites: one a week for each username, up to 5 saved. An invite nobody opens in 30 days goes back. Renewing, listing or moving a username starts its count over.",
          choices: [...(url ? [{ id: "explorer", title: "View in Explorer", icon: ICONS.globe }] : []), { id: "ok", title: "OK", icon: ICONS.check }],
        });
        if (answer === "explorer" && url) window.open(url, "_blank", "noopener,noreferrer");
      },
      add: () => deps.openAddToPot(),
      gift: () => deps.openGiftKaspa(),
      usernames: () => { screen.close(); deps.openUsernames(); },
      make: async () => {
        problem = "";
        screen.update();
        try {
          const item = await manager.make();
          if (item) openInvite(item.address);
        } catch (error) {
          noticeInPanel("Couldn't Make an Invite", userFacingError(error));
        }
        manager.refresh();
      },
    },
    onClosed: () => { window.clearInterval(timer); unsubscribe(); },
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  // reads histories from the REST API, which can be slow: what counts comes from the nodes
  manager.run();
  manager.refresh();
  const timer = window.setInterval(() => { if (!document.hidden && !manager.isMaking) manager.refresh(); }, 30_000);
}

// MARK: - One invite made: its QR code and link for as long as it opens something

export function openInvite(address) {
  const item = () => manager.made.find((entry) => entry.address === address);
  if (!item()) return;
  const link = manager.link(item());
  let problem = "";
  const copy = copier(() => screen, () => link.url);
  const screen = presentStep("invite", {
    label: "Invite", mayClose: () => !manager.isWorking(address),
    html() {
      const made = item(), state = manager.state(address), isBusy = manager.isWorking(address);
      if (!made) return "";
      const canCancel = state.kind === "waiting" && Boolean(link);
      return stepScreenHtml({
        title: "Invite", cancelTitle: null, className: "gift-detail",
        body: `${isInviteOver(state) ? "" : `<strong class="gift-amount">${esc(`${GIVEN()} for someone new`)}</strong>`}
          <p class="gift-line">${esc(inviteLine(made, state))}</p>
          ${link && !isInviteOver(state) ? qrHtml(link, copy.copied, { label: "Invite Link", note: "Send the link to someone who isn't on K yet, or let them scan it. The first to open it gets the Kaspa, so don't post it in public." }) : ""}
          ${problem ? `<p class="field-error gift-problem" role="alert">${esc(problem)}</p>` : ""}
          ${made.txId ? `<a class="gift-explorer" href="${esc(deps.explorerTxUrl(made.txId))}" target="_blank" rel="noopener noreferrer">View in Explorer</a>` : ""}`,
        bar: `${canCancel ? `<button type="button" class="ss-bar-cancel" data-step="cancel"${isBusy ? " disabled" : ""}>Cancel This Invite</button>` : ""}<button type="button" class="ss-continue" data-step="close"${isBusy ? " disabled" : ""}>Done</button>`,
      });
    },
    onPaint: paintGiftQr,
    on: {
      copy: () => copy.run(),
      cancel: async () => {
        const answer = await askInPanel({
          title: "Cancel This Invite?", note: "Its link and QR code stop working, and the Kaspa goes back to the shared pot, not to you.",
          choices: [{ id: "yes", title: "Cancel This Invite", icon: ICONS.back }, { id: "no", title: "Not Now", icon: ICONS.close }],
        });
        if (answer !== "yes" || !screen.open) return;
        problem = "";
        try { await manager.cancel(link); } catch (error) { problem = userFacingError(error); }
        screen.update();
      },
    },
    onClosed: () => stop(),
  });
  const stop = link ? follow(screen, link) : () => {};
}
/** Asks every few seconds until it's over; a dead link isn't asked about for ever. */
function follow(screen, link) {
  let timer = 0, looks = 0;
  const ask = async () => {
    const state = await manager.refreshLink(link);
    if (!screen.open) return;
    screen.update();
    looks += 1;
    if (!isInviteOver(state)) timer = window.setTimeout(ask, state.kind === "unknown" || state.kind === "empty" ? Math.min(60, looks < 10 ? 3 : looks * 2) * 1000 : 15_000);
  };
  const unsubscribe = manager.subscribe(() => screen.update());
  ask();
  return () => { window.clearTimeout(timer); unsubscribe(); };
}

// MARK: - An invite link clicked or scanned: who it's from, and Open. Then a first person to write to.

/** `onDone(leftUnopened)`: in a new account's Setup Guide (K d866f750), called as it closes; an invite opened there
 *  ends with Done alone, since a chat can't open over the guide. */
export function openInviteLink(link, { onDone = null } = {}) {
  if (!deps.account()) return;
  const address = link.address;
  let problem = "", isOpening = false;
  // still "Checking…" after a while: the network hasn't answered yet, and the screen says so (K e15d1503)
  let isSlow = false;
  const line = (state, isOwn, isOurs) => {
    if (state.kind === "unknown") return "Checking…";
    if (state.kind === "empty") return "This invite is still on its way. Give it a moment.";
    if (state.kind === "waiting") {
      if (isOwn) return "This is your own invite. Send it to someone new.";
      if (manager.isNotNew) return "Invites are for people who are new. You already have a username.";
      const inviter = deps.inviterName(link.inviterAddress);
      return inviter ? `@${inviter} invited you to K, with ${GIVEN()} to start with.` : `You're invited to K, with ${GIVEN()} to start with.`;
    }
    if (state.kind === "opened") return isOurs ? "It's yours. It's on your Chatting Address, and pays for your first messages." : "This invite has already been opened.";
    return "This invite wasn't opened in time, so it went back.";
  };
  manager.checkIsNew();
  let sayHi = null;
  const screen = presentStep("invite-link", {
    label: "Invite", mayClose: () => !manager.isWorking(address) && !isOpening,
    html() {
      const state = manager.state(address), isOwn = manager.isOwn(link), isOurs = manager.wasOpenedHere(address), isBusy = manager.isWorking(address) || isOpening;
      const opened = state.kind === "opened" && isOurs;
      const bar = state.kind === "waiting" && !isOwn && !manager.isNotNew
        ? `<button type="button" class="ss-bar-cancel" data-step="close"${isBusy ? " disabled" : ""}>Cancel</button><button type="button" class="ss-continue" data-step="open"${isBusy ? " disabled" : ""}>${isBusy ? "Opening…" : "Open"}</button>`
        : isOurs ? `<button type="button" class="ss-bar-cancel invite-say-hi" data-step="hi">${ICONS.chat}<span>Say Hi</span></button><button type="button" class="ss-continue" data-step="close">Done</button>`
          : `<button type="button" class="ss-continue" data-step="close">${isInviteOver(state) ? "Done" : "Close"}</button>`;
      return stepScreenHtml({
        title: "Invite", cancelTitle: null, className: "gift-open",
        body: `<span class="gift-badge${opened ? " opened" : ""}">${opened ? kaspaCoinIconHtml(104) : ICONS.envelope}</span>
          ${opened && state.sompi ? `<strong class="gift-amount big">${esc(kas(state.sompi))}</strong>` : ""}
          <p class="gift-line${opened && state.sompi ? "" : " alone"}">${esc(line(state, isOwn, isOurs))}</p>
          ${state.kind === "unknown" && isSlow && !problem ? `<p class="gift-note">${esc("Still checking. If this doesn't change, check your connection.")}</p>` : ""}
          ${problem ? `<p class="field-error gift-problem" role="alert">${esc(problem)}</p>` : ""}`,
        bar,
      });
    },
    on: {
      open: async () => {
        if (isOpening) return;
        isOpening = true; problem = "";
        screen.update();
        try { await manager.open(link); } catch (error) {
          // the screen itself says that one
          if (error?.code !== "notNew") problem = userFacingError(error);
          await manager.refreshLink(link);
        } finally { isOpening = false; screen.update(); }
      },
      // in the Setup Guide (audit 2026-12-05-2 M14): their chat once the guide is done (`onDone`'s `sayHi`)
      hi: () => {
        if (onDone) { sayHi = link.inviterAddress || null; screen.close(); return; }
        screen.close(); window.setTimeout(() => deps.openChat(link.inviterAddress), 300);
      },
    },
    onClosed: () => { stop(); window.clearTimeout(slowTimer); onDone?.(!(isInviteOver(manager.state(address)) || manager.wasOpenedHere(address)), { sayHi }); },
  });
  const stop = follow(screen, link);
  const slowTimer = window.setTimeout(() => { isSlow = true; if (screen.open) screen.update(); }, 15_000);
}

/** On a username's own page, while it has invites ready: everything the owner can do to it starts their count over. */
export function inviteKeepNoteHtml(name) {
  const count = manager?.earners.find((entry) => entry.name === name)?.count || 0;
  if (count <= 0) return "";
  return `<div class="invite-keep"><p>${ICONS.envelope}<span>${esc(`Invites ready: ${count}. Renewing, listing or moving this username starts its count over, so keep them first.`)}</span></p>
    <button type="button" class="invite-keep-button" data-invite-keep="${esc(name)}"${manager.isMaking ? " disabled" : ""}>${manager.isMaking ? "Keeping…" : "Keep Them"}</button></div>`;
}
/** Keep Them: into the book. */
export async function keepInvites(name) {
  try { await manager.keep(name); } catch (error) { noticeInPanel("Something Went Wrong", userFacingError(error)); }
}
/** A link's card in a message. */
export function inviteCardHtml() {
  return `<span class="internal-link-icon gift-link-icon">${ICONS.envelope}</span>
    <span class="message-link-card-meta"><span class="message-link-card-site">Invite Link</span><strong>Invite to K</strong><small>${esc(`${GIVEN()} for someone new.`)}</small></span>`;
}
