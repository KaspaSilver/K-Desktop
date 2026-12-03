// The left dock and the phone bar (owner, 2026-11-12, Build 281): ui/dock-arrangement.js.
import assert from "node:assert/strict";
import { RAIL_ORDER, PHONE_BAR, INSIDE_TABS, dockLayoutFor } from "../ui/dock-arrangement.js";

// On a computer every screen is in the dock, once, and More is not.
const wide = dockLayoutFor(true);
assert.deepEqual(wide.dock, RAIL_ORDER);
assert.deepEqual(wide.hub, []);
assert.equal(new Set(wide.dock).size, wide.dock.length, "no screen twice");
assert.ok(!wide.dock.includes("hub"), "no More on a computer");
assert.ok(!wide.dock.includes("kachat-bots"), "no Bots screen: the bots are rows of Chats");
// Profile and Settings sit at the bottom.
assert.deepEqual(wide.dock.slice(-2), ["profile", "settings"]);

// On a phone: five in the bar, the first More, and every other screen under More.
const narrow = dockLayoutFor(false);
assert.deepEqual(narrow.dock, PHONE_BAR);
assert.equal(narrow.dock.length, 5);
assert.deepEqual(narrow.dock, ["hub", "wallet", "chats", "kaposts", "profile"], "K 1de489f0");
for (const tab of RAIL_ORDER) {
  // Portfolio and Cold Storage are inside Wallet, Contacts inside Chats, Settings inside Profile: neither in the bar nor
  // in More on a phone; a computer's dock keeps its items for them
  if (tab in INSIDE_TABS) { assert.ok(!narrow.dock.includes(tab) && !narrow.hub.includes(tab) && wide.dock.includes(tab), tab); continue; }
  assert.ok(narrow.dock.includes(tab) !== narrow.hub.includes(tab), `${tab} is in exactly one place`);
}

// Public Chats (owner, 2026-12-02) and the bots (K db9dc228) have no item of their own: they're rows of
// Chats, and its title shows them alone.
for (const tab of ["public-chats", "bots"]) assert.ok(!wide.dock.includes(tab) && !narrow.dock.includes(tab) && !narrow.hub.includes(tab), tab);

// A fresh copy each time: changing one never changes the next.
wide.dock.push("x");
assert.ok(!dockLayoutFor(true).dock.includes("x"));

console.log("dock arrangement: all passed");
