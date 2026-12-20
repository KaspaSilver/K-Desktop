// Settings > Notifications > Show in Notifications (K 9ca47639 NotificationPrivacy): the app's own notifications
// (ui/notification-privacy.js) and the closed-app push worker (public/sw-push.js applyPreview) follow one rule.
//
//   node tools/test-notification-privacy.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { notificationPreview, setNotificationPreview, applyNotificationPreview, isMessageNotification } from "../ui/notification-privacy.js";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
}
const sandbox = { self: {} };
vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL("../public/sw-push.js", import.meta.url), "utf8"), sandbox);
const worker = sandbox.self.KaChatPushMap;
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; };

test("Name Only by default; a choice is kept; anything else is Name Only", () => {
  const storage = new MemoryStorage();
  assert.equal(notificationPreview(storage), "name");
  setNotificationPreview("none", storage);
  assert.equal(notificationPreview(storage), "none");
  storage.setItem("kachat-notification-preview-v1", "everything");
  assert.equal(notificationPreview(storage), "name");
});

test("the app: who it's from stays, what it says doesn't", () => {
  const message = { title: "aurora.kachat", body: "see you at 8" };
  assert.deepEqual(applyNotificationPreview(message, { preview: "full", isMessage: true }), { ...message, showsSender: true });
  assert.deepEqual(applyNotificationPreview(message, { preview: "name", isMessage: true }), { title: "aurora.kachat", body: "New message", showsSender: true });
  assert.deepEqual(applyNotificationPreview(message, { preview: "none", isMessage: true }), { title: "K", body: "New message", showsSender: false });
  assert.deepEqual(applyNotificationPreview({ title: "Received 2 KAS", body: "From kaspa:qq…" }, { preview: "name" }).body, "New notification");
  assert.ok(isMessageNotification({ route: { kind: "group" } }) && isMessageNotification({ sender: "kaspa:q" }) && !isMessageNotification({ route: { kind: "tab" } }));
});

test("the worker: the same rule, and K's icon with Nothing", () => {
  const mapped = () => ({ title: "aurora.kachat", options: { body: "Sent you 1.5 KAS", icon: "/face.png", data: { route: { kind: "chat" } } } });
  assert.equal(worker.applyPreview(mapped(), "full", "/k.png").options.body, "Sent you 1.5 KAS");
  const name = worker.applyPreview(mapped(), undefined, "/k.png");
  assert.equal(name.title, "aurora.kachat");
  assert.equal(name.options.body, "New message");
  const none = worker.applyPreview(mapped(), "none", "/k.png");
  assert.equal(none.title, "K");
  assert.equal(none.options.body, "New message");
  assert.equal(none.options.icon, "/k.png");
  const wallet = worker.applyPreview({ title: "Received KAS", options: { body: "2 KAS", data: { route: { kind: "tab" } } } }, "name");
  assert.equal(wallet.options.body, "New notification");
});

test("wired: every notification K shows and every push passes it", () => {
  const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(app, /const shown = applyNotificationPreview\(\{ title, body \}, \{ preview: notificationPreview\(\), isMessage: isMessageNotification\(\{ route, sender \}\) \}\);/);
  assert.match(app, /preview: notificationPreview\(\),/);
  assert.match(sw, /self\.KaChatPushMap\.applyPreview\(mapped, mirror\.preview, iconUrl\(\)\)/);
  assert.ok(sw.indexOf("applyPreview(mapped") < sw.indexOf("let suppress = Boolean(mapped.suppress)"));
});

console.log(`test-notification-privacy: ${passed} passed`);
