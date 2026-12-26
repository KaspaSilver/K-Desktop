// Replying as in iMessage (K 0cfb9cd4 ReplySlide, owner 2026-12-25), one piece for private chats, groups and public chats:
// - `attachReplySlide`: a bubble slid to the right under a finger starts a reply to it. Up and down is still the list's,
//   and the screen's edge still goes back.
// - `createReplyMode`: while a reply is being written the chat blurs and dims, and the message waits, sharp, right above
//   the composer. The X in the header, Escape or a tap on the blurred chat ends it.

/** Past this, letting go replies. */
export const REPLY_COMMIT_PX = 54;
const EDGE_PX = 24; // the swipe back's
const MAX_PX = 92;

/** It gets heavier once it's far enough. */
export function easedSlide(distance) {
  const size = Math.max(0, distance);
  return size < REPLY_COMMIT_PX ? size : Math.min(MAX_PX, REPLY_COMMIT_PX + (size - REPLY_COMMIT_PX) * 0.3);
}
/** What a finger's travel is: "slide" to the right, "none" up, down or back, null still too little to tell. */
export function slideIntent(dx, dy) {
  const up = Math.abs(dy);
  if (dx < -4 || (up > 4 && up > dx)) return "none";
  return dx > 10 && dx > up * 1.3 ? "slide" : null;
}
/** A quick flick (px a second) counts from a little less. */
export const slideReplies = (distance, speed) => distance >= REPLY_COMMIT_PX || (distance >= 30 && speed > 400);

const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.2 5.2 3.4 11.4a.9.9 0 0 0 0 1.300l6.800 6.200c.6.5 1.500.1 1.500-.7v-3.300c4.300 0 6.700 1.300 8.300 4 .3.5 1 .3 1-.3-.2-5.700-3.400-9.200-9.300-9.500V5.900c0-.8-.9-1.200-1.500-.7z"/></svg>';
/** Where a slide let go of a row, so reply mode's copy sets off from there. */
let letGo = null;

/** `rowOf(target)`: the row whose bubble the finger is on, or null when there's nothing to reply to. `onReply(row)`. */
export function attachReplySlide(list, { rowOf, onReply }) {
  if (!list) return;
  let slide = null, swallowUntil = 0;
  const drop = () => { slide?.arrow?.remove(); slide = null; };
  const start = (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary || slide || event.clientX <= EDGE_PX || !(event.target instanceof Element)) return;
    // a voice note's waveform takes the finger itself
    if (event.target.closest(".voice-waveform, input, textarea")) return;
    const row = rowOf(event.target);
    if (row) slide = { row, id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, on: false, far: false, trail: [] };
  };
  const move = (event) => {
    if (!slide || event.pointerId !== slide.id) return;
    const dx = event.clientX - slide.x;
    if (!slide.on) {
      const intent = slideIntent(dx, event.clientY - slide.y);
      if (intent === "none" || !slide.row.isConnected) { drop(); return; }
      if (!intent) return;
      slide.on = true;
      list.classList.add("reply-sliding");
      try { list.setPointerCapture(slide.id); } catch { /* the finger is already up */ }
      const row = slide.row.getBoundingClientRect();
      const bubble = slide.row.querySelector(".message-bubble, .broadcast-message-body, .message-audio-bubble")?.getBoundingClientRect() || row;
      slide.arrow = document.createElement("span");
      slide.arrow.className = "reply-slide-arrow";
      slide.arrow.setAttribute("aria-hidden", "true");
      slide.arrow.innerHTML = ARROW;
      // someone else's row goes whole, picture and all; your own has room before its bubble
      slide.arrow.style.left = `${(bubble.left - row.left < 90 ? 0 : bubble.left - row.left) - 39}px`;
      slide.arrow.style.top = `${bubble.top - row.top + bubble.height / 2 - 15}px`;
      slide.row.append(slide.arrow);
      slide.row.classList.add("reply-slid");
    }
    slide.dx = Math.max(0, dx);
    slide.trail.push({ x: event.clientX, at: event.timeStamp });
    if (slide.trail.length > 6) slide.trail.shift();
    const far = slide.dx >= REPLY_COMMIT_PX;
    if (far && !slide.far) { try { navigator.vibrate?.(10); } catch { /* no haptics */ } }
    slide.far = far;
    const progress = Math.min(1, slide.dx / REPLY_COMMIT_PX);
    slide.row.style.transform = `translateX(${easedSlide(slide.dx)}px)`;
    slide.arrow.style.opacity = String(progress);
    slide.arrow.style.transform = `scale(${0.5 + 0.5 * progress})`;
    slide.arrow.classList.toggle("far", far);
  };
  const end = (event) => {
    if (!slide || event.pointerId !== slide.id) return;
    const { row, dx, on, trail, arrow } = slide;
    slide = null;
    if (!on) return;
    // what the finger came down on doesn't take the slide for a tap
    swallowUntil = performance.now() + 400;
    const x = easedSlide(dx), first = trail[0], last = trail.at(-1);
    const speed = last.at > first.at ? ((last.x - first.x) / (last.at - first.at)) * 1000 : 0;
    row.style.transform = "";
    const done = () => { arrow.remove(); row.classList.remove("reply-slid"); if (!slide) list.classList.remove("reply-sliding"); };
    const back = row.animate?.([{ transform: `translateX(${x}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,1.1,.4,1)" });
    if (back) back.finished.then(done, done); else done();
    if (event.type !== "pointerup" || !slideReplies(dx, speed)) return;
    letGo = { row, x, at: performance.now() };
    onReply(row);
  };
  list.addEventListener("pointerdown", start, { passive: true });
  list.addEventListener("pointermove", move, { passive: true });
  list.addEventListener("pointerup", end, { passive: true });
  list.addEventListener("pointercancel", end, { passive: true });
  list.addEventListener("click", (event) => {
    if (performance.now() > swallowUntil) return;
    swallowUntil = 0;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

/**
 * `screen`: the chat, its header and composer included; `header`: gets the X; `list`: what blurs; `input()`: the field;
 * `onCancel()`: the reply was dropped by hand.
 */
export function createReplyMode({ screen, header, list, input, onCancel }) {
  let overlay = null, placeholder = null, sizes = null;
  const x = document.createElement("button");
  x.type = "button";
  x.className = "reply-close";
  x.setAttribute("aria-label", "Cancel");
  x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
  header?.append(x);
  const cancel = () => {
    onCancel();
    // on a phone the keyboard goes too; on a computer you go on typing
    if (window.matchMedia("(pointer: coarse)").matches) input()?.blur();
  };
  x.addEventListener("click", cancel);
  // before the app's own Escape, which would close more than the reply
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !overlay || !screen.getClientRects().length) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }, true);
  const place = () => {
    if (!overlay) return;
    const a = screen.getBoundingClientRect(), b = list.getBoundingClientRect(), style = getComputedStyle(list);
    Object.assign(overlay.style, { top: `${b.top - a.top}px`, left: `${b.left - a.left}px`, width: `${b.width}px`, height: `${b.height}px`, paddingLeft: style.paddingLeft, paddingRight: `${b.width - list.clientWidth + parseFloat(style.paddingRight)}px` });
    const rows = overlay.querySelector(".reply-focus-row");
    // a very long message shows its beginning
    rows?.classList.toggle("is-cut", rows.scrollHeight > rows.clientHeight + 1);
  };
  /** The row as the chat shows it, over the blurred chat; nothing in it can be pressed or found by the app's own selectors. */
  function copyOf(row) {
    const holder = document.createElement("div");
    holder.className = `${list.className} reply-focus-row`;
    holder.classList.remove("selection-mode", "reply-sliding");
    const copy = row.cloneNode(true);
    copy.classList.remove("message-row-highlight", "message-highlight", "reply-slid");
    copy.style.transform = "";
    copy.querySelectorAll(".reply-slide-arrow").forEach((el) => el.remove());
    for (const el of [copy, ...copy.querySelectorAll("*")]) {
      for (const name of el.getAttributeNames()) if (name === "id" || name === "autoplay" || /^data-(message|group|broadcast)/.test(name)) el.removeAttribute(name);
    }
    holder.append(copy);
    return holder;
  }
  return {
    get isOpen() { return Boolean(overlay); },
    /** `row`: the message's own, `day` and `time`: when it was sent. */
    open({ row, day, time }) {
      this.close();
      const from = row?.getBoundingClientRect();
      const slid = letGo && letGo.row === row && performance.now() - letGo.at < 300 ? letGo.x : 0;
      overlay = document.createElement("div");
      overlay.className = "reply-focus";
      const date = document.createElement("p");
      date.className = "reply-focus-date";
      const strong = document.createElement("strong");
      strong.textContent = day;
      date.append(strong, ` ${time}`);
      overlay.append(date);
      const holder = row ? copyOf(row) : null;
      if (holder) { holder.inert = true; overlay.append(holder); }
      overlay.addEventListener("click", cancel);
      screen.append(overlay);
      screen.classList.add("replying");
      list.inert = true;
      place();
      sizes = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
      sizes?.observe(list);
      const field = input();
      if (field) { placeholder = field.placeholder; field.placeholder = "Reply"; field.focus({ preventScroll: true }); }
      if (!holder || !from || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const to = holder.firstElementChild.getBoundingClientRect();
      holder.firstElementChild.animate?.([{ transform: `translate(${slid}px, ${from.bottom - to.bottom}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,1.05,.35,1)" });
    },
    close() {
      if (!overlay) return;
      const gone = overlay;
      overlay = null;
      sizes?.disconnect();
      screen.classList.remove("replying");
      list.inert = false;
      const field = input();
      if (field && placeholder != null) field.placeholder = placeholder;
      gone.classList.add("leaving");
      gone.inert = true;
      setTimeout(() => gone.remove(), 200);
    },
  };
}
