// A private chat's chess game on a wide window fills it (owner 2026-12-22, Desktop only): the board on the left, the
// game's header, chat and message box down the right. A phone keeps the board over the chat. The chat opens and stays
// at its newest message, unless scrolled up.
//
//   node tools/test-chess-wide-layout.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const html = read("index.html"), css = read("ui/styles.css"), app = read("ui/app.js");
const fnSource = (name) => { const i = app.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return app.slice(i, app.indexOf("\n}\n", i) + 2); };
const start = css.indexOf("/* A private chat's game on a wide window fills it");
const wide = css.slice(start, css.indexOf("\n}\n", start));

test("the board, clocks and taken pieces are one box; the header, chat and message box are outside it", () => {
  const panel = html.slice(html.indexOf('<section class="chess-panel"'), html.indexOf("data-chess-promo hidden"));
  const play = panel.slice(panel.indexOf('<div class="chess-play">'), panel.indexOf('<div class="chess-chat"'));
  for (const part of ["data-chess-captured-top", "data-chess-clock-them", "data-chess-board>", "data-chess-clock-me", "data-chess-captured-bottom"]) assert.ok(play.includes(part), part);
  assert.equal((play.match(/<div\b/g) || []).length, (play.match(/<\/div>/g) || []).length, "closed before the chat");
  for (const part of ["data-chess-status", "data-chess-actions", "data-chess-composer"]) assert.ok(!play.includes(part), part);
});

test("a wide window: the whole of it, board left and chat right; a phone's layout is untouched", () => {
  assert.match(css, /\n\.chess-play \{ display: contents; \}/);
  assert.match(wide, /@media \(min-width: 860px\)/);
  assert.match(wide, /\.chess-overlay > \.chess-panel \{\s*width: 100%; height: 100%; max-width: none; max-height: none;/);
  assert.match(wide, /\.chess-play \{\s*grid-area: 1 \/ 1 \/ -1 \/ 2;[^}]*container-type: size;/);
  for (const part of ["header", "actions", "chat", "composer"]) assert.match(wide, new RegExp(`\\.chess-panel > \\.chess-${part} \\{ grid-area: \\d / 2;`), part);
  // this screen only: Chess Online's and the bots' boards share .chess-board and .chess-board-wrap
  for (const line of wide.split("\n").filter((text) => /\.chess-(board|sq|files|ranks|captured)/.test(text) && text.includes("{"))) assert.match(line, /\.chess-play /, line);
});

test("the chat opens at its newest message and stays there, unless scrolled up", () => {
  const open = fnSource("openChessGame");
  assert.ok(open.indexOf("chessOverlay.hidden = false") < open.lastIndexOf("renderChess();"), "shown before it's drawn");
  assert.match(open, /chessChatAtEnd = true;\s*renderChess\(\);/);
  assert.match(fnSource("renderChessChat"), /if \(chessChatAtEnd\) chessChatToEnd\(\);\s*else chessChatEl\.scrollTop = readingAt;/);
  assert.match(app, /new ResizeObserver\(\(\) => \{ if \(chessChatAtEnd\) chessChatToEnd\(\); \}\)\.observe\(chessChatEl\)/);
});

test("a phone: the framed board takes the sheet's width, not a % of a frame that shrinks to it", () => {
  assert.match(css, /\.chess-overlay \.chess-board-frame \{ display: flex; width: 100%; max-width: calc\(min\(560px, 56vh\) \+ 36px\); \}/);
  assert.match(css, /\.chess-overlay \.chess-board \{ flex: 1 1 0; width: auto; min-width: 0; \}/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
