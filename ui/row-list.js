// A long list redrawn row by row (owner, 2027-01-01: "scrolling through the chat list is very laggy"). Writing the whole list
// again for one new message laid out and painted every row, and read every picture again, in the middle of a scroll. Here a
// row whose markup didn't change keeps its element, with its picture, its hover and its place; only what changed is touched.

/**
 * draw(parts): shows `parts`, each { key, html }, in that order; true when something changed. A part's html may be several
 * elements, or none. Whatever else was put in the list goes.
 * touched(el): that row was changed in place (its highlight, its badge): its next drawing is compared with nothing.
 */
export function createRowList(listEl) {
  let drawn = new Map(); // key -> { html, els }

  function elementsFrom(html) {
    const template = listEl.ownerDocument.createElement("template");
    template.innerHTML = html;
    return [...template.content.children];
  }

  return {
    draw(parts) {
      const next = new Map();
      let changed = false;
      for (const { key, html } of parts) {
        let id = key;
        for (let n = 2; next.has(id); n += 1) id = `${key}~${n}`;
        const before = drawn.get(id);
        if (before && before.html === html) { next.set(id, before); continue; }
        next.set(id, { html, els: elementsFrom(html) });
        changed = true;
      }
      const wanted = [...next.values()].flatMap((entry) => entry.els);
      const keep = new Set(wanted);
      // what goes first, so the rows after it are already in their places
      for (const node of [...listEl.childNodes]) if (!keep.has(node)) { node.remove(); changed = true; }
      let at = listEl.firstChild;
      for (const el of wanted) {
        if (el === at) { at = at.nextSibling; continue; }
        listEl.insertBefore(el, at);
        changed = true;
      }
      drawn = next;
      return changed;
    },
    touched(el) {
      for (const entry of drawn.values()) if (entry.els.includes(el)) { entry.html = null; return; }
    },
  };
}
