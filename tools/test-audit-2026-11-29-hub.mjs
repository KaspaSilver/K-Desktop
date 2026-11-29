// node tools/test-audit-2026-11-29-hub.mjs - the 2026-11-29 audit's Kaspa Hub settings, accounts and
// leftovers fixes: setActiveAppTab answers whether it showed the tab and its callers stop on a refusal
// (the Explorer falls back to kaspa.stream); a switched-off section still opens from its own in-app
// entry point (Buy/Sell from Wallet, the fund button, a chat's funding card; Usernames from Edit
// Profile; your own Cold Storage address's history) without joining the dock or More; Save and Show
// Profile Badge go through setSettingItem and hold in memory when storage can't take them; another
// tab's Save is followed; on a computer the settings screen starts from the dock's own order; Delete
// Account clears the held payments and the expired-name dismissals; dead code went.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  RAIL_ORDER, HUB_SECTIONS, HUB_HIDDEN_KEY, HUB_ORDER_KEY, orderedHubSections, hubSettingsStartOrder, hubOrderToSave,
  moveHubSection, hubAwareDockLayout, parseHubHidden, parseHubOrder, serializeHubHidden, serializeHubOrder,
} from "../ui/dock-arrangement.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const app = read("ui/app.js");
const hubSettingsJs = read("ui/hub-settings.js");
const notifier = read("ui/kachat-names-notifier.js");
const kaposts = read("ui/kaposts.js");
const swapsCss = read("ui/swaps.css");
const sync = read("engine/sync.js");

let passed = 0;
function test(name, f) { try { f(); passed += 1; console.log(`ok - ${name}`); } catch (e) { console.error(`not ok - ${name}`); throw e; } }
/** A top-level `function name(...) {...}` of ui/app.js, by brace matching. */
function fnSource(name, src = app) {
  const start = src.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} is there`);
  let depth = 0;
  for (let i = src.indexOf(") {", start) + 2; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

const NAMES = {
  "address-book": "Contacts", kaposts: "Posts", portfolio: "Portfolio", "cold-storage": "Cold Storage", "kachat-names": "Usernames",
  swaps: "Buy/Sell", chess: "Arcade", explorer: "Explorer", apps: "Kaspa Websites", kasshi: "Kasshi",
};
const nameOf = (tab) => NAMES[tab] || tab;

test("#1 setActiveAppTab answers: false when refused, true once shown", () => {
  const active = fnSource("setActiveAppTab");
  assert.match(active, /^function setActiveAppTab\(tab, \{ fromEntryPoint = false \} = \{\}\) \{/);
  assert.match(active, /if \(hubSectionSwitchedOff\(tab\) && !viaEntryPoint\) \{ showHubSectionOffToast\(tab\); return false; \}/);
  assert.match(active, /syncSettingsTab\(screenTab === "settings"\);\n  return true;\n\}$/);
  // no other way out of it
  assert.equal((active.match(/\breturn\b/g) || []).length, 2);
});

test("#1 the Explorer off: a K Explorer link opens kaspa.stream, and the Explorer isn't started", () => {
  const run = ({ off, shown = true, testnet = false }) => {
    const calls = [];
    const ctx = {
      IS_TESTNET: testnet,
      KASPA_EXPLORERS: { k: { internal: true }, kaspaStream: { tx: "https://kaspa.stream/transactions/", address: "https://kaspa.stream/addresses/" } },
      currentExplorer: () => ({ internal: true }),
      internalExplorerRoute: (url) => (url === "k" ? { type: "tx", id: "ab".repeat(32) } : null),
      hubSectionSwitchedOff: (tab) => off && tab === "explorer",
      closeOpenSheets: () => calls.push("close"),
      setActiveAppTab: (tab) => { calls.push(`tab:${tab}`); return shown; },
      openExplorerRoute: () => calls.push("route"),
      window: { open: (url, target, features) => calls.push(`open:${url}|${target}|${features}`) },
    };
    vm.createContext(ctx);
    vm.runInContext(`${fnSource("openInternalExplorerUrl")}; ${fnSource("externalExplorerUrl")}; this.open = openInternalExplorerUrl; this.ext = externalExplorerUrl;`, ctx);
    return { result: ctx.open("k"), other: ctx.open("x"), calls, ext: ctx.ext };
  };
  const off = run({ off: true });
  assert.equal(off.result, true);
  assert.equal(off.other, false, "not a K Explorer link: the browser has it");
  assert.deepEqual(off.calls, [`open:https://kaspa.stream/transactions/${"ab".repeat(32)}|_blank|noopener,noreferrer`]);
  assert.equal(run({ off: true, testnet: true }).ext("address", "kaspatest:qq"), "https://tn10.kaspa.stream/addresses/kaspatest:qq");
  const on = run({ off: false });
  assert.deepEqual(on.calls, ["close", "tab:explorer", "route"]);
  const refused = run({ off: false, shown: false });
  assert.deepEqual(refused.calls, ["close", "tab:explorer"], "refused: no route opened off screen");
  // the links themselves point outside while it's off
  assert.match(fnSource("explorerTxUrl"), /if \(currentExplorer\(\)\.internal && hubSectionSwitchedOff\("explorer"\)\) return externalExplorerUrl\("tx", txid\);/);
  assert.match(fnSource("explorerAddressUrl"), /if \(currentExplorer\(\)\.internal && hubSectionSwitchedOff\("explorer"\)\) return externalExplorerUrl\("address", address\);/);
});

test("#1 KaPlay links, KaPost notifications and .kachat rows stop on a refusal", () => {
  assert.match(fnSource("openKaPlayArcadeChallenge"), /if \(!setActiveAppTab\("chess"\)\) return;\n\s*openArcadeChallenge/);
  const bot = fnSource("openKaPlayChallenge");
  assert.match(bot, /if \(hubSectionSwitchedOff\("chess"\)\) \{ showHubSectionOffToast\("chess"\); return; \}/);
  assert.ok(bot.indexOf('hubSectionSwitchedOff("chess")') < bot.indexOf("chessTournamentsMayLeave"), "before any leave-your-game question");
  assert.match(bot, /if \(!setActiveAppTab\("chess"\)\) return;\n\s*if \(mayLeave\) openChessBotChallenge\(challenge\);/);
  assert.match(fnSource("routeNotificationClickNow"), /\{ if \(setActiveAppTab\("kaposts"\)\) openKaPostFromNotification\(route\.txId\); \}/);
  assert.match(fnSource("openGlobalNotification"), /if \(!setActiveAppTab\("kaposts"\)\) return;/);
  assert.match(kaposts, /if \(deps\.openKaPostsTab\?\.\(\) === false\) return;\n\s*if \(target\) resolveAndOpenPost/);
  assert.match(fnSource("openKachatNameFromNotification", notifier), /try \{ if \(showTab\?\.\(\) === false\) return; \} catch/);
  assert.match(fnSource("routeToOwnAddress"), /setActiveAppTab\(hubSectionSwitchedOff\("portfolio"\) \? "wallet" : "portfolio"\);/);
});

test("#2 a switched-off section opens from its own entry point, never from outside, never Posts", () => {
  const active = fnSource("setActiveAppTab");
  assert.match(active, /const viaEntryPoint = fromEntryPoint && tab !== "kaposts" && hubSectionSwitchedOff\(tab\);/);
  assert.match(active, /entryPointScreen = viaEntryPoint \? tab : null;/);
  assert.ok(active.indexOf("entryPointScreen = ") < active.indexOf("hubSection = tab;"));
  // Buy/Sell: Wallet's Buy, Sell, History; the fund button and a chat's funding card go through openBuyKaspa
  const buySell = fnSource("openBuySell");
  assert.match(buySell, /try \{ openSwapFlow\(start, options\); \} catch \{ \/\* not started \*\/ \}\n\s*setActiveAppTab\("swaps", \{ fromEntryPoint: true \}\);/);
  const buy = fnSource("openBuyKaspa");
  assert.match(buy, /openBuySell\("buy", \{ toChatting \}\)/);
  assert.match(buy, /else if \(choice === "card"\) openDebitCardBuy\(\{ toChatting \}\);/);
  assert.doesNotMatch(fnSource("openDebitCardBuy"), /setActiveAppTab/, "the card buy opens no tab at all");
  assert.match(fnSource("openFundChattingAddress"), /openBuyKaspa\(\{ toChatting: true, offersReceive: true \}\)/);
  assert.match(app, /if \(!event\.target\.closest\?\.\("\[data-funding-buy\]"\)\) return;[\s\S]{0,200}openBuyKaspa\(\{ toChatting: true \}\);/);
  assert.match(app, /openSwap: \(coinKey\) => \{ try \{ selectSwapCoin\(coinKey\); \} catch \{ \/\* not started \*\/ \} setActiveAppTab\("swaps", \{ fromEntryPoint: true \}\); \},/);
  // Back from the flow's first step leaves for Wallet: Buy/Sell's own home is the switched-off part
  assert.match(read("ui/swaps.js"), /flowStart = "home";\n[\s\S]{0,300}if \(deps\.sectionSwitchedOff\?\.\(\)\) deps\.leaveSwap\?\.\(\);/);
  assert.match(app, /sectionSwitchedOff: \(\) => hubSectionSwitchedOff\("swaps"\),/);
  assert.match(app, /openKachatNames: \(\) => setActiveAppTab\("kachat-names", \{ fromEntryPoint: true \}\),/);
  assert.match(fnSource("openOwnAddressHistory"), /if \(!setActiveAppTab\("cold-storage", \{ fromEntryPoint: true \}\)\) return true;\n\s*openColdAddressHistory\(address\)/);
  // outside ways in stay refused: Hub cards, deep links, the restored spot
  assert.match(fnSource("openHubCardLink"), /if \(hubSectionSwitchedOff\(card\.tab\)\) \{ showHubSectionOffToast\(card\.tab\); return; \}/);
  assert.match(fnSource("restoreLastAppTab"), /!hubSectionSwitchedOff\(saved\)/);
  assert.doesNotMatch(fnSource("openKaChatInternalLink"), /fromEntryPoint/);
});

test("#2 the entry point's screen isn't bounced by the dock, a resize or a Save", () => {
  const ctx = { entryPointScreen: "swaps", currentAppTab: "swaps", off: new Set(["swaps"]) };
  vm.createContext(ctx);
  vm.runInContext(`function hubSectionSwitchedOff(tab) { return off.has(tab); } ${fnSource("onEntryPointScreen")}; this.on = onEntryPointScreen;`, ctx);
  assert.equal(ctx.on(), true);
  ctx.off.delete("swaps");
  assert.equal(ctx.on(), false, "switched back on: it's an ordinary section again");
  ctx.off.add("swaps");
  ctx.currentAppTab = "wallet";
  assert.equal(ctx.on(), false);
  assert.match(fnSource("applyDockLayout"), /if \(!visible\.includes\(currentAppTab\) && !onEntryPointScreen\(\)\) \{/);
  assert.match(app, /setActiveAppTab\(screen \|\| "chats", \{ fromEntryPoint: Boolean\(screen\) && screen === entryPointScreen \}\);/);
  assert.match(fnSource("hubSettingsChanged"), /\(nowHidden\.includes\(screen\) \|\| !onEntryPointScreen\(\)\)/);
});

/** applyHubSettings with storage that does or doesn't take the write. */
function saveHarness({ storageWorks }) {
  const store = new Map();
  const calls = { toasts: [], changed: [] };
  const ctx = {
    HUB_HIDDEN_KEY, HUB_ORDER_KEY, parseHubHidden, parseHubOrder, serializeHubHidden, serializeHubOrder,
    hubSectionHidden: (tab, hidden) => hidden.includes(tab),
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { if (!storageWorks) throw new Error("full"); store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    showCopyToast: (text) => calls.toasts.push(text),
    hubSettingsChanged: (before) => calls.changed.push(before),
    postsFeatureOn: () => true,
  };
  ctx.setSettingItem = (k, v) => { try { ctx.localStorage.setItem(k, v); return true; } catch { return false; } };
  vm.createContext(ctx);
  vm.runInContext(`${fnSource("hubSettings")}; ${fnSource("applyHubSettings")}; ${fnSource("hubSettingsBefore")};
    this.hubSettings = hubSettings; this.apply = applyHubSettings;`, ctx);
  return { ctx, store, calls };
}

test("#3 Save goes through setSettingItem; unstored, it holds for the session and says so", () => {
  const apply = fnSource("applyHubSettings");
  assert.doesNotMatch(apply, /localStorage\.setItem/);
  assert.match(apply, /setSettingItem\(HUB_HIDDEN_KEY, hiddenText\)/);
  assert.match(app, /^import \{ setSettingItem \} from "\.\/settings-storage\.js";$/m);
  const ok = saveHarness({ storageWorks: true });
  ok.ctx.apply({ hidden: ["swaps"], order: ["kasshi", "chess"] });
  assert.equal(ok.store.get(HUB_HIDDEN_KEY), '["swaps"]');
  assert.equal(ok.store.get(HUB_ORDER_KEY), '["kasshi","chess"]');
  assert.deepEqual(ok.calls.toasts, []);
  assert.deepEqual([...ok.ctx.hubSettings().hidden], ["swaps"], "read back from storage");
  assert.equal(ok.calls.changed.length, 1);
  assert.equal(ok.calls.changed[0].wasHidden.size, 0, "compared with what was on before");
  ok.ctx.apply({ hidden: [], order: null });
  assert.equal(ok.store.has(HUB_ORDER_KEY), false, "never reordered again: the order is removed");
  const full = saveHarness({ storageWorks: false });
  full.ctx.apply({ hidden: ["swaps", "chess"], order: ["kasshi"] });
  assert.equal(full.store.size, 0);
  assert.deepEqual([...full.ctx.hubSettings().hidden], ["chess", "swaps"], "kept in memory");
  assert.deepEqual([...full.ctx.hubSettings().order], ["kasshi"]);
  assert.equal(full.calls.toasts.length, 1);
  assert.match(full.calls.toasts[0], /couldn't be saved/);
});

test("#3 Show Profile Badge: setSettingItem, and the session's value when it couldn't be stored", () => {
  assert.match(app, /const stored = setSettingItem\(profileBadgeKey\(\), badgeSwitch\.checked \? "true" : "false"\);\n\s*profileBadgeShown\.session = stored \? undefined : badgeSwitch\.checked;/);
  assert.match(app, /if \(!stored\) showCopyToast\("Show Profile Badge couldn't be saved/);
  const ctx = { store: new Map(), localStorage: null };
  ctx.localStorage = { getItem: (k) => (ctx.store.has(k) ? ctx.store.get(k) : null) };
  vm.createContext(ctx);
  vm.runInContext(`${fnSource("profileBadgeKey")}; ${fnSource("profileBadgeShown")}; this.shown = profileBadgeShown;`, ctx);
  assert.equal(ctx.shown(), true);
  ctx.store.set("kachat_dock_profile_badge_shown", "false");
  assert.equal(ctx.shown(), false);
  ctx.shown.session = true;
  assert.equal(ctx.shown(), true, "the session's value wins");
});

test("#4 another tab's Save: the cache resets and the apply half runs, nothing is written", () => {
  const start = app.indexOf('window.addEventListener("storage", (event) => {\n  if (event.storageArea && event.storageArea !== localStorage) return;\n  const key = event.key;\n  if (key === null || key === profileBadgeKey()) {');
  assert.ok(start > 0, "the listener");
  const block = app.slice(start, app.indexOf("\n});\n", start) + 4);
  const calls = [];
  let listener = null;
  const ctx = {
    HUB_HIDDEN_KEY, HUB_ORDER_KEY,
    localStorage: { setItem: () => calls.push("WRITE") },
    window: { addEventListener: (type, f) => { assert.equal(type, "storage"); listener = f; } },
    document: { querySelector: () => ({ checked: null }) },
    profileBadgeKey: () => "kachat_dock_profile_badge_shown",
    profileBadgeShown: Object.assign(() => false, { session: true }),
    refreshTabBadges: () => calls.push("badges"),
    hubSettings: Object.assign(() => ({ hidden: [] }), { value: { hidden: ["x"] } }),
    hubSettingsBefore: () => { calls.push("before"); return { wasHidden: new Set() }; },
    hubSettingsChanged: () => calls.push(`changed:${ctx.hubSettings.value}`),
  };
  vm.createContext(ctx);
  vm.runInContext(block, ctx);
  listener({ key: HUB_HIDDEN_KEY, storageArea: ctx.localStorage });
  assert.deepEqual(calls, ["before", "changed:null"], "read before the reset, applied after");
  calls.length = 0;
  listener({ key: HUB_ORDER_KEY, storageArea: ctx.localStorage });
  assert.deepEqual(calls, ["before", "changed:null"]);
  calls.length = 0;
  listener({ key: "kachat_dock_profile_badge_shown", storageArea: ctx.localStorage });
  assert.deepEqual(calls, ["badges"]);
  assert.equal(ctx.profileBadgeShown.session, undefined, "the stored value is read again");
  calls.length = 0;
  listener({ key: "something-else", storageArea: ctx.localStorage });
  assert.deepEqual(calls, []);
  listener({ key: HUB_HIDDEN_KEY, storageArea: {} });
  assert.deepEqual(calls, [], "sessionStorage isn't ours");
  listener({ key: null, storageArea: ctx.localStorage });
  assert.deepEqual(calls, ["badges", "before", "changed:null"], "cleared: everything follows");
  // the apply half closes a now-hidden screen, tells Posts, and redraws the dock and the badges
  const changed = fnSource("hubSettingsChanged");
  for (const part of [/dockPrefs = currentDockLayout\(\);/, /applyDockLayout\(\);/, /postsFeatureSwitched\(\);/, /refreshTabBadges\(\);/, /closeHubMenu\(\);/, /explorerToHome\(\);/]) assert.match(changed, part);
  assert.doesNotMatch(changed, /setSettingItem|localStorage\.setItem/);
});

test("#5 a computer's settings screen starts from the dock's own order, not alphabetical", () => {
  const railSections = RAIL_ORDER.filter((tab) => HUB_SECTIONS.includes(tab));
  assert.deepEqual(hubSettingsStartOrder(null, nameOf, { wide: true }), railSections);
  assert.deepEqual(hubSettingsStartOrder(null, nameOf, { wide: false }), orderedHubSections(null, nameOf), "a phone's More: alphabetical");
  assert.deepEqual(hubSettingsStartOrder(null, nameOf), orderedHubSections(null, nameOf));
  assert.deepEqual(hubSettingsStartOrder(["kasshi"], nameOf, { wide: true }), orderedHubSections(["kasshi"], nameOf), "saved: the saved order either way");
  // opened and saved unchanged on a computer: nothing saved, the dock as it was
  assert.equal(hubOrderToSave(hubSettingsStartOrder(null, nameOf, { wide: true }), null, nameOf, { wide: true }), null);
  // one drag moves only what was dragged
  const dragged = moveHubSection(railSections, "kasshi", -1);
  const saved = hubOrderToSave(dragged, null, nameOf, { wide: true });
  assert.deepEqual(saved, dragged);
  const before = hubAwareDockLayout(true, { nameOf }).dock;
  const after = hubAwareDockLayout(true, { order: saved, nameOf }).dock;
  const moved = before.filter((tab, i) => after[i] !== tab);
  assert.deepEqual(moved.sort(), ["apps", "kasshi"], "the dock only swaps the two");
  // the old bug: the alphabetical list saved over the dock
  assert.notDeepEqual(hubAwareDockLayout(true, { order: moveHubSection(orderedHubSections(null, nameOf), "kasshi", -1), nameOf }).dock.filter((t) => HUB_SECTIONS.includes(t)), dragged);
  assert.match(hubSettingsJs, /const wide = Boolean\(deps\.wide\?\.\(\)\);\n\s*draft = \{ order: hubSettingsStartOrder\(saved\.order, deps\.nameOf, \{ wide \}\), hidden: new Set\(saved\.hidden\), wide \};/);
  assert.match(hubSettingsJs, /hubOrderToSave\(draft\.order, saved\.order, deps\.nameOf, \{ wide: draft\.wide \}\)/);
  assert.match(app, /save: applyHubSettings,\n\s*wide: \(\) => WIDE_DOCK_QUERY\.matches,/);
});

test("#6 Delete Account clears the held payments and the expired-name dismissals, every encoding", () => {
  assert.match(sync, /const heldPaymentsKey = \(wallet\) => `kachat-held-payments-v1:\$\{String\(wallet \|\| ""\)\.toLowerCase\(\)\}`;/, "the key engine/sync.js files under");
  assert.match(fnSource("kachatExpiredDismissStoreKey"), /`kachatExpiredBannerDismissed\.\$\{String\(address \|\| ""\)\.toLowerCase\(\)\}`/);
  const removal = fnSource("removeAccountScopedLocalData");
  const loop = removal.slice(removal.indexOf('for (const encoded of new Set([cleanAddress, reencodeAddress(cleanAddress, "kaspa"), reencodeAddress(cleanAddress, "kaspatest")])) {'));
  assert.ok(loop.length < removal.length, "the per-encoding loop");
  assert.match(loop, /localStorage\.removeItem\(`kachat-held-payments-v1:\$\{String\(encoded\)\.toLowerCase\(\)\}`\)/);
  assert.match(loop, /localStorage\.removeItem\(kachatExpiredDismissStoreKey\(encoded\)\)/);
});

test("#7 dead code and stale comments", () => {
  assert.doesNotMatch(app, /data-open-chatting-address/);
  assert.doesNotMatch(swapsCss, /\.swap-address-row\b|\.swap-kusdt-from-row\b/);
  assert.match(swapsCss, /\.swap-address-copy \{/, "the parts still drawn stay");
  assert.doesNotMatch(app, /Buy Kaspa with Debit Card isn't on Desktop/);
  assert.doesNotMatch(app, /shown now: it goes on the Manage Addresses list/);
  assert.match(app, /waits off Manage Addresses until it's paid\n\s*\/\/ \(K 09c9e601 revealFreshReceiveAddress\)/);
  assert.doesNotMatch(app, /dock-arrangement\.js dockLayoutFor\)/, "the app's dock is hubAwareDockLayout");
});

console.log(`audit 2026-11-29 hub: ${passed} passed`);
