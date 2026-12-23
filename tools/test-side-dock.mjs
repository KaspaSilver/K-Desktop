// A computer's dock (owner, 2026-12-23): slim glass at rest that opens into the named sidebar while the mouse is over
// it. ui/side-dock.js opens and closes it, ui/side-dock.css draws both shapes with every icon in the same place.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wireDockOpening, placeDockPill, DOCK_OPEN_DELAY_MS, DOCK_CLOSE_DELAY_MS } from "../ui/side-dock.js";
import { RAIL_ORDER, DOCK_FOOT, dockGroups, hubAwareDockLayout } from "../ui/dock-arrangement.js";
import { WALLET_ONLY_DOCK } from "../ui/account-kind.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const css = read("ui/side-dock.css"), app = read("ui/app.js"), html = read("index.html"), styles = read("ui/styles.css");

const classes = () => { const set = new Set(); return { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c), toggle: (c, on) => { if (on) set.add(c); else set.delete(c); } }; };
function rig() {
  let now = 0; let timers = []; let id = 0;
  const target = (extra) => { const on = {}; return { on, addEventListener: (type, fn) => { (on[type] ||= []).push(fn); }, fire(type, event = {}) { for (const fn of on[type] || []) fn({ pointerType: "mouse", stopPropagation() {}, target: this, ...event }); }, ...extra }; };
  const globe = { attributes: {}, setAttribute(k, v) { this.attributes[k] = v; }, contains: (el) => el === globe };
  const item = {};
  const state = { keyboard: false };
  const nav = target({ classList: classes(), contains: (el) => el === nav || el === globe || el === item,
    querySelector: (q) => q === "[data-dock-brand]" ? globe : q === ":focus-visible" && state.keyboard ? item : null });
  const doc = target({});
  const dock = wireDockOpening(nav, { doc, setTimer: (fn, ms) => { timers.push({ id: ++id, at: now + ms, fn }); return id; }, clearTimer: (t) => { timers = timers.filter((x) => x.id !== t); } });
  const pass = (ms) => { now += ms; const due = timers.filter((t) => t.at <= now); timers = timers.filter((t) => t.at > now); due.forEach((t) => t.fn()); };
  return { nav, doc, dock, globe, item, state, pass };
}

test("the mouse over it opens it, and moving away closes it", () => {
  const { nav, dock, globe, pass } = rig();
  nav.fire("pointerenter"); assert.equal(dock.isOpen(), false);
  pass(DOCK_OPEN_DELAY_MS); assert.equal(dock.isOpen(), true); assert.equal(globe.attributes["aria-expanded"], "true");
  nav.fire("pointerleave"); assert.equal(dock.isOpen(), true);
  pass(DOCK_CLOSE_DELAY_MS); assert.equal(dock.isOpen(), false); assert.equal(globe.attributes["aria-expanded"], "false");
});

test("passing over it doesn't open it, slipping off and back doesn't close it, a click leaves it open", () => {
  const { nav, dock, item, pass } = rig();
  nav.fire("pointerenter"); pass(DOCK_OPEN_DELAY_MS - 20); nav.fire("pointerleave"); pass(1000); assert.equal(dock.isOpen(), false);
  nav.fire("pointerenter"); pass(DOCK_OPEN_DELAY_MS); nav.fire("pointerleave"); pass(DOCK_CLOSE_DELAY_MS - 20); nav.fire("pointerenter"); pass(1000);
  assert.equal(dock.isOpen(), true);
  nav.fire("pointerdown", { target: item }); nav.fire("click", { target: item, detail: 1 }); pass(1000); assert.equal(dock.isOpen(), true);
});

test("the keyboard opens it and Escape closes it; a focus left by a click doesn't hold it open", () => {
  const { nav, dock, state, pass } = rig();
  nav.fire("focusin"); assert.equal(dock.isOpen(), false);
  state.keyboard = true; nav.fire("focusin"); assert.equal(dock.isOpen(), true);
  nav.fire("keydown", { key: "Escape" }); assert.equal(dock.isOpen(), false);
  nav.fire("focusin"); nav.fire("focusout", { relatedTarget: null }); pass(0); assert.equal(dock.isOpen(), false);
});

test("on a touch screen the globe opens it, and a tap on an item or outside closes it", () => {
  const { nav, doc, dock, globe, item, pass } = rig();
  nav.fire("pointerenter", { pointerType: "touch" }); pass(1000); assert.equal(dock.isOpen(), false);
  const tap = (target) => { nav.fire("pointerdown", { pointerType: "touch", target }); nav.fire("click", { target, detail: 1 }); };
  tap(globe); assert.equal(dock.isOpen(), true);
  tap(item); assert.equal(dock.isOpen(), false);
  tap(globe); doc.fire("pointerdown", { pointerType: "touch", target: {} }); assert.equal(dock.isOpen(), false);
});

test("the bright pill sits behind the open screen, one part of the dock at a time", () => {
  const part = (item) => { const pill = { style: {}, classList: classes() }; pill.parentElement = { querySelector: () => item.now }; return pill; };
  const list = { now: { offsetTop: 62 } }, foot = { now: null };
  const a = part(list), b = part(foot), nav = { querySelectorAll: () => [a, b] };
  placeDockPill(nav);
  assert.equal(a.style.transform, "translateY(62px)"); assert.ok(a.classList.contains("on") && a.classList.contains("jump")); assert.ok(!b.classList.contains("on"));
  list.now = { offsetTop: 142 }; placeDockPill(nav); assert.ok(!a.classList.contains("jump"), "slides within its part");
  list.now = { offsetTop: 120 }; placeDockPill(nav, { slide: false }); assert.ok(a.classList.contains("jump"), "in place at once on a resize");
  list.now = null; foot.now = { offsetTop: 8 }; placeDockPill(nav); assert.ok(!a.classList.contains("on") && b.classList.contains("on"));
});

test("groups are named, but not when the person's own order mixes them or a wallet-only dock has too few", () => {
  assert.deepEqual(dockGroups(RAIL_ORDER), [{ name: "Chat", before: "chats" }, { name: "Money", before: "wallet" }, { name: "Play", before: "chess" }, { name: "Explore", before: "explorer" }]);
  assert.deepEqual(dockGroups(hubAwareDockLayout(true, { hidden: ["chess", "explorer"] }).dock).map((g) => [g.name, g.before]), [["Chat", "chats"], ["Money", "wallet"], ["Explore", "apps"]]);
  assert.deepEqual(dockGroups(hubAwareDockLayout(true, { order: ["kasshi", "portfolio", "chess"] }).dock), []);
  assert.deepEqual(dockGroups(WALLET_ONLY_DOCK), []);
  assert.deepEqual([...DOCK_FOOT], RAIL_ORDER.slice(-2));
});

test("a computer's only: from 860px, and a phone's bar sees just the buttons", () => {
  assert.match(css, /\.dock-panel, \.dock-brand, \.dock-group, \.dock-pill, \.dock-account-name, \.dock-connection \{ display: none; \}\s*\.dock-main, \.dock-list, \.dock-foot \{ display: contents; \}/);
  for (const [query] of css.matchAll(/@media [^{]+/g)) assert.match(query, /min-width: 860px|prefers-reduced-motion/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /html\[data-theme="light"\] #side-dock \{/);
});

test("opening moves nothing: the page keeps the resting dock's room and the icon has its own fixed place", () => {
  assert.match(styles, /:root \{ --rail-w: 88px; --dock-inset: 0px; \}/);
  assert.match(css, /--rest-w: 64px;/); // 12 at the window's edge + 64 + 12
  assert.match(css, /#side-dock \.sidebar-tab-icon \{ flex: 0 0 44px;/); // the resting width less the row's 10px sides
  assert.doesNotMatch(css, /dock-open[^{]*\{[^}]*--rail-w/);
  assert.match(css, /#side-dock \.dock-group \{ position: relative; flex: 0 0 var\(--group-h\);/);
});

test("the foot holds you, Settings and Log Out, with the account's name and the connection in words", () => {
  const nav = html.slice(html.indexOf('<nav class="sidebar-tabbar" id="side-dock"'), html.indexOf("</nav>", html.indexOf('id="side-dock"')));
  const foot = nav.slice(nav.indexOf("data-dock-foot"));
  assert.ok(foot.indexOf('data-app-tab="profile"') < foot.indexOf('data-app-tab="settings"') && foot.indexOf('data-app-tab="settings"') < foot.indexOf("data-dock-logout"));
  assert.match(app, /querySelectorAll\("\[data-dock-connection-label\]"\)\.forEach\(\(el\) => \{ el\.textContent = connectionDotLabel; \}\)/);
  // the name a screen goes by is never the account's
  assert.match(app, /:not\(\.sidebar-tab-badge\):not\(\.sidebar-tab-extra\)/);
  assert.match(app, /if \(label\.textContent !== name\) label\.textContent = name;/);
});
