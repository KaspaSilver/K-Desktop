// node tools/test-row-list.mjs - the chat list scrolls without hitches (owner, 2027-01-01): only the rows that changed are
// drawn again (ui/row-list.js), a chat's newest message is found without reading the whole chat, the log stays off the page
// while it's closed, and no CSS rule looks inside the whole page.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRowList } from "../ui/row-list.js";
import { newestVisibleMessage, isHiddenPlaceholderMessage } from "../ui/message-placeholders.js";

let passed = 0;
const test = (name, run) => { run(); passed += 1; };
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// Just enough of a page: each <x>...</x> in a part's html is an element.
function fakeList() {
  const list = { childNodes: [], made: 0, inserts: 0 };
  const link = () => list.childNodes.forEach((node, i) => { node.nextSibling = list.childNodes[i + 1] || null; });
  const take = (node) => { const i = list.childNodes.indexOf(node); if (i >= 0) list.childNodes.splice(i, 1); };
  list.newNode = (text) => ({ text, nextSibling: null, remove() { take(this); link(); } });
  Object.defineProperty(list, "firstChild", { get: () => list.childNodes[0] || null });
  list.insertBefore = (node, at) => { take(node); const i = at ? list.childNodes.indexOf(at) : list.childNodes.length; list.childNodes.splice(i, 0, node); list.inserts += 1; link(); };
  list.ownerDocument = { createElement: () => {
    const content = { children: [] };
    return { content, set innerHTML(html) { content.children = [...html.matchAll(/<x>(.*?)<\/x>/g)].map((m) => { list.made += 1; return list.newNode(m[1]); }); } };
  } };
  list.shows = () => list.childNodes.map((node) => node.text).join(" ");
  return list;
}
const part = (key, ...texts) => ({ key, html: texts.map((text) => `<x>${text}</x>`).join("") });

test("a row that didn't change keeps its element; one that did is drawn again", () => {
  const list = fakeList(), rows = createRowList(list);
  assert.equal(rows.draw([part("a", "A"), part("b", "B"), part("c", "C")]), true);
  const [a, , c] = list.childNodes;
  assert.equal(rows.draw([part("a", "A"), part("b", "B"), part("c", "C")]), false, "nothing changed: nothing touched");
  assert.equal(list.made, 3);
  list.inserts = 0;
  assert.equal(rows.draw([part("a", "A"), part("b", "B2"), part("c", "C")]), true);
  assert.equal(list.shows(), "A B2 C");
  assert.equal(list.childNodes[0], a); assert.equal(list.childNodes[2], c);
  assert.equal(list.made, 4); assert.equal(list.inserts, 1);
});

test("a chat with a new message moves up, and only it moves", () => {
  const list = fakeList(), rows = createRowList(list);
  rows.draw(["a", "b", "c", "d"].map((k) => part(k, k)));
  const d = list.childNodes[3];
  list.inserts = 0;
  rows.draw([part("d", "d"), part("a", "a"), part("b", "b"), part("c", "c")]);
  assert.equal(list.shows(), "d a b c"); assert.equal(list.childNodes[0], d); assert.equal(list.inserts, 1);
});

test("parts of several rows or none, rows that go, and two with one key", () => {
  const list = fakeList(), rows = createRowList(list);
  rows.draw([part("head"), part("a", "a"), part("hits", "h1", "h2")]);
  assert.equal(list.shows(), "a h1 h2");
  rows.draw([part("head", "H"), part("hits", "h1")]);
  assert.equal(list.shows(), "H h1");
  rows.draw([part("k", "1"), part("k", "2")]);
  assert.equal(list.shows(), "1 2");
  rows.draw([]);
  assert.equal(list.shows(), "");
});

test("what was put in the list by others goes, and a row changed in place is drawn again", () => {
  const list = fakeList(), rows = createRowList(list);
  rows.draw([part("a", "a"), part("b", "b")]);
  list.insertBefore(list.newNode("swipe"), null);
  const b = list.childNodes[1];
  b.text = "b highlighted"; rows.touched(b);
  assert.equal(rows.draw([part("a", "a"), part("b", "b")]), true);
  assert.equal(list.shows(), "a b"); assert.notEqual(list.childNodes[1], b);
});

test("the newest message is the one a full read finds, and only what could be it is read", () => {
  const full = (messages) => { let newest = null; for (const m of messages) { if (!m || isHiddenPlaceholderMessage(m)) continue; if (newest && Number(m.createdAt || 0) <= Number(newest.createdAt || 0)) continue; newest = m; } return newest; };
  let seed = 7; const random = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let round = 0; round < 3000; round += 1) {
    const messages = Array.from({ length: random(9) }, (_, id) => random(12) === 0 ? null : { id, createdAt: random(6) ? random(5) : undefined, text: random(4) ? `hi ${id}` : "[Encrypted message]" });
    assert.equal(newestVisibleMessage(messages), full(messages));
  }
  let reads = 0;
  const long = Array.from({ length: 5000 }, (_, i) => ({ createdAt: i + 1, get text() { reads += 1; return "hi"; } }));
  assert.equal(newestVisibleMessage(long), long[4999]); assert.equal(reads, 1);
});

test("no CSS rule looks inside the whole page", () => {
  for (const file of readdirSync(new URL("../ui/", import.meta.url)).filter((name) => name.endsWith(".css"))) {
    const css = read(`ui/${file}`).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /(?:^|[\s,{}])(?:html|body|:root)(?:[.#[:][^\s,{>+~]*)?:has\(/m, file);
  }
});

test("the log is written to the page only while it's open, and the status words only when they change", () => {
  const app = read("ui/app.js");
  const fn = (name) => { const start = app.indexOf(`function ${name}(`); return app.slice(start, app.indexOf("\n}", start) + 2); };
  assert.match(fn("appendEngineLog"), /if \(engineLog\?\.closest\("details"\)\?\.open\) paintEngineLogSoon\(\);/);
  assert.doesNotMatch(fn("appendEngineLog"), /textContent/);
  for (const name of ["setService", "setArchitectureBadge", "paintConnectionDots", "updateArchitectureDetails"]) assert.doesNotMatch(fn(name), /\.textContent = |classList\.(add|remove)/, name);
});

console.log(`chat list rows: ${passed}/${passed} passed`);
