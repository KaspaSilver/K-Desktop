// Profile's header as K's (K 1de489f0): the bell top left, refresh and Settings' gear top right, then the
// large title with Share Profile; and
// switching Posts / Replies keeps the banner, picture and name on screen (owner, 2026-11-24: the
// whole screen jumped, since the banner was drawn again and sizes itself when it loads).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../ui/kaposts-drawer.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../ui/kaposts.js", import.meta.url), "utf8");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("the header is two rows: the bell / refresh / Settings' gear, then the title and Share Profile (K 1de489f0)", () => {
  assert.match(css, /grid-template-areas: "bell \. \. refresh gear" "title share share share share";/);
  assert.match(css, /\.kaposts-title-share \{\n\s*grid-area: share;[^}]*border-radius: 999px;/);
  assert.match(css, /\[data-kaposts-panel-title\] \{\n\s*grid-area: title;[^}]*font-size: 34px; font-weight: 700;/);
  assert.match(css, /> \.kaposts-root-bell \{ grid-area: bell;/);
  assert.match(css, /> \.profile-settings-button \{ grid-area: gear;/);
});

test("a redraw that leaves the hero as it was keeps the one on screen", () => {
  assert.match(js, /let lastProfileHeroHtml = "";/);
  assert.match(js, /if \(keptHero && lastProfileHeroHtml === heroHtml\) \{\n\s*while \(keptHero\.nextSibling\) keptHero\.nextSibling\.remove\(\);\n\s*keptHero\.insertAdjacentHTML\("afterend", pageHtml\);/);
  assert.match(js, /panelBodyEl\.innerHTML = heroHtml \+ pageHtml;/);
});

test("between a phone's width and a computer's, Profile is the 560px column the other tabs are, not Posts' 720px", () => {
  assert.match(css, /\.kaposts-screen\.kaposts-root-profile \{ --kaposts-half: 250px; max-width: 560px; gap: 0; \}/);
});

console.log(`profile header and cycle: ${passed} passed`);
