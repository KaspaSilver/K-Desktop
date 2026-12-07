// Gift Requests' screens (K b4ca4a7b GiftRequestViews.swift, owner 2026-12-05): the owner's link, the pot that pays for
// requests, and the requests themselves (Kaspa Gifts > Create or View Your Gift Request Link), how it works, and Ask for a
// Gift for someone new who tapped a link. ui/gift-request-manager.js keeps them; engine/gift-request.js is the contract.
import { presentStep, stepScreenHtml, escapeText as esc } from "./step-screen.js";
import { formatSompiPlain } from "./send-kaspa-components.js";
import { KAS_UNIT } from "../engine/network.js";
import { userFacingError } from "./dialogs.js";
import { askInPanel, noticeInPanel } from "./action-menu.js";
import { qrHtml, paintGiftQr, copier, GIFT_ICON } from "./gift-screens.js";
import { giftAskUrl, cutGiftRequestMessage, GIFT_REQUEST_MESSAGE_LIMIT, GIFT_REQUEST_USUAL_FEE } from "../engine/gift-request.js";

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
export const HAND_ICON = icon('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M11 10V4a1.5 1.5 0 0 1 3 0v6"/><path d="M14 10V5.5a1.5 1.5 0 0 1 3 0V13"/><path d="M17 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.3 14a1.5 1.5 0 0 1 2.3-1.9L8 13.5"/>');
const ICONS = {
  gift: GIFT_ICON, hand: HAND_ICON,
  alert: icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.5v.1"/>'),
  handSlash: icon('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4a1.5 1.5 0 0 1 3 0v6M14 10V5.5a1.5 1.5 0 0 1 3 0V13"/><path d="M17 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.3 14a1.5 1.5 0 0 1 2.3-1.9L8 13.5"/><path d="m3 3 18 18"/>'),
  link: icon('<path d="M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7"/><path d="M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>'),
  copy: icon('<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>'),
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'), qr: icon('<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'), back: icon('<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="m8 4.5-4.5 4.5L8 13.5"/>'),
  hourglass: icon('<path d="M7 3.5h10M7 20.5h10M8 3.5v3a4 4 0 0 0 1.5 3.1L12 12l-2.5 2.4A4 4 0 0 0 8 17.5v3M16 3.5v3a4 4 0 0 1-1.5 3.1L12 12l2.5 2.4a4 4 0 0 1 1.5 3.1v3"/>'),
  question: icon('<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4M12 16.7v.1"/>'),
  close: icon('<path d="m6 6 12 12M18 6 6 18"/>'), trash: icon('<path d="M3.5 6.5h17M18.5 6.5V19a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6.5M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/>'),
  warn: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.1"/>'),
  sparkles: icon('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5"/>'),
  clock: icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'), at: icon('<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.5 6.9"/>'),
  person: icon('<circle cx="10" cy="8" r="3.5"/><path d="M3.5 19.5a6.5 6.5 0 0 1 13 0"/><path d="M19 8v6M16 11h6"/>'),
  list: icon('<path d="m4 6.5 1.5 1.5L8 5.5M4 12.5l1.5 1.5L8 11.5M4 18.5l1.5 1.5L8 17.5M11 7h9M11 13h9M11 19h9"/>'),
  drop: icon('<path d="M12 3.5s6 6.4 6 10.5a6 6 0 0 1-12 0c0-4.1 6-10.5 6-10.5z"/>'),
  shield: icon('<path d="M12 3 5 6v5.5c0 4.4 3 8.1 7 9.5 4-1.4 7-5.1 7-9.5V6z"/><path d="M12 3v18"/>'),
  lock: icon('<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'),
  server: icon('<rect x="4" y="4" width="16" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="16" height="6.5" rx="1.5"/><path d="M7.5 7.3h.1M7.5 16.8h.1"/>'),
  chevron: icon('<path d="m9 5 7 7-7 7"/>'), tray: icon('<path d="M3.5 13.5 6 5.5h12l2.5 8V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/><path d="M3.5 13.5H9a3 3 0 0 0 6 0h5.5"/>'),
};
const kas = (sompi) => `${formatSompiPlain(sompi)} ${KAS_UNIT}`;
/** An address short enough for a title: its first and last six. */
export const shortAsk = (address) => { const bare = String(address || "").replace(/^kaspa:/, ""); return bare.length > 14 ? `${bare.slice(0, 6)}…${bare.slice(-6)}` : bare; };
const ago = (ms) => {
  const seconds = Math.round((ms - Date.now()) / 1000), rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const units = [[60, "second"], [60, "minute"], [24, "hour"], [7, "day"], [4.35, "week"], [12, "month"], [Infinity, "year"]];
  let value = seconds;
  for (const [size, unit] of units) { if (Math.abs(value) < size) return rtf.format(Math.round(value), unit); value /= size; }
  return "";
};

let deps = {}, manager = null;
/** `deps`: manager; account(); copyText(text); showToast(text, options); drawQr(canvas, text) (through the gift screens);
 *  openSend({ prefillAddress, prefillName, onSubmitted, onClosed }); openProfile(address); verifiedUsername(address);
 *  avatarHtml(address, name); log(text). */
export function initGiftRequestScreens(dependencies) { deps = dependencies; manager = deps.manager; }

const PAGES = {
  waiting: { name: "Waiting", icon: ICONS.hourglass, empty: "No requests waiting. Share your link to get some.", emptyIcon: ICONS.tray },
  gifted: { name: "Gifted", icon: ICONS.gift, empty: "Nobody gifted yet. Who you gift shows here.", emptyIcon: ICONS.gift },
  ignored: { name: "Ignored", icon: ICONS.handSlash, empty: "Nothing ignored. Requests you ignore show here, and you can still gift them.", emptyIcon: ICONS.handSlash },
};

// MARK: - The owner's side: Kaspa Gifts > Gift Requests

/** Your gift request link, the pot that pays for requests, and a square for each kind of request with its count. */
export function openGiftRequests() {
  if (!deps.account()) return;
  const link = () => giftAskUrl(deps.account());
  const copy = copier(() => screen, link);
  const pill = (step, label, iconHtml, filled, disabled = false) => `<button type="button" class="gr-pill${filled ? " filled" : ""}" data-step="${step}"${disabled ? " disabled" : ""}>${iconHtml}<span>${esc(label)}</span></button>`;
  const tile = (kind, count) => `<button type="button" class="gr-tile" data-step="page" data-page="${kind}"><span class="gr-tile-icon">${PAGES[kind].icon}</span><strong>${esc(PAGES[kind].name)}</strong><span class="gr-tile-count${kind === "waiting" && count > 0 ? " lit" : ""}">${count}</span></button>`;
  const screen = presentStep("gift-requests", {
    label: "Gift Requests", page: true,
    html() {
      const pot = manager.potSompi(), taking = manager.isTaking(), out = manager.isTakingOut();
      const about = pot != null && taking ? pot / GIFT_REQUEST_USUAL_FEE : null;
      return stepScreenHtml({
        title: "Gift Requests", back: "close", cancelTitle: null, className: "gift-requests-page",
        headRight: `<button type="button" class="gr-help" data-step="help" aria-label="How Gift Requests Work" title="How Gift Requests Work">${ICONS.question}</button>`,
        body: `
          <section class="sk-card gr-card">
            <div class="gr-card-head"><span class="gr-card-icon">${ICONS.link}</span><span><strong>Your Gift Request Link</strong><small>For your bio. You decide who gets a gift.</small></span></div>
            <div class="gr-pills">${pill("copy", copy.copied ? "Copied" : "Copy Link", copy.copied ? ICONS.check : ICONS.copy, true)}${pill("qr", "QR Code", ICONS.qr, false)}</div>
            ${pot != null && !taking ? `<p class="gr-warn">${ICONS.warn}<span>Your pot is empty, so your link isn't accepting requests. Add Kaspa to open it again.</span></p>` : ""}
          </section>
          <section class="sk-card gr-card">
            <div class="gr-pot"><span><small>Request Pot</small><strong>${esc(pot == null ? "–" : kas(pot))}</strong></span>${about != null ? `<span class="gr-about">About ${esc(Number(about).toLocaleString())} requests</span>` : ""}</div>
            <p class="gr-line">Pays each request's fee. The rest only ever comes back to you.</p>
            <div class="gr-pills">${pill("add", "Add Kaspa", ICONS.plus, false)}${pill("take-out", out ? "Taking Out…" : "Take Out", ICONS.back, false, out || !(pot > 0n))}</div>
          </section>
          <div class="gr-tiles">${tile("waiting", manager.waiting().length)}${tile("gifted", manager.gifted().length)}${tile("ignored", manager.ignored().length)}</div>`,
        bar: "",
      });
    },
    on: {
      copy: () => copy.run(),
      qr: () => openLinkQr(link()),
      help: () => openGiftRequestsHelp(),
      page: (button) => openRequestList(button.dataset.page),
      add: () => {
        const address = manager.pot()?.address;
        if (address) deps.openSend({ prefillAddress: address, prefillName: "Gift Request Pot", giftRequestPot: true, onSubmitted: () => manager.addedToPot() });
      },
      "take-out": async () => {
        const answer = await askInPanel({
          title: "Take Everything Out?", note: "Your pot's Kaspa goes to your Chatting Address, and your link stops accepting requests until you add Kaspa again.",
          choices: [{ id: "yes", title: "Take It Out", icon: ICONS.back }, { id: "no", title: "Cancel", icon: ICONS.close }],
        });
        if (answer !== "yes" || !screen.open) return;
        try { await manager.takeOut(); } catch (error) { noticeInPanel("Couldn't Do That", userFacingError(error)); }
      },
    },
    onClosed: () => { window.clearInterval(timer); unsubscribe(); },
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  const timer = window.setInterval(() => { if (!document.hidden) manager.refresh({ force: true }); }, 20_000);
  manager.refresh({ force: true });
  return screen;
}

function openLinkQr(url) {
  const copy = copier(() => screen, () => url);
  const screen = presentStep("gift-request-qr", {
    label: "Gift Request Link",
    html: () => stepScreenHtml({
      title: "Gift Request Link", cancelTitle: null, className: "gift-detail",
      body: qrHtml({ url }, copy.copied, { label: "Gift Request Link", note: "Put it in your bio, or show it. Someone new scans it, makes a K account and asks you for a gift." }),
      bar: '<button type="button" class="ss-continue" data-step="close">Done</button>',
    }),
    onPaint: paintGiftQr,
    on: { copy: () => copy.run() },
  });
}

/** Waiting, Gifted or Ignored: each request with what K knows about whoever asked. */
function openRequestList(kind) {
  const page = PAGES[kind];
  if (!page) return;
  const list = () => (kind === "waiting" ? manager.waiting() : kind === "gifted" ? manager.gifted() : manager.ignored());
  const chip = (label, iconHtml, tone) => `<span class="gr-chip ${tone}">${iconHtml}<span>${esc(label)}</span></span>`;
  const card = (r) => {
    const who = r.username ? `@${r.username}` : shortAsk(r.address);
    const facts = [
      r.isNewAccount === true ? chip("New Account", ICONS.sparkles, "good") : r.isNewAccount === false ? chip("Has History", ICONS.clock, "warn") : chip("Checking…", "", "quiet"),
      r.username ? chip("Username", ICONS.at, "accent") : "",
      r.askedBefore ? chip("Asked Before", ICONS.warn, "warn") : "",
    ].join("");
    const answer = r.answer?.kind;
    const gifted = answer === "gifted" ? (BigInt(r.answer.sompi || "0") > 0n ? `Gifted ${kas(BigInt(r.answer.sompi))}` : "Gifted") : "";
    const actions = answer === "waiting"
      ? `<div class="gr-pills"><button type="button" class="gr-pill filled" data-step="gift" data-id="${esc(r.id)}">${ICONS.gift}<span>Gift</span></button><button type="button" class="gr-pill" data-step="ignore" data-id="${esc(r.id)}">${ICONS.handSlash}<span>Ignore</span></button></div>`
      : answer === "gifted"
        ? `<div class="gr-answer"><span class="gr-done">${ICONS.check}<span>${esc(gifted)}</span></span><button type="button" class="gr-link" data-step="profile" data-id="${esc(r.id)}">View Profile</button></div>`
        : `<div class="gr-answer"><span class="gr-ignored">${ICONS.handSlash}<span>Ignored</span></span><button type="button" class="gr-link" data-step="gift" data-id="${esc(r.id)}">Gift Anyway</button><button type="button" class="gr-delete" data-step="delete" data-id="${esc(r.id)}" aria-label="Delete" title="Delete">${ICONS.trash}</button></div>`;
    return `<article class="sk-card gr-request">
      <div class="gr-request-head">${deps.avatarHtml?.(r.address, r.username) || ""}<span><strong>${esc(who)}</strong><small>${esc(ago(r.at))}</small></span></div>
      ${r.message ? `<p class="gr-message">${esc(r.message)}</p>` : ""}
      <div class="gr-chips">${facts}</div>
      ${actions}
    </article>`;
  };
  const screen = presentStep(`gift-requests-${kind}`, {
    label: page.name, page: true,
    html() {
      const rows = list();
      return stepScreenHtml({
        title: page.name, back: "close", cancelTitle: null, className: "gift-requests-page",
        headRight: kind === "ignored" && rows.length ? '<button type="button" class="gr-clear" data-step="clear-all">Clear All</button>' : "",
        body: rows.length ? rows.map(card).join("") : `<div class="gift-empty">${page.emptyIcon}<p>${esc(page.empty)}</p></div>`,
        bar: "",
      });
    },
    on: {
      gift: (button) => {
        const r = list().find((x) => x.id === button.dataset.id);
        if (!r) return;
        deps.openSend({
          prefillAddress: r.address, prefillName: r.username ? `@${r.username}` : "Someone New", title: "Gift Kaspa",
          onSubmitted: (txId) => {
            manager.answer(r.id, { kind: "gifted", sompi: "0", txId: String(txId).toLowerCase() });
            window.setTimeout(() => manager.refresh({ force: true }), 4_000);
          },
        });
      },
      ignore: async (button) => {
        const id = button.dataset.id;
        const answer = await askInPanel({
          title: "Ignore This Request?", note: "They aren't told. It moves to Ignored, where you can still gift them.",
          choices: [{ id: "yes", title: "Ignore", icon: ICONS.handSlash, destructive: true }, { id: "no", title: "Cancel", icon: ICONS.close }],
        });
        if (answer === "yes") manager.answer(id, { kind: "ignored" });
      },
      delete: (button) => manager.delete(button.dataset.id),
      profile: (button) => { const r = list().find((x) => x.id === button.dataset.id); if (r) deps.openProfile(r.address); },
      "clear-all": async () => {
        const answer = await askInPanel({
          title: "Delete All Ignored Requests?", note: "They leave this list for good. Someone who asks again shows up as a new request.",
          choices: [{ id: "yes", title: "Delete All", icon: ICONS.trash, destructive: true }, { id: "no", title: "Cancel", icon: ICONS.close }],
        });
        if (answer === "yes") manager.clearIgnored();
      },
    },
    onClosed: () => unsubscribe(),
  });
  const unsubscribe = manager.subscribe(() => screen.update());
}

const HELP = [
  [ICONS.link, "What It Is", "A link that never runs out, for your bio or anywhere you post. Someone new to K taps it, makes an account and asks you for a gift. You see each request and decide who gets Kaspa. Nothing is paid until you say so."],
  [ICONS.person, "What Someone New Does", "They tap your link, install K and create an account. K offers to ask you for a gift as part of getting started, with a short message if they like. They need no Kaspa to ask. The pot takes one request every 10 minutes, so a request may wait its turn; K counts it down."],
  [ICONS.sparkles, "Only Brand-New Accounts", "An account that has already received or sent anything can't ask. It's for welcoming people to K, not for anyone who wants free Kaspa."],
  [ICONS.list, "What You See", "Each request shows their new address, their username if they have one, their message and when they asked. Each is signed by the address it names, so nobody can ask in someone else's name. Tags help you decide: New Account or Has History, Username, and Asked Before when the same person or phone asked earlier."],
  [ICONS.gift, "Gifting", "Pick Gift on a request, choose which of your addresses it comes from and how much, then swipe up to send. It goes straight to their Chatting Address, with no link to open, and they get a notification. Or Ignore it: they aren't told, and you can still gift them later."],
  [ICONS.drop, "The Request Pot", "Someone new has no Kaspa, and every request needs a small network fee. Your pot pays it, about 0.001 to 0.002 KAS a request, one request every 10 minutes. K keeps your pot as one coin. Its rules are kept by Kaspa's network itself: whatever isn't spent on fees can only ever come back to you, so nobody can take it, not even with your link. Add Kaspa to it whenever you like, or take it out. While it holds Kaspa your link accepts requests; once it's empty, your link says it isn't accepting requests right now."],
  [ICONS.shield, "If Someone Abuses It", "A program can send fake requests, but it can never take Kaspa: you decide every gift. The worst it can do is fill your list and use up some of your pot in fees, about 0.36 KAS a day at most, since the pot pays for one request every 10 minutes at 0.0025 KAS at most. Keep the pot small and top it up. Take your Kaspa out of the pot at any time and your link stops accepting requests."],
  [ICONS.lock, "Privacy", "A request's message and address are sealed so only you can read them. Anyone can see on the network that your pot paid for a request, but not who asked or what they said."],
  [ICONS.server, "No Server", "Requests travel on Kaspa's network, not through a K server. K reads your pot from the network and its history from Kaspa's public explorer API, which anyone can run. With K closed, K's push service tells you a request came in: it watches your pot's address and nothing more."],
];
function openGiftRequestsHelp() {
  presentStep("gift-requests-help", {
    label: "How Gift Requests Work",
    html: () => stepScreenHtml({
      title: "How Gift Requests Work", cancelTitle: null, className: "gift-requests-help",
      body: HELP.map(([iconHtml, title, text]) => `<div class="gr-help-part"><span class="gr-card-icon">${iconHtml}</span><span><strong>${esc(title)}</strong><p>${esc(text)}</p></span></div>`).join(""),
      bar: '<button type="button" class="ss-continue" data-step="close">Done</button>',
    }),
  });
}

const failureAnotherWaiting = () => Object.assign(new Error("Your other gift request is still waiting for its turn. Try again once it's sent."), { code: "anotherWaiting" });

// MARK: - A request waiting for its turn, counted down over every screen

/** A gift request waiting for the pot's next turn (one request every 10 minutes), sent by itself when it comes: a toast
 *  just above the dock on every screen, the Setup Guide's too, says when (K 1e8a5e22). It takes no clicks: everything
 *  under it works as if it weren't there. */
let countdownEl = null, countdownPhase = null, countdownTicker = 0, countdownHide = 0;
const countdownIcon = (kind) => ({ waiting: ICONS.hourglass, sent: ICONS.check, later: ICONS.clock, failed: ICONS.alert })[kind] || "";
function countdownText(phase) {
  if (phase.kind === "waiting") {
    if (!phase.at || phase.at <= Date.now()) return "Sending your gift request…";
    const left = Math.max(0, Math.ceil((phase.at - Date.now()) / 1000));
    return `Request your gift in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  }
  if (phase.kind === "sent") return "Gift request sent";
  if (phase.kind === "later") return "Your gift request goes out the next time you open K.";
  return phase.why || "Your gift request couldn't go out.";
}
function paintCountdown() {
  if (!countdownPhase) return;
  if (!countdownEl) {
    countdownEl = document.createElement("div");
    countdownEl.className = "gr-countdown";
    countdownEl.setAttribute("role", "status");
    countdownEl.setAttribute("aria-live", "polite");
    document.body.append(countdownEl);
  }
  countdownEl.dataset.kind = countdownPhase.kind;
  countdownEl.innerHTML = `<span class="gr-countdown-icon">${countdownIcon(countdownPhase.kind)}</span><span class="gr-countdown-text">${esc(countdownText(countdownPhase))}</span>`;
  countdownEl.classList.remove("leaving");
}
function hideCountdownAfter(ms) {
  window.clearTimeout(countdownHide);
  countdownHide = window.setTimeout(() => {
    window.clearInterval(countdownTicker); countdownTicker = 0;
    countdownPhase = null;
    countdownEl?.classList.add("leaving");
    const el = countdownEl; countdownEl = null;
    window.setTimeout(() => el?.remove(), 300);
  }, ms);
}
/** A prepared request on its way, counted down: false when one is already going (the toast is then left as it is). */
export function startGiftRequestCountdown(request, turnAt = null) {
  const sending = manager.start(request, { onWait: (next) => { countdownPhase = { kind: "waiting", at: next }; paintCountdown(); } });
  if (!sending) return false;
  window.clearTimeout(countdownHide);
  countdownPhase = { kind: "waiting", at: turnAt };
  paintCountdown();
  window.clearInterval(countdownTicker);
  countdownTicker = window.setInterval(() => { if (countdownPhase?.kind === "waiting") paintCountdown(); }, 1_000);
  sending.then(() => {
    countdownPhase = { kind: "sent" };
    paintCountdown();
    hideCountdownAfter(4_000);
  }, (error) => {
    // kept for the next time K opens, or why it can't go: the screen has closed, so it's said here (K audit 2026-12-06 M2)
    countdownPhase = manager.pending() ? { kind: "later" } : { kind: "failed", why: userFacingError(error) };
    paintCountdown();
    hideCountdownAfter(6_000);
  });
  return true;
}
/** On opening K and coming back to it: a request of this account's that was waiting its turn goes on, counted down. */
export async function resumeGiftRequest() {
  const request = await manager.resumePending();
  if (request) startGiftRequestCountdown(request);
}

// MARK: - The newcomer's side: a link tapped

/** A gift request link tapped or pasted: whose it is, a message, and Ask for a Gift. In a new account's Setup Guide it's
 *  one of the guide's steps (`onDone(leftUnopened)`), as a gift's is. One that comes during the pot's wait counts down to
 *  its turn, and goes out the next time K opens if K is closed before then. */
export function openGiftAsk(ownerAddress, { onDone = null, brandNew = false } = {}) {
  const me = deps.account()?.toLowerCase();
  if (!me) return null;
  const owner = String(ownerAddress).toLowerCase();
  const p = manager.potFor(owner);
  if (!p) return null;
  const isOwn = owner === me;
  let username = null, message = "", phase = "ready", status = "checking", isNew = null, couldntCheck = false, problem = "", turnAt = null, leftUnopened = true;
  const asked = () => Boolean(p.address && manager.hasAsked(p.address));
  const who = () => (username ? `@${username}` : shortAsk(owner));
  const canAsk = () => !isOwn && !asked() && isNew === true && status !== "closed" && status !== "checking";
  const clock = () => { const left = Math.max(0, Math.ceil((turnAt - Date.now()) / 1000)); return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`; };
  const line = (text) => `<p class="gift-line alone">${esc(text)}</p>`;
  const content = () => {
    if (isOwn) return line("This is your own gift request link. Someone new who taps it can ask you for a gift.");
    if (phase === "sent") return `<strong class="gr-asked">Asked</strong>${line(`If ${who()} sends you Kaspa, it lands on your Chatting Address and you'll get a notification. Nothing more to do.`)}`;
    if (asked()) return line(`You've already asked ${who()} for a gift. If they send you Kaspa, it lands on your Chatting Address.`);
    if (couldntCheck) return line("K couldn't check your account just now. Check your connection and try again.");
    if (isNew == null || status === "checking") return '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span></span>';
    if (isNew === false) return line("Gift requests are for brand-new K accounts, and this one has been used.");
    if (status === "closed") return line("This link isn't accepting requests right now.");
    const turn = turnAt && turnAt > Date.now()
      ? `<p class="gr-turn">${ICONS.hourglass}<span>${esc(phase === "sending"
        ? `Your request goes out in ${clock()}, when the pot's next turn comes. Keep K open, or it goes the next time you open K.`
        : `This link takes one request every 10 minutes. The next turn is in ${clock()}: ask now and it goes out then.`)}</span></p>` : "";
    return `${line(`${who()} gives Kaspa to people new to K. Ask, and they decide.`)}
      <textarea class="field-input gr-say" data-gr-message rows="3" maxlength="${GIFT_REQUEST_MESSAGE_LIMIT * 2}" placeholder="Say hi (optional)"${phase === "sending" ? " disabled" : ""}>${esc(message)}</textarea>
      <div class="gr-say-foot"><span>${esc(`Only ${who()} can read it, with your new address.`)}</span><span data-gr-count>${[...message].length}/${GIFT_REQUEST_MESSAGE_LIMIT}</span></div>
      ${turn}`;
  };
  const bar = () => {
    if (couldntCheck && phase !== "sent" && !isOwn) return '<button type="button" class="ss-bar-cancel" data-step="leave">Cancel</button><button type="button" class="ss-continue" data-step="retry">Try Again</button>';
    if (canAsk() && phase !== "sent") {
      const title = phase === "sending" ? (turnAt ? "Waiting for Its Turn…" : "Asking…") : "Ask for a Gift";
      return `<button type="button" class="ss-bar-cancel" data-step="leave"${phase === "sending" ? " disabled" : ""}>Cancel</button><button type="button" class="ss-continue" data-step="ask"${phase === "ready" ? "" : " disabled"}>${esc(title)}</button>`;
    }
    return '<button type="button" class="ss-continue" data-step="done">Done</button>';
  };
  const screen = presentStep("gift-ask", {
    label: "Ask for a Gift", mayClose: () => phase !== "sending",
    html: () => stepScreenHtml({
      title: "Ask for a Gift", cancelTitle: null, className: "gift-open gift-ask",
      body: `<span class="gr-ask-badge">${deps.avatarHtml?.(owner, username, 104) || ""}<span class="gr-ask-mark${phase === "sent" ? " sent" : ""}">${phase === "sent" ? ICONS.check : ICONS.gift}</span></span>
        <strong class="gr-ask-who">${esc(who())}</strong>
        ${content()}
        ${problem ? `<p class="field-error gift-problem" role="alert">${esc(problem)}</p>` : ""}`,
      bar: bar(),
    }),
    onInput: (event) => {
      const field = event.target.closest?.("[data-gr-message]");
      if (!field) return;
      // characters and bytes both: a note has to fit the pot's fee (audit 2026-12-05-2 L5)
      const cut = cutGiftRequestMessage(field.value);
      if (cut !== field.value) field.value = cut;
      message = cut;
      const count = screen.el.querySelector("[data-gr-count]");
      if (count) count.textContent = `${[...message].length}/${GIFT_REQUEST_MESSAGE_LIMIT}`;
    },
    on: {
      retry: () => check(),
      leave: () => { leftUnopened = true; screen.close(); },
      done: () => { leftUnopened = false; screen.close(); },
      ask: async () => {
        problem = "";
        // checked and sealed before anything closes, so what's wrong is said here (K audit 2026-12-06 M2, M3)
        let request;
        try { request = await manager.prepare(owner, message); } catch (error) {
          problem = userFacingError(error);
          if (error?.code === "closed") status = "closed";
          screen.update();
          return;
        }
        // The pot's turn is a while off: nobody sits on this screen for it (K 1e8a5e22). It waits by itself, counted
        // down above the dock, and the Setup Guide goes on.
        if (turnAt && turnAt - Date.now() > 5_000) {
          if (!startGiftRequestCountdown(request, turnAt)) { problem = userFacingError(failureAnotherWaiting()); screen.update(); return; }
          leftUnopened = false;
          screen.close();
          return;
        }
        const sending = manager.start(request, { onWait: (next) => { turnAt = next; screen.update(); } });
        if (!sending) { problem = userFacingError(failureAnotherWaiting()); screen.update(); return; }
        phase = "sending"; screen.update();
        try {
          await sending;
          turnAt = null; phase = "sent"; leftUnopened = false;
        } catch (error) {
          problem = userFacingError(error);
          if (error?.code === "closed") status = "closed";
          phase = "ready";
        }
        screen.update();
      },
    },
    onClosed: () => { window.clearInterval(ticker); window.clearInterval(following); onDone?.(leftUnopened); },
  });
  // A request of this account to this link is already waiting (K was closed or left mid-wait): the screen shows it
  // going out, not the form again, and follows it only while the screen is up (K audit 2026-12-06 M4).
  let following = 0;
  const waiting = manager.pending();
  if (!isOwn && waiting && waiting.owner === owner && waiting.account === me) {
    phase = "sending";
    if (!manager.isRunning()) void resumeGiftRequest();
    following = window.setInterval(() => {
      if (!screen.open) { window.clearInterval(following); return; }
      if (!manager.pending()) { window.clearInterval(following); phase = asked() ? "sent" : "ready"; screen.update(); return; }
      // nothing is sending it (its wait ran out, or the account changed): kept for the next time K opens
      if (!manager.isRunning()) { window.clearInterval(following); phase = "ready"; problem = "Your gift request goes out the next time you open K."; screen.update(); }
    }, 2_000);
  }
  // the countdown, a second at a time, only while there is one (the message field keeps its focus: nothing else redraws)
  const ticker = window.setInterval(() => {
    if (!turnAt || turnAt <= Date.now()) return;
    const note = screen.el.querySelector(".gr-turn span");
    if (note) note.textContent = phase === "sending"
      ? `Your request goes out in ${clock()}, when the pot's next turn comes. Keep K open, or it goes the next time you open K.`
      : `This link takes one request every 10 minutes. The next turn is in ${clock()}: ask now and it goes out then.`;
    else screen.update();
  }, 1_000);
  /** Whose link it is, whether its pot is open (and when its next turn is), and whether this account is brand new:
   *  asked of the network every time. */
  async function check() {
    couldntCheck = false; screen.update();
    const [name, state, unused] = await Promise.all([
      Promise.resolve(deps.verifiedUsername?.(owner)).catch(() => null),
      manager.status(owner),
      // made a moment ago in this Welcome Guide: nothing to ask the network (K b5b43d9f)
      brandNew ? true : manager.isUnused(me),
    ]);
    if (!screen.open) return;
    isNew = unused; couldntCheck = unused == null;
    status = state.status;
    if (phase !== "sending") turnAt = state.readyAt;
    username = name || null;
    screen.update();
    // nil is both "no username" and "couldn't check": a few more tries before the address alone stands (K e15d1503)
    for (let attempt = 0; !username && attempt < 5; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, (5 + attempt * 5) * 1_000));
      if (!screen.open || username) return;
      const later = await Promise.resolve(deps.verifiedUsername?.(owner)).catch(() => null);
      if (!screen.open) return;
      if (later) { username = later; screen.update(); }
    }
  }
  check();
  return screen;
}
