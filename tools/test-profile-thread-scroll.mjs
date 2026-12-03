// A post opened over the Profile tab's profile (from the bell): it scrolls, and the compose button
// isn't over its reply bar (owner, 2026-11-30).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const js = readFileSync(new URL("../ui/kaposts.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../ui/kaposts-drawer.css", import.meta.url), "utf8");
const body = (name) => { const start = js.indexOf(`function ${name}(`); assert.ok(start >= 0, name); return js.slice(start, js.indexOf("\n}\n", start)); };

const surfaces = body("syncSurfaces");
assert.match(surfaces, /classList\.toggle\("kaposts-thread-shown", showThread\)/, "the screen says when a thread shows");
assert.match(surfaces, /syncComposeButton\(\);/, "the compose button follows the thread");
assert.match(body("syncComposeButton"), /button\.hidden = !feedEl \|\| feedEl\.hidden/, "no compose button over a thread: the feed is hidden then");
assert.match(css, /\.kaposts-root-profile \.kaposts-content \{ position: relative; overflow-y: hidden; \}/, "the profile itself still scrolls in its own body");
assert.match(css, /\.kaposts-root-profile\.kaposts-thread-shown \.kaposts-content \{ overflow-y: auto; \}/, "a thread over it scrolls");
console.log("ok - profile thread scrolls, no compose button over its reply bar");
