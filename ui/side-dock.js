// A computer's dock at rest is slim glass with icons only; it opens into the named sidebar while the mouse is over it
// (owner, 2026-12-23). The keyboard opens it too, and on a touch screen K's globe does. How it looks: ui/side-dock.css.

/** Passing over the dock on the way elsewhere doesn't open it, and slipping off its edge doesn't close it. */
export const DOCK_OPEN_DELAY_MS = 60;
export const DOCK_CLOSE_DELAY_MS = 220;

/** Opens and closes `nav`: returns `{ open, close, isOpen }`. */
export function wireDockOpening(nav, { doc = globalThis.document, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const globe = nav.querySelector("[data-dock-brand]");
  let timer = null;
  let over = false;
  const isOpen = () => nav.classList.contains("dock-open");
  const set = (open) => {
    clearTimer(timer);
    timer = null;
    nav.classList.toggle("dock-open", open);
    globe?.setAttribute("aria-expanded", String(open));
  };
  const later = (open, ms) => { clearTimer(timer); timer = setTimer(() => set(open), ms); };
  // reached with the keyboard, not left behind by a click
  const keyboardInside = () => { try { return Boolean(nav.querySelector(":focus-visible")); } catch { return false; } };

  nav.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return;
    over = true;
    if (isOpen()) { clearTimer(timer); timer = null; } else later(true, DOCK_OPEN_DELAY_MS);
  });
  nav.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") return;
    over = false;
    later(false, DOCK_CLOSE_DELAY_MS);
  });
  nav.addEventListener("focusin", () => { if (keyboardInside()) set(true); });
  nav.addEventListener("focusout", (event) => { if (!over && !nav.contains(event.relatedTarget)) later(false, 0); });
  nav.addEventListener("keydown", (event) => { if (event.key === "Escape" && isOpen()) { event.stopPropagation(); set(false); } });
  // no mouse to hover with: the globe opens and closes it, and a tap on a screen's name or outside closes it
  let touched = false;
  nav.addEventListener("pointerdown", (event) => { touched = event.pointerType === "touch"; });
  nav.addEventListener("click", (event) => {
    if (globe && globe.contains(event.target)) { if (touched || event.detail === 0) set(!isOpen()); return; }
    if (touched) set(false);
  });
  doc.addEventListener("pointerdown", (event) => { if (isOpen() && !over && !nav.contains(event.target)) set(false); });
  return { open: () => set(true), close: () => set(false), isOpen };
}

/** Puts the bright pill behind the open screen's item. Each part of the dock (the screens, and you and Settings below
 *  them) has its own: within a part it slides, and coming from the other part, or when the window changes size, it is
 *  simply in place. */
export function placeDockPill(nav, { slide = true } = {}) {
  for (const pill of nav.querySelectorAll("[data-dock-pill]")) {
    const item = pill.parentElement.querySelector(".sidebar-tab.active:not([hidden])");
    if (!item) { pill.classList.remove("on"); continue; }
    const place = `translateY(${item.offsetTop}px)`;
    const shown = pill.classList.contains("on");
    if (shown && pill.style.transform === place) continue;
    pill.classList.toggle("jump", !shown || !slide);
    pill.style.transform = place;
    pill.classList.add("on");
  }
}
