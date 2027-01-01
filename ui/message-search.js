// Searching the words of every message on this device (K 0cfb9cd4 MessageSearch, owner 2026-12-25: "like iMessage it actually
// shows messages so you can click and go right to it"): private chats, groups, public chats and bots. Chats shows the hits
// under the chats that match by name; a click opens the chat at that message. What was read is let go of when the search
// closes. No DOM: tools/test-message-search.mjs runs it under node.

/** A photo's or voice note's content is a blob of many KB; nobody's words are. */
export const MAX_SEARCHED_LENGTH = 24_000;
/** Newest first; a letter alone can match everything. */
export const MAX_HITS = 300;
/** What was read is used at least this long, so a busy moment doesn't read everything on every letter; after it, again once
 *  something changed (K 03fbc59c). */
const FRESH_FOR_MS = 20_000;
/** Read again after this whatever happened. */
const OLD_AFTER_MS = 600_000;
/** A word typed fast is looked for once. */
const TYPING_MS = 120;

/** The words a message shows, or null when it has none: a photo, a voice note, a game's move, a placeholder. */
export function searchableWords(content, { unwrapReply = (text) => text, isHidden = () => false, linkPreview = () => null } = {}) {
  const raw = String(content ?? "");
  if (!raw || raw.length > MAX_SEARCHED_LENGTH || isHidden(raw)) return null;
  const text = String(unwrapReply(raw) ?? "").trim();
  if (!text || isHidden(text) || (text.startsWith("{") && text.includes('"type"'))) return null;
  // a gift or invite link is what opens it, so it's never spelled out in a list
  return linkPreview(text) || text;
}

const MARKS = /\p{M}+/gu;
const foldChar = (char) => char.normalize("NFD").replace(MARKS, "").toLowerCase();
/** Case and accents aside. */
export const foldText = (text) => String(text ?? "").normalize("NFD").replace(MARKS, "").toLowerCase();
export const searchWords = (query) => foldText(query).split(/\s+/).filter(Boolean);

/** The first match with a few words before it, on one line, so a long message shows why it was found, as
 *  `[{ text, isMatch }]` with every match marked. */
export function snippetOf(text, words) {
  const chars = [...String(text ?? "").replace(/\s*[\r\n]+\s*/g, " ")];
  // each folded character's place among the message's own
  let folded = "";
  const placeOf = [];
  chars.forEach((char, index) => { for (const unit of foldChar(char).split("")) { folded += unit; placeOf.push(index); } });
  const firsts = words.map((word) => folded.indexOf(word)).filter((at) => at >= 0);
  const first = firsts.length ? placeOf[Math.min(...firsts)] : 0;
  let start = 0;
  if (first > 32) {
    start = first - 24;
    // from the start of a word, when there is one before the match
    const space = chars.slice(start, first).findIndex((char) => /\s/.test(char));
    if (space >= 0) start += space + 1;
  }
  const end = Math.min(chars.length, start + 180);
  const marked = new Set();
  for (const word of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      for (let i = placeOf[at]; i <= placeOf[at + word.length - 1]; i += 1) marked.add(i);
    }
  }
  const parts = start > 0 ? [{ text: "…", isMatch: false }] : [];
  for (let i = start; i < end; i += 1) {
    const isMatch = marked.has(i), last = parts.at(-1);
    if (last && last.isMatch === isMatch) last.text += chars[i]; else parts.push({ text: chars[i], isMatch });
  }
  if (end < chars.length) parts.push({ text: "…", isMatch: false });
  return parts;
}

/** Every word typed has to be in the message, anywhere. `messages` newest first; `shows(kind)`: what the filter lets through. */
export function findMessages(words, messages, shows = () => true) {
  const hits = [], seen = new Set();
  for (const message of messages) {
    if (!shows(message.kind)) continue;
    message.folded ??= foldText(message.text);
    if (!words.every((word) => message.folded.includes(word))) continue;
    // two messages of one place never share an id; two places can
    const key = `${message.kind}:${message.place}|${message.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ kind: message.kind, place: message.place, id: message.id, sender: message.sender, isMine: message.isMine, at: message.at, key, snippet: snippetOf(message.text, words) });
    if (hits.length === MAX_HITS) break;
  }
  return hits;
}

/**
 * `readAll()`: a generator or list of `{ kind: "chats" | "groups" | "rooms" | "bots", place, id, sender, isMine, at, text }`;
 * `shows(kind)`; `onChange()` when `hits` or `isReading` did.
 */
export function createMessageSearch({ readAll, shows, onChange, now = () => Date.now(), typingMs = TYPING_MS }) {
  let messages = null, readAt = 0, isStale = false, run = 0, timer = null;
  let hits = [], isReading = false, asked = "";
  const set = (nextHits, reading) => {
    const same = isReading === reading && nextHits.length === hits.length && nextHits.every((hit, i) => hit.key === hits[i].key && JSON.stringify(hit.snippet) === JSON.stringify(hits[i].snippet));
    hits = nextHits; isReading = reading;
    if (!same) onChange();
  };
  /** Read a little at a time, so typing stays smooth with a long history. */
  async function read(mine) {
    const found = [];
    let until = performance.now() + 12;
    for (const message of readAll()) {
      found.push(message);
      if (performance.now() > until) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (mine !== run) return null;
        until = performance.now() + 12;
      }
    }
    return found.sort((a, b) => b.at - a.at);
  }
  return {
    get hits() { return hits; },
    get isReading() { return isReading; },
    get query() { return asked; },
    /** `again`: the same words, looked for in what's there now (the filter changed, a chat was closed). */
    search(query, { again = false } = {}) {
      const text = String(query ?? "").trim();
      if (text === asked && !again) return;
      asked = text;
      clearTimeout(timer);
      const mine = ++run;
      const words = searchWords(text);
      if (!words.length) { set([], false); return; }
      timer = setTimeout(async () => {
        if (!messages || now() - readAt > (isStale ? FRESH_FOR_MS : OLD_AFTER_MS)) {
          if (!messages) set([], true);
          const wasStale = isStale;
          isStale = false;
          const all = await read(mine);
          // ended by the next letter: what changed is still to be read
          if (!all) { isStale ||= wasStale; return; }
          messages = all;
          readAt = now();
        }
        if (mine === run) set(findMessages(words, messages, shows), false);
      }, typingMs);
    },
    /** A message came, changed or went: what was read is read again, once it's 20 seconds old. */
    changed() { isStale = true; },
    /** Deleted on this device: out of what was read and of what's shown, at once. `isGone({ kind, place, id })`. */
    forget(isGone) {
      isStale = true;
      if (messages) messages = messages.filter((message) => !isGone(message));
      const kept = hits.filter((hit) => !isGone(hit));
      if (kept.length !== hits.length) set(kept, isReading);
    },
    /** The search closed, or another account: nothing read stays in memory. */
    close() {
      clearTimeout(timer);
      run += 1;
      messages = null; readAt = 0; isStale = false; asked = "";
      set([], false);
    },
  };
}
