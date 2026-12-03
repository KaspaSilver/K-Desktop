// A message field that grows with what's typed and then scrolls (K ComposerTextView: 5 lines): the 1:1,
// group and public room composers, and Posts' reply box. One rule for all of them: the public rooms'
// field had none, and scrolled its second line inside one line's height (owner, 2026-12-02).
export const GROW_FIELD_MAX_PX = 132;

const maxOf = new WeakMap();
const widths = new WeakMap();
// A field measures as nothing while its screen is hidden, and wraps differently at another width: it's
// fitted again when it appears and whenever its width changes.
const watcher = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const width = target.clientWidth;
    if (widths.get(target) === width) continue;
    widths.set(target, width);
    if (width) growField(target);
  }
});

/** Fits `field` to its text, up to `max` px (its CSS max-height must be no less); past that it scrolls. */
export function growField(field, max = maxOf.get(field) ?? GROW_FIELD_MAX_PX) {
  if (!field) return;
  if (!maxOf.has(field)) watcher?.observe(field);
  maxOf.set(field, max);
  field.style.height = "auto";
  if (!field.scrollHeight) { field.style.height = ""; return; } // hidden: fitted when it appears
  // the border counts in a border-box height, not in scrollHeight
  const border = field.offsetHeight - field.clientHeight;
  const wanted = field.scrollHeight + border;
  field.style.height = `${Math.min(wanted, max)}px`;
  // A scroll bar only once the text is taller than the box can grow: Windows and Linux draw one,
  // arrows and all, on a box that has nothing to scroll (owner, 2026-11-12).
  field.style.overflowY = wanted > max ? "auto" : "hidden";
}
