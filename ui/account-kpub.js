// Settings > Account > Extended Public Key (K 5.6 f17b8a63 AccountKpubView, owner 2026-12-15): this account's kpub, to
// watch it in another wallet. Laid out as Cold Storage's Watch This Account: the QR on a white card, Copy kpub, what it
// shows. No kpub as text, as Cold Storage. Two pages when the account has both: the chatting chain and Manage Addresses'
// regular addresses (engine/wallet.js deriveAccountKpubs, each checked against the account's own addresses first).
// Behind the seed's gate (the password, when it protects the words).
import { cycleBarHtml } from "./cycle-button.js";
import { receiveNoteIcon } from "./kusdt-icons.js";
import "./account-kpub.css";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

export const ACCOUNT_KPUB_TEXT = Object.freeze({
  title: "Extended Public Key",
  none: "Couldn't make this account's extended public key.",
  copy: "Copy kpub",
  copied: "kpub copied to clipboard.",
  pages: Object.freeze({
    chatting: Object.freeze({ title: "Chatting Address", blurb: "The account other wallets open with your words. It holds your Chatting Address.", path: "m/44'/111111'/0'" }),
    addresses: Object.freeze({ title: "Other Addresses", blurb: "Your regular addresses in Manage Addresses.", path: "m/44'/111111'/1'" }),
  }),
  notes: Object.freeze([
    Object.freeze({ kind: "allowed", text: "Paste or scan it into another wallet to watch these addresses there. It can't spend." }),
    Object.freeze({ kind: "warning", text: "Whoever has it sees every address, balance and payment on it. Never share it with a private key of this account: the two together can spend everything." }),
    Object.freeze({ kind: "quantum", text: "Quantum-protected addresses aren't in it: a kpub would show the keys they hide." }),
  ]),
});

/** The pages to show, in order: the branches that have a kpub. */
export function accountKpubPages(kpubs) {
  return ["chatting", "addresses"].filter((id) => Boolean(kpubs?.[id]));
}

const EYE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" fill="currentColor"/><circle cx="12" cy="12" r="3" fill="#000"/></svg>';
const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>';
const SHIELD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7.5 3v5.5c0 4.5-3 8.2-7.5 9.5-4.5-1.3-7.5-5-7.5-9.5V6z" fill="currentColor"/></svg>';

/**
 * Opens the screen. `deps`: `unlock()` -> bool (the seed's gate), `derive()` -> `{ chatting, addresses }` kpubs or
 * nulls, `drawQr(canvas, text, options)`, `copyText(text)`, `showToast(text)`.
 */
export async function openAccountKpubScreen(deps) {
  if (!(await deps.unlock())) return;
  closeAccountKpubScreen();
  const T = ACCOUNT_KPUB_TEXT;
  const screen = document.createElement("div");
  screen.className = "chatting-address-screen account-kpub-screen";
  screen.dataset.accountKpubScreen = "";
  screen.setAttribute("role", "dialog");
  screen.setAttribute("aria-modal", "true");
  screen.setAttribute("aria-label", T.title);
  screen.innerHTML = `
    <div class="chatting-address-card">
      <header class="chatting-address-header">
        <button class="chatting-address-back spending-visibility-done" type="button" data-account-kpub-close>Close</button>
        <span class="chatting-address-balance account-kpub-title"><span class="account-kpub-title-icon" aria-hidden="true">${EYE_ICON}</span><span>${esc(T.title)}</span></span>
        <span class="chatting-address-header-spacer" aria-hidden="true"></span>
      </header>
      <div class="chatting-address-body account-kpub-body" data-account-kpub-body>
        <div class="account-kpub-loading"><span class="initial-sync-spinner" aria-hidden="true"></span></div>
      </div>
    </div>`;
  document.body.append(screen);
  const close = () => { screen.remove(); document.removeEventListener("keydown", onKey, true); if (closeOpen === close) closeOpen = null; };
  closeOpen = close;
  const onKey = (event) => { if (event.key === "Escape") { event.preventDefault(); close(); } };
  document.addEventListener("keydown", onKey, true);

  // the screen shows first; each key is a seed read and a few derivations
  await new Promise((resolve) => setTimeout(resolve, 30));
  let kpubs = { chatting: null, addresses: null };
  try { kpubs = await deps.derive(); } catch { kpubs = { chatting: null, addresses: null }; }
  if (!screen.isConnected) return;
  const pages = accountKpubPages(kpubs);
  let page = pages[0] || null;
  const body = screen.querySelector("[data-account-kpub-body]");

  const copy = async () => {
    const kpub = page ? kpubs[page] : null;
    if (!kpub) return;
    try { await deps.copyText(kpub); deps.showToast(T.copied); } catch { /* the toast says nothing was copied */ }
  };
  const paint = () => {
    if (!page) { body.innerHTML = `<p class="account-kpub-none">${esc(T.none)}</p>`; return; }
    const info = T.pages[page];
    const options = pages.map((id) => ({ id, title: T.pages[id].title }));
    body.innerHTML = `
      ${pages.length > 1 ? cycleBarHtml({ name: "account-kpub-page", options, value: page }) : `<p class="account-kpub-branch">${esc(info.title)}</p>`}
      <p class="account-kpub-blurb">${esc(info.blurb)}<br><span class="account-kpub-path">${esc(info.path)}</span></p>
      <button type="button" class="chatting-address-qr-frame account-kpub-qr" data-account-kpub-copy aria-label="${esc(T.copy)}"><canvas width="512" height="512" data-account-kpub-canvas></canvas></button>
      <button type="button" class="account-kpub-copy" data-account-kpub-copy>${COPY_ICON}<span>${esc(T.copy)}</span></button>
      <div class="receive-notes account-kpub-notes">
        ${T.notes.map((note) => `<span class="receive-note" data-kind="${note.kind === "quantum" ? "allowed" : note.kind}"><span class="receive-note-icon">${note.kind === "quantum" ? SHIELD_ICON : receiveNoteIcon(note.kind)}</span><span>${esc(note.text)}</span></span>`).join("")}
      </div>`;
    // "L" correction, as Cold Storage's kpub QR: a kpub is long, and a lower level scans better on screen
    const canvas = body.querySelector("[data-account-kpub-canvas]");
    Promise.resolve(deps.drawQr(canvas, kpubs[page], { dark: "#06110f", light: "#ffffff", errorCorrectionLevel: "L" })).catch(() => {});
  };
  paint();
  screen.addEventListener("click", (event) => {
    if (event.target.closest("[data-account-kpub-close]")) { close(); return; }
    if (event.target.closest("[data-account-kpub-copy]")) { void copy(); return; }
    const cycle = event.target.closest("button.cycle-button[data-cycle='account-kpub-page']");
    if (cycle && pages.includes(cycle.dataset.cycleNext)) { page = cycle.dataset.cycleNext; paint(); }
  });
}

/** Takes it off the screen: K locked or logged out, here or in another tab. */
export function closeAccountKpubScreen() { closeOpen?.(); }
var closeOpen = null;
