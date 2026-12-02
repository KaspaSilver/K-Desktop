// K b2d6775c, the per-address Received switch: Manage Addresses' ⋮ on each address (and a new one on
// the Chatting Address) turns its Received KAS notification off or on; cards show a Notifies /
// Silent tag (ringsOnReceive: Address Activity, Notify on receive for spending addresses, the
// address's own switch). The bell still lists every receive; silenced addresses leave the push
// registration's watch-only set. Plain node, run from the repo root:
//
//   node tools/test-ios-b2d6775c-receive-switch.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseMutedAddresses, withAddressSwitch, ringsOnReceive } from "../ui/address-activity.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const css = read("ui/styles.css");
const between = (start, end) => {
  const from = app.indexOf(start);
  const to = app.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `markers found: ${start}`);
  return app.slice(from, to);
};
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("the stored list reads lowercased, and anything unreadable is none", () => {
  assert.deepEqual([...parseMutedAddresses('["Kaspa:QAB", " kaspa:qcd "]')], ["kaspa:qab", "kaspa:qcd"]);
  assert.equal(parseMutedAddresses("not json").size, 0);
  assert.equal(parseMutedAddresses('{"a":1}').size, 0);
  assert.equal(parseMutedAddresses(null).size, 0);
});

test("turning a switch off or on gives the sorted list to store, or null when nothing changes", () => {
  const none = new Set();
  assert.deepEqual(withAddressSwitch(none, "kaspa:QZZ", false), ["kaspa:qzz"]);
  const some = new Set(["kaspa:qzz"]);
  assert.deepEqual(withAddressSwitch(some, "kaspa:qaa", false), ["kaspa:qaa", "kaspa:qzz"]);
  assert.deepEqual(withAddressSwitch(some, "KASPA:QZZ", true), []);
  assert.equal(withAddressSwitch(some, "kaspa:qzz", false), null, "already off");
  assert.equal(withAddressSwitch(none, "kaspa:qzz", true), null, "already on");
  assert.equal(withAddressSwitch(none, "", false), null);
});

test("ringsOnReceive: Address Activity AND (chatting OR Notify on receive) AND the address's own switch", () => {
  const on = { featureEnabled: true, spendingEnabled: true, switchOn: true };
  assert.equal(ringsOnReceive({ ...on, isChatting: false }), true);
  assert.equal(ringsOnReceive({ ...on, isChatting: true }), true);
  assert.equal(ringsOnReceive({ ...on, featureEnabled: false, isChatting: true }), false);
  assert.equal(ringsOnReceive({ ...on, switchOn: false, isChatting: true }), false);
  assert.equal(ringsOnReceive({ ...on, switchOn: false, isChatting: false }), false);
  // the spending switch doesn't silence the Chatting Address
  assert.equal(ringsOnReceive({ ...on, spendingEnabled: false, isChatting: false }), false);
  assert.equal(ringsOnReceive({ ...on, spendingEnabled: false, isChatting: true }), true);
});

test("the switch is account-scoped storage, and pushes the registration on change", () => {
  assert.match(app, /const RECEIVE_NOTIFY_MUTED_KEY = "kachat-receive-notify-muted-v1";/);
  const set = between("function setAddressReceiveSwitch(", "\n}\n");
  assert.match(set, /localStorage\.setItem\(accountScopedKey\(RECEIVE_NOTIFY_MUTED_KEY\), JSON\.stringify\(next\)\)/);
  assert.match(set, /scheduleWebPushSync\(\)/);
  assert.match(between("function receiveNotifyMutedSet(", "\n}\n"), /accountScopedKey\(RECEIVE_NOTIFY_MUTED_KEY\)/);
  // removed with the account: every key under its prefix goes
  assert.match(app, /if \(key\?\.startsWith\(prefix\) && !key\.endsWith\(":kachat-kns-pending-reveals-v1"\)\) localStorage\.removeItem\(key\);/);
});

test("a silenced address stays quiet but still reaches the bell, and leaves the push watch-only set", () => {
  const map = between("function addressActivityWatchedMap(", "\n}\n");
  assert.match(map, /const muted = receiveNotifyMutedSet\(\);/);
  assert.match(map, /if \(muted\.has\(address\.toLowerCase\(\)\)\) map\.delete\(address\);/);
  // the muted list keeps its balance read, so the bell still gets the receive (rings: false)
  const quiet = between("function addressActivityMutedList(", "\n}\n");
  assert.match(quiet, /const own = receiveNotifyMutedSet\(\);/);
  assert.match(quiet, /\[engine\.address \|\| "", \.\.\.spendingWatchedAddressList\(\), \.\.\.listColdWatchedAddresses\(\)/);
  // the Chatting Address added after the delete that keeps it out otherwise
  assert.ok(quiet.indexOf('muted.delete(engine.address || "")') < quiet.indexOf("const own = receiveNotifyMutedSet()"));
  // a silenced Chatting Address keeps its plain-transfers-only rule in the bell
  assert.match(between("function addressActivityQuietKind(", "\n}\n"), /if \(engine\.address && address === engine\.address\) return "chatting";/);
  assert.match(app, /const rings = addressActivityFeatureEnabled\(\) && watched\.has\(address\);/);
  // the push registration's watch-only addresses come from the watched map
  assert.match(app, /const entries = \[\.\.\.addressActivityWatchedMap\(\)\.entries\(\)\]\.filter\(\(\[, kind\]\) => kind !== "chatting"\);/);
});

test("each card shows Notifies (bell) or Silent, from ringsOnReceive", () => {
  const tag = between("function receiveNotifyTagHtml(", "\n}\n");
  assert.match(tag, /\$\{on \? "Notifies" : "Silent"\}/);
  assert.match(tag, /receive-notify-tag \$\{on \? "on" : "off"\}/);
  assert.match(tag, /Receive notifications on/);
  assert.match(tag, /Receive notifications off/);
  assert.match(tag, /<svg viewBox="0 0 24 24"/);
  const rings = between("function addressRingsOnReceive(", "\n}\n");
  assert.match(rings, /featureEnabled: addressActivityFeatureEnabled\(\)/);
  assert.match(rings, /spendingEnabled: spendingReceiveNotifyEnabled\(\)/);
  assert.match(rings, /switchOn: isAddressReceiveSwitchOn\(address\)/);
  const row = between("function spendingRowHtml(", "\n}\n");
  assert.match(row, /\$\{addressCardUsageHtml\(used\)\}\$\{receiveNotifyTagHtml\(addressRingsOnReceive\(address\)\)\}/);
  const chatting = between("function chattingAddressRowHtml(", "\n}\n");
  assert.match(chatting, /receiveNotifyTagHtml\(addressRingsOnReceive\(engine\.address, \{ isChatting: true \}\)\)/);
  // styled like the quantum tag
  assert.match(css, /\.receive-notify-tag \{[^}]*border-radius: 999px;[^}]*font-size: 12px;[^}]*font-weight: 600;/);
  assert.match(css, /\.receive-notify-tag\.on \{ color: var\(--kaspa-ink\); background: color-mix\(in srgb, var\(--kaspa\) 15%, transparent\); \}/);
  assert.match(css, /\.receive-notify-tag\.off \{ color: var\(--muted\); background: var\(--fill-tertiary\); \}/);
});

test("the ⋮ has K's Turn Off / On Notifications with K's wording", () => {
  const option = between("function receiveSwitchOption(", "\n}\n");
  assert.match(option, /title: on \? "Turn Off Notifications" : "Turn On Notifications"/);
  assert.match(option, /"Stops the notification when Kaspa arrives on this address\. It isn't listed in Notifications either\."/);
  assert.match(option, /"Stops the notification when Kaspa is sent to this address outside a chat\. It isn't listed in Notifications either\."/);
  assert.match(option, /"Notifies you when Kaspa arrives on this address\."/);
  assert.match(option, /"Received notifications are off in Settings > Notifications > Wallet, so this address doesn't notify now\."/);
  assert.match(option, /const appWideOff = on && !addressRingsOnReceive\(address, \{ isChatting \}\);/);
  // spending: Send to Chatting Address, the switch, Hide (K's order)
  const menu = between('const menuToggle = event.target.closest("[data-spending-menu-toggle]");', "\n  }\n");
  const send = menu.indexOf('id: "send-chatting"');
  const sw = menu.indexOf("receiveSwitchOption(address, { isChatting: false })");
  const hide = menu.indexOf('id: "hide"');
  assert.ok(send >= 0 && sw > send && hide > sw);
  assert.match(menu, /if \(choice === "receive-switch"\) \{ flipAddressReceiveSwitch\(address\); return; \}/);
  // the Chatting Address's ⋮: only the switch
  assert.match(app, /data-chatting-menu-toggle aria-label="More for Chatting Address"/);
  const chattingMenu = between('if (event.target.closest("[data-chatting-menu-toggle]")) {', "\n  }\n");
  assert.match(chattingMenu, /chooseDialog\(\{ title: "Chatting Address", options: \[receiveSwitchOption\(address, \{ isChatting: true \}\)\] \}\)/);
  // before the card's own open handler takes the click
  assert.ok(app.indexOf('event.target.closest("[data-chatting-menu-toggle]")') < app.indexOf('event.target.closest("[data-spending-open-chatting]")'));
  const flip = between("function flipAddressReceiveSwitch(", "\n}\n");
  assert.match(flip, /setAddressReceiveSwitch\(!isAddressReceiveSwitchOn\(address\), address\);/);
  assert.match(flip, /renderSpendingList\(\);/);
});

test("Notify on receive redraws the tags and updates the push registration", () => {
  // (the switch is in Settings > Notifications > Wallet since 2026-11-30, as on K; its listener
  // follows the sync that reads it for the account on screen)
  const toggle = between("    syncSpendingReceiveToggle();\n    toggle.addEventListener(", "\n}\n");
  assert.match(toggle, /setSpendingReceiveNotifyEnabled\(toggle\.checked\);\n\s*\/\/[^\n]*\n\s*renderSpendingList\(\);\n\s*try \{ scheduleWebPushSync\(\); \}/);
});

console.log(`ios b2d6775c receive switch: ${passed} passed`);
