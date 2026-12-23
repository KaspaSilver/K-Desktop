// K 35b112ce + 48f5c357 (owner, 2026-11-26): Kasshi is its own card on K; on Desktop it is one of the Websites
// again (owner, 2026-12-23). The Chats page pill reads "Private Chats". K signs in to Kasshi inside its in-app
// browser; Desktop embeds no sites (frame-src 'none'), so kasshi.io opens in a new tab, where the K
// Extension is the window.kachat provider. (The rooms rule is in test-public-chats-page.mjs.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RAIL_ORDER, currentTabId } from "../ui/dock-arrangement.js";
import { hubCardForSlug, hubSlugForAppTab } from "../ui/hub-links.js";

const read = (...p) => readFileSync(new URL(`../${p.join("/")}`, import.meta.url), "utf8");
const html = read("index.html");
const headers = read("public", "_headers");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("Kasshi is one of the Websites, with no dock item or screen of its own (owner, 2026-12-23, Desktop only)", () => {
  assert.ok(!RAIL_ORDER.includes("kasshi"));
  assert.doesNotMatch(html, /data-app-tab(?:-screen)?="kasshi"/);
  const websites = html.slice(html.indexOf('data-app-tab-screen="apps"'), html.indexOf('data-app-tab-screen="kaposts"'));
  assert.match(websites, /<a class="profile-app-bubble" href="https:\/\/kasshi\.io" target="_blank" rel="noopener" data-kasshi-open>[\s\S]*?<strong>Kasshi<\/strong><\/a>/);
  assert.match(websites, /To sign in and pay on Kasshi with K, use the <a [^>]*>K Extension<\/a>/);
  assert.match(headers, /frame-src 'none'/, "still no embedded sites");
});

test("its link, a saved spot and a saved order from before all land on Websites", () => {
  assert.deepEqual(hubCardForSlug("kasshi"), { slug: "kasshi", tab: "apps", label: "Kasshi", blurb: "Watch and listen, and pay the creator in KAS." });
  assert.equal(hubSlugForAppTab("apps"), "websites", "Websites' own Copy Link is still Websites'");
  assert.equal(currentTabId("kasshi"), "apps");
});

test("the chats' own filter reads Private Chats", () => {
  assert.match(read("ui", "app.js"), /\{ id: "chats", title: "Private Chats"/);
});

console.log(`ios 35b112ce: ${passed} passed`);
