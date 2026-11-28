// K b2d6775c (owner, 2026-11-28): short non-Latin text offers Translate (2 letters; Latin keeps 4
// and 8 characters), a reader's own wheel scroll up lets go of a chat's bottom pin, and a half
// sheet's option text wraps in full.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const posts = readFileSync(join(here, "..", "ui", "kaposts.js"), "utf8");
const app = readFileSync(join(here, "..", "ui", "app.js"), "utf8");
const css = readFileSync(join(here, "..", "ui", "styles.css"), "utf8");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

// the floor as written, run on its own
function floor() {
  const pick = (name) => {
    const start = posts.indexOf(`function ${name}(`);
    const open = posts.indexOf("{", start);
    let depth = 0, i = open;
    for (; i < posts.length; i++) { if (posts[i] === "{") depth++; else if (posts[i] === "}" && --depth === 0) break; }
    return posts.slice(start, i + 1);
  };
  const consts = posts.match(/const KAPOSTS_MIN_DETECT_LETTERS = \d+;/)[0] + "\n" + posts.match(/const KAPOSTS_MIN_DETECT_NONLATIN_LETTERS = \d+;/)[0];
  const src = [consts, pick("strippedForDetection"), pick("detectableLetterCount"), pick("dominantScriptIsLatin"), pick("hasEnoughTextToDetect")].join("\n");
  return new Function(`${src}\nreturn hasEnoughTextToDetect;`)();
}

test("short non-Latin text is enough to ask about; short Latin text isn't", () => {
  const enough = floor();
  assert.equal(enough("大家好"), true);
  assert.equal(enough("привет"), true);
  assert.equal(enough("好"), false);
  assert.equal(enough("gm gm"), false);
  assert.equal(enough("hola"), false);
  assert.equal(enough("bom dia amigo"), true);
});

test("every Translate check uses the floor", () => {
  assert.equal((posts.match(/hasEnoughTextToDetect\(/g) || []).length, 4);
  assert.doesNotMatch(posts, /\.length < 8\) return false;/);
});

test("a wheel scroll up lets go of the bottom pin", () => {
  const fn = app.slice(app.indexOf("function keepChatPinnedWhileGrowing("), app.indexOf("keepChatPinnedWhileGrowing(messageArea);"));
  assert.match(fn, /addEventListener\("wheel", \(event\) => \{ if \(event\.deltaY < 0\) \{ hold\(\); release\(\); \} \}/);
});

test("sheet rows wrap in full", () => {
  assert.match(css, /\.cold-action-copy strong, \.cold-action-copy small \{ overflow-wrap: anywhere; \}/);
});

console.log(`ios b2d6775c translate/rooms: ${passed} passed`);
