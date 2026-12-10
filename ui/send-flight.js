// A message being sent flies in, as iMessage's do (K 7e0a520b / fb6829bf SendFlight, owner 2026-12-04: "very
// beautiful"): its bubble lifts out of the text field where it was typed and flies to its place, the chat rising with
// it, and the rest of its row (its picture, its time) fades in as it lands. One that comes in grows out of its bottom
// corner as the chat rises to it, only with that chat open and in front, at its newest message; more than three at
// once (catching up) just appear. One piece for every chat: 1:1s and bots, groups, public chats and a chess game's.
//
// A chat calls `expectSend(field, area)` right before its composer is emptied for a send (never for an edit), and
// `landed(area, key, tail)` after each time it draws its list, with the end of it, oldest first. Reduced motion keeps the
// plain list.

const OPENING_MS = 1_200; // what a chat's opening brings in is there, not arriving
const EXPECT_MS = 2_500;
const SPRING = "cubic-bezier(.2,.9,.28,1.08)";
const GROW = "cubic-bezier(.2,.9,.3,1.15)";
/** What a bubble looks like, carried over to its copy in flight (the page's rules for it read where it sits). */
const LOOK = ["background", "color", "border", "borderRadius", "padding", "font", "lineHeight", "letterSpacing", "boxShadow", "textAlign", "whiteSpace", "overflowWrap", "wordBreak", "boxSizing"];

const reduced = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };
const now = () => performance.now();
let expected = null;
const areas = new WeakMap();

/** The send about to show: where its text was typed. */
export function expectSend(field, area) {
  if (!field || !area || reduced()) { expected = null; return; }
  const box = field.getBoundingClientRect();
  if (!box.width) { expected = null; return; }
  expected = { area, at: now(), from: { left: box.left, right: box.right, bottom: box.bottom, top: box.top } };
}

/**
 * After a list is drawn and scrolled. `key`: which chat it is (another one starts over). `tail`: its last rows, oldest
 * first, `{ id, row, bubble, incoming }`. A message whose id changes when it's on chain isn't one arriving.
 */
export function landed(area, key, tail) {
  if (!area || !Array.isArray(tail)) return;
  const items = tail.filter((item) => item?.id && item.row);
  let state = areas.get(area);
  // one still in flight stays hidden in a list drawn again meanwhile (its status changed): never shown twice
  if (state?.key === key) for (const item of items) if (state.flying.has(item.id) && item.bubble) hideRow(item);
  if (state) state.items = items;
  if (!state || state.key !== key) {
    areas.set(area, { key, openedAt: now(), known: new Set(items.map((item) => item.id)), flying: new Set(), items });
    if (expected?.area === area && now() - expected.at > 300) expected = null;
    return;
  }
  const first = items.findIndex((item) => state.known.has(item.id));
  // an empty chat's first message is new too
  const fresh = !state.known.size ? items : first < 0 ? [] : items.slice(first).filter((item) => !state.known.has(item.id));
  state.known = new Set(items.map((item) => item.id));
  const sent = expected?.area === area && now() - expected.at < EXPECT_MS ? expected : null;
  if (!fresh.length || reduced() || document.visibilityState !== "visible") return;
  const atEnd = area.scrollHeight - area.scrollTop - area.clientHeight < 48;
  if (!atEnd) return;
  const own = sent ? [...fresh].reverse().find((item) => !item.incoming && item.bubble) : null;
  const arriving = now() - state.openedAt > OPENING_MS && fresh.length <= 3 ? fresh.filter((item) => item.incoming && item.bubble) : [];
  if (!own && !arriving.length) return;
  if (own) expected = null;
  // the chat rises by what came in, the new rows with it
  const rise = fresh.reduce((sum, item) => sum + item.row.getBoundingClientRect().height, 0);
  const target = own ? own.bubble.getBoundingClientRect() : null;
  if (rise > 0 && rise < area.clientHeight) {
    for (const item of items.slice(-10)) item.row.animate([{ transform: `translateY(${rise}px)` }, { transform: "none" }], { duration: 420, easing: SPRING });
  }
  if (own) fly(own, sent.from, target, state);
  for (const item of arriving) grow(item);
}

// As in the owner's recording of iMessage (K 5d533a44): the text field turns into the bubble, phone-field-wide, the moment
// Send is pressed, narrows to its side, then rises. Narrowing is critically damped (no overshoot); the rise starts 60 ms in, with a
// little give on a short hop and none on a long one.
const NARROW = "cubic-bezier(.25,1,.5,1)";
const START_EXTRA = 220;
const START_MOST = 420;
const RISE_SHORT = "cubic-bezier(.22,1,.36,1.04)";
const RISE_LONG = "cubic-bezier(.22,1,.36,1)";
/** Your own: a copy of its bubble, field-wide where it was typed, narrowing to its side and rising to its place; then the
 *  bubble itself. */
function fly({ id, row, bubble }, from, to, state) {
  if (!to?.width) return;
  const look = getComputedStyle(bubble);
  // the rise: one layer carries the fill and the copy up together
  const layer = document.createElement("div");
  layer.className = "send-flight-layer";
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, { position: "fixed", left: "0", top: `${to.top}px`, width: "0", height: `${to.height}px`, margin: "0", zIndex: "3300", pointerEvents: "none", overflow: "visible" });
  // the field turned bubble: in the bubble's colour, from the field's left edge to its right, narrowing to the bubble
  const fill = document.createElement("div");
  // From the field's right end, no wider than a phone's field (owner 2026-12-10: a desktop chat's field is the whole
  // window wide, and a bubble that wide "hovers the entire screen"): the bubble's own width and a bit, at most 420 px.
  const fieldLeft = from.left - 12;
  const fromRight = Number.isFinite(from.right) ? from.right + 12 : to.right;
  const startWidth = Math.max(to.width, Math.min(fromRight - fieldLeft, to.width + START_EXTRA, START_MOST));
  const fromLeft = fromRight - startWidth;
  Object.assign(fill.style, { position: "absolute", top: "0", height: `${to.height}px`, left: `${to.left}px`, width: `${to.width}px`, borderRadius: `${Math.min(16, to.height / 2)}px`, background: look.backgroundColor });
  const copy = bubble.cloneNode(true);
  copy.removeAttribute("data-message-id");
  copy.removeAttribute("id");
  copy.classList.add("send-flight-copy");
  for (const name of LOOK) copy.style[name] = look[name];
  // its own size: a bubble's max-width in % would read the layer's, which is nothing
  Object.assign(copy.style, { position: "absolute", left: `${to.left}px`, top: "0", width: `${to.width}px`, height: `${to.height}px`, maxWidth: "none", minWidth: "0", margin: "0" });
  layer.append(fill, copy);
  document.body.append(layer);
  hideRow({ row, bubble });
  state.flying.add(id);
  const across = fromLeft - to.left;
  const up = from.bottom + 8 - to.bottom;
  const done = () => {
    layer.remove();
    state.flying.delete(id);
    const shown = new Set();
    for (const item of [{ row, bubble }, ...(state.items || []).filter((entry) => entry.id === id && entry.bubble)]) {
      if (shown.has(item.row)) continue;
      shown.add(item.row);
      showRow(item);
    }
  };
  try {
    fill.animate([{ left: `${fromLeft}px`, width: `${startWidth}px` }, { left: `${to.left}px`, width: `${to.width}px` }], { duration: 300, easing: NARROW, fill: "backwards" });
    copy.animate([{ transform: `translateX(${across}px)` }, { transform: "none" }], { duration: 300, easing: NARROW, fill: "backwards" });
    layer.animate([{ transform: `translateY(${up}px)` }, { transform: "none" }], { duration: 460, delay: 60, easing: Math.abs(up) < 220 ? RISE_SHORT : RISE_LONG, fill: "backwards" });
    // lands at 0.72 s: the row shows, then the copy goes
    setTimeout(done, 720);
  } catch { done(); }
}

/** A row whose bubble is still on its way: nothing of it shows yet. */
function hideRow({ row, bubble }) {
  bubble.style.visibility = "hidden";
  for (const part of rowParts(row, bubble)) part.style.opacity = "0";
}
/** Landed: the bubble, then its picture, name and time. */
function showRow({ row, bubble }) {
  bubble.style.visibility = "";
  for (const part of rowParts(row, bubble)) {
    if (part.style.opacity !== "0") continue;
    part.style.opacity = "";
    part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }
}

/** One that came in: out of its bottom corner, once it's out from behind the composer. */
function grow({ bubble, row }) {
  const mine = ["local", "mine", "outgoing"].some((name) => row.classList.contains(name));
  bubble.style.transformOrigin = mine ? "bottom right" : "bottom left";
  const done = () => { bubble.style.transformOrigin = ""; };
  try {
    bubble.animate([{ transform: "scale(.45)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 460, delay: 70, easing: GROW, fill: "backwards" }).finished.then(done, done);
  } catch { done(); }
}

/** What's in a row beside its bubble. */
function rowParts(row, bubble) {
  const parts = [];
  const walk = (node) => {
    for (const child of node.children) {
      if (child === bubble) continue;
      if (child.contains(bubble)) walk(child); else parts.push(child);
    }
  };
  walk(row);
  return parts;
}
