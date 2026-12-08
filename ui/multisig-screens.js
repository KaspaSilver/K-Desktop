// KasSigner multisig's screens (K 345a03c3 and e36493c5 MultisigViews.swift, owner 2026-12-03): a wallet that moves
// only when M of its N KasSigners sign. Its card on Cold Storage, its page (laid out as any Cold Storage account),
// setting one up by where its keys are, its keys, and one transaction from its first signature to the network.
// Signers somewhere else copy and paste (the text functions in ui/multisig.js); nothing here touches a chat.
//
// What a transaction does is always read from the transaction itself, never from what was typed. The rules are in
// ui/multisig.js and ui/multisig-manager.js; the Send steps are Cold Storage's own (ui/coldstorage.js, with a
// multisig wallet, or one of its addresses, as their source).

import { KAS_UNIT } from "../engine/network.js";
import { drawKasSignerFrame } from "../engine/qr.js";
import { actionMenuIsOpen, askInPanel, noticeInPanel, registerActionMenu } from "./action-menu.js";
import { promptDialog, userFacingError } from "./dialogs.js";
import { startInlineRename } from "./inline-rename.js";
import { QR_V11, QrFrameAccumulator, V11_FRAME_MS, looksLikeKspt, v11Display } from "./kspt.js";
import { MULTISIG_MAX_KEYS, MultisigGroup, MultisigTransaction, RECEIVE_CHAIN, inviteText, keyText, keysInText, ksptFromText, multisigError, placeKey, progressText, readMultisigImport, requestText, shortKpub, walletText } from "./multisig.js";
import { isHidden, lastReachable, ownBranch, withHidden, withOwn, withRevealed } from "./multisig-manager.js";
import { scanQrCode } from "./qr-scan.js";
import { createSwipeUpScreen, formatSompiPlain } from "./send-kaspa-components.js";
import { reviewRowHtml, stepQuestionHtml } from "./send-steps.js";

let deps = null;
let manager = null;
const esc = (value) => deps.escapeHtml(String(value ?? ""));
const kas = (sompi) => `${formatSompiPlain(sompi)} ${KAS_UNIT}`;
const icon = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICONS = {
  keys: icon('<circle cx="8.4" cy="8.4" r="4.4"/><path d="m11.6 11.6 8 8M16.8 16.8l2.200-2.200M14.200 14.200l1.9-1.9"/>'),
  people: icon('<circle cx="9" cy="8" r="3.400"/><path d="M2.8 19.5c.6-3.7 3-5.8 6.200-5.8s5.6 2.1 6.200 5.8"/><path d="M15.5 4.9a3.200 3.200 0 0 1 0 6.200M17.200 14.1c2.3.6 3.7 2.400 4.1 5.400"/>'),
  sign: icon('<path d="M3 17c2.200-5.6 5-11.5 7-10.6 2.400 1.1-3.400 9-1.400 9.8 1.6.6 3-3.6 4.6-3.400 1.3.2-.2 2.9 1.200 3.200 1.5.3 2-1.6 3.6-1.6"/><path d="M4 20.5h16"/>'),
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  ring: icon('<circle cx="12" cy="12" r="9" stroke-dasharray="3 3.3"/>'),
  seal: icon('<circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none"/><path d="m8 12.3 2.7 2.7L16 9.400" stroke="#000"/>'),
  circle: icon('<circle cx="12" cy="12" r="9"/>'),
  copy: icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  paste: icon('<path d="M9 4h6v3H9z"/><path d="M9 5.5H7A1.5 1.5 0 0 0 5.5 7v12A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V7A1.5 1.5 0 0 0 17 5.5h-2"/>'),
  scan: icon('<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M7.5 12h9"/>'),
  warn: icon('<path d="M10.3 3.9 2.6 17.5a2 2 0 0 0 1.7 3h15.400a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.400 0Z"/><path d="M12 9v4.5M12 17h.01"/>'),
  info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  eye: icon('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),
  close: icon('<path d="m7 7 10 10M17 7 7 17"/>'),
  minus: icon('<path d="M6 12h12"/>'), plus: icon('<path d="M12 6v12M6 12h12"/>'),
  back: icon('<path d="M15 5.5 8.5 12l6.5 6.5"/>'), chevron: icon('<path d="m9 6 6 6-6 6"/>'),
  trash: icon('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1.5 1.5 0 0 0 1.5 1.400h7A1.5 1.5 0 0 0 17 20l1-13M9 7V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2"/>'),
  clock: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  layers: icon('<path d="m12 3 9 4.5-9 4.5-9-4.5Z"/><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>'),
  tray: icon('<path d="M4 13.5 6 6a1.5 1.5 0 0 1 1.5-1h9A1.5 1.5 0 0 1 18 6l2 7.5V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z"/><path d="M4 13.5h4.5l1 2h5l1-2H20M12 5v6M9.5 8.5 12 11l2.5-2.5"/>'),
  restore: icon('<path d="M4 11a8 8 0 1 1 2.3 5.7"/><path d="M4 5v6h6"/>'),
  forward: icon('<circle cx="12" cy="12" r="9"/><path d="M8 12h8M12.5 8.5 16 12l-3.5 3.5"/>'),
  doc: icon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>'),
  phone: icon('<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>'),
  list: icon('<path d="m4 6.5 1.5 1.5L8 5.5M4 12.5 5.5 14 8 11.5M4 18.5 5.5 20 8 17.5M11.5 7H20M11.5 13H20M11.5 19H20"/>'),
  hide: icon('<path d="M3 3l18 18"/><path d="M10.6 5.1A9.9 9.9 0 0 1 12 5c5 0 9 4.5 10 7a13 13 0 0 1-2.7 3.8M6.5 6.6C4 8.3 2.5 10.7 2 12c1 2.5 5 7 10 7a9.7 9.7 0 0 0 4-.9"/>'),
  rename: icon('<path d="M16.9 4.5a2.1 2.1 0 0 1 3 3L8.5 18.9 4 20l1.1-4.5Z"/>'),
  bell: icon('<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2ZM10 21h4"/>'),
  bellSlash: icon('<path d="M8.200 5.9A6 6 0 0 1 18 11v5l2 2H8M6 11v5l-2 2h4M10 21h4M3 3l18 18"/>'),
  up: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'), down: icon('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  refresh: icon('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>'),
};
const tagHtml = (group) => `<span class="msig-tag">${esc(group.title)}</span>`;
const noteHtml = (glyph, text, tone = "") => `<p class="msig-note${tone ? ` ${tone}` : ""}">${ICONS[glyph]}<span>${esc(text)}</span></p>`;
/** "1 … 2 … 3 …": what to do, in order. */
const stepsHtml = (steps) => `<ol class="msig-steps">${steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>`;
const refuse = (message, title = "Couldn't Use That") => noticeInPanel(title, message);
const problem = (error, title) => refuse(userFacingError(error), title);

// MARK: - Screens over the page, one on the other

const shown = [];
/**
 * A screen in Cold Storage's step frame. `html()` draws it; `on[name](element, event)` answers a click on
 * `data-msig="name"`; `onInput(event)`; `onClosed()`. Returns `{ el, update(), close(), open }`.
 */
function present(name, { html, on = {}, onInput = null, onClosed = null, mayClose = () => true, label = "Multisig" }) {
  const el = document.createElement("div");
  el.className = "modal-backdrop msig-backdrop";
  el.dataset.msigScreen = name;
  el.innerHTML = `<div class="contact-modal cold-send-modal ss-host msig-modal" role="dialog" aria-modal="true" aria-label="${esc(label)}"><div class="ss-layer" data-msig-layer></div></div>`;
  document.body.append(el);
  const layer = el.querySelector("[data-msig-layer]");
  const screen = {
    el, layer, open: true, mayClose,
    update() {
      if (!screen.open) return;
      const top = layer.querySelector(".ss-body")?.scrollTop || 0;
      layer.innerHTML = html();
      const body = layer.querySelector(".ss-body");
      if (body) body.scrollTop = top;
      paintCodes(layer);
    },
    close() {
      if (!screen.open) return;
      screen.open = false;
      shown.splice(shown.indexOf(screen), 1);
      el.remove();
      onClosed?.();
    },
  };
  shown.push(screen);
  el.addEventListener("click", (event) => {
    const button = event.target.closest("[data-msig]");
    if (!button || button.disabled) return;
    if (button.dataset.msig === "close") { if (screen.mayClose()) screen.close(); return; }
    on[button.dataset.msig]?.(button, event);
  });
  if (onInput) el.addEventListener("input", onInput);
  screen.update();
  return screen;
}
if (typeof document !== "undefined") document.addEventListener("keydown", (event) => {
  const top = shown.at(-1);
  if (event.key !== "Escape" || event.defaultPrevented || !top || actionMenuIsOpen() || document.querySelector(".app-dialog-backdrop:not([hidden]), .cold-scan-modal")) return;
  event.preventDefault();
  if (top.mayClose()) top.close();
});
/** A notification opened something else, or another account came in. A send going out keeps its screen. */
export function closeMultisigScreens({ force = false } = {}) {
  for (const screen of [...shown].reverse()) if (force || screen.mayClose()) screen.close();
}

function stepHtml({ title, body, back = null, continueTitle = "Continue", continueOn = "next", canContinue = true, cancel = "close", cancelTitle = "Cancel", className = "" }) {
  return `
    <section class="ss-step${back ? "" : " ss-first"} ${className}">
      <header class="ss-head">
        ${back ? `<button type="button" class="ss-back" data-msig="${back}" aria-label="Back">${ICONS.back}</button>` : ""}
        <h2 class="ss-title">${esc(title)}</h2>
        ${back ? `<button type="button" class="ss-cancel" data-msig="${cancel}">${esc(cancelTitle)}</button>` : ""}
      </header>
      <div class="ss-body">${body}</div>
      <div class="ss-bar">
        ${back || !cancelTitle ? "" : `<button type="button" class="ss-bar-cancel" data-msig="${cancel}">${esc(cancelTitle)}</button>`}
        ${continueTitle ? `<button type="button" class="ss-continue" data-msig="${continueOn}"${canContinue ? "" : " disabled"}>${esc(continueTitle)}</button>` : ""}
      </div>
    </section>`;
}
const wideHtml = (action, glyph, title, { quiet = false, disabled = false, done = false } = {}) =>
  `<button type="button" class="msig-wide${quiet ? " quiet" : ""}${done ? " done" : ""}" data-msig="${action}"${disabled ? " disabled" : ""}>${ICONS[glyph]}<span>${esc(title)}</span></button>`;
/** A choice with a line under it. */
const rowHtml = ({ action, attrs = "", glyph, title, hint }) => `<button type="button" class="msig-row" data-msig="${action}" ${attrs}><span class="msig-row-icon">${ICONS[glyph]}</span><span class="msig-row-copy"><strong>${esc(title)}</strong><small>${esc(hint)}</small></span>${ICONS.chevron}</button>`;
/** A button that copies `text()` and says so until it's another text. */
function copyAction(screen, text, onCopy = () => {}) {
  let copied = null;
  return {
    html: (title, options = {}) => (copied != null && copied === text() ? wideHtml("copy", "check", "Copied", options) : wideHtml("copy", "copy", title, options)),
    run: async () => { const what = text(); try { await deps.copyText(what); } catch { deps.showToast("Couldn't copy it.", { style: "error" }); return; } copied = what; onCopy(); screen().update(); },
  };
}

// MARK: - Codes: a KasSigner reads them a frame at a time

/** The place of an animated code; paintCodes draws it and keeps it moving while it's on the page. */
const codeHtml = (payload, format, size = 260) => {
  const frames = v11Display(payload, format);
  return `<div class="msig-code" style="--size:${size}px" data-msig-code="${frames.map((frame) => btoa(String.fromCharCode(...frame))).join(",")}"><canvas width="480" height="480"></canvas>${frames.length > 1 ? `<span class="msig-code-dots">${frames.map(() => "<i></i>").join("")}</span>` : ""}</div>`;
};
function paintCodes(root) {
  for (const box of root.querySelectorAll("[data-msig-code]")) {
    const frames = box.dataset.msigCode.split(",").map((text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
    const canvas = box.querySelector("canvas");
    const dots = [...box.querySelectorAll("i")];
    let at = 0;
    const draw = () => {
      drawKasSignerFrame(canvas, frames[at]).then(() => { canvas.style.width = ""; canvas.style.height = ""; }).catch((error) => deps.log?.(`Multisig QR failed: ${error.message}`));
      dots.forEach((dot, i) => dot.classList.toggle("on", i === at));
    };
    draw();
    if (frames.length < 2) continue;
    const timer = window.setInterval(() => {
      if (!box.isConnected) { window.clearInterval(timer); return; }
      at = (at + 1) % frames.length;
      draw();
    }, V11_FRAME_MS);
  }
}
/** Scans codes until one of `formats` is whole and `accept(bytes)` takes it, or text is typed. Null on Cancel. */
function scanCodes({ title, hint, formats, accept, acceptText, manualLabel, manualPlaceholder = "", manualHint = "" }) {
  // one per kind of KasSigner code looked for: they keep their own frames
  const readers = formats.map((v11Format) => new QrFrameAccumulator((bytes) => accept(bytes), { v11Format }));
  return scanQrCode({
    title, hint, manualTitle: "Paste it instead", manualLabel, manualPlaceholder, manualHint, mono: true,
    binary(bytes) {
      for (const reader of readers) { const whole = reader.addFrame(bytes); if (whole) return { value: whole }; }
      const furthest = readers.map((reader) => reader.progress).filter(Boolean).sort((a, b) => b.received - a.received)[0];
      return { status: furthest ? `${furthest.received} / ${furthest.total} frames` : null };
    },
    validate: (text) => (acceptText(text) ? null : "That isn't a multisig code K can read."),
  });
}
const scanImport = (wanted) => scanCodes({
  title: wanted === "key" ? "Scan Key" : "Scan Wallet", hint: "Point the camera at the code on the KasSigner", formats: [QR_V11.formatKpub, QR_V11.formatDescriptor],
  accept: canImport, acceptText: canImport, manualLabel: "Key or descriptor", manualPlaceholder: "kpub... or multi_hd45(...)",
});
function canImport(source) { try { readMultisigImport(source); return true; } catch { return false; } }
const scanKspt = (title, hint) => scanCodes({
  title, hint, formats: [QR_V11.formatKspt], accept: looksLikeKspt, acceptText: ksptFromText, manualLabel: "Transaction or reply", manualHint: "The text another signer sent you.",
}).then((found) => (typeof found === "string" ? ksptFromText(found) : found));
/** What's on the clipboard, or typed where a browser won't read it. Null on Cancel. */
async function pastedText(label) {
  try { const text = (await navigator.clipboard.readText())?.trim(); if (text != null) return text; } catch { /* not allowed to read it */ }
  return promptDialog({ title: "Paste", label, confirmLabel: "Use This", maxLength: 20000 });
}

// MARK: - Its card on the Cold Storage list (K MultisigWalletCard)

export const multisigAvailable = () => Boolean(manager?.available());
/** Multisig is finished but not offered yet (owner, 2026-12-03): every push goes live, and no real KasSigner has
 *  signed here. True brings it all back. The dev server always has it, so K's changes are still ported and tested. */
const MULTISIG_OFFERED = false;
const multisigOffered = () => MULTISIG_OFFERED || import.meta.env?.DEV === true;
/** Whether one can be added. Whoever already has a wallet here keeps all of it but the button. */
export const multisigOpens = () => multisigAvailable() && (multisigOffered() || manager.wallets.length > 0);
export function multisigWalletCount() { return multisigAvailable() ? manager.wallets.length : 0; }
export function multisigCardsHtml(worthHtml) {
  if (!multisigAvailable()) return "";
  return manager.wallets.map((wallet) => {
    const sompi = manager.balance(wallet.id);
    const button = (action, glyph, title, attrs = "") => `<button type="button" class="address-card-action" data-msig-card-action="${action}" data-id="${esc(wallet.id)}" ${attrs}><span class="address-card-action-circle">${ICONS[glyph]}</span><span>${title}</span></button>`;
    return `
      <div class="spending-address-row address-card cold-account-card msig-card" data-msig-wallet-card="${esc(wallet.id)}">
        <div class="address-card-body" data-msig-open="${esc(wallet.id)}" role="button" tabindex="0" aria-label="Open ${esc(wallet.label)}">
          <span class="address-card-head"><span class="cold-card-lock msig-card-glyph" aria-hidden="true">${ICONS.people}</span><strong class="address-card-name">${esc(wallet.label)}</strong>${tagHtml(wallet.group)}
            <button type="button" class="cold-card-corner cold-card-trash" data-msig-remove="${esc(wallet.id)}" aria-label="Remove" title="Remove">${ICONS.trash}</button>
          </span>
          <span class="address-card-amount">${sompi === undefined ? `-- ${KAS_UNIT}` : esc(kas(sompi))}</span>
          ${sompi === undefined ? "" : worthHtml(Number(sompi))}
          ${manager.spendsOf(wallet.id).length ? `<span class="msig-waiting">${ICONS.sign}Waiting for Signatures</span>` : ""}
          <span class="address-card-actions">${button("keys", "keys", "Keys")}${button("rename", "rename", "Rename", "data-rename-button")}${button("alerts", wallet.notify ? "bell" : "bellSlash", wallet.notify ? "Alerts On" : "Alerts Off")}</span>
          <span class="address-card-history">Tap to Open${ICONS.chevron}</span>
        </div>
      </div>`;
  }).join("");
}
export const multisigButtonHtml = () => (multisigAvailable() && multisigOffered() ? `<button type="button" class="msig-wide quiet msig-list-button" data-msig-setup>${ICONS.people}<span>Multisig Wallet</span></button>` : "");
registerActionMenu("[data-msig-remove]", {
  label: "Remove", placement: "card",
  question: { title: "Remove Multisig Wallet?", note: "K stops watching it and drops any transaction waiting for signatures. The Kaspa stays with its cosigners. To add it again you need its descriptor, so copy that from Keys first." },
  items: (button) => [
    { id: "remove", title: "Remove", icon: ICONS.trash, destructive: true, action() { manager.remove(button.dataset.msigRemove); deps.onChanged?.({}); } },
    { id: "cancel", title: "Cancel", icon: ICONS.close, action() {} },
  ],
});
/** A click on the list's multisig cards and button, or on a wallet's page. True when it was one. `open(id)` shows a
 *  wallet's page, null goes back to the list; `openAddress(entry)` one address's history. */
export function handleMultisigClick(event, { root, open, openAddress, repaint }) {
  const hit = (selector) => event.target.closest(selector);
  if (hit("[data-msig-setup]")) { openMultisigSetup(); return true; }
  const action = hit("[data-msig-card-action]");
  if (action) { cardAction(action.dataset.msigCardAction, action.dataset.id, { root, repaint }); return true; }
  const page = hit("[data-msig-page]");
  if (page && !page.disabled) { pageAction(page.dataset.msigPage, page, { root, open, repaint }); return true; }
  const address = hit("[data-msig-address]");
  if (address) { const item = shownItems(manager.wallet(pageId)).find(({ place }) => placeKey(place) === address.dataset.msigAddress); if (item) openAddress(item); return true; }
  const card = hit("[data-msig-open]");
  if (card) { open(card.dataset.msigOpen); return true; }
  return false;
}
function cardAction(action, id, { root, repaint }) {
  const wallet = manager.wallet(id);
  if (!wallet) return;
  if (action === "keys") openKeys(id);
  else if (action === "alerts") {
    manager.update(id, () => ({ notify: !wallet.notify }));
    deps.showToast(wallet.notify ? "No more notifications when this account receives Kaspa." : "You'll be notified when this account receives Kaspa.");
  } else if (action === "rename") {
    startInlineRename(root.querySelector(`[data-msig-wallet-card="${CSS.escape(id)}"]`), {
      key: `msig:${id}`, current: wallet.label, placeholder: wallet.label, onChange: (text) => { if (text.trim()) manager.update(id, () => ({ label: text.trim() })); }, onDone: repaint,
    });
  }
}

// MARK: - A wallet's page (K MultisigWalletView), as any Cold Storage account: the total, then a card for each address

let pageId = null;
/** Whether an empty address was ever used; missing while not known. */
const usedByAddress = new Map();
/** The own branch's addresses on the list, and any other that holds Kaspa, hidden or not: unused first, newest first,
 *  then the used ones by number. `sompi` null until the coins have been read: "--", never 0. */
function shownItems(wallet) {
  if (!wallet) return [];
  const known = manager.coinsKnown(wallet.id);
  const places = new Map();
  for (let index = 0; index <= wallet.lastReceive; index += 1) {
    const place = { cosigner: ownBranch(wallet), chain: RECEIVE_CHAIN, index };
    if (!isHidden(wallet, place)) places.set(placeKey(place), place);
  }
  for (const { place } of manager.coinsOf(wallet.id)) places.set(placeKey(place), place);
  const items = [...places.values()].map((place) => ({ place, address: wallet.group.address(place), sompi: known ? manager.balanceAt(wallet.id, place) : null, name: manager.placeName(wallet, place) }));
  const order = ({ place }) => place.cosigner * 2e10 + place.chain * 1e10 + place.index;
  return items.sort((a, b) => { const used = isUsed(a), other = isUsed(b); return used !== other ? Number(used) - Number(other) : used ? order(a) - order(b) : order(b) - order(a); });
}
const isUsed = ({ sompi, address }) => (sompi || 0n) > 0n || usedByAddress.get(address) === true;
/** One at a time, as Cold Storage asks. A failed one stays Checking until the next look. */
let checkRun = 0;
async function checkUsed() {
  const run = ++checkRun;
  for (const { address, sompi } of shownItems(manager.wallet(pageId))) {
    if (sompi !== 0n || usedByAddress.get(address) === true) continue;
    const used = await deps.usedState(address).catch(() => null);
    if (run !== checkRun) return;
    if (used != null && usedByAddress.get(address) !== used) { usedByAddress.set(address, used); deps.onChanged?.({}); }
  }
}
/** `ui`: Cold Storage's own pieces (balanceCardHtml, cardButtonsHtml, worthHtml, icons). False when the wallet is gone. */
export function renderMultisigWallet(root, id, ui) {
  const wallet = manager.wallet(id);
  if (!wallet) return false;
  const sompi = manager.balance(id);
  const spends = manager.spendsOf(id);
  const cardHtml = (item) => {
    const key = placeKey(item.place), used = isUsed(item), usage = used ? "used" : usedByAddress.get(item.address) === false ? "unused" : "checking";
    const attr = (action, more = "") => `data-msig-page="${action}" data-place="${key}"${more}`;
    return `
      <div class="spending-address-row address-card cold-address-card" data-msig-address-card="${key}">
        <div class="address-card-body" data-msig-address="${key}" role="button" tabindex="0" aria-label="Open ${esc(item.name)}">
          <span class="address-card-head"><strong class="address-card-name">${esc(item.name)}</strong><button type="button" class="cold-card-corner cold-card-hide" ${attr("hide")} aria-label="Hide Address" title="Hide Address">${ICONS.hide}</button></span>
          <span class="address-card-amount">${item.sompi == null ? `-- ${KAS_UNIT}` : esc(kas(item.sompi))}</span>
          ${item.sompi == null ? "" : ui.worthHtml(Number(item.sompi))}
          ${item.sompi > 0n ? "" : `<span class="address-card-usage ${usage}">${{ used: "Used", unused: "Unused", checking: "Checking" }[usage]}</span>`}
          ${ui.cardButtonsHtml([
            { attr: attr("copy"), icon: "copy", title: "Copy" }, { attr: attr("send"), icon: "send", title: "Send", disabled: !(item.sompi > 0n) },
            { attr: attr("receive"), icon: "receive", title: "Receive" }, { attr: attr("rename", " data-rename-button"), icon: "rename", title: "Rename" },
          ])}
          <span class="address-card-history">Tap to View History${ICONS.chevron}</span>
        </div>
      </div>`;
  };
  root.innerHTML = `
    <div class="kaposts-thread-header cold-detail-header">
      <button class="kaposts-icon-button" type="button" data-msig-page="back" aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/></svg></button>
      <strong>${esc(wallet.label)}</strong>
      <div class="manage-address-toolbar">
        <button type="button" class="manage-address-icon-button" data-msig-page="refresh" aria-label="Look for Addresses" title="Look for Addresses">${ICONS.refresh}</button>
        <button type="button" class="manage-address-icon-button" data-msig-page="keys" aria-label="Keys" title="Keys">${ICONS.keys}</button>
        <button type="button" class="manage-address-icon-button" data-msig-page="visibility" aria-label="Address Visibility" title="Address Visibility">${ICONS.list}</button>
      </div>
    </div>
    ${ui.balanceCardHtml("Total Balance", sompi === undefined ? null : Number(sompi))}
    ${spends.length ? `<h3 class="msig-heading">Waiting for Signatures</h3>${spends.map((spend) => spendRowHtml(spend)).join("")}` : ""}
    <div class="cold-address-list">${shownItems(wallet).map(cardHtml).join("")}</div>
    <button type="button" class="spending-actions-fab cold-actions-fab" data-msig-add aria-label="New Address" title="New Address">${ICONS.plus}</button>`;
  return true;
}
function spendRowHtml(spend) {
  const transaction = manager.readSpend(spend);
  if (!transaction) return "";
  const status = manager.isGone(spend.id) ? "Already sent, or its Kaspa was spent" : transaction.isComplete ? "Signed, ready to send" : progressText(transaction);
  return `<div class="msig-row msig-spend"><button type="button" class="msig-spend-open" data-msig-page="spend" data-id="${esc(spend.id)}"><span class="msig-row-icon waiting">${ICONS.sign}</span><span class="msig-row-copy"><strong>${esc(kas(transaction.paid))}</strong><small>${esc(status)}</small></span></button><button type="button" class="cold-card-corner cold-card-trash" data-msig-page="delete-spend" data-id="${esc(spend.id)}" aria-label="Delete" title="Delete">${ICONS.trash}</button></div>`;
}
/** The page is up: its coins are read, its history too every ten minutes. */
export function multisigWalletShown(id) { pageId = id; checkRun += 1; if (id) { checkUsed(); manager.refresh(id).then(() => { if (pageId === id) checkUsed(); }); } }
/** The + (K MultisigWalletView.addButton): the next address, and what only a multisig needs. */
registerActionMenu("[data-msig-add]", {
  label: "New Address", width: 312,
  items() {
    const id = pageId, wallet = manager.wallet(id);
    if (!wallet) return [];
    const item = (name, title, hint, icon, action, startsGroup = false) => ({ id: name, title, hint, showsHint: true, icon: ICONS[icon], startsGroup, action });
    return [
      item("address", "New Address", "Adds this wallet's next receive address.", "plus", () => addAddress(id)),
      ...(wallet.allMine ? [] : [
        item("paste", "Paste Transaction", "Another signer sent you one to sign. Copy their message first.", "paste", async () => { const text = await pastedText("Transaction"); if (text != null) takeRequest(id, ksptFromText(text)); }, true),
        item("scan", "Scan Transaction", "Read it from another signer's screen.", "scan", async () => { const kspt = await scanKspt("Scan Transaction", "Point the camera at the code on their screen"); if (kspt) takeRequest(id, kspt); }),
      ]),
      // an amount no single address holds
      ...(shownItems(wallet).filter(({ sompi }) => sompi > 0n).length > 1 ? [item("send-all", "Send from All Addresses", "When no single address holds enough.", "up", () => deps.openSend(id, null), true)] : []),
    ];
  },
});
async function addAddress(id) {
  if (!(await manager.isReadyToAdd(id))) { problem(multisigError("unreadable")); return; }
  const place = manager.addAddress(id);
  if (!place) { refuse("Use one of these addresses first. K, here and for the other signers, looks 20 addresses past the last one used, so Kaspa sent further ahead might not be found."); return; }
  deps.showToast(`${manager.placeName(manager.wallet(id), place)} is ready.`);
  checkUsed();
}
async function pageAction(action, element, { root, open, repaint }) {
  const id = pageId;
  const wallet = manager.wallet(id);
  if (action === "back" || !wallet) { pageId = null; open(null); return; }
  if (action === "keys") openKeys(id);
  else if (action === "visibility") openVisibility(id);
  else if (action === "refresh") {
    deps.showToast("Looking for this wallet's addresses.");
    if (!(await manager.refresh(id, { deep: true }))) deps.showToast("Couldn't read this wallet's coins. Check your connection and try again.", { style: "error" });
    else if (pageId === id) checkUsed();
  } else if (action === "spend") openSign(element.dataset.id);
  else if (action === "delete-spend") confirmDeleteSpend(element.dataset.id);
  const item = element.dataset.place ? shownItems(wallet).find(({ place }) => placeKey(place) === element.dataset.place) : null;
  if (!item) return;
  if (action === "send") deps.openSend(id, item.place);
  else if (action === "copy") { try { await deps.copyText(item.address); deps.showToast(deps.addressCopiedText(item.address)); } catch { deps.showToast("Couldn't copy it.", { style: "error" }); } } else if (action === "receive") {
    deps.presentQr({
      title: `${wallet.label} · ${item.name}`, payload: item.address, copyToast: "Address copied to clipboard.",
      note: `A multisig address: ${wallet.group.required} of its ${wallet.group.total} KasSigners have to sign to spend from it. Don't send kUSDT here: Cold Storage can't move it.`,
    });
  } else if (action === "hide") {
    if (item.sompi !== 0n) { deps.showToast(item.sompi == null ? "This address can't be hidden." : "An address holding Kaspa stays on the list."); return; }
    manager.update(id, (entry) => withHidden(entry, item.place, true), { watchChanged: false });
    deps.showToast("Address hidden. Re-enable it in Address Visibility.");
  } else if (action === "rename") {
    const key = placeKey(item.place);
    startInlineRename(root.querySelector(`[data-msig-address-card="${CSS.escape(key)}"]`), {
      key: `msig-address:${id}:${key}`, current: wallet.addressNames[key] || "", placeholder: manager.defaultPlaceName(wallet, item.place),
      onChange: (text) => manager.update(id, (entry) => { const { [key]: _, ...others } = entry.addressNames; return { addressNames: text.trim() ? { ...others, [key]: text.trim() } : others }; }, { watchChanged: false }),
      onDone: repaint,
    });
  }
}
/** Which receive addresses are on the list. It ends where the other signers' K stops looking. */
function openVisibility(id) {
  let asking = 0;
  const rows = () => {
    const wallet = manager.wallet(id);
    return wallet ? Array.from({ length: Math.max(lastReachable(wallet), wallet.lastReceive) + 1 }, (_, index) => ({ cosigner: ownBranch(wallet), chain: RECEIVE_CHAIN, index })) : [];
  };
  const stateOf = (wallet, place) => { const sompi = manager.balanceAt(id, place); return { sompi, on: sompi > 0n || (place.index <= wallet.lastReceive && !isHidden(wallet, place)) }; };
  const screen = present("visibility", {
    label: "Address Visibility",
    html: () => {
      const wallet = manager.wallet(id);
      if (!wallet) return "";
      return stepHtml({
        title: "Address Visibility", continueTitle: null, cancelTitle: "Done",
        body: rows().map((place) => {
          const address = wallet.group.address(place), { sompi, on } = stateOf(wallet, place), used = usedByAddress.get(address), name = wallet.addressNames[placeKey(place)];
          const state = sompi > 0n ? `<b class="held">${esc(kas(sompi))}</b>` : used == null ? "<span>…</span>" : `<b class="${used ? "used" : ""}">${used ? "Used" : "Unused"}</b>`;
          return `<button type="button" class="msig-visible${on ? " on" : ""}${sompi > 0n ? " locked" : ""}" data-msig="toggle" data-index="${place.index}" aria-pressed="${on}"><span class="msig-row-mark">${on ? ICONS.seal : ICONS.circle}</span><span class="msig-row-copy"><strong>#${place.index}${name ? ` <small>${esc(name)}</small>` : ""}</strong><code>${esc(`${address.slice(0, 16)}…${address.slice(-6)}`)}</code></span>${state}</button>`;
        }).join("") + '<p class="msig-text">Addresses past these come up once some of these have been used.</p>',
      });
    },
    on: {
      toggle(button) {
        const wallet = manager.wallet(id), index = Number(button.dataset.index);
        const { sompi, on } = stateOf(wallet, { cosigner: ownBranch(wallet), chain: RECEIVE_CHAIN, index });
        // one holding Kaspa, or not known not to, stays on the list
        if (sompi > 0n || (on && !manager.coinsKnown(id))) return;
        manager.update(id, (entry) => (on ? withHidden(entry, { cosigner: ownBranch(entry), chain: RECEIVE_CHAIN, index }, true) : withRevealed(entry, index)));
        screen.update();
      },
    },
    onClosed: () => { asking = -1; checkUsed(); },
  });
  (async () => {
    for (const place of rows()) {
      const address = manager.wallet(id)?.group.address(place);
      if (asking < 0 || !address) return;
      if (usedByAddress.has(address) || manager.balanceAt(id, place) > 0n) continue;
      const used = await deps.usedState(address).catch(() => null);
      if (used != null) { usedByAddress.set(address, used); screen.update(); }
    }
  })();
}
async function confirmDeleteSpend(spendId) {
  const answer = await askInPanel({
    title: "Delete This Transaction?", note: "It's removed from this device. A cosigner who has a copy with enough signatures could still send it.",
    choices: [{ id: "delete", title: "Delete", icon: ICONS.trash, destructive: true }, { id: "keep", title: "Keep", icon: ICONS.tray }],
  });
  if (answer === "delete") manager.deleteSpend(spendId);
  return answer === "delete";
}
/** A transaction another signer made: kept, then signed. */
async function takeRequest(id, kspt) {
  try {
    const wallet = manager.wallet(id);
    if (!wallet) return;
    if (!kspt) throw multisigError("notARequest");
    const transaction = MultisigTransaction.read(kspt, wallet.group);
    await manager.checkReach(transaction, id);
    if (manager.wallet(id)) openSign(manager.keep(transaction, id).id);
  } catch (error) { problem(error); }
}

// MARK: - What a transaction says

/** What a multisig transaction does, worked out from the transaction itself (K MultisigSummary). */
export function multisigSummaryHtml(transaction, { walletLabel = "", recipientName = null } = {}) {
  const { payments } = transaction;
  return `
    <div class="ss-review-amount"><span class="ss-review-eyebrow">${payments.length ? "You're sending" : "Moving inside this wallet"}</span><strong class="ss-review-big">${esc(kas(payments.length ? transaction.paid : transaction.totalOut))}</strong></div>
    <div class="sk-card ss-review-card">
      ${payments.map((payment, i) => deps.reviewPartyHtml({ label: "To", address: payment.address, name: i === 0 ? recipientName : null, isRecipient: true }) + (payments.length > 1 ? reviewRowHtml("Amount", esc(kas(payment.amount))) : "")).join("")}
      ${reviewRowHtml("From", `<strong>${esc(walletLabel)}</strong> ${tagHtml(transaction.group)}`)}
      ${transaction.change > 0n ? reviewRowHtml("Change, back to this wallet", esc(kas(transaction.change))) : ""}
      ${reviewRowHtml("Network Fee", esc(kas(transaction.fee)))}
      ${payments.length ? reviewRowHtml("Total", `<strong>${esc(kas(transaction.paid + transaction.fee))}</strong>`) : ""}
    </div>
    ${transaction.fee > 100_000_000n ? noteHtml("warn", "That's a very high fee. Check with whoever made this before you sign.", "warn") : ""}`;
}
/** The note a Review adds when this uses a waiting transaction's coins. */
export const multisigReplacesNoteHtml = (transaction, id) => (manager.replacesWaiting(transaction, id) ? noteHtml("warn", "This uses Kaspa from a transaction still waiting for signatures. Once one of the two is sent, the other can't be.", "warn") : "");

// MARK: - Setting one up (K MultisigSetupView): one path for each way it can be, all ending on the same check, its
// first address read on the KasSigner before any Kaspa goes there

/** `group`: a descriptor scanned or pasted on the Cold Storage screen. */
export function openMultisigSetup({ group = null } = {}) {
  if (!multisigAvailable()) { deps.showToast("Multisig wallets are on mainnet only.", { style: "error" }); return; }
  const own = group ? manager.ownKeyIn(group) : null;
  setupScreen(group ? { route: "have", imported: group, own, given: true, step: own ? "check" : "yours" } : {});
}
function policyText(required, total) {
  if (required === 1) return "Any one of these keys can send. Losing one doesn't lose the Kaspa, but anyone who gets one can take it.";
  if (required === total) return "Every key has to sign. If one is lost, with its seed words, the Kaspa is lost too.";
  return `Any ${required} of the ${total} can send. You can lose ${total - required} and still reach your Kaspa, and one stolen key can't take it.`;
}
const FIRST_STEP = { device: "device", several: "keys", join: "join", have: "have" };
function setupScreen(initial) {
  // `mine`: this person's own key, `others` as added; `lacksOwn`: the wallet someone else made hasn't got the key
  // copied for it; `shared`: that key
  const s = { step: "start", route: "several", required: 2, total: 3, mine: null, others: [], imported: null, own: null, allMine: false, lacksOwn: false, shared: null, name: "", given: false, ...initial };
  const keys = () => [...(s.mine ? [s.mine] : []), ...s.others];
  const groupNow = () => { if (s.imported) return s.imported; try { return keys().length === s.total ? new MultisigGroup(s.required, keys()) : null; } catch { return null; } };
  const go = (step) => { s.step = step; screen.update(); screen.layer.querySelector(".ss-body").scrollTop = 0; };
  const start = (route, first) => { Object.assign(s, { route, imported: null, own: null, lacksOwn: false, allMine: route === "device" }); go(first); };
  // none with no key yet: taking them all out starts over
  const saveDraft = () => manager.setDraft(keys().length ? { required: s.required, total: s.total, mine: s.mine, others: s.others } : null);
  const startSeveral = () => { manager.setDraft(null); Object.assign(s, { required: 2, total: 3, mine: null, others: [] }); start("several", "policy"); };
  const part = (title, text, buttons = "") => `<div class="msig-part"><strong>${esc(title)}</strong><p class="msig-text">${esc(text)}</p>${buttons}</div>`;
  const counter = (name, title, value, low, high) => `
    <div class="msig-counter"><strong>${title}</strong>
      <button type="button" class="msig-step-button" data-msig="count" data-name="${name}" data-by="-1" aria-label="Less"${value > low ? "" : " disabled"}>${ICONS.minus}</button><b>${value}</b>
      <button type="button" class="msig-step-button" data-msig="count" data-name="${name}" data-by="1" aria-label="More"${value < high ? "" : " disabled"}>${ICONS.plus}</button></div>`;
  const keyCard = (title, key, remove = null) => `<div class="msig-row plain${key ? " done" : ""}"><span class="msig-row-mark">${key ? ICONS.seal : ICONS.ring}</span><span class="msig-row-copy"><strong>${esc(title)}</strong>${key ? `<code>${esc(shortKpub(key))}</code>` : ""}</span>${key && remove != null ? `<button type="button" class="cold-card-corner" data-msig="remove-key" data-index="${remove}" aria-label="Remove">${ICONS.close}</button>` : ""}</div>`;
  const pickRow = (action, title, detail, picked, attrs = "") => `<button type="button" class="msig-row${picked ? " done" : ""}" data-msig="${action}" ${attrs} aria-pressed="${picked}"><span class="msig-row-mark">${picked ? ICONS.seal : ICONS.circle}</span><span class="msig-row-copy"><strong>${esc(title)}</strong>${detail ? `<code>${esc(detail)}</code>` : ""}</span></button>`;
  const copies = copyAction(() => screen, () => (s.step === "join" ? keyText(s.shared) : s.step === "keys" ? inviteText(s.required, s.total) : walletText(groupNow())));
  const steps = {
    start() {
      const waiting = manager.draft();
      return stepHtml({
        title: "Multisig", continueTitle: null,
        body: `${stepQuestionHtml("Where are the keys?")}
          ${waiting ? rowHtml({ action: "go-on", glyph: "forward", title: "Continue Your New Wallet", hint: `${waiting.required} of ${waiting.total}, with ${(waiting.mine ? 1 : 0) + waiting.others.length} of its ${waiting.total} keys added.` }) : ""}
          ${rowHtml({ action: "device", glyph: "layers", title: "One KasSigner, Several Seeds", hint: "They're all yours, on one device. You make the wallet there and K scans it." })}
          ${rowHtml({ action: "several", glyph: "people", title: "Several KasSigners", hint: "Yours, or other people's too. You collect every key here, then give everyone the finished wallet." })}
          ${rowHtml({ action: "join", glyph: "tray", title: "Someone Else Is Making It", hint: "You give them your key. They send back the finished wallet." })}
          ${rowHtml({ action: "have", glyph: "restore", title: "It's Already Made", hint: "Bring back a wallet you have the descriptor of." })}`,
      });
    },
    device: () => stepHtml({
      title: "One KasSigner", back: "to-start", continueTitle: "Scan Descriptor", continueOn: "scan-wallet",
      body: `${stepQuestionHtml("Make the wallet on your KasSigner")}
        ${stepsHtml([
          "Put every seed on it: on Seeds, tap + for each. A wallet of 3 keys needs 3 different seeds.",
          "Open Tools, Multisig, Create Multisig. Set the signatures and the keys, then tap Next.",
          "For each key, tap Use Loaded Seed and pick a seed you haven't used yet.",
          "Open Multisig Descriptor, tap Show QR, then Wallet. Scan that code here.",
        ])}
        ${wideHtml("paste-wallet", "paste", "Paste Descriptor", { quiet: true })}
        ${noteHtml("sign", "To send, you sign with one seed, pick the next seed on the same KasSigner, and sign again.")}
        ${noteHtml("warn", "Keep each seed's words in a different place. Anyone who finds enough of them can take the Kaspa.", "warn")}
        ${noteHtml("info", "KasSigner needs v1.1 or later.")}`,
    }),
    join: () => stepHtml({
      title: "Someone Else Is Making It", back: "to-start", continueTitle: "Paste Wallet", continueOn: "paste-wallet",
      body: `${stepQuestionHtml("Give them your key, then add the wallet")}
        ${stepsHtml([
          "On your KasSigner, open Seeds, Export, Watch-Only, kpub Multisig QR. Scan it with Scan My Key.",
          "Click Copy My Key and paste it in your chat or group with them.",
          "When they have every key, they send back the finished wallet. Copy their message, come back here and click Paste Wallet.",
        ])}
        ${s.shared ? `${keyCard("Your Key", s.shared)}<div class="msig-buttons">${copies.html("Copy My Key")}${wideHtml("scan-key", "scan", "Scan Another", { quiet: true })}</div>` : `<div class="msig-buttons">${wideHtml("scan-key", "scan", "Scan My Key")}${wideHtml("paste-key", "paste", "Paste My Key", { quiet: true })}</div>`}
        ${wideHtml("scan-wallet", "scan", "Scan Wallet", { quiet: true })}
        ${noteHtml("eye", "It's a public key: it shows addresses but can't spend.")}`,
    }),
    have: () => stepHtml({
      title: "It's Already Made", back: "to-start", continueTitle: "Paste Descriptor", continueOn: "paste-wallet",
      body: `${stepQuestionHtml("Add its descriptor")}
        <p class="msig-text">The descriptor is the whole wallet in one line, starting with multi_hd45. You'll find it:</p>
        ${noteHtml("doc", "Where you saved it when the wallet was made")}${noteHtml("phone", "In K on any signer's device: the wallet's Keys")}
        ${noteHtml("scan", "On a KasSigner that has it loaded: Tools, Multisig, Multisig Descriptor, Show QR, Wallet")}
        ${wideHtml("scan-wallet", "scan", "Scan Descriptor", { quiet: true })}`,
    }),
    policy: () => stepHtml({
      title: "Several KasSigners", back: "to-start",
      // in the order a KasSigner asks: signatures (M), then keys (N)
      body: `${stepQuestionHtml("How many have to sign?")}
        ${counter("required", "Signatures to Send", s.required, 1, s.total)}${counter("total", "Keys in the Wallet", s.total, 2, MULTISIG_MAX_KEYS)}
        <p class="msig-text">${esc(policyText(s.required, s.total))}</p>
        ${noteHtml("info", "Every KasSigner needs v1.1 or later, with its own seed words, backed up.")}`,
    }),
    keys: () => stepHtml({
      title: "Several KasSigners", back: "to-policy", canContinue: Boolean(s.mine) && keys().length === s.total,
      body: `${stepQuestionHtml("Add every key")}
        <p class="msig-text">${keys().length} of ${s.total} keys added</p>
        ${Array.from({ length: s.total }, (_, i) => keyCard(i === 0 ? "Your Key" : `Key ${i + 1}`, i === 0 ? s.mine : s.others[i - 1], i)).join("")}
        ${keys().length < s.total ? `
          ${part("A KasSigner You Have Here", `${s.mine ? "" : "Scan your own first. "}On it, open Seeds, Export, Watch-Only, kpub Multisig QR.`, wideHtml("scan-key", "scan", s.mine ? "Scan Key" : "Scan My Key"))}
          ${part("Someone Else's", "Copy the instructions and paste them in your chat or group. Each person answers with their key: copy their message and paste it here.", `<div class="msig-buttons">${copies.html("Copy Instructions", { quiet: true })}${wideHtml("paste-key", "paste", "Paste Key")}</div>`)}
          ${noteHtml("clock", "You can close this while you wait. The keys you've added are kept.")}` : ""}`,
    }),
    yours: () => stepHtml({
      title: "Add Multisig", back: s.given ? null : "to-first",
      body: `${stepQuestionHtml("Which key is yours?")}
        ${s.lacksOwn ? noteHtml("warn", "The key you copied isn't in this wallet. Ask whoever made it before anyone sends Kaspa to it.", "warn") : ""}
        <p class="msig-text">Each signer receives on their own addresses, so two people never hand out the same one. Pick none if you only want to watch it.</p>
        <div>${tagHtml(s.imported)}</div>
        ${pickRow("all-mine", "All of Them", "", s.allMine)}
        ${s.imported.kpubs.map((kpub, position) => pickRow("own", `Cosigner ${position}`, shortKpub(kpub), s.own === kpub, `data-index="${position}"`)).join("")}`,
    }),
    check() {
      const group = groupNow();
      const position = group && s.own && !s.allMine ? Math.max(0, group.position(s.own)) : 0;
      const address = group?.address({ cosigner: position, chain: RECEIVE_CHAIN, index: 0 });
      return stepHtml({
        title: "Check the Address", back: s.route === "device" || s.route === "several" ? "to-first" : "to-yours", continueTitle: "The Addresses Match", canContinue: Boolean(address),
        body: `${stepQuestionHtml("Does your KasSigner show this address?")}
          ${address ? `<div class="sk-card msig-address"><span>${tagHtml(group)} Cosigner ${position}, Receive #0</span><code>${esc(address)}</code></div>
          ${s.route === "device" ? stepsHtml(["On your KasSigner, open Tools, Multisig, Multisig Address.", `Use − and + to get to Cosigner ${position}. It must show exactly the address above.`])
            : `${stepsHtml([
              "Scan this code with your KasSigner from its Home screen, and tap Load.",
              `Open Tools, Multisig, Multisig Address. Use − and + to get to Cosigner ${position}.`,
              "It must show exactly the address above. Check it on every KasSigner you have here.",
            ])}${codeHtml(new TextEncoder().encode(group.descriptor), QR_V11.formatDescriptor, 230)}`}` : ""}
          ${noteHtml("warn", "Don't send anything here if it shows another address.", "warn")}
          <label class="field-label"><span>Name</span><input class="field-input" type="text" maxlength="60" autocomplete="off" data-msig-name placeholder="${esc(manager.nextLabel())}" value="${esc(s.name)}"></label>`,
      });
    },
    done: () => stepHtml({
      title: "Multisig", continueTitle: "Done", continueOn: "finish", cancelTitle: null,
      body: `${stepQuestionHtml("Your wallet is ready")}<div>${tagHtml(groupNow())}</div>
        ${s.route === "several" ? part("Give It to the Others", "Copy the wallet and paste it in your chat or group. Each person copies your message and adds it with Someone Else Is Making It, Paste Wallet.") : ""}
        ${part("Back It Up", "Save the wallet with your seed words. The words alone can't find it: its addresses need every key.", copies.html("Copy Wallet"))}
        ${part("How to Send", "Start in K, sign on KasSigner.", stepsHtml(s.allMine ? [
          "Click Send on the address holding the Kaspa and make the transaction.",
          "Scan its code with your KasSigner, sign, and scan the code it shows back.",
          "Pick the next seed on it and do that again, until K has enough signatures.",
        ] : [
          "Click Send on the address holding the Kaspa and make the transaction.",
          "Scan its code with a KasSigner, sign, and scan the code it shows back.",
          "For a signer somewhere else, copy the transaction and paste it in your chat. They sign it in their K and send it back.",
        ]))}`,
    }),
  };

  /** The unit's two kpubs look the same: one K watches as a single-key account is refused, a bare one is asked about.
   *  The wrong one makes a wallet nobody can spend. */
  async function isMultisigKey({ kpub, marked }) {
    if (deps.isWatchedKpub(kpub)) { problem(multisigError("notACosignerKey")); return false; }
    return marked || (await askInPanel({
      title: "Is This the Multisig Key?", note: "KasSigner has two keys that look the same. It must come from Seeds, Export, Watch-Only, kpub Multisig QR. The other one, kpub as QR, would make a wallet nobody can ever spend from.",
      choices: [{ id: "yes", title: "Yes, kpub Multisig QR", icon: ICONS.check }, { id: "no", title: "Cancel", icon: ICONS.close }],
    })) === "yes";
  }
  function addKey(kpub, pasted) {
    if (s.step === "join") { manager.rememberOwnKey(kpub); s.shared = kpub; screen.update(); return; }
    if (keys().length >= s.total) return;
    // each against every one already there
    for (const held of keys()) { try { new MultisigGroup(1, [held, kpub]); } catch { problem(multisigError("repeatedKey")); return; } }
    // the first one scanned is this person's; a pasted one is someone else's unless K knows it, or only theirs is missing
    if (!s.mine && (!pasted || manager.isOwnKey(kpub) || s.others.length >= s.total - 1)) s.mine = kpub;
    else if (s.others.length < s.total - 1) s.others.push(kpub);
    saveDraft();
    screen.update();
  }
  async function take(source, wanted, pasted) {
    if (source == null || !screen.open) return;
    const found = pasted && wanted === "key" ? keysInText(source) : [];
    // several people's answers copied together; only keys that say what they are
    if (found.length > 1 && !source.includes("multi_hd45(")) {
      let leftOut = false;
      for (const text of found) {
        let read = null;
        try { read = readMultisigImport(text); } catch { /* left out */ }
        if (!read?.marked) leftOut = true;
        else if (!keys().includes(read.kpub)) { if (keys().length < s.total) addKey(read.kpub, true); else leftOut = true; }
      }
      if (leftOut) refuse("Not every key in that text was added. Paste the missing ones one at a time.");
      return;
    }
    let read;
    try { read = readMultisigImport(source); } catch (error) { problem(error); return; }
    if (read.kind === "group") {
      if (wanted === "key") { refuse("That's a whole wallet, not one key. To add it, go back and choose It's Already Made."); return; }
      s.imported = read.group; s.allMine = s.route === "device"; s.own = manager.ownKeyIn(read.group);
      s.lacksOwn = s.route === "join" && Boolean(s.shared) && !s.own;
      go(s.allMine || s.own ? "check" : "yours");
      return;
    }
    if (wanted === "wallet") { refuse(s.route === "device" ? "That's one seed's key, not the whole wallet. On KasSigner, open Multisig Descriptor instead." : "That's one key, not the whole wallet. The wallet starts with multi_hd45."); return; }
    if (await isMultisigKey(read) && screen.open) addKey(read.kpub, pasted);
  }
  const screen = present("setup", {
    label: "Multisig Wallet", html: () => steps[s.step](),
    on: {
      "go-on": () => { const waiting = manager.draft(); if (waiting) { Object.assign(s, waiting, { others: [...waiting.others] }); start("several", "keys"); } },
      device: () => start("device", "device"), have: () => start("have", "have"), join: () => { s.shared = manager.newestOwnKey(); start("join", "join"); },
      several: async () => {
        if (!manager.draft()) { startSeveral(); return; }
        const answer = await askInPanel({
          title: "Start Over?", note: "You already have a wallet waiting for keys. Starting a new one removes the keys collected for it.",
          choices: [{ id: "over", title: "Start Over", icon: ICONS.trash, destructive: true }, { id: "keep", title: "Keep Them", icon: ICONS.close }],
        });
        if (answer === "over" && screen.open) startSeveral();
      },
      count(button) {
        const { name } = button.dataset;
        s[name] += Number(button.dataset.by);
        s.required = Math.min(s.required, s.total);
        screen.update();
      },
      next() {
        if (s.step === "policy") { s.others = s.others.slice(0, s.total - 1); if (keys().length) saveDraft(); go("keys"); } // fewer keys than added: the last go
        else if (s.step === "keys") {
          // these keys, and no wallet read in between (K audit 2026-12-04 H3)
          try { new MultisigGroup(s.required, keys()); Object.assign(s, { imported: null, allMine: false, own: s.mine }); go("check"); } catch (error) { problem(error); }
        } else if (s.step === "yours") go("check");
        else if (s.step === "check") add();
      },
      "to-start": () => go("start"), "to-policy": () => go("policy"), "to-yours": () => go("yours"),
      // what was read is left behind: the next wallet is the next one read, or made
      "to-first": () => { Object.assign(s, { imported: null, own: null, allMine: s.route === "device" }); go(FIRST_STEP[s.route]); },
      "scan-key": async () => take(await scanImport("key"), "key", false), "paste-key": async () => take(await pastedText("Key"), "key", true),
      "scan-wallet": async () => take(await scanImport("wallet"), "wallet", false), "paste-wallet": async () => take(await pastedText("Descriptor"), "wallet", true),
      copy: () => copies.run(),
      // yours gone leaves its own place empty: the next one scanned is yours again
      "remove-key": (button) => { const index = Number(button.dataset.index); if (index === 0) s.mine = null; else s.others.splice(index - 1, 1); saveDraft(); screen.update(); },
      own: (button) => { const kpub = s.imported.kpubs[Number(button.dataset.index)]; s.own = s.own === kpub ? null : kpub; s.allMine = false; screen.update(); },
      "all-mine": () => { s.allMine = !s.allMine; s.own = null; screen.update(); },
      finish: () => screen.close(),
    },
    onInput: (event) => { if (event.target.matches("[data-msig-name]")) s.name = event.target.value; },
    onClosed: () => { if (s.added) deps.openWallet(s.added); },
  });
  function add() {
    const group = groupNow();
    if (!group) return;
    const wallet = manager.add(group, { label: s.name, own: s.own && !s.allMine ? group.position(s.own) : null, allMine: s.allMine });
    if (s.own) manager.rememberOwnKey(s.own);
    // only the wallet made from them: the keys collected outlast one added in between
    if (s.route === "several" && !s.imported) manager.setDraft(null);
    s.added = wallet.id;
    go("done");
  }
}

// MARK: - Keys: the descriptor and who is who (K MultisigKeysView)

function openKeys(id) {
  const names = { ...(manager.wallet(id)?.names || {}) };
  const save = () => manager.update(id, () => ({ names: Object.fromEntries(Object.entries(names).flatMap(([p, name]) => (name.trim() ? [[p, name.trim()]] : []))) }), { watchChanged: false });
  const copies = copyAction(() => screen, () => walletText(manager.wallet(id).group));
  const screen = present("keys", {
    label: "Keys",
    html: () => {
      const wallet = manager.wallet(id);
      if (!wallet) return "";
      return `
        <section class="ss-step ss-first msig-keys">
          <header class="ss-head"><h2 class="ss-title">Keys</h2></header>
          <div class="ss-body">
            <div class="msig-center">${tagHtml(wallet.group)}</div>
            ${codeHtml(new TextEncoder().encode(wallet.group.descriptor), QR_V11.formatDescriptor, 250)}
            <p class="msig-text center">The whole wallet in one code. Scan it with a KasSigner, so it can check your change, or with another device's K to watch this wallet there.</p>
            ${copies.html("Copy Wallet")}
            ${noteHtml("warn", "Keep it with your seed words: without it they can't find this wallet. It can't spend, but whoever has it sees every address.", "warn")}
            <h3 class="msig-heading">Signers</h3>
            <p class="msig-text">Name each key, to see on the signing screen who has signed. The names stay on this device.</p>
            <button type="button" class="msig-row${wallet.allMine ? " done" : ""}" data-msig="all-mine" aria-pressed="${wallet.allMine}"><span class="msig-row-copy"><strong>All the Keys Are Mine</strong></span><span class="msig-row-mark">${wallet.allMine ? ICONS.seal : ICONS.circle}</span></button>
            ${wallet.group.kpubs.map((kpub, position) => `
              <div class="msig-row plain"><span class="msig-row-copy"><input class="msig-name" type="text" maxlength="60" autocomplete="off" data-msig-signer="${position}" aria-label="Name" placeholder="${esc(manager.cosignerName({ ...wallet, names: {} }, position))}" value="${esc(names[position] || "")}"><code>${esc(shortKpub(kpub))}</code></span>
                ${wallet.allMine ? "" : `<button type="button" class="msig-pill${wallet.own === position ? " on" : ""}" data-msig="yours" data-index="${position}" aria-pressed="${wallet.own === position}">${wallet.own === position ? "Yours" : "Set as Yours"}</button>`}</div>`).join("")}
          </div>
          <div class="ss-bar"><button type="button" class="ss-continue" data-msig="close">Done</button></div>
        </section>`;
    },
    on: {
      copy: () => copies.run(),
      "all-mine": () => { save(); manager.update(id, (wallet) => (wallet.allMine ? { allMine: false } : { ...withOwn(wallet, null), allMine: true })); screen.update(); },
      yours: (button) => { save(); const position = Number(button.dataset.index); manager.update(id, (wallet) => withOwn(wallet, wallet.own === position ? null : position)); screen.update(); },
    },
    onInput: (event) => { if (event.target.matches("[data-msig-signer]")) names[event.target.dataset.msigSigner] = event.target.value; },
    onClosed: save,
  });
}

// MARK: - Collecting signatures, then sending (K MultisigSignView)

/** One spend, from its first signature to the network. Each KasSigner scans the code, signs, and K reads its
 *  answer; the next one sees a code with that signature in it. With enough of them, swipe up (or click) to send. */
export function openSign(spendId) {
  const spend = manager.spend(spendId);
  if (!spend || !manager.readSpend(spend)) return;
  const { walletId, recipientName } = spend;
  let sending = false, finished = null, swipe = null, sendError = null, timer = 0;
  const current = () => finished || manager.readSpend(manager.spend(spendId));
  const copies = copyAction(() => screen, () => requestText(current()));
  const signersHtml = (wallet, transaction) => `<div class="sk-card msig-signers">${wallet.group.kpubs.map((_, position) => {
    const signed = transaction.signers.includes(position);
    return `<span class="msig-signer${signed ? " signed" : ""}">${signed ? ICONS.seal : ICONS.ring}<span>${esc(manager.cosignerName(wallet, position))}</span><em>${signed ? "Signed" : "Not Signed Yet"}</em></span>`;
  }).join("")}</div>`;
  const collectHtml = (wallet, transaction) => stepHtml({
    title: "Sign with KasSigner", back: "close", cancel: "delete", cancelTitle: "Delete", continueTitle: "Scan Signed Transaction", continueOn: "scan", className: "msig-sign",
    body: `<div class="msig-progress"><strong>${esc(progressText(transaction))}</strong><span>${Array.from({ length: wallet.group.required }, (_, i) => `<i class="${i < transaction.signers.length ? "on" : ""}"></i>`).join("")}</span></div>
      ${codeHtml(transaction.kspt, QR_V11.formatKspt, 270)}
      ${stepsHtml([
        !transaction.signers.length ? "Scan this code with a KasSigner."
          : wallet.allMine ? "Pick the next seed on your KasSigner, then scan this code. It has the signatures so far."
            : "Scan this code with the next KasSigner, or with the next seed on the same one. It has the signatures so far.",
        "Check the amount and the address on its screen, and sign.",
        "Click Scan Signed Transaction below and read the code it shows.",
      ])}
      ${noteHtml("info", "If it says No Descriptor, it has forgotten the wallet. Scan the code in the wallet's Keys with it, tap Load, then scan this one.")}
      ${signersHtml(wallet, transaction)}
      ${wallet.allMine ? "" : `<h3 class="msig-heading">Signers Somewhere Else</h3>
      <p class="msig-text">Copy the transaction and paste it in your chat or group. They copy your message, open this wallet in their K, tap +, Paste Transaction, and sign. Then they copy it again and send it back, and you paste it here.</p>
      <div class="msig-buttons">${copies.html(transaction.signers.length ? "Copy with Signatures" : "Copy Transaction")}${wideHtml("paste", "paste", "Paste Reply", { quiet: true })}</div>`}
      ${multisigSummaryHtml(transaction, { walletLabel: manager.sourceName(transaction, walletId), recipientName })}
      <p class="msig-text center">You can leave this screen: the transaction waits in the wallet until it has every signature.</p>`,
  });
  const screen = present("sign", {
    label: "Sign with KasSigner", mayClose: () => !sending,
    html: () => { const wallet = manager.wallet(walletId), transaction = current(); return wallet && transaction ? collectHtml(wallet, transaction) : ""; },
    on: {
      delete: async () => { if (await confirmDeleteSpend(spendId)) screen.close(); },
      scan: async () => { const kspt = await scanKspt("Scan Signed Transaction", "Point the camera at the KasSigner"); if (kspt) take(kspt); },
      paste: async () => { const text = await pastedText("Reply"); if (text != null) take(ksptFromText(text)); },
      copy: () => copies.run(),
    },
    onClosed: () => { window.clearInterval(timer); unsubscribe(); },
  });
  function take(kspt) {
    try {
      if (!kspt) throw multisigError("notARequest");
      const wallet = manager.wallet(walletId), now = current();
      if (!wallet || !now || finished) return;
      manager.replace(spendId, now.adding(MultisigTransaction.read(kspt, wallet.group)));
      show();
    } catch (error) { problem(error); }
  }
  /** Someone else may add the last signature and send it. */
  async function leaveIfSent() {
    const now = current();
    if (finished || sending || !now || (await manager.fate(now)) !== "sent" || finished || sending || !screen.open) return;
    manager.drop(now, walletId);
    screen.close();
    refuse("Another signer has sent this transaction.", "Already Sent");
  }
  function show() {
    const transaction = current();
    if (!transaction || !manager.wallet(walletId)) { if (screen.open && !sending) screen.close(); return; }
    if (!transaction.isComplete) { screen.update(); return; }
    ready(transaction);
  }
  /** Every signature is in: what it does once more, and the swipe (a click on a computer) that sends it. */
  function ready(transaction) {
    if (swipe) return;
    const card = document.createElement("div");
    card.className = "cold-send-signed msig-ready";
    card.innerHTML = `<div class="ss-review-stack"><div class="cold-send-signed-badge">${ICONS.seal}<span>${esc(progressText(transaction))}</span></div>${multisigSummaryHtml(transaction, { walletLabel: manager.sourceName(transaction, walletId), recipientName })}<p class="cold-send-footnote">Nothing can change now: this is the transaction the KasSigners signed.</p></div>`;
    screen.layer.hidden = true;
    screen.el.querySelector(".msig-modal").append(card);
    const recipient = recipientName || transaction.payments[0]?.address || null, amountSompi = transaction.payments.length ? transaction.paid : null;
    swipe = createSwipeUpScreen(card, {
      screenTitle: "Send from Multisig", barTitle: "Swipe up to Send", kasUnit: KAS_UNIT,
      getPreview: () => ({ amountSompi, recipient }),
      getFailureMessage: () => sendError,
      onCancel: async () => { if (!sending && await confirmDeleteSpend(spendId)) screen.close(); },
      onDone: () => screen.close(),
      onAction: async () => {
        if (sending || finished) return;
        sending = true; sendError = null; finished = transaction;
        swipe.setBusy(true);
        try {
          const txid = await manager.send(spendId);
          swipe.setSent({ txid, amountSompi, recipient, explorerUrl: deps.explorerTxUrl(txid) });
          swipe.setBusy(false); swipe.setEnabled(false);
          manager.refresh(walletId);
        } catch (error) { sendError = userFacingError(error); finished = null; swipe.setBusy(false); }
        sending = false;
      },
    });
    swipe.setBack(() => { if (!sending) screen.close(); });
    swipe.setEnabled(true);
  }
  const unsubscribe = manager.subscribe((what) => { if (screen.open && !swipe && (what.wallet === walletId || what.spends)) show(); });
  timer = window.setInterval(() => { if (!document.hidden) leaveIfSent(); }, 30_000);
  show();
}

// MARK: - Start

/** Another account (or none): nothing of the last one's stays up. */
export function resetMultisig() {
  closeMultisigScreens({ force: true });
  pageId = null; checkRun += 1;
  usedByAddress.clear();
  manager?.reset();
}
export function initMultisigScreens(dependencies) {
  deps = dependencies;
  manager = deps.manager;
  manager.subscribe((what) => deps.onChanged?.(what));
}
