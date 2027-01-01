// Settings > Notifications > Show in Notifications (K 9ca47639 NotificationPrivacy, owner 2026-12-19): how much of a
// notification the device shows and keeps in its notification history. Name and Message; Name Only (the default: who it's
// from, the body "New message" or "New notification"); Nothing ("K", "New message", no sender picture). One rule for every
// notification K shows itself and for the closed-app push worker (public/sw-push.js applyPreview, the same rule), which
// reads the choice from the mirror. For the whole app, as K keeps it.
export const NOTIFICATION_PREVIEW_KEY = "kachat-notification-preview-v1";
export const NOTIFICATION_PREVIEWS = Object.freeze([
  { value: "full", label: "Name and Message" },
  { value: "name", label: "Name Only" },
  { value: "none", label: "Nothing" },
]);
export const NOTIFICATION_PREVIEW_FOOTER = "What a notification shows can appear on your lock screen and stays in your device's notification history. Name Only shows who it's from, and Nothing only that K has something new.";

export function notificationPreview(storage = globalThis.localStorage) {
  let value = null;
  try { value = storage?.getItem(NOTIFICATION_PREVIEW_KEY); } catch { value = null; }
  return NOTIFICATION_PREVIEWS.some((option) => option.value === value) ? value : "name";
}
export function setNotificationPreview(value, storage = globalThis.localStorage) {
  if (!NOTIFICATION_PREVIEWS.some((option) => option.value === value)) return;
  try { storage?.setItem(NOTIFICATION_PREVIEW_KEY, value); } catch { /* the default stays */ }
}

/** Route kinds that are messages (a chat, a group, a room, a request): "New message"; anything else "New notification". */
const MESSAGE_ROUTES = new Set(["chat", "chatAddress", "requests", "group", "room", "broadcast", "invite", "asked", "giftRequests"]);
export function isMessageNotification({ route = null, sender = null } = {}) {
  return Boolean(sender) || MESSAGE_ROUTES.has(String(route?.kind || ""));
}

/** `{ title, body }` as the setting allows, and whether the sender's picture may show. An empty one stays as it is. */
export function applyNotificationPreview({ title = "", body = "" } = {}, { preview = "name", isMessage = false } = {}) {
  if (preview === "full" || (!title && !body)) return { title, body, showsSender: true };
  const generic = isMessage ? "New message" : "New notification";
  if (preview === "none") return { title: "K", body: generic, showsSender: false };
  return { title, body: generic, showsSender: true };
}
