// Reactions to your messages nobody has looked at yet, in private chats, groups and public rooms (K 5455cd09 UnreadReactions,
// owner 2026-12-28): a reaction is never a row, so nothing counted it, while its push rang. Per account, in this browser;
// reading the chat clears its own. No DOM in here: tools/test-unread-reactions.mjs runs it under node.

export const UNREAD_REACTIONS_KEY = "kachat-unread-reactions-v1";
const SEEN_LIMIT = 500;

export const chatPlace = (address) => `c:${String(address || "").toLowerCase()}`;
export const groupPlace = (id) => `g:${String(id || "").toLowerCase()}`;
export const roomPlace = (name) => `r:${String(name || "").toLowerCase()}`;

/**
 * `account()` is the open account's address, `read(account)` / `write(account, text)` its saved list.
 * Saved: { since, seen: [entry], unread: { [place]: [entry] } }, an entry { txId, pair: "message|reactor", at }. Nothing from
 * before `since` is new: when the account first had this list, then the newest one forgotten.
 */
export function createUnreadReactions({ account, read, write, now = () => Date.now() }) {
  let owner = null;
  let saved = null;
  const rows = (value) => (Array.isArray(value) ? value.filter((e) => e && typeof e.txId === "string" && typeof e.pair === "string") : []);
  const save = () => { try { write(owner, JSON.stringify(saved)); } catch { /* this session only */ } };
  const load = () => {
    const me = String(account() || "");
    if (!me) return false;
    if (owner === me) return true;
    owner = me;
    let stored = null;
    try { stored = JSON.parse(read(me) || "null"); } catch { stored = null; }
    if (stored && Number.isFinite(Number(stored.since))) {
      const unread = Object.create(null);
      for (const [place, list] of Object.entries(stored.unread || {})) { const kept = rows(list); if (kept.length) unread[place] = kept; }
      saved = { since: Number(stored.since), seen: rows(stored.seen), unread };
    } else {
      saved = { since: now(), seen: [], unread: Object.create(null) };
      save();
    }
    return true;
  };
  const put = (place, list) => { if (list.length) saved.unread[place] = list; else delete saved.unread[place]; };
  const reactorOf = (entry) => entry.pair.split("|").pop();

  const api = {
    /** Before looking up whose message it is: a history read brings thousands of old ones. */
    isNew(txId, at) { return Boolean(txId) && load() && Number(at) > saved.since && !saved.seen.some((e) => e.txId === txId); },

    /** A reaction to a message of yours, given (`added`) or taken back. How much the chat's count changes by. */
    note(place, { target, reactor, txId, at, added, onScreen = false }) {
      if (!api.isNew(txId, at)) return 0;
      const entry = { txId, pair: `${String(target || "").toLowerCase()}|${String(reactor || "").toLowerCase()}`, at: Number(at) };
      const latest = !saved.seen.some((e) => e.pair === entry.pair && e.at > entry.at);
      saved.seen.push(entry);
      if (saved.seen.length > SEEN_LIMIT) {
        saved.seen.sort((a, b) => a.at - b.at);
        saved.since = Math.max(saved.since, saved.seen.shift().at);
      }
      let change = 0;
      if (latest) {
        const before = saved.unread[place] || [];
        const list = before.filter((e) => e.pair !== entry.pair);
        if (added && !onScreen) list.push(entry);
        change = list.length - before.length;
        put(place, list);
      }
      save();
      return change;
    },

    /** `leavingOut`: people hidden there, whose reactions don't show. */
    count(place, leavingOut = []) {
      if (!load()) return 0;
      const list = saved.unread[place] || [];
      const hidden = new Set([...leavingOut].map((a) => String(a).toLowerCase()));
      return hidden.size ? list.filter((e) => !hidden.has(reactorOf(e))).length : list.length;
    },

    /** The chat was read, or is gone. */
    read(place) {
      if (!load() || !saved.unread[place]) return;
      put(place, []);
      save();
    },
  };
  return api;
}
