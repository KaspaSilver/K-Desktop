// A computer's sidebar: always open, every screen by name (owner, 2026-12-23; for a day it rested as slim glass and
// opened under the mouse). How it looks: ui/side-dock.css. What it takes of the window: --rail-w in ui/styles.css.

/** Puts the bright pill behind the open screen's item. Each part of the sidebar (the screens, and you and Settings below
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
