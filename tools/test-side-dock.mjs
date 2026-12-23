// A computer's sidebar (owner, 2026-12-23): one panel that is always open, every screen by its name, with the pages
// fitted beside it. ui/side-dock.js slides its bright pill, ui/side-dock.css draws it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { placeDockPill } from "../ui/side-dock.js";
import { RAIL_ORDER, DOCK_FOOT, dockGroups, hubAwareDockLayout } from "../ui/dock-arrangement.js";
import { WALLET_ONLY_DOCK } from "../ui/account-kind.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const css = read("ui/side-dock.css"), app = read("ui/app.js"), html = read("index.html"), styles = read("ui/styles.css");

const classes = () => { const set = new Set(); return { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c), toggle: (c, on) => { if (on) set.add(c); else set.delete(c); } }; };

test("the bright pill sits behind the open screen, one part of the sidebar at a time", () => {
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
  assert.deepEqual(dockGroups(hubAwareDockLayout(true, { order: ["apps", "portfolio", "chess"] }).dock), []);
  assert.deepEqual(dockGroups(WALLET_ONLY_DOCK), []);
  assert.deepEqual([...DOCK_FOOT], RAIL_ORDER.slice(-2));
});

test("a computer's only: from 860px, and a phone's bar sees just the buttons", () => {
  assert.match(css, /\.dock-panel, \.dock-brand, \.dock-group, \.dock-pill, \.dock-account-name, \.dock-connection \{ display: none; \}\s*\.dock-main, \.dock-list, \.dock-foot \{ display: contents; \}/);
  for (const [query] of css.matchAll(/@media [^{]+/g)) assert.match(query, /min-width: 860px|prefers-reduced-motion/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /html\[data-theme="light"\] #side-dock \{/);
});

test("always open: nothing opens or closes it, and the names are simply there", () => {
  for (const text of [css, app, html, read("ui/side-dock.js")]) assert.doesNotMatch(text, /dock-open|wireDockOpening|data-dock-brand/);
  assert.doesNotMatch(css, /sidebar-tab > span:last-child[^{]*\{[^}]*opacity: 0/);
  assert.match(html, /<div class="dock-brand" aria-hidden="true">/); // K's globe is no longer a button
});

test("the pages have its whole width, so nothing is ever under it", () => {
  assert.match(styles, /:root \{ --rail-w: 250px; --dock-inset: 0px; --sidebar-w: clamp\(312px, max\(34%, min\(372px, 44%\)\), 620px\); \}/);
  assert.match(styles, /@media \(min-width: 860px\) and \(max-width: 1099px\) \{ :root \{ --rail-w: 212px; \} \}/);
  assert.match(css, /width: calc\(var\(--rail-w\) - 24px\);/); // 12px at the window's edge, 12px before the page
  assert.match(styles, /\.kachat-shell \{ margin-left: var\(--rail-w\); width: calc\(100% - var\(--rail-w\)\); \}/);
  assert.match(styles, /:is\(\.claim-gift-toast, \.copy-toast, \.app-update-pill, \.vault-hold-banner-host, \.tv-hold-banner\) \{ left: calc\(50% \+ var\(--rail-w, 0px\) \/ 2\); \}/);
  assert.match(read("ui/wide-layout.css"), /@media \(min-width: 1240px\) \{/); // side by side only where both sides have room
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
