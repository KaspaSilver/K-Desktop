// Sliding a bubble right to reply (K 0cfb9cd4 ReplySlide; ui/reply-mode.js).
//
//   node tools/test-reply-mode.mjs
import assert from "node:assert/strict";
import { easedSlide, slideIntent, slideReplies } from "../ui/reply-mode.js";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("it follows the finger to 54, then gets heavier, never past 92", () => {
  assert.equal(easedSlide(40), 40);
  assert.equal(Math.round(easedSlide(74)), 60);
  assert.equal(easedSlide(900), 92);
  assert.equal(easedSlide(-5), 0);
});
test("up, down and back stay the list's", () => {
  assert.equal(slideIntent(2, 9), "none");
  assert.equal(slideIntent(-6, 0), "none");
  assert.equal(slideIntent(6, 1), null);
  assert.equal(slideIntent(14, 4), "slide");
});
test("54 replies; a flick from 30", () => {
  assert.ok(slideReplies(54, 0));
  assert.ok(slideReplies(31, 500));
  assert.ok(!slideReplies(31, 100));
  assert.ok(!slideReplies(20, 900));
});
test("all three chats slide and blur; the banner over the composer is an edit's only", () => {
  const app = read("ui/app.js"), rooms = read("ui/broadcasts.js");
  for (const list of ["messageArea", "groupMessageArea"]) assert.match(app, new RegExp(`attachReplySlide\\(${list}, `));
  assert.match(rooms, /attachReplySlide\(roomBodyEl, /);
  assert.doesNotMatch(app + rooms, /textContent = `Replying to/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
