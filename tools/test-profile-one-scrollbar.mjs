// Owner, 2026-11-26: the Profile tab showed a second, full-height scrollbar beside the profile's
// own. The profile scrolls in its panel body; the posts area around it was 4px too tall because of
// the sticky compose button pulled up 72px. On the Profile tab that area never scrolls, and the
// button floats over it instead of taking room.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../ui/kaposts-drawer.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("on the Profile tab the area around the profile never scrolls", () => {
  assert.match(css, /\.kaposts-root-profile \.kaposts-content \{ position: relative; overflow-y: hidden; \}/);
  // the profile's own body does the scrolling (the panel fills the area)
  assert.match(styles, /\.kaposts-panel \{ flex: 1; min-height: 0; display: flex; flex-direction: column;/);
});

test("the action button is fixed to the window, outside what scrolls", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const at = html.indexOf("data-kaposts-compose ");
  assert.ok(at > html.indexOf('data-app-tab-screen="kaposts"') && at < html.indexOf('class="kaposts-content"'), "beside the content, not in it");
  assert.match(html, /<button class="new-chat-fab ab-fab kaposts-fab k-action-pill" type="button" data-kaposts-compose data-action-menu-button/);
  assert.match(styles, /\.ab-fab \{ position: fixed;/);
});

console.log(`profile one scrollbar: ${passed} passed`);
