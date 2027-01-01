// K 3c319357 (owner, 2027-01-01): Connection Status is a row in Settings, with the connection dot on its icon, and its
// details are a page like the other rows'. No dot alone at the top of Settings, and no sheet.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js"), html = read("index.html"), css = read("ui/styles.css");
const fn = (name) => { const at = app.indexOf(`function ${name}(`); assert.ok(at >= 0, name); return app.slice(at, app.indexOf("\n}\n", at) + 3); };
let passed = 0;
function test(name, run) { run(); passed += 1; console.log(`ok - ${name}`); }

test("the row sits between Storage and Advanced Settings, not on the sign-in screen's App Settings", () => {
  const order = JSON.parse(app.match(/const SETTINGS_HUB_ORDER = (\[[^\]]+\])/)[1]);
  assert.deepEqual(order.slice(4, 7), ["Storage", "Connection Status", "Advanced Settings"]);
  assert.doesNotMatch(app.match(/const SETTINGS_APP_ONLY_CATEGORIES = .*/)[0], /Connection Status/);
});

test("its icon wears the dot: green, orange, red, and the row says it in words", () => {
  assert.match(app, /"Connection Status": '<svg [^\n]*<\/svg><span class="settings-connection-dot busy" data-settings-connection-dot><\/span>',/);
  assert.match(fn("paintConnectionDots"), /data-settings-hub-name="Connection Status"\]'\), "aria-label", `Connection Status, \$\{connectionDotLabel\}`/);
  assert.match(css, /\.settings-connection-dot \{[^}]*background: var\(--ios-green\)/);
  assert.match(css, /\.settings-connection-dot\.busy \{ background: var\(--ios-orange\); \}/);
  assert.match(css, /\.settings-connection-dot\.error \{ background: var\(--ios-red\); \}/);
});

test("the sheet and the dot at the top are gone", () => {
  for (const [name, src] of [["app.js", app], ["index.html", html], ["styles.css", css], ["edge-back.js", read("ui/edge-back.js")]]) {
    assert.doesNotMatch(src, /connection-overlay|connectionOverlay|settings-health|service-health/, name);
  }
});

test("opening the page reads the connection; its clock runs only while it shows", () => {
  assert.match(fn("showSettingsCategory"), /if \(page && page === connectionStatusPage\) openConnectionStatus\(\);/);
  const shown = (pageHidden, overlayHidden) => new Function("connectionStatusPage", "accountOverlay", `${fn("connectionStatusShown")}; return connectionStatusShown();`)({ hidden: pageHidden }, { hidden: overlayHidden });
  assert.equal(shown(false, false), true);
  assert.equal(shown(true, false), false);
  assert.equal(shown(false, true), false);
});

test("Connection Settings goes back to the page it was opened from", () => {
  const page = html.slice(html.indexOf("data-connection-status-page"));
  assert.match(page.slice(0, page.indexOf("</section>")), /data-settings-open-subscreen="connection-settings"/);
  assert.match(fn("showConnectionPage"), /settingsPageTitle\(settingsGroupsEls\[settingsSubscreenParentIndex\]\)/);
});

console.log(`ios 3c319357: ${passed} passed`);
