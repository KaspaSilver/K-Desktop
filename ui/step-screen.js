// A full-height screen over the page in Send's step frame (send-steps.css .ss-*), for the screens that aren't a send:
// Kaspa Gifts and Covenants. Clicks go by `data-step="name"`.
import { actionMenuIsOpen } from "./action-menu.js";

const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5.5 8.5 12l6.5 6.5"/></svg>';
export const escapeText = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const shown = [];

/**
 * `html()` draws it; `on[name](element, event)` answers a click; `onPaint(root)` after each draw; `onClosed()`;
 * `mayClose()`; `page`: one of Wallet's, under a send opened from it. Returns `{ el, update(), close(), open }`.
 */
export function presentStep(name, { html, on = {}, onPaint = null, onInput = null, onClosed = null, mayClose = () => true, page = false, label }) {
  const el = document.createElement("div");
  el.className = `modal-backdrop step-screen${page ? " step-page" : ""}`;
  el.dataset.stepScreen = name;
  el.innerHTML = `<div class="contact-modal cold-send-modal ss-host step-screen-modal" role="dialog" aria-modal="true" aria-label="${escapeText(label)}"><div class="ss-layer" data-step-layer></div></div>`;
  document.body.append(el);
  const layer = el.querySelector("[data-step-layer]");
  let drawn = null;
  const screen = {
    el, layer, open: true, name, mayClose,
    update() {
      if (!screen.open) return;
      const next = html();
      if (next === drawn) return; // nothing a person reads changed: a QR or a focused field stays as it is
      drawn = next;
      const top = layer.querySelector(".ss-body")?.scrollTop || 0;
      layer.innerHTML = next;
      const body = layer.querySelector(".ss-body");
      if (body) body.scrollTop = top;
      onPaint?.(layer);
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
    const button = event.target.closest("[data-step]");
    if (!button || button.disabled) return;
    if (button.dataset.step === "close") { if (screen.mayClose()) screen.close(); return; }
    on[button.dataset.step]?.(button, event);
  });
  if (onInput) el.addEventListener("input", onInput);
  screen.update();
  return screen;
}
if (typeof document !== "undefined") document.addEventListener("keydown", (event) => {
  const top = shown.at(-1);
  if (event.key !== "Escape" || event.defaultPrevented || !top || actionMenuIsOpen()) return;
  // something opened over it closes first
  if (document.querySelector(".app-dialog-backdrop:not([hidden]), .cold-scan-modal") || [...document.querySelectorAll(".modal-backdrop:not([hidden])")].some((sheet) => sheet !== top.el && sheet.querySelector(".send-kaspa-modal"))) return;
  event.preventDefault();
  if (top.mayClose()) top.close();
});
/** Something else was opened (a notification), or another account came in. One busy sending stays. */
export function closeStepScreens({ force = false } = {}) { for (const screen of [...shown].reverse()) if (force || screen.mayClose()) screen.close(); }
export const updateStepScreens = () => { for (const screen of [...shown]) screen.update(); };

/** The frame. `back` and the rest are `data-step` names; `bar`: the bottom's own HTML, instead of Cancel and Continue ("" for
 *  none). `cancelOnTop`: a first step's Cancel at the top left with Continue alone at the bottom, as K's vault screens draw
 *  it (SendStepHeader with onCancel and no Back), rather than beside Continue. */
export function stepScreenHtml({ title, body, back = null, cancelTitle = "Cancel", continueTitle = null, continueOn = "next", canContinue = true, bar = null, headRight = "", className = "", cancelOnTop = false }) {
  const topCancel = !back && cancelTitle && cancelOnTop;
  return `
    <section class="ss-step${back || topCancel ? "" : " ss-first"} ${className}">
      <header class="ss-head">
        ${back ? `<button type="button" class="ss-back" data-step="${back}" aria-label="Back">${BACK}</button>` : ""}
        ${topCancel ? `<button type="button" class="ss-cancel ss-cancel-left" data-step="close">${escapeText(cancelTitle)}</button>` : ""}
        <h2 class="ss-title">${escapeText(title)}</h2>
        ${headRight}${back && cancelTitle ? `<button type="button" class="ss-cancel" data-step="close">${escapeText(cancelTitle)}</button>` : ""}
      </header>
      <div class="ss-body">${body}</div>
      <div class="ss-bar"${bar === "" ? " hidden" : ""}>${bar ?? `
        ${back || !cancelTitle || topCancel ? "" : `<button type="button" class="ss-bar-cancel" data-step="close">${escapeText(cancelTitle)}</button>`}
        ${continueTitle ? `<button type="button" class="ss-continue" data-step="${continueOn}"${canContinue ? "" : " disabled"}>${escapeText(continueTitle)}</button>` : ""}`}
      </div>
    </section>`;
}
