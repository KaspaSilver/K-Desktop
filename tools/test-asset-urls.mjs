// No script spells out an asset's path: the build renames and moves pictures (/assets/<name>-<hash>.png), so a path in a
// string worked on the dev server only and the live site showed a broken picture (Send Kaspa in a chat's +, 5.5 (52)).
// index.html's own paths are fine: the build rewrites those. Scripts import the picture and use its URL.
//
//   node tools/test-asset-urls.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const files = ["ui", "engine"].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`));
const found = [];
for (const file of files) {
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8").split("\n").forEach((line, i) => {
    if (/["'`(]\.?\/?ui\/assets\//.test(line) && !/^\s*import\b/.test(line)) found.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
  });
}
assert.deepEqual(found, [], `asset paths spelled out in scripts:\n${found.join("\n")}`);
assert.match(readFileSync(new URL("../ui/app.js", import.meta.url), "utf8"), /const KASPA_LOGO_PICTURE = `<img src="\$\{kaspaLogoUrl\}" alt="" draggable="false" \/>`;/);
console.log(`asset urls: ${files.length} scripts, none spells out an asset path`);
