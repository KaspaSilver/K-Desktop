import { NETWORK } from "./network.js";
// Conversation engine for KaChat/Kasia shell.
// This module keeps message/conversation objects consistent across preview mode,
// local inbound previews, and future real Kasia on-chain sync.

export const MESSAGE_STATUSES = Object.freeze({
  DRAFT: "draft",
  BUILDING: "building",
  SIGNING: "signing",
  BROADCASTING: "broadcasting",
  PENDING: "pending",
  BROADCAST: "broadcast",
  CONFIRMED: "confirmed",
  FAILED: "failed",
});

export function createId() {
  return globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createConversation({ contactId, createdAt = Date.now() }) {
  return {
    id: createId(),
    type: "direct",
    contactId,
    createdAt,
    updatedAt: createdAt,
    lastActivityAt: createdAt,
    unreadCount: 0,
    pinned: false,
    muted: false,
    archived: false,
    messages: [],
  };
}

export function createMessage({
  conversationId,
  contactId,
  direction = "outgoing",
  text,
  sender = null,
  receiver = null,
  status = MESSAGE_STATUSES.DRAFT,
  transport = "preview",
  createdAt = Date.now(),
  protocol = "kasia",
  protocolVersion = 1,
}) {
  return {
    id: createId(),
    conversationId,
    contactId,
    direction: direction === "incoming" ? "incoming" : "outgoing",
    text: String(text || ""),
    sender,
    receiver,
    status,
    txid: null,
    daaScore: null,
    confirmations: 0,
    network: NETWORK,
    payloadHex: null,
    payloadBytes: null,
    messageType: null,
    localNonce: createId(),
    transport,
    protocol,
    protocolVersion,
    protocolString: null,
    createdAt,
    updatedAt: createdAt,
  };
}

export function normalizeMessage(message, conversationId) {
  const createdAt = Number(message?.createdAt || Date.now());
  const status = String(message?.status || MESSAGE_STATUSES.DRAFT);
  return {
    id: String(message?.id || createId()),
    conversationId: String(message?.conversationId || conversationId),
    contactId: message?.contactId ? String(message.contactId) : null,
    direction: message?.direction === "incoming" ? "incoming" : "outgoing",
    text: String(message?.text || ""),
    sender: message?.sender ? String(message.sender) : null,
    receiver: message?.receiver ? String(message.receiver) : null,
    status: status === "local" || status === "local-draft" ? MESSAGE_STATUSES.DRAFT : status,
    txid: message?.txid ? String(message.txid) : null,
    daaScore: message?.daaScore ? String(message.daaScore) : null,
    confirmations: Number(message?.confirmations || 0),
    network: String(message?.network || NETWORK),
    payloadHex: message?.payloadHex ? String(message.payloadHex) : null,
    payloadBytes: message?.payloadBytes ? Number(message.payloadBytes) : null,
    messageType: message?.messageType ? String(message.messageType) : null,
    paymentAmountKas: message?.paymentAmountKas != null ? String(message.paymentAmountKas) : null,
    // a payment that is a KaPost tip: the post it tipped; or checked and not one (K b0f0a4e6)
    ...(/^[0-9a-f]{64}$/.test(String(message?.tipPostId || "")) ? { tipPostId: String(message.tipPostId) } : {}),
    ...(message?.tipChecked === true ? { tipChecked: true } : {}),
    // Kept across a reload (audit 2026-12-07 H1): an edit lives only here (its envelope isn't a message, and the cursor is
    // past it), so dropping it put the original text back; and what the chain and the payment checks wrote.
    ...(message?.edit && typeof message.edit === "object" && typeof message.edit.text === "string"
      ? { edit: { text: message.edit.text, at: Number(message.edit.at) || 0, ...(message.edit.status ? { status: String(message.edit.status) } : {}) } } : {}),
    ...(Number(message?.blockTime) > 0 ? { blockTime: Number(message.blockTime) } : {}),
    ...(message?.nodeOnlyConfirmed === true ? { nodeOnlyConfirmed: true } : {}),
    ...(message?.chatPayment ? { chatPayment: message.chatPayment } : {}),
    note: message?.note ? String(message.note) : null,
    localNonce: String(message?.localNonce || createId()),
    transport: String(message?.transport || "preview"),
    protocol: String(message?.protocol || "kasia"),
    protocolVersion: Number(message?.protocolVersion || 1),
    protocolString: message?.protocolString ? String(message.protocolString) : null,
    createdAt,
    updatedAt: Number(message?.updatedAt || createdAt),
  };
}

export function applyMessagePatch(message, patch = {}) {
  Object.assign(message, patch, { updatedAt: Date.now() });
  if (message.status === MESSAGE_STATUSES.CONFIRMED && !message.confirmations) {
    message.confirmations = 1;
  }
  return message;
}

export function touchConversation(conversation, timestamp = Date.now()) {
  conversation.updatedAt = timestamp;
  conversation.lastActivityAt = Math.max(Number(conversation.lastActivityAt || 0), timestamp);
  return conversation;
}

/** Puts a message in the thread at its time: after every message at or before it, so the order is
 *  the one a reload's sort gives. A sync that reads back older messages (sent from another device,
 *  a catch-up after time away) used to pile them at the bottom until the next reload. */
export function insertMessageByTime(conversation, message) {
  const list = conversation.messages;
  const at = Number(message?.createdAt || 0);
  let index = list.length;
  while (index > 0 && Number(list[index - 1]?.createdAt || 0) > at) index -= 1;
  list.splice(index, 0, message);
  return message;
}

export function addMessageToConversation(conversation, message) {
  insertMessageByTime(conversation, message);
  touchConversation(conversation, message.createdAt || Date.now());
  return message;
}

export function lastMessage(conversation) {
  return conversation?.messages?.length ? conversation.messages[conversation.messages.length - 1] : null;
}

export function statusLabel(status) {
  const labels = {
    [MESSAGE_STATUSES.DRAFT]: "Draft",
    [MESSAGE_STATUSES.BUILDING]: "Building",
    [MESSAGE_STATUSES.SIGNING]: "Signing",
    [MESSAGE_STATUSES.BROADCASTING]: "Broadcasting",
    [MESSAGE_STATUSES.PENDING]: "Pending",
    [MESSAGE_STATUSES.BROADCAST]: "Broadcast",
    [MESSAGE_STATUSES.CONFIRMED]: "Confirmed",
    [MESSAGE_STATUSES.FAILED]: "Failed",
  };
  return labels[status] || status || "Draft";
}

