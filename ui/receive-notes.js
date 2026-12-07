// Receive notes (iOS Views/Shared/AddressReceiveView.swift ReceiveNotes): the privacy line under an address on a receive
// screen, then a card of what may be sent there. Kaspa only since kUSDT left K with Trestly (K cf8b57dd, 2026-12-07);
// they lived in ui/kusdt-wallet.js before.

const svg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  allowed: svg('<circle cx="12" cy="12" r="9.2"/><path d="m8 12.4 2.6 2.6L16 9.6"/>'),
  warning: svg('<path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2Z"/><path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6"/>'),
  privateAddress: svg('<path d="M3.5 3.5l17 17"/><path d="M9.9 5.3A9.7 9.7 0 0 1 12 5c5 0 8.5 4.6 9.5 7-.4 1-1.3 2.4-2.6 3.7M6.2 6.7C4.3 8 3 10 2.5 12c1 2.4 4.5 7 9.5 7 1.6 0 3-.4 4.3-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  publicAddress: svg('<circle cx="12" cy="8.5" r="3.6"/><path d="M5 19.5c.9-3.4 3.6-5.3 7-5.3s6.1 1.9 7 5.3"/>'),
  quantum: svg('<path d="M12 2.2 4 5.3v6.2c0 5 3.4 9.3 8 10.5 4.6-1.2 8-5.5 8-10.5V5.3Z"/>'),
  info: svg('<circle cx="12" cy="12" r="9.2"/><path d="M12 11v5.5M12 7.6v.1"/>'),
};
/** A note's icon by its kind (iOS ReceiveNote.Kind). */
export const receiveNoteIcon = (kind) => ICONS[kind] || ICONS.info;

/** `kind` picks the icon and colour (iOS ReceiveNote.Kind). */
export const RECEIVE_NOTES = Object.freeze({
  fresh: { kind: "privateAddress", text: "A brand-new address of yours, never used or handed out: this payment can't be tied to your name." },
  spending: { kind: "privateAddress", text: "A spending address of yours: a payment here isn't tied to your name." },
  chatting: { kind: "publicAddress", text: "Your Chatting Address shows your .kachat name and identity: whoever pays here can see it's you." },
  quantum: { kind: "quantum", text: "A quantum-resistant address: its key stays hidden until it spends." },
  kaspaOnly: { kind: "allowed", text: "Only Kaspa can be sent here." },
  walletReceive: { kind: "info", text: "It lands in this account and shows in your spending total. Use it for everything except .kachat names." },
  chattingUse: { kind: "info", text: "Use for chatting and acquiring usernames." },
});

/** What a receive screen says: `{ privacy, notes }`. "wallet" (Wallet's Receive: a fresh quantum-protected address since
 *  K cf8b57dd), "chatting" (the Chatting Address QR), "spending" / "quantum" (a spending address's QR). */
export function receiveNotesFor(screen) {
  const N = RECEIVE_NOTES;
  switch (screen) {
    case "wallet": return { privacy: N.fresh, notes: [N.kaspaOnly, N.quantum, N.walletReceive] };
    case "chatting": return { privacy: N.chatting, notes: [N.kaspaOnly, N.chattingUse] };
    case "spending": return { privacy: N.spending, notes: [N.kaspaOnly] };
    case "quantum": return { privacy: N.quantum, notes: [N.kaspaOnly] };
    default: return { privacy: null, notes: [] };
  }
}

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/** A receive screen's notes as markup: `{ privacyHtml, notesHtml }` (either "" when it has none). */
export function receiveNotesHtml(screen) {
  const { privacy, notes } = receiveNotesFor(screen);
  const line = (note) => `<span class="receive-note" data-kind="${esc(note.kind)}"><span class="receive-note-icon">${receiveNoteIcon(note.kind)}</span><span>${esc(note.text)}</span></span>`;
  return {
    privacyHtml: privacy ? line(privacy) : "",
    notesHtml: notes.length ? notes.map(line).join("") : "",
  };
}
