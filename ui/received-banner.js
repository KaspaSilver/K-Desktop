// Kaspa received while K is what you're looking at (K f4e704f4 ReceivedBanner, owner 2026-12-25): K's own banner, never the
// system's. On any address: the Chatting Address (a chat's payment, a tip), Manage Addresses' and Cold Storage's. With K
// behind another window or closed, the system's notification as before. One at a time, in the order they came, 5 seconds
// each; a click opens what it's about, a swipe up takes it away.
//
// It says the amount whatever Show in Notifications is set to: that hides what a locked screen shows, and this is only ever
// drawn inside K. No DOM at import time; ui/received-banner.css comes in through ui/app.js.

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const RECEIVED_BANNER_MS = 5000;

/** What the banner says for a push the worker holds back (public/sw.js), from the push itself; null: not Kaspa received.
 *  `amount` is "1.5 KAS" or "" when the push names none. */
export function receivedFromPush({ type, address = "", sender = "", amount = "", isTip = false, isOwnChange = false, isNamed = true, shortAddress, nameOf }) {
  if (type === "address_activity") {
    if (isOwnChange) return { title: "Leftover Kaspa Moved", text: amount || "Kaspa", person: null };
    return { title: "", text: amount ? `Received ${amount} on ${shortAddress(address)}` : "Received Kaspa", person: null };
  }
  if (isTip) return { title: "Received tip", text: amount || "Posts", person: null };
  if (type === "payment" && sender && !isNamed) return { title: "", text: `Received ${amount || "Kaspa"}`, person: null };
  if (type === "payment" && sender) return { title: nameOf(sender), text: `Received ${amount || "Kaspa"}`, person: sender };
  return null;
}

/**
 * deps: `pictureHtml(address)` (someone's picture), `logoUrl` (Kaspa's), `chime()` (its sound).
 * `show({ title, text, person, open, silent })`.
 */
export function createReceivedBanner({ pictureHtml, logoUrl, chime = () => {} }) {
  let waiting = [];
  let current = null; // { el, timer }

  function hide(then = null) {
    if (!current || current.leaving) return;
    const mine = current;
    mine.leaving = true;
    window.clearTimeout(mine.timer);
    mine.el.classList.remove("pulled");
    mine.el.classList.add("leaving", "away");
    window.setTimeout(() => {
      mine.el.remove();
      if (current === mine) current = null;
      const next = waiting.shift();
      if (next) draw(next);
    }, 260);
    then?.();
  }
  function draw(item) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "received-banner away";
    el.setAttribute("data-received-banner", "");
    el.innerHTML = `<span class="received-banner-picture" aria-hidden="true">${item.person ? pictureHtml(item.person) : `<img src="${escapeHtml(logoUrl)}" alt="" />`}</span>
      <span class="received-banner-copy" role="status">${item.title ? `<small>${escapeHtml(item.title)}</small>` : ""}<strong>${escapeHtml(item.text)}</strong></span>`;
    document.body.append(el);
    const mine = { el, leaving: false, timer: 0 };
    current = mine;
    // a frame at its place off the page first, so it slides in
    void el.offsetHeight;
    el.classList.remove("away");
    if (!item.silent) chime();
    const wait = () => { mine.timer = window.setTimeout(() => hide(), RECEIVED_BANNER_MS); };
    wait();
    el.addEventListener("pointerenter", () => window.clearTimeout(mine.timer));
    el.addEventListener("pointerleave", () => { if (!mine.leaving && !from) { window.clearTimeout(mine.timer); wait(); } });
    // a swipe up takes it away; pulled down it only gives a little
    let from = null, pulled = 0;
    el.addEventListener("pointerdown", (event) => { from = { y: event.clientY, at: performance.now() }; pulled = 0; try { el.setPointerCapture(event.pointerId); } catch { /* gone */ } });
    el.addEventListener("pointermove", (event) => {
      if (!from) return;
      pulled = event.clientY - from.y;
      if (Math.abs(pulled) < 4) return;
      el.classList.add("pulled");
      el.style.setProperty("--pull", `${pulled > 0 ? Math.min(pulled * 0.25, 8) : pulled}px`);
    });
    const letGo = () => {
      if (!from) return;
      const speed = pulled / Math.max(1, performance.now() - from.at);
      from = null;
      el.classList.remove("pulled");
      if (pulled < -20 || speed < -0.4) { hide(); return; }
      el.style.setProperty("--pull", "0px");
    };
    el.addEventListener("pointerup", letGo);
    el.addEventListener("pointercancel", letGo);
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      if (Math.abs(pulled) >= 4) { pulled = 0; return; }
      hide(item.open);
    });
  }
  // K left behind another tab, or closed: what's waiting is in Profile's bell, and shown on the way back it would be old
  // news (K 03fbc59c)
  document.addEventListener("visibilitychange", () => { if (document.hidden) { waiting = []; hide(); } });
  return {
    show(item) { if (current) waiting.push(item); else draw(item); },
    /** Log Out or an account switch: nothing of the last account's stays or follows. */
    clear() { waiting = []; hide(); },
  };
}

/** Two soft notes, in place of the system notification's sound. Nothing where the browser won't play yet. */
export function receivedChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    if (ctx.state === "suspended") { void ctx.close(); return; }
    const now = ctx.currentTime;
    for (const [at, pitch] of [[0, 880], [0.12, 1318.5]]) {
      const tone = ctx.createOscillator(), volume = ctx.createGain();
      tone.type = "sine";
      tone.frequency.value = pitch;
      volume.gain.setValueAtTime(0.0001, now + at);
      volume.gain.exponentialRampToValueAtTime(0.12, now + at + 0.015);
      volume.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.45);
      tone.connect(volume).connect(ctx.destination);
      tone.start(now + at);
      tone.stop(now + at + 0.5);
    }
    window.setTimeout(() => { void ctx.close(); }, 900);
  } catch { /* silent */ }
}
