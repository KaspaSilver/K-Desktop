// The left dock (owner, 2026-11-12): on a computer the dock runs down the left side and holds every
// screen, grouped by the iOS app each comes from (KaChat, KaPost, KaPay, KaPlay, then the extras),
// with Profile and Settings at the bottom. There is no Kaspa Hub and nothing to customize. Phones
// and narrow windows keep a bottom bar of five, the first of which is More, holding the rest.
// The old saved arrangement (Kaspa Hub and its Customize Dock moves) was removed in Build 289.
export const RAIL_ORDER = [
  // No Public Chats item (owner, 2026-12-02) and no Bots item: they're rows of the Chats list, and the
  // title's filter shows them alone (K db9dc228).
  "chats", "address-book",
  "kaposts",
  // No Buy/Sell item (owner, 2026-11-30): it's Wallet's, opened from Wallet's Buy and Sell (as K).
  "wallet", "portfolio", "cold-storage", "kachat-names",
  // Covenants: a Wallet square again (K 63daa3ed, owner 2026-12-10; a Kaspa Hub section from K 52d9b709). A
  // computer's dock keeps its item, as for Portfolio and Cold Storage (INSIDE_TABS).
  "covenants",
  // No Leaderboard item (K 428a797b): it's a card inside KaPlay > Chess again.
  "chess",
  // Explorer (K 961fc05a) took KaChat Stats' place.
  // No Kasshi item (owner, 2026-12-23, Desktop only; a Hub section on K 35b112ce): it's one of the Websites.
  "explorer", "apps",
  "profile", "settings",
];
/** The dock's foot on a computer: you, then Settings (Log Out, not a tab, comes after them). */
export const DOCK_FOOT = Object.freeze(["profile", "settings"]);
const DOCK_GROUPS = Object.freeze([
  ["Chat", ["chats", "address-book", "kaposts"]],
  ["Money", ["wallet", "portfolio", "cold-storage", "kachat-names", "covenants", "swaps"]],
  ["Play", ["chess"]],
  ["Explore", ["explorer", "apps"]],
]);
/** The names a computer's dock puts over its groups: `[{ name, before }]`, `before` the group's first screen. None when
 *  the person's own order (Settings > Appearance > Dock) mixes the groups, or when there's only one. */
export function dockGroups(dock) {
  const out = [];
  for (const tab of dock) {
    if (DOCK_FOOT.includes(tab)) continue;
    const name = DOCK_GROUPS.find(([, tabs]) => tabs.includes(tab))?.[0];
    if (!name) return [];
    if (out.at(-1)?.name === name) continue;
    if (out.some((group) => group.name === name)) return [];
    out.push({ name, before: tab });
  }
  return out.length > 1 ? out : [];
}
/** Tabs that were replaced: a saved spot or link asking for the old one lands on the new one.
 *  KaChat Stats is gone; the Explorer replaced it (K 961fc05a). Kasshi is one of the Websites. */
export const RETIRED_TABS = Object.freeze({ "kachat-stats": "explorer", kasshi: "apps" });
export function currentTabId(tab) {
  return Object.hasOwn(RETIRED_TABS, tab) ? RETIRED_TABS[tab] : tab;
}
// K's dock, in its order (K 1de489f0 AppTab.defaultDock, owner 2026-12-03): Kaspa Hub (More here), Wallet,
// Chats, Posts, Profile. Posts came out of the Hub, and Settings is behind Profile's gear.
export const PHONE_BAR = ["hub", "wallet", "chats", "kaposts", "profile"];
/** Screens reached from inside a dock tab (K a512e744 AppTab.insideTabs, owner 2026-12-02): Portfolio,
 *  Cold Storage and Covenants (K 63daa3ed, owner 2026-12-10) on Wallet, Contacts on Chats, Settings on Profile
 *  (K 1de489f0). On a phone they are in neither the bar nor More; a computer's dock holds every screen (owner,
 *  2026-11-12) and keeps its items for them. */
export const INSIDE_TABS = Object.freeze({ portfolio: "wallet", "cold-storage": "wallet", covenants: "wallet", "address-book": "chats", settings: "profile" });

/** What the dock holds for the window's width: `{dock, hub}`, the hub being More's list. */
export function dockLayoutFor(wide) {
  if (wide) return { dock: [...RAIL_ORDER], hub: [] };
  return { dock: [...PHONE_BAR], hub: RAIL_ORDER.filter((tab) => !PHONE_BAR.includes(tab) && !Object.hasOwn(INSIDE_TABS, tab)) };
}

// --- Settings > Appearance > Kaspa Hub (K 09c9e601, owner 2026-11-28) --------------------------
// Each Hub section (what a phone keeps under More) can be switched off and the sections reordered,
// saved with the screen's Save. Kept for the whole app, not per account, as K keeps them
// (UserDefaults.standard). Desktop's call (lead, 2026-11-28): a section switched off is hidden
// everywhere, under More and in a computer's left dock; the order is More's, and on a computer the
// Hub sections take the dock's Hub slots in that order while Chats, Posts, Wallet, Profile and Settings
// stay where they are.
export const HUB_HIDDEN_KEY = "kachat_hub_hidden_sections";
export const HUB_ORDER_KEY = "kachat_hub_order_v1";
/** Every Hub section, in the left dock's order: the screens a phone keeps under More. Settings is never
 *  one: it can't be switched off. */
export const HUB_SECTIONS = Object.freeze(RAIL_ORDER.filter((tab) => !PHONE_BAR.includes(tab) && tab !== "settings"));

function knownTabs(list, known) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const saved = String(raw || "").trim();
    if (saved === "kasshi") continue; // Kasshi switched off or moved says nothing about Websites, where it is now
    const tab = currentTabId(saved);
    if (known.includes(tab) && !out.includes(tab)) out.push(tab);
  }
  return out;
}
const knownSections = (list) => knownTabs(list, HUB_SECTIONS);
function parseList(raw) {
  if (Array.isArray(raw)) return raw;
  const text = String(raw ?? "").trim();
  if (!text) return [];
  try { const value = JSON.parse(text); if (Array.isArray(value)) return value; } catch { /* K's comma form */ }
  return text.split(",");
}
/** The sections switched off, from what was saved: a JSON array (or K's comma-separated form);
 *  anything that can't be switched off is dropped. Posts too: it could be until K 345a03c3, and whoever
 *  had it off has it back (owner, 2026-12-03). */
export function parseHubHidden(raw) {
  return knownSections(parseList(raw)).sort();
}
/** The saved order, or null when the person never reordered (alphabetical then). */
export function parseHubOrder(raw) {
  if (raw == null || String(raw).trim() === "") return null;
  const order = knownSections(parseList(raw));
  return order.length ? order : null;
}
/** What Save writes: the hidden list, sorted (so the same switches save the same text). */
export function serializeHubHidden(hidden) {
  return JSON.stringify(knownSections(hidden).sort());
}
export function serializeHubOrder(order) {
  return JSON.stringify(knownSections(order));
}
/** Every section in the order set (any not in it after, alphabetically), or alphabetical by the
 *  name shown when none was set (K DockLayout.ordered). */
export function orderedHubSections(order = null, nameOf = (tab) => tab) {
  const alphabetical = [...HUB_SECTIONS].sort((a, b) => String(nameOf(a)).localeCompare(String(nameOf(b)), undefined, { numeric: true, sensitivity: "base" }));
  const saved = order ? knownSections(order) : [];
  return [...saved, ...alphabetical.filter((tab) => !saved.includes(tab))];
}
/** The sections switched on, in order (K DockLayout.visibleHub). */
export function visibleHubSections({ hidden = [], order = null, nameOf } = {}) {
  const off = new Set(knownSections(hidden));
  return orderedHubSections(order, nameOf).filter((tab) => !off.has(tab));
}
/** Whether a Hub section is switched off. */
export function hubSectionHidden(tab, hidden = []) {
  return knownSections(hidden).includes(currentTabId(tab));
}
/** What More does when tapped (K hubTapped): "none" (no More at all), "open" (one section on:
 *  it opens, no menu) or "menu". */
export function hubTapAction(visible) {
  const count = Array.isArray(visible) ? visible.length : 0;
  return count === 0 ? "none" : count === 1 ? "open" : "menu";
}

/** The dock for the window's width with Settings > Appearance > Kaspa Hub applied: `{dock, hub}`.
 *  Wide: RAIL_ORDER without the sections switched off; once reordered, the Hub sections fill the Hub
 *  slots in that order (the other items keep their places). Narrow: the bar, with More only while a
 *  section is on, and More's sections in order. */
export function hubAwareDockLayout(wide, { hidden = [], order = null, nameOf } = {}) {
  const all = visibleHubSections({ hidden, order, nameOf });
  const visible = wide ? all : all.filter((tab) => !Object.hasOwn(INSIDE_TABS, tab));
  if (wide) {
    const savedOrder = order ? knownSections(order) : null;
    if (!savedOrder) return { dock: RAIL_ORDER.filter((tab) => !HUB_SECTIONS.includes(tab) || visible.includes(tab)), hub: [] };
    const queue = [...visible];
    const dock = [];
    for (const tab of RAIL_ORDER) {
      if (!HUB_SECTIONS.includes(tab)) { dock.push(tab); continue; }
      if (queue.length) dock.push(queue.shift());
    }
    return { dock, hub: [] };
  }
  return { dock: PHONE_BAR.filter((tab) => tab !== "hub" || visible.length > 0), hub: visible };
}
/** `order` with `tab` moved `delta` places (clamped): the keyboard's Arrow Up / Arrow Down on a
 *  row's handle in Settings > Appearance > Kaspa Hub. */
export function moveHubSection(order, tab, delta) {
  const list = [...order];
  const from = list.indexOf(tab);
  if (from < 0) return list;
  const to = Math.max(0, Math.min(list.length - 1, from + Math.trunc(Number(delta) || 0)));
  if (to === from) return list;
  list.splice(from, 1);
  list.splice(to, 0, tab);
  return list;
}
/** The order Settings > Appearance > Kaspa Hub starts from: the saved one; never reordered,
 *  what the person sees now - More's alphabetical list on a phone or narrow window, the left dock's
 *  own order (RAIL_ORDER's Hub sections) on a computer, so one drag there moves only what was
 *  dragged instead of saving the alphabetical list over the dock (audit 2026-11-29). */
export function hubSettingsStartOrder(savedOrder, nameOf, { wide = false } = {}) {
  const saved = savedOrder ? knownSections(savedOrder) : [];
  const list = saved.length || !wide ? orderedHubSections(saved.length ? saved : null, nameOf) : [...HUB_SECTIONS];
  return wide ? list : list.filter((tab) => !Object.hasOwn(INSIDE_TABS, tab));
}
/** What Save writes for the order (K DockLayout.setHubOrder): the new order only when it differs
 *  from the one shown before (hubSettingsStartOrder, so `wide` as the screen opened), else what was
 *  saved (null: never reordered, still alphabetical under More and RAIL_ORDER on a computer). */
export function hubOrderToSave(draftOrder, savedOrder, nameOf, { wide = false } = {}) {
  const shown = hubSettingsStartOrder(savedOrder, nameOf, { wide });
  const next = Array.isArray(draftOrder) ? knownSections(draftOrder) : null;
  if (!next || next.length !== shown.length || next.every((tab, i) => tab === shown[i])) return savedOrder ? knownSections(savedOrder) : null;
  if (wide) return next;
  // A phone's list leaves out the screens inside Wallet and Chats: they keep their places in the order.
  const queue = [...next];
  return orderedHubSections(savedOrder, nameOf).map((tab) => (Object.hasOwn(INSIDE_TABS, tab) ? tab : queue.shift()));
}
