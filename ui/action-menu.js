// The floating action button's panel (K db9dc228 FloatingActionMenu, owner 2026-12-02): a tap raises the
// button's choices out of it in a glass panel, as More rises from the dock. Tap it and then a choice, or
// hold it, slide to a choice and let go (it lights up under the finger or the pointer). Chats' +, Posts'
// and Profile's pencil and Portfolio's + are it; use it for any new floating button with more than one
// choice.
//
// No DOM at import time and no CSS import (ui/action-menu.css comes in through ui/app.js). Buttons are
// matched by selector when they're pressed, so a screen may redraw its button freely.

const menus = []; // [selector, config]
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const XMARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

/** Held this long, or moved this far, a press opens the panel and letting go picks. */
export const ACTION_HOLD_MS = 220;
export const ACTION_SLIDE_PX = 10;

/**
 * `selector`: the button. `config`: `label` (the panel's name), `width`, `items: () => [{ id, title,
 * hint, icon, startsGroup, action }]`, and `intercept: () => boolean`, run first on a press that would
 * open it: true when the screen handled it another way.
 */
export function registerActionMenu(selector, config) { menus.push([selector, config]); }

export function actionMenuRowsHtml(items) {
  return items.map((item) => `${item.startsGroup ? '<span class="action-menu-divider" role="separator"></span>' : ""}<button type="button" class="action-menu-row" role="menuitem" data-action-menu-item="${escapeHtml(item.id)}"${item.hint ? ` title="${escapeHtml(item.hint)}" aria-description="${escapeHtml(item.hint)}"` : ""}><span class="action-menu-icon" aria-hidden="true">${item.icon || ""}</span><span class="action-menu-name">${escapeHtml(item.title)}</span></button>`).join("");
}

/** The choice at a height, for a finger a little wide of the panel too (K item(at:)). `rows` are
 *  `{ id, top, bottom }`, `panel` `{ left, right }`. */
export function actionItemAt({ x, y }, rows, panel) {
  if (x < panel.left - 24 || x > panel.right + 20) return null;
  return rows.find((row) => y >= row.top - 1 && y <= row.bottom + 1)?.id ?? null;
}

let open = null; // { root, panel, items, button }
let press = null; // { id, x, y, sliding, openedByPress, timer, button, config }
let suppressClick = false;

export function closeActionMenu({ focus = false } = {}) {
  if (!open) return;
  const { root, button } = open;
  open = null;
  root.remove();
  button.setAttribute("aria-expanded", "false");
  if (focus && button.isConnected) button.focus({ preventScroll: true });
}
export function actionMenuIsOpen() { return Boolean(open); }

function openActionMenu(button, config, { focus = false } = {}) {
  closeActionMenu();
  const items = config.items();
  if (!items.length) return;
  const root = document.createElement("div");
  root.className = "action-menu-root";
  root.setAttribute("data-action-menu", "");
  root.innerHTML = `<div class="action-menu-dim"></div>
    <div class="action-menu" role="menu" aria-label="${escapeHtml(config.label)}">${actionMenuRowsHtml(items)}</div>
    <button type="button" class="action-menu-close" data-action-menu-close aria-label="Close">${XMARK}</button>`;
  document.body.appendChild(root);
  const at = button.getBoundingClientRect();
  const panel = root.querySelector(".action-menu");
  const close = root.querySelector("[data-action-menu-close]");
  const right = Math.max(8, window.innerWidth - at.right);
  panel.style.width = `${Math.min(config.width || 220, window.innerWidth - right - 8)}px`;
  panel.style.right = `${right}px`;
  panel.style.bottom = `${window.innerHeight - at.top + 12}px`;
  panel.style.maxHeight = `${Math.max(120, at.top - 24)}px`;
  Object.assign(close.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
  button.setAttribute("aria-expanded", "true");
  open = { root, panel, items, button };
  if (focus) panel.querySelector("[data-action-menu-item]")?.focus({ preventScroll: true });
}

function pick(id) {
  const item = open?.items.find((candidate) => candidate.id === id);
  closeActionMenu();
  item?.action();
}
/** Opens the registered panel of a button, as a tap on it would (a screen asking by itself). */
export function showActionMenu(button) {
  const entry = button && menus.find(([selector]) => button.matches(selector));
  if (entry) openActionMenu(button, entry[1]);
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
  const rows = [...panel.querySelectorAll("[data-action-menu-item]")].map((row) => ({
    id: row.dataset.actionMenuItem, top: top + row.offsetTop, bottom: top + row.offsetTop + row.offsetHeight,
  }));
  return actionItemAt(point, rows, { left, right: left + panel.offsetWidth });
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
    if (!found || found.button.disabled) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, sliding: false, ...found };
    press.timer = window.setTimeout(beginSliding, ACTION_HOLD_MS);
    try { found.button.setPointerCapture(event.pointerId); } catch { /* the pointer already went */ }
  });
  document.addEventListener("pointermove", (event) => {
    if (!press || event.pointerId !== press.id) return;
    if (!press.sliding && Math.hypot(event.clientX - press.x, event.clientY - press.y) > ACTION_SLIDE_PX) beginSliding();
    if (press?.sliding) highlight(itemUnder({ x: event.clientX, y: event.clientY }));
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
    const id = itemUnder({ x: event.clientX, y: event.clientY });
    if (id) pick(id);
    // let go away from every choice: closed. On the button itself it stays, to be tapped.
    else if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 40) closeActionMenu();
  };
  document.addEventListener("pointerup", (event) => end(event, false));
  document.addEventListener("pointercancel", (event) => end(event, true));
  // Holding the button is ours: no long-press menu of the browser's.
  document.addEventListener("contextmenu", (event) => { if (press || event.target?.closest?.("[data-action-menu]")) event.preventDefault(); });
  document.addEventListener("click", (event) => {
    if (suppressClick) { suppressClick = false; if (configFor(event.target)) { event.preventDefault(); event.stopPropagation(); return; } }
    if (open && event.target?.closest?.("[data-action-menu]")) {
      event.stopPropagation();
      const row = event.target.closest("[data-action-menu-item]");
      if (row) pick(row.dataset.actionMenuItem);
      else if (!event.target.closest(".action-menu")) closeActionMenu({ focus: event.detail === 0 });
      return;
    }
    const found = configFor(event.target);
    if (!found) return;
    event.stopPropagation();
    if (found.config.intercept?.()) return;
    openActionMenu(found.button, found.config, { focus: event.detail === 0 });
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!open) return;
    const rows = [...open.panel.querySelectorAll("[data-action-menu-item]")];
    const index = rows.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeActionMenu({ focus: true }); }
    else if (event.key === "Tab") closeActionMenu();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      rows[index < 0 ? (event.key === "ArrowDown" ? 0 : rows.length - 1) : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    }
  }, true);
  window.addEventListener("resize", () => closeActionMenu(), { passive: true });
}
