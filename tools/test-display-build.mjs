// Beta-5.5: the build shown started over ("5.5 (1)"), while APP_BUILD keeps counting up and is what
// version.json's build carries, so an open K on 390 still sees the next push as newer.
// Run: node tools/test-display-build.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const vite = read("vite.config.mjs");
const shown = Number(app.match(/^const APP_DISPLAY_BUILD = (\d+);/m)?.[1]);
const build = Number(app.match(/^const APP_BUILD = (\d+);/m)?.[1]);
assert.ok(shown >= 1, "APP_DISPLAY_BUILD is set");
assert.ok(build > 390, "APP_BUILD never goes back below the live 390");
assert.match(app, /const APP_VERSION_LABEL = `\$\{APP_VERSION\} \(\$\{APP_DISPLAY_BUILD\}\)`;/);
assert.match(app, /startAppUpdateChecks\(\{\n\s*build: APP_BUILD,/);
assert.match(vite, /return version && build \? \{ version, build, shown \} : null;/);
assert.match(vite, /`K \$\{v\.version\} \(\$\{v\.shown\}\)`/);
assert.match(read("ui/app-update.js"), /return Number\(data\?\.build\) \|\| 0;/);
console.log("display build: all passed");
