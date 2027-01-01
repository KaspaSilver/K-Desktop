// K 9e6d97bf (KaPost part, owner 2026-11-30): KaPost's @suggestions follow the caret, not the end
// of the text (KaPostsMentionToken.token(in:selection:)), so editing a post or typing mid-post
// offers names; a pick replaces the token at the caret; an edit opens with the caret at the end.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mentionTokenAtCaret, completeMentionAtCaret } from "../ui/username-mentions.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const kaposts = read("ui/kaposts.js");
const mentions = read("ui/username-mentions.js");
let failed = 0;
function test(name, fn) { try { fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); } }
/** "|" marks the caret. */
const at = (marked) => { const i = marked.indexOf("|"); return [marked.slice(0, i) + marked.slice(i + 1), i]; };

test("the token is the one at the caret, anywhere in the post", () => {
  let [text, caret] = at("gm @al| and more");
  assert.deepEqual(mentionTokenAtCaret(text, caret), { start: 3, end: 6, query: "al" });
  [text, caret] = at("hello @|");
  assert.deepEqual(mentionTokenAtCaret(text, caret), { start: 6, end: 7, query: "" });
  // mid-word: what's typed is up to the caret, the rest of the word goes with a pick
  [text, caret] = at("hi @ali|ce there");
  assert.deepEqual(mentionTokenAtCaret(text, caret), { start: 3, end: 9, query: "ali" });
  // a whole mention already written keeps its ending with it
  [text, caret] = at("hi @al|ice.kachat there");
  assert.equal(mentionTokenAtCaret(text, caret).end, 16);
});

test("no token: a highlighted range, an email, a caret outside any @word", () => {
  assert.equal(mentionTokenAtCaret("hi @alice", 4, 9), null);
  let [text, caret] = at("me@exa|mple.com");
  assert.equal(mentionTokenAtCaret(text, caret), null);
  [text, caret] = at("@alice say| hi");
  assert.equal(mentionTokenAtCaret(text, caret), null);
  [text, caret] = at("@alice.kachat| hi");
  assert.equal(mentionTokenAtCaret(text, caret), null);
  // typing at the end still works as before
  [text, caret] = at("(@Bo|");
  assert.equal(mentionTokenAtCaret(text, caret).query, "bo");
});

test("a pick replaces the token at the caret and puts the caret after the name", () => {
  let [text, caret] = at("gm @al| and more");
  assert.deepEqual(completeMentionAtCaret(text, caret, caret, "alice"), { text: "gm @alice and more", caret: 10 });
  // at the end: a trailing space, caret after it
  [text, caret] = at("gm @al|");
  assert.deepEqual(completeMentionAtCaret(text, caret, caret, "alice"), { text: "gm @alice ", caret: 10 });
  // mid-word: the rest of the word goes, no "@alicia ce"
  [text, caret] = at("hi @ali|ce there");
  assert.deepEqual(completeMentionAtCaret(text, caret, caret, "alicia"), { text: "hi @alicia there", caret: 11 });
  // an existing mention swapped for another
  [text, caret] = at("hi @al|ice.kachat there");
  assert.deepEqual(completeMentionAtCaret(text, caret, caret, "albert"), { text: "hi @albert there", caret: 11 });
  // followed by punctuation: no space, the caret right after the name (K 61527107)
  [text, caret] = at("hi @al|, there");
  assert.deepEqual(completeMentionAtCaret(text, caret, caret, "alice"), { text: "hi @alice, there", caret: 9 });
  // at the end of a line: the caret stays on that line (K 61527107)
  [text, caret] = at("hi @al|\nnext");
  assert.deepEqual(completeMentionAtCaret(text, caret, caret, "alice"), { text: "hi @alice\nnext", caret: 9 });
  // nothing at the caret: left alone
  assert.equal(completeMentionAtCaret("hi there", 2, 2, "alice"), null);
  assert.equal(completeMentionAtCaret("hi @al", 3, 6, "alice"), null);
});

test("KaPost's composers follow the caret; rooms and groups keep theirs", () => {
  assert.match(kaposts, /attachMentionSuggestions\(textarea, \{\n\s*className: "mention-suggest",\n\s*followCaret: true,/);
  assert.match(mentions, /className = "mention-suggest", followCaret = false \} = \{\}\) \{/);
  assert.match(mentions, /const q = followCaret\n\s*\? \(mentionTokenAtCaret\(textarea\.value, caret, textarea\.selectionEnd \?\? caret\)\?\.query \?\? null\)\n\s*: typedMentionQuery\(textarea\.value\.slice\(0, caret\)\);/);
  assert.match(mentions, /const done = completeMentionAtCaret\(textarea\.value, caret, textarea\.selectionEnd \?\? caret, item\.name\);/);
  // the caret moved by keys or a focus redraws the list
  assert.match(mentions, /const CARET_KEYS = new Set\(\["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"\]\);/);
  assert.match(mentions, /textarea\.addEventListener\("focus", refresh\);/);
});

test("an edit, a reopened draft and an undone post open with the caret at the end", () => {
  const helper = kaposts.slice(kaposts.indexOf("function focusComposerAtEnd() {"), kaposts.indexOf("\n}\n", kaposts.indexOf("function focusComposerAtEnd() {")));
  assert.match(helper, /const end = composerInput\.value\.length;\n\s*try \{ composerInput\.setSelectionRange\(end, end\); \}/);
  assert.match(helper, /toEnd\(\);\n\s*composerInput\.focus\(\);\n\s*toEnd\(\);/);
  const open = kaposts.slice(kaposts.indexOf("function openComposer("), kaposts.indexOf("function focusComposerAtEnd() {"));
  assert.match(open, /composerInput\.value = editTarget \? dropMentionEndings\(editTarget\.text\) : "";/);
  assert.match(open, /renderComposerHubCard\(\);\n\s*renderComposerRoomCard\(\);\n\s*renderComposerKCard\(\);\n\s*focusComposerAtEnd\(\);\n\}/);
  assert.match(kaposts, /renderComposerExtras\(\);\n\s*focusComposerAtEnd\(\);\n\s*if \(!kept\) return;/);
  // and Edit Scheduled Post, which opens on the post's text (K 5d9bb760 openScheduledEdit); and a part tapped in a thread (K 5.7)
  assert.equal((kaposts.match(/focusComposerAtEnd\(\);/g) || []).length, 6);
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("ios 9e6d97bf posts: all passed");
