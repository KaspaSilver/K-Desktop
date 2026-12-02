// Settings > Customization > Kaspa Hub (K 09c9e601 KaspaHubSettingsView, owner 2026-11-28): a switch
// per Hub section, in More's order, dragged by its handle to reorder (Arrow Up / Arrow Down on a
// focused handle does the same). Nothing changes until Save (top right), which applies everything
// and closes the screen; Back leaves without saving. The rules (what is hidden where, the order on
// a computer's dock) live in ui/dock-arrangement.js; ui/app.js applies a Save.
import { hubSettingsStartOrder, moveHubSection, hubOrderToSave } from "./dock-arrangement.js";

let deps = null;
/** The screen's edits: { order: [tab], hidden: Set<tab>, wide }. null while the screen is shut.
 *  `wide`: a computer's window when it opened, which sets the order it started from. */
let draft = null;

const HANDLE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 8h15M4.5 12h15M4.5 16h15"/></svg>';

function listEl() { return document.querySelector("[data-hub-settings-list]"); }

/** `dependencies`: saved() -> {hidden, order}; nameOf(tab); iconOf(tab) (markup); escapeHtml;
 *  save({hidden, order}) applies them; close() leaves the screen; wide() -> a computer's dock;
 *  confirmSave({hidden, order}) -> Promise<boolean>, optional: asked first (turning Posts off with
 *  posts scheduled, K 46bde0ad audit 2026-12-01-2 M6), false leaves the screen as it is. */
export function initHubSettings(dependencies) {
  deps = dependencies;
  const list = listEl();
  if (!list) return;
  list.addEventListener("change", (event) => {
    const input = event.target.closest("[data-hub-settings-switch]");
    if (!input || !draft) return;
    if (input.checked) draft.hidden.delete(input.dataset.hubSettingsSwitch);
    else draft.hidden.add(input.dataset.hubSettingsSwitch);
  });
  list.addEventListener("keydown", (event) => {
    const handle = event.target.closest("[data-hub-settings-handle]");
    if (!handle || !draft || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const tab = handle.dataset.hubSettingsHandle;
    draft.order = moveHubSection(draft.order, tab, event.key === "ArrowUp" ? -1 : 1);
    render();
    listEl()?.querySelector(`[data-hub-settings-handle="${CSS.escape(tab)}"]`)?.focus();
  });
  list.addEventListener("pointerdown", startDrag);
  document.querySelector("[data-hub-settings-save]")?.addEventListener("click", async () => {
    if (!draft) return;
    const saved = deps.saved();
    const result = { hidden: [...draft.hidden], order: hubOrderToSave(draft.order, saved.order, deps.nameOf, { wide: draft.wide }) };
    if (deps.confirmSave) {
      const asked = draft;
      let go = true;
      try { go = await deps.confirmSave(result); } catch { go = true; }
      // Cancel, or the screen was left (Back) or opened again meanwhile: nothing is saved.
      if (!go || draft !== asked) return;
    }
    draft = null;
    deps.save(result);
    deps.close();
  });
}

/** The screen opens on what is saved now; unsaved edits from a visit left by Back are gone. Never
 *  reordered, it lists the sections as the dock beside it shows them (hubSettingsStartOrder). */
export function openHubSettings() {
  if (!deps) return;
  const saved = deps.saved();
  const wide = Boolean(deps.wide?.());
  draft = { order: hubSettingsStartOrder(saved.order, deps.nameOf, { wide }), hidden: new Set(saved.hidden), wide };
  render();
}

function render() {
  const list = listEl();
  if (!list || !draft) return;
  const esc = deps.escapeHtml;
  list.innerHTML = draft.order.map((tab) => {
    const name = esc(deps.nameOf(tab));
    return `<div class="settings-toggle-row hub-settings-row" role="listitem" data-hub-settings-row="${esc(tab)}">
      <button type="button" class="hub-settings-handle" data-hub-settings-handle="${esc(tab)}" aria-label="Reorder ${name}" aria-keyshortcuts="ArrowUp ArrowDown" title="Drag to reorder (or Arrow Up / Arrow Down)">${HANDLE_SVG}</button>
      <span class="hub-menu-icon hub-settings-icon" aria-hidden="true">${deps.iconOf(tab)}</span>
      <span class="hub-settings-name"><strong>${name}</strong></span>
      <label class="switch-control"><input type="checkbox" data-hub-settings-switch="${esc(tab)}" aria-label="${name}"${draft.hidden.has(tab) ? "" : " checked"}><span></span></label>
    </div>`;
  }).join("");
}

// Drag by the handle (mouse, pen or touch): the row follows the pointer through the list, and the
// order is read back from the rows when it's let go.
function startDrag(event) {
  const handle = event.target.closest("[data-hub-settings-handle]");
  const list = listEl();
  if (!handle || !list || !draft || (event.pointerType === "mouse" && event.button !== 0)) return;
  const row = handle.closest("[data-hub-settings-row]");
  if (!row) return;
  event.preventDefault();
  try { handle.setPointerCapture(event.pointerId); } catch { /* an old browser */ }
  row.classList.add("dragging");
  const move = (moveEvent) => {
    const y = moveEvent.clientY;
    let prev = row.previousElementSibling;
    while (prev && y < prev.getBoundingClientRect().top + prev.offsetHeight / 2) {
      list.insertBefore(row, prev);
      prev = row.previousElementSibling;
    }
    let next = row.nextElementSibling;
    while (next && y > next.getBoundingClientRect().top + next.offsetHeight / 2) {
      list.insertBefore(next, row);
      next = row.nextElementSibling;
    }
  };
  const end = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    row.classList.remove("dragging");
    if (!draft) return;
    draft.order = [...list.querySelectorAll("[data-hub-settings-row]")].map((el) => el.dataset.hubSettingsRow);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}
