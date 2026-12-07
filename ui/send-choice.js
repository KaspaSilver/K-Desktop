// Wallet's Send asks what first (K cf8b57dd SendAssetChooser: "What are you sending?", Kaspa or a Kaspa Gift; kUSDT left
// with Trestly on 2026-12-07). The sheet of rows was ui/kusdt-screens.js's choice sheet.
import "./send-choice.css";
import kaspaLogoUrl from "./assets/kaspa-logo.png";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

/** The Kaspa logo as a round icon. */
export function kaspaCoinIconHtml(size = 40) {
  return `<span class="kaspa-coin-icon" style="--kaspa-coin:${Number(size) || 40}px" aria-hidden="true"><img src="${kaspaLogoUrl}" alt=""></span>`;
}

let host = null, settle = null;
function close(value) {
  if (host) host.hidden = true;
  const done = settle;
  settle = null;
  done?.(value);
}
function ensureHost() {
  if (host) return host;
  host = document.createElement("div");
  host.className = "modal-backdrop choice-sheet-backdrop";
  host.hidden = true;
  host.innerHTML = '<div class="contact-modal app-dialog choice-sheet" role="dialog" aria-modal="true" tabindex="-1" style="outline: none" data-choice-sheet-body></div>';
  document.body.appendChild(host);
  host.addEventListener("mousedown", (event) => { if (event.target === host) close(null); });
  host.addEventListener("click", (event) => {
    if (event.target.closest("[data-choice-sheet-cancel]")) { close(null); return; }
    const row = event.target.closest("[data-choice-sheet-pick]");
    if (row && !row.disabled) close(row.dataset.choiceSheetPick);
  });
  host.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(null); }
  });
  return host;
}

/** A sheet of rows: `{ title, question, rows: [{ id, iconHtml, title, subtitle, trailing, disabled }] }`. Resolves the
 *  picked row's id, or null. */
export function openChoiceSheet({ title, question = "", rows = [] }) {
  const sheet = ensureHost();
  const previous = settle;
  settle = null;
  previous?.(null);
  sheet.querySelector("[data-choice-sheet-body]").innerHTML = `
    <div class="modal-header"><div><h2>${esc(title)}</h2></div>
      <button class="modal-close" type="button" data-choice-sheet-cancel aria-label="Close">×</button></div>
    ${question ? `<p class="choice-sheet-question">${esc(question)}</p>` : ""}
    <div class="cold-action-rows">
      ${rows.map((row) => `
        <button type="button" class="cold-action-row choice-sheet-row" data-choice-sheet-pick="${esc(row.id)}"${row.disabled ? " disabled" : ""}>
          ${row.iconHtml ? `<span class="choice-sheet-icon">${row.iconHtml}</span>` : ""}
          <span class="cold-action-copy"><strong>${esc(row.title)}</strong>${row.subtitle ? `<small>${esc(row.subtitle)}</small>` : ""}</span>
          ${row.trailing ? `<span class="choice-sheet-trailing">${esc(row.trailing)}</span>` : ""}
          <span class="choice-sheet-chevron">${CHEVRON}</span>
        </button>`).join("")}
    </div>
    <div class="modal-actions"><button class="secondary-button choice-sheet-cancel" type="button" data-choice-sheet-cancel>Cancel</button></div>`;
  sheet.hidden = false;
  sheet.querySelector("[data-choice-sheet-body]").focus?.({ preventScroll: true });
  return new Promise((resolve) => { settle = resolve; });
}

/** Wallet's Send: Kaspa, or a Kaspa Gift when gifts are offered (`giftIconHtml` non-empty). `kaspaTotal`: its balance
 *  text, "--" while unknown. Resolves "kaspa", "gift" or null. */
export function chooseWalletSend({ kaspaTotal = "--", unit = "KAS", giftIconHtml = "" } = {}) {
  return openChoiceSheet({
    title: "Send",
    question: "What are you sending?",
    rows: [
      { id: "kaspa", iconHtml: kaspaCoinIconHtml(40), title: "Kaspa", subtitle: unit, trailing: kaspaTotal },
      ...(giftIconHtml ? [{ id: "gift", iconHtml: giftIconHtml, title: "Kaspa Gift", subtitle: "A QR code or link anyone can open. Yours again if they don't.", trailing: "" }] : []),
    ],
  });
}
