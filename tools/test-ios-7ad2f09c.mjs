// K 7ad2f09c (owner 2026-12-20): on mainnet Covenants lists Timed Vaults and Inheritance Vaults dimmed, tagged Testnet Only,
// opening nothing, with Settings > Advanced's Testnet switch under them (applied at the next load). K a82875ce: pull to
// refresh on Inheritance Vaults reads Left to You's coins at once.
//   node tools/test-ios-7ad2f09c.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), covenants = read("ui/covenant-screens.js"), timed = read("ui/timed-vault-screens.js");
const inheritance = read("ui/inheritance-screens.js"), inheritanceVaults = read("ui/inheritance-vaults.js"), css = read("ui/gifts.css");

// the rows: no data-covenant-row, so a click opens nothing; the tag in K's words
for (const source of [timed, inheritance]) {
  const row = source.match(/TestnetOnlyRowHtml = \(\) => `([^`]*)`/)?.[1] || "";
  assert.match(row, /covenant-testnet-only/);
  assert.match(row, /<span class="covenant-testnet-tag">Testnet Only<\/span>/);
  assert.doesNotMatch(row, /data-covenant-row|<button/);
}
assert.match(timed, /<strong>Timed Vaults<\/strong><\/span><span class="covenant-testnet-tag">/);

// shown on mainnet only, and the switch under the rows on both networks
assert.match(app, /if \(!IS_TESTNET\) extraRows \+= timedVaultsTestnetOnlyRowHtml\(\) \+ inheritanceTestnetOnlyRowHtml\(\);/);
assert.match(app, /covenantsTestnetSwitchHtml\(\{ on: preferred === "testnet", pending: preferred !== NETWORK, locked: TESTNET_ONLY \}\)/);
assert.match(covenants, /\$\{extraRows\}\$\{showsWaiting \?[^\n]*\$\{footer\}`;/);
assert.match(covenants, /Try Timed Vaults and Inheritance Vaults on Testnet, with Kaspa that has no value\./);

// the switch records the choice as Settings' does, and both stay matched
assert.match(app, /closest\("\[data-covenants-testnet\]"\);\n\s+if \(!toggle\) return;\n\s+setPreferredNetwork\(toggle\.checked \? "testnet" : "mainnet"\);\n\s+renderTestnetToggle\(\);\n\s+renderCovenantsTab\(\);/);
assert.match(app, /setPreferredNetwork\(event\.target\.checked \? "testnet" : "mainnet"\);\n\s+renderTestnetToggle\(\);\n\s+renderCovenantsTab\(\);/);
assert.match(app, /data-covenants-testnet-reload\]"\)\) \{ reloadKaChat\(\); return; \}/);
assert.match(css, /\.covenant-testnet-only \{ opacity: \.6;/);

// a82875ce: after the look, what each one found holds is read at once
assert.match(inheritanceVaults, /await refreshLeft\(\{ look: true, all: true \}\);\n\s+\/\/[^\n]*\n\s+await refreshLeft\(\);\n\s+tellReady\(\);/);

// the HTML itself: on, pending and locked
const { covenantsTestnetSwitchHtml } = await import("../ui/covenant-screens.js").catch(() => ({}));
if (covenantsTestnetSwitchHtml) {
  const off = covenantsTestnetSwitchHtml({ on: false, pending: false });
  assert.doesNotMatch(off, /checked|Reload Now/);
  const on = covenantsTestnetSwitchHtml({ on: true, pending: true });
  assert.match(on, /data-covenants-testnet checked/);
  assert.match(on, /Reload K to finish switching to Testnet\.[\s\S]*Reload Now/);
  assert.match(covenantsTestnetSwitchHtml({ on: false, pending: true }), /finish switching back to Mainnet/);
  assert.match(covenantsTestnetSwitchHtml({ on: true, pending: true, locked: true }), /disabled/);
  assert.doesNotMatch(covenantsTestnetSwitchHtml({ on: true, pending: true, locked: true }), /Reload Now/);
}
console.log(`ios 7ad2f09c: ok${covenantsTestnetSwitchHtml ? "" : " (source checks only)"}`);
