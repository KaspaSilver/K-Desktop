// A message's notification shows who sent it (K 7d1617b9 MessageNotification and SenderPictureSync, owner
// 2026-12-03): their picture in place of K's icon, K's person glyph for someone without one. Chats, groups and
// public chats alike, K's own and closed-app pushes; nothing else (Posts, wallet, usernames, Message Requests).
//
// Only pictures this browser already holds: nobody is looked up for a notification. Copied small and round, kept
// for the run, and handed to the push worker (which can't look anyone up) for the people in your chats.

import { coverRect } from "./saved-account-avatars.js";

export const NOTIFICATION_PICTURE_PIXELS = 96;
/** The worker's copies: this many people, the newest chats first. */
export const NOTIFICATION_PICTURE_PEOPLE = 150;
/** Where the worker finds the glyph for someone without a picture. */
export const PERSON_PICTURE = "person";

/** The people whose pictures the worker gets: in order, once each, no more than the limit. */
export function peopleForPictures(addresses, limit = NOTIFICATION_PICTURE_PEOPLE) {
  return [...new Set((addresses || []).map((address) => String(address || "").toLowerCase()).filter(Boolean))].slice(0, limit);
}

function roundCanvas(draw) {
  const side = NOTIFICATION_PICTURE_PIXELS;
  const canvas = document.createElement("canvas");
  canvas.width = side; canvas.height = side;
  const context = canvas.getContext("2d");
  context.beginPath();
  context.arc(side / 2, side / 2, side / 2, 0, Math.PI * 2);
  context.clip();
  draw(context, side);
  return canvas.toDataURL("image/png");
}
/** Throws when it can't load, or its host doesn't allow it to be copied. */
function roundCopy(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    if (/^https?:/i.test(src)) image.crossOrigin = "anonymous";
    image.onerror = () => reject(new Error("The picture didn't load."));
    image.onload = () => {
      try {
        resolve(roundCanvas((context, side) => {
          const rect = coverRect(image.naturalWidth, image.naturalHeight, side);
          context.drawImage(image, rect.x, rect.y, rect.width, rect.height);
        }));
      } catch (error) { reject(error); }
    };
    image.src = src;
  });
}
function personPicture() {
  return roundCanvas((context, side) => {
    context.fillStyle = "#24423c"; context.fillRect(0, 0, side, side);
    context.fillStyle = "#86c8bb";
    context.beginPath(); context.arc(side / 2, side * 0.4, side * 0.17, 0, Math.PI * 2); context.fill();
    context.beginPath(); context.ellipse(side / 2, side * 0.88, side * 0.31, side * 0.26, 0, 0, Math.PI * 2); context.fill();
  });
}

/** `sourceOf(address)`: the picture K shows for them now, as an <img> src, or "". `copy` and `person` are for tests. */
export function createNotificationPictures({ sourceOf, copy = roundCopy, person = personPicture }) {
  const copies = new Map(); // src -> data URL, or null when it can't be copied
  let glyph;
  const glyphOf = () => { if (glyph === undefined) { try { glyph = person(); } catch { glyph = null; } } return glyph; };
  async function copyOf(address) {
    let src = "";
    try { src = String(sourceOf(address) || ""); } catch { src = ""; }
    if (!src) return null;
    if (!copies.has(src)) {
      if (copies.size > 500) copies.clear();
      copies.set(src, copy(src).catch(() => null));
    }
    return copies.get(src);
  }
  return {
    /** For a notification going up now: never held back long by a slow picture. */
    async pictureOf(address, waitMs = 1200) {
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
      const found = await Promise.race([copyOf(address), late]);
      clearTimeout(timer);
      return found || glyphOf();
    },
    /** `{ address: data URL, person: the glyph }` for the push worker. */
    async forWorker(addresses) {
      const all = {};
      for (const address of peopleForPictures(addresses)) { const found = await copyOf(address); if (found) all[address] = found; }
      const none = glyphOf();
      if (none) all[PERSON_PICTURE] = none;
      return all;
    },
  };
}
