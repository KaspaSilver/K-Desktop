// Desktop only (owner, 2026-12-22): on a computer no screen should look like a phone standing in the middle of the
// window. ui/wide-layout.css gives every tab one page frame from 860px up, Settings shows its list beside the open
// page, and a menu opens under a button at the top of the page. A phone keeps every screen as it was.
//
//   node tools/test-wide-layout.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const css = read("ui/wide-layout.css").replace(/\/\*[\s\S]*?\*\//g, ""), app = read("ui/app.js"), menu = read("ui/action-menu.js");
const fnSource = (src, name) => { const i = src.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return src.slice(i, src.indexOf("\n}\n", i) + 2); };

test("every wide rule is inside a media query of 860px or more, so a phone never sees one", () => {
  const top = []; let depth = 0, text = "";
  for (const char of css) {
    if (char === "{") { if (depth === 0) top.push(text.trim()); depth += 1; text = ""; }
    else if (char === "}") { depth -= 1; text = ""; }
    else text += char;
  }
  assert.equal(depth, 0);
  assert.ok(top.length >= 2);
  for (const query of top) {
    assert.match(query, /^@media /);
    for (const part of query.slice(7).split(",")) assert.ok(Number(/min-width: (\d+)px/.exec(part)?.[1]) >= 860, part);
  }
});

test("the wide sheet is the last one app.js imports", () => {
  const sheets = [...app.matchAll(/^import "\.\/([\w-]+\.css)";/gm)].map((m) => m[1]);
  assert.equal(sheets.at(-1), "wide-layout.css");
});

test("the bar and the screens share the page's edges", () => {
  assert.match(css, /--page-edge: max\(var\(--page-pad\)/);
  for (const screen of [".app-topbar", ".profile-screen", ".apps-tab-screen", ".kaposts-feed-head", ".settings-large-title"]) assert.ok(css.includes(screen), screen);
});

test("your own Profile is one centred column, as anyone else's", () => {
  assert.match(css, /body:is\(\[data-app-tab="kaposts"\], \[data-app-tab="profile"\]\) \{ --page-w: 920px; \}/);
  assert.ok(!css.includes("kaposts-root-profile"), "the card is over the posts, not beside them");
});

test("Settings: list and page side by side only as the dock's Settings on a wide window", () => {
  const split = fnSource(app, "settingsSplit");
  assert.match(split, /wideLayoutMedia\.matches && document\.body\.classList\.contains\("settings-tab"\) && !settingsScreenEl\?\.classList\.contains\("app-only"\)/);
  const category = fnSource(app, "showSettingsCategory");
  assert.match(category, /settingsHubEl\.hidden = inCategory && !settingsSplit\(\)/);
  assert.match(category, /if \(settingsSplit\(\) && !Number\.isInteger\(index\)\) index =/);
  assert.match(fnSource(app, "showSettingsSubscreen"), /settingsHubEl\.hidden = !settingsSplit\(\)/);
  assert.match(fnSource(app, "setSettingsBackBar"), /if \(split\) visible = false;/);
});

test("a menu opens under its button only near the top of a wide window", () => {
  assert.match(menu, /const below = window\.innerWidth >= 860 && at\.top < window\.innerHeight \/ 3;/);
  assert.match(menu, /classList\.toggle\("opens-below", below\)/);
  // right to left the button is on the left, clear of the balance, and its menu lines up with it there
  assert.match(menu, /below \? \(document\.documentElement\.dir === "rtl" \? at\.left : at\.right - fit\)/);
  assert.match(css, /html\[dir="rtl"\] body \.wallet-transact \{ right: auto !important; left: calc\(var\(--rail-w\) \+ var\(--page-edge\)\); \}/);
});

test("Receive's Back is at the left of its title", () => {
  assert.match(read("ui/styles.css"), /\.chatting-address-header:has\(\[data-chatting-address-title\]:not\(\[hidden\]\)\) > \[data-close-chatting-address\] \{ margin-right: auto; \}/);
});

// Owner, 2026-12-29: New Post opens with a full page to write on, and "Show N new posts" was squashed flat.
test("New Post opens tall on a computer, and the window never outgrows the screen", () => {
  const from860 = css.slice(css.indexOf("@media (min-width: 860px) {"), css.indexOf("@media (min-width: 860px) and"));
  assert.ok(from860.includes(".kaposts-composer-input"), "from 860px up, not only on the widest windows");
  assert.match(css, /\.kaposts-composer \{ max-height: calc\(100dvh - 44px\); overflow-y: auto; \}/);
  assert.match(css, /\.kaposts-composer > \* \{ flex: none; \}/);
  assert.match(css, /\.kaposts-composer > \.kaposts-composer-input \{ flex: 0 1 auto; height: 486px; \}/);
  assert.match(read("ui/styles.css"), /\.kaposts-composer-input \{\s*min-height: 140px;/);
});

test("the names an @ offers open by the line being typed in a tall field, and above it when there is no room below", () => {
  const mentions = read("ui/username-mentions.js");
  assert.match(mentions, /rect\.height > 200 \? caretLine\(textarea, rect\) : rect/);
  assert.match(mentions, /below \+ height > window\.innerHeight - 8 && line\.top - 4 - height >= 8 \? line\.top - 4 - height : below/);
});

test("Show N new posts keeps its own height inside its zero-height holder", () => {
  const holder = /\.kaposts-new-pill-holder \{([^}]*)\}/.exec(read("ui/styles.css"))[1];
  assert.match(holder, /height: 0;/);
  assert.match(holder, /align-items: flex-start;/);
});

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
