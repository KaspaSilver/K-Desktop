// Chats' message search (K 0cfb9cd4 MessageSearch, owner 2026-12-25; ui/message-search.js).
//
//   node tools/test-message-search.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchableWords, searchWords, snippetOf, findMessages, createMessageSearch, MAX_HITS } from "../ui/message-search.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const message = (over) => ({ kind: "chats", place: "a", id: String(over.at ?? 1), sender: "s", isMine: false, at: 1, text: "", ...over });
const plain = (parts) => parts.map((p) => (p.isMatch ? `[${p.text}]` : p.text)).join("");

await test("only words are searched: no photo, no envelope, no placeholder; a gift link by its preview", () => {
  assert.equal(searchableWords("  hello "), "hello");
  assert.equal(searchableWords("x".repeat(24_001)), null);
  assert.equal(searchableWords('{"type":"chess"}'), null);
  assert.equal(searchableWords("hidden", { isHidden: (t) => t === "hidden" }), null);
  assert.equal(searchableWords("https://…/gift/open#abc", { linkPreview: () => "🎁 Kaspa gift" }), "🎁 Kaspa gift");
  assert.equal(searchableWords("envelope", { unwrapReply: () => "the reply" }), "the reply");
});
await test("every word has to be there, whatever the case or accents", () => {
  const all = [message({ at: 3, text: "Café tomorrow at Noon" }), message({ at: 2, text: "noon cafe" }), message({ at: 1, text: "cafe" })];
  assert.deepEqual(findMessages(searchWords("NOON café"), all).map((h) => h.at), [3, 2]);
  assert.deepEqual(findMessages(searchWords("cafe"), all, (kind) => kind === "rooms"), []);
});
await test("a message is found once, two places can share an id, and the hits stop at 300", () => {
  assert.equal(findMessages(["a"], [message({ id: "1", text: "a" }), message({ id: "1", text: "a" }), message({ id: "1", kind: "groups", text: "a" })]).length, 2);
  assert.equal(findMessages(["a"], Array.from({ length: 400 }, (_, i) => message({ id: String(i), text: "a" }))).length, MAX_HITS);
});
await test("the words around the first match, every match marked", () => {
  assert.equal(plain(snippetOf("Café and cafe", ["cafe"])), "[Café] and [cafe]");
  const long = `${"word ".repeat(30)}needle ${"tail ".repeat(60)}`;
  const cut = plain(snippetOf(long, ["needle"]));
  assert.match(cut, /^…word word word word \[needle\] tail/);
  assert.match(cut, /…$/);
  assert.equal(plain(snippetOf("one\n\ntwo", ["two"])), "one [two]");
  assert.equal(plain(snippetOf("👍🏽 yes", ["yes"])), "👍🏽 [yes]");
});
await test("typing looks once, reads once while fresh, and closing lets go of what was read", async () => {
  let reads = 0, now = 0;
  const search = createMessageSearch({ readAll: () => { reads += 1; return [message({ text: "hello there" })]; }, shows: () => true, onChange: () => {}, now: () => now, typingMs: 1 });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
  search.search("he"); search.search("hel"); await settle();
  assert.equal(search.hits.length, 1);
  search.search("hello"); await settle();
  assert.equal(reads, 1);
  // read again once something changed, 20 seconds on, or after 10 minutes (K 03fbc59c)
  now = 21_000; search.search("hello t"); await settle();
  assert.equal(reads, 1);
  search.changed(); search.search("hello"); await settle();
  assert.equal(reads, 2);
  search.changed(); search.search("hell"); await settle();
  assert.equal(reads, 2, "read a moment ago");
  now = 700_000; search.search("hello th"); await settle();
  assert.equal(reads, 3);
  // deleted here: gone at once, before anything is read again
  search.forget((hit) => hit.id === search.hits[0]?.id);
  assert.equal(search.hits.length, 0);
  search.search("hello"); await settle();
  assert.deepEqual([search.hits.length, reads], [0, 3]);
  search.close();
  assert.equal(search.hits.length, 0);
  search.search("he"); await settle();
  assert.equal(reads, 4);
});

test("another account starts with no search: what was found is the last one's", () => {
  const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
  const from = app.indexOf("function activateWalletDataScope(");
  assert.match(app.slice(from, from + 1500), /forgetChatSearch\(\);/);
  assert.match(app, /function forgetChatSearch\(\) \{\n  searchInput\.value = "";\n  messageSearch\(\)\.close\(\);/);
  assert.equal(app.match(/receivedBanner\.clear\(\);\n    forgetChatSearch\(\);/g).length, 2, "Log Out and Delete Account too");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
