// K 04610811: Message Requests is now Message & Gift Requests, on its Chats row and its screen's title (a gift request
// lands there first since K 65001a63). Who Can Message's own wording still says Message Requests, as K's does.
//
//   node tools/test-ios-04610811.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
assert.match(app, /<strong>Message &amp; Gift Requests<\/strong>/, "the Chats row");
assert.match(app, /aria-label="Message &amp; Gift Requests">/, "the screen");
assert.match(app, /<h2>Message &amp; Gift Requests<\/h2>/, "the screen's title");
assert.doesNotMatch(app, /<strong>Message Requests<\/strong>|<h2>Message Requests<\/h2>/);
console.log("ios 04610811: 4 passed");
