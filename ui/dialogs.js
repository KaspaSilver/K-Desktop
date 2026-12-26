// In-app confirm / prompt / choose overlays.
//
// The browser's own `window.confirm`, `window.prompt` and `window.alert` announce themselves as
// "localhost:5173 says", which is the BROWSER speaking about the page rather than the app speaking
// to its user. On a page people are trusting with money that is the wrong voice, and it looks like
// something has gone wrong even when nothing has. These are the replacements: same shapes, same
// promise-returning ergonomics, rendered in the app's own chrome.
//
// One module rather than one per screen, so the confirm before deleting a group looks exactly like
// the confirm before wiping an account.

import { askInPanel } from "./action-menu.js";

let host = null;
let settle = null;
// What had the focus before the dialog opened (the button that opened it, usually): it gets the
// focus back once the dialog closes.
let returnFocus = null;

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function focusableIn(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.hidden && (el.getClientRects?.().length ?? 1) > 0);
}

function ensureHost() {
  if (host) return host;
  host = document.createElement("div");
  host.className = "modal-backdrop app-dialog-backdrop";
  host.hidden = true;
  // tabindex -1: a sheet with no OK button (the choices) takes the focus itself, so Escape reaches
  // it and Enter no longer lands on whatever opened it.
  host.innerHTML = `<div class="contact-modal app-dialog" role="dialog" aria-modal="true" tabindex="-1" style="outline: none" data-app-dialog-body></div>`;
  document.body.appendChild(host);

  // A click on the backdrop itself cancels a sheet; a pop-up (is-alert) closes only from one of its buttons (K f4e704f4,
  // owner 2026-12-25). A click inside does neither.
  host.addEventListener("mousedown", (event) => { if (event.target === host && !host.classList.contains("is-alert")) finish(null); });
  host.addEventListener("click", (event) => {
    if (event.target.closest("[data-app-dialog-cancel]")) { finish(null); return; }
    if (event.target.closest("[data-app-dialog-extra]")) { finish(PROMPT_EXTRA); return; }
    if (event.target.closest("[data-app-dialog-ok]")) {
      const input = host.querySelector("[data-app-dialog-input]");
      finish(input ? String(input.value) : true);
      return;
    }
    const choice = event.target.closest("[data-app-dialog-choice]");
    if (choice) finish(choice.dataset.appDialogChoice);
  });
  host.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      // Handled here: the page's own Escape (a group chat or sheet beneath) must not close too.
      event.preventDefault();
      event.stopPropagation();
      finish(null);
      return;
    }
    // Tab stays inside the dialog (aria-modal): from the last control back to the first, and back.
    if (event.key === "Tab") {
      const items = focusableIn(host);
      if (!items.length) { event.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = !items.includes(active);
      if (event.shiftKey && (active === first || outside)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (active === last || (outside && !host.contains(active)))) { event.preventDefault(); first.focus(); }
      return;
    }
    if (event.key === "Enter" && host.querySelector("[data-app-dialog-input]")) {
      event.preventDefault();
      finish(String(host.querySelector("[data-app-dialog-input]").value));
    }
  });
  return host;
}

/// The dialog about to open takes the host. One still up is replaced by it: that one's caller is
/// answered as cancelled rather than left awaiting forever (a flow holding a busy flag across its
/// confirm stayed stuck once another dialog opened over it).
function takeOver(resolve) {
  const previous = settle;
  settle = resolve;
  previous?.(null);
}

function finish(result) {
  if (host) host.hidden = true;
  const resolve = settle;
  settle = null;
  const back = returnFocus;
  returnFocus = null;
  restoreFocus(back);
  resolve?.(result);
}

// Back to the opener, if it is still on the page and nothing else took the focus meanwhile. Not
// into a text field on a touch screen, where focusing it would raise the keyboard by itself.
function restoreFocus(el) {
  if (!el || !el.isConnected || typeof el.focus !== "function") return;
  const active = document.activeElement;
  if (active && active !== document.body && !host?.contains(active)) return;
  const typing = el.matches?.("input, textarea, [contenteditable]:not([contenteditable='false'])");
  let touch = false;
  try { touch = Boolean(window.matchMedia?.("(pointer: coarse)").matches); } catch { touch = false; }
  if (typing && touch) return;
  try { el.focus({ preventScroll: true }); } catch { /* it can't take the focus */ }
}

function escape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function headerHtml(kicker, title) {
  return `
    <div class="modal-header">
      <div>${kicker ? `<p class="modal-kicker">${escape(kicker)}</p>` : ""}<h2>${escape(title)}</h2></div>
      <button class="modal-close" type="button" data-app-dialog-cancel aria-label="Close">×</button>
    </div>`;
}

/// Message lines are escaped but newlines survive, so the callers that used "\n\n" in a
/// window.confirm keep their paragraphing.
function bodyHtml(message) {
  if (!message) return "";
  // In their own scrolling area: a long text (a message's Show More) scrolls inside the dialog,
  // with the title and the buttons staying in view, instead of running off the window.
  const lines = String(message).split("\n").filter((line) => line.trim())
    .map((line) => `<p class="field-hint">${escape(line)}</p>`).join("");
  return `<div class="app-dialog-message">${lines}</div>`;
}

/// `alert`: an iOS alert (confirm / prompt / message), kept centred on a phone; choices and info
/// sheets rise from the bottom there instead (ui/sheets.js).
function present(html, focusSelector, variantClass = "", { alert = false } = {}) {
  const el = ensureHost();
  // Opening over nothing: remember where the focus was, to hand it back on close. (A dialog that
  // replaces one still up keeps the first one's opener.)
  if (el.hidden) {
    const active = document.activeElement;
    returnFocus = active && active !== document.body && !el.contains(active) ? active : null;
  }
  el.classList.toggle("is-alert", alert);
  const body = el.querySelector("[data-app-dialog-body]");
  // One host serves every dialog, so a variant (the tiles sheet) is set per presentation.
  body.classList.toggle("app-dialog-tiles", variantClass === "app-dialog-tiles");
  body.innerHTML = html;
  el.hidden = false;
  // The field or OK button; a sheet without one (the choices) focuses itself.
  const focus = (focusSelector ? el.querySelector(focusSelector) : el.querySelector("[data-app-dialog-ok]")) || body;
  focus.focus?.({ preventScroll: true });
  if (focus !== body && focus.select) focus.select();
}

/// Resolves true when confirmed, false otherwise - never rejects, so callers read as an `if`.
/// `cancelLabel`: the dismiss button's text, where iOS names it ("Keep waiting", "Keep it", "Stay").
/// The app's panel in the middle of the screen, Cancel last (K 4b37172c panelQuestion, owner 2026-12-05:
/// no confirmation is a sheet); only its choices close it. `icon`: the confirm row's own icon,
/// else one picked from its words.
export function confirmDialog({ title, message = "", kicker = null, confirmLabel = "Confirm", cancelLabel = "Cancel", destructive = false, icon = "" } = {}) {
  void kicker;
  return askInPanel({
    title,
    note: message,
    choices: [
      { id: "ok", title: confirmLabel, icon: icon || choiceIcon(confirmLabel, { destructive }), destructive },
      { id: "cancel", title: cancelLabel, icon: PANEL_ICONS.xmark },
    ],
  }).then((id) => id === "ok");
}


/// Resolves the typed string, or null when cancelled.
/// `extraLabel`: a third button between Cancel and Save (iOS alert's "Use Default"); choosing it
/// resolves PROMPT_EXTRA instead of the text.
export const PROMPT_EXTRA = Symbol("prompt-extra");
export function promptDialog({ title, label = "", message = "", kicker = null, initial = "", confirmLabel = "Save", extraLabel = "", maxLength = 120 } = {}) {
  return new Promise((resolve) => {
    takeOver(resolve);
    present(`
      ${headerHtml(kicker, title)}
      ${bodyHtml(message)}
      <div class="portfolio-editor-body">
        <label class="portfolio-editor-field">
          ${label ? `<span>${escape(label)}</span>` : ""}
          <input type="text" maxlength="${Number(maxLength) || 120}" data-app-dialog-input value="${escape(initial)}" />
        </label>
      </div>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-app-dialog-cancel>Cancel</button>
        ${extraLabel ? `<button class="secondary-button" type="button" data-app-dialog-extra>${escape(extraLabel)}</button>` : ""}
        <button class="primary-button" type="button" data-app-dialog-ok>${escape(confirmLabel)}</button>
      </div>`, "[data-app-dialog-input]", "", { alert: true });
  });
}

/// A sheet of caller-built HTML (already escaped) with one Done button: for lists that a plain
/// message cannot carry, such as who reacted to a message.
export function infoSheet({ title, html = "", kicker = null, confirmLabel = "Done" } = {}) {
  return new Promise((resolve) => {
    takeOver(() => resolve(true));
    present(`
      ${headerHtml(kicker, title)}
      <div class="app-dialog-sheet-body">${html}</div>
      <div class="modal-actions">
        <button class="primary-button" type="button" data-app-dialog-ok>${escape(confirmLabel)}</button>
      </div>`);
  });
}

/// A message with one button: resolves once dismissed. The panel in the middle (K noticeInPanel).
export function alertDialog({ title, message = "", kicker = null, confirmLabel = "OK" } = {}) {
  void kicker;
  return askInPanel({ title, note: message, choices: [{ id: "ok", title: confirmLabel, icon: PANEL_ICONS.check }] }).then(() => true);
}

/// The panel's round icons for a choice that brings none (K's SF Symbols): stroke, no fill, currentColor.
const panelSvg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const PANEL_ICONS = {
  xmark: panelSvg('<path d="M6 6l12 12M18 6 6 18"/>'),
  check: panelSvg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  trash: panelSvg('<path d="M3.5 6.5h17"/><path d="M18.5 6.5V19a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6.5"/><path d="M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/>'),
  logout: panelSvg('<path d="M14 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H14"/><path d="M10 12h10.5"/><path d="m17 8.5 3.5 3.5-3.5 3.5"/>'),
  block: panelSvg('<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>'),
  copy: panelSvg('<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>'),
  open: panelSvg('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'),
  pencil: panelSvg('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  backup: panelSvg('<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 16v2.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V16"/>'),
  sync: panelSvg('<path d="M19.5 9A8 8 0 0 0 5 7.5L4 9"/><path d="M4 4.5V9h4.5"/><path d="M4.5 15A8 8 0 0 0 19 16.5l1-1.5"/><path d="M20 19.5V15h-4.5"/>'),
  list: panelSvg('<path d="m4 6.5 1.5 1.5L8 5.5"/><path d="m4 12.5 1.5 1.5L8 11.5"/><path d="m4 18.5 1.5 1.5L8 17.5"/><path d="M11 7h9M11 13h9M11 19h9"/>'),
  bell: panelSvg('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
  bellSlash: panelSvg('<path d="M8.2 5.9A6 6 0 0 1 18 11v4.2M18 18.5H4.5l1.5-2V11c0-.9.2-1.8.6-2.6"/><path d="M10 20.5a2 2 0 0 0 4 0"/><path d="m3.5 3.5 17 17"/>'),
  card: panelSvg('<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h3"/>'),
  coins: panelSvg('<ellipse cx="9" cy="7" rx="5.5" ry="2.5"/><path d="M3.5 7v4c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5V7"/><path d="M9.5 16.4c.9 1.2 3 2.1 5.5 2.1 3 0 5.5-1.1 5.5-2.5v-4c0-1.2-1.8-2.2-4.3-2.4"/>'),
  key: panelSvg('<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2"/>'),
  send: panelSvg('<path d="M12 19.5V5"/><path d="m6 11 6-6 6 6"/>'),
  share: panelSvg('<path d="M12 15V4"/><path d="m8 8 4-4 4 4"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/>'),
  chevron: panelSvg('<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>'),
  person: panelSvg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="10" r="3"/><path d="M6.6 18.2a6.5 6.5 0 0 1 10.8 0"/>'),
  chat: panelSvg('<path d="M3.5 13.5V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7.5l-4 3z"/><path d="M15.5 8.5h3a2 2 0 0 1 2 2V18l-3-2.5h-6a2 2 0 0 1-2-2V13"/>'),
  eyeSlash: panelSvg('<path d="M3 12s3.2-6.5 9-6.5c1.6 0 3 .5 4.2 1.2M21 12s-1.2 2.4-3.6 4.3A8.7 8.7 0 0 1 12 18.5c-5.8 0-9-6.5-9-6.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M4 4l16 16"/>'),
  flag: panelSvg('<path d="M5 21V4"/><path d="M5 4.5h12l-2.5 4 2.5 4H5"/>'),
  hand: panelSvg('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M11 10V4a1.5 1.5 0 0 1 3 0v6"/><path d="M14 10V5.5a1.5 1.5 0 0 1 3 0V13"/><path d="M17 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.3 14a1.5 1.5 0 0 1 2.3-1.9L8 13.5"/>'),
  speaker: panelSvg('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  speakerSlash: panelSvg('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>'),
  activity: panelSvg('<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>'),
  globe: panelSvg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.5 5.2 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.2-3.5-8.5s1.1-6.2 3.5-8.5z"/>'),
  repost: panelSvg('<path d="M4 10.5V9a3 3 0 0 1 3-3h11"/><path d="m15 3 3 3-3 3"/><path d="M20 13.5V15a3 3 0 0 1-3 3H6"/><path d="m9 21-3-3 3-3"/>'),
  undo: panelSvg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  link: panelSvg('<path d="M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7"/><path d="M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>'),
  openApp: panelSvg('<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M10 14l5.5-5.5M10.5 8.5h5v5"/>'),
  folder: panelSvg('<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
  pie: panelSvg('<path d="M12 3.5v8.5h8.5A8.5 8.5 0 1 1 12 3.5z"/><path d="M15 3.8A8.5 8.5 0 0 1 20.2 9H15z"/>'),
  personPlus: panelSvg('<circle cx="10" cy="8" r="3.5"/><path d="M3.5 19.5a6.5 6.5 0 0 1 13 0"/><path d="M19 8v6M16 11h6"/>'),
  quote: panelSvg('<path d="M4 5.5h16v10H10l-4 3.5v-3.5H4z"/><path d="M9 9.5h.01M12 9.5h.01M15 9.5h.01"/>'),
};
export { PANEL_ICONS as DIALOG_PANEL_ICONS };

/// The icon a choice's words call for, where the caller gave none.
export function choiceIcon(title, { destructive = false, fallback = "check" } = {}) {
  const t = String(title || "").toLowerCase();
  if (/^(cancel|keep|stay|not now|no\b|don.t|go back|back$|close)/.test(t)) return PANEL_ICONS.xmark;
  if (/log ?out|sign ?out|leave/.test(t)) return PANEL_ICONS.logout;
  if (/profile/.test(t)) return PANEL_ICONS.person;
  if (/^open chat|message them|^chat/.test(t)) return PANEL_ICONS.chat;
  if (/^hide|^unhide/.test(t)) return PANEL_ICONS.eyeSlash;
  if (/^report/.test(t)) return PANEL_ICONS.flag;
  if (/^block|^unblock/.test(t)) return PANEL_ICONS.hand;
  if (/^unmute/.test(t)) return PANEL_ICONS.speaker;
  if (/^mute/.test(t)) return PANEL_ICONS.speakerSlash;
  if (/activity/.test(t)) return PANEL_ICONS.activity;
  if (/^quote/.test(t)) return PANEL_ICONS.quote;
  if (/open link|website|browser/.test(t)) return PANEL_ICONS.globe;
  if (/ignore/.test(t)) return PANEL_ICONS.block;
  if (/delete|remove|clear|wipe|discard|erase|forget|reset|revoke|unpair|disconnect/.test(t)) return PANEL_ICONS.trash;
  if (/re-?sync|retry|try again|refresh|replace|switch/.test(t)) return PANEL_ICONS.sync;
  if (/select|pick|choose/.test(t)) return PANEL_ICONS.list;
  if (/copy/.test(t)) return PANEL_ICONS.copy;
  if (/share/.test(t)) return PANEL_ICONS.share;
  if (/rename|edit/.test(t)) return PANEL_ICONS.pencil;
  if (/back ?up|export|download|save/.test(t)) return PANEL_ICONS.backup;
  if (/words|passphrase|password|key/.test(t)) return PANEL_ICONS.key;
  if (/notification|turn off/.test(t)) return /off/.test(t) ? PANEL_ICONS.bellSlash : PANEL_ICONS.bell;
  if (/card/.test(t)) return PANEL_ICONS.card;
  if (/crypto|coin|buy|sell|swap/.test(t)) return PANEL_ICONS.coins;
  if (/send|tip|pay/.test(t)) return PANEL_ICONS.send;
  if (/open|view|show|go to/.test(t)) return PANEL_ICONS.open;
  if (destructive) return PANEL_ICONS.trash;
  return PANEL_ICONS[fallback] || PANEL_ICONS.check;
}

/// Icons for tile options (iOS ActionSheetRow's SF Symbols), drawn by the `.action-tile-icon`
/// CSS: stroke, no fill, currentColor. Trusted markup - callers pass these, never user text.
const tileSvg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
export const ACTION_TILE_ICONS = {
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4"/><path d="m8 8 4-4 4 4"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/></svg>',
  envelopeOpen: tileSvg('<path d="M3 10.5 12 4l9 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19z"/><path d="m3 10.5 9 6 9-6"/>'),
  envelopeBadge: tileSvg('<path d="M14 5.5H4.5A1.5 1.5 0 0 0 3 7v11a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18v-7"/><path d="m3 7.5 9 6 3.2-2.1"/><circle cx="19" cy="5.5" r="2.5"/>'),
  bell: tileSvg('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
  // eye.slash (Manage Addresses' swipe to hide, K b0f0a4e6)
  eyeSlash: tileSvg('<path d="M3 12s3.2-6.5 9-6.5c1.6 0 3 .5 4.2 1.2M21 12s-1.2 2.4-3.6 4.3A8.7 8.7 0 0 1 12 18.5c-5.8 0-9-6.5-9-6.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M4 4l16 16"/>'),
  bellSlash: tileSvg('<path d="M8.2 5.9A6 6 0 0 1 18 11v4.2M18 18.5H4.5l1.5-2V11c0-.9.2-1.8.6-2.6"/><path d="M10 20.5a2 2 0 0 0 4 0"/><path d="m3.5 3.5 17 17"/>'),
  pin: tileSvg('<path d="M9 3.5h6l-1 6 3.5 3.5h-11L10 9.5z"/><path d="M12 13v7.5"/>'),
  unpin: tileSvg('<path d="M9 3.5h6l-1 6 3.5 3.5h-11L10 9.5z"/><path d="M12 13v7.5"/><path d="m4 4 16 16"/>'),
  trash: tileSvg('<path d="M3.5 6.5h17"/><path d="M18.5 6.5V19a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6.5"/><path d="M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/>'),
  link: tileSvg('<path d="M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7"/><path d="M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>'),
  camera: tileSvg('<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1.1-1.6A1 1 0 0 1 9.6 4h4.8a1 1 0 0 1 .8.4L16.3 6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.2"/>'),
  // play.rectangle.on.rectangle, KaChat iOS d7c56280's GIF tile
  gif: tileSvg('<rect x="7.5" y="7.5" width="13.5" height="11.5" rx="2"/><path d="M3.5 15V6a2 2 0 0 1 2-2h11"/><path d="M12.5 10.8v5.4l4.3-2.7z"/>'),
  photo: tileSvg('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m5 17 4.5-4.5 3.2 3.2 2.3-2.3L19 17"/>'),
  mic: tileSvg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v4M9 21h6"/>'),
  file: tileSvg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
};

/// One of several named options, resolved as the chosen option's `id`, or null when cancelled.
/// Replaces the pattern of listing options in a prompt and asking for a number.
///
/// `layout: "tiles"` (iOS ActionSheetTiles, cdac6d0) draws the options as square tiles, three to
/// a row: `option.icon` (trusted SVG/HTML, e.g. from ACTION_TILE_ICONS) over the short `title`,
/// with `subtitle` moved to the tooltip and the accessible description. The long-press menus use
/// it; every other sheet keeps the default row form.
/// `footer`: a line under the rows (iOS: Manage Addresses' discovery summary under its actions).
/// Rows may carry `leadingHtml` / `trailingHtml` (trusted markup the caller built and escaped, e.g.
/// the account switcher's pictures and its Signed in mark, K 8cb4c88e) and an extra `className`;
/// the leading piece is drawn first by CSS (`.cold-action-leading { order: -1 }`).
// `messageHtml` (instead of `message`) is markup the caller wrote itself, for a link in the text;
// never pass it anything from a message, a name or a server.
//
// Every choice is the app's panel in the middle of the screen now (K 4b37172c, owner 2026-12-05: no menu,
// choice or confirmation is a sheet): each option a row with its round icon (`icon`, else one from its
// words; `leadingHtml`, a picture, takes its place), its `subtitle` under its name, `footer` under the
// rows, and Cancel last (added when the caller has none); only a choice closes it. Only a
// sheet with `messageHtml` (Delete Account's warning, which K keeps as a sheet) stays the old centred one.
export function chooseDialog({ title, message = "", messageHtml = "", kicker = null, options = [], layout = "rows", footer = "", footerHtml = "" } = {}) {
  if (!messageHtml && !footerHtml) return chooseInPanel({ title, message, options, footer });
  const tiles = layout === "tiles";
  return new Promise((resolve) => {
    takeOver(resolve);
    const list = (options || []).filter(Boolean);
    present(`
      ${headerHtml(kicker, title)}
      ${messageHtml ? `<div class="app-dialog-message"><p class="field-hint">${messageHtml}</p></div>` : bodyHtml(message)}
      ${tiles ? `
      <div class="action-tiles">
        ${list.map((option) => `
          <button type="button" class="action-tile${option.destructive ? " action-tile-danger" : ""}" data-app-dialog-choice="${escape(option.id)}"${option.subtitle ? ` title="${escape(option.subtitle)}" aria-description="${escape(option.subtitle)}"` : ""}${option.disabled ? " disabled" : ""}>
            <span class="action-tile-icon" aria-hidden="true">${option.icon || ""}</span>
            <span class="action-tile-title">${escape(option.title)}</span>
          </button>`).join("")}
      </div>` : `
      <div class="cold-action-rows">
        ${list.map((option) => `
          <button type="button" class="cold-action-row${option.destructive ? " cold-action-row-danger" : ""}${option.className ? ` ${escape(option.className)}` : ""}" data-app-dialog-choice="${escape(option.id)}"${option.disabled ? " disabled" : ""}>
            <span class="cold-action-copy">
              <strong>${escape(option.title)}</strong>
              ${option.subtitle ? `<small>${escape(option.subtitle)}</small>` : ""}
            </span>
            ${option.leadingHtml ? `<span class="cold-action-leading">${option.leadingHtml}</span>` : ""}
            ${option.trailingHtml || ""}
          </button>`).join("")}
      </div>`}
      ${footer ? `<p class="field-hint app-dialog-footer">${escape(footer)}</p>` : ""}
      ${footerHtml /* trusted markup under the rows (Manage Addresses' New Address warning, K 824a30bb) */ || ""}`, null, tiles ? "app-dialog-tiles" : "");
  });
}

const CANCELLED = Symbol("cancelled");
function chooseInPanel({ title, message, options, footer }) {
  // what can't be done now stays, dimmed (K; audit 2026-12-05-2 L20)
  const list = (options || []).filter(Boolean);
  const last = list.at(-1);
  const hasCancel = last && (last.id === "cancel" || /^cancel$/i.test(String(last.title || "")));
  const choices = list.map((option, index) => ({
    id: option.id,
    title: option.title,
    hint: option.subtitle || "",
    showsHint: Boolean(option.subtitle),
    icon: option.icon || choiceIcon(option.title, { destructive: option.destructive, fallback: "chevron" }),
    picture: option.leadingHtml || "",
    destructive: Boolean(option.destructive),
    startsGroup: Boolean(option.startsGroup) || (hasCancel && index === list.length - 1 && list.length > 2),
    checked: typeof option.checked === "boolean" ? option.checked : (option.trailingHtml ? true : undefined),
    disabled: Boolean(option.disabled),
  }));
  if (!hasCancel) choices.push({ id: CANCELLED, title: "Cancel", icon: PANEL_ICONS.xmark, startsGroup: choices.length > 2 });
  return askInPanel({ title, note: message, warning: footer, choices })
    .then((id) => (id === CANCELLED ? null : id));
}

/// What an error says when a person has to read it (iOS UserFacingError). The app's own errors
/// carry sentences already written for the user, so those pass through with any developer prefix
/// stripped; the browser's network and parse errors are translated into something a person can act on.
export function userFacingError(error) {
  const fallback = "Something went wrong. Please try again.";
  if (error == null) return fallback;
  const name = String(error?.name || "");
  let text = String(error?.message ?? error ?? "").trim();
  if (name === "AbortError" || /^(aborted|cancelled|canceled)\.?$/i.test(text)) return "Cancelled.";
  if (/failed to fetch|networkerror when attempting|load failed|network request failed|err_network|err_internet_disconnected/i.test(text)) {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  if (name === "SyntaxError" && /json|unexpected token|unexpected end of/i.test(text)) {
    return "The server sent something the app couldn't read. Try again in a moment.";
  }
  if (/timed? ?out/i.test(text) && text.length < 80) return "The connection timed out. Check your connection and try again.";
  for (const prefix of ["Network error: ", "API error: ", "RPC error: ", "Error: ", "TypeError: "]) {
    if (text.startsWith(prefix)) text = text.slice(prefix.length);
  }
  // a node's own words, with two transaction ids in them (K 47463893: a payment too cheap for a busy network waited an hour)
  if (text.includes("already spent by transaction") && text.includes("mempool")) {
    return "An earlier payment from this address is still waiting for the network, so it can't pay again yet. Try again later, or pay from another address.";
  }
  return text || fallback;
}

/// Drop-in replacements for a bare `confirm(text)` / `prompt(text, initial)`.
///
/// The app had twenty-two of these, each with its wording already written as one string. Splitting
/// every one by hand into a title and a body would have been twenty-two chances to change what a
/// warning says while moving it. These keep the text exactly as it was: the first line becomes the
/// heading, the rest the body, which is how those strings were already written - a short question,
/// then the consequences after a blank line.
export function confirmText(text, options = {}) {
  const [first, ...rest] = String(text ?? "").split("\n");
  return confirmDialog({
    title: first.trim() || "Confirm",
    message: rest.join("\n").trim(),
    ...options,
  });
}

