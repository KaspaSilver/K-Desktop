// A screen's title that is also its filter (K db9dc228 TitlePicker, owner 2026-12-02): click it, or hold
// and slide, for a menu of what to show; the tab beside it names the one you're in. Posts' feeds and the
// Chats list use it; it replaced their cycle buttons, which made you click through the ones in between.
// Its menu is the action buttons' own panel (K a512e744 TitleMenuOverlay, ui/action-menu.js).
//
// No DOM at import time and no CSS import (ui/title-picker.css comes in through ui/app.js), so the node
// tests can load it. A screen registers its picker by name once and paints the buttons with
// paintTitlePickers; every `[data-title-picker="<name>"]` on the page is the same picker.
import { registerActionMenu } from "./action-menu.js";

const pickers = new Map(); // name -> { title, options: [{ id, title, icon }], value: () => id, onPick }
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CHEVRON = '<svg class="title-picker-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

/** What is inside the button: the title, its chevron, and the tab naming the choice. */
export function titlePickerInnerHtml(title, name) {
  return `<span class="title-picker-title">${escapeHtml(title)}</span>${CHEVRON}<span class="title-picker-tab">${escapeHtml(name)}</span>`;
}
/** The heading with its button. `className` goes on the heading. */
export function titlePickerHtml({ name, title, choice, className = "" }) {
  return `<h1 class="title-picker-heading${className ? ` ${className}` : ""}"><button type="button" class="title-picker" data-title-picker="${escapeHtml(name)}" data-action-menu-button aria-haspopup="menu" aria-expanded="false" aria-label="${escapeHtml(`${title}, ${choice}. Choose what to show`)}" title="Choose what to show">${titlePickerInnerHtml(title, choice)}</button></h1>`;
}
/** The menu's choices, the one showing checked. */
export function titlePickerItems({ options, value, onPick }) {
  const current = value();
  return options.map((option) => ({ ...option, checked: option.id === current, action: () => { if (option.id !== value()) onPick(option.id); } }));
}

export function registerTitlePicker(name, picker) {
  pickers.set(name, picker);
  registerActionMenu(`[data-title-picker="${name}"]`, { label: picker.title, width: 236, placement: "title", items: () => titlePickerItems(picker) });
}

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
