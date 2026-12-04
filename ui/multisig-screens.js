// KasSigner multisig's screens (K 345a03c3 MultisigViews.swift and MultisigChat.swift, owner 2026-12-03): a wallet
// that moves only when M of its N KasSigners sign. Its card on Cold Storage, its page, making or adding one, its
// keys and who holds them, and one transaction from its first signature to the network, with the signers in one
// place or sending each other cards in a chat or a group.
//
// What a transaction does is always read from the transaction itself, never from what was typed. The rules are in
// ui/multisig.js and ui/multisig-manager.js; the Send steps are Cold Storage's own (ui/coldstorage.js, with a
// multisig wallet as its source).

import { KAS_UNIT } from "../engine/network.js";
import { drawKasSignerFrame } from "../engine/qr.js";
import { alertDialog, chooseDialog, confirmDialog, promptDialog, userFacingError } from "./dialogs.js";
import { startInlineRename } from "./inline-rename.js";
import { QR_V11, QrFrameAccumulator, V11_FRAME_MS, looksLikeKspt, v11Display } from "./kspt.js";
import { MULTISIG_MAX_KEYS, MultisigGroup, MultisigTransaction, RECEIVE_CHAIN, ksptFromText, multisigError, multisigMessageKind, multisigMessageText, peopleInMultisigMessage, placeKey, readMultisigImport, readMultisigMessage, shortKpub } from "./multisig.js";
import { ownBranch } from "./multisig-manager.js";
import { scanQrCode } from "./qr-scan.js";
import { createSwipeUpScreen, formatSompiPlain } from "./send-kaspa-components.js";
import { reviewRowHtml, stepQuestionHtml } from "./send-steps.js";

let deps = null;
let manager = null;
const esc = (value) => deps.escapeHtml(String(value ?? ""));
const kas = (sompi) => `${formatSompiPlain(sompi)} ${KAS_UNIT}`;
const icon = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICONS = {
  keys: icon('<circle cx="8.4" cy="8.4" r="4.4"/><path d="m11.600 11.600 8 8M16.800 16.800l2.200-2.200M14.200 14.200l1.900-1.900"/>'),
  people: icon('<circle cx="9" cy="8" r="3.400"/><path d="M2.800 19.500c.6-3.700 3-5.800 6.200-5.800s5.600 2.100 6.200 5.800"/><path d="M15.500 4.900a3.200 3.200 0 0 1 0 6.200M17.200 14.100c2.300.6 3.700 2.400 4.100 5.400"/>'),
  sign: icon('<path d="M3 17c2.200-5.600 5-11.500 7-10.600 2.400 1.100-3.400 9-1.400 9.800 1.600.6 3-3.600 4.600-3.400 1.300.2-.2 2.900 1.200 3.200 1.500.3 2-1.600 3.600-1.600"/><path d="M4 20.500h16"/>'),
  check: icon('<path d="m5 12.500 4.500 4.500L19 7.500"/>'),
  ring: icon('<circle cx="12" cy="12" r="9" stroke-dasharray="3 3.300"/>'),
  seal: icon('<circle cx="12" cy="12" r="9.500" fill="currentColor" stroke="none"/><path d="m8 12.300 2.700 2.700L16 9.400" stroke="#000"/>'),
  circle: icon('<circle cx="12" cy="12" r="9"/>'),
  chat: icon('<path d="M4 6.500A2.500 2.500 0 0 1 6.500 4h11A2.500 2.500 0 0 1 20 6.500v7a2.500 2.500 0 0 1-2.500 2.500H10l-4.500 3.800V16A2 2 0 0 1 4 14z"/>'),
  send: icon('<path d="M21 3 10.500 13.500M21 3l-6.500 18-4-7.500L3 9.500z"/>'),
  copy: icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  paste: icon('<path d="M9 4h6v3H9z"/><path d="M9 5.500H7A1.500 1.500 0 0 0 5.500 7v12A1.500 1.500 0 0 0 7 20.500h10a1.500 1.500 0 0 0 1.500-1.500V7A1.500 1.500 0 0 0 17 5.500h-2"/>'),
  scan: icon('<path d="M4 8V5.500A1.500 1.500 0 0 1 5.500 4H8M16 4h2.500A1.500 1.500 0 0 1 20 5.500V8M20 16v2.500a1.500 1.500 0 0 1-1.500 1.500H16M8 20H5.500A1.500 1.500 0 0 1 4 18.500V16M7.500 12h9"/>'),
  warn: icon('<path d="M10.300 3.900 2.600 17.500a2 2 0 0 0 1.700 3h15.400a2 2 0 0 0 1.700-3L13.700 3.900a2 2 0 0 0-3.400 0Z"/><path d="M12 9v4.500M12 17h.01"/>'),
  info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  eye: icon('<path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),
  addPerson: icon('<circle cx="10" cy="8" r="3.600"/><path d="M3.500 20c.6-4 3-6 6.500-6 1.400 0 2.600.3 3.600.9M18 14v6M15 17h6"/>'),
  close: icon('<path d="m7 7 10 10M17 7 7 17"/>'),
  minus: icon('<path d="M6 12h12"/>'), plus: icon('<path d="M12 6v12M6 12h12"/>'),
  back: icon('<path d="M15 5.500 8.500 12l6.500 6.500"/>'), chevron: icon('<path d="m9 6 6 6-6 6"/>'),
  trash: icon('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a1.500 1.500 0 0 0 1.500 1.400h7A1.500 1.500 0 0 0 17 20l1-13M9 7V5a1.500 1.500 0 0 1 1.500-1.500h3A1.500 1.500 0 0 1 15 5v2"/>'),
  rename: icon('<path d="M16.900 4.500a2.100 2.100 0 0 1 3 3L8.500 18.900 4 20l1.100-4.500Z"/>'),
  bell: icon('<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2ZM10 21h4"/>'),
  bellSlash: icon('<path d="M8.200 5.900A6 6 0 0 1 18 11v5l2 2H8M6 11v5l-2 2h4M10 21h4M3 3l18 18"/>'),
  up: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'), down: icon('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  refresh: icon('<path d="M20 11a8 8 0 1 0-2.300 5.700"/><path d="M20 5v6h-6"/>'),
};
const tagHtml = (group) => `<span class="msig-tag">${esc(group.title)}</span>`;
const noteHtml = (glyph, text, tone = "") => `<p class="msig-note${tone ? ` ${tone}` : ""}">${ICONS[glyph]}<span>${esc(text)}</span></p>`;
const problemDialog = (error, title = "Couldn't Use That") => alertDialog({ title, message: userFacingError(error) });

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
  if (event.key !== "Escape" || event.defaultPrevented || !top || document.querySelector(".app-dialog-backdrop:not([hidden]), .cold-scan-modal")) return;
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
        ${back ? "" : `<button type="button" class="ss-bar-cancel" data-msig="${cancel}">${esc(cancelTitle)}</button>`}
        ${continueTitle ? `<button type="button" class="ss-continue" data-msig="${continueOn}"${canContinue ? "" : " disabled"}>${esc(continueTitle)}</button>` : ""}
      </div>
    </section>`;
}
const wideHtml = (action, glyph, title, { quiet = false, disabled = false, busy = false, done = false, attrs = "" } = {}) =>
  `<button type="button" class="msig-wide${quiet ? " quiet" : ""}${done ? " done" : ""}" data-msig="${action}" ${attrs}${disabled ? " disabled" : ""}>${busy ? '<span class="sk-spinner" aria-hidden="true"></span>' : ICONS[glyph]}<span>${esc(title)}</span></button>`;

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
const scanImport = () => scanCodes({
  title: "Scan from KasSigner", hint: "Point the camera at the code on the KasSigner", formats: [QR_V11.formatKpub, QR_V11.formatDescriptor],
  accept: canImport, acceptText: canImport, manualLabel: "Key or descriptor", manualPlaceholder: "kpub... or multi_hd45(...)",
});
function canImport(source) { try { readMultisigImport(source); return true; } catch { return false; } }
const scanKspt = (title, hint) => scanCodes({
  title, hint, formats: [QR_V11.formatKspt], accept: looksLikeKspt, acceptText: ksptFromText, manualLabel: "Request or reply", manualHint: "The text a cosigner sent you.",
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
/** Whether one can be added and a chat's card opens. Whoever already has a wallet here keeps all of it but the button. */
export const multisigOpens = () => multisigAvailable() && (multisigOffered() || manager.wallets.length > 0);
const NOT_YET = "Multisig wallets aren't on Desktop yet.";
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
            <button type="button" class="cold-card-corner cold-card-trash" data-msig-card-action="remove" data-id="${esc(wallet.id)}" aria-label="Remove Account" title="Remove Account">${ICONS.trash}</button>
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
/** A click on the list's multisig cards and button, or on a wallet's page. True when it was one. `open(id)` shows a
 *  wallet's page, null goes back to the list. */
export function handleMultisigClick(event, { root, open, repaint }) {
  const hit = (selector) => event.target.closest(selector);
  if (hit("[data-msig-setup]")) { openMultisigSetup(); return true; }
  const action = hit("[data-msig-card-action]");
  if (action) { cardAction(action.dataset.msigCardAction, action.dataset.id, { root, repaint }); return true; }
  const card = hit("[data-msig-open]");
  if (card) { open(card.dataset.msigOpen); return true; }
  const page = hit("[data-msig-page]");
  if (page && !page.disabled) { pageAction(page.dataset.msigPage, page, { open, repaint }); return true; }
  return false;
}
async function cardAction(action, id, { root, repaint }) {
  const wallet = manager.wallet(id);
  if (!wallet) return;
  if (action === "keys") openKeys(id);
  else if (action === "alerts") {
    manager.update(id, () => ({ notify: !wallet.notify }));
    deps.showToast(wallet.notify ? "No more notifications when this account receives Kaspa." : "You'll be notified when this account receives Kaspa.");
  } else if (action === "rename") {
    const card = root.querySelector(`[data-msig-wallet-card="${CSS.escape(id)}"]`);
    let name = wallet.label;
    startInlineRename(card, {
      key: `msig:${id}`, current: wallet.label, placeholder: wallet.label, onChange: (text) => { name = text; },
      onDone: () => { if (name.trim()) manager.update(id, () => ({ label: name.trim() }), { watchChanged: false }); repaint(); },
    });
  } else if (action === "remove") {
    const yes = await confirmDialog({
      title: "Remove Multisig Wallet?", confirmLabel: "Remove", destructive: true,
      message: "K stops watching it and drops any transaction waiting for signatures. The Kaspa stays with its cosigners. To add it again you need its descriptor, so copy that from Keys first.",
    });
    if (yes) { manager.remove(id); repaint(); }
  }
}

// MARK: - A wallet's page (K MultisigWalletView)

let preparingReceive = false;
const placeName = (wallet, place) => {
  const label = `${place.chain === RECEIVE_CHAIN ? "Address" : "Change"} #${place.index}`;
  return place.cosigner === ownBranch(wallet) ? label : `${manager.cosignerName(wallet, place.cosigner)} · ${label}`;
};
/** The addresses handed out here, and any other that holds Kaspa. */
function shownPlaces(wallet) {
  const held = new Map();
  for (const coin of manager.coinsOf(wallet.id)) { const key = placeKey(coin.place); held.set(key, { place: coin.place, sompi: (held.get(key)?.sompi || 0n) + coin.amountSompi }); }
  for (let index = 0; index <= wallet.lastReceive; index += 1) {
    const place = { cosigner: ownBranch(wallet), chain: RECEIVE_CHAIN, index };
    if (!held.has(placeKey(place))) held.set(placeKey(place), { place, sompi: 0n });
  }
  return [...held.values()].sort((a, b) => Number(b.sompi > 0n) - Number(a.sompi > 0n) || a.place.cosigner - b.place.cosigner || a.place.chain - b.place.chain || b.place.index - a.place.index);
}
/** False when the wallet is gone. */
export function renderMultisigWallet(root, id, balanceCardHtml) {
  const wallet = manager.wallet(id);
  if (!wallet) return false;
  const sompi = manager.balance(id);
  const spends = manager.spendsOf(id);
  const unnamed = wallet.group.kpubs.some((_, p) => p !== wallet.own && !wallet.people[p] && !wallet.names[p]);
  root.innerHTML = `
    <div class="kaposts-thread-header cold-detail-header">
      <button class="kaposts-icon-button" type="button" data-msig-page="back" aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/></svg></button>
      <strong>${esc(wallet.label)}</strong>
      <div class="manage-address-toolbar">
        <button type="button" class="manage-address-icon-button" data-msig-page="refresh" aria-label="Look for Addresses" title="Look for Addresses">${ICONS.refresh}</button>
        <button type="button" class="manage-address-icon-button" data-msig-page="take" aria-label="Sign a Request" title="Sign a Request">${ICONS.sign}</button>
        <button type="button" class="manage-address-icon-button" data-msig-page="keys" aria-label="Keys" title="Keys">${ICONS.keys}</button>
      </div>
    </div>
    ${balanceCardHtml("Total Balance", sompi === undefined ? null : Number(sompi))}
    <div class="msig-buttons">
      <button type="button" class="msig-wide" data-msig-page="send"${sompi > 0n ? "" : " disabled"}>${ICONS.up}<span>Send</span></button>
      <button type="button" class="msig-wide" data-msig-page="receive"${preparingReceive ? " disabled" : ""}>${preparingReceive ? '<span class="sk-spinner" aria-hidden="true"></span>' : ICONS.down}<span>Receive</span></button>
    </div>
    ${unnamed ? `<button type="button" class="msig-row" data-msig-page="keys"><span class="msig-row-icon">${ICONS.addPerson}</span><span class="msig-row-copy"><strong>Name the Signers</strong><small>Say who holds each key, so everyone sees whose turn it is to sign.</small></span>${ICONS.chevron}</button>` : ""}
    ${spends.length ? `<h3 class="msig-heading">Waiting for Signatures</h3>${spends.map((spend) => spendRowHtml(spend)).join("")}` : ""}
    <h3 class="msig-heading">Addresses</h3>
    ${shownPlaces(wallet).map(({ place, sompi: held }) => {
      const address = wallet.group.address(place);
      return `<button type="button" class="msig-row" data-msig-page="address" data-place="${placeKey(place)}"><span class="msig-row-copy"><strong>${esc(placeName(wallet, place))}</strong><code>${esc(`${address.slice(0, 14)}…${address.slice(-8)}`)}</code></span><span class="msig-row-amount${held > 0n ? "" : " empty"}">${esc(kas(held))}</span></button>`;
    }).join("")}`;
  return true;
}
function spendRowHtml(spend) {
  const transaction = manager.readSpend(spend);
  if (!transaction) return "";
  const status = manager.isGone(spend.id) ? "Already sent, or its Kaspa was spent" : transaction.isComplete ? "Signed, ready to send" : progressText(transaction);
  return `<div class="msig-row msig-spend"><button type="button" class="msig-spend-open" data-msig-page="spend" data-id="${esc(spend.id)}"><span class="msig-row-icon waiting">${ICONS.sign}</span><span class="msig-row-copy"><strong>${esc(kas(transaction.paid))}</strong><small>${esc(status)}</small></span></button><button type="button" class="cold-card-corner cold-card-trash" data-msig-page="delete-spend" data-id="${esc(spend.id)}" aria-label="Delete" title="Delete">${ICONS.trash}</button></div>`;
}
let pageId = null;
/** The page is up: its coins are read, its history too every ten minutes. */
export function multisigWalletShown(id) { pageId = id; if (id) manager.refresh(id); }
async function pageAction(action, element, { open, repaint }) {
  const id = pageId;
  const wallet = manager.wallet(id);
  if (action === "back" || !wallet) { pageId = null; open(null); return; }
  if (action === "keys") openKeys(id);
  else if (action === "refresh") {
    deps.showToast("Looking for this wallet's addresses.");
    if (!(await manager.refresh(id, { deep: true }))) deps.showToast("Couldn't read this wallet's coins. Check your connection and try again.", { style: "error" });
  } else if (action === "send") deps.openSend(id);
  else if (action === "spend") openSign(element.dataset.id);
  else if (action === "delete-spend") confirmDeleteSpend(element.dataset.id);
  else if (action === "take") takeRequest(id);
  else if (action === "receive") {
    preparingReceive = true; repaint();
    const place = await manager.freshReceivePlace(id).catch(() => null);
    preparingReceive = false; repaint();
    if (place && pageId === id) showReceive(manager.wallet(id), place);
  } else if (action === "address") {
    const [cosigner, chain, index] = element.dataset.place.split("/").map(Number);
    if (chain === RECEIVE_CHAIN) showReceive(wallet, { cosigner, chain, index });
    else { const address = wallet.group.address({ cosigner, chain, index }); await deps.copyText(address).catch(() => {}); deps.showToast(deps.addressCopiedText(address)); }
  }
}
function showReceive(wallet, place) {
  deps.presentQr({
    title: `${wallet.label} · Address #${place.index}`, payload: wallet.group.address(place), copyToast: "Address copied to clipboard.",
    note: `A multisig address: ${wallet.group.required} of its ${wallet.group.total} KasSigners have to sign to spend from it. Send only Kaspa here: Cold Storage can't move kUSDT.`,
  });
}
async function confirmDeleteSpend(spendId) {
  const yes = await confirmDialog({
    title: "Delete This Transaction?", confirmLabel: "Delete", cancelLabel: "Keep", destructive: true,
    message: "It's removed from this device. A cosigner who has a copy with enough signatures could still send it.",
  });
  if (yes) manager.deleteSpend(spendId);
  return yes;
}
async function takeRequest(id) {
  const choice = await chooseDialog({
    title: "Sign a Request", message: "A cosigner made a transaction on another device and it needs your signature.",
    options: [
      { id: "scan", title: "Scan Request", subtitle: "Point the camera at the code on their screen." },
      { id: "paste", title: "Paste Request", subtitle: "They sent it to you as text." },
    ],
  });
  let kspt = null;
  if (choice === "scan") { kspt = await scanKspt("Scan Request", "Point the camera at the code on their screen"); if (!kspt) return; }
  else if (choice === "paste") { const text = await pastedText("Request"); if (text == null) return; kspt = ksptFromText(text); }
  else return;
  try {
    const wallet = manager.wallet(id);
    if (!wallet) return;
    if (!kspt) throw multisigError("notARequest");
    const transaction = MultisigTransaction.read(kspt, wallet.group);
    await manager.checkReach(transaction, id);
    if (manager.wallet(id)) openSign(manager.keep(transaction, id).id);
  } catch (error) { problemDialog(error); }
}

// MARK: - What a transaction says

export const progressText = (transaction) => `${Math.min(transaction.signers.length, transaction.group.required)} of ${transaction.group.required} signatures`;
const joinNames = (names, last) => (names.length < 2 ? names[0] || "" : `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1)}`);
/** Whose turn it is (K MultisigSignText.turn): `{ text, mine }`. `nameOf(position)`. */
export function turnText(transaction, own, nameOf) {
  if (transaction.isComplete) return { text: "Ready. Tap to send it.", mine: true };
  const left = transaction.group.kpubs.map((_, position) => position).filter((position) => !transaction.signers.includes(position));
  const mine = own != null && left.includes(own);
  const names = left.filter((position) => position !== own).map(nameOf);
  // as many left as needed: each of them has to
  const all = left.length <= transaction.group.required - transaction.signers.length;
  if (mine && !names.length) return { text: "Your turn to sign.", mine: true };
  if (!mine && names.length === 1) return { text: `${names[0]}'s turn to sign.`, mine: false };
  const joined = joinNames(names, all ? "and" : "or");
  if (mine) return { text: all ? `Your turn to sign, and ${joined}'s.` : names.length > 1 ? "Your turn, or another signer's." : `Your turn, or ${joined}'s.`, mine: true };
  return { text: all ? `Waiting for ${joined}.` : `${joined} can sign next.`, mine: false };
}
/** "Ana, Bob": who has signed so far, or "". */
const signersText = (transaction, wallet) => transaction.signers.map((position) => (position === wallet.own ? "You" : manager.cosignerName(wallet, position))).join(", ");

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

// MARK: - Making one, or adding one (K MultisigSetupView)

/** `group`: a descriptor already read, straight to whose key is whose. `own`: the key its sender says is this
 *  person's, only picked to start with. `chat`: where it came from. */
export async function openMultisigSetup({ group = null, own = null, chat = null } = {}) {
  if (!multisigAvailable()) { deps.showToast("Multisig wallets are on mainnet only.", { style: "error" }); return; }
  if (group) { setupScreen({ step: "yours", imported: group, own: manager.ownKeyIn(group) || own, chat, only: true }); return; }
  const choice = await chooseDialog({
    title: "Multisig", message: "What would you like to do?",
    options: [
      { id: "create", title: "Create a Multisig Wallet", subtitle: "Several KasSigners share one wallet, and it takes more than one of them to spend." },
      { id: "scan", title: "Scan a Multisig Wallet", subtitle: "Scan its descriptor from a KasSigner, or from another device with K." },
      { id: "paste", title: "Paste a Multisig Wallet", subtitle: "Paste the descriptor you saved when it was made." },
      { id: "key", title: "Send My Key in Chat", subtitle: "Someone else is making the wallet somewhere else. Scan kpub Multisig QR on your KasSigner and K sends it to them." },
    ],
  });
  if (choice === "create") { setupScreen({ step: "policy" }); return; }
  if (!choice) return;
  const source = choice === "paste" ? await pastedText("Descriptor") : await scanImport();
  if (source == null) return;
  let read;
  try { read = readMultisigImport(source); } catch (error) { problemDialog(error); return; }
  if (choice === "key") {
    if (read.kind !== "key") { alertDialog({ title: "Couldn't Use That", message: "That's a whole wallet, not one KasSigner's key." }); return; }
    if (await isMultisigKey(read)) openSendInChat({ message: { kind: "key", kpub: read.kpub }, onSent: () => manager.rememberOwnKey(read.kpub) });
    return;
  }
  if (read.kind === "group") setupScreen({ step: "yours", imported: read.group, own: manager.ownKeyIn(read.group), only: true });
  else alertDialog({ title: "Couldn't Use That", message: "That's one KasSigner's key, not a whole wallet. Create a Multisig Wallet to put keys together." });
}
/** The unit's two kpubs look the same: one K watches as a single-key account is refused, a bare one is asked about.
 *  The wrong one makes a wallet nobody can spend. */
async function isMultisigKey({ kpub, marked }) {
  if (deps.isWatchedKpub(kpub)) { problemDialog(multisigError("notACosignerKey")); return false; }
  if (marked) return true;
  return confirmDialog({
    title: "Is This the Multisig Key?", confirmLabel: "Yes, kpub Multisig QR",
    message: "KasSigner has two keys that look the same. It must come from Seeds, Export, Watch-Only, kpub Multisig QR. The other one, kpub as QR, would make a wallet nobody can ever spend from.",
  });
}
function policyText(required, total) {
  if (required === 1) return "Any one of these KasSigners can send. Losing one doesn't lose the Kaspa, but anyone who gets one can take it.";
  if (required === total) return "Every KasSigner has to sign. If one is lost, with its seed words, the Kaspa is lost too.";
  return `Any ${required} of the ${total} can send. You can lose ${total - required} and still reach your Kaspa, and one stolen KasSigner can't take it.`;
}
function setupScreen(initial) {
  const s = { step: "policy", required: 2, total: 3, mine: null, others: [], imported: null, own: null, chat: null, name: "", only: false, ...initial };
  const keys = () => [...(s.mine ? [s.mine] : []), ...s.others];
  const groupNow = () => { if (s.imported) return s.imported; try { return keys().length === s.total ? new MultisigGroup(s.required, keys()) : null; } catch { return null; } };
  const go = (step) => { s.step = step; screen.update(); screen.layer.querySelector(".ss-body").scrollTop = 0; };
  const counter = (name, title, value, low, high) => `
    <div class="msig-counter"><strong>${title}</strong>
      <button type="button" class="msig-step-button" data-msig="count" data-name="${name}" data-by="-1" aria-label="Less"${value > low ? "" : " disabled"}>${ICONS.minus}</button><b>${value}</b>
      <button type="button" class="msig-step-button" data-msig="count" data-name="${name}" data-by="1" aria-label="More"${value < high ? "" : " disabled"}>${ICONS.plus}</button></div>`;
  const keyRow = (index) => {
    const key = index === 0 ? s.mine : s.others[index - 1];
    return `<div class="msig-row plain${key ? " done" : ""}"><span class="msig-row-mark">${key ? ICONS.seal : ICONS.ring}</span><span class="msig-row-copy"><strong>${index === 0 ? "Your KasSigner" : `KasSigner ${index + 1}`}</strong>${key ? `<code>${esc(shortKpub(key))}</code>` : ""}</span>${key ? `<button type="button" class="cold-card-corner" data-msig="remove-key" data-index="${index}" aria-label="Remove">${ICONS.close}</button>` : ""}</div>`;
  };
  const steps = {
    policy: () => stepHtml({
      title: "Create Multisig", body: `${stepQuestionHtml("How many have to sign?")}
        ${counter("total", "KasSigners in the Wallet", s.total, 2, MULTISIG_MAX_KEYS)}${counter("required", "Signatures to Send", s.required, 1, s.total)}
        <p class="msig-text">${esc(policyText(s.required, s.total))}</p>
        ${noteHtml("info", "Every KasSigner needs v1.1 or later, with its own seed words, backed up.")}`,
    }),
    keys: () => stepHtml({
      title: "Create Multisig", back: "to-policy", canContinue: Boolean(s.mine) && keys().length === s.total,
      body: `${stepQuestionHtml("Add each KasSigner's key")}
        <p class="msig-text">On the KasSigner: Seeds, Export, Watch-Only, then kpub Multisig QR. Start with your own.</p>
        ${Array.from({ length: s.total }, (_, i) => keyRow(i)).join("")}
        ${keys().length < s.total ? `<div class="msig-buttons">${wideHtml("scan-key", "scan", "Scan Key")}${wideHtml("paste-key", "paste", "Paste Key")}</div>${wideHtml("chat-keys", "chat", "Keys from a Chat")}` : ""}
        ${noteHtml("people", "Cosigners somewhere else? Make a group chat with all of them. Each one clicks Cold Storage, Multisig Wallet, Send My Key in Chat, and picks the group. Then Keys from a Chat adds them all.")}
        ${noteHtml("eye", "These are public keys: they show the wallet's addresses but can't spend.")}`,
    }),
    yours: () => stepHtml({
      title: "Add Multisig", back: s.only ? null : "to-keys",
      body: `${stepQuestionHtml("Which key is yours?")}
        <p class="msig-text">Each cosigner receives on their own addresses, so two people never hand out the same one. Skip this if none of them is yours.</p>
        <div>${tagHtml(s.imported)}</div>
        ${s.imported.kpubs.map((kpub, position) => `<button type="button" class="msig-row${s.own === kpub ? " done" : ""}" data-msig="own" data-index="${position}" aria-pressed="${s.own === kpub}"><span class="msig-row-mark">${s.own === kpub ? ICONS.seal : ICONS.circle}</span><span class="msig-row-copy"><strong>Cosigner ${position}</strong><code>${esc(shortKpub(kpub))}</code></span></button>`).join("")}`,
    }),
    check: () => {
      const group = groupNow();
      const position = group && s.own ? Math.max(0, group.position(s.own)) : 0;
      const address = group?.address({ cosigner: position, chain: RECEIVE_CHAIN, index: 0 });
      return stepHtml({
        title: "Check the Address", back: s.imported ? "to-yours" : "to-keys", continueTitle: "The Addresses Match", canContinue: Boolean(address),
        body: `${stepQuestionHtml("Does every KasSigner show this address?")}
          ${address ? `<div class="sk-card msig-address"><span>${tagHtml(group)} Cosigner ${position}, Receive #0</span><code>${esc(address)}</code></div>
          <p class="msig-text">On each KasSigner, scan this code from Home and tap Load, then open Tools, Multisig, Multisig Address. It must show the same address before you send anything here.</p>
          ${codeHtml(new TextEncoder().encode(group.descriptor), QR_V11.formatDescriptor, 230)}` : ""}
          ${s.imported ? "" : noteHtml("chat", "A cosigner somewhere else? Once it's added, open it, click the key button and send it to them in a chat. Their K has them check an address too.")}
          <label class="field-label"><span>Name</span><input class="field-input" type="text" maxlength="60" autocomplete="off" data-msig-name placeholder="${esc(manager.nextLabel())}" value="${esc(s.name)}"></label>
          ${noteHtml("warn", "Back up the descriptor with your seed words. Your words alone can't find this wallet: its addresses need every cosigner's key. Keys, on the wallet, shows it any time.", "warn")}`,
      });
    },
  };
  async function addKey(source) {
    if (source == null) return;
    let read;
    try { read = readMultisigImport(source); } catch (error) { problemDialog(error); return; }
    if (read.kind === "group") { s.imported = read.group; s.own = manager.ownKeyIn(read.group); go("yours"); return; }
    if (!(await isMultisigKey(read)) || !screen.open || keys().length >= s.total) return;
    // each against every one already there
    for (const held of keys()) { try { new MultisigGroup(1, [held, read.kpub]); } catch { problemDialog(multisigError("repeatedKey")); return; } }
    if (s.mine) s.others.push(read.kpub); else s.mine = read.kpub;
    screen.update();
  }
  async function addKeysFromChat() {
    const chat = await pickChatWithKeys();
    if (!chat || !screen.open) return;
    const found = manager.keysIn(chat);
    // the first is taken as this person's, so it has to be
    const mine = s.mine || found.find(({ kpub, message }) => message.outgoing || manager.isOwnKey(kpub))?.kpub;
    if (!mine) { alertDialog({ title: "Couldn't Use That", message: "Add your own KasSigner's key first, then the others from the chat." }); return; }
    const more = found.map(({ kpub }) => kpub).filter((kpub) => kpub !== mine && !s.others.includes(kpub) && !deps.isWatchedKpub(kpub));
    if (1 + s.others.length + more.length > s.total) { alertDialog({ title: "Couldn't Use That", message: `There are more keys in that chat than the ${s.total} this wallet takes. Go back and change the number, or paste the ones you want.` }); return; }
    s.mine = mine; s.others.push(...more); s.chat = chat;
    screen.update();
  }
  const screen = present("setup", {
    label: "Multisig Wallet", html: () => steps[s.step](),
    on: {
      count(button) {
        const { name } = button.dataset;
        s[name] += Number(button.dataset.by);
        s.required = Math.min(s.required, s.total);
        screen.update();
      },
      next() {
        if (s.step === "policy") { s.others = s.others.slice(0, s.total - 1); go("keys"); } // fewer keys than added: the last go
        else if (s.step === "keys") { try { new MultisigGroup(s.required, keys()); s.own = s.mine; go("check"); } catch (error) { problemDialog(error); } }
        else if (s.step === "yours") go("check");
        else finish();
      },
      "to-policy": () => go("policy"), "to-keys": () => { if (s.imported && !s.only) s.imported = null; go("keys"); }, "to-yours": () => go("yours"),
      "scan-key": async () => addKey(await scanImport()), "paste-key": async () => addKey(await pastedText("Key")), "chat-keys": addKeysFromChat,
      // yours gone leaves its own place empty: the next one added is yours again
      "remove-key": (button) => { const index = Number(button.dataset.index); if (index === 0) s.mine = null; else s.others.splice(index - 1, 1); screen.update(); },
      own: (button) => { const kpub = s.imported.kpubs[Number(button.dataset.index)]; s.own = s.own === kpub ? null : kpub; screen.update(); },
    },
    onInput: (event) => { if (event.target.matches("[data-msig-name]")) s.name = event.target.value; },
  });
  function finish() {
    const group = groupNow();
    if (!group) return;
    const wallet = manager.add(group, { label: s.name, own: s.own ? group.position(s.own) : null });
    if (s.own) manager.rememberOwnKey(s.own);
    if (s.chat) manager.link(wallet.id, s.chat);
    screen.close();
    deps.showToast(`${wallet.label} added.`);
    deps.openWallet(wallet.id);
  }
}

// MARK: - Keys: the descriptor and who is who (K MultisigKeysView)

const pictureHtml = (wallet, position, className) => {
  const address = position === wallet.own ? deps.account() : wallet.people[position];
  return address ? deps.avatarHtml(address, className) : `<span class="${className} msig-nobody">${ICONS.addPerson}</span>`;
};
function openKeys(id) {
  const names = { ...(manager.wallet(id)?.names || {}) };
  const save = () => manager.update(id, () => ({ names: Object.fromEntries(Object.entries(names).flatMap(([p, name]) => (name.trim() ? [[p, name.trim()]] : []))) }), { watchChanged: false });
  let copied = false;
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
            ${wideHtml("copy", copied ? "check" : "copy", copied ? "Copied" : "Copy Descriptor")}
            ${wideHtml("chat", "chat", "Send to the Signers in Chat", { quiet: true })}
            ${noteHtml("warn", "Keep it with your seed words: without it they can't find this wallet. It can't spend, but whoever has it sees every address.", "warn")}
            <h3 class="msig-heading">Signers</h3>
            <p class="msig-text">Click a picture to say who holds each key. Everyone in the signers' chat then sees whose turn it is.</p>
            ${wallet.group.kpubs.map((kpub, position) => `
              <div class="msig-row plain"><button type="button" class="msig-picture-button" data-msig="person" data-index="${position}" aria-label="Who holds this key?" title="Who holds this key?">${pictureHtml(wallet, position, "chat-avatar msig-picture")}</button>
                <span class="msig-row-copy"><input class="msig-name${wallet.people[position] || wallet.own === position ? " named" : ""}" type="text" maxlength="60" autocomplete="off" data-msig-signer="${position}" aria-label="Name" placeholder="${esc(manager.cosignerName({ ...wallet, names: {} }, position))}" value="${esc(names[position] || "")}"><code>${esc(shortKpub(kpub))}</code></span>
                <button type="button" class="msig-pill${wallet.own === position ? " on" : ""}" data-msig="yours" data-index="${position}" aria-pressed="${wallet.own === position}">${wallet.own === position ? "Yours" : "Set as Yours"}</button></div>`).join("")}
          </div>
          <div class="ss-bar"><button type="button" class="ss-continue" data-msig="close">Done</button></div>
        </section>`;
    },
    on: {
      copy: async () => { try { await deps.copyText(manager.wallet(id).group.descriptor); copied = true; screen.update(); } catch { deps.showToast("Couldn't copy it.", { style: "error" }); } },
      chat: () => { save(); openSendInChat({ message: { kind: "wallet", group: manager.wallet(id).group }, walletId: id }); },
      person: async (button) => {
        save();
        const position = Number(button.dataset.index);
        if (await openPersonPicker(id, position)) { delete names[position]; }
        screen.update();
      },
      yours: (button) => { save(); const position = Number(button.dataset.index); manager.update(id, (wallet) => ({ own: wallet.own === position ? null : position })); screen.update(); },
    },
    onInput: (event) => { if (event.target.matches("[data-msig-signer]")) names[event.target.dataset.msigSigner] = event.target.value; },
    onClosed: save,
  });
}

// MARK: - Lists of people and chats

const personRowHtml = ({ action = "pick", attrs, picture, name, picked }) => `<button type="button" class="msig-row${picked ? " done" : ""}" data-msig="${action}" ${attrs} aria-pressed="${picked}">${picture}<span class="msig-row-copy"><strong>${esc(name)}</strong></span><span class="msig-row-mark">${picked ? ICONS.seal : ICONS.circle}</span></button>`;
const searchHtml = (count, value) => (count > 8 ? `<input class="field-input" type="search" placeholder="Search" aria-label="Search" data-msig-search value="${esc(value)}">` : "");
const matches = (name, typed) => !typed.trim() || String(name).toLowerCase().includes(typed.trim().toLowerCase());
/** Keeps the search field's caret while its list is drawn again. */
function updateKeepingSearch(screen) {
  const caret = screen.layer.querySelector("[data-msig-search]")?.selectionStart ?? null;
  screen.update();
  const field = screen.layer.querySelector("[data-msig-search]");
  if (field && caret != null) { field.focus({ preventScroll: true }); field.setSelectionRange(caret, caret); }
}
/** Who holds a key (K MultisigPersonPicker): the signers' group first, then everyone else. True when changed. */
function openPersonPicker(id, position) {
  return new Promise((resolve) => {
    const wallet = manager.wallet(id);
    if (!wallet) { resolve(false); return; }
    let typed = "", changed = false;
    const me = String(deps.account() || "").toLowerCase();
    const members = wallet.chat?.kind === "group" ? deps.groupMembers(wallet.chat.id).filter((address) => address !== me) : [];
    const others = deps.contacts().map((person) => person.address).filter((address) => address !== me && !members.includes(address));
    const list = (title, addresses, current) => {
      const found = addresses.filter((address) => matches(deps.displayName(address), typed));
      return found.length ? `<h3 class="msig-heading">${title}</h3>${found.map((address) => personRowHtml({ attrs: `data-address="${esc(address)}"`, picture: deps.avatarHtml(address, "chat-avatar msig-picture"), name: deps.displayName(address), picked: wallet.own !== position && current === address })).join("")}` : "";
    };
    const screen = present("person", {
      label: "Signer",
      html: () => {
        const current = wallet.people[position];
        return stepHtml({
          title: "Signer", continueTitle: null, cancelTitle: "Done",
          body: `${stepQuestionHtml("Who holds this key?")}<code class="msig-key">${esc(shortKpub(wallet.group.kpubs[position]))}</code>
            <p class="msig-text">The next time you send the wallet or a transaction in a chat, everyone in it sees who signs with which key, and whose turn it is.</p>
            ${searchHtml(members.length + others.length, typed)}
            ${personRowHtml({ attrs: 'data-address=""', picture: deps.avatarHtml(deps.account(), "chat-avatar msig-picture"), name: "You", picked: wallet.own === position })}
            ${list("In the Group", members, current)}${list("Contacts", others, current)}
            ${current ? '<button type="button" class="cold-inline-link msig-danger" data-msig="nobody">Nobody</button>' : ""}`,
        });
      },
      on: {
        pick: (button) => {
          const { address } = button.dataset;
          if (address) manager.setPerson(address, position, id);
          else { manager.setPerson(null, position, id); manager.update(id, () => ({ own: position })); }
          changed = true; screen.close();
        },
        nobody: () => { manager.setPerson(null, position, id); changed = true; screen.close(); },
      },
      onInput: (event) => { if (event.target.matches("[data-msig-search]")) { typed = event.target.value; updateKeepingSearch(screen); } },
      onClosed: () => resolve(changed),
    });
  });
}
/** The chats where KasSigner keys were posted: picking one takes them all (K MultisigKeysFromChatView). */
async function pickChatWithKeys() {
  const chats = [...deps.signerChats().groups.map((group) => ({ kind: "group", id: group.id })), ...deps.signerChats().people.map((person) => ({ kind: "person", id: person.address }))]
    .flatMap((chat) => { const keys = manager.keysIn(chat); return keys.length ? [{ chat, keys }] : []; });
  if (!chats.length) {
    alertDialog({ title: "Keys from a Chat", message: "No keys yet. Make a group chat with everyone who signs. Each of them clicks Cold Storage, Multisig Wallet, Send My Key in Chat, and picks the group." });
    return null;
  }
  const choice = await chooseDialog({
    title: "Keys from a Chat", message: "Which chat are the keys in?",
    options: chats.map(({ chat, keys }, i) => ({ id: String(i), title: deps.chatName(chat) || "", subtitle: keys.map(({ message }) => (message.outgoing ? "You" : deps.displayName(message.sender))).join(", ") })),
  });
  return choice == null ? null : chats[Number(choice)]?.chat || null;
}

/** Who gets it (K MultisigSendInChatView): a group first, as one message reaches every signer. `walletId`: the
 *  wallet it's about; its signers' chat comes picked, and the one picked here becomes it. */
function openSendInChat({ message, walletId = null, onSent = () => {} }) {
  const words = {
    request: ["Who needs to sign?", "A group with every signer works best: they all get it at once, sign in any order, and K adds up the signatures. Whoever adds the last one can send the Kaspa."],
    wallet: ["Who shares this wallet?", "A group with every signer works best. They click it to add the wallet to their K. It can't spend, but everyone in the chat can see its addresses."],
    key: ["Who is making the wallet?", "A group with every signer works best: whoever makes the wallet takes everyone's keys from there at once. A key can't spend."],
  }[message.kind];
  // once: a list that moved under a finger would send it to someone else
  const { groups, people } = deps.signerChats({ withContacts: true });
  const known = walletId ? manager.wallet(walletId)?.chat : null;
  let picked = known && deps.chatName(known) ? known : null;
  let typed = "", sending = false;
  const isPicked = (kind, id) => picked?.kind === kind && picked.id === id;
  const screen = present("send-in-chat", {
    label: "Send in Chat", mayClose: () => !sending,
    html: () => stepHtml({
      title: "Send in Chat", continueTitle: sending ? "Sending…" : "Send", canContinue: Boolean(picked) && !sending,
      body: `${stepQuestionHtml(words[0])}<p class="msig-text">${esc(words[1])}</p>${searchHtml(groups.length + people.length, typed)}
        ${groups.length + people.length ? "" : '<p class="msig-text">You have no chats yet. Start one with them in Chats first.</p>'}
        ${groups.length ? `<h3 class="msig-heading">Groups</h3>${groups.filter((g) => matches(g.name, typed)).map((g) => personRowHtml({ attrs: `data-kind="group" data-id="${esc(g.id)}"`, picture: `<span class="chat-avatar msig-picture">${deps.groupAvatarHtml(g.id)}</span>`, name: g.name, picked: isPicked("group", g.id) })).join("")}` : ""}
        ${people.length ? `<h3 class="msig-heading">People</h3>${people.filter((p) => matches(p.name, typed)).map((p) => personRowHtml({ attrs: `data-kind="person" data-id="${esc(p.address)}"`, picture: deps.avatarHtml(p.address, "chat-avatar msig-picture"), name: p.name, picked: isPicked("person", p.address) })).join("")}` : ""}`,
    }),
    on: {
      pick: (button) => { if (!sending) { picked = { kind: button.dataset.kind, id: button.dataset.id }; screen.update(); } },
      next: async () => {
        if (!picked || sending) return;
        sending = true; screen.update();
        const chat = picked;
        try {
          await deps.sendInChat(chat, multisigMessageText(message, walletId ? manager.peopleToShare(walletId) : {}));
          if (walletId) manager.link(walletId, chat, { chosen: true });
          onSent(chat);
          sending = false; screen.close();
          deps.showToast(`Sent to ${deps.chatName(chat) || "the chat"}.`);
        } catch (error) { sending = false; screen.update(); problemDialog(error, "Couldn't Send It"); }
      },
    },
    onInput: (event) => { if (event.target.matches("[data-msig-search]")) { typed = event.target.value; updateKeepingSearch(screen); } },
  });
}

// MARK: - Collecting signatures, then sending (K MultisigSignView)

/** One spend, from its first signature to the network. Each KasSigner scans the code, signs, and K reads its
 *  answer; the next one sees a code with that signature in it. With enough of them, swipe up (or click) to send. */
export function openSign(spendId) {
  const spend = manager.spend(spendId);
  if (!spend || !manager.readSpend(spend)) return;
  const { walletId, recipientName } = spend;
  let chatSigners = null, copied = false, sendingToChat = false, sending = false, finished = null, swipe = null, sendError = null, timer = 0;
  const current = () => finished || manager.readSpend(manager.spend(spendId));
  const signersHtml = (wallet, transaction) => `<div class="sk-card msig-signers">${wallet.group.kpubs.map((_, position) => {
    const signed = transaction.signers.includes(position);
    return `<span class="msig-signer${signed ? " signed" : ""}">${signed ? ICONS.seal : ICONS.ring}${pictureHtml(wallet, position, "chat-avatar msig-picture small")}<span>${esc(manager.cosignerName(wallet, position))}</span><em>${signed ? "Signed" : position === wallet.own ? "Your Turn" : "Not Signed Yet"}</em></span>`;
  }).join("")}</div>`;
  /** The signers' chat in one click once it's known, else a pick. */
  const chatButtonsHtml = (wallet, transaction) => {
    const name = wallet.chat ? deps.chatName(wallet.chat) : null;
    if (!name) return wideHtml("pick-chat", "chat", "Send in Chat", { quiet: true });
    const there = Boolean(chatSigners) && transaction.signers.every((position) => chatSigners.includes(position));
    return wideHtml("to-chat", there ? "check" : "send", there ? `In ${name}` : chatSigners ? `Send the New Signature to ${name}` : `Send to ${name}`, { done: there, disabled: there || sendingToChat, busy: sendingToChat })
      + wideHtml("pick-chat", "chat", "Another Chat", { quiet: true });
  };
  const collectHtml = (wallet, transaction) => stepHtml({
    title: "Sign with KasSigner", back: "close", cancel: "delete", cancelTitle: "Delete", continueTitle: "Scan Signed Transaction", continueOn: "scan", className: "msig-sign",
    body: `<div class="msig-progress"><strong>${esc(progressText(transaction))}</strong><span>${Array.from({ length: wallet.group.required }, (_, i) => `<i class="${i < transaction.signers.length ? "on" : ""}"></i>`).join("")}</span></div>
      ${codeHtml(transaction.kspt, QR_V11.formatKspt, 270)}
      <p class="msig-text center">${transaction.signers.length ? "Now scan this with another cosigner's KasSigner. It already has the signatures so far." : "Scan this with the first KasSigner. Check what it shows, sign, then scan the code it gives back."}</p>
      ${signersHtml(wallet, transaction)}
      <h3 class="msig-heading">A Cosigner Somewhere Else?</h3>
      <p class="msig-text">Send it in a group chat with every signer, or to one person. They click it, sign with their KasSigner and send their signature back, and it's added here by itself.</p>
      ${chatButtonsHtml(wallet, transaction)}
      <div class="msig-buttons">${wideHtml("copy", copied ? "check" : "copy", copied ? "Copied" : "Copy Request", { quiet: true })}${wideHtml("paste", "paste", "Paste Reply", { quiet: true })}</div>
      ${multisigSummaryHtml(transaction, { walletLabel: wallet.label, recipientName })}
      <p class="msig-text center">You can leave this screen: the transaction waits in the wallet until it has every signature.</p>`,
  });
  const screen = present("sign", {
    label: "Sign with KasSigner", mayClose: () => !sending,
    html: () => { const wallet = manager.wallet(walletId), transaction = current(); return wallet && transaction ? collectHtml(wallet, transaction) : ""; },
    on: {
      delete: async () => { if (await confirmDeleteSpend(spendId)) screen.close(); },
      scan: async () => { const kspt = await scanKspt("Scan Signed Transaction", "Point the camera at the KasSigner"); if (kspt) take(kspt); },
      paste: async () => { const text = await pastedText("Reply"); if (text != null) take(ksptFromText(text)); },
      copy: async () => { try { await deps.copyText(manager.spend(spendId)?.kspt || ""); copied = true; screen.update(); } catch { deps.showToast("Couldn't copy it.", { style: "error" }); } },
      "pick-chat": () => openSendInChat({ message: { kind: "request", kspt: current().kspt }, walletId, onSent: () => gather() }),
      "to-chat": async () => {
        const wallet = manager.wallet(walletId);
        if (!wallet?.chat || sendingToChat) return;
        sendingToChat = true; screen.update();
        try { await deps.sendInChat(wallet.chat, multisigMessageText({ kind: "request", kspt: current().kspt }, manager.peopleToShare(walletId))); } catch (error) { problemDialog(error, "Couldn't Send It"); }
        sendingToChat = false;
        gather(); show();
      },
    },
    onClosed: () => { window.clearInterval(timer); unsubscribe(); },
  });
  function take(kspt) {
    try {
      if (!kspt) throw multisigError("notARequest");
      const wallet = manager.wallet(walletId), now = current();
      if (!wallet || !now || finished) return;
      manager.replace(spendId, now.adding(MultisigTransaction.read(kspt, wallet.group)));
      copied = false;
      show();
    } catch (error) { problemDialog(error); }
  }
  /** Signatures posted in the signers' chat, added here. */
  function gather() {
    const wallet = manager.wallet(walletId), now = current();
    if (finished || !now || !wallet?.chat) return;
    const found = manager.gathered(now, wallet, wallet.chat);
    const before = JSON.stringify(chatSigners);
    chatSigners = found ? found.signers : null;
    if (found) { try { manager.replace(spendId, now.adding(found)); copied = false; show(); return; } catch { /* nothing new in it */ } }
    if (before !== JSON.stringify(chatSigners)) show();
  }
  /** Someone else may add the last signature and send it. */
  async function leaveIfSent() {
    const now = current();
    if (finished || sending || !now || (await manager.fate(now)) !== "sent" || finished || !screen.open) return;
    manager.drop(now, walletId);
    screen.close();
    alertDialog({ title: "Already Sent", message: "This transaction has enough signatures and has been sent." });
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
    const wallet = manager.wallet(walletId);
    const card = document.createElement("div");
    card.className = "cold-send-signed msig-ready";
    card.innerHTML = `<div class="ss-review-stack"><div class="cold-send-signed-badge">${ICONS.seal}<span>${esc(progressText(transaction))}</span></div>${multisigSummaryHtml(transaction, { walletLabel: wallet.label, recipientName })}<p class="cold-send-footnote">Nothing can change now: this is the transaction the KasSigners signed.</p></div>`;
    screen.layer.hidden = true;
    screen.el.querySelector(".msig-modal").append(card);
    swipe = createSwipeUpScreen(card, {
      screenTitle: "Send from Multisig", barTitle: "Swipe up to Send", kasUnit: KAS_UNIT,
      getPreview: () => ({ amountSompi: transaction.payments.length ? transaction.paid : null, recipient: recipientName || transaction.payments[0]?.address || null }),
      getFailureMessage: () => sendError,
      onCancel: async () => { if (!sending && await confirmDeleteSpend(spendId)) screen.close(); },
      onDone: () => screen.close(),
      onAction: async () => {
        if (sending || finished) return;
        sending = true; sendError = null; finished = transaction;
        swipe.setBusy(true);
        try {
          const txid = await manager.send(spendId);
          swipe.setSent({ txid, amountSompi: transaction.payments.length ? transaction.paid : null, recipient: recipientName || transaction.payments[0]?.address || null, explorerUrl: deps.explorerTxUrl(txid) });
          swipe.setBusy(false); swipe.setEnabled(false);
          manager.refresh(walletId);
        } catch (error) { sendError = userFacingError(error); finished = null; swipe.setBusy(false); }
        sending = false;
      },
    });
    swipe.setBack(() => { if (!sending) screen.close(); });
    swipe.setEnabled(true);
  }
  const unsubscribe = manager.subscribe((what) => { if (screen.open && !swipe && (what.people || what.spends)) show(); });
  let round = 0;
  timer = window.setInterval(() => { if (document.hidden) return; gather(); round += 1; if (round % 8 === 0) leaveIfSent(); }, 4000);
  gather();
  show();
}

// MARK: - A card in a chat or a group (K MultisigMessageCard)

/** What a clicked card opens (K MultisigChatRouter). */
export async function openMultisigMessage(text, chat) {
  const fail = (error) => problemDialog(error, "Couldn't Open That");
  if (!multisigAvailable()) { alertDialog({ title: "Couldn't Open That", message: "Multisig wallets are on mainnet only." }); return; }
  if (!multisigOpens()) { alertDialog({ title: "Couldn't Open That", message: NOT_YET }); return; }
  const message = readMultisigMessage(text);
  const account = deps.account();
  try {
    if (!message) throw multisigError("notARequest");
    if (message.kind === "key") {
      await deps.copyText(multisigMessageText(message));
      alertDialog({ title: "Key Copied", message: "In Wallet, Cold Storage, click Multisig Wallet and create one. When it asks for this KasSigner's key, click Paste Key." });
      return;
    }
    if (message.kind === "wallet") {
      const wallet = manager.walletOf(message.group);
      if (wallet) { manager.link(wallet.id, chat); openKeys(wallet.id); return; }
      // a key this person posted here is theirs: it comes picked
      for (const { kpub, message: posted } of manager.keysIn(chat)) if (posted.outgoing) manager.rememberOwnKey(kpub);
      // the sender's word for it is only a first pick on that screen, never remembered
      const people = peopleInMultisigMessage(text, deps.isAddress);
      const position = Object.keys(people).map(Number).find((p) => people[p] === account.toLowerCase() && p < message.group.total);
      openMultisigSetup({ group: message.group, own: position == null ? null : message.group.kpubs[position], chat });
      return;
    }
    const { wallet, transaction: read } = manager.readRequest(message.kspt);
    // whoever else has signed here since
    const transaction = manager.gathered(read, wallet, chat) || read;
    await manager.checkReach(transaction, wallet.id);
    const fate = await manager.fate(transaction);
    if (deps.account() !== account) return;
    if (fate === "sent") {
      manager.drop(transaction, wallet.id);
      alertDialog({ title: "Already Sent", message: "This transaction has enough signatures and has been sent." });
    } else if (fate === "spent") {
      alertDialog({ title: "Couldn't Open That", message: "The Kaspa in this transaction has been spent. If another signer just sent it, it shows as sent in a few minutes." });
    } else {
      manager.link(wallet.id, chat);
      openSign(manager.keep(transaction, wallet.id).id);
    }
  } catch (error) { fail(error); }
}

// What each card last said: a thread is drawn again and again, and a card must not start over each time.
const cardFaces = new Map(); // "chat|text" -> { title, line, signed, action, mine, sentTxId, requestId }
const cards = new Set(); // { el, text, chat, paint, load }
const announced = new Set(); // messages already counted: a card drawn again has nothing new to say
function cardFace(text, chat, outgoing) {
  const message = readMultisigMessage(text);
  if (message?.kind === "key") return { title: "KasSigner Key", line: shortKpub(message.kpub), action: "Tap to copy." };
  if (message?.kind === "wallet") {
    const held = manager.walletOf(message.group);
    if (held) manager.learnPeople(held.id, chat);
    return { title: held?.label || "Multisig Wallet", line: `${message.group.title} have to sign`, action: "Tap to open." };
  }
  const found = message ? manager.findRequest(text) : null;
  if (!found) return { title: "Transaction to Sign", line: "Its wallet isn't in K yet", signed: "", action: outgoing ? "Tap to open." : "Tap to sign." };
  manager.learnPeople(found.wallet.id, chat);
  const wallet = manager.wallet(found.wallet.id);
  const transaction = manager.gathered(found.transaction, wallet, chat) || found.transaction;
  const turn = turnText(transaction, wallet.own, (position) => manager.cosignerName(wallet, position));
  const signed = signersText(transaction, wallet);
  return {
    // one posted with a signature in it is someone's answer
    title: `${found.transaction.signers.length ? "Signed: " : ""}Send ${kas(transaction.paid)}`, line: `${wallet.label}, ${progressText(transaction)}`,
    signed: signed ? `Signed by ${signed}` : "Nobody has signed yet", action: turn.text, mine: turn.mine, transaction, requestId: transaction.txId,
  };
}
/** The card for a message that is nothing but a piece of multisig. `id`: the message's own. */
export function buildMultisigCard({ text, chat, outgoing = false, id = "" }) {
  const kind = multisigMessageKind(text);
  const key = `${chat.kind}:${chat.id}|${text}`;
  const el = document.createElement("button");
  el.type = "button";
  el.className = "message-link-card internal-link-card msig-message";
  const idle = { title: { request: "Transaction to Sign", wallet: "Multisig Wallet", key: "KasSigner Key" }[kind], line: "", signed: "", action: "" };
  const paint = () => {
    const face = cardFaces.get(key) || idle;
    el.innerHTML = `<span class="internal-link-icon">${ICONS[kind === "request" ? (face.sentTxId ? "check" : "sign") : kind === "wallet" ? "people" : "keys"]}</span>
      <span class="message-link-card-meta"><span class="message-link-card-site">Multisig</span><strong>${esc(face.title)}</strong><small>${esc(face.line) || "&nbsp;"}</small>${kind === "request" ? `<small>${esc(face.signed) || "&nbsp;"}</small>` : ""}<small class="msig-message-action${face.mine ? " mine" : ""}">${esc(face.action) || "&nbsp;"}</small></span>`;
  };
  const card = {
    el, key, paint,
    /** Off the drawing of the thread: every input and signature is worked through once. */
    async load() {
      if (!el.isConnected || !multisigAvailable()) return;
      const settled = cardFaces.get(key);
      if (settled?.sentTxId) return;
      const face = cardFace(text, chat, outgoing);
      if (!multisigOpens()) face.action = "Not on Desktop yet.";
      cardFaces.set(key, { ...face, ...(settled?.spent ? { action: settled.action, mine: false, spent: true } : {}) });
      paintSame(key);
      if (!face.requestId) return;
      // the cards above it count this one's signatures too
      if (id && !announced.has(id)) { announced.add(id); for (const other of cards) if (other !== card && cardFaces.get(other.key)?.requestId === face.requestId) other.load(); }
      const fate = await manager.fate(face.transaction);
      if (fate === "open" || cardFaces.get(key)?.requestId !== face.requestId) return;
      cardFaces.set(key, { ...cardFaces.get(key), mine: false, ...(fate === "sent" ? { sentTxId: face.requestId, action: "Sent." } : { spent: true, action: "Its Kaspa has been spent." }) });
      paintSame(key);
    },
  };
  el.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (el.getAttribute("aria-busy")) return;
    el.setAttribute("aria-busy", "true");
    try { await openMultisigMessage(text, chat); } finally { el.removeAttribute("aria-busy"); }
  });
  paint();
  cards.add(card);
  window.setTimeout(() => card.load(), cardFaces.has(key) ? 400 : 30);
  return el;
}
function paintSame(key) { for (const card of cards) if (card.key === key) card.paint(); }
function livingCards() { for (const card of [...cards]) if (!card.el.isConnected) cards.delete(card); return [...cards]; }
/** Once it's sent, the payment itself, for View in Explorer. */
export const multisigSentTxId = (text) => { for (const [key, face] of cardFaces) if (key.endsWith(`|${text}`) && face.sentTxId) return face.sentTxId; return null; };

// MARK: - Start

/** Another account (or none): nothing of the last one's stays up. */
export function resetMultisig() {
  closeMultisigScreens({ force: true });
  pageId = null; preparingReceive = false;
  cardFaces.clear(); announced.clear();
  manager?.reset();
}
export function initMultisigScreens(dependencies) {
  deps = dependencies;
  manager = deps.manager;
  manager.subscribe((what) => {
    // someone was named, a wallet came or went, or one was sent: what the cards say can change
    if (what.people || what.wallets || what.sent) for (const card of livingCards()) card.load();
    deps.onChanged?.(what);
  });
  // a request still going round: whether it has been sent since, while its card is on screen
  window.setInterval(() => { if (!document.hidden) for (const card of livingCards()) if (cardFaces.get(card.key)?.requestId) card.load(); }, 45_000);
}
