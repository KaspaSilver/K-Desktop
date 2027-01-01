// The 12 or 24 words as a Standard SeedQR for KasSigner (K 5.6 01fb2214 SeedQRView, owner 2026-12-15), from Settings >
// Account > View 12 or 24 Words once revealed. KasSigner loads it from its home screen's scan. Hidden again after a
// minute (a click shows it again). The passphrase is never in it. A Timed Vault's Recovery Phrase passes its own warning.
import { standardSeedQr } from "../engine/seedqr.js";
import { drawSeedQr } from "../engine/qr.js";
import { BIP39_ENGLISH } from "./bip39-english.js";
import "./seedqr-screen.css";

export const SEEDQR_TEXT = Object.freeze({
  title: "SeedQR for KasSigner",
  show: "Show SeedQR for KasSigner",
  lead: "Scan this with KasSigner's camera from its home screen, then confirm Load Seed.",
  warning: "This code is your 12 or 24 words. Anyone who scans it can take everything. Show it only to your KasSigner.",
  passphrase: "Your passphrase isn't in the code. Type it on KasSigner after it loads the seed.",
  again: "Click to show the SeedQR again",
  failed: "Couldn't make the SeedQR.",
});

const SHOWN_MS = 60_000;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.2 2.5h7.6l5.7 5.7v7.6l-5.7 5.7H8.2l-5.7-5.7V8.2z" fill="#ff3b30"/><path d="m9 9 6 6M15 9l-6 6" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>';
const KEY = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4" fill="none" stroke="#ff9500" stroke-width="2"/><path d="M12 12h9M18 12v3M21 12v2" stroke="#ff9500" stroke-width="2" stroke-linecap="round"/></svg>';
const EYE_SLASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 6.1A9.9 9.9 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.2 3.9M6.6 7.4A16.8 16.8 0 0 0 2.5 12S6 18 12 18a9.3 9.3 0 0 0 4.1-.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

/** Takes it off the screen: K locked or logged out, here or in another tab. */
export function closeSeedQrScreen() { closeOpen?.(); }
let closeOpen = null;

/** Opens the screen for `words` (an array or a space-separated string). */
export function openSeedQrScreen({ words, hasPassphrase = false, warning = SEEDQR_TEXT.warning }) {
  const list = Array.isArray(words) ? words : String(words || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const digits = standardSeedQr(list, BIP39_ENGLISH);
  closeSeedQrScreen();
  const T = SEEDQR_TEXT;
  const screen = document.createElement("div");
  screen.className = "chatting-address-screen seedqr-screen";
  screen.dataset.seedqrScreen = "";
  screen.setAttribute("role", "dialog");
  screen.setAttribute("aria-modal", "true");
  screen.setAttribute("aria-label", T.title);
  screen.innerHTML = `
    <div class="chatting-address-card">
      <header class="chatting-address-header">
        <span class="chatting-address-header-spacer" aria-hidden="true"></span>
        <span class="chatting-address-balance">${esc(T.title)}</span>
        <button class="chatting-address-back spending-visibility-done" type="button" data-seedqr-done>Done</button>
      </header>
      <div class="chatting-address-body seedqr-body">
        <p class="seedqr-lead">${esc(T.lead)}</p>
        <div class="chatting-address-qr-frame seedqr-frame" data-seedqr-frame>
          ${digits ? '<canvas width="512" height="512" data-seedqr-canvas></canvas>' : `<p class="seedqr-failed">${esc(T.failed)}</p>`}
          <button type="button" class="seedqr-again" data-seedqr-again hidden>${EYE_SLASH}<span>${esc(T.again)}</span></button>
        </div>
        <div class="seedqr-notes">
          <p class="seedqr-note">${STOP}<span>${esc(warning)}</span></p>
          ${hasPassphrase ? `<p class="seedqr-note">${KEY}<span>${esc(T.passphrase)}</span></p>` : ""}
        </div>
      </div>
    </div>`;
  document.body.append(screen);
  const canvas = screen.querySelector("[data-seedqr-canvas]");
  const again = screen.querySelector("[data-seedqr-again]");
  let timer = 0;
  const show = () => {
    if (!canvas) return;
    canvas.hidden = false;
    again.hidden = true;
    window.clearTimeout(timer);
    // shown for a minute at a time, as the words are for 20 seconds
    timer = window.setTimeout(() => {
      if (!screen.isConnected) return;
      canvas.hidden = true;
      again.hidden = false;
    }, SHOWN_MS);
  };
  if (canvas) drawSeedQr(canvas, digits).then(show).catch(() => { canvas.replaceWith(Object.assign(document.createElement("p"), { className: "seedqr-failed", textContent: T.failed })); });
  const close = () => {
    window.clearTimeout(timer);
    // the code is the words: nothing of it stays on the page
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    screen.remove();
    document.removeEventListener("keydown", onKey, true);
    if (closeOpen === close) closeOpen = null;
  };
  closeOpen = close;
  const onKey = (event) => { if (event.key === "Escape") { event.preventDefault(); close(); } };
  document.addEventListener("keydown", onKey, true);
  screen.addEventListener("click", (event) => {
    if (event.target.closest("[data-seedqr-done]")) close();
    else if (event.target.closest("[data-seedqr-again]")) show();
  });
  return close;
}
