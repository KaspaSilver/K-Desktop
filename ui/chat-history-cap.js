// The most a chat's "whole history" holds at once (K e0ecf6ec ChatService.fullHistoryMaxRows /
// fullHistoryMaxBytes, audit 2026-11-29 R3). Jump to the start (a click beside the header chip)
// drew every row of the thread, photo and voice parts inside them, with no limit: a long chat built
// hundreds of thousands of bubbles in one go. Past 20,000 rows or about 48 MB of text it stops; the
// rest still comes in a page at a time as the reader scrolls up (the Load Earlier spinner stays).
// No DOM, so tools/test-ios-e0ecf6ec-chats.mjs runs it under node.

export const FULL_HISTORY_MAX_ROWS = 20_000;
export const FULL_HISTORY_MAX_BYTES = 48 * 1024 * 1024;

const encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
const utf8Length = (text) => {
  const value = String(text ?? "");
  return encoder ? encoder.encode(value).length : value.length;
};

/** How many of the newest rows the whole-history window shows: every row, or up to the row cap or
 *  the size cap, whichever comes first (counted newest first; at least one row). */
export function fullHistoryWindow(messages, { textOf = (m) => m?.text, maxRows = FULL_HISTORY_MAX_ROWS, maxBytes = FULL_HISTORY_MAX_BYTES } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  let rows = 0;
  let bytes = 0;
  for (let index = list.length - 1; index >= 0; index--) {
    if (rows >= maxRows) break;
    bytes += utf8Length(textOf(list[index]));
    if (rows > 0 && bytes > maxBytes) break;
    rows += 1;
  }
  return Math.max(1, rows);
}
