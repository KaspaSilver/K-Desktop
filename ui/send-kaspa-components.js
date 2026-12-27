// The pieces every Send Kaspa screen is built from, so they look and behave the same (iOS
// Views/Shared/SendKaspaComponents.swift, 4d0324f / afaad34 / e994235 / dae8a01 / 6333dd3): the
// 1:1 chat's Send KAS sheet, Send Kaspa (Chats > +, Donate, the Address Book, an address's Send,
// paying a payment request, and Compound UTXOs), KaPosts tips, and KasSigner's send.
//
//   From            - Chatting Address (the default) or Choose an Address, the chosen address and
//                     its balance; every send but KasSigner's and Compound UTXOs starts with it
//   recipient card  - "To": address or name, Paste and Scan QR beside the field, the lookup status
//                     and the address card; locked to one address for Compound UTXOs
//   amount entry    - the big centred amount, the KAS / currency switch (showing the converted
//                     value) and Max
//   info pills      - "Available: X KAS" (Compound UTXOs and KasSigner, which have no From)
//   fee controls    - UTXO Selection, then Network Fee (click it for a custom one), Normal / Fast / Priority
//   action button   - slide the knob to the right end to send ("Slide to Send" / "Slide to
//                     Consolidate"); a plain button for KasSigner's Build Unsigned Transaction
//   own addresses   - Choose an Address: every address of the account, each Used / Unused
//
// Every screen keeps its own logic (name lookup, fee estimates, coin control, compound, KasSigner
// signing, the sent confirmation); these only draw it and handle the gestures. Markup comes out
// as strings (so a screen that re-renders with innerHTML, like KasSigner's, uses the same
// function) and `mountSendPieces` drops them into a static screen's placeholders. Every value
// interpolated here is escaped.

import { otherNetworkReason } from "../engine/network.js";
import { SEND_OUTCOME_UNKNOWN_MESSAGE } from "../engine/transactions.js";

import { sanitizeAmountInput, groupedAmountText } from "../engine/amounts.js";
import { notFoundMessage } from "../engine/name-services.js";
import { isQuantumIndex, spendingIndexTitle } from "../engine/quantum.js";

export function escapeSendHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
const esc = escapeSendHtml;

// Only [a-z0-9-] survives in a data-attribute name built from a caller's prefix.
function attrName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
}

export const SEND_ICONS = {
  paste: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="2.5" width="8" height="4" rx="1.2"/><path d="M8 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H16"/></svg>',
  scan: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8V5.5A2.5 2.5 0 0 1 5.5 3H8M16 3h2.5A2.5 2.5 0 0 1 21 5.5V8M21 16v2.5a2.5 2.5 0 0 1-2.5 2.5H16M8 21H5.5A2.5 2.5 0 0 1 3 18.5V16"/><path d="M3 12h18"/></svg>',
  merge: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v6a4 4 0 0 0 4 4v6M16 4v6a4 4 0 0 1-4 4"/><path d="m9 17 3 3 3-3"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  checkCircle: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.25"/><path d="M8 12.4l2.6 2.6L16 9.6"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/></svg>',
  chevronDown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  chevronRight: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  // stacked coins (SF square.stack.3d.up.fill), for the UTXO Selection card
  coins: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3.5 7.2 12 11.4l8.5-4.2Z"/><path d="m3.5 11.6 8.5 4.2 8.5-4.2" fill="none"/><path d="m3.5 15.9 8.5 4.2 8.5-4.2" fill="none"/></svg>',
  arrows: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 20V5m0 0L3.5 8.5M7 5l3.5 3.5M17 4v15m0 0-3.5-3.5M17 19l3.5-3.5"/></svg>',
  slide: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 6 6-6 6M13 6l6 6-6 6"/></svg>',
  // person.text.rectangle(.fill), KaChat's contact card (KaPay 8118f09; was book.closed).
  book: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><circle cx="8.5" cy="9.9" r="2.2"/><path d="M5.1 16.4c.5-1.9 1.8-2.9 3.4-2.9s2.9 1 3.4 2.9"/><path d="M14.5 10h4M14.5 14h4"/></svg>',
  bookFill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" style="fill:currentColor;stroke:none" d="M4.5 4h15A2.5 2.5 0 0 1 22 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5v-11A2.5 2.5 0 0 1 4.5 4ZM10.8 9.9a2.3 2.3 0 1 0-4.6 0a2.3 2.3 0 1 0 4.6 0ZM4.9 16.6h7.2c-.5-2.1-1.9-3.3-3.6-3.3s-3.1 1.2-3.6 3.3ZM14.4 9.1h4.2a.9.9 0 0 1 0 1.8h-4.2a.9.9 0 0 1 0-1.8ZM14.4 13.1h4.2a.9.9 0 0 1 0 1.8h-4.2a.9.9 0 0 1 0-1.8Z"/></svg>',
  // lock.fill, on a chooser row that can't be picked (K 09c9e601)
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>',
};

// Contacts on every recipient card (iOS 00767a4 SendRecipientCard): a button beside Scan QR that
// picks a saved address - always there, even with no contacts yet, when the picker says so (KaPay
// 8118f09) - and the saved name under the address card. The host app supplies the book:
// { hasEntries() -> bool, nameFor(address) -> string|null }; only nameFor is read now.
let addressBookHooks = null;
export function configureSendAddressBook(hooks) {
  addressBookHooks = hooks && typeof hooks === "object" ? hooks : null;
}
function addressBookNameFor(address) {
  const trimmed = String(address || "").trim();
  if (!trimmed) return null;
  try { return addressBookHooks?.nameFor?.(trimmed) || null; } catch { return null; }
}
function savedNameInnerHtml(name) {
  return name ? `${SEND_ICONS.bookFill}<span>${esc(name)}</span>` : "";
}

/** Re-reads Contacts for a mounted card: the saved name for `address` (the resolved address, else
 *  what is typed). The button always shows (KaPay 8118f09). */
export function refreshRecipientAddressBook(root, prefix, address) {
  if (!root) return;
  const p = attrName(prefix);
  const line = root.querySelector(`[data-${p}-saved-name]`);
  if (line) {
    const name = addressBookNameFor(address);
    line.innerHTML = savedNameInnerHtml(name);
    line.hidden = !name;
  }
}

/** "kaspa:qyp4abcdef...123456" - the iOS shortAddress (14 + 6). */
export function shortSendAddress(address) {
  const text = String(address || "");
  return text.length > 24 ? `${text.slice(0, 14)}...${text.slice(-6)}` : text;
}

/** Sompi as plain KAS: up to 8 decimals, trailing zeros dropped (iOS formatKas). */
export function formatSompiPlain(sompi) {
  let value;
  try { value = BigInt(sompi ?? 0); } catch { value = BigInt(Math.round(Number(sompi) || 0)); }
  const negative = value < 0n;
  if (negative) value = -value;
  const whole = value / 100000000n;
  const fraction = (value % 100000000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** Sompi as KAS with all 8 decimals ("1.50000000", iOS String(format: "%.8f")). */
export function fixedKas8(sompi) {
  let value;
  try { value = BigInt(sompi ?? 0); } catch { value = BigInt(Math.round(Number(sompi) || 0)); }
  const negative = value < 0n;
  if (negative) value = -value;
  return `${negative ? "-" : ""}${value / 100000000n}.${(value % 100000000n).toString().padStart(8, "0")}`;
}

// --- Recipient ----------------------------------------------------------------------------------

/** The one not-found message every address field shows (K NameServicesClient.notFoundMessage):
 *  "No username found", or ".kachat names aren't live on this network yet" where its registry
 *  isn't, or "Couldn't look up ..." when the registry couldn't be asked. `results` are the
 *  lookup's answers when the caller has them. */
export function nameNotFoundText(typed, results = []) {
  return notFoundMessage(String(typed || ""), results);
}

/** The line under the recipient saying what the input resolved to (iOS SendRecipientCard
 *  statusLine). Empty while nothing is typed. `cardShown`: the screen draws the resolved address's
 *  card (name and address) above this line, so a resolved name says nothing more here - "Resolved:
 *  name" under the card said the name twice (K 01f71184, release audit). */
export function recipientStatusHtml({ input = "", resolving = false, error = null, resolvedAddress = null, resolvedName = null, valid = false, cardShown = false } = {}) {
  const trimmed = String(input || "").trim();
  if (!trimmed) return "";
  if (resolving) return '<p class="sk-status muted"><span class="sk-spinner" aria-hidden="true"></span>Looking up username...</p>';
  if (error) return `<p class="sk-status bad">✕ ${esc(error)}</p>`;
  if (resolvedAddress && cardShown) return "";
  if (resolvedAddress) {
    return `<p class="sk-status good">✓ Resolved: ${esc(resolvedName || "")}</p>
      <p class="sk-status mono">${esc(resolvedAddress)}</p>`;
  }
  if (valid) return '<p class="sk-status good">✓ Valid address</p>';
  // The other network's address is the same key on another chain (IOS-003): say which.
  const reason = otherNetworkReason(trimmed);
  return `<p class="sk-status bad">✕ ${esc(reason || "Invalid address format")}</p>`;
}

/**
 * Who the Kaspa goes to. Data attributes, with P = prefix: P-recipient (the input), P-paste,
 * P-scan (no tick in the field: the status line says it, as iOS), P-resolution (the address card's host, inside
 * P-resolution-wrap),
 * P-status (the status line), P-locked / P-locked-address / P-locked-note (Compound UTXOs) and
 * P-recipient-row (the editable row, hidden while locked), P-address-book (the Contacts
 * button) and P-saved-name (the saved name under the card, for `savedNameAddress` or the value).
 */
export function recipientCardHtml({
  prefix, value = "", lockedAddress = null, placeholder = "kaspa:qr... or username",
  statusHtml = "", cardHtml = "", valid = false, label = "To", savedNameAddress = null,
} = {}) {
  const p = attrName(prefix);
  const locked = Boolean(lockedAddress);
  const savedName = addressBookNameFor(savedNameAddress ?? value);
  return `
    <div class="sk-card sk-recipient" data-${p}-recipient-card>
      <span class="sk-card-label">${esc(label)}</span>
      <div class="sk-recipient-locked" data-${p}-locked ${locked ? "" : "hidden"}>
        ${SEND_ICONS.merge}<code data-${p}-locked-address>${esc(lockedAddress || "")}</code>
      </div>
      <p class="sk-caption sk-recipient-locked-note" data-${p}-locked-note ${locked ? "" : "hidden"}>Consolidating This Address</p>
      <div class="sk-recipient-row" data-${p}-recipient-row ${locked ? "hidden" : ""}>
        <span class="sk-recipient-field">
          <input class="sk-recipient-input" type="text" data-${p}-recipient placeholder="${esc(placeholder)}"
            autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Recipient address or name" value="${esc(value)}" />
        </span>
        <!-- Paste, Scan QR and Contacts as labelled pills under the field, one row (KaPay 05db583 / 8118f09). -->
        <span class="sk-recipient-pills">
          <button type="button" class="sk-recipient-pill" data-${p}-paste>${SEND_ICONS.paste}<span>Paste</span></button>
          <button type="button" class="sk-recipient-pill" data-${p}-scan>${SEND_ICONS.scan}<span>Scan QR</span></button>
          <button type="button" class="sk-recipient-pill" data-${p}-address-book>${SEND_ICONS.book}<span>Contacts</span></button>
        </span>
      </div>
      <div class="sk-recipient-resolution" data-${p}-resolution-wrap ${locked ? "hidden" : ""}><div data-${p}-resolution>${cardHtml}</div></div>
      <p class="sk-saved-name" data-${p}-saved-name ${!locked && savedName ? "" : "hidden"}>${savedNameInnerHtml(locked ? null : savedName)}</p>
      <div class="sk-recipient-status" data-${p}-status role="status" aria-live="polite" ${locked ? "hidden" : ""}>${statusHtml}</div>
    </div>`;
}

/** Locks (Compound UTXOs) or unlocks a mounted recipient card in place. */
export function setRecipientLocked(root, prefix, lockedAddress) {
  if (!root) return;
  const p = attrName(prefix);
  const locked = Boolean(lockedAddress);
  const q = (name) => root.querySelector(`[data-${p}-${name}]`);
  const show = (el, on) => { if (el) el.hidden = !on; };
  show(q("locked"), locked);
  show(q("locked-note"), locked);
  show(q("recipient-row"), !locked);
  show(q("resolution-wrap"), !locked);
  show(q("status"), !locked);
  if (locked) show(q("saved-name"), false);
  const code = q("locked-address");
  if (code) code.textContent = lockedAddress || "";
  const input = q("recipient");
  if (input) input.readOnly = locked;
}

// --- Amount -------------------------------------------------------------------------------------

/**
 * The big centred amount and its unit, with the KAS / currency switch and Max under it.
 * Attribute names default to P-amount (input), P-unit-code (the unit after the number),
 * P-unit (the switch), P-conversion (the text inside the switch) and P-max; `attrs` renames any.
 */
export function amountEntryHtml({
  prefix, value = "", unitText = "KAS", conversionText = "", showToggle = false,
  maxDisabled = false, maxBusy = false, ariaLabel = "Amount", attrs = {},
} = {}) {
  const p = attrName(prefix);
  const a = {
    input: attrName(attrs.input || `${p}-amount`),
    unit: attrName(attrs.unit || `${p}-unit-code`),
    toggle: attrName(attrs.toggle || `${p}-unit`),
    conversion: attrName(attrs.conversion || `${p}-conversion`),
    max: attrName(attrs.max || `${p}-max`),
  };
  // The field gets the plain value: grouped-amount.js shows it in this device's style when it
  // wraps the input (a "2,500" written here would read back as 2.5 where "," is the point).
  const shown = groupedAmountText(value);
  const size = amountFontSize(shown);
  return `
    <div class="sk-amount" data-${p}-amount-entry>
      <label class="sk-amount-entry">
        <input class="sk-amount-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0"
          data-${a.input} aria-label="${esc(ariaLabel)}" value="${esc(value)}"
          style="font-size:${size}px;width:${Math.max(1, shown.length || 1) + 0.6}ch" />
        <span class="sk-amount-unit" data-${a.unit} style="font-size:${Math.round(size * 0.55)}px">${esc(unitText)}</span>
      </label>
      <div class="sk-amount-actions">
        <button type="button" class="sk-chip" data-${a.toggle} aria-label="Switch between Kaspa and your currency" ${showToggle ? "" : "hidden"}>
          ${SEND_ICONS.arrows}<span data-${a.conversion}>${esc(conversionText)}</span>
        </button>
        <button type="button" class="sk-chip sk-chip-max" data-${a.max} ${maxDisabled || maxBusy ? "disabled" : ""}>${maxBusy ? '<span class="sk-spinner" aria-hidden="true"></span>' : "Max"}</button>
      </div>
    </div>`;
}

/** Big when short, smaller as it grows (iOS: 52 / 40 / 30 pt). */
export function amountFontSize(text) {
  const length = String(text || "").length;
  return length <= 7 ? 52 : (length <= 10 ? 40 : 30);
}

/** Re-sizes a mounted amount entry to what's typed (runs on every keystroke), commas included. */
export function layoutAmountEntry(input, unitEl) {
  if (!input) return;
  const display = groupedAmountText(String(input.value || ""));
  const size = amountFontSize(display);
  input.style.fontSize = `${size}px`;
  input.style.width = `${Math.max(1, display.length || 1) + 0.6}ch`;
  if (unitEl) unitEl.style.fontSize = `${Math.round(size * 0.55)}px`;
}

/** Digits and one decimal point, at most `maxDecimals` after it: "," and the Arabic decimal
 *  separator read as ".", Arabic-Indic / Persian digits as ASCII (iOS KaspaUnit.sanitizeAmountInput,
 *  the default for every amount entry, IOS-010). */
export function sanitizeAmountText(value, maxDecimals = 8) {
  return sanitizeAmountInput(value, maxDecimals);
}

// --- Pills --------------------------------------------------------------------------------------

/** The inside of an Available pill: "Available: X KAS", plus "· Address #N ⌄" when the source
 *  can be picked (or just "· Address #N" when it is shown but fixed). */
export function availablePillInnerHtml({ text, sourceLabel = null, chooser = false } = {}) {
  return `<span class="sk-pill-value" data-sk-pill-value>${esc(text)}</span>${sourceLabel
    ? `<span class="sk-pill-sep" aria-hidden="true">·</span><span class="sk-pill-source">${esc(sourceLabel)}</span>`
    : ""}${chooser ? `<span class="sk-pill-chevron" aria-hidden="true">${SEND_ICONS.chevronDown}</span>` : ""}`;
}

/** One glass capsule of context. A `button` when it opens something. */
export function infoPillHtml({ attr = "", innerHtml = "", button = false, disabled = false, title = "" } = {}) {
  const a = attr ? `data-${attrName(attr)}` : "";
  return button
    ? `<button type="button" class="sk-pill sk-pill-button" ${a} ${disabled ? "disabled" : ""} ${title ? `title="${esc(title)}" aria-label="${esc(title)}"` : ""}>${innerHtml}</button>`
    : `<span class="sk-pill" ${a}>${innerHtml}</span>`;
}

// --- Fee and coin control -----------------------------------------------------------------------

export const SEND_FEE_TIERS = [
  { id: "normal", label: "Normal" },
  { id: "fast", label: "Fast" },
  { id: "priority", label: "Priority" },
];

// Whether the network is busy enough for the fee speeds to matter (K f4e704f4 NetworkCongestion, owner 2026-12-25), by the
// usernames' own rule (engine/kachat-names/actions.js isBusyEstimate). Unknown is not busy.
const CONGESTION_ASK_MS = 20_000, CONGESTION_AGAIN_MS = 21_000, CONGESTION_SECOND_LOOK_MS = 2_000;
export function createNetworkCongestion({ read, secondLookMs = CONGESTION_SECOND_LOOK_MS, now = () => Date.now() } = {}) {
  let isBusy = false, readAt = -Infinity;
  let look = null;
  const busyNow = async () => { try { return (await read())?.isBusy ?? null; } catch { return null; } };
  return {
    get isBusy() { return isBusy; },
    /** Asks a node, at most every 20 seconds. Busy only when a second look, 2 seconds on, says so too: a node's estimate
     *  jumps for a second at a time on a quiet network. */
    refresh() {
      // one look for whoever asks meanwhile: a second screen got "quiet" while the first was between its two reads
      look ??= readNow().finally(() => { look = null; });
      return look;
    },
  };
  async function readNow() {
    if (now() - readAt <= CONGESTION_ASK_MS) return isBusy;
    readAt = now();
    let busy = await busyNow();
    if (busy == null) { readAt = -Infinity; return isBusy; }
    if (busy && !isBusy) {
      await new Promise((resolve) => setTimeout(resolve, secondLookMs));
      busy = (await busyNow()) ?? false;
    }
    isBusy = busy;
    return isBusy;
  }
}
let congestion = createNetworkCongestion({ read: async () => null });
let congestionTimer = 0;
// Sections opened since their screen did: once open they stay open, so nothing moves under a finger.
const openFeeSections = new Set();
const shortFeeSections = () => (typeof document === "undefined" ? [] : [...document.querySelectorAll("[data-sk-fee-section].is-short")]);
function openFeeSection(section) {
  openFeeSections.add(section.getAttribute("data-sk-fee-section"));
  section.classList.remove("is-short");
}
async function watchCongestion() {
  window.clearTimeout(congestionTimer);
  congestionTimer = 0;
  const onScreen = () => shortFeeSections().filter((section) => section.offsetParent !== null);
  if (!onScreen().length || document.hidden) return; // hidden: asked again on the way back
  if (await congestion.refresh()) shortFeeSections().forEach(openFeeSection);
  else if (!congestionTimer && onScreen().length) congestionTimer = window.setTimeout(watchCongestion, CONGESTION_AGAIN_MS);
}
/** `read()`: the node's fee picture, `{ isBusy }`, or null. Once, at start. */
export function configureNetworkCongestion({ read }) {
  congestion = createNetworkCongestion({ read });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void watchCongestion(); });
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-sk-fee-advanced]");
    const section = button?.closest("[data-sk-fee-section]");
    if (!section) return;
    event.preventDefault();
    openFeeSection(section);
    section.querySelector(".sk-fee-tiers button")?.focus({ preventScroll: true });
  }, true);
}
/** A screen with a one-line fee opened: back to the one line on a quiet network. */
export function resetFeeSection(prefix) {
  openFeeSections.delete(attrName(prefix));
  if (typeof document === "undefined") return;
  document.querySelectorAll(`[data-sk-fee-section="${attrName(prefix)}"]`).forEach((section) => section.classList.toggle("is-short", !congestion.isBusy));
}
/** All of it, whatever the network says: a screen picked a speed by itself. */
export function openFeeSectionFor(prefix) {
  document.querySelectorAll(`[data-sk-fee-section="${attrName(prefix)}"]`).forEach(openFeeSection);
}
/** The section's own attributes as it's drawn: one line, or all of it. */
function feeSectionAttrs(prefix, isPlain) {
  const p = attrName(prefix);
  const isShort = isPlain && !congestion.isBusy && !openFeeSections.has(p);
  if (!isShort) openFeeSections.add(p);
  if (typeof window !== "undefined") window.setTimeout(watchCongestion, 0); // once it's on the page
  return { p, isShort };
}
const ADVANCED_BUTTON = '<button type="button" class="sk-fee-advanced" data-sk-fee-advanced>Advanced</button>';

/** The fee speeds alone, for a Review that already shows its fee (multisig): there from the start on a busy network, behind
 *  Advanced on a quiet one (K SendFeeSpeeds). */
export function feeSpeedsHtml({ prefix, tier = "normal", tiersHtml = null }) {
  const { p, isShort } = feeSectionAttrs(prefix, tier === "normal");
  return `<div class="sk-fee-speeds${isShort ? " is-short" : ""}" data-sk-fee-section="${p}">
    <div class="sk-fee-short">${ADVANCED_BUTTON}</div>
    ${tiersHtml ? `<div class="sk-fee-tiers">${tiersHtml}</div>` : feeTiersHtml(p, tier)}</div>`;
}
const feeTiersHtml = (p, tier) => `<div class="settings-segmented full sk-fee-tiers" role="group" aria-label="Network fee speed">
        ${SEND_FEE_TIERS.map((t) => `<button type="button" class="settings-segmented-option${tier === t.id ? " active" : ""}" data-${p}-fee="${t.id}" aria-pressed="${tier === t.id ? "true" : "false"}">${esc(t.label)}</button>`).join("")}
      </div>`;

/**
 * UTXO Selection (coin control) in its own card above, so people notice they can pick the coins a
 * send spends (K b0f0a4e6), then Network Fee (click the amount to type a custom one) and the fee
 * speed. Attributes: P-fee="tier" (the speed buttons), P-fee-edit (the fee amount button, its text in
 * P-fee-summary), P-fee-editor / P-fee-custom / P-fee-commit (the custom fee field),
 * P-fee-estimating, P-coin-toggle (the UTXO Selection card, its value in P-coin-summary) and
 * P-coin-list (an inline UTXO list under it, when `coinList` is set). `editPill`: the fee shows with
 * an Edit capsule, for a review whose Edit opens the fee editor (KaPay 05db583 onEditFee).
 * `short`: on a quiet network one line, the fee and Advanced, which opens the rest; busy, with a speed or a fee of one's own
 * picked, all of it from the start (K f4e704f4). Its screen calls resetFeeSection when it opens.
 */
export function feeControlsHtml({
  prefix, feeText = null, estimating = false, editing = false, customValue = "", tier = "normal",
  showCoinControl = true, coinSummary = "Automatic", coinList = false, coinListHtml = "", editPill = false, short = false,
} = {}) {
  const p = attrName(prefix);
  const isShort = short && feeSectionAttrs(prefix, tier === "normal" && !editing).isShort;
  const showButton = !editing && !estimating;
  const utxoCard = showCoinControl ? `
      <button type="button" class="sk-card sk-utxo-card" data-${p}-coin-toggle aria-expanded="false">
        <span class="sk-utxo-icon" aria-hidden="true">${SEND_ICONS.coins}</span>
        <span class="sk-utxo-copy"><span class="sk-utxo-title">UTXO Selection</span><span class="sk-utxo-caption">Choose which coins this send spends.</span></span>
        <span class="sk-coin-summary" data-${p}-coin-summary>${esc(coinSummary)}</span>
        <span class="sk-coin-chevron" aria-hidden="true">${coinList ? SEND_ICONS.chevronDown : SEND_ICONS.chevronRight}</span>
      </button>
      ${coinList ? `<div class="manage-send-coin-list sk-coin-list" data-${p}-coin-list hidden>${coinListHtml}</div>` : ""}` : "";
  return `
    <div class="sk-fee-stack${isShort ? " is-short" : ""}"${short ? ` data-sk-fee-section="${p}"` : ""}>${utxoCard}
    ${short ? `<div class="sk-card sk-fee-short"><div class="sk-fee-row">
      <span class="sk-fee-title">Network Fee</span>
      <span class="sk-fee-value">
        <span class="sk-fee-estimating" data-${p}-fee-estimating ${estimating ? "" : "hidden"} aria-label="Estimating fee"><span class="sk-spinner" aria-hidden="true"></span></span>
        <span class="sk-fee-plain" data-${p}-fee-summary ${estimating ? "hidden" : ""}>${esc(feeText ?? "--")}</span>
        ${ADVANCED_BUTTON}
      </span>
    </div></div>` : ""}
    <div class="sk-card sk-fee${editPill ? " ss-fee-edit" : ""}" data-${p}-fee-card>
      <div class="sk-fee-row">
        <span class="sk-fee-title">Network Fee</span>
        <span class="sk-fee-value">
          <span class="sk-fee-editor" data-${p}-fee-editor ${editing ? "" : "hidden"}>
            <input class="sk-fee-input" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00"
              data-${p}-fee-custom aria-label="Custom network fee" value="${esc(customValue)}" />
            <button type="button" class="sk-icon-button sk-fee-commit" data-${p}-fee-commit aria-label="Use this fee" title="Use this fee">${SEND_ICONS.checkCircle}</button>
          </span>
          <span class="sk-fee-estimating" data-${p}-fee-estimating ${estimating && !editing ? "" : "hidden"} aria-label="Estimating fee"><span class="sk-spinner" aria-hidden="true"></span></span>
          <button type="button" class="sk-fee-text" data-${p}-fee-edit ${showButton ? "" : "hidden"} title="Set a custom fee">
            <span data-${p}-fee-summary>${esc(feeText ?? "--")}</span>${SEND_ICONS.pencil}${editPill ? `<span class="sk-fee-edit-pill">${SEND_ICONS.pencil}Edit</span>` : ""}
          </button>
        </span>
      </div>
      ${feeTiersHtml(p, tier)}
      <p class="sk-caption">If the network is busy, Fast or Priority pays a higher fee to help this confirm sooner. ${editPill ? "Edit sets a fee of your own." : "Click the fee amount to set a custom fee."}</p>
    </div></div>`;
}

/** "Automatic" or "3 UTXOs selected", for the UTXO Selection card (iOS coinControlSummary). */
export function coinControlSummaryText(count) {
  const n = Number(count) || 0;
  return n ? `${n} UTXO${n === 1 ? "" : "s"} selected` : "Automatic";
}

/** DOM handle over a mounted fee card, for screens that update in place instead of re-rendering. */
export function feeControls(root, prefix) {
  const p = attrName(prefix);
  const q = (name) => root?.querySelector(`[data-${p}-${name}]`);
  const all = (name) => [...(root?.querySelectorAll(`[data-${p}-${name}]`) || [])];
  const showAll = () => { const section = root?.querySelector(`[data-sk-fee-section="${p}"].is-short`); if (section) openFeeSection(section); };
  let editing = false;
  let estimating = false;
  function paint() {
    const editor = q("fee-editor");
    const button = q("fee-edit");
    if (editor) editor.hidden = !editing;
    for (const spinner of all("fee-estimating")) spinner.hidden = editing || !estimating;
    for (const text of all("fee-summary")) if (text.classList.contains("sk-fee-plain")) text.hidden = estimating;
    if (button) button.hidden = editing || estimating;
  }
  return {
    setTier(tier) {
      if (tier !== "normal") showAll();
      root?.querySelectorAll(`[data-${p}-fee]`).forEach((b) => {
        const on = b.getAttribute(`data-${p}-fee`) === tier;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    },
    setText(text) { for (const el of all("fee-summary")) el.textContent = text ?? "--"; },
    setEstimating(on) { estimating = Boolean(on); paint(); },
    setEditing(on, value = null) {
      editing = Boolean(on);
      if (editing) showAll();
      const input = q("fee-custom");
      if (input && value != null) input.value = value;
      paint();
      if (editing && input) { input.focus(); input.select?.(); }
    },
    get editing() { return editing; },
    setCoinSummary(text) { const el = q("coin-summary"); if (el) el.textContent = text; },
  };
}

// --- Send button --------------------------------------------------------------------------------

// --- Mounting into a static screen --------------------------------------------------------------

/** Replaces each `[data-sk-mount="name"]` placeholder inside `root` with `html[name]`. */
export function mountSendPieces(root, html = {}) {
  if (!root) return;
  root.querySelectorAll("[data-sk-mount]").forEach((slot) => {
    const name = slot.getAttribute("data-sk-mount");
    if (!(name in html)) return;
    const holder = document.createElement("div");
    holder.innerHTML = String(html[name] || "").trim();
    slot.replaceWith(...holder.childNodes);
  });
}

// --- From (which of your addresses a send comes out of) ------------------------------------------
// iOS 6333dd3 SendFromSection / OwnAddressPicker / SelectablePill: every send starts with From -
// Chatting Address (the default) or Choose an Address (any address of the account, chatting first,
// each Used / Unused, with its balance) - so it is always plain which address the Kaspa leaves.
// Request Payment's Fresh Address / Choose an Address uses the same pills and picker.

/** A pill to pick one of a few choices, like the amount's currency switch: the chosen one filled
 *  in (iOS SelectablePill). `attr` names its data attribute, `value` is what it carries. */
export function selectablePillHtml({ attr, value = "", title, selected = false } = {}) {
  return `<button type="button" class="sk-select-pill${selected ? " selected" : ""}" data-${attrName(attr)}="${esc(value)}" aria-pressed="${selected ? "true" : "false"}">${esc(title)}</button>`;
}

/** Fills in the pill of `attr` whose value is `value` (null fills none). */
export function setSelectedPill(root, attr, value) {
  root?.querySelectorAll(`[data-${attrName(attr)}]`).forEach((pill) => {
    const on = value != null && pill.getAttribute(`data-${attrName(attr)}`) === String(value);
    pill.classList.toggle("selected", on);
    pill.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

/** The From section (iOS SendFromSection): "FROM", the Chatting Address / Choose an Address pills,
 *  and the chosen address with its balance. Wired by `sendFromControls`. */
export function sendFromSectionHtml({ prefix }) {
  const p = attrName(prefix);
  return `
    <div class="sk-from" data-${p}-from>
      <span class="sk-from-label">From</span>
      <div class="sk-select-pills">
        ${selectablePillHtml({ attr: `${p}-from-choice`, value: "chatting", title: "Chatting Address", selected: true })}
        ${selectablePillHtml({ attr: `${p}-from-choice`, value: "choose", title: "Choose an Address" })}
      </div>
      <div class="sk-from-card">
        <span class="sk-from-copy">
          <span class="sk-from-title" data-${p}-from-title>Chatting Address</span>
          <code class="sk-from-address" data-${p}-from-address></code>
        </span>
        <span class="sk-from-balance" data-${p}-from-balance><span class="sk-spinner" aria-hidden="true"></span></span>
      </div>
    </div>`;
}

/**
 * Wires a From section. `onChatting()` runs for the Chatting Address pill, `onChoose()` for Choose
 * an Address. `render({ chatting, title, address,
 * balanceText })` shows the source (balanceText null = still loading); `setDisabled` locks the
 * pills while a send is on its way.
 */
export function sendFromControls(root, prefix, { onChatting, onChoose } = {}) {
  const p = attrName(prefix);
  const section = root?.querySelector(`[data-${p}-from]`);
  let disabled = false;
  section?.addEventListener("click", (event) => {
    const pill = event.target.closest(`[data-${p}-from-choice]`);
    if (!pill || disabled) return;
    if (pill.getAttribute(`data-${p}-from-choice`) === "chatting") onChatting?.();
    else onChoose?.();
  });
  return {
    render({ chatting = true, title = "Chatting Address", address = "", balanceText = null } = {}) {
      if (!section) return;
      setSelectedPill(section, `${p}-from-choice`, chatting ? "chatting" : "choose");
      const titleEl = section.querySelector(`[data-${p}-from-title]`);
      if (titleEl) titleEl.textContent = title;
      const addressEl = section.querySelector(`[data-${p}-from-address]`);
      if (addressEl) { addressEl.textContent = shortSendAddress(address); addressEl.title = address || ""; }
      const balanceEl = section.querySelector(`[data-${p}-from-balance]`);
      if (balanceEl) {
        balanceEl.innerHTML = balanceText == null ? '<span class="sk-spinner" aria-hidden="true"></span>' : esc(balanceText);
      }
    },
    setDisabled(value) {
      disabled = Boolean(value);
      section?.querySelectorAll(`[data-${p}-from-choice]`).forEach((pill) => { pill.disabled = disabled; });
    },
    /** Opened from one address's own page (its history's Send): that address only, so the pills
     *  are not offered (iOS 7a8102b SendFromSection isLocked). */
    setLocked(value) {
      const pills = section?.querySelector(".sk-select-pills");
      if (pills) pills.hidden = Boolean(value);
    },
  };
}

/** The Used / Unused / Checking tag (iOS OwnAddressPicker.usedTag): "Checking" until a lookup has
 *  answered, never a possibly-wrong "Unused". */
export function usedTagHtml(used) {
  if (used === true) return '<span class="sk-used-tag used">Used</span>';
  if (used === false) return '<span class="sk-used-tag unused">Unused</span>';
  return '<span class="sk-used-tag checking">Checking</span>';
}

/** A quantum row's tag on Choose an Address (K 01f71184 OwnAddressList, release audit: the quantum
 *  #0 showed beside the regular #0 with nothing to tell them apart), as Manage Addresses' cards say
 *  it: "Quantum Protected" (green) until a spend from this device put its key on chain, then "Not
 *  Quantum Protected", orange while it holds Kaspa. A regular address gets none. */
export function ownAddressQuantumTagHtml({ quantum, spent = false, funded = false } = {}) {
  if (!quantum) return "";
  const tone = !spent ? "safe" : funded ? "warn" : "plain";
  return `<span class="quantum-tag ${tone}">${!spent ? "Quantum Protected" : "Not Quantum Protected"}</span>`;
}

/** Choose an Address' spending rows: regular ones by number, then the quantum ones by number (K
 *  01f71184; the quantum chain's numbers start at QUANTUM_INDEX_BASE, so they also sort last). */
export function ownAddressSpendingOrder(entries) {
  return [...(entries || [])].sort((a, b) => {
    const aq = isQuantumIndex(a.index) ? 1 : 0;
    const bq = isQuantumIndex(b.index) ? 1 : 0;
    return aq !== bq ? aq - bq : a.index - b.index;
  });
}

/** A send locked to one address but acted on by its index (audit 2026-11-28 L7): refused when that
 *  index's address isn't the one shown (an account switched under it). */
export const LOCKED_SOURCE_NOT_IN_ACCOUNT = "This address isn't part of the account you're signed in to.";
/** True when the send must refuse: an expected address was given and the index's derived address
 *  (null when it can't be derived) isn't it. Pure. */
export function lockedSourceMismatch({ expectedAddress = null, derivedAddress = null } = {}) {
  if (!expectedAddress) return false;
  return String(derivedAddress || "").toLowerCase() !== String(expectedAddress).toLowerCase();
}

/** Why an address in a chooser can't be picked (K 09c9e601 BlockedAddressNote): full strength,
 *  with a warning sign, under the dimmed address. */
export function blockedAddressNoteHtml(text) {
  return `<span class="sk-blocked-note" role="note"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19Z"/><path d="M12 10v4.5M12 17.2v.1"/></svg><span>${esc(text)}</span></span>`;
}
/** Where quantum ones can't be used, one holding Kaspa is still listed with this (K 09c9e601). */
export const QUANTUM_NOT_USABLE_HERE = "A quantum-protected address can't be used here.";

/**
 * Choose an Address' rows from `loaded` ({ chatting: { address, balanceSompi }, spending: [{ index,
 * address, label, balanceSompi, hidden }] }): the chatting address, then every spending address not
 * hidden and every hidden one holding Kaspa, regular ones by number, then the quantum ones. With
 * `excludeQuantum` a quantum one is listed only while it holds Kaspa, and then `blocked` (K 09c9e601
 * OwnAddressList: every address with a balance shows, owner 2026-11-28). Pure.
 */
export function ownAddressListRows(loaded, { excludeQuantum = false, quantumSpent = null } = {}) {
  const funded = (e) => { try { return BigInt(e?.balanceSompi || 0) > 0n; } catch { return false; } };
  const chatting = loaded?.chatting?.address ? [{
    key: "chatting", title: "Chatting Address", address: loaded.chatting.address,
    balanceSompi: loaded.chatting.balanceSompi ?? null, source: { kind: "chatting", address: loaded.chatting.address }, blocked: false,
  }] : [];
  const spendingShown = (loaded?.spending || [])
    .filter((e) => !e.hidden || funded(e))
    .filter((e) => !excludeQuantum || !isQuantumIndex(e.index) || funded(e));
  const spending = ownAddressSpendingOrder(spendingShown).map((e) => {
    const quantum = isQuantumIndex(e.index);
    let spent = false;
    if (quantum) { try { spent = Boolean(quantumSpent?.(e.address)); } catch { spent = false; } }
    return {
      key: `spending-${e.index}`, title: e.label || spendingIndexTitle(e.index), address: e.address,
      balanceSompi: e.balanceSompi ?? null, source: { kind: "spending", index: e.index, address: e.address, label: e.label || spendingIndexTitle(e.index) },
      quantum, spent,
      quantumTag: ownAddressQuantumTagHtml({ quantum, spent, funded: funded(e) }),
      blocked: excludeQuantum && quantum,
    };
  });
  return { chatting, spending };
}

/**
 * The address list itself (iOS OwnAddressList), in `list`: on a screen (a send's "Where are you
 * sending from?", Request Payment's "Where do you want to be paid?"). Your addresses: the chatting
 * address, then the spending addresses (the ones Manage Addresses shows, plus hidden ones holding
 * Kaspa, in number order), each with its name, balance and whether it was ever used - a balance
 * means used, else `cachedUsed(address)` (true / false / null), else `probeUsed(address)` (a
 * history lookup, eight at a time).
 *
 * `loadEntries()` resolves to { chatting: { address, balanceSompi }, spending: [{ index, address,
 * label, balanceSompi, hidden }] }. `savedEntries()`, the same at once from the balances saved last
 * time (K 09c9e601: every address with a balance is listed from the moment it opens; the node's
 * answer replaces it). A row's click calls `onPick({ kind: "chatting", address })` or
 * `onPick({ kind: "spending", index, address, label })`. `excludeQuantum`: the quantum-safe
 * (KIP-22) addresses can't be picked - the .kachat market signs its funding inputs as plain P2PK,
 * which a quantum-safe address can't be (iOS bba1b1e OwnAddressPicker); one holding Kaspa still
 * shows, dimmed, with why. `quantumSpent(address)`: whether a quantum address's key is on chain
 * (its tag) as this device knows; `checkQuantumSpent(address)`, the chain's word on it, asked of each quantum row still
 * read as protected, as Manage Addresses does (K 5cea3c5d): true turns its tag to Not Quantum Protected. Returns { setSelected(address) } to move the check without loading again.
 */
export function mountOwnAddressList(list, { selectedAddress = null, loadEntries, savedEntries = null, cachedUsed, probeUsed, kasUnit = "KAS", onPick, excludeQuantum = false, quantumSpent = null, checkQuantumSpent = null } = {}) {
  if (!list) return { setSelected() {} };
  let rows = [];
  let selected = selectedAddress;
  const used = new Map();
  // A list loaded again (the step shown once more) drops the answers of the one before.
  const generation = (Number(list.dataset.skListGeneration) || 0) + 1;
  list.dataset.skListGeneration = String(generation);
  const alive = () => list.isConnected && list.dataset.skListGeneration === String(generation);
  list.innerHTML = '<p class="sk-source-empty"><span class="sk-spinner" aria-hidden="true"></span>Loading addresses…</p>';
  if (!list.dataset.skListWired) {
    list.dataset.skListWired = "1";
    list.addEventListener("click", (event) => {
      const row = event.target.closest("[data-sk-source-key]");
      if (!row) return;
      list.skPick?.(row.getAttribute("data-sk-source-key"));
    });
  }
  list.skPick = (key) => {
    const picked = rows.find((r) => r.key === key);
    if (picked && !picked.blocked) onPick?.(picked.source);
  };

  // the row's quantum tag, marked so the chain's answer can replace it in place
  const quantumTagFor = (r) => (r.quantumTag ? r.quantumTag.replace('<span class="quantum-tag', `<span data-sk-quantum="${esc(r.key)}" class="quantum-tag`) : "");
  const rowHtml = (r) => {
    const funded = BigInt(r.balanceSompi || 0) > 0n;
    // a balance not known yet is "--" with no tag, never "0 KAS" and Unused (K audit 2026-12-06 L2)
    const known = r.balanceSompi != null;
    const current = !r.blocked && selected != null && r.address === selected;
    return `
      <button type="button" class="sk-source-row${current ? " current" : ""}${r.blocked ? " blocked" : ""}" role="option" aria-selected="${current ? "true" : "false"}"${r.blocked ? ' aria-disabled="true"' : ""} data-sk-source-key="${esc(r.key)}" data-sk-source-address="${esc(r.address)}">
        <span class="sk-source-copy">
          <span class="sk-source-name">${esc(r.title)}<span data-sk-used="${esc(r.key)}">${funded || !known ? "" : usedTagHtml(used.get(r.address))}</span></span>
          ${quantumTagFor(r)}
          <code class="sk-source-address">${esc(shortSendAddress(r.address))}</code>
        </span>
        <span class="sk-source-balance${funded ? "" : " empty"}">${esc(known ? formatSompiPlain(r.balanceSompi) : "--")} ${esc(kasUnit)}</span>
        <span class="sk-source-check${r.blocked ? " locked" : ""}" aria-hidden="true">${current ? SEND_ICONS.check : (r.blocked ? SEND_ICONS.lock : "")}</span>
        ${r.blocked ? blockedAddressNoteHtml(QUANTUM_NOT_USABLE_HERE) : ""}
      </button>`;
  };
  // Used / Unused only on an empty address: one holding a balance is plainly used (K 3ec67648)
  const paintUsed = (r) => {
    const slot = list.querySelector(`[data-sk-used="${CSS.escape(r.key)}"]`);
    if (slot) slot.innerHTML = r.balanceSompi == null || BigInt(r.balanceSompi) > 0n ? "" : usedTagHtml(used.get(r.address));
  };
  // the chain's word on each quantum row still read as protected: a spend made on another device or before a restore
  // put its key on chain too (K 5cea3c5d). One at a time; a spend found is kept by the asker for good.
  const chainSpent = new Set();
  const checkQuantum = async () => {
    for (const r of rows) {
      if (!checkQuantumSpent || !r.quantum || r.spent || chainSpent.has(r.address)) continue;
      let spent = null;
      try { spent = await checkQuantumSpent(r.address); } catch { spent = null; }
      if (!alive()) return;
      if (spent !== true) continue;
      chainSpent.add(r.address);
      r.spent = true;
      r.quantumTag = ownAddressQuantumTagHtml({ quantum: true, spent: true, funded: BigInt(r.balanceSompi || 0) > 0n });
      const slot = list.querySelector(`[data-sk-quantum="${CSS.escape(r.key)}"]`);
      if (slot) slot.outerHTML = quantumTagFor(r);
    }
  };
  const paint = (loaded) => {
    const { chatting, spending } = ownAddressListRows(loaded, { excludeQuantum, quantumSpent: (address) => chainSpent.has(address) || Boolean(quantumSpent?.(address)) });
    rows = [...chatting, ...spending];
    // Used: a balance means used, else the cached answer; the rest are looked up once the live
    // list is in.
    for (const r of rows) {
      if (r.balanceSompi == null) continue;
      if (BigInt(r.balanceSompi) > 0n) { used.set(r.address, true); continue; }
      if (used.has(r.address)) continue;
      const cached = cachedUsed?.(r.address);
      if (cached === true || cached === false) used.set(r.address, cached);
    }
    list.innerHTML = `
      ${chatting.length ? `<p class="sk-source-section">Chatting Address</p>${chatting.map(rowHtml).join("")}` : ""}
      <p class="sk-source-section">Spending Addresses</p>
      ${spending.length ? spending.map(rowHtml).join("") : '<p class="sk-source-empty">No spending addresses yet.</p>'}`;
  };

  // the saved list at once (K 09c9e601), when there is one
  let saved = null;
  try { saved = savedEntries?.() || null; } catch { saved = null; }
  if (saved?.chatting?.address || saved?.spending?.length) paint(saved);

  Promise.resolve()
    .then(() => loadEntries?.())
    .then(async (loaded) => {
      if (!alive()) return;
      paint(loaded);
      void checkQuantum();
      const toProbe = rows.filter((r) => r.balanceSompi != null && !used.has(r.address));
      // A few at a time, like Manage Addresses (a burst gets rate-limited).
      let next = 0;
      const worker = async () => {
        while (next < toProbe.length && alive()) {
          const r = toProbe[next++];
          let answer = null;
          try { answer = await probeUsed?.(r.address); } catch { answer = null; }
          if (!alive()) return;
          if (answer === true || answer === false) { used.set(r.address, answer); paintUsed(r); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, toProbe.length) }, worker));
    })
    .catch((error) => {
      if (!alive()) return;
      // the saved list stays when the node couldn't be asked
      if (rows.length) return;
      list.innerHTML = `<p class="sk-source-empty bad">${esc(error?.message || "Couldn't load your addresses.")}</p>`;
    });
  return {
    setSelected(address) {
      selected = address ?? null;
      list.querySelectorAll("[data-sk-source-key]").forEach((row) => {
        const blocked = row.classList.contains("blocked");
        const on = !blocked && selected != null && row.getAttribute("data-sk-source-address") === selected;
        row.classList.toggle("current", on);
        row.setAttribute("aria-selected", on ? "true" : "false");
        const check = row.querySelector(".sk-source-check");
        if (check) check.innerHTML = on ? SEND_ICONS.check : (blocked ? SEND_ICONS.lock : "");
      });
    },
  };
}

/**
 * Send Kaspa's From as one list (K 5.6 47463893 OwnAddressList(isOneList:, picks:), owner 2026-12-17): the addresses
 * holding Kaspa, the Chatting Address among them, each tickable. One ticked is an ordinary send from it; two or more are
 * a Multi Send (several of your own addresses to one place in one transaction). Nothing is ticked to start with: a
 * second tap would spend from both and link them. Select All on top and what the ticked ones hold together. `exclude`:
 * an address that can't be picked (a quantum-protected address being paid can't pay itself). `onChange(picks)` gets
 * the ticked rows' sources (`{ kind, index?, address, label?, balanceSompi }`). Returns `{ picks(), setPicks(list) }`.
 */
export function multiPickRows(loaded, { exclude = null } = {}) {
  const { chatting, spending } = ownAddressListRows(loaded);
  const funded = (r) => { try { return BigInt(r.balanceSompi || 0) > 0n; } catch { return false; } };
  // `exclude`: one address or several (a vault's Add Kaspa leaves the Chatting Address out, K excludeChatting)
  const excluded = new Set((Array.isArray(exclude) ? exclude : [exclude]).filter(Boolean).map((a) => String(a).toLowerCase()));
  const out = (r) => !excluded.has(String(r.address || "").toLowerCase());
  return [...chatting, ...spending].filter((r) => funded(r) && out(r));
}
export function mountMultiPickList(list, { loadEntries, savedEntries = null, kasUnit = "KAS", picks = [], exclude = null, onChange, unreadNote = null, single = false } = {}) {
  if (!list) return { picks: () => [], setPicks() {} };
  let rows = [];
  let picked = new Set((picks || []).map((p) => String(p.address)));
  // ticked or unticked by hand: the list never ticks one for you after that (K 47463893 wasTicked)
  let touched = false;
  // the nodes answered and some balance couldn't be read (K audit 2026-12-17 M2)
  let unread = false, answered = false;
  const generation = (Number(list.dataset.skListGeneration) || 0) + 1;
  list.dataset.skListGeneration = String(generation);
  const alive = () => list.isConnected && list.dataset.skListGeneration === String(generation);
  const current = () => rows.filter((r) => picked.has(r.address)).map((r) => ({ ...r.source, balanceSompi: r.balanceSompi }));
  const total = () => rows.filter((r) => picked.has(r.address)).reduce((all, r) => all + BigInt(r.balanceSompi || 0), 0n);
  // one whose balance couldn't be read isn't listed as holding any: said, never left out in silence, with Retry (K M2)
  const unreadHtml = () => (answered && unread
    ? '<p class="ss-note warn sk-pick-unread"><span>Some addresses couldn\'t be checked, so one holding Kaspa may be missing here.</span><button type="button" class="cold-inline-link" data-sk-pick-retry>Retry</button></p>'
    : "");
  const paint = () => {
    const every = rows.length > 0 && rows.every((r) => picked.has(r.address));
    // `single` (K OwnAddressList isOneList with no picks: a gift, a request, a fixed recipient): one is picked, no Select All
    list.classList.toggle("sk-pick-single", single);
    list.innerHTML = rows.length ? `
      ${single ? "" : `<div class="sk-pick-bar">
        <span class="sk-pick-total">${picked.size ? `${esc(formatSompiPlain(total()))} ${esc(kasUnit)}` : ""}</span>
        <button type="button" class="cold-inline-link" data-sk-pick-all>${every ? "Deselect All" : "Select All"}</button>
      </div>`}
      ${rows.map((r) => {
        const on = picked.has(r.address);
        return `<button type="button" class="sk-source-row sk-pick-row${on ? " current" : ""}" role="${single ? "radio" : "checkbox"}" aria-checked="${on}" data-sk-pick="${esc(r.address)}">
          <span class="sk-source-copy">
            <span class="sk-source-name">${esc(r.title)}</span>
            ${r.quantumTag || ""}
            <code class="sk-source-address sk-mid-cut">${middleTruncatedHtml(r.address, 12)}</code>
          </span>
          <span class="sk-source-balance">${esc(formatSompiPlain(r.balanceSompi))} ${esc(kasUnit)}</span>
          <span class="sk-source-check sk-pick-box" aria-hidden="true">${on ? SEND_ICONS.check : ""}</span>
        </button>`;
      }).join("")}
      ${unreadHtml()}${unreadNote ? `<p class="ss-note">${esc(unreadNote)}</p>` : ""}`
      : unreadHtml() || '<p class="sk-source-empty">None of your addresses hold Kaspa.</p>';
  };
  const changed = () => { paint(); onChange?.(current()); };
  list.onclick = (event) => {
    if (event.target.closest("[data-sk-pick-retry]")) { load(); return; }
    if (event.target.closest("[data-sk-pick-all]")) {
      const every = rows.every((r) => picked.has(r.address));
      picked = every ? new Set() : new Set(rows.map((r) => r.address));
      touched = true;
      changed();
      return;
    }
    const row = event.target.closest("[data-sk-pick]");
    if (!row) return;
    const address = row.getAttribute("data-sk-pick");
    if (single) picked = new Set([address]);
    else if (picked.has(address)) picked.delete(address); else picked.add(address);
    touched = true;
    changed();
  };
  const unknownIn = (loaded) => [loaded?.chatting, ...(loaded?.spending || [])].some((entry) => entry?.address && entry.balanceSompi == null && !entry.hidden);
  const take = (loaded, { live = false } = {}) => {
    rows = multiPickRows(loaded, { exclude });
    if (live) { answered = true; unread = unknownIn(loaded); }
    const sure = live && !unread;
    // a pick whose address no longer holds anything (or is excluded) is dropped, by what the nodes say now (K M4)
    const before = picked.size;
    if (sure) picked = new Set([...picked].filter((address) => rows.some((r) => r.address === address)));
    // nothing ticked to start with and only one holds any: it is (K M1), never from the list kept from before
    let ticked = false;
    // (one to pick: nothing is picked for you, as K's Add Kaspa leaves its one address unticked)
    if (!single && sure && !touched && picked.size === 0 && rows.length === 1) { picked = new Set([rows[0].address]); ticked = true; }
    paint();
    if (picked.size !== before || ticked) onChange?.(current());
  };
  list.innerHTML = '<p class="sk-source-empty"><span class="sk-spinner" aria-hidden="true"></span>Loading addresses…</p>';
  let saved = null;
  try { saved = savedEntries?.() || null; } catch { saved = null; }
  if (saved?.chatting?.address || saved?.spending?.length) take(saved);
  function load() {
    Promise.resolve().then(() => loadEntries?.()).then((loaded) => { if (alive()) take(loaded, { live: true }); }).catch((error) => {
      if (!alive() || rows.length) return;
      list.innerHTML = `<p class="sk-source-empty bad">${esc(error?.message || "Couldn't load your addresses.")}</p>`;
    });
  }
  load();
  return {
    picks: current,
    setPicks(next) { picked = new Set((next || []).map((p) => String(p.address))); paint(); },
  };
}

// --- Coin Control (which coins pay) -------------------------------------------------------------

/** "txid:index" for a UTXO entry ({ outpoint: { transactionId, index } } or a flat one). */
export function utxoEntryKey(entry) {
  const outpoint = entry?.outpoint || entry || {};
  return `${outpoint.transactionId ?? outpoint.transaction_id ?? ""}:${outpoint.index ?? ""}`;
}

/** A UTXO entry's amount in sompi as BigInt (engine entries carry `amount`, others `amountSompi`). */
export function utxoEntrySompi(entry) {
  try { return BigInt(entry?.amount ?? entry?.amountSompi ?? 0); } catch { return 0n; }
}

let activeCoinPicker = null;

/**
 * Opens Coin Control over the current screen (iOS CoinControlView): the coins at the address
 * paying, in the order the node lists them, each one tickable, with Select All / Automatic (Clear Selection) and the
 * selected total. `loadEntries()` resolves to UTXO entries; `initialSelection` is the current
 * "txid:index" list (null = automatic). Confirming calls `onDone(selection)`, where selection is
 * [{ key, amountSompi, entry }] or null for automatic (an empty pick means automatic, never
 * "spend nothing"); Cancel, Escape or the backdrop leave the choice as it was. `labels` maps
 * "txid:index" to a coin's name. A failed load says so, with Retry, instead of "no coins".
 * `unavailableReason(entry)` (optional): why the send can't spend a coin, null when it can. Such a
 * coin is listed greyed out with that reason and never picked, by a tap or Select All (iOS
 * d23e6f7a / KaPay 1652437 CoinControlView unavailableReason).
 */
export function openCoinControlPicker({ loadEntries, initialSelection = null, labels = {}, kasUnit = "KAS", unavailableReason = null, onDone } = {}) {
  closeCoinControlPicker();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop sk-source-backdrop sk-coin-backdrop";
  backdrop.dataset.skCoinPicker = "";
  backdrop.innerHTML = `
    <section class="contact-modal sk-source-sheet sk-coin-sheet" role="dialog" aria-modal="true" aria-labelledby="sk-coin-title">
      <div class="modal-header">
        <div><h2 id="sk-coin-title">UTXO Selection</h2></div>
        <button class="modal-close" type="button" data-sk-coin-cancel aria-label="Cancel">×</button>
      </div>
      <div class="sk-coin-body" data-sk-coin-body></div>
      <div class="modal-actions">
        <button class="secondary-button" type="button" data-sk-coin-cancel>Cancel</button>
        <button class="primary-button" type="button" data-sk-coin-done disabled>Use Automatic Selection</button>
      </div>
    </section>`;
  const body = backdrop.querySelector("[data-sk-coin-body]");
  const doneButton = backdrop.querySelector("[data-sk-coin-done]");
  let entries = [];
  let loading = true;
  let loadError = "";
  const selected = new Set(Array.isArray(initialSelection) ? initialSelection.map(String) : []);
  const reasonFor = (entry) => {
    if (typeof unavailableReason !== "function") return null;
    try { return unavailableReason(entry) || null; } catch { return null; }
  };
  const available = () => entries.filter((entry) => !reasonFor(entry));

  function paint() {
    if (doneButton) {
      doneButton.disabled = loading;
      doneButton.textContent = selected.size ? "Confirm Selection" : "Use Automatic Selection";
    }
    if (loading) {
      // A spinner only (iOS CoinControlView: ProgressView).
      body.innerHTML = '<p class="sk-source-empty"><span class="sk-spinner" aria-hidden="true"></span></p>';
      return;
    }
    if (!entries.length) {
      // iOS UtxoLoadFailureRow: an outage never reads as an empty address.
      body.innerHTML = loadError
        ? `<div class="sk-coin-failure">
            <p class="sk-coin-failure-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.3"/></svg>Couldn't load the coins at this address</p>
            <p class="sk-coin-failure-detail">${esc(loadError)}</p>
            <button type="button" class="cold-inline-link" data-sk-coin-retry>Try Again</button>
          </div>`
        : '<p class="sk-source-empty">No UTXOs found at this address.</p>';
      return;
    }
    let total = 0n;
    for (const entry of entries) if (selected.has(utxoEntryKey(entry))) total += utxoEntrySompi(entry);
    body.innerHTML = `
      <div class="cold-coincontrol-actions sk-coin-actions">
        <button type="button" class="cold-inline-link" data-sk-coin-all>Select All</button>
        <button type="button" class="cold-inline-link" data-sk-coin-none>Automatic (Clear Selection)</button>
      </div>
      <div class="cold-coincontrol-list sk-coin-picker-list" role="group" aria-label="UTXOs at this address">
        ${entries.map((entry) => {
          const key = utxoEntryKey(entry);
          const reason = reasonFor(entry);
          const on = !reason && selected.has(key);
          const label = labels?.[key];
          const [txid, index] = [key.slice(0, key.lastIndexOf(":")), key.slice(key.lastIndexOf(":") + 1)];
          return `
          <button type="button" class="cold-coincontrol-row${on ? " selected" : ""}${reason ? " unavailable" : ""}" data-sk-coin-key="${esc(key)}" aria-pressed="${on ? "true" : "false"}"${reason ? ' disabled aria-disabled="true"' : ""}>
            <span class="cold-coincontrol-check" aria-hidden="true">${on ? SEND_ICONS.checkCircle : '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.25"/></svg>'}</span>
            <span class="cold-coincontrol-copy">
              ${label ? `<span class="cold-coincontrol-label">${esc(label)}</span>` : ""}
              <span class="cold-coincontrol-amount">${esc(fixedKas8(utxoEntrySompi(entry)))} ${esc(kasUnit)}</span>
              <span class="cold-coincontrol-outpoint">${esc(txid.slice(0, 10))}...:${esc(index)}</span>
              ${reason ? `<span class="cold-coincontrol-unavailable">${esc(reason)}</span>` : ""}
            </span>
          </button>`;
        }).join("")}
      </div>
      ${selected.size ? `<p class="field-hint cold-coincontrol-total">Selected: ${esc(fixedKas8(total))} ${esc(kasUnit)} (${selected.size} UTXO${selected.size === 1 ? "" : "s"})</p>` : ""}`;
  }

  function load() {
    loading = true;
    loadError = "";
    paint();
    Promise.resolve()
      .then(() => loadEntries?.())
      .then((loaded) => {
        if (!backdrop.isConnected) return;
        // In the order the node lists them (iOS CoinControlView).
        entries = [...(loaded || [])];
        // A coin spent since it was picked (or one the send can't spend now) can't stay ticked.
        const live = new Set(available().map(utxoEntryKey));
        for (const key of [...selected]) if (!live.has(key)) selected.delete(key);
        loading = false;
        paint();
      })
      .catch((error) => {
        if (!backdrop.isConnected) return;
        entries = [];
        loading = false;
        loadError = error?.message || "Couldn't read this address's UTXOs.";
        paint();
      });
  }

  const onKey = (event) => {
    if (event.key !== "Escape") return;
    // Only Coin Control closes, not the send screen under it.
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    closeCoinControlPicker();
  };
  const close = () => {
    window.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    if (activeCoinPicker === close) activeCoinPicker = null;
  };
  activeCoinPicker = close;
  window.addEventListener("keydown", onKey, true);

  backdrop.addEventListener("mousedown", (event) => { if (event.target === backdrop) close(); });
  backdrop.addEventListener("click", (event) => {
    if (event.target.closest("[data-sk-coin-cancel]")) { close(); return; }
    if (event.target.closest("[data-sk-coin-retry]")) { load(); return; }
    if (event.target.closest("[data-sk-coin-all]")) { available().forEach((e) => selected.add(utxoEntryKey(e))); paint(); return; }
    if (event.target.closest("[data-sk-coin-none]")) { selected.clear(); paint(); return; }
    if (event.target.closest("[data-sk-coin-done]")) {
      if (loading) return;
      const picked = available()
        .filter((e) => selected.has(utxoEntryKey(e)))
        .map((e) => ({ key: utxoEntryKey(e), amountSompi: utxoEntrySompi(e), entry: e }));
      close();
      try { onDone?.(picked.length ? picked : null); } catch { /* the screen reports its own errors */ }
      return;
    }
    const row = event.target.closest("[data-sk-coin-key]");
    if (!row || row.disabled) return;
    const key = row.getAttribute("data-sk-coin-key");
    if (selected.has(key)) selected.delete(key); else selected.add(key);
    const list = body.querySelector(".sk-coin-picker-list");
    const scrollTop = list?.scrollTop || 0;
    paint();
    const next = body.querySelector(".sk-coin-picker-list");
    if (next) next.scrollTop = scrollTop;
    body.querySelector(`[data-sk-coin-key="${CSS.escape(key)}"]`)?.focus?.();
  });
  document.body.appendChild(backdrop);
  load();
  return close;
}

export function closeCoinControlPicker() {
  if (activeCoinPicker) activeCoinPicker();
}

// --- Sent confirmation (every successful send ends here) ----------------------------------------

let activeSentSheet = null;

/** A line that shortens in the middle when it doesn't fit: both ends of a txid or an address
 *  identify it, the middle doesn't (iOS `.truncationMode(.middle)`). */
function middleTruncatedHtml(text, tail = 10) {
  const value = String(text || "");
  if (value.length <= tail * 2) return `<span class="sk-mid-tail">${esc(value)}</span>`;
  // a space where it's cut stays a space: a flex item drops its own leading and trailing ones ("at3:49 PM", audit 2026-12-18)
  const keep = (text) => esc(text).replace(/^ | $/g, "\u00a0");
  return `<span class="sk-mid-head">${keep(value.slice(0, -tail))}</span><span class="sk-mid-tail">${keep(value.slice(-tail))}</span>`;
}

/**
 * The sheet every successful Kaspa send finishes on (iOS ActionSheet.swift SentConfirmationSheet):
 * a check, "Sent", the amount ("1.5 KAS", trailing zeros trimmed), "to <username or address>", the
 * txid as a link to the explorer, and Done. Send Kaspa and KaPosts tips use it.
 * `amountSompi` null leaves the amount line out, `recipient` empty the "to" line. `explorerUrl`
 * is the txid's explorer page (null shows the id as plain text). Done, Escape or the backdrop
 * close it and call `onDone`.
 */
export function openSentConfirmation({ txid, amountSompi = null, recipient = null, explorerUrl = null, kasUnit = "KAS", onDone } = {}) {
  closeSentConfirmation();
  const id = String(txid || "").trim();
  const amountLine = amountSompi == null ? "" : `${formatSompiPlain(amountSompi)} ${kasUnit}`;
  const to = String(recipient || "").trim();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop sk-sent-backdrop";
  backdrop.dataset.skSentSheet = "";
  backdrop.innerHTML = `
    <section class="contact-modal sk-sent-sheet" role="dialog" aria-modal="true" aria-labelledby="sk-sent-title">
      <span class="sk-sent-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6.5 12.5 3.6 3.6L17.5 8.5"/></svg></span>
      <h2 class="sk-sent-title" id="sk-sent-title">Sent</h2>
      ${amountLine ? `<p class="sk-sent-amount">${esc(amountLine)}</p>` : ""}
      ${to ? `<p class="sk-sent-to" title="${esc(to)}"><span class="sk-sent-to-word">to&nbsp;</span>${middleTruncatedHtml(to, 8)}</p>` : ""}
      ${id && explorerUrl
        ? `<a class="sk-sent-txid" href="${esc(explorerUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(id)}">
             <span class="sk-sent-txid-text">${middleTruncatedHtml(id, 12)}</span>
             <svg class="sk-sent-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>
           </a>`
        : (id ? `<p class="sk-sent-txid plain" title="${esc(id)}"><span class="sk-sent-txid-text">${middleTruncatedHtml(id, 12)}</span></p>` : "")}
      <p class="sk-sent-hint">Click the transaction to open it in the explorer.</p>
      <button class="primary-button full sk-sent-done" type="button" data-sk-sent-done>Done</button>
    </section>`;
  let done = false;
  const onKey = (event) => {
    if (event.key !== "Escape") return;
    // Only this sheet closes, not the screen under it.
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    close();
  };
  const close = () => {
    window.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    if (activeSentSheet === close) activeSentSheet = null;
    if (done) return;
    done = true;
    try { onDone?.(); } catch { /* the screen tidies up on its own */ }
  };
  activeSentSheet = close;
  window.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("mousedown", (event) => { if (event.target === backdrop) close(); });
  backdrop.addEventListener("click", (event) => { if (event.target.closest("[data-sk-sent-done]")) close(); });
  document.body.appendChild(backdrop);
  backdrop.querySelector("[data-sk-sent-done]")?.focus?.();
  return close;
}

export function closeSentConfirmation() {
  if (activeSentSheet) activeSentSheet();
}

// --- Swipe up to send (iOS 59593af / 7abc06e8 SwipeUpToSendScrollView) --------------------------
// The send screens' bottom bar: press "Swipe up to Send" and drag it up. The whole screen rises
// with the finger and the sending screen comes up from below in its place. Let go about a third of
// the way up and it sends (iOS fdb32549): the sending screen takes the whole sheet, a BlockDAG runs across it while the
// transaction goes out, then it shows Sent (or the screen's own outcome) with Done, or Failed with
// the screen's error and Try Again, which brings the form back as it was. Let go sooner and it
// springs back. Only the bar answers, so scrolling the form never sends. A keyboard press or a
// screen reader's activation is the plain action (iOS accessibilityAction).
//
// On a computer (a mouse or trackpad: hover and a fine pointer) dragging up is awkward, so the bar
// reads "Tap to Send" and a tap plays the swipe for you - the screen rises to the release point,
// then lets go and sends - with the same animation. Dragging still works there; phones and tablets
// keep swipe up (owner, 2026-11-15).

/** The words a swipe-up screen uses (iOS SwipeUpLabels): a Kaspa send, a .kachat buy or claim. */
export const SWIPE_UP_LABELS = {
  send: {
    release: "Release to Send", working: "Sending", workingDetail: "Broadcasting to the Kaspa BlockDAG...",
    done: "Sent", hint: "Swipe up, then let go to send.", recipientWord: "to", failedFallback: "The send didn't go out.",
  },
  hold: {
    release: "Release to Send", working: "Putting It on Hold", workingDetail: "Broadcasting to the Kaspa BlockDAG...",
    done: "On Hold", hint: "Swipe up, then let go to send.", recipientWord: "for", failedFallback: "The send didn't go out.",
  },
  buy: {
    release: "Release to Buy", working: "Buying", workingDetail: "Sending the purchase to the Kaspa BlockDAG...",
    done: "Name Bought", hint: "Swipe up, then let go to buy.", recipientWord: "for", failedFallback: "The purchase didn't go out.",
  },
  claim: {
    release: "Release to Claim", working: "Claiming", workingDetail: "Committing to the Kaspa BlockDAG...",
    done: "Claim Started", hint: "Swipe up, then let go to claim.", recipientWord: "for", failedFallback: "The claim didn't start.",
  },
};
/** A send whose device check (Face ID / the password) was turned down (iOS KachatNamesLiveViews). */
export const NOT_CONFIRMED_ON_DEVICE = "Not confirmed on this device, so nothing was sent.";
/** A failure the swipe-up screen shows as "Not confirmed" with only Done: the unknown-outcome
 *  message, matched by its start, since a chunked Compound adds how many of its transactions
 *  went out (engine/transactions.js sweepAllToSelf). */
export function isSendOutcomeUnknownText(text) {
  return String(text || "").trim().startsWith(SEND_OUTCOME_UNKNOWN_MESSAGE);
}

const SWIPE_BAR_ICONS = {
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5.5 12.5 4.2 4.2 8.8-9.2"/></svg>',
};
const SWIPE_MARKS = {
  done: '<svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="34" class="sk-swipe-mark-fill"/><path d="m22 37 9.5 9.5L51 27" class="sk-swipe-mark-ink"/></svg>',
  failed: '<svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="34" class="sk-swipe-mark-fill"/><path d="M25 25l22 22M47 25 25 47" class="sk-swipe-mark-ink"/></svg>',
  unknown: '<svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="34" class="sk-swipe-mark-fill"/><path d="M27 28.5a9.2 9.2 0 1 1 13.7 8c-3 1.8-4.7 3.4-4.7 6.8M36 52.5v.1" class="sk-swipe-mark-ink"/></svg>',
  // still waiting for a block (K 5.6 hourglass.circle.fill)
  waiting: '<svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="34" class="sk-swipe-mark-fill"/><path d="M26 20h20M26 52h20M28 20c0 8 16 10 16 16s-16 8-16 16M44 20c0 8-16 10-16 16s16 8 16 16" class="sk-swipe-mark-ink"/></svg>',
};
const SWIPE_OPEN_ICON = '<svg class="sk-sent-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>';
const SWIPE_FAIL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/></svg>';
/** iOS settle: spring(response 0.45, damping 0.86). */
const SWIPE_SETTLE_MS = 450;
/** A tap's played swipe: the rise to the release point, then a beat there before letting go. */
const TAP_SWIPE_RISE_MS = 420;
const TAP_SWIPE_HOLD_MS = 140;
/** Moving less than this between press and release is a tap, not a drag. */
const TAP_SLOP_PX = 8;

const mediaMatches = (query) => typeof matchMedia === "function" && matchMedia(query).matches;
/** A computer's mouse or trackpad (hover and a fine pointer): the bar is tapped, not swiped. */
export function swipeBarIsTapped() { return mediaMatches("(hover: hover) and (pointer: fine)"); }
/** The bar's words where it is tapped: "Swipe up to Send" -> "Tap to Send". */
export function tapBarTitle(title) { return String(title || "").replace(/^Swipe up to /i, "Tap to "); }

/**
 * Turns a sheet (`card`, a `.contact-modal`) into a swipe-up send screen. Its `.modal-header` is
 * replaced by the screen's own header - a Cancel capsule and the title - which moves up with the
 * rest of the form (iOS draws it in place of the navigation bar); everything else in the card
 * becomes the scrolling form, with the bar pinned under it.
 *
 * The screen drives it like iOS's bindings: `setBusy(true)` once the send really started,
 * `setSent({ txid, amountSompi, recipient, explorerUrl })` when it went out (`amountText` in place
 * of `amountSompi` for a token, in the preview too), or `setSucceeded(html)`
 * for an action that ends without one transaction (a claim; `html` is shown under the title; a send
 * can carry one too, `setSent(sent, html)`, and `setOutcome(html)` updates it), and
 * `setBusy(false)` without either is a failure, shown with `getFailureMessage()` (the screen's
 * error line) or the labels' fallback. `onAction` starts the send; `getPreview()` says what is being
 * sent ({ amountSompi, recipient }) for the rising screen. `reset()` puts the form back at once, for
 * a screen opened again.
 */
export function createSwipeUpScreen(card, {
  screenTitle = "Send Kaspa", barTitle = "Swipe up to Send", labels = SWIPE_UP_LABELS.send, kasUnit = "KAS",
  getPreview, getFailureMessage, onCancel, onDone, onAction,
} = {}) {
  const noop = { setBusy() {}, setEnabled() {}, setSent() {}, setOutcome() {}, setSucceeded() {}, setWaiting() {}, setScreenTitle() {}, setBack() {}, setBarTitle() {}, setLabels() {}, setKasUnit() {}, reset() {}, get sending() { return false; } };
  if (!card) return noop;
  card.querySelector(":scope > .modal-header")?.remove();
  card.classList.add("sk-swipe-host");
  const form = document.createElement("div");
  form.className = "sk-swipe-form";
  form.innerHTML = `
    <div class="sk-swipe-header"><div class="sk-swipe-header-row" data-sk-swipe-header-row>
      <button type="button" class="sk-swipe-back" data-sk-swipe-back aria-label="Back" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5.5 8.5 12l6.5 6.5"/></svg></button>
      <button type="button" class="sk-swipe-cancel" data-sk-swipe-cancel>Cancel</button>
      <h2 class="sk-swipe-title" data-sk-swipe-title></h2>
    </div></div>
    <div class="sk-swipe-scroll" data-sk-swipe-scroll></div>
    <div class="sk-swipe-barwrap">
      <button type="button" class="sk-swipe-bar" data-sk-swipe-bar>
        <span class="sk-swipe-bar-icon" data-sk-swipe-bar-icon></span>
        <span class="sk-swipe-bar-text" data-sk-swipe-bar-text></span>
      </button>
    </div>`;
  const scroll = form.querySelector("[data-sk-swipe-scroll]");
  while (card.firstChild) scroll.appendChild(card.firstChild);
  const progress = document.createElement("div");
  progress.className = "sk-swipe-progress";
  progress.hidden = true;
  progress.innerHTML = `
    <div class="sk-swipe-dag"><canvas data-sk-swipe-dag></canvas><span class="sk-swipe-mark" data-sk-swipe-mark></span></div>
    <div class="sk-swipe-lines">
      <h3 class="sk-swipe-big" data-sk-swipe-big></h3>
      <p class="sk-swipe-amount" data-sk-swipe-amount hidden></p>
      <p class="sk-swipe-to" data-sk-swipe-to hidden></p>
      <p class="sk-swipe-detail" data-sk-swipe-detail hidden></p>
    </div>
    <div class="sk-swipe-failure" data-sk-swipe-failure hidden>${SWIPE_FAIL_ICON}<span data-sk-swipe-failure-text></span></div>
    <div class="sk-swipe-tx" data-sk-swipe-tx hidden></div>
    <div class="sk-swipe-outcome" data-sk-swipe-outcome hidden></div>
    <p class="sk-swipe-waiting" data-sk-swipe-waiting hidden></p>
    <div class="sk-swipe-spacer"></div>
    <div class="sk-swipe-waiting-actions" data-sk-swipe-waiting-actions hidden>
      <button type="button" class="sk-swipe-final sk-swipe-raise" data-sk-swipe-raise>Raise the Fee</button>
      <button type="button" class="sk-swipe-leave" data-sk-swipe-leave>Leave It</button>
    </div>
    <button type="button" class="sk-swipe-final" data-sk-swipe-final hidden></button>`;
  card.append(form, progress);

  const q = (root, attr) => root.querySelector(`[data-${attr}]`);
  const titleEl = q(form, "sk-swipe-title");
  const bar = q(form, "sk-swipe-bar");
  const barIcon = q(form, "sk-swipe-bar-icon");
  const barText = q(form, "sk-swipe-bar-text");
  const canvas = q(progress, "sk-swipe-dag");
  const els = {
    mark: q(progress, "sk-swipe-mark"), big: q(progress, "sk-swipe-big"), amount: q(progress, "sk-swipe-amount"),
    to: q(progress, "sk-swipe-to"), detail: q(progress, "sk-swipe-detail"), failure: q(progress, "sk-swipe-failure"),
    failureText: q(progress, "sk-swipe-failure-text"), tx: q(progress, "sk-swipe-tx"), outcome: q(progress, "sk-swipe-outcome"),
    final: q(progress, "sk-swipe-final"), waiting: q(progress, "sk-swipe-waiting"), waitingActions: q(progress, "sk-swipe-waiting-actions"),
    raise: q(progress, "sk-swipe-raise"), leave: q(progress, "sk-swipe-leave"),
  };

  let title = barTitle;
  let words = labels;
  let unit = kasUnit;
  let enabled = false;
  let busy = false;
  // iOS state: how far the screen is pushed up, past the threshold (armed), form / sending, the DAG's
  // moment on screen, whether the send really started, and how it ended.
  let lift = 0;
  let armed = false;
  let phase = "form";
  let dagShown = false;
  let sendStarted = false;
  let confirmed = false;
  let failed = false;
  let sent = null;
  let succeeded = false;
  let outcomeHtml = "";
  // sent, and not in a block yet (K 5.6 SwipeUpWaiting): `{ text, onRaise, onLeave }`
  let waiting = null;
  let preview = {};
  let dragging = false;
  let pointerId = null;
  let startY = 0;
  let moved = 0;
  // a tap's played swipe is running (its rAF id while rising)
  let autoSwiping = false;
  let autoFrame = 0;
  const timers = new Set();
  const later = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear(); };
  const active = () => enabled && !busy;
  const height = () => card.clientHeight || window.innerHeight;
  const threshold = () => Math.max(120, height() * 0.3);
  const finished = () => (dagShown && (sent || succeeded || waiting)) || (failed && dagShown);
  const failureText = () => (failed && dagShown ? (String(getFailureMessage?.() || "").trim() || words.failedFallback) : null);
  // It may have gone through, so there's nothing to try again (iOS fdb32549 outcomeUnknown).
  const outcomeUnknown = () => isSendOutcomeUnknownText(failureText());
  const dag = blockDagAnimation(canvas);

  function paintBar() {
    const tapped = swipeBarIsTapped();
    const shown = tapped ? tapBarTitle(title) : title;
    barIcon.innerHTML = armed ? SWIPE_BAR_ICONS.check : SWIPE_BAR_ICONS.up;
    // a played swipe never asks to let go: it already says what it's doing
    barText.textContent = armed ? (autoSwiping ? words.working : words.release) : shown;
    bar.classList.toggle("tapped", tapped);
    bar.setAttribute("aria-label", shown);
    bar.setAttribute("aria-disabled", enabled ? "false" : "true");
    bar.classList.toggle("disabled", !enabled);
  }
  function place(animate) {
    card.classList.toggle("sk-swipe-animating", Boolean(animate));
    const h = height();
    form.style.transform = lift ? `translateY(${-lift}px)` : "";
    progress.style.transform = `translateY(${Math.max(0, h - lift)}px)`;
    card.classList.toggle("sk-swipe-sending", phase === "sending");
    const showing = () => lift > 0 || phase === "sending";
    if (showing()) { progress.hidden = false; dag.start(); }
    // Springing back: the sending screen slides down out of sight before it goes.
    else if (animate) later(SWIPE_SETTLE_MS, () => { if (!showing()) { progress.hidden = true; dag.stop(); } });
    else { progress.hidden = true; dag.stop(); }
  }
  function paintProgress() {
    const done = dagShown && Boolean(sent || succeeded);
    const failure = failureText();
    const still = !done && Boolean(waiting) && dagShown;
    const sending = phase === "sending";
    dag.setHighlight(sending && !failure);
    dag.setDimmed(Boolean(done || failure));
    const unknown = !done && outcomeUnknown();
    els.mark.innerHTML = done ? SWIPE_MARKS.done : still ? SWIPE_MARKS.waiting : (unknown ? SWIPE_MARKS.unknown : (failure ? SWIPE_MARKS.failed : ""));
    els.mark.className = `sk-swipe-mark${done ? " done" : still ? " unknown" : unknown ? " unknown" : failure ? " failed" : ""}`;
    const working = (sending || autoSwiping) && !still;
    els.big.textContent = done ? words.done : still ? "Still Waiting" : unknown ? "Not confirmed" : failure ? "Failed" : (working ? words.working : (armed ? words.release : "Keep Swiping"));
    const amount = sent?.amountSompi ?? preview.amountSompi;
    // A token send says its own amount ("12.50 kUSDT", KaPay 3d126db TokenSendView): `amountText`.
    const amountText = amount == null ? String(sent?.amountText ?? preview.amountText ?? "").trim() : "";
    els.amount.hidden = amount == null && !amountText;
    if (amount != null) els.amount.textContent = `${formatSompiPlain(amount)} ${unit}`;
    else if (amountText) els.amount.textContent = amountText;
    const to = String(sent?.recipient ?? preview.recipient ?? "").trim();
    els.to.hidden = !to;
    if (to) { els.to.title = to; els.to.innerHTML = `<span class="sk-sent-to-word">${esc(words.recipientWord)}&nbsp;</span>${middleTruncatedHtml(to, 8)}`; }
    const showDetail = !(done || failure || still);
    els.detail.hidden = !showDetail;
    if (showDetail) els.detail.textContent = working ? words.workingDetail : words.hint;
    els.failure.hidden = !failure;
    els.failure.classList.toggle("unknown", unknown);
    if (failure) els.failureText.textContent = failure;
    const id = done && sent ? String(sent.txid || "").trim() : "";
    dag.setDimmed(Boolean(done || failure || still));
    dag.setHighlight(sending && !failure && !still);
    els.tx.hidden = !id;
    if (id) {
      const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
      els.tx.innerHTML = sent.explorerUrl
        ? `<a class="sk-sent-txid sk-swipe-txid" href="${esc(sent.explorerUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(id)}"><span class="sk-sent-txid-text">${middleTruncatedHtml(id, 12)}</span>${SWIPE_OPEN_ICON}</a>
           <p class="sk-swipe-tx-hint">${touch ? "Tap" : "Click"} the transaction to open it in the explorer.</p>`
        : `<p class="sk-sent-txid plain" title="${esc(id)}"><span class="sk-sent-txid-text">${middleTruncatedHtml(id, 12)}</span></p>`;
    }
    // a vault's steps show while they go out too, ticked as each lands (K VaultActionView's sending screen; audit 2026-12-18)
    const showOutcome = Boolean(outcomeHtml);
    els.outcome.hidden = !showOutcome;
    if (showOutcome && els.outcome.dataset.html !== outcomeHtml) { els.outcome.innerHTML = outcomeHtml; els.outcome.dataset.html = outcomeHtml; }
    els.waiting.hidden = !still;
    if (still) els.waiting.textContent = waiting.text;
    els.waitingActions.hidden = !still;
    if (still) els.raise.hidden = typeof waiting.onRaise !== "function";
    els.final.hidden = !(done || failure) || still;
    els.final.textContent = done || unknown ? "Done" : "Try Again";
    els.final.dataset.kind = done || unknown ? "done" : "retry";
    progress.classList.toggle("finished", Boolean(finished()));
  }
  function paint(animate = false) { paintBar(); place(animate); paintProgress(); }

  function stopAutoSwipe() {
    if (autoFrame) cancelAnimationFrame(autoFrame);
    autoFrame = 0;
    autoSwiping = false;
  }
  /** A tap on a computer: the screen rises to just past the release point as a drag would, holds
   *  there a beat, then lets go and sends. Anything that stops the send meanwhile (the bar turned
   *  off, the sheet reset) springs it back instead. Reduced motion sends straight away. */
  function playSwipe() {
    if (!active() || phase !== "form" || autoSwiping) return;
    preview = getPreview?.() || {};
    dag.restart();
    if (mediaMatches("(prefers-reduced-motion: reduce)") || typeof requestAnimationFrame !== "function") {
      startSending();
      return;
    }
    autoSwiping = true;
    const from = lift;
    const to = threshold() * 1.12;
    const began = performance.now();
    const step = (now) => {
      autoFrame = 0;
      if (!autoSwiping) return;
      if (!active() || phase !== "form") { stopAutoSwipe(); springBack(); return; }
      const t = Math.min(1, (now - began) / TAP_SWIPE_RISE_MS);
      const eased = 1 - (1 - t) ** 3;
      lift = from + (to - from) * eased;
      armed = lift >= threshold();
      paint(false);
      if (t < 1) { autoFrame = requestAnimationFrame(step); return; }
      later(TAP_SWIPE_HOLD_MS, () => {
        if (!autoSwiping) return;
        stopAutoSwipe();
        if (active() && phase === "form") startSending();
        else springBack();
      });
    };
    autoFrame = requestAnimationFrame(step);
    // A window the browser stops drawing (hidden) gets no frames: the tap still sends.
    later(TAP_SWIPE_RISE_MS + TAP_SWIPE_HOLD_MS + 400, () => {
      if (!autoSwiping) return;
      stopAutoSwipe();
      if (active() && phase === "form") startSending();
      else springBack();
    });
  }

  function startSending() {
    stopAutoSwipe();
    armed = false;
    dagShown = false;
    sendStarted = busy;
    confirmed = false;
    failed = false;
    sent = null;
    succeeded = false;
    outcomeHtml = "";
    waiting = null;
    preview = getPreview?.() || preview;
    phase = "sending";
    lift = height() * 2;
    paint(true);
    try { onAction?.(); } catch { /* the screen reports its own errors */ }
    later(1800, () => { dagShown = true; paintProgress(); });
    // A send that never started (a check failed before it went busy) fails too.
    later(600, () => { if (!sendStarted) showFailure(); });
  }
  function showFailure() {
    if (phase !== "sending" || confirmed || failed) return;
    failed = true;
    paintProgress();
  }
  function returnToForm() {
    if (phase !== "sending" || confirmed) return;
    lift = 0;
    place(true);
    // After the screen is back down, so the sending screen doesn't change on its way out.
    later(SWIPE_SETTLE_MS, () => { phase = "form"; failed = false; paint(false); });
  }
  function springBack() {
    armed = false;
    lift = 0;
    paint(true);
  }

  bar.addEventListener("pointerdown", (event) => {
    if (!active() || phase !== "form" || autoSwiping) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    pointerId = event.pointerId;
    startY = event.clientY;
    moved = 0;
    preview = getPreview?.() || {};
    try { bar.setPointerCapture(event.pointerId); } catch { /* fine */ }
    dag.restart();
  });
  bar.addEventListener("pointermove", (event) => {
    if (!dragging || event.pointerId !== pointerId) return;
    moved = Math.max(moved, Math.abs(startY - event.clientY));
    lift = Math.max(0, startY - event.clientY);
    armed = lift >= threshold();
    paint(false);
  });
  const end = (event, cancelled) => {
    if (!dragging || event.pointerId !== pointerId) return;
    dragging = false;
    pointerId = null;
    if (!cancelled && armed && active() && phase === "form") startSending();
    // a tap where the bar is tapped (a computer): play the swipe
    else if (!cancelled && moved < TAP_SLOP_PX && swipeBarIsTapped() && active() && phase === "form") playSwipe();
    else springBack();
  };
  bar.addEventListener("pointerup", (event) => end(event, false));
  bar.addEventListener("pointercancel", (event) => end(event, true));
  bar.addEventListener("lostpointercapture", (event) => end(event, true));
  bar.addEventListener("contextmenu", (event) => event.preventDefault());
  bar.addEventListener("click", (event) => {
    // Pointer clicks end a drag the handlers above already judged.
    if (event.detail !== 0 || !active() || phase !== "form") return;
    if (swipeBarIsTapped()) { playSwipe(); return; }
    dag.restart();
    startSending();
  });
  // a mouse plugged in or unplugged: the bar's words follow
  if (typeof matchMedia === "function") {
    try { matchMedia("(hover: hover) and (pointer: fine)").addEventListener("change", () => paintBar()); } catch { /* old engine */ }
  }
  form.querySelector("[data-sk-swipe-cancel]").addEventListener("click", () => { if (phase === "form") onCancel?.(); });
  // A step-by-step send's review (KaPay 05db583): Back on the left, Cancel moves to the right.
  let onBack = null;
  const backButton = form.querySelector("[data-sk-swipe-back]");
  backButton.addEventListener("click", () => { if (phase === "form") onBack?.(); });
  els.raise.addEventListener("click", () => { const now = waiting; if (now?.onRaise) { try { now.onRaise(); } catch { /* the screen's own */ } } });
  els.leave.addEventListener("click", () => { const now = waiting; if (now?.onLeave) { try { now.onLeave(); } catch { /* the screen's own */ } } });
  els.final.addEventListener("click", () => {
    if (els.final.dataset.kind === "done") { try { onDone?.(); } catch { /* the screen tidies up on its own */ } }
    else returnToForm();
  });
  // While it sends, Escape doesn't close the sheet under it (iOS interactiveDismissDisabled).
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || phase !== "sending" || !card.isConnected || !card.offsetParent) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener("resize", () => { if (phase === "sending") { lift = height() * 2; place(false); } else if (!dragging && lift) springBack(); });

  const api = {
    setScreenTitle(text) { titleEl.textContent = String(text || ""); },
    /** `fn` (or null): the header's Back, for the review of a send in steps. */
    setBack(fn) {
      onBack = typeof fn === "function" ? fn : null;
      backButton.hidden = !onBack;
      q(form, "sk-swipe-header-row").classList.toggle("has-back", Boolean(onBack));
    },
    setBarTitle(text) { title = String(text || ""); paintBar(); },
    setLabels(next) { words = next || SWIPE_UP_LABELS.send; paintBar(); paintProgress(); },
    setKasUnit(next) { unit = String(next || "KAS"); },
    setEnabled(on) { enabled = Boolean(on); paintBar(); },
    setBusy(on) {
      const was = busy;
      busy = Boolean(on);
      if (busy) { sendStarted = true; return; }
      // The screen says how it went as it stops being busy; give that a moment to land.
      if (was) later(300, () => { if (!confirmed) showFailure(); });
    },
    /** `outcome` (trusted markup) shows under the transaction, like a name's progress steps. */
    setSent(next, outcome = "") {
      if (!next) return;
      waiting = null;
      sent = next;
      outcomeHtml = String(outcome || "");
      confirmed = true;
      paintProgress();
    },
    /** Sent, and not in a block yet (K 5.6 SwipeUpWaiting): "Still Waiting" with `text`, Raise the Fee (`onRaise`,
     *  left out when null) and Leave It (`onLeave`). Null takes it away; `setSent` after it says it went through. */
    setWaiting(next) {
      waiting = next ? { text: String(next.text || ""), onRaise: next.onRaise || null, onLeave: next.onLeave || null } : null;
      if (waiting) confirmed = true;
      paintProgress();
    },
    get waiting() { return Boolean(waiting); },
    /** Replaces the outcome shown once it worked (its progress moved on). */
    setOutcome(html = "") { outcomeHtml = String(html || ""); paintProgress(); },
    setSucceeded(html = "") {
      outcomeHtml = String(html || "");
      succeeded = true;
      confirmed = true;
      paintProgress();
    },
    reset() {
      clearTimers();
      stopAutoSwipe();
      dragging = false;
      pointerId = null;
      armed = false;
      lift = 0;
      phase = "form";
      dagShown = false;
      sendStarted = false;
      confirmed = false;
      failed = false;
      sent = null;
      succeeded = false;
      outcomeHtml = "";
      waiting = null;
      busy = false;
      scroll.scrollTop = 0;
      paint(false);
    },
    get sending() { return phase === "sending"; },
  };
  api.setScreenTitle(screenTitle);
  paint(false);
  return api;
}

/** A stable pseudo-random number for (column, salt) - iOS BlockDAGAnimationView.hash, the same
 *  64-bit mix, so the picture is the one iOS draws. */
const dagHashCache = new Map();
const DAG_M64 = (1n << 64n) - 1n;
export function blockDagHash(column, salt) {
  const key = `${column}:${salt}`;
  const cached = dagHashCache.get(key);
  if (cached !== undefined) return cached;
  if (dagHashCache.size > 6000) dagHashCache.clear();
  const a = BigInt.asIntN(64, BigInt(column) * 73856093n);
  const b = BigInt.asIntN(64, BigInt(salt) * 19349663n);
  let x = BigInt.asUintN(64, a ^ b);
  x ^= x >> 33n;
  x = (x * 0xff51afd7ed558ccdn) & DAG_M64;
  x ^= x >> 33n;
  const value = Number(x % 1000003n);
  dagHashCache.set(key, value);
  return value;
}
const dagCount = (column) => 1 + (blockDagHash(column, 1) % 3);
/** Block `row` of `column`'s centre height, as a fraction of the view. */
function dagY(column, row) {
  const n = dagCount(column);
  const jitter = ((blockDagHash(column, 10 + row) % 100) / 100) * 0.12 - 0.06;
  return (row + 1) / (n + 1) + jitter;
}
/** The parents of block `row` in `column`: rows of `column - 1` (several parents, not a chain). */
function dagParents(column, row) {
  const previous = dagCount(column - 1);
  const first = blockDagHash(column, 20 + row) % previous;
  const result = [first];
  if (previous > 1 && blockDagHash(column, 30 + row) % 2 === 0) result.push((first + 1) % previous);
  return result;
}

/**
 * Kaspa's BlockDAG drifting right to left on `canvas` (iOS BlockDAGAnimationView): columns 54px
 * apart at 60px/s, 18px blocks each pointing back at one or two blocks of the column before. With
 * the highlight on, the block entering on the right then is the transaction's: filled in the
 * accent with a pulsing glow, and the blocks after it point back at it in the same colour.
 * `minIntervalMs` caps the frame rate (the Explorer's live card draws at 30 fps, K 961fc05a).
 */
export function blockDagAnimation(canvas, { minIntervalMs = 0 } = {}) {
  const SPACING = 54;
  const SPEED = 60;
  const BLOCK = 18;
  let start = performance.now();
  let highlightStart = null;
  let highlight = false;
  let frame = 0;
  let running = false;

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
  }
  let lastDrawn = 0;
  function draw(now) {
    frame = 0;
    if (!running || !canvas.isConnected) { running = false; return; }
    if (minIntervalMs > 0 && now - lastDrawn < minIntervalMs) { frame = requestAnimationFrame(draw); return; }
    lastDrawn = now;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const heightPx = canvas.clientHeight;
    if (width && heightPx) {
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(heightPx * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(heightPx * ratio);
      }
      const ctx = canvas.getContext("2d");
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, heightPx);
      const style = getComputedStyle(canvas);
      const accent = style.getPropertyValue("--accent").trim() || "#70c7ba";
      const primary = style.color || "#000";
      const elapsed = (now - start) / 1000;
      const scroll = elapsed * SPEED;
      const firstVisible = Math.floor(scroll / SPACING) - 1;
      const visibleColumns = Math.floor(width / SPACING) + 3;
      // The column just off the right edge when the send started is the transaction's.
      const highlightScroll = (((highlightStart ?? start) - start) / 1000) * SPEED;
      const txColumn = Math.floor((highlightScroll + width) / SPACING) + 1;
      const x = (column) => column * SPACING - scroll;
      const point = (column, row) => [x(column), dagY(column, row) * heightPx];
      // Edges first, under the blocks.
      for (let column = firstVisible; column <= firstVisible + visibleColumns; column += 1) {
        for (let row = 0; row < dagCount(column); row += 1) {
          for (const parent of dagParents(column, row)) {
            const lit = highlight && column - 1 === txColumn && parent === 0;
            const [x1, y1] = point(column, row);
            const [x2, y2] = point(column - 1, parent);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = lit ? accent : primary;
            ctx.globalAlpha = lit ? 0.8 : 0.28;
            ctx.lineWidth = lit ? 2 : 1;
            ctx.stroke();
          }
        }
      }
      for (let column = firstVisible; column <= firstVisible + visibleColumns; column += 1) {
        for (let row = 0; row < dagCount(column); row += 1) {
          const [cx, cy] = point(column, row);
          const left = cx - BLOCK / 2;
          const top = cy - BLOCK / 2;
          if (highlight && column === txColumn && row === 0) {
            ctx.globalAlpha = 0.25 + 0.2 * Math.sin(elapsed * 4);
            ctx.fillStyle = accent;
            roundRect(ctx, left - 7, top - 7, BLOCK + 14, BLOCK + 14, 9);
            ctx.fill();
            ctx.globalAlpha = 1;
            roundRect(ctx, left, top, BLOCK, BLOCK, 5);
            ctx.fill();
          } else {
            ctx.fillStyle = primary;
            ctx.globalAlpha = 0.16;
            roundRect(ctx, left, top, BLOCK, BLOCK, 5);
            ctx.fill();
            ctx.strokeStyle = primary;
            ctx.globalAlpha = 0.45;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
    }
    frame = requestAnimationFrame(draw);
  }
  return {
    start() { if (running) return; running = true; frame = requestAnimationFrame(draw); },
    stop() { running = false; if (frame) cancelAnimationFrame(frame); frame = 0; },
    /** The view appearing again (iOS onAppear): the DAG starts over. */
    restart() { start = performance.now(); highlightStart = highlight ? start : null; },
    setHighlight(on) {
      if (Boolean(on) === highlight) return;
      highlight = Boolean(on);
      highlightStart = highlight ? performance.now() : null;
    },
    setDimmed(on) { canvas.classList.toggle("dimmed", Boolean(on)); },
  };
}
