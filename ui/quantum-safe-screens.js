// What people see of quantum-safe chats (K 4e2f96c6 QuantumSafeViews.swift): Settings > Account > Quantum-Safe Chats and
// Help & About's row (one page), the sheet the start line and the Encryption rows open, the shield, the start line, and
// where a private chat stands.
import { presentStep, stepScreenHtml, escapeText } from "./step-screen.js";

export const QS_SHIELD_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M12 2.6 4.6 5.4v5.9c0 4.6 3.1 8.4 7.4 9.9 4.3-1.5 7.4-5.3 7.4-9.9V5.4z"/><rect class="mark-fill" x="9" y="10.6" width="6" height="4.9" rx="1"/><path class="mark" d="M10.2 10.6V9.4a1.8 1.8 0 0 1 3.6 0v1.2"/></svg>';
export const QS_START_LINE = "Messages from here on are quantum-safe";

/** Where a private chat stands (K QuantumSafeChatStatus): its key is here, their key is on chain, or neither. */
export function quantumSafeChatStatus({ hasChatKey, peerKeyPinned }) {
  if (hasChatKey) return { key: "protected", label: "Quantum-Safe" };
  if (peerKeyPinned) return { key: "nextMessage", label: "Quantum-Safe From Your Next Message" };
  return { key: "standard", label: "Standard" };
}

const POINTS = [
  ["chats", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9l-3.5 3v-3H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z"/><path d="M18 9.5h2a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1.5v3l-3.5-3H12a2 2 0 0 1-2-2"/></svg>',
    "It starts by itself: once both of you have an updated K, your next text in a chat starts it, and everything after it in that chat, both ways, is quantum-safe. Older messages stay as they were."],
  ["device", '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg>',
    "Every device with your words reads it, a phone you restore too."],
  ["note", '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.4v.1"/></svg>',
    "Someone on an older K or another app stays on standard encryption. A device whose K can't read quantum-safe messages yet shows them as encrypted until it's updated."],
];

/** The page's body: the explainer, where this account stands, how it works. `status`: { available, published, chats }. */
export function quantumSafeChatsBody(status = {}) {
  const published = Boolean(status.published);
  const chats = Number(status.chats || 0);
  return `
    <div class="qs-page">
      <div class="qs-hero">
        <span class="qs-hero-icon">${QS_SHIELD_SVG}</span>
        <h3>Quantum-Safe Chats</h3>
        <p>Private chats are sealed with keys today's computers can't break. A large quantum computer may break them one day, and someone could keep today's messages until then. Quantum-safe chats add post-quantum keys (ML-KEM and ML-DSA), which it can't break.</p>
      </div>
      <div class="settings-list-card">
        <div class="settings-list-row settings-info-row"><span class="settings-row-copy"><strong>Your Quantum-Safe Key</strong></span><span class="settings-row-value" data-qs-published>${published ? "Published" : "Not Published Yet"}</span></div>
        <div class="settings-list-row settings-info-row"><span class="settings-row-copy"><strong>Protected Chats</strong></span><span class="settings-row-value" data-qs-chats>${chats}</span></div>
      </div>
      <p class="settings-group-footer field-hint">K puts your public quantum-safe key on chain once, by itself, for about 0.013 KAS from your Chatting Address.</p>
      <p class="settings-group-label">How It Works</p>
      <div class="settings-list-card qs-points">
        ${POINTS.map(([key, icon, text]) => `<div class="qs-point" data-qs-point="${key}"><span class="qs-point-icon">${icon}</span><span>${escapeText(text)}</span></div>`).join("")}
      </div>
    </div>`;
}

/** The sheet the start line, a held message's Quantum-Safe row and the Encryption rows open (K QuantumSafeChatsView
 *  showsDone). `status()` is read on each draw. */
export function openQuantumSafeInfo(status) {
  return presentStep("quantum-safe", {
    label: "Quantum-Safe Chats",
    html: () => stepScreenHtml({ title: "Quantum-Safe Chats", body: quantumSafeChatsBody(status()), cancelTitle: "", continueTitle: "Done", continueOn: "close", className: "qs-step" }),
  });
}

/** The line above a chat's first quantum-safe message (K QuantumSafeStartLine): a button that opens how it works. */
export function quantumSafeStartLineHtml() {
  return `<button type="button" class="qs-start-line" data-qs-info aria-label="${QS_START_LINE}. Shows how quantum-safe chats work."><span class="qs-start-icon">${QS_SHIELD_SVG}</span><span>${QS_START_LINE}</span></button>`;
}
