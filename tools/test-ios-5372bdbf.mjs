// K 5372bdbf (5.5.1 (7)): Posts notifications keep one row per action. A K reply signs the parent's author as a
// mention, so the indexer lists it twice (a reply and a mention, one txid): the reply's push came, then the mention
// row rang again (owner, 2026-12-09). The fetch keeps the row that isn't the mention, for the poll and the bell.
//
//   node tools/test-ios-5372bdbf.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { oneRowPerAction } from "../engine/kaposts.js";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const row = (id, contentType) => ({ id, contentType });

test("a reply listed as a mention too is one row, the reply, in the first one's place", () => {
  const rows = [row("a", "vote"), row("r", "mention"), row("b", "follow"), row("r", "reply"), row("c", "mention")];
  assert.deepEqual(oneRowPerAction(rows).map((r) => `${r.id}:${r.contentType}`), ["a:vote", "b:follow", "r:reply", "c:mention"]);
  assert.deepEqual(oneRowPerAction([row("r", "reply"), row("r", "mention")]).map((r) => r.contentType), ["reply"]);
  assert.deepEqual(oneRowPerAction([row("x", "vote"), row("x", "vote")]).length, 1, "any other repeat: the first");
  assert.deepEqual(oneRowPerAction([]), []);
});

test("every notification read goes through it", () => {
  const engine = readFileSync(new URL("../engine/kaposts.js", import.meta.url), "utf8");
  assert.match(engine, /notifications: Array\.isArray\(json\?\.notifications\) \? oneRowPerAction\(json\.notifications\) : \[\],/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
