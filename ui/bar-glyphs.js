// The icons in a chat's round buttons, drawn as K's SF Symbols (owner, 2026-12-23: "make sure they look clean like
// iOS"): each has its middle at the middle of its 24 by 24 box, so the button only has to centre the box. The back
// chevron (chevron.backward) and the + (plus) are in index.html, drawn the same way. Colours are the button's own.

/** bell.fill */
export const BELL_FILL_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M12 2.4c-.98 0-1.7.62-1.82 1.52C7.62 4.68 6 7 6 9.8v2.5c0 1.55-.5 2.6-1.62 3.78-.5.53-.78.92-.78 1.4 0 .7.55 1.12 1.42 1.12h13.96c.87 0 1.42-.42 1.42-1.12 0-.48-.28-.87-.78-1.4C18.5 14.9 18 13.85 18 12.3V9.8c0-2.8-1.62-5.12-4.18-5.88C13.7 3.02 12.98 2.4 12 2.4Z"/><path fill="currentColor" stroke="none" d="M9.2 19.7h5.6c-.2 1.12-1.32 1.9-2.8 1.9s-2.6-.78-2.8-1.9Z"/></svg>';

/** bell.slash: the bell in outline, cut clear along the line's upper side. `id` names this one's cut, so two bells on
 *  the page never share one (a cut inside a hidden button would leave the other's undrawn). */
export function bellSlashSvg(id) {
  const cut = `bell-cut-${id}`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><mask id="${cut}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path fill="#fff" stroke="none" d="M0 0h24v24H0z"/><path fill="none" stroke="#000" stroke-width="3.4" d="M2.57 1.21 22.57 21.71"/></mask><g mask="url(#${cut})"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M12 3.3c-.62 0-1 .4-1.02 1.35C8.5 5.2 6.9 7.2 6.9 9.8v2.5c0 1.8-.62 3.1-1.88 4.42-.4.43-.52.6-.52.76 0 .15.16.22.52.22h13.96c.36 0 .52-.07.52-.22 0-.16-.12-.33-.52-.76-1.26-1.32-1.88-2.62-1.88-4.42V9.8c0-2.6-1.6-4.6-4.08-5.15C13 3.7 12.62 3.3 12 3.3Z"/><path fill="currentColor" stroke="none" d="M9.2 19.7h5.6c-.2 1.12-1.32 1.9-2.8 1.9s-2.6-.78-2.8-1.9Z"/></g><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M4 3.8 20 20.2"/></svg>`;
}
