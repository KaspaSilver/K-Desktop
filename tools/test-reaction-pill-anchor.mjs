// The reaction pill hangs off the bubble's bottom corner in every chat type - left of your own,
// right of others' (iOS: .overlay(alignment: isOutgoing ? .bottomLeading : .bottomTrailing),
// offset 10pt, 16pt kept below). Public chats hung it off the whole row (name, bubble, time
// line), so it fell beside "11:38 AM  Sent" instead.
// Run: node tools/test-reaction-pill-anchor.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const rooms = read("ui/broadcasts.js");
const css = read("ui/styles.css");

// 1:1 and groups: in the bubble itself.
assert.equal((app.match(/bubble\.classList\.add\("has-reactions"\); bubble\.append\(buildReactionPill\(reactions, localReaction\)\);/g) || []).length, 2);
assert.match(css, /\.message-bubble\.local \.message-reaction-pill \{ left: 6px; \}/);
assert.match(css, /\.message-bubble\.incoming \.message-reaction-pill \{ right: 6px; \}/);

// Public chats: every bubble kind is remembered and the pill goes on it, not the row.
for (const kind of ["el.append(bubbleEl = VoiceNotes.buildPartsBody(", "el.append(bubbleEl = internalCard || loneCard);", "el.append(bubbleEl = audioWrap);", "el.append(bubbleEl = body);"]) {
  assert.ok(rooms.includes(kind), kind);
}
assert.match(rooms, /appendReactionUi\(el, m, bubbleEl\);/);
assert.match(rooms, /let anchor = bubbleEl \|\| el;/);
assert.match(rooms, /if \(bubbleEl && !bubbleEl\.matches\("\.broadcast-message-body, \.message-audio-bubble"\)\) \{/);
assert.match(rooms, /anchor\.append\(chips\);/);
assert.doesNotMatch(rooms, /\n\s*el\.append\(chips\);/);
assert.match(css, /\.broadcast-message \.broadcast-reaction-anchor \{ position: relative; margin-bottom: 14px; \}/);
assert.match(css, /\.broadcast-message\.mine \.message-reaction-pill \{ right: auto; left: 6px; \}/);
assert.doesNotMatch(css, /\.broadcast-message\.has-reactions \{ margin-bottom: 8px; \}/);
console.log("reaction pill anchor: all passed");
