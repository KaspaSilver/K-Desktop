// A public chat room's link in a post and its composer (K 709ab132 PublicRoomLinkCard, owner
// 2026-12-02): `https://share.kdigitalfreedom.app/broadcast/<room>`, also `kachat://` and `kaposts://broadcast/`.
// The card stands for the link, which is left out of the text. Chats draw the same link as their
// internal link card. Pure: no DOM, no CSS, so node tests import it directly.

const ROOM_LINK_IN_TEXT_RE = /(?:(?:kachat|kaposts):\/\/broadcast\/|https?:\/\/(?:(?:www\.)?kachat\.app|share\.kdigitalfreedom\.app)\/broadcast\/)[^\s<>"']+/gi;

/** The link a room's Copy Link copies: always the https form, which previews everywhere. */
export function roomLinkUrl(channel) {
  return `https://share.kdigitalfreedom.app/broadcast/${encodeURIComponent(channel)}`;
}

/** The first room link in `text`: `{ channel, raw, bodyText }`, or null. `channelOf(raw)` gives the
 *  room a link names, or null (app.js parseKaChatInternalLink, the one set of name rules). Only that
 *  one link leaves `bodyText`: the same text can also be the start of a longer room's link. */
export function roomLinkIn(text, channelOf) {
  const value = String(text ?? "");
  if (!/\/broadcast\//i.test(value) || typeof channelOf !== "function") return null;
  for (const match of value.matchAll(ROOM_LINK_IN_TEXT_RE)) {
    const raw = match[0].replace(/[.,;:!?)\]}'"*]+$/, "");
    const channel = channelOf(raw);
    if (!channel) continue;
    return { channel, raw, bodyText: (value.slice(0, match.index) + value.slice(match.index + raw.length)).trim() };
  }
  return null;
}
