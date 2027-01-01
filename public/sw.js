// KaChat service worker. Two jobs:
//   1. Keep the app shell openable from the home screen when the network is slow or gone: the
//      built assets are content-hashed (immutable), so they are cached on first sight and served
//      from cache after that; the page itself and everything else same-origin go network-first
//      with the cache as the fallback. Nothing that talks to Nextcloud (/nc-proxy) or to a
//      third-party host is ever cached - those are live API calls.
//   2. Show notifications. A home-screen web app on iOS 16.4+ gets the Notification
//      permission, but `new Notification()` throws there (and on Android Chrome); the only way
//      to show one is through this worker (see notificationclick below and showAppNotification
//      in ui/app.js).
//   3. Web Push (closed-app notifications, ui/web-push.js): every push becomes a notification
//      (public/sw-push.js decides the wording), the app icon's badge follows, and a changed
//      subscription is renewed.
// Bumped per release that changes the shell: the old name is deleted on activate, which is
// what clears the previous release's hashed assets out of the cache.
// v3 (2026-11-26): v2 could hold the app's page under a stylesheet's name (see the fetch handler).
const CACHE = "kachat-shell-v3";

// The push payload -> notification mapping (a classic script defining self.KaChatPushMap). Kept
// apart so tools/test-web-push.mjs can run it; a missing file must not stop the worker.
try { importScripts("sw-push.js"); } catch { /* the push handler falls back to the server's own wording */ }

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
    // No clients.claim(): taking over a page mid-load left its early requests (the module
    // preloads the built page issues) outside the worker and the later ones inside, which
    // Chrome reports as "preload ... not used because it is a cross-world service worker
    // resource mismatch" and then fetches twice. Control begins with the next navigation.
  })());
});

// The app's base path (the published site lives under /desktop/), read from where this worker
// was registered rather than assumed to be the root.
function appBase() {
  try { return new URL(self.registration.scope).pathname; } catch { return "/"; }
}

function isCacheable(request, url) {
  if (request.method !== "GET") return false;
  if (url.origin !== self.location.origin) return false;
  // Asked for fresh on purpose (version.json?t=<now>, every 15 minutes and on every resume): each
  // one is a new URL, so caching them filled the shell cache with copies nothing ever read.
  if (request.cache === "no-store") return false;
  if (url.pathname.startsWith(`${appBase()}nc-proxy/`) || url.pathname.includes("/nc-proxy/")) return false;
  if (url.pathname === `${appBase()}sw.js`) return false;
  return true;
}

/** An HTML page: what Cloudflare sends for a missing file. */
function isPageResponse(response) {
  return /text\/html/i.test(response?.headers?.get?.("content-type") || "");
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  let url;
  try { url = new URL(request.url); } catch { return; }
  if (!isCacheable(request, url)) return; // the network handles it, untouched

  const hashedAsset = url.pathname.startsWith(`${appBase()}assets/`);
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (hashedAsset) {
      // Immutable by construction: the file name changes when the content does. But Cloudflare
      // answers a built file it doesn't have yet (just after a deploy) with the app's page, 200,
      // and public/_headers makes the browser keep that a year: a page is never a built file, so
      // it's never kept or served from here, and it's asked for once more past the browser's cache
      // (owner, 2026-11-26: the site showed unstyled).
      const cached = await cache.match(request);
      if (cached && !isPageResponse(cached)) return cached;
      if (cached) await cache.delete(request);
      let response = await fetch(request);
      if (response.ok && isPageResponse(response)) {
        try { response = await fetch(new Request(request, { cache: "reload" })); } catch { /* keep the first answer */ }
      }
      if (response.ok && !isPageResponse(response)) cache.put(request, response.clone());
      return response;
    }
    try {
      const response = await fetch(request);
      if (response.ok && (request.mode === "navigate" || response.type === "basic")) {
        cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
      if (cached) return cached;
      if (request.mode === "navigate") {
        const shell = await cache.match(appBase(), { ignoreSearch: true });
        if (shell) return shell;
      }
      throw error;
    }
  })());
});

// ---- The small store the app and this worker share (ui/web-push.js writes it) ------------------
// "mirror": names and flags for wording pushes (never keys, never message text); "badge": the app
// icon's count; "focus": the chat / group / room on screen; "pendingClick": a tap that had to open
// the app, picked up once the app has booted; "webPush": the VAPID key a renewal subscribes with.
const PUSH_DB = "kachat-push";
const PUSH_STORE = "kv";
function pushDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PUSH_DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(PUSH_STORE)) request.result.createObjectStore(PUSH_STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function kvGet(key) {
  const db = await pushDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(PUSH_STORE, "readonly").objectStore(PUSH_STORE).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
async function kvSet(key, value) {
  const db = await pushDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PUSH_STORE, "readwrite");
      tx.objectStore(PUSH_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}
function iconUrl() { return `${appBase()}icons/icon-192.png`; }
async function windowClients() {
  try { return await self.clients.matchAll({ type: "window", includeUncontrolled: true }); } catch { return []; }
}

// A push. It ALWAYS ends in a showNotification: Safari revokes a subscription whose pushes show
// nothing, and Chrome shows its own "updated in the background" line instead. What iOS would not
// show at all (your own message, a blocked sender, the chat you are reading) is shown silently
// under a throwaway tag and closed at once.
self.addEventListener("push", (event) => {
  event.waitUntil(handlePush(event));
});

async function handlePush(event) {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; }
  catch { try { payload = { body: event.data ? event.data.text() : "" }; } catch { payload = {}; } }
  let mirror = {};
  try { mirror = (await kvGet("mirror")) || {}; } catch { mirror = {}; }
  // Notifications switched off in the app since this subscription was made: shown and closed (the
  // app unregisters on the next start; this covers the pushes already on their way).
  const switchedOff = mirror.enabled === false;
  let mapped;
  try {
    let pictures = {};
    try { pictures = (await kvGet("pictures")) || {}; } catch { pictures = {}; }
    mapped = self.KaChatPushMap.notificationFromPush(payload, mirror, { icon: iconUrl(), pictures });
  } catch {
    mapped = { title: String(payload.title || "K"), options: { body: String(payload.body || "New notification"), tag: "kachat-push", icon: iconUrl(), data: { route: { kind: "tab", tab: "chats" }, key: "", push: true } }, badge: null, suppress: false };
  }
  // Show in Notifications (K 9ca47639): what the setting allows, before anything shows it
  try { self.KaChatPushMap.applyPreview(mapped, mirror.preview, iconUrl()); } catch { /* as mapped */ }
  let suppress = Boolean(mapped.suppress) || switchedOff;
  // Kept quiet by Who Can Message You?: filed for the app, which rings once it knows their name.
  if (mapped.hiddenRequest && !switchedOff) {
    try { await kvSet("hiddenRequests", self.KaChatPushMap.noteHiddenRequest(await kvGet("hiddenRequests"), mirror.account, mapped.hiddenRequest)); } catch { /* the app finds them on its own sync */ }
  }
  const clients = await windowClients();
  const appInFront = clients.some((client) => client.focused && client.visibilityState === "visible");
  // A raw group push while the app is in front (K bdf29425): the app reads that message and
  // banners it with its text, so this worker's "New group message" is held back. Not noted as
  // arrived either, or the app would think its push came and not banner it.
  let heldForApp = false;
  try { heldForApp = !suppress && appInFront && Boolean(self.KaChatPushMap?.holdsBackWhileOpen(payload)); } catch { heldForApp = false; }
  if (heldForApp) suppress = true;
  // Every push is noted for half an hour (K b0f0a4e6 push_arrivals_v1): the open app never banners
  // a message whose push already came, the one clicked to open it above all; and the second of a
  // KaPost tip's two pushes (a payment and a "tipped your post", the same txid) is quiet.
  if (!heldForApp) {
    try {
      const seenBefore = await self.KaChatPushMap.recordPushArrival(payload, kvGet, kvSet);
      if (seenBefore && self.KaChatPushMap.isTipPush(payload, mapped)) {
        mapped.options.silent = true;
        mapped.options.renotify = false;
        mapped.badge = null;
      }
    } catch { /* nothing noted: the app may banner it once more */ }
  }
  // One ring per burst from a sender or group (iOS part_push_bursts, sw-push.js).
  if (!suppress) {
    try {
      const burstKey = self.KaChatPushMap.partBurstKey(payload);
      if (burstKey) {
        const now = Date.now();
        const bursts = (await kvGet("bursts")) || {};
        self.KaChatPushMap.applyPartBurst(mapped, bursts[burstKey], now);
        bursts[burstKey] = now;
        for (const key of Object.keys(bursts)) if (now - Number(bursts[key]) > self.KaChatPushMap.PART_BURST_MS) delete bursts[key];
        await kvSet("bursts", bursts);
      }
      // a gift request rings at most once every 30 minutes (sw-push.js giftRequestRings)
      const giftNow = Date.now(), rings = self.KaChatPushMap.giftRequestRings(payload, await kvGet("giftRequestRangAt"), giftNow);
      if (rings === true) await kvSet("giftRequestRangAt", giftNow);
      else if (rings === false) { mapped.options = { ...mapped.options, silent: true, renotify: false }; mapped.badge = null; }
    } catch { /* ring */ }
  }
  // Open pages fetch straight away rather than at their next poll.
  let tip = false;
  try { tip = Boolean(self.KaChatPushMap?.receivedPush(payload, null)?.isTip); } catch { /* not a tip */ }
  for (const client of clients) {
    try { client.postMessage({ type: "kachat:push", data: { type: String(payload.type || ""), txId: String(payload.tx_id || ""), channel: String(payload.channel || ""), ...(tip ? { tip } : {}) } }); } catch { /* best-effort */ }
  }
  // The stream you are looking at, in a focused window, does not ring (iOS willPresent).
  if (!suppress && appInFront) {
    try {
      const focus = await kvGet("focus");
      const key = self.KaChatPushMap?.routeKey(mapped.options?.data?.route);
      if (key && focus && focus.key === key && Date.now() - Number(focus.at || 0) < 12 * 3600 * 1000) suppress = true;
    } catch { /* ring */ }
  }
  // A room push with the app in front (K 961fc05a "room push waits for its message"): the open app
  // fetches that room's message first, so the Public Chats list and the room have it when this
  // shows - at most ROOM_PUSH_WAIT_MS later, never the other way round.
  if (!suppress && appInFront) {
    let waits = false;
    try { waits = Boolean(self.KaChatPushMap?.roomPushWaitsForApp(payload)); } catch { waits = false; }
    if (waits) await askOpenAppToFetchRoom(clients, payload);
  }
  // Kaspa received with K in front (K f4e704f4): K's own banner, not the system's. The app says whether it drew it.
  if (!suppress && appInFront) {
    let received = null;
    try { received = self.KaChatPushMap?.receivedPush(payload, mirror) || null; } catch { received = null; }
    if (received && await askOpenApp(clients, "kachat:received-push", { ...received, silent: Boolean(mapped.options?.silent), route: mapped.options?.data?.route || null }, 1500)) suppress = true;
  }
  if (suppress) {
    const tag = `kachat-quiet-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await self.registration.showNotification(mapped.title || "K", { body: "", tag, silent: true, icon: iconUrl(), data: { quiet: true } });
    try { for (const note of await self.registration.getNotifications({ tag })) note.close(); } catch { /* it goes with the next one */ }
    return;
  }
  const options = { icon: iconUrl(), ...mapped.options };
  // The same message is already on screen, shown by the open app with its real text: keep that one.
  try {
    const key = options.data?.key;
    const existing = key ? (await self.registration.getNotifications({ tag: options.tag })).find((note) => note.data?.key === key) : null;
    // A tip's "Received a tip" wording replaces its payment's "Sent you", quietly (K b0f0a4e6).
    if (existing && options.data?.tip) { options.silent = true; options.renotify = false; mapped.badge = null; }
    else if (existing) {
      await self.registration.showNotification(existing.title, { body: existing.body, tag: existing.tag, icon: existing.icon || iconUrl(), silent: true, data: existing.data });
      return;
    }
  } catch { /* show ours */ }
  if (mapped.badge != null) {
    try {
      let count = typeof mapped.badge === "number" ? mapped.badge : (Number(await kvGet("badge")) || 0) + 1;
      count = Math.max(0, Math.min(count, 99999));
      await kvSet("badge", count);
      if (self.navigator?.setAppBadge) await self.navigator.setAppBadge(count);
    } catch { /* the badge is a nicety */ }
  }
  if (!options.tag) delete options.renotify;
  await self.registration.showNotification(mapped.title || "K", options);
}

/** Asks the app's windows in front (ui/web-push.js answers `{ shown }` on the port). True when one of them said it showed
 *  it; false after `wait` ms, or with none to ask. */
function askOpenApp(clients, type, data, wait) {
  const front = clients.filter((client) => client.focused && client.visibilityState === "visible");
  if (!front.length || typeof MessageChannel !== "function") return Promise.resolve(false);
  return new Promise((resolve) => {
    setTimeout(() => resolve(false), wait);
    for (const client of front) {
      try {
        const port = new MessageChannel();
        port.port1.onmessage = (event) => { if (event.data?.shown) resolve(true); };
        client.postMessage({ type, data }, [port.port2]);
      } catch { /* that window can't be asked */ }
    }
  });
}

/** Asks the app's windows in front to fetch a pushed room message (ui/web-push.js answers
 *  "kachat:room-push" on the port once the room has it or it gave up). Resolves on the first answer,
 *  or after the wait, whichever comes first. */
function askOpenAppToFetchRoom(clients, payload) {
  const front = clients.filter((client) => client.focused && client.visibilityState === "visible");
  if (!front.length || typeof MessageChannel !== "function") return Promise.resolve();
  const wait = Number(self.KaChatPushMap?.ROOM_PUSH_WAIT_MS) || 4000;
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    // a little over the app's own limit, so its answer (not this timer) normally ends the wait
    setTimeout(finish, wait + 500);
    let asked = 0;
    for (const client of front) {
      try {
        const port = new MessageChannel();
        port.port1.onmessage = finish;
        client.postMessage({ type: "kachat:room-push", data: { channel: String(payload.channel || ""), txId: String(payload.tx_id || "") } }, [port.port2]);
        asked += 1;
      } catch { /* that window can't be asked */ }
    }
    if (!asked) finish();
  });
}

// The subscription was renewed or revoked by the browser. Subscribe again with the same server key
// and leave a note: the app re-registers the new endpoint (signed with the wallet key, which this
// worker never has) and removes the old one the next time it runs, or right now if it is open.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    let subscription = event.newSubscription || null;
    try {
      if (!subscription) {
        const config = await kvGet("webPush");
        if (config?.vapidKey) {
          const raw = atob(String(config.vapidKey).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(config.vapidKey).length / 4) * 4, "="));
          const key = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
          subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        }
      }
    } catch { /* the app subscribes on its next start */ }
    try {
      await kvSet("subscriptionChanged", { oldEndpoint: event.oldSubscription?.endpoint || null, endpoint: subscription?.endpoint || null, at: Date.now() });
    } catch { /* the app notices the endpoint differs anyway */ }
    for (const client of await windowClients()) {
      try { client.postMessage({ type: "kachat:push-subscription-changed" }); } catch { /* best-effort */ }
    }
  })());
});

// A tap on a worker-shown notification: focus the app (or open it) and tell it what was tapped,
// so it can open the chat / tab the notification was about (ui/app.js listens for this). An app
// that had to be opened cannot hear a message yet, so the tap also waits in the store until the
// app has booted and asks for it.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if (data.quiet) return;
  event.waitUntil((async () => {
    const all = await windowClients();
    let client = all.find((c) => c.visibilityState === "visible" && "focus" in c) || all.find((c) => "focus" in c) || null;
    if (client) {
      try { client = (await client.focus()) || client; } catch { /* focus can be refused */ }
      try { client.postMessage({ type: "kachat:notification-click", data }); } catch { /* best-effort */ }
      return;
    }
    try { await kvSet("pendingClick", { data, at: Date.now() }); } catch { /* opens on its own screen */ }
    if (self.clients.openWindow) {
      try { await self.clients.openWindow(appBase()); } catch { /* nothing to open */ }
    }
  })());
});
