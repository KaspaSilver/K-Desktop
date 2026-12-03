// Owner, 2026-11-26: desktop.kachat.app showed the bare page, unstyled. Cloudflare answers a built
// file it doesn't have yet (just after a deploy) with the app's page (200, text/html), and
// public/_headers marks /assets/* immutable, so the browser and the service worker kept the page
// under the stylesheet's name. The worker never keeps or serves a page as a built file, and the
// page repairs itself when its styles are missing: it waits until the files have really arrived, then
// reloads (owner, 2026-12-02: it reloaded once too early and stayed bare).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (...parts) => readFileSync(new URL(`../${parts.join("/")}`, import.meta.url), "utf8");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

const page = () => new Response("<!doctype html><title>K</title>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
const css = () => new Response(":root{--dock-inset:124px}", { status: 200, headers: { "content-type": "text/css" } });

/** sw.js's fetch handler, run against a fake cache and network. */
function loadWorker({ network }) {
  const store = new Map();
  const cache = {
    match: async (req) => store.get(typeof req === "string" ? req : req.url)?.clone() ?? undefined,
    put: async (req, res) => { store.set(req.url, res); },
    delete: async (req) => store.delete(req.url),
  };
  const listeners = {};
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: new URL("https://desktop.kachat.app/sw.js"),
    registration: { scope: "https://desktop.kachat.app/" },
    skipWaiting() {},
  };
  const sandbox = {
    self, URL, Request, Response, console,
    importScripts() {},
    caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    fetch: async (req) => network(req),
  };
  vm.runInNewContext(read("public", "sw.js"), sandbox);
  const run = async (url) => {
    let answer = null;
    listeners.fetch({ request: new Request(url), respondWith: (p) => { answer = p; } });
    return answer;
  };
  return { run, store };
}

await test("the worker's cache is a new one (v3), so v2's bad copies go on activate", () => {
  assert.match(read("public", "sw.js"), /const CACHE = "kachat-shell-v3";/);
});

await test("a page answered for a built file is asked for again past the browser's cache, never kept", async () => {
  const asked = [];
  let cssReady = false;
  const { run, store } = loadWorker({ network: async (req) => { asked.push(req.cache); return cssReady && req.cache === "reload" ? css() : page(); } });
  const url = "https://desktop.kachat.app/assets/index-abc.css";
  // the file isn't at this Cloudflare location yet: the page, both times, and nothing is kept
  let res = await run(url);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.deepEqual(asked, ["default", "reload"]);
  assert.equal(store.size, 0, "a page is never kept as a built file");
  // it arrives: the browser's cache still has the page, the second ask gets the stylesheet
  cssReady = true;
  res = await run(url);
  assert.equal(await res.text(), ":root{--dock-inset:124px}");
  assert.equal(store.size, 1);
  // and it's served from the worker after that
  asked.length = 0;
  assert.equal(await (await run(url)).text(), ":root{--dock-inset:124px}");
  assert.deepEqual(asked, []);
});

await test("a page already kept under a built file's name (an older worker's) is dropped and fetched again", async () => {
  const { run, store } = loadWorker({ network: async () => css() });
  const url = "https://desktop.kachat.app/assets/index-abc.css";
  store.set(url, page());
  assert.equal(await (await run(url)).text(), ":root{--dock-inset:124px}");
  assert.match(store.get(url).headers.get("content-type"), /text\/css/);
});

/** public/asset-repair.js in a page, with a clock it can be moved along by. `serve(path)` answers
 *  "page:<files>" for the page, "ok" for a file that's there, anything else for one that isn't. */
function loadRepair({ own, serve, styles = false, session = new Map(), readyState = "complete", now = { t: 1_000_000_000 }, cacheNames = [] }) {
  const log = [], timers = [], listeners = {}, said = [];
  const el = () => ({ style: {}, children: [], setAttribute() {}, appendChild(c) { this.children.push(c); }, get firstChild() { return this.children[0]; }, get lastChild() { return this.children.at(-1); }, set textContent(v) { this.text = v; said.push(v); } });
  const origin = "https://desktop.kachat.app";
  const sandbox = {
    URL, Promise, Number, String, JSON, Math, console,
    Date: { now: () => now.t },
    location: { href: `${origin}/?room=dev#x`, origin, reload: () => log.push("reload") },
    document: {
      documentElement: {}, readyState, body: el(), createElement: el,
      querySelectorAll: () => own.map((path) => (path.endsWith(".js") ? { src: origin + path } : { href: origin + path })),
    },
    getComputedStyle: () => ({ getPropertyValue: () => (styles ? " 124px" : "") }),
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v) },
    caches: { keys: async () => cacheNames, delete: async (name) => { log.push(`delete ${name}`); return true; } },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      log.push(`${path} ${init.cache}`);
      const answer = serve(path);
      if (answer.startsWith("page:")) return new Response(answer.slice(5).split(",").map((f) => `<link href="${f}">`).join(""), { headers: { "content-type": "text/html" } });
      return answer === "ok" ? css() : answer === "html" ? page() : new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
    },
    setTimeout: (fn, ms) => { timers.push({ fn, at: now.t + (ms || 0) }); },
  };
  sandbox.window = { addEventListener: (type, fn, capture) => { listeners[type] = { fn, capture }; }, caches: sandbox.caches };
  vm.runInNewContext(read("public", "asset-repair.js"), sandbox);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  /** Runs what's due within `ms`, one timer at a time. */
  const run = async (ms) => {
    const until = now.t + ms;
    await settle();
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > until) break;
      const next = timers.shift();
      now.t = Math.max(now.t, next.at);
      next.fn();
      await settle();
    }
    now.t = until;
  };
  return { log, listeners, said, session, now, run, reloads: () => log.filter((line) => line === "reload").length };
}
const CSS = "/assets/index-abc.css", JS = "/assets/index-abc.js";

await test("missing styles: caches emptied first, the page and its files fetched past the cache, then one reload", async () => {
  const env = loadRepair({ own: [CSS, JS], cacheNames: ["kachat-shell-v2"], serve: (path) => (path === "/" ? `page:${CSS},${JS}` : "ok") });
  env.listeners.load.fn();
  await env.run(100);
  assert.deepEqual(env.log, ["delete kachat-shell-v2", "/ no-store", `${CSS} reload`, `${JS} reload`, "reload"]);
  // styles present: nothing at all
  const fine = loadRepair({ own: [CSS], styles: true, serve: () => "ok" });
  fine.listeners.load.fn();
  await fine.run(60_000);
  assert.deepEqual(fine.log, []);
});

await test("the file not there yet: it keeps looking, says K is updating, and reloads only once it has arrived (2026-12-02)", async () => {
  let ready = false;
  const env = loadRepair({ own: [CSS, JS], serve: (path) => (path === "/" ? `page:${CSS},${JS}` : path === CSS && !ready ? "404" : "ok") });
  env.listeners.load.fn();
  await env.run(15_000);
  assert.equal(env.reloads(), 0, "never a reload into the same missing file");
  assert.ok(env.log.filter((line) => line === `${CSS} reload`).length >= 5, "asked for again every couple of seconds");
  assert.equal(env.log.filter((line) => line === `${JS} reload`).length, 1, "a file that arrived isn't downloaded again");
  assert.equal(env.said[0], "K is updating");
  ready = true;
  await env.run(3000);
  assert.equal(env.reloads(), 1);
  // the app's page under the file's name is not the file
  const html = loadRepair({ own: [CSS], serve: (path) => (path === "/" ? `page:${CSS}` : "html") });
  html.listeners.load.fn();
  await html.run(10_000);
  assert.equal(html.reloads(), 0);
});

await test("a newer release's page: its own files count, not the ones this page asked for", async () => {
  const env = loadRepair({ own: ["/assets/old.css"], serve: (path) => (path === "/" ? `page:${CSS},${JS}` : path === "/assets/old.css" ? "404" : "ok") });
  env.listeners.error.fn({ target: { tagName: "LINK", href: "https://desktop.kachat.app/assets/old.css" } });
  await env.run(100);
  assert.equal(env.reloads(), 1);
  assert.ok(!env.log.includes("/assets/old.css reload"));
});

await test("never a reload loop: longer and longer between reloads, six at most, then it says so", async () => {
  const session = new Map(), now = { t: 1_000_000_000 };
  const waits = [];
  let last = null, env = null;
  for (let i = 0; i < 8; i += 1) {
    env = loadRepair({ own: [CSS], session, now, serve: (path) => (path === "/" ? `page:${CSS}` : "ok") });
    env.listeners.load.fn();
    const before = now.t;
    while (!env.reloads() && now.t - before < 120_000) await env.run(1000);
    if (!env.reloads()) break;
    if (last !== null) waits.push(Math.round((now.t - last) / 1000));
    last = now.t;
  }
  assert.equal(waits.length, 5, "six reloads");
  waits.forEach((wait, i) => assert.ok(Math.abs(wait - [5, 15, 45, 60, 60][i]) <= 1, `${waits}`));
  assert.equal(env.said.at(-2), "K couldn't load");
  // with nowhere to count them there are none
  const blocked = loadRepair({ own: [CSS], session: { get() { throw new Error("blocked"); }, set() { throw new Error("blocked"); } }, serve: () => "ok" });
  blocked.listeners.load.fn();
  await blocked.run(60_000);
  assert.deepEqual(blocked.log, []);
});

await test("it stops looking after ten minutes and says so", async () => {
  const env = loadRepair({ own: [CSS], serve: (path) => (path === "/" ? `page:${CSS}` : "404") });
  env.listeners.load.fn();
  await env.run(11 * 60_000);
  assert.equal(env.reloads(), 0);
  assert.equal(env.said.at(-2), "K couldn't load");
  const asked = env.log.length;
  await env.run(60_000);
  assert.equal(env.log.length, asked);
});

await test("a built script that fails to load repairs too, with no note over K in use", async () => {
  const env = loadRepair({ own: [JS], styles: true, serve: (path) => (path === "/" ? `page:${JS}` : "ok") });
  assert.equal(env.listeners.error.capture, true, "caught on the way down: resource errors don't bubble");
  // someone else's script, or not a built file: nothing
  env.listeners.error.fn({ target: { tagName: "SCRIPT", src: "https://desktop.kachat.app/browser-check.js" } });
  env.listeners.error.fn({ target: { tagName: "SCRIPT", src: "https://elsewhere.example/assets/a.js" } });
  env.listeners.error.fn({ target: { tagName: "IMG", src: "https://desktop.kachat.app/assets/x.png" } });
  await env.run(1000);
  assert.deepEqual(env.log, []);
  // a file the app loads later on counts as well as the page's own
  env.listeners.error.fn({ target: { tagName: "LINK", href: "https://desktop.kachat.app/assets/later.js" } });
  await env.run(1000);
  assert.deepEqual(env.log, ["/ no-store", `${JS} reload`, "/assets/later.js reload", "reload"]);
  assert.deepEqual(env.said, []);
});

await test("Cloudflare: a built file that isn't there is a 404 nothing keeps, never the page", async () => {
  const { onRequest } = await import("../functions/assets/_middleware.js");
  const pageRes = await onRequest({ next: async () => new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=31536000, immutable" } }) });
  assert.equal(pageRes.status, 404);
  assert.equal(pageRes.headers.get("cache-control"), "no-store");
  const real = new Response("x", { status: 200, headers: { "content-type": "application/javascript" } });
  assert.equal(await onRequest({ next: async () => real }), real, "a real file passes through untouched");
  const notModified = new Response(null, { status: 304 });
  assert.equal(await onRequest({ next: async () => notModified }), notModified);
});

await test("the page loads the repair script before the app", () => {
  const html = read("index.html");
  assert.ok(html.indexOf('<script src="/asset-repair.js"></script>') > 0);
  assert.ok(html.indexOf('<script src="/asset-repair.js"></script>') < html.indexOf('<link rel="stylesheet" href="./ui/styles.css'));
});

console.log(`asset repair: ${passed} passed`);
