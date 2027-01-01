// The app's one panel of choices (K db9dc228 FloatingActionMenu, K a512e744 FloatingActionPanel, owner
// 2026-12-02): glass, a round icon and a name on each row. These raise it:
//   - a floating button with more than one choice (Chats' +, Posts' and Profile's pencil, Portfolio's +,
//     Contacts' +, Wallet's Transact pill): tap it and then a choice, or hold it, slide to a choice and let go;
//   - a title that is its screen's filter (ui/title-picker.js), the panel under it;
//   - a chat's + (K 1de489f0 panelMenuPress .above), the panel over it;
//   - More on a phone's dock, and Profile on either dock (the saved accounts), held or slid up from (a tap
//     is the dock's own);
//   - a chat row or a pin, held or right-clicked: it lifts over the dimmed list with its menu
//     (attachHoldMenu), as an app does on the Home Screen;
//   - an address card's ⋮, an address page's options and a Cold Storage card's trash (K e36493c5 PanelMenuDots,
//     owner 2026-12-03; sheets and alerts before), beside it;
//   - a question or a notice no button on screen asks for, in the middle of the screen (askInPanel);
//   - a message in a chat, a group or a public chat (K 345a03c3 MessageHold, owner 2026-12-03; a sheet of
//     tiles before): the same, its quick reactions in the panel (openMessageHold).
//
// No DOM at import time and no CSS import (ui/action-menu.css comes in through ui/app.js). Buttons are
// matched by selector when they're pressed, so a screen may redraw its button freely.

const menus = []; // [selector, config]
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const XMARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const CHEVRON_LEFT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5"/></svg>';
const CHECK = '<svg class="action-menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

/** Held this long, or moved this far, a press opens the panel and letting go picks. */
export const ACTION_HOLD_MS = 220;
export const ACTION_SLIDE_PX = 10;
/** Nothing lights up until the pointer has moved this far: a panel can come to rest under it (K picksFrom). */
export const ACTION_PICKS_FROM_PX = 16;
/** A row or a pin: a little longer, as the list is also scrolled and swiped. */
export const ROW_HOLD_MS = 380;
/** The second click of a double click lands on whatever just came up under it: nothing acts this soon. */
const TOO_SOON_MS = 300;
/** A panel with a line under its names is this wide (K PanelMenuOverlay.width). */
const HINTED_WIDTH = 310;

/**
 * `selector`: the button. `config`: `label` (the panel's name), `width`, `items: () => [{ id, title,
 * hint, icon, picture, startsGroup, destructive, checked, badge, action }]` (`checked` true or false makes
 * the rows a choice, the true one with a check; `picture` markup takes the round icon's place; `showsHint`
 * draws the hint under the name; `next` are the choices it asks for next, which take the rows' place in the
 * same panel under its own name, that going back, with `nextNote` under it),
 * `placement`: "button" (a round button at the bottom right, the default), "pill" (a wide one at the
 * bottom center), "title" (under a title), "above" (a composer's +: over it, from its right edge,
 * following it as the keyboard goes), "card" (a card's ⋮: from its right edge, on whichever side has the room;
 * the list still scrolls from it) or "dock" (over a dock item; `align: "end"` from the right), and `intercept: () => boolean`, run first on a press that would open it: true when the
 * screen handled it another way. `holdOnly`: a tap is the button's own; only holding or sliding up
 * opens the panel, while `canHold()`. `onRowContext(id)`: a right-click on a row. `items`, `question` and `warning` are asked with the
 * button pressed. `question`: `{ title, note }` over the rows, which answer it (nothing else closes it); a hold does
 * nothing then, the answer is always a tap of its own. `warning`: a line under the rows.
 */
export function registerActionMenu(selector, config) { menus.push([selector, config]); }

const reactionsHtml = (reactions) => `<div class="action-menu-reactions" role="group" aria-label="Reactions">${reactions.map((item) => `<button type="button" class="action-menu-reaction${item.more ? " more" : ""}${item.current ? " current" : ""}" role="menuitem" data-action-menu-item="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)}"${item.current ? ' aria-pressed="true"' : ""}>${escapeHtml(item.text)}</button>`).join("")}</div>`;
export function actionMenuRowsHtml(items) {
  return items.map((item) => {
    const choice = typeof item.checked === "boolean";
    return `${item.startsGroup ? '<span class="action-menu-divider" role="separator"></span>' : ""}<button type="button" class="action-menu-row${item.destructive ? " destructive" : ""}${item.disabled ? " disabled" : ""}" role="${choice ? "menuitemradio" : "menuitem"}"${item.disabled ? ' disabled aria-disabled="true"' : ""}${choice ? ` aria-checked="${item.checked}"` : ""} data-action-menu-item="${escapeHtml(item.id)}"${item.back ? ' aria-label="Back"' : ""}${item.hint ? `${item.showsHint ? "" : ` title="${escapeHtml(item.hint)}"`} aria-description="${escapeHtml(item.hint)}"` : ""}><span class="action-menu-icon${item.picture ? " picture" : ""}" aria-hidden="true">${item.picture || item.icon || ""}</span>${item.showsHint && item.hint ? `<span class="action-menu-copy"><span class="action-menu-name">${escapeHtml(item.title)}</span><small>${escapeHtml(item.hint)}</small></span>` : `<span class="action-menu-name">${escapeHtml(item.title)}</span>`}${item.badge ? `<span class="action-menu-badge">${escapeHtml(item.badge)}</span>` : ""}${item.checked ? CHECK : ""}</button>`;
  }).join("");
}

const WARNING = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.9 2.600 17.5a2 2 0 0 0 1.700 3h15.400a2 2 0 0 0 1.700-3L13.700 3.900a2 2 0 0 0-3.400 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>';
const questionHtml = (question) => `<div class="action-menu-question"><strong id="action-menu-question" role="heading" aria-level="2">${escapeHtml(question.title)}</strong>${question.amount ? `<b class="action-menu-amount${question.amount.length > 20 ? " longest" : question.amount.length > 14 ? " long" : ""}">${escapeHtml(question.amount)}</b>` : ""}${question.note ? `<p>${escapeHtml(question.note)}</p>` : ""}</div><span class="action-menu-divider" role="separator"></span>`;
const warningHtml = (text) => `<span class="action-menu-divider" role="separator"></span><p class="action-menu-warning">${WARNING}<span>${escapeHtml(text)}</span></p>`;
const given = (value, button) => (typeof value === "function" ? value(button) : value) || null;

/** The choice at a height, for a finger a little wide of the panel too (K item(at:)). `rows` are
 *  `{ id, top, bottom }` (with `left` and `right` when several share a line), `panel` `{ left, right }`. */
export function actionItemAt({ x, y }, rows, panel) {
  if (x < panel.left - 24 || x > panel.right + 20) return null;
  return rows.find((row) => y >= row.top - 1 && y <= row.bottom + 1 && (row.left == null || (x >= row.left && x <= row.right)))?.id ?? null;
}

/** Where a held row's or pin's panel goes (K ChatHoldOverlay): below it, or above when there's no
 *  room; a row is wide, so its panel comes out under the finger, a pin's under its middle. `area`: the list's own
 *  sides, which it keeps to when there's room. */
export function holdPanelPlace({ source, point, isRow, width, height, viewport, area = null, gap = isRow ? 10 : 6 }) {
  const fits = area && area.right - area.left >= width + 24;
  const min = fits ? area.left + 12 : 12;
  const max = (fits ? area.right : viewport.width) - width - 12;
  const from = isRow ? point.x : source.left + source.width / 2;
  const left = Math.min(Math.max(from - width / 2, min), Math.max(min, max));
  const below = source.bottom + gap;
  const fitsBelow = below + height <= viewport.height - 8;
  const top = fitsBelow ? below : Math.max(8, source.top - gap - height);
  return { left, top, originX: Math.round(from - left), originY: fitsBelow ? 0 : height };
}

/** A held message and its menu (K MessageHoldOverlay): the menu always under it. It moves up when there's no
 *  room, and shrinks when it's too tall for both. `source`: what's seen of it; `panel` is the menu's size. */
export function messageHoldPlace({ source, panel, viewport, top = 12, bottom = viewport.height - 12, gap = 10 }) {
  const width = source.right - source.left, height = source.bottom - source.top;
  const room = Math.max(40, bottom - top - gap - panel.height);
  const scale = Math.min(1.04, room / height);
  const trailing = (source.left + source.right) / 2 > viewport.width / 2;
  const y = Math.max(top, Math.min(source.top + (height - height * scale) / 2, bottom - panel.height - gap - height * scale));
  const side = trailing ? source.right - panel.width : source.left;
  return {
    scale, trailing, top: y, left: trailing ? source.right - width * scale : source.left,
    panelLeft: Math.min(Math.max(side, 12), Math.max(12, viewport.width - panel.width - 12)),
    panelTop: y + height * scale + gap,
  };
}

let open = null; // { root, panel, items, button, config, release, openedAt, before }
let press = null; // { id, x, y, sliding, timer, button, config }
let suppressClick = false;

export function closeActionMenu({ focus = false } = {}) {
  if (!open) return;
  const { root, button, release } = open;
  open = null;
  root.remove();
  release?.();
  if (button) {
    button.setAttribute("aria-expanded", "false");
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }
}
/** Whether a panel is up (`button`: that button's own). */
export function actionMenuIsOpen(button = null) { return Boolean(open) && (!button || open.button === button); }

function mountPanel(items, label, extra = "", reactions = [], { question = null, warning = null } = {}) {
  const root = document.createElement("div");
  root.className = "action-menu-root";
  root.setAttribute("data-action-menu", "");
  root.innerHTML = `<div class="action-menu-dim"></div>${extra}
    <div class="action-menu" ${question ? 'role="dialog" aria-modal="true" aria-labelledby="action-menu-question"' : `role="menu" aria-label="${escapeHtml(label)}"`}>${question ? questionHtml(question) : ""}${reactions.length ? reactionsHtml(reactions) : ""}${actionMenuRowsHtml(items)}${warning ? warningHtml(warning) : ""}</div>`;
  document.body.appendChild(root);
  return { root, panel: root.querySelector(".action-menu") };
}

/** Over a composer's +, from its right edge; with more choices than fit, the rows close up, then scroll. */
function placeAbove(panel, at) {
  panel.style.right = `${Math.max(8, window.innerWidth - at.right)}px`;
  panel.style.bottom = `${window.innerHeight - at.top + 8}px`;
  const room = Math.max(120, at.top - 16);
  panel.style.maxHeight = `${room}px`;
  panel.classList.remove("close-rows");
  if (panel.scrollHeight > room) panel.classList.add("close-rows");
}
/** The panel stays over its button while the page moves under it (a phone's keyboard going down). */
function followButton(mine, at) {
  let last = at;
  const step = () => {
    if (open !== mine) return;
    const now = mine.button.getBoundingClientRect();
    if (!now.width) { closeActionMenu(); return; }
    if (now.top !== last.top || now.right !== last.right) { last = now; placeAbove(mine.panel, now); }
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

function openActionMenu(button, config, { focus = false } = {}) {
  closeActionMenu();
  const items = config.items(button);
  if (!items?.length) return;
  config.onOpen?.();
  const placement = config.placement || "button";
  const question = given(config.question, button);
  const { root, panel } = mountPanel(items, config.label, "", [], { question, warning: given(config.warning, button) });
  root.classList.add(`at-${placement}`);
  const at = button.getBoundingClientRect();
  const width = question ? HINTED_WIDTH : panelWidth(items, config);
  if (placement === "card") {
    const fit = Math.min(width, window.innerWidth - 16);
    panel.style.width = `${fit}px`;
    panel.style.left = `${Math.max(8, Math.min(at.right - fit, window.innerWidth - fit - 8))}px`;
    const over = window.innerHeight - at.bottom - 14 < panel.offsetHeight && at.top > window.innerHeight - at.bottom;
    root.classList.toggle("over", over);
    panel.style[over ? "bottom" : "top"] = `${over ? window.innerHeight - at.top + 6 : at.bottom + 6}px`;
    panel.style.maxHeight = `${Math.max(120, (over ? at.top : window.innerHeight - at.bottom) - 14)}px`;
  } else if (placement === "title") {
    panel.style.width = `${Math.min(width, window.innerWidth - 16)}px`;
    panel.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.top = `${at.bottom + 6}px`;
    panel.style.maxHeight = `${Math.max(120, window.innerHeight - at.bottom - 14)}px`;
  } else if (placement === "above") {
    panel.style.width = `${Math.min(width, window.innerWidth - 16)}px`;
    placeAbove(panel, at);
  } else if (placement === "dock") {
    const dock = (button.closest("nav") || button).getBoundingClientRect();
    if (dock.height > dock.width) {
      // a computer's dock, down the left side: over the item itself
      root.classList.add("at-side-dock");
      panel.style.left = `${at.left}px`;
      panel.style.width = `${Math.min(width, window.innerWidth - at.left - 16)}px`;
      panel.style.bottom = `${window.innerHeight - at.top + 8}px`;
    } else {
      panel.style[config.align === "end" ? "right" : "left"] = "16px";
      panel.style.width = `${Math.min(window.innerWidth * (config.align === "end" ? 0.7 : 0.64), 300)}px`;
      panel.style.bottom = `${Math.max(8, window.innerHeight - dock.top + 8)}px`;
    }
    root.classList.toggle("align-end", config.align === "end");
    panel.style.maxHeight = `${Math.round(window.innerHeight * 0.5)}px`;
  } else {
    // a button at the top of the page (a computer's, ui/wide-layout.css) has its choices under it
    const below = window.innerWidth >= 860 && at.top < window.innerHeight / 3;
    if (placement === "pill") {
      const fit = Math.min(width, window.innerWidth - 16);
      const left = below ? (document.documentElement.dir === "rtl" ? at.left : at.right - fit) : at.left + (at.width - fit) / 2;
      panel.style.width = `${fit}px`;
      panel.style.left = `${Math.max(8, Math.min(left, window.innerWidth - fit - 8))}px`;
    } else {
      const right = Math.max(8, window.innerWidth - at.right);
      panel.style.width = `${Math.min(width, window.innerWidth - right - 8)}px`;
      panel.style.right = `${right}px`;
    }
    root.classList.toggle("opens-below", below);
    panel.style[below ? "top" : "bottom"] = `${below ? at.bottom + 12 : window.innerHeight - at.top + 12}px`;
    panel.style.maxHeight = `${Math.max(120, (below ? window.innerHeight - at.bottom : at.top) - 24)}px`;
    // the button itself, an X while its panel is up
    const close = document.createElement("button");
    close.type = "button";
    close.className = "action-menu-close";
    close.setAttribute("data-action-menu-close", "");
    close.setAttribute("aria-label", "Close");
    close.innerHTML = placement === "pill" ? `${XMARK}<span>Close</span>` : XMARK;
    Object.assign(close.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
    root.appendChild(close);
  }
  button.setAttribute("aria-expanded", "true");
  // a question is answered, never closed by a click outside (K f4e704f4 mustAnswer); a menu still closes
  open = { root, panel, items, button, config, keepsOpen: Boolean(question) };
  if (placement === "above") followButton(open, at);
  if (focus) (panel.querySelector('[aria-checked="true"]') || panel.querySelector("[data-action-menu-item]"))?.focus({ preventScroll: true });
}

/**
 * A question or a notice in the middle of the screen, in the same panel (K e36493c5 panelQuestion, owner
 * 2026-12-03; an alert before). Answers with the choice's id. Only a choice closes it, never a click outside or Escape
 * (K f4e704f4, owner 2026-12-25), and a resize of the window keeps it up too: there's always a choice that backs out, last.
 * `choices`: `[{ id, title, hint, showsHint, icon, picture, checked, startsGroup, destructive, run }]` (`run` is called in the
 * click itself, for what a browser only allows there: a new tab, the clipboard); `warning`: a line under them;
 * `amount`: large under the title, what a payment moved (K 12f86a71).
 */
export function askInPanel({ title, amount = "", note = "", choices, warning = "" }) {
  closeActionMenu();
  return new Promise((resolve) => {
    let answer = choices.at(-1)?.id ?? null;
    // the rows go by their place, so an id that isn't a string (a number, a symbol) comes back as it was
    const items = choices.map((choice, index) => ({ ...choice, id: `choice-${index}`, action: () => { answer = choice.id; choice.run?.(); } }));
    const { root, panel } = mountPanel(items, title, "", [], { question: { title, amount: String(amount || ""), note }, warning: warning || null });
    root.classList.add("at-middle");
    panel.style.width = `${Math.min(320, window.innerWidth - 40)}px`;
    panel.style.maxHeight = `${window.innerHeight - 40}px`;
    const before = document.activeElement;
    // the choice's action runs after the panel has closed, and says which it was
    open = { root, panel, items, button: null, config: null, keepsOpen: true, openedAt: performance.now(), release: () => {
      window.setTimeout(() => { if (before?.isConnected) before.focus?.({ preventScroll: true }); resolve(answer); });
    } };
    panel.querySelector("[data-action-menu-item]")?.focus({ preventScroll: true });
  });
}
/** Something went wrong: what, and OK. */
export const noticeInPanel = (title, note) => askInPanel({ title, note, choices: [{ id: "ok", title: "OK", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>' }] });

/** A copy of `el` for over the dim, without what the page finds elements by. */
function cleanCopy(el, deep) {
  const copy = el.cloneNode(deep);
  for (const node of deep ? [copy, ...copy.querySelectorAll("*")] : [copy]) {
    for (const { name } of [...node.attributes]) if (name.startsWith("data-") || name === "id" || name === "hidden" || name === "tabindex") node.removeAttribute(name);
  }
  return copy;
}
function scrollerOf(el) {
  for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
    if (/(auto|scroll)/.test(window.getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * Lifts a message over the dimmed chat with its menu under it (K 345a03c3 MessageHold): its quick reactions
 * first (`reactions`: `[{ id, text, title, current, more, action }]`), then `items`. `follow`: the pointer
 * still holding it, whose slide picks.
 */
export function openMessageHold({ source, items, reactions = [], label = "Message", follow = null, point = null }) {
  closeActionMenu();
  if (!source?.isConnected || !(items.length || reactions.length)) return;
  source.classList.remove("hold-sinking");
  const scroller = scrollerOf(source);
  const whole = source.getBoundingClientRect();
  const shown = scroller?.getBoundingClientRect();
  // what of it isn't under the chat's header or its message field
  let seen = { left: whole.left, right: whole.right, top: Math.max(whole.top, shown?.top ?? 0, 0), bottom: Math.min(whole.bottom, shown?.bottom ?? window.innerHeight, window.innerHeight) };
  if (seen.bottom - seen.top < 24) seen = { left: whole.left, right: whole.right, top: whole.top, bottom: whole.bottom };
  const copy = cleanCopy(source, true);
  copy.classList.remove("hold-sinking", "selected", "highlighted");
  Object.assign(copy.style, { position: "absolute", left: "0", top: `${whole.top - seen.top}px`, width: `${whole.width}px`, height: `${whole.height}px`, margin: "0", maxWidth: "none", transform: "none" });
  // in copies of what it's inside, so its styles hold, none of which draw anything themselves
  let outer = copy;
  for (let at = source.parentElement; at && at !== document.body; at = at.parentElement) {
    const shell = cleanCopy(at, false);
    shell.removeAttribute("style");
    shell.style.setProperty("display", "contents", "important");
    shell.append(outer);
    outer = shell;
    if (at === scroller) break;
  }
  const host = document.createElement("div");
  host.className = "action-menu-message";
  host.setAttribute("aria-hidden", "true");
  host.classList.toggle("cut-off", seen.top > whole.top + 1 || seen.bottom < whole.bottom - 1);
  host.append(outer);
  const { root, panel } = mountPanel(items, label, "", reactions);
  root.classList.add("at-hold");
  root.insertBefore(host, panel);
  panel.style.width = "236px";
  panel.style.maxHeight = `${Math.max(120, window.innerHeight - 24 - 10 - 60)}px`;
  const place = messageHoldPlace({ source: seen, panel: { width: 236, height: panel.offsetHeight }, viewport: { width: window.innerWidth, height: window.innerHeight } });
  Object.assign(host.style, { left: `${seen.left}px`, top: `${place.top}px`, width: `${seen.right - seen.left}px`, height: `${seen.bottom - seen.top}px`, transformOrigin: place.trailing ? "top right" : "top left" });
  host.style.setProperty("--lift", String(place.scale));
  host.style.setProperty("--from", `${seen.top - place.top}px`);
  Object.assign(panel.style, { left: `${place.panelLeft}px`, top: `${place.panelTop}px`, transformOrigin: place.trailing ? "top right" : "top left" });
  source.classList.add("action-menu-lifted-source");
  open = { root, panel, items: [...reactions, ...items], button: null, config: null, openedAt: performance.now(), release: () => source.classList.remove("action-menu-lifted-source") };
  if (follow != null) { press = { id: follow, x: point.x, y: point.y, sliding: true, timer: 0, button: null, config: null }; suppressClick = true; }
  else panel.querySelector(".action-menu-row")?.focus({ preventScroll: true });
}
/** A chat whose held message's finger slides over the menu: the chat stays still under it. */
export function stillWhileHeld(el) {
  el?.addEventListener("touchmove", (event) => { if (open && press?.sliding && event.cancelable) event.preventDefault(); }, { passive: false });
}

/** Lifts `source` over the dimmed page with its menu. `follow`: the pointer still down on it, whose
 *  slide picks. */
function openHoldMenu(source, { items, label, isRow }, point, follow = null) {
  closeActionMenu();
  if (!items.length) return;
  const at = source.getBoundingClientRect();
  // A copy, in a copy of its list so the list's styles hold; without what the page finds elements by.
  const host = source.parentElement ? cleanCopy(source.parentElement, false) : document.createElement("div");
  const copy = cleanCopy(source, true);
  host.removeAttribute("style");
  host.className += " action-menu-lifted-host";
  host.setAttribute("aria-hidden", "true");
  copy.classList.add("action-menu-lifted", isRow ? "lifted-row" : "lifted-circle");
  copy.classList.remove("active", "hold-sinking");
  copy.style.transform = "";
  Object.assign(host.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
  host.append(copy);
  const { root, panel } = mountPanel(items, label);
  root.classList.add("at-hold");
  root.insertBefore(host, panel);
  panel.style.width = "220px";
  const place = holdPanelPlace({ source: at, point, isRow, width: 220, height: panel.offsetHeight, area: source.parentElement?.getBoundingClientRect(), viewport: { width: window.innerWidth, height: window.innerHeight } });
  Object.assign(panel.style, { left: `${place.left}px`, top: `${place.top}px`, transformOrigin: `${place.originX}px ${place.originY}px`, maxHeight: `${window.innerHeight - 16}px` });
  source.classList.add("action-menu-lifted-source");
  open = { root, panel, items, button: null, config: null, release: () => source.classList.remove("action-menu-lifted-source") };
  if (follow != null) press = { id: follow, x: point.x, y: point.y, sliding: true, timer: 0, button: null, config: null };
  else panel.querySelector("[data-action-menu-item]")?.focus({ preventScroll: true });
}

/**
 * Rows or circles of `listEl` that lift with their menu: right-click, or hold on touch, then slide to a
 * choice and let go, or let go and tap one (K a512e744 RowHoldProbe, HoldableCircle). `menuFor(el)`
 * gives `{ items, label }` or null; `enabled()` false while the list is in Select. `onHold()`: the
 * finger is the menu's from here (a row's swipe lets go of it).
 */
export function attachHoldMenu(listEl, { selector, isRow = true, menuFor, enabled = () => true, onHold = null, ignoreStart = null }) {
  if (!listEl) return;
  let hold = null; // { id, x, y, el, timer }
  let touching = false;
  const drop = () => {
    if (!hold) return;
    window.clearTimeout(hold.timer);
    hold.el.classList.remove("hold-sinking");
    hold = null;
  };
  listEl.addEventListener("pointerdown", (event) => {
    touching = event.pointerType === "touch" || event.pointerType === "pen";
    drop();
    if (!touching || !event.isPrimary || !enabled() || ignoreStart?.(event.clientX)) return;
    const el = event.target.closest?.(selector);
    if (!el || !listEl.contains(el)) return;
    hold = { id: event.pointerId, x: event.clientX, y: event.clientY, el, timer: 0 };
    el.classList.add("hold-sinking");
    hold.timer = window.setTimeout(() => {
      const held = hold;
      const menu = held && held.el.isConnected && enabled() ? menuFor(held.el) : null;
      drop();
      if (!menu?.items?.length) return;
      try { navigator.vibrate?.(10); } catch { /* no haptics */ }
      onHold?.();
      suppressClick = true;
      openHoldMenu(held.el, { ...menu, isRow }, { x: held.x, y: held.y }, held.id);
    }, ROW_HOLD_MS);
  }, { passive: true });
  listEl.addEventListener("pointermove", (event) => {
    if (hold && event.pointerId === hold.id && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > ACTION_SLIDE_PX) drop();
  }, { passive: true });
  for (const type of ["pointerup", "pointercancel"]) listEl.addEventListener(type, (event) => { if (hold && event.pointerId === hold.id) drop(); }, { passive: true });
  // once it's lifted the finger slides over the menu, not the page
  listEl.addEventListener("touchmove", (event) => { if (open && press?.sliding && event.cancelable) event.preventDefault(); }, { passive: false });
  listEl.addEventListener("contextmenu", (event) => {
    const el = event.target.closest?.(selector);
    if (!el || !enabled()) return;
    event.preventDefault();
    // Android raises this for a hold too: the hold above has it.
    if (touching || event.pointerType === "touch" || event.pointerType === "pen") return;
    const menu = menuFor(el);
    if (!menu?.items?.length) return;
    const at = el.getBoundingClientRect();
    // the keyboard's menu key has no pointer
    const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: at.left + at.width / 2, y: at.bottom };
    openHoldMenu(el, { ...menu, isRow }, point);
  });
}

function pick(id) {
  const item = open?.items.find((candidate) => candidate.id === id);
  // dimmed: what it does isn't possible now (K's Manage Name; audit 2026-12-05-2 L20)
  if (item?.disabled) return;
  // rows that just took another's place under the pointer, or a message's menu under a double click
  if (open?.openedAt && performance.now() - open.openedAt < TOO_SOON_MS) return;
  if (item?.back) { stepTo(open.before || open.items, null); return; }
  if (item?.next) {
    stepTo([{ id: "back", title: item.title, hint: item.nextNote || "", showsHint: Boolean(item.nextNote), icon: CHEVRON_LEFT, back: true, action() {} }, ...item.next], open.items);
    return;
  }
  closeActionMenu();
  item?.action();
}
/** Other rows in the open panel: what a choice asks for next, or the ones it came from (K PanelMenu.step). */
function stepTo(items, before) {
  const { panel, button, config } = open;
  panel.classList.remove("refreshed");
  const keyboard = panel.contains(document.activeElement);
  Object.assign(open, { items, before, openedAt: performance.now() });
  panel.innerHTML = actionMenuRowsHtml(items);
  panel.classList.add("stepped");
  panel.style.width = `${Math.min(panelWidth(items, config), window.innerWidth - 16)}px`;
  if (config?.placement === "above") placeAbove(panel, button.getBoundingClientRect());
  if (keyboard) panel.querySelector("[data-action-menu-item]")?.focus({ preventScroll: true });
}
/** A button's panel that's up draws its rows again from its config (what they say changed: a balance came in), the
 *  next step it's on included. Nothing if it isn't up. */
export function refreshActionMenu(button) {
  if (!open || !button || open.button !== button || !open.config) return;
  const items = open.config.items(button);
  if (!items?.length) return;
  if (open.before) {
    // on a next step: that step's rows again, from its parent's `next` now
    const back = open.items.find((item) => item.back);
    const parent = back && items.find((item) => item.next && item.title === back.title);
    if (!parent) return;
    const rows = [{ ...back, hint: parent.nextNote || back.hint }, ...parent.next];
    open.items = rows; open.before = items;
    // the same rows with what they say now: no fading in again
    open.panel.classList.add("refreshed");
    open.panel.innerHTML = actionMenuRowsHtml(rows);
    return;
  }
  open.items = items;
  const head = open.panel.querySelector(".action-menu-question, .action-menu-reactions");
  if (head) return; // a question or reactions: drawn once
  open.panel.innerHTML = actionMenuRowsHtml(items);
}
const panelWidth = (items, config) => (items.some((item) => item.showsHint) ? HINTED_WIDTH : config?.width || 220);
/** Opens the registered panel of a button, as a tap on it would (a screen asking by itself). */
export function showActionMenu(button, { focus = false } = {}) {
  const entry = button && menus.find(([selector]) => button.matches(selector));
  if (entry) openActionMenu(button, entry[1], { focus });
}
function configFor(target) {
  for (const [selector, config] of menus) {
    const button = target?.closest?.(selector);
    if (button) return { button, config };
  }
  return null;
}
function highlight(id) {
  open?.panel.querySelectorAll("[data-action-menu-item]").forEach((row) => row.classList.toggle("sliding-over", row.dataset.actionMenuItem === id));
}
function itemUnder(point) {
  if (!open) return null;
  // Where the panel rests, not its box right now: it grows out of the button as it opens, and a quick
  // slide would meet the rows half their size (K measures inside its scaling too).
  const panel = open.panel;
  const left = panel.offsetLeft, top = panel.offsetTop - panel.scrollTop;
  const rows = [...panel.querySelectorAll("[data-action-menu-item]:not([disabled])")].map((row) => ({
    id: row.dataset.actionMenuItem, top: top + row.offsetTop, bottom: top + row.offsetTop + row.offsetHeight,
    ...(row.classList.contains("action-menu-reaction") ? { left: left + row.offsetLeft, right: left + row.offsetLeft + row.offsetWidth } : {}),
  }));
  return actionItemAt(point, rows, { left, right: left + panel.offsetWidth });
}
/** The choice a press is on, once it has moved far enough to be choosing. */
function pickedBy(from, event) {
  if (Math.hypot(event.clientX - from.x, event.clientY - from.y) <= ACTION_PICKS_FROM_PX) return null;
  return itemUnder({ x: event.clientX, y: event.clientY });
}
function beginSliding() {
  if (!press || press.sliding) return;
  window.clearTimeout(press.timer);
  if (press.config.intercept?.()) { press = null; suppressClick = true; return; }
  openActionMenu(press.button, press.config);
  press.sliding = true;
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function" && !globalThis.__kActionMenus) {
  globalThis.__kActionMenus = true;
  document.addEventListener("pointerdown", (event) => {
    suppressClick = false;
    if (event.button !== 0 || open) return;
    const found = configFor(event.target);
    if (!found || found.button.disabled || found.config.question || (found.config.holdOnly && !found.config.canHold())) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, sliding: false, ...found };
    press.timer = window.setTimeout(beginSliding, ACTION_HOLD_MS);
    try { found.button.setPointerCapture(event.pointerId); } catch { /* the pointer already went */ }
  });
  document.addEventListener("pointermove", (event) => {
    if (!press || event.pointerId !== press.id) return;
    if (!press.sliding && Math.hypot(event.clientX - press.x, event.clientY - press.y) > ACTION_SLIDE_PX) {
      // a card's ⋮: the list scrolls from it, so only a hold opens it
      if (press.config.placement === "card") { window.clearTimeout(press.timer); press = null; return; }
      beginSliding();
    }
    if (press?.sliding) highlight(pickedBy(press, event));
  });
  const end = (event, cancelled) => {
    if (!press || event.pointerId !== press.id) return;
    const current = press;
    press = null;
    window.clearTimeout(current.timer);
    if (!current.sliding) return; // a tap: the click opens it
    suppressClick = true;
    window.setTimeout(() => { suppressClick = false; }, 60);
    highlight(null);
    if (cancelled) return;
    const id = pickedBy(current, event);
    if (id) pick(id);
    // let go away from every choice: closed. On the button itself it stays, to be tapped.
    else if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 40) closeActionMenu();
  };
  document.addEventListener("pointerup", (event) => end(event, false));
  document.addEventListener("pointercancel", (event) => end(event, true));
  // Holding the button is ours: no long-press menu of the browser's.
  document.addEventListener("contextmenu", (event) => {
    const inMenu = event.target?.closest?.("[data-action-menu]");
    if (press || inMenu) event.preventDefault();
    const row = inMenu && !press ? event.target.closest("[data-action-menu-item]") : null;
    const onRowContext = open?.config?.onRowContext;
    if (row && onRowContext) { closeActionMenu(); onRowContext(row.dataset.actionMenuItem); }
  });
  document.addEventListener("click", (event) => {
    // the click a hold or a slide ends with is not a tap on anything
    if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopPropagation(); return; }
    if (open && event.target?.closest?.("[data-action-menu]")) {
      event.stopPropagation();
      const row = event.target.closest("[data-action-menu-item]");
      if (row) pick(row.dataset.actionMenuItem);
      // the dimmed screen still takes the click; a panel that keeps open does nothing with it
      else if (!open.keepsOpen && !event.target.closest(".action-menu") && !(open.openedAt && performance.now() - open.openedAt < TOO_SOON_MS)) closeActionMenu({ focus: event.detail === 0 });
      return;
    }
    const found = configFor(event.target);
    if (!found || found.config.holdOnly) return;
    event.stopPropagation();
    if (found.config.intercept?.()) return;
    openActionMenu(found.button, found.config, { focus: event.detail === 0 });
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!open) return;
    const rows = [...open.panel.querySelectorAll("[data-action-menu-item]:not([disabled])")];
    const index = rows.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!open.keepsOpen) closeActionMenu({ focus: true }); }
    // a question in the middle keeps the focus on its answers (Tab goes round them); a button's panel closes
    else if (event.key === "Tab" && (!open.button || open.keepsOpen)) {
      event.preventDefault();
      rows[(index + (event.shiftKey ? -1 : 1) + rows.length) % rows.length]?.focus();
    } else if (event.key === "Tab") closeActionMenu();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      rows[index < 0 ? (event.key === "ArrowDown" ? 0 : rows.length - 1) : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") { event.preventDefault(); rows.at(event.key === "Home" ? 0 : -1)?.focus(); }
  }, true);
  // (a composer's panel follows its + instead: the keyboard going down resizes some phones' window)
  window.addEventListener("resize", () => {
    if (!open || open.config?.placement === "above") return;
    // a button's question comes out of its button again; one in the middle stays there, sized to the new window
    if (open.keepsOpen && open.button) { openActionMenu(open.button, open.config); return; }
    if (open.keepsOpen) {
      open.panel.style.width = `${Math.min(320, window.innerWidth - 40)}px`;
      open.panel.style.maxHeight = `${window.innerHeight - 40}px`;
      return;
    }
    closeActionMenu();
  }, { passive: true });
}
