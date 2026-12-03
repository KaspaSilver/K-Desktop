// A screen's title that is also its filter (K db9dc228 TitlePicker, owner 2026-12-02): click it for a
// menu of what to show, and the tab beside it names the one you're in. Posts' feeds and the Chats list
// use it; it replaced their cycle buttons, which made you click through the ones in between.
//
// No DOM at import time and no CSS import (ui/title-picker.css comes in through ui/app.js), so the node
// tests can load it. A screen registers its picker by name once and paints the buttons with
// paintTitlePickers; every `[data-title-picker="<name>"]` on the page is the same picker.

const pickers = new Map(); // name -> { title, options: [{ id, title, icon }], value: () => id, onPick }
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CHEVRON = '<svg class="title-picker-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK = '<svg class="title-picker-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

/** What is inside the button: the title, its chevron, and the tab naming the choice. */
export function titlePickerInnerHtml(title, name) {
  return `<span class="title-picker-title">${escapeHtml(title)}</span>${CHEVRON}<span class="title-picker-tab">${escapeHtml(name)}</span>`;
}
/** The heading with its button. `className` goes on the heading. */
export function titlePickerHtml({ name, title, choice, className = "" }) {
  return `<h1 class="title-picker-heading${className ? ` ${className}` : ""}"><button type="button" class="title-picker" data-title-picker="${escapeHtml(name)}" aria-haspopup="menu" aria-expanded="false" aria-label="${escapeHtml(`${title}, ${choice}. Choose what to show`)}" title="Choose what to show">${titlePickerInnerHtml(title, choice)}</button></h1>`;
}
/** The menu's rows: an icon, the name, and a check on the one showing. */
export function titlePickerMenuHtml(options, value) {
  return options.map((option) => `<button type="button" class="title-picker-option" role="menuitemradio" aria-checked="${option.id === value}" data-title-picker-option="${escapeHtml(option.id)}"><span class="title-picker-option-icon" aria-hidden="true">${option.icon || ""}</span><span class="title-picker-option-name">${escapeHtml(option.title)}</span>${option.id === value ? CHECK : ""}</button>`).join("");
}

export function registerTitlePicker(name, picker) { pickers.set(name, picker); }

/** Every button of this picker on the choice showing. Redraws only what changed. */
export function paintTitlePickers(name) {
  const picker = pickers.get(name);
  if (!picker || typeof document === "undefined") return;
  const value = picker.value();
  const choice = picker.options.find((option) => option.id === value)?.title || "";
  for (const button of document.querySelectorAll(`[data-title-picker="${name}"]`)) {
    if (button.dataset.titlePickerValue === value && button.querySelector(".title-picker-tab")) continue;
    button.dataset.titlePickerValue = value;
    button.setAttribute("aria-label", `${picker.title}, ${choice}. Choose what to show`);
    button.innerHTML = titlePickerInnerHtml(picker.title, choice);
  }
}

let menu = null; // { el, button, name }
export function closeTitlePicker({ focus = false } = {}) {
  if (!menu) return;
  const { el, button } = menu;
  menu = null;
  el.remove();
  button.setAttribute("aria-expanded", "false");
  if (focus) button.focus();
}
function openTitlePicker(button) {
  const name = button.dataset.titlePicker;
  const picker = pickers.get(name);
  if (!picker) return;
  closeTitlePicker();
  const el = document.createElement("div");
  el.className = "title-picker-menu";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", picker.title);
  el.innerHTML = titlePickerMenuHtml(picker.options, picker.value());
  document.body.appendChild(el);
  const at = button.getBoundingClientRect();
  const left = Math.max(8, Math.min(at.left, window.innerWidth - el.offsetWidth - 8));
  el.style.left = `${left}px`;
  el.style.top = `${Math.min(at.bottom + 6, Math.max(8, window.innerHeight - el.offsetHeight - 8))}px`;
  button.setAttribute("aria-expanded", "true");
  menu = { el, button, name };
  (el.querySelector('[aria-checked="true"]') || el.firstElementChild)?.focus({ preventScroll: true });
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function" && !globalThis.__kTitlePickers) {
  globalThis.__kTitlePickers = true;
  document.addEventListener("click", (event) => {
    const option = event.target?.closest?.("[data-title-picker-option]");
    if (option && menu) {
      const { name } = menu;
      const id = option.dataset.titlePickerOption;
      closeTitlePicker({ focus: true });
      const picker = pickers.get(name);
      if (picker && id !== picker.value()) picker.onPick(id);
      return;
    }
    const button = event.target?.closest?.("[data-title-picker]");
    if (!button) return;
    if (menu?.button === button) closeTitlePicker();
    else openTitlePicker(button);
  });
  // a press anywhere else closes it, before whatever it lands on acts
  document.addEventListener("pointerdown", (event) => {
    if (menu && !event.target?.closest?.(".title-picker-menu") && event.target?.closest?.("[data-title-picker]") !== menu.button) closeTitlePicker();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!menu) return;
    const rows = [...menu.el.querySelectorAll("[data-title-picker-option]")];
    const index = rows.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeTitlePicker({ focus: true }); }
    else if (event.key === "Tab") closeTitlePicker();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      rows[(index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      rows[event.key === "Home" ? 0 : rows.length - 1]?.focus();
    }
  }, true);
  window.addEventListener("resize", () => closeTitlePicker(), { passive: true });
}
