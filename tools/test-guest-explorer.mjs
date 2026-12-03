// K Explorer for anyone (K Extension, owner 2026-11-30): a #explorer/tx|address link opened with no
// account open (none on this browser, or a saved one locked) shows on the Explorer by itself.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
let failed = 0;
function test(name, fn) { try { fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); } }
function fnSource(name) {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0; let i = app.indexOf("{", start);
  for (; i < app.length; i += 1) { if (app[i] === "{") depth += 1; else if (app[i] === "}") { depth -= 1; if (depth === 0) break; } }
  return app.slice(start, i + 1);
}

test("the startup link opens on its own when the sign-in screen shows, in the app otherwise", () => {
  assert.match(app, /if \(loggedOutScreen && !loggedOutScreen\.hidden\) openGuestExplorer\(startupRoute\);\s*else openInternalExplorerUrl\(link\);/);
});

test("a wallet that isn't restored keeps the Explorer opened from a link", () => {
  assert.match(app, /if \(startupExplorerRoute && currentAppTab === "explorer"\) openGuestExplorer\(startupExplorerRoute\);\s*else showLoggedOutScreen\(\);/);
});

test("openGuestExplorer shows only the Explorer, over the sign-in screen, at the route", () => {
  const screens = ["chats", "explorer", "wallet"].map((tab) => ({ dataset: { appTabScreen: tab }, hidden: tab !== "chats" }));
  const calls = [];
  const ctx = {
    document: { body: { classList: { add: (c) => calls.push(`add:${c}`), remove: (c) => calls.push(`remove:${c}`) }, dataset: {} } },
    guestExplorerBar: { hidden: true }, loggedOutScreen: { hidden: false }, mainAppShell: { hidden: true },
    appTabScreens: screens, openExplorerRoute: (route) => calls.push(`route:${route.type}`),
    hideExplorer: () => calls.push("hide"), showLoggedOutScreen: () => calls.push("signin"),
    guestExplorerOn: false, startupExplorerRoute: null,
  };
  vm.createContext(ctx);
  vm.runInContext(`${fnSource("openGuestExplorer")}; ${fnSource("closeGuestExplorer")}; this.openIt = openGuestExplorer; this.closeIt = closeGuestExplorer; this.on = () => guestExplorerOn;`, ctx);
  ctx.openIt({ type: "address", id: "kaspa:x" });
  assert.equal(ctx.loggedOutScreen.hidden, true);
  assert.equal(ctx.mainAppShell.hidden, false);
  assert.equal(ctx.guestExplorerBar.hidden, false);
  assert.deepEqual(screens.map((s) => s.hidden), [true, false, true]);
  assert.deepEqual(calls, ["add:guest-explorer", "route:address"]);
  calls.length = 0;
  ctx.closeIt();
  assert.equal(ctx.guestExplorerBar.hidden, true);
  assert.deepEqual(calls, ["hide", "remove:guest-explorer", "signin"]);
});

test("a K Explorer link inside the guest Explorer opens there, never through the dock", () => {
  const src = fnSource("openInternalExplorerUrl");
  assert.ok(src.indexOf("if (guestExplorerOn)") < src.indexOf("setActiveAppTab"), "checked before the dock");
});

test("the bar, its Open K, and the styles that hide the dock and toolbar", () => {
  assert.match(html, /data-guest-explorer-bar hidden/);
  assert.match(html, /data-guest-explorer-open>Open K</);
  assert.match(css, /body\.guest-explorer \.sidebar-tabbar/);
  assert.match(css, /body\.guest-explorer \.app-detail > :not\(\[data-app-tab-screen="explorer"\]\)/);
});

test("View in Explorer closes an address's history and Manage Addresses first (they cover every tab)", () => {
  const close = fnSource("closeWindowScreens");
  assert.match(close, /if \(manageAddressScreen && !manageAddressScreen\.hidden\) closeManageAddressScreen\(\);/);
  assert.match(close, /if \(spendingManageScreen && !spendingManageScreen\.hidden\) closeSpendingManageScreen\(\);/);
});

if (failed) process.exit(1);
