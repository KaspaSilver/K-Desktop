// What a plain repost reposted (K 01f71184 KaPostRepostOrigins, owner 2026-11-27). A repost goes on
// chain as a quote with no words, and the indexer's quote reference carries only the quoted post's
// own words, so a repost OF a repost named the middle reposter over an empty card. The quote card
// (ui/kaposts.js quoteEmbedHtml) and the quote composer show the post that one reposted instead, as
// X does: followed up to 5 reposts deep to the first post with words, by the indexer's get-post,
// else the chain. Answers are kept for the run; a failed lookup is tried again after 2 minutes.
// Pure: no DOM, so node tests import it (tools/test-ios-01f71184-posts.mjs).

import { setCapped, SESSION_CACHE_MAX } from "./capped-map.js";

export const REPOST_ORIGIN_MAX_HOPS = 5;
export const REPOST_ORIGIN_RETRY_MS = 120_000;

/** A quote card for a repost with no words of its own (one with an id to follow). */
export function isPlainRepost(quoted) {
  const id = quoted?.remoteId;
  if (!id || !String(id)) return false;
  return String(quoted.text ?? "").trim() === "";
}

/**
 * `quoteOf(id)` answers the post `id` quotes as a quote ref ({ remoteId, text, posterAddress,
 * timestamp, posterPubkey }), or null when it quotes nothing or can't be read.
 */
export function createRepostOrigins({ quoteOf, now = () => Date.now(), max = SESSION_CACHE_MAX } = {}) {
  const found = new Map();
  const failedAt = new Map();
  const running = new Map();

  async function follow(id) {
    let current = id;
    const seen = new Set([id]);
    for (let hop = 0; hop < REPOST_ORIGIN_MAX_HOPS; hop += 1) {
      let next = null;
      try { next = await quoteOf(current); } catch { next = null; }
      if (!next) return null;
      if (!isPlainRepost(next)) return next;
      const nextId = String(next.remoteId);
      if (seen.has(nextId)) return null; // a loop, or the same post again
      seen.add(nextId);
      current = nextId;
    }
    return null;
  }

  return {
    /** The original already found for this card, or null. */
    cached(quoted) {
      const id = quoted?.remoteId;
      return id ? found.get(String(id)) || null : null;
    },
    /** Whether a lookup for this card is out now (the card shows a spinner in place of no words). */
    looking(quoted) {
      const id = quoted?.remoteId;
      return Boolean(id && running.has(String(id)));
    },
    /** Whether a lookup should be started for this card: a plain repost, not found, not running and
     *  not failed in the last 2 minutes. */
    wants(quoted) {
      if (!isPlainRepost(quoted)) return false;
      const id = String(quoted.remoteId);
      if (found.has(id) || running.has(id)) return false;
      const failed = failedAt.get(id);
      return !(failed != null && now() - failed < REPOST_ORIGIN_RETRY_MS);
    },
    /** The first post with words behind this plain repost, or null. One lookup per id at a time. */
    async original(quoted) {
      if (!isPlainRepost(quoted)) return null;
      const id = String(quoted.remoteId);
      if (found.has(id)) return found.get(id);
      const failed = failedAt.get(id);
      if (failed != null && now() - failed < REPOST_ORIGIN_RETRY_MS) return null;
      if (running.has(id)) return running.get(id);
      const task = follow(id).then((result) => {
        running.delete(id);
        // the oldest out past a few hundred: kept for the run, not without end (audit 2026-11-29)
        if (result) { setCapped(found, id, result, max); failedAt.delete(id); }
        else setCapped(failedAt, id, now(), max);
        return result;
      });
      running.set(id, task);
      return task;
    },
    /** Account switch: nothing is kept (a repost's original is public, but lookups follow the run). */
    clear() { found.clear(); failedAt.clear(); },
  };
}

/** What a quote card shows for `quoted`: the original behind a plain repost once found, else the
 *  card's own post. `sameAuthor` says whether it's still the quoted post's author. */
export function quoteCardShown(quoted, cachedOriginal) {
  const shown = cachedOriginal || quoted;
  return { shown, sameAuthor: Boolean(shown && quoted && shown.posterAddress === quoted.posterAddress) };
}

/** The quote composer's card (K quotedPostCard): quoting a plain repost (no words of its own) shows
 *  the post it reposted, with that post's time, as the feed's quote card does. `cachedOriginal` is
 *  what the lookup found behind the repost's own quote, when that is a plain repost too. */
export function composerQuoteShown(target, cachedOriginal = null) {
  if (!target) return null;
  const ownWords = String(target.text ?? "").trim() !== "";
  if (ownWords || !target.quoted) return target;
  const reposted = isPlainRepost(target.quoted) && cachedOriginal ? cachedOriginal : target.quoted;
  return { ...reposted, timestamp: reposted.timestamp ?? null };
}

/** What Repost acts on for a row (K 217f59ed repostSubject, owner 2026-12-09: two reposts of one post by the same person
 *  showed as two rows). A plain repost (no words, no poll) stands for the post it reposted, followed past reposts of
 *  reposts as far as `cachedOriginal` knows, as X does: reposting it reposts that post, and undoing undoes yours of it.
 *  Before, it reposted the repost itself, which K didn't count as having reposted the post. Any other row is itself.
 *  `{ id, pubkey }`, or null with no id at all. */
export function repostSubjectOf(post, cachedOriginal = null) {
  const own = post?.remoteId ? { id: String(post.remoteId), pubkey: post.posterPubkey || null } : null;
  const quoted = post?.quoted;
  if (!quoted?.remoteId || String(post.text ?? "").trim() !== "" || post.poll) return own;
  const origin = cachedOriginal || quoted;
  if (!origin?.remoteId) return { id: String(quoted.remoteId), pubkey: quoted.posterPubkey || null };
  const originId = String(origin.remoteId);
  return { id: originId, pubkey: origin.posterPubkey || (originId === String(quoted.remoteId) ? quoted.posterPubkey || null : null) };
}

/** A row with no words and no poll that quotes a post: a plain repost (K 1d15c7e6 isPlainRepost). A row already drawn
 *  as the post it reposted (`repostedBy`) is that post. */
export function isPlainRepostRow(post) {
  return Boolean(post) && !post.repostedBy && !post.poll && Boolean(post.quoted?.remoteId)
    && String(post.text ?? "").trim() === "";
}

/** Reposts as X draws them (K 1d15c7e6 presentingReposts, owner 2026-12-09: "It should do what X does"). A plain
 *  repost's row becomes the post it reposted (followed past reposts of reposts as far as `cachedOriginOf` knows): its
 *  author, words, counts and time, every action acting on it, with `repostedBy` ({ address, pubkey, repostId, at })
 *  for the "Alice reposted" line above. Its full copy is the list's own when the list holds it, else `originals`
 *  (fetched for it), else `standIn(origin, repost)` until that lands. Each post shows once, where it first shows (the
 *  list is in the order it's drawn): the post itself further down, or anyone's other repost of it, goes. A repost of a
 *  repost whose post isn't known yet stays as it is. Rows are copies: the lists' own posts are never changed. */
export function presentingReposts(list, { originals = new Map(), cachedOriginOf = () => null, isHidden = () => false, standIn } = {}) {
  const byRemoteId = new Map();
  for (const post of list || []) {
    if (!isPlainRepostRow(post) && post?.remoteId && !byRemoteId.has(String(post.remoteId))) byRemoteId.set(String(post.remoteId), post);
  }
  const seen = new Set();
  const result = [];
  for (const post of list || []) {
    if (!isPlainRepostRow(post)) {
      if (post?.remoteId) {
        const id = String(post.remoteId);
        if (seen.has(id)) continue;
        seen.add(id);
      }
      result.push(post);
      continue;
    }
    const origin = cachedOriginOf(post.quoted) || post.quoted;
    if (!origin?.remoteId || String(origin.text ?? "").trim() === "") {
      // a repost of a repost not followed yet: drawn as before, folded once its post is known
      result.push(post);
      continue;
    }
    const originId = String(origin.remoteId);
    if (seen.has(originId)) continue;
    seen.add(originId);
    const full = byRemoteId.get(originId) || originals.get(originId)
      || (standIn ? standIn(origin, post) : {
        id: `remote-${originId}`, remoteId: originId, posterAddress: origin.posterAddress, posterPubkey: origin.posterPubkey || null,
        text: origin.text, timestamp: origin.timestamp ?? post.timestamp, likes: 0, dislikes: 0, reposts: 0, tips: 0,
        remoteReplyCount: 0, comments: [], quoted: null, delivery: "sent",
      });
    // someone muted or blocked wrote it: gone, as their own posts are
    if (!full || isHidden(full.posterAddress)) continue;
    result.push({
      ...full,
      repostedBy: { address: post.posterAddress, pubkey: post.posterPubkey || null, repostId: post.remoteId || null, at: post.timestamp },
    });
  }
  return result;
}

/** The posts `list`'s reposts reposted that it doesn't hold itself and that aren't in `known` (K 1d15c7e6
 *  fetchRepostOriginals): their ids, in order, once each. A repost of a repost counts once `cachedOriginOf` knows its
 *  post. */
export function repostOriginalsWanted(list, { cachedOriginOf = () => null, known = () => false } = {}) {
  const inList = new Set((list || []).filter((p) => p && !isPlainRepostRow(p) && p.remoteId).map((p) => String(p.remoteId)));
  const wanted = [];
  for (const post of list || []) {
    if (!isPlainRepostRow(post)) continue;
    const cached = cachedOriginOf(post.quoted);
    const origin = cached || (isPlainRepost(post.quoted) ? null : post.quoted);
    const id = origin?.remoteId ? String(origin.remoteId) : "";
    if (!id || inList.has(id) || known(id) || wanted.includes(id)) continue;
    wanted.push(id);
  }
  return wanted;
}
