// Messages fly in as they're sent and grow in as they come (K 7e0a520b, fb6829bf SendFlight): ui/send-flight.js's rules,
// on stand-in rows. Run: node tools/test-send-flight.mjs
import assert from "node:assert/strict";

let clock = 0;
const animations = [];
globalThis.performance = { now: () => clock };
globalThis.matchMedia = () => ({ matches: false });
globalThis.getComputedStyle = () => ({});
const body = { children: [], append(node) { this.children.push(node); } };
globalThis.document = { visibilityState: "visible", body, createElement: (tag) => { const node = element(`flight ${tag}`); node.append = (...nodes) => node.children.push(...nodes); node.remove = () => { body.children = body.children.filter((child) => child !== node); }; return node; } };

function element(name, { height = 40, top = 0, left = 0, width = 120, classes = [] } = {}) {
  const node = {
    name, children: [], style: {}, attributes: {}, classList: new Set(classes),
    getBoundingClientRect: () => ({ top, left, width, height, bottom: top + height }),
    // a copy in flight is still on its way while the test looks
    animate(frames, options) { animations.push({ node, frames, options }); return { finished: name.includes("copy") ? new Promise(() => {}) : Promise.resolve() }; },
    contains(other) { return other === node || node.children.some((child) => child.contains(other)); },
    cloneNode() { const copy = element(`${name} copy`); copy.remove = () => { body.children = body.children.filter((child) => child !== copy); }; return copy; },
    removeAttribute() {}, setAttribute() {},
  };
  node.classList.contains = node.classList.has;
  node.classList.add = (value) => Set.prototype.add.call(node.classList, value);
  return node;
}
function row(id, incoming, top) {
  const bubble = element(`${id} bubble`, { top });
  const time = element(`${id} time`, { top: top + 40 });
  const node = element(`${id} row`, { top, height: 60, classes: [incoming ? "incoming" : "local"] });
  node.children = [bubble, time];
  return { id, row: node, bubble, incoming };
}
const area = { scrollHeight: 1000, scrollTop: 600, clientHeight: 400 };
const field = { getBoundingClientRect: () => ({ left: 300, right: 700, top: 900, bottom: 940, width: 400 }) };
const { expectSend, landed } = await import("../ui/send-flight.js");

const tests = [];
const test = (name, run) => tests.push([name, run]);
const by = (part) => animations.filter((entry) => entry.node.name.includes(part));

test("a chat's opening brings nothing in", () => {
  landed(area, "c:1", [row("a", true, 0), row("b", false, 60)]);
  assert.equal(animations.length, 0);
});
test("your own flies from the text field, and the chat rises with it", () => {
  clock = 5_000;
  expectSend(field, area);
  const sent = row("c", false, 120);
  landed(area, "c:1", [row("a", true, 0), row("b", false, 60), sent]);
  assert.equal(body.children.length, 1, "one layer in flight: the field turned bubble, and its text");
  assert.equal(sent.bubble.style.visibility, "hidden");
  assert.equal(sent.row.children[1].style.opacity, "0", "its time waits");
  // K 5d533a44: from where it was typed (12 past the field's right end), narrowing to its side, then rising 60 ms in; no
  // wider than the bubble and 220 px, at most 420 (owner 2026-12-10: a desktop field is the whole window wide)
  const [layer] = body.children;
  const fill = layer.children[0];
  assert.deepEqual(by("flight div").find((entry) => entry.node === fill).frames, [{ left: "372px", width: "340px" }, { left: "0px", width: "120px" }]);
  assert.equal(by("copy")[0].frames[0].transform, "translateX(372px)");
  const rise = by("flight div").find((entry) => entry.node === layer);
  assert.equal(rise.frames[0].transform, "translateY(788px)");
  assert.equal(rise.options.delay, 60);
  assert.ok(by("row").length >= 3, "the rows rise");
});
test("drawn again mid-flight (its status changed): still hidden, never shown twice", () => {
  const again = row("c", false, 120);
  landed(area, "c:1", [row("a", true, 0), row("b", false, 60), again]);
  assert.equal(again.bubble.style.visibility, "hidden");
});
test("one that comes in grows; a fourth at once is catching up", async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  animations.length = 0;
  clock = 9_000;
  const one = row("d", true, 180);
  landed(area, "c:1", [row("b", false, 60), row("c", false, 120), one]);
  assert.equal(by("d bubble")[0].frames[0].transform, "scale(.45)");
  assert.equal(one.bubble.style.transformOrigin, "bottom left");
  animations.length = 0;
  landed(area, "c:1", [row("d", true, 180), row("e", true, 240), row("f", true, 300), row("g", true, 360), row("h", true, 420)]);
  assert.equal(by("bubble").length, 0);
});
test("nothing for a reader up in the history, an edit, or a message whose id became the real one", () => {
  landed(area, "c:1", [row("h", true, 0), row("i", true, 60)]);
  animations.length = 0;
  const reading = { ...area, scrollTop: 100 };
  landed(reading, "c:2", [row("x", true, 0)]);
  clock = 20_000;
  landed(reading, "c:2", [row("x", true, 0), row("y", true, 60)]);
  // no send expected: your own row with a new id doesn't fly
  landed(area, "c:1", [row("i", true, 60), row("j-real", false, 120)]);
  assert.equal(animations.length, 0);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`send flight: ${tests.length} passed`);
