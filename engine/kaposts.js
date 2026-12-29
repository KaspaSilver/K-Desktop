// KaPosts — KaChat's on-chain social feed (the K protocol), desktop port of iOS's
// KaPostsAPIClient. Reads come from the KaChat-owned K indexer fork over REST; writes NEVER
// touch REST — every action (post, reply, vote, follow, quote) is a Kaspa SELF-SEND
// transaction whose `kchat:1:...` payload the indexer ingests from the chain. The transaction id
// IS the content id.
//
// Signing: Kaspa personal-message signing (schnorr over blake2b256 keyed
// "PersonalMessageSigningHash") — exactly what `kaspa.signMessage({ message, privateKey })`
// produces, so signatures verify server-side against the embedded compressed pubkey.

import { getEndpoint } from "./endpoints.js";
import { enqueueSend, sendPayloadTransaction, sanitizeUtxoEntries, totalUtxoSompi, submitConfirmingAcceptance, excludeJustSpentUtxos, excludeCovenantUtxos, noteSpentOutpoints, SEND_OUTCOME_UNKNOWN } from "./transactions.js";
import { isRpcConnectionError } from "./rpc.js";
import { utxoAmountSompi, checkedUtxoAnswer } from "./amounts.js";
import { NETWORK_ID } from "./utils.js";
import { fromIndexerOrChain, isIndexerDown, shouldSkipIndexer } from "./indexer-health.js";
import {
  chainPayloadIsSigned, followedKaPostsFromChain, kaPostPageKey, kaPostsOfPubkey, kapostLiveFeed, loadKaPostPage, saveKaPostPage,
} from "./kaposts-chain-fallback.js";

// U+2060 WORD JOINER — the KaChat exclusivity marker. Invisible everywhere, survives base64
// round-trips, and comes back in postContent so feeds can filter on it (the read API never
// exposes raw payloads, which is why the marker must live inside the message itself).
export const KACHAT_MARKER = "\u2060";

export const KAPOSTS_POST_CHARACTER_LIMIT = 25000;

export function isKaChatContent(text) {
  return typeof text === "string" && text.startsWith(KACHAT_MARKER);
}

export function stripKaChatMarker(text) {
  const value = String(text || "");
  return value.startsWith(KACHAT_MARKER) ? value.slice(KACHAT_MARKER.length) : value;
}

// UTF-8-safe base64 (btoa alone corrupts non-Latin1 text — K content is arbitrary UTF-8).
export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ""));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToUtf8(encoded) {
  try {
    const binary = atob(String(encoded || ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// K protocol payloads (byte-for-byte the shapes the indexer's parser verifies)
// ---------------------------------------------------------------------------

// `kchat:` migration: KaPosts now writes the `kchat:1:<action>:` root (was `k:1:<action>:`).
// Reads come pre-parsed from the KaChat indexer, which indexes `kchat:1:` ONLY (kachat-indexer
// b137238; `k:1:` is the separate K-social network's root): pre-migration posts already in an
// indexer's database stay, but a reindex does not bring them back (KAPOSTS_INDEXER.md "Root
// migration"). Only the chain reader below still parses `k:1:`. The U+2060 marker stays.
export const KAPOSTS_PROTOCOL = Object.freeze({
  prefix: "kchat:1:",

  postSigningString: (b64Message, mentionsJson) => `${b64Message}:${mentionsJson}`,
  replySigningString: (postId, b64Message, mentionsJson) => `${postId}:${b64Message}:${mentionsJson}`,
  voteSigningString: (postId, vote, authorPubkey) => `${postId}:${vote}:${authorPubkey}`,
  followSigningString: (action, followedPubkey) => `${action}:${followedPubkey}`,
  quoteSigningString: (contentId, b64Message, quotedAuthorPubkey) => `${contentId}:${b64Message}:${quotedAuthorPubkey}`,
  unquoteSigningString: (contentId) => contentId,
  // Edits carry the action name in what is signed: a reply's signature covers the very same
  // three fields, and without the prefix a reply to your own post could be replayed as an
  // edit of it. Same domain separation for delete (an unquote signs a bare content id).
  editSigningString: (postId, b64Message, mentionsJson) => `edit:${postId}:${b64Message}:${mentionsJson}`,
  deleteSigningString: (postId) => `delete:${postId}`,

  postPayload: (pubkey, signature, b64Message, mentionsJson) =>
    `kchat:1:post:${pubkey}:${signature}:${b64Message}:${mentionsJson}`,
  replyPayload: (pubkey, signature, postId, b64Message, mentionsJson) =>
    `kchat:1:reply:${pubkey}:${signature}:${postId}:${b64Message}:${mentionsJson}`,
  votePayload: (pubkey, signature, postId, vote, authorPubkey) =>
    `kchat:1:vote:${pubkey}:${signature}:${postId}:${vote}:${authorPubkey}`,
  followPayload: (pubkey, signature, action, followedPubkey) =>
    `kchat:1:follow:${pubkey}:${signature}:${action}:${followedPubkey}`,
  quotePayload: (pubkey, signature, contentId, b64Message, quotedAuthorPubkey) =>
    `kchat:1:quote:${pubkey}:${signature}:${contentId}:${b64Message}:${quotedAuthorPubkey}`,
  unquotePayload: (pubkey, signature, contentId) =>
    `kchat:1:unquote:${pubkey}:${signature}:${contentId}`,
  // Replaces the text of one of our posts, replies or quotes - honoured by the indexer only
  // within two hours of the original (KAPOSTS_INDEXER.md §5.7).
  editPayload: (pubkey, signature, postId, b64Message, mentionsJson) =>
    `kchat:1:edit:${pubkey}:${signature}:${postId}:${b64Message}:${mentionsJson}`,
  // Removes one of our posts from every feed, any time (§5.8). The chain keeps the bytes.
  deletePayload: (pubkey, signature, postId) =>
    `kchat:1:delete:${pubkey}:${signature}:${postId}`,
  // Polls (§5.9): the question is the post; the options and closing time ride in the payload.
  pollSigningString: (b64Question, optionsCsv, closesAtMs, mentionsJson) => `poll:${b64Question}:${optionsCsv}:${closesAtMs}:${mentionsJson}`,
  pollVoteSigningString: (pollId, optionIndex) => `pollvote:${pollId}:${optionIndex}`,
  pollPayload: (pubkey, signature, b64Question, optionsCsv, closesAtMs, mentionsJson) =>
    `kchat:1:poll:${pubkey}:${signature}:${b64Question}:${optionsCsv}:${closesAtMs}:${mentionsJson}`,
  pollVotePayload: (pubkey, signature, pollId, optionIndex) =>
    `kchat:1:pollvote:${pubkey}:${signature}:${pollId}:${optionIndex}`,
  // Tips (§5.11, iOS a6bd60a): the sealed note is in what is signed, so two tips of one post never
  // share a signature. Sent to the author's chatting address, not as a self-send (buildKaPostTipPayload).
  tipSigningString: (postId, authorPubkey, sealedHex) => `tip:${postId}:${authorPubkey}:${sealedHex}`,
  tipPayload: (pubkey, signature, postId, authorPubkey, sealedHex) =>
    `kchat:1:tip:${pubkey}:${signature}:${postId}:${authorPubkey}:${sealedHex}`,
  // Scheduled posts (§5.10): what the author signs when handing a signed transaction to the indexer.
  scheduleSigningString: (txId, notBeforeMs) => `schedule:${txId}:${notBeforeMs}`,
  cancelScheduleSigningString: (txId) => `cancel-schedule:${txId}`,
});

export const KAPOSTS_POLL_MIN_OPTIONS = 2;
export const KAPOSTS_POLL_MAX_OPTIONS = 4;
// XP-007 (iOS 7842c18): the indexer counts an option in Unicode scalars (`text.chars()`) and drops
// the WHOLE poll when one is over 40 (KAPOSTS_INDEXER.md §5.9). Options are counted and cut the same
// way here: code points, not UTF-16 units (`String.length` counts an emoji as 2) and not what the
// screen shows (a family emoji is one character but seven scalars).
export const KAPOSTS_POLL_OPTION_MAX_LENGTH = 40;
/** An option's length the way the indexer counts it: Unicode scalars (code points). */
export function pollOptionLength(text) {
  return Array.from(String(text ?? "")).length;
}
/** `text` cut to at most `max` Unicode scalars, at a character (grapheme) boundary where the
 *  browser can find one - never half an emoji or a flag. */
export function prefixPollOption(text, max = KAPOSTS_POLL_OPTION_MAX_LENGTH) {
  const value = String(text ?? "");
  if (pollOptionLength(value) <= max) return value;
  const pieces = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value), (s) => s.segment)
    : Array.from(value);
  let out = "";
  let used = 0;
  for (const piece of pieces) {
    const n = pollOptionLength(piece);
    if (used + n > max) break;
    out += piece;
    used += n;
  }
  return out;
}
export const KAPOSTS_POLL_MAX_MS = 7 * 24 * 60 * 60 * 1000;
// XP-008: the indexer drops a poll whose closes_at is past block_time + 7 d, and block time is the
// chain's clock, not this device's. The longest option therefore closes 5 minutes short of
// 7 days, so a device clock running a little fast (or a slow acceptance) can't push it over.
export const KAPOSTS_POLL_CLOCK_SKEW_MS = 5 * 60 * 1000;
/** When a poll of `lengthMs` started at `now` closes: lengths at/over the 7-day cap close at
 *  now + 7 d - 5 min. */
export function pollClosesAt(lengthMs, now = Date.now()) {
  const length = Math.max(0, Number(lengthMs) || 0);
  if (length >= KAPOSTS_POLL_MAX_MS) return now + KAPOSTS_POLL_MAX_MS - KAPOSTS_POLL_CLOCK_SKEW_MS;
  return now + length;
}
export const KAPOSTS_SCHEDULE_MIN_MS = 5 * 60 * 1000;
export const KAPOSTS_SCHEDULE_MAX_MS = 30 * 24 * 60 * 60 * 1000;

/** The options, each base64 of its UTF-8 text, joined with `,` (base64 has no `,` or `:`). */
export function pollOptionsCsv(options) {
  return (options || []).map((o) => utf8ToBase64(String(o))).join(",");
}

/** Two hours from the original post: the indexer's edit window, enforced on chain time. */
export const KAPOSTS_EDIT_WINDOW_MS = 2 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Identity bridge (K pubkey <-> Kaspa address; KNS owns ALL display identity)
// ---------------------------------------------------------------------------

/**
 * The requester's 66-hex COMPRESSED secp256k1 pubkey — how K identifies users.
 * `PrivateKey.toPublicKey().toString()` on the Rusty Kaspa WASM yields the compressed form.
 */
export function requesterPubkeyFor(engine) {
  if (!engine?.privateKey) throw new Error("Generate or import a private key first.");
  const hex = String(engine.privateKey.toPublicKey().toString()).toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(hex)) {
    throw new Error(`Unexpected public key format from wallet SDK (${hex.length} chars).`);
  }
  return hex;
}

/** Stands in for the reader's key on a link card's lookup (iOS a8a5807a KaPostPreviewLoader): the
 *  indexer wants one, but it only marks per-reader fields, and who is reading stays out of it. */
export const KAPOST_PLACEHOLDER_REQUESTER = `02${"0".repeat(64)}`;

/** Compressed (02/03 + x) or raw x-only pubkey hex -> "kaspa:..." address, or null. */
export function kaspaAddressFromPubkey(engine, pubkeyHex) {
  const hex = String(pubkeyHex || "").toLowerCase();
  if (!/^(0[23])?[0-9a-f]{64}$/.test(hex)) return null;
  try {
    if (hex.length === 66) {
      return new engine.kaspa.PublicKey(hex).toAddress(NETWORK_ID).toString();
    }
    // x-only: assume even parity (02 prefix), the BIP-340 convention.
    return new engine.kaspa.PublicKey(`02${hex}`).toAddress(NETWORK_ID).toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Indexer reads (KaChat-marker-filtered)
// ---------------------------------------------------------------------------

const FETCH_TIMEOUT_MS = 20000;

function kapostBaseUrl() {
  return String(getEndpoint("kapostIndexer") || "").replace(/\/+$/, "");
}

// With the indexer confirmed down and nothing saved it's still asked, briefly: any answer ends the outage.
const OUTAGE_ASK_TIMEOUT_MS = 6000;

/** One request. The body is handed to `onAnswer` only when the indexer really gave one. */
// ---------------------------------------------------------------------------
// The indexer's clock (K 46bde0ad KaPostsAPIClient.indexerAwareNow, audit 2026-12-01-2 L15): the
// indexer sends a scheduled post on its own clock, so when its answers' Date header says it runs
// ahead of this computer, a scheduled post's edit cutoff counts from its time. A browser reads the
// header only where the indexer (or the relay in front of it) exposes it; without it, this
// computer's clock is used, as before.
// ---------------------------------------------------------------------------
const INDEXER_CLOCK_FRESH_MS = 30 * 60_000;
let kapostIndexerClock = null; // { offsetMs, at }

/** The clock reading to keep after an answer dated `serverMs` arrived at `at` (pure): a day or more
 *  apart is a broken header, not a clock; a cached answer carries an old Date, so one at or behind
 *  this computer never replaces a fresh reading that ran ahead. */
export function nextKaPostIndexerClock(clock, serverMs, at = Date.now()) {
  if (!Number.isFinite(serverMs)) return clock;
  const offsetMs = serverMs - at;
  if (Math.abs(offsetMs) >= 24 * 3_600_000) return clock;
  if (offsetMs <= 0 && clock && clock.offsetMs > 0 && at - clock.at < INDEXER_CLOCK_FRESH_MS) return clock;
  return { offsetMs, at };
}

/** "Now" for a scheduled post's edit cutoff (pure): never earlier than this computer's clock, and
 *  only from an answer in the last 30 minutes. The header has whole seconds and left the indexer
 *  before the trip back: a second more. */
export function kaPostIndexerAwareNowFrom(clock, phoneNow = Date.now()) {
  if (!clock || !(clock.offsetMs > 0) || phoneNow - clock.at >= INDEXER_CLOCK_FRESH_MS) return phoneNow;
  return phoneNow + clock.offsetMs + 1000;
}

export function kaPostIndexerAwareNow(phoneNow = Date.now()) {
  return kaPostIndexerAwareNowFrom(kapostIndexerClock, phoneNow);
}

function noteKaPostIndexerClock(response) {
  try {
    const header = response?.headers?.get?.("Date");
    if (!header) return;
    kapostIndexerClock = nextKaPostIndexerClock(kapostIndexerClock, Date.parse(header));
  } catch { /* no clock reading */ }
}

async function kapostFetch(url, timeoutMs, onAnswer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
    noteKaPostIndexerClock(response);
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!response.ok) {
      const detail = json?.error ? `: ${json.error}` : "";
      const error = new Error(`Posts indexer request failed (${response.status})${detail}.`);
      // the indexer answered (not a network failure): what it said is its verdict
      error.indexerAnswered = true;
      error.status = response.status;
      // its own code for what went wrong ({code, error}): NOT_FOUND is the only "it isn't there"
      error.apiCode = typeof json?.code === "string" ? json.code : null;
      throw error;
    }
    // A proxy's page in the indexer's place, once that has confirmed an outage: not an empty feed.
    if (json === null && isIndexerDown(url.href)) throw new Error("Unexpected response from the indexer.");
    if (json && typeof json === "object") onAnswer?.(text);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/** A read of the indexer. `savedFor` (an account) keeps a first page, for that account only, and
 *  answers with it while the indexer is confirmed down (or this device is offline); any other
 *  failure throws as it always did, so the caller asks again. Marked `savedPage` when it's that. */
async function kapostGet(path, query = {}, { savedFor = null } = {}) {
  // Testnet has no KaPost indexer yet: blank means none, never the mainnet one.
  const base = kapostBaseUrl();
  if (!base) throw new Error("Posts isn't available on Testnet yet.");
  const url = new URL(`${base}/${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== null && value !== undefined && value !== "") url.searchParams.set(key, String(value));
  }
  // A later page's cursor is only good with the indexer.
  const pageKey = savedFor && !query.before ? kaPostPageKey(base, path, query) : null;
  const saved = () => (pageKey ? loadKaPostPage(savedFor, pageKey) : null);
  const ask = (timeoutMs) => kapostFetch(url, timeoutMs, (body) => { if (pageKey) saveKaPostPage(savedFor, pageKey, body); });
  let failure = null;
  return fromIndexerOrChain(base, async () => {
    try { return await ask(FETCH_TIMEOUT_MS); }
    catch (error) {
      failure = error;
      const offlineCopy = globalThis.navigator?.onLine === false ? saved() : null;
      if (offlineCopy) return offlineCopy;
      throw error;
    }
  }, async () => {
    const page = saved();
    if (page) return page;
    if (failure) throw failure;
    return ask(OUTAGE_ASK_TIMEOUT_MS);
  }, { probe: () => probeKaPostIndexer(base) });
}

/** Whether the indexer answers: a placeholder key, since the answer isn't read for anyone. The fetch
 *  wrapper in engine/endpoints.js reports the outcome, and any answer of its own ends the outage. */
function probeKaPostIndexer(base) {
  return fetch(`${base}/get-posts-watching?requesterPubkey=${KAPOST_PLACEHOLDER_REQUESTER}&limit=1`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout?.(FETCH_TIMEOUT_MS),
  });
}

/** True while the indexer is confirmed down; once a minute this also looks for its return. */
export function kaPostIndexerIsDown() {
  const base = kapostBaseUrl();
  return Boolean(base) && shouldSkipIndexer(base, { probe: () => probeKaPostIndexer(base) });
}

const firstPageOf = (json, posts) => ({
  posts,
  pagination: json?.savedPage ? null : json?.pagination || null,
  outage: Boolean(json?.savedPage),
});

/** The indexer's copy wins a tie: it has the counts and the viewer's own votes. */
function mergedNewestFirst(saved, chain) {
  const known = new Set(saved.map((post) => post.id));
  return [...saved, ...chain.filter((post) => !known.has(post.id))].sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
}

/** A first page while the indexer is down: what the read saved (or nothing), with what `chain` adds.
 *  No cursor, since one is only good with the indexer. Any other time, just the read. */
async function withChain(before, read, chain) {
  const isDown = () => isIndexerDown(kapostBaseUrl());
  let page;
  try {
    page = await read();
  } catch (error) {
    if (before || !isDown()) throw error;
    const rows = await chain();
    if (!rows.length) throw error;
    return { posts: mergedNewestFirst([], rows), pagination: null, outage: true };
  }
  if (before || !isDown()) return page;
  return { posts: mergedNewestFirst(page.posts, await chain()), pagination: null, outage: true };
}

/**
 * The opaque cursor for the NEXT page, or null when the server says this was the last one.
 * The K indexer answers every list endpoint with `{hasMore, nextCursor, prevCursor}` where
 * nextCursor is "<timestampMs>_<rowid>" of the last row it returned — feed it back as
 * `before` to continue. Callers must treat it as opaque.
 */
export function nextPageCursor(pagination) {
  if (!pagination || pagination.hasMore !== true) return null;
  const cursor = pagination.nextCursor;
  return cursor ? String(cursor) : null;
}

/** Decoded post content (base64 -> UTF-8), or null when it can't decode. */
export function decodePostContent(post) {
  return base64ToUtf8(post?.postContent);
}

/** KaChat-only filter: keep marker-carrying posts, drop indexer-masked blocked content. */
function filterKaChatPosts(posts) {
  return (Array.isArray(posts) ? posts : []).filter((post) => {
    if (post?.blockedUser === true) return false;
    const content = decodePostContent(post);
    return content !== null && isKaChatContent(content);
  });
}

/** Global feed (K "watching" = all posts). */
export async function fetchGlobalFeed({ engine, limit = 50, before = null } = {}) {
  const requesterPubkey = requesterPubkeyFor(engine);
  const savedFor = engine.address;
  // Down, what's new since it went away: nothing lists every post but the indexer.
  return withChain(before, async () => {
    const json = await kapostGet("get-posts-watching", { requesterPubkey, limit, before }, { savedFor });
    return firstPageOf(json, filterKaChatPosts(json?.posts));
  }, () => kapostLiveFeed.posts().filter((post) => !post.parentPostId));
}

/** Content from accounts the requester follows — top-level content only (replies live in threads).
 *  `followingAddresses`: who to read from the chain while the indexer is down. */
export async function fetchFollowingFeed({ engine, limit = 50, before = null, followingAddresses = [] } = {}) {
  const requesterPubkey = requesterPubkeyFor(engine);
  const savedFor = engine.address;
  return withChain(before, async () => {
    const json = await kapostGet("get-contents-following", { requesterPubkey, limit, before }, { savedFor });
    return firstPageOf(json, filterKaChatPosts(json?.posts).filter((post) => (post?.contentType || "post") !== "reply"));
  }, async () => (await followedKaPostsFromChain(engine, followingAddresses)).filter((post) => !post.parentPostId));
}

/** One user's posts; includeReplies also returns their replies (parentPostId set). */
export async function fetchUserPosts({ engine, pubkey, limit = 50, before = null } = {}) {
  // Note: the deployed indexer has no includeReplies param on get-posts (silently dropped;
  // its SQL is hard-filtered to content_type post/quote) — replies come from
  // fetchUserReplies' get-replies?user= instead.
  const requesterPubkey = requesterPubkeyFor(engine);
  const savedFor = engine.address;
  return withChain(before, async () => {
    const json = await kapostGet("get-posts", { user: pubkey, requesterPubkey, limit, before }, { savedFor });
    return firstPageOf(json, filterKaChatPosts(json?.posts));
  }, async () => ((await kaPostsOfPubkey(engine, pubkey)) || []).filter((post) => !post.parentPostId));
}

/** All replies MADE BY a user — get-replies' user= mode (post= gives replies TO a post). */
export async function fetchUserReplies({ engine, pubkey, limit = 50, before = null } = {}) {
  const requesterPubkey = requesterPubkeyFor(engine);
  const savedFor = engine.address;
  return withChain(before, async () => {
    const json = await kapostGet("get-replies", { user: pubkey, requesterPubkey, limit, before }, { savedFor });
    return firstPageOf(json, filterKaChatPosts(json?.replies));
  }, async () => ((await kaPostsOfPubkey(engine, pubkey)) || []).filter((post) => post.parentPostId));
}

export async function fetchReplies({ engine, postId, limit = 100, before = null } = {}) {
  const requesterPubkey = requesterPubkeyFor(engine);
  const savedFor = engine.address;
  return withChain(before, async () => {
    const json = await kapostGet("get-replies", { post: postId, requesterPubkey, limit, before }, { savedFor });
    return firstPageOf(json, filterKaChatPosts(json?.replies));
  }, () => kapostLiveFeed.posts().filter((post) => post.parentPostId === postId));
}

/// One post by id, any age, any author (`get-post?id=`).
///
/// This is what makes a reply thread complete. A reply's parent is on chain, but every other read
/// endpoint is a feed or a list, so the context above a post could only ever be what happened to
/// be loaded - which is nothing at all for a post opened from a profile or a shared link.
///
/// Deliberately NOT run through filterKaChatPosts: the feeds drop posts without the KaChat marker
/// because they are another client's content, but a parent IS the context the reader asked for,
/// and a hole in a thread is worse than a Kasia-origin post inside it.
export async function fetchPost({ engine, id, requesterPubkey = null } = {}) {
  // A link card's lookup (a placeholder key) isn't this account's reading: not saved.
  const json = await kapostGet("get-post", { id, requesterPubkey: requesterPubkey || requesterPubkeyFor(engine) }, { savedFor: requesterPubkey ? null : engine.address });
  return json?.post || null;
}

/// A post plus its whole ancestor chain, root first (`get-thread?id=`).
///
/// Preferred over walking parentPostId upward one fetch at a time: the chain renders above the
/// post already on screen, so a round trip per level is a visible stall on a deep thread.
export async function fetchThread({ engine, id } = {}) {
  const json = await kapostGet("get-thread", { id, requesterPubkey: requesterPubkeyFor(engine) }, { savedFor: engine.address });
  return {
    ancestors: Array.isArray(json?.ancestors) ? json.ancestors : [],
    post: json?.post || null,
  };
}

/** One row per action (its txid, `id`), as the bell shows them (K 5372bdbf `oneRowPerAction`). A K reply signs
 *  the parent's author as a mention, so the indexer lists it twice, as a reply and as a mention: the reply's push
 *  came, then the mention row rang again (owner, 2026-12-09). The row that isn't the mention is kept, in its
 *  first place; order is otherwise unchanged. */
export function oneRowPerAction(rows) {
  const preferred = new Map();
  rows.forEach((row, index) => {
    const id = String(row?.id ?? "");
    if (!preferred.has(id)) { preferred.set(id, index); return; }
    if (rows[preferred.get(id)]?.contentType === "mention" && row?.contentType !== "mention") preferred.set(id, index);
  });
  return rows.filter((row, index) => preferred.get(String(row?.id ?? "")) === index);
}

/** The requester's notification stream — actions on OUR content; ids are the ACTION's txids.
 *  One row per action (`oneRowPerAction`), for the poll and the bell alike. */
export async function fetchKaPostNotifications({ engine, limit = 100, before = null } = {}) {
  const json = await kapostGet("get-notifications", {
    requesterPubkey: requesterPubkeyFor(engine), limit, before,
  }, { savedFor: engine.address });
  return {
    notifications: Array.isArray(json?.notifications) ? oneRowPerAction(json.notifications) : [],
    pagination: json?.savedPage ? null : json?.pagination || null,
    outage: Boolean(json?.savedPage),
  };
}

/** Per-post actor lists (KaChat indexer fork) — works for ANY post. */
export async function fetchPostEngagement({ engine, postId, type = "all", limit = 100, before = null } = {}) {
  const json = await kapostGet("get-post-engagement", {
    postId, type, requesterPubkey: requesterPubkeyFor(engine), limit, before,
  });
  return {
    engagement: Array.isArray(json?.engagement) ? json.engagement : [],
    pagination: json?.pagination || null,
  };
}

/** Who `pubkey` follows (followers=false) or who follows them (followers=true). The list
 *  endpoints wrap items under "posts" (verified live) — tolerate the other plausible keys. */
/// One page of a follow list. The indexer rejects any limit above 100 outright
/// (400 INVALID_LIMIT), so an over-large ask is clamped rather than thrown away: callers treat a
/// failure here as "follows nobody", which is indistinguishable from a real empty list.
export async function fetchFollowList({ engine, pubkey, followers = false, limit = 100, before = null } = {}) {
  const path = followers ? "get-users-followers" : "get-users-following";
  const json = await kapostGet(path, {
    requesterPubkey: requesterPubkeyFor(engine),
    userPubkey: pubkey,
    limit: Math.max(1, Math.min(100, Number(limit) || 100)),
    before,
  });
  return json?.posts || json?.users || json?.following || json?.followers || [];
}

/// One page of a follow list WITH its cursor, for the endless Followers / Following lists
/// (iOS KaPostsFollowListView.loadPage: `fetchFollowList(ofPubkey:followers:limit:before:)`).
export async function fetchFollowListPage({ engine, pubkey, followers = false, limit = 50, before = null } = {}) {
  const path = followers ? "get-users-followers" : "get-users-following";
  const json = await kapostGet(path, {
    requesterPubkey: requesterPubkeyFor(engine),
    userPubkey: pubkey,
    limit: Math.max(1, Math.min(100, Number(limit) || 50)),
    before,
  });
  return {
    users: json?.posts || json?.users || json?.following || json?.followers || [],
    pagination: json?.pagination || null,
  };
}

/// Every page of a follow list, not just the first (iOS KaPostsFollowStore.syncFromChain).
///
/// Asking for the whole list in one request was the bug: `limit: 500` is over the indexer's cap,
/// so the request 400d, the caller's catch swallowed it, and the local follow set stayed empty -
/// which the Following tab renders as "Nothing here yet" even while the server returns posts.
/// Pages of 100 with the server's own cursor, capped well beyond any real follow list.
export async function fetchFollowListAll({ engine, pubkey, followers = false, maxPages = 10 } = {}) {
  const path = followers ? "get-users-followers" : "get-users-following";
  const requesterPubkey = requesterPubkeyFor(engine);
  const rows = [];
  let before = null;
  for (let page = 0; page < maxPages; page += 1) {
    const json = await kapostGet(path, { requesterPubkey, userPubkey: pubkey, limit: 100, before });
    rows.push(...(json?.posts || json?.users || json?.following || json?.followers || []));
    const next = nextPageCursor(json?.pagination);
    if (!next) break;
    before = next;
  }
  return rows;
}

/** Who tipped a post, newest first (`get-post-tippers`, KAPOSTS_INDEXER.md 5.11, iOS a6bd60a
 *  fetchTippers): rows `{ id (the tip's txid), userPublicKey, amountSompi, timestamp }`. */
export async function fetchPostTippers({ postId, limit = 50, before = null } = {}) {
  const json = await kapostGet("get-post-tippers", { postId, limit, before });
  return {
    tippers: Array.isArray(json?.tippers) ? json.tippers : [],
    pagination: json?.pagination || null,
  };
}

export async function fetchKaPostUserDetails({ engine, pubkey } = {}) {
  const json = await kapostGet("get-user-details", {
    user: pubkey, requesterPubkey: requesterPubkeyFor(engine),
  }, { savedFor: engine.address });
  return normalizeKaPostUserDetails(json);
}

/** The largest follower / following count believed (iOS KaPostsAPIClient.maxCount). */
export const KAPOST_MAX_COUNT = 1_000_000_000;

/** A count from the indexer as a whole number in 0...KAPOST_MAX_COUNT; anything else is 0. */
export function clampKaPostCount(value) {
  const n = typeof value === "number" ? value
    : (typeof value === "string" && /^\d{1,12}$/.test(value.trim()) ? Number(value) : NaN);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), KAPOST_MAX_COUNT);
}

/** get-user-details read as iOS fetchUserDetails reads it (KUserDetails): only these four fields,
 *  each with its own type. The indexer's JSON (live, or the saved first page) is untrusted - a
 *  hostile one could send markup in a "count" that the profile header put into the page
 *  (audit 2026-11-25 #7) - so counts become clamped numbers, followedUser a real boolean and the
 *  key a 64/66-hex string or null. Nothing else from the answer is kept. */
export function normalizeKaPostUserDetails(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const key = typeof json.userPublicKey === "string" && /^(?:[0-9a-f]{64}|[0-9a-f]{66})$/i.test(json.userPublicKey)
    ? json.userPublicKey.toLowerCase() : null;
  return {
    userPublicKey: key,
    followersCount: clampKaPostCount(json.followersCount),
    followingCount: clampKaPostCount(json.followingCount),
    followedUser: json.followedUser === true,
  };
}

// ---------------------------------------------------------------------------
// On-chain writes (txid = content id). All are 0.2 KAS self-sends carrying the payload,
// exactly like Kasia chat messages — only the network fee is actually spent.
// ---------------------------------------------------------------------------

const KAPOST_ACTION_AMOUNT_KAS = "0.2";

function signKaPostString(engine, message) {
  // The hex form of the key can never go stale or fail the SDK's class check; the object is the
  // fallback for a session that has no hex (see engine.privateKey's rebuild rule).
  const signature = engine.kaspa.signMessage({ message, privateKey: engine.privateKeyHex || engine.privateKey });
  return String(signature).toLowerCase();
}

// The most payload one standard transaction carries with room for its inputs and outputs: compute
// mass is about a gram per byte, and the standard limit is 100,000 grams.
export const KAPOST_MAX_PAYLOAD_BYTES = 90_000;
export const KAPOST_TOO_LONG = "KAPOST_TOO_LONG";
/** Checked before any fee or submit (KaPost 369794e payloadFitsOneTransaction): a payload too big
 *  for one transaction is refused with an answer that isn't retried - sending it again can't help. */
export function checkKaPostPayloadFits(payloadBytes) {
  if (payloadBytes <= KAPOST_MAX_PAYLOAD_BYTES) return;
  const error = new Error("This post is too long for one transaction. Shorten it and try again.");
  error.code = KAPOST_TOO_LONG;
  throw error;
}

/** Every KaPost action belongs to the account that signed it (KaPost iOS f954738 expectedOwner):
 *  one that changed before it went out is refused, so account A's signed action never goes out from
 *  account B and ties the two together on chain. */
export const KAPOST_ACCOUNT_CHANGED = "KAPOST_ACCOUNT_CHANGED";
export function kapostAccountChangedError() {
  const error = new Error("The account changed before this went out. Nothing was sent.");
  error.code = KAPOST_ACCOUNT_CHANGED;
  return error;
}

async function submitKaPostPayload(engine, protocolString) {
  if (!engine?.kaspa || !engine?.privateKey || !engine?.address) {
    throw new Error("Load WASM and generate/import a wallet first.");
  }
  checkKaPostPayloadFits(new TextEncoder().encode(protocolString).length);
  // The account the payload was just signed by, and its key, taken before anything waits.
  const owner = engine.address;
  const privateKey = engine.privateKey;
  await engine.connect();
  if (engine.address !== owner) throw kapostAccountChangedError();
  const sendResult = await sendPayloadTransaction({
    kaspa: engine.kaspa,
    rpc: engine.rpc,
    withRpc: engine.withRpc.bind(engine),
    privateKey,
    sourceAddress: owner,
    destinationAddress: owner, // SELF-SEND — the indexer ingests the payload
    amountKas: KAPOST_ACTION_AMOUNT_KAS,
    feeKas: "0",
    payload: new TextEncoder().encode(protocolString),
    log: engine.log,
  });
  const txid = sendResult.txids?.[0] || "";
  if (!txid) throw new Error("The post's transaction returned no id.");
  if (kapostActionShowsOnProfile(protocolString)) ownKaPostActivity = { address: owner, at: Date.now() };
  engine.log?.(`KaPost action on-chain: ${protocolString.slice(0, 12)}… tx ${txid.slice(0, 12)}…`);
  return txid;
}

/** Whether a KaPost action changes what your own profile shows: a post, reply, quote, unquote,
 *  edit, delete or poll (not a like, follow or vote). iOS 33095ac submitPayloadTx. */
export function kapostActionShowsOnProfile(protocolString) {
  const action = String(protocolString || "").split(":")[2] || "";
  return ["post", "reply", "quote", "unquote", "edit", "delete", "poll"].includes(action);
}

// When this run last put such an action on chain, and for which address: a profile page loaded
// before it is out of date (iOS 33095ac KaPostsAPIClient.ownActivityAt).
let ownKaPostActivity = null;
/** When `address` last posted, replied, quoted, edited or deleted from here (ms), or 0. */
export function lastOwnKaPostActivityAt(address) {
  return ownKaPostActivity && ownKaPostActivity.address === address ? ownKaPostActivity.at : 0;
}

/**
 * A KaPosts tip's payload (KAPOSTS_INDEXER.md 5.11, iOS a6bd60a sendPaymentInternal(tip:)): the
 * same sealed payment record a chat payment carries (memo and amount, sealed to the author's chat
 * key), inside a payload signed by the tipper that names the post:
 *   kchat:1:tip:<pubkey>:<signature>:<post_id>:<author_pubkey>:<sealed_hex>
 * Not sent here: the caller pays it from the chatting address to `receiver` (the author's chatting
 * address), like a chat payment. Returns { payloadBytes (UTF-8 of the text), payloadText, sealedHex }.
 */
export async function buildKaPostTipPayload({ engine, receiver, note = "", amountSompi, postId, authorPubkey }) {
  if (!/^[0-9a-f]{64}$/i.test(String(postId || ""))) throw new Error("This post isn't on the network yet.");
  if (!/^0[23][0-9a-f]{64}$/i.test(String(authorPubkey || ""))) throw new Error("This post has no author key.");
  const owner = engine.address;
  const { sealedHex } = await engine.sealPaymentRecord({ receiver, note, amountSompi });
  // Sealed for one account, signed by another: refused (KaPost iOS f954738).
  if (engine.address !== owner) throw kapostAccountChangedError();
  return kaPostTipPayloadFor({
    pubkey: requesterPubkeyFor(engine),
    sign: (message) => signKaPostString(engine, message),
    postId: String(postId).toLowerCase(),
    authorPubkey: String(authorPubkey).toLowerCase(),
    sealedHex,
  });
}

/** The signing and assembly half of buildKaPostTipPayload, with the seal already made. */
export function kaPostTipPayloadFor({ pubkey, sign, postId, authorPubkey, sealedHex }) {
  const signature = sign(KAPOSTS_PROTOCOL.tipSigningString(postId, authorPubkey, sealedHex));
  const payloadText = KAPOSTS_PROTOCOL.tipPayload(pubkey, signature, postId, authorPubkey, sealedHex);
  return { payloadBytes: new TextEncoder().encode(payloadText), payloadText, sealedHex };
}

/**
 * Publishes a post. The exclusivity marker is prepended INSIDE the message. Returns txid = post id.
 * `mentionedPubkeys` (compressed hex) are written to the payload's mentioned_pubkeys array; the
 * indexer turns each into a `contentType: "mention"` notification for that user (client-resolved
 * mentions — the server does not parse @text). Deduped; the author's own pubkey is dropped.
 */
export async function submitKaPost({ engine, text, mentionedPubkeys = [], postsOn = true }) {
  // Posts off: nothing posts, whatever opened the composer (K 46bde0ad, audit 2026-12-01-2 L13).
  refuseWhenPostsOff(postsOn);
  const b64 = utf8ToBase64(KACHAT_MARKER + String(text || ""));
  const me = requesterPubkeyFor(engine);
  // once per x-only key, never yourself under either prefix (K 1c54aa68, audit 2026-12-10-5: 02 and 03 of one key were two)
  const mentions = cleanMentions(engine, mentionedPubkeys);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.postSigningString(b64, mentions));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.postPayload(me, signature, b64, mentions));
}

/**
 * Replies to a post (its K txid). mentioned_pubkeys carries the parent author (the spec's
 * reply-notification hook) PLUS any @mentions the comment text resolved to — same dedupe/
 * validate/self-drop rules as submitKaPost, so @someone works in comments exactly like in
 * top-level posts.
 */
export async function submitKaPostReply({ engine, text, postId, parentAuthorPubkey = null, mentionedPubkeys = [] }) {
  // The parent is named by its txid. Without one the payload carries an empty post id: the fee is
  // paid and the reply belongs to nothing - refused before anything is signed or sent.
  if (!/^[0-9a-f]{64}$/i.test(String(postId || ""))) throw new Error("The post you're replying to isn't on the network yet.");
  const b64 = utf8ToBase64(KACHAT_MARKER + String(text || ""));
  const me = requesterPubkeyFor(engine);
  // once per x-only key, never yourself under either prefix (K 1c54aa68, audit 2026-12-10-5)
  const mentions = cleanMentions(engine, [parentAuthorPubkey, ...(Array.isArray(mentionedPubkeys) ? mentionedPubkeys : [])]);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.replySigningString(postId, b64, mentions));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.replyPayload(me, signature, postId, b64, mentions));
}

/** The mentions a post carries: real 02/03 keys, in the order written, once each and never yourself
 *  - both compared on the x-only key (KaPost 369794e), since 02 and 03 forms of one key are one
 *  person and the indexer matches on x-only. */
function cleanMentions(engine, mentionedPubkeys) {
  const meXOnly = String(requesterPubkeyFor(engine) || "").toLowerCase().slice(2);
  const seen = new Set();
  const clean = [];
  for (const raw of Array.isArray(mentionedPubkeys) ? mentionedPubkeys : []) {
    const p = String(raw || "").toLowerCase();
    if (!/^0[23][0-9a-f]{64}$/.test(p)) continue;
    const xOnly = p.slice(2);
    if (xOnly === meXOnly || seen.has(xOnly)) continue;
    seen.add(xOnly);
    clean.push(p);
  }
  return JSON.stringify(clean);
}

/** A poll: the question is the post text; 2-4 options of up to 40 Unicode scalars each
 *  (pollOptionLength); closes at
 *  `closesAtMs` (at most seven days out). Returns txid = poll id. */
export async function submitKaPoll({ engine, question, options, closesAtMs, mentionedPubkeys = [], postsOn = true }) {
  // Posts off: nothing posts (K 46bde0ad, audit 2026-12-01-2 L13).
  refuseWhenPostsOff(postsOn);
  const b64 = utf8ToBase64(KACHAT_MARKER + String(question || ""));
  const csv = pollOptionsCsv(options);
  const me = requesterPubkeyFor(engine);
  const mentions = cleanMentions(engine, mentionedPubkeys);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.pollSigningString(b64, csv, closesAtMs, mentions));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.pollPayload(me, signature, b64, csv, closesAtMs, mentions));
}

/** One vote per pubkey; a later vote replaces the earlier one. */
export async function submitKaPollVote({ engine, pollId, optionIndex }) {
  const me = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.pollVoteSigningString(pollId, optionIndex));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.pollVotePayload(me, signature, pollId, optionIndex));
}

/** One poll's numbers without reloading the feed: { id, options (b64), counts, total, closesAt, myVote }. */
export async function fetchPoll({ engine, postId } = {}) {
  return kapostGet("get-poll", { postId, requesterPubkey: requesterPubkeyFor(engine) });
}

// ---------------------------------------------------------------------------
// Scheduled posts (§5.10): built and signed now, submitted by the indexer at the chosen time -
// or by this device, if the indexer could not be reached, the next time the app runs after it.
// The server never signs anything; it only forwards bytes it was given.
// ---------------------------------------------------------------------------

async function kapostPostJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`${kapostBaseUrl()}/${path}`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    noteKaPostIndexerClock(response);
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!response.ok) {
      const detail = json?.error ? `: ${json.error}` : "";
      const error = new Error(`Posts indexer request failed (${response.status})${detail}.`);
      // the indexer answered (not a network failure): what it said is its verdict
      error.indexerAnswered = true;
      error.status = response.status;
      // its own code for what went wrong ({code, error}): NOT_FOUND is the only "it isn't there"
      error.apiCode = typeof json?.code === "string" ? json.code : null;
      throw error;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

const hexOf = (value) => {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array || Array.isArray(value)) return Array.from(value, (b) => Number(b).toString(16).padStart(2, "0")).join("");
  return String(value);
};
const num = (value) => (typeof value === "bigint" ? Number(value) : Number(value || 0));

/** The SDK's serializeToObject() flattens each input to { transactionId, index, ... } while
 *  ITransaction nests them under previousOutpoint. Read either shape. */
const outpointOf = (input) => input?.previousOutpoint ?? { transactionId: input?.transactionId, index: input?.index };

/** The signed transaction in the shape the Kaspa REST API's POST /transactions accepts. */
export function scheduledTransactionRestJson(serialized) {
  const tx = serialized?.transaction || serialized || {};
  return {
    transaction: {
      version: num(tx.version),
      inputs: (tx.inputs || []).map((input) => ({
        previousOutpoint: { transactionId: String(outpointOf(input)?.transactionId || ""), index: num(outpointOf(input)?.index) },
        signatureScript: hexOf(input.signatureScript),
        sequence: num(input.sequence),
        sigOpCount: num(input.sigOpCount),
      })),
      outputs: (tx.outputs || []).map((output) => ({
        amount: num(output.value ?? output.amount),
        scriptPublicKey: { version: num(output.scriptPublicKey?.version), scriptPublicKey: hexOf(output.scriptPublicKey?.script ?? output.scriptPublicKey?.scriptPublicKey) },
      })),
      lockTime: num(tx.lockTime),
      subnetworkId: hexOf(tx.subnetworkId),
      payload: hexOf(tx.payload),
    },
  };
}

/** Builds and signs the post transaction now, spending the smallest confirmed coin that can
 *  carry it (else the coins together). Nothing is submitted. Returns
 *  { txId, payload, spentOutpoints, serialized, safeJson, restJson }. */
export async function buildScheduledPost(args) {
  // Posts off: nothing is scheduled (K 46bde0ad, audit 2026-12-01-2 L13). `postsOn` may be a getter,
  // read again once the send queue lets the build start.
  const postsOn = () => (typeof args?.postsOn === "function" ? args.postsOn() !== false : args?.postsOn !== false);
  refuseWhenPostsOff(postsOn());
  const address = args?.engine?.address;
  if (!address) throw new Error("Load WASM and generate/import a wallet first.");
  // An edit (K 5d9bb760) spends exactly the original's coins: never a split, nothing else.
  if (Array.isArray(args?.reusing)) return enqueueSend(address, () => buildScheduledPostNow({ ...args, noSplit: true }));
  // In the send queue, so a chat message going out at the same moment cannot pick this coin.
  try {
    return await enqueueSend(address, () => buildScheduledPostNow(args));
  } catch (error) {
    if (error?.code !== SCHEDULE_SPLIT_NEEDED) throw error;
  }
  // The post would hold every coin this account has until its time (KaPost 369794e): a 1 KAS coin
  // is set aside first - a send to this same address - and the post is built on that, so the rest
  // stays free for chats and payments meanwhile.
  const sent = await args.engine.send(address, "1", "0", { exactAmount: true, ownerAddress: address });
  const splitTxId = String(sent?.txids?.[0] || "").toLowerCase();
  if (!splitTxId) throw new Error("Couldn't set aside a coin for the scheduled post. Try again in a moment.");
  const deadline = Date.now() + SCHEDULE_SPLIT_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    let entries = [];
    try {
      entries = (await args.engine.withRpc(async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses([address])), { retries: 0, label: "Scheduled post split check" }))?.entries || [];
    } catch { continue; }
    const landed = sanitizeUtxoEntries(entries).some((e) => String(e?.outpoint?.transactionId || "").toLowerCase() === splitTxId && Number(e.blockDaaScore ?? 0) > 0);
    if (landed) return enqueueSend(address, () => buildScheduledPostNow({ ...args, noSplit: true }));
  }
  throw new Error("The coin set aside for the scheduled post hasn't confirmed yet. Try again in a moment.");
}
export const SCHEDULE_SPLIT_NEEDED = "SCHEDULE_SPLIT_NEEDED";
const SCHEDULE_SPLIT_WAIT_MS = 60_000;
const SCHEDULE_SPLIT_ABOVE_SOMPI = 200_000_000n; // 2 KAS
/** `reusing` (an edit of a scheduled post, K 5d9bb760) is the original's coins as "txid:index": the
 *  new version spends exactly those, so at most one of the two can ever go out. `avoidingIds` is the
 *  id of every version so far (scheduledEntryAllIds), none of which the new one may have. */
async function buildScheduledPostNow({ engine, text, mentionedPubkeys = [], reservedOutpoints = [], noSplit = false, reusing = null, avoidingIds = [], postsOn = true, isOnChain = undefined }) {
  if (!engine?.kaspa || !engine?.privateKey || !engine?.address) throw new Error("Load WASM and generate/import a wallet first.");
  // The queue may have waited behind other sends: Posts may have gone off meanwhile (L13).
  refuseWhenPostsOff(typeof postsOn === "function" ? postsOn() !== false : postsOn);
  const b64 = utf8ToBase64(KACHAT_MARKER + String(text || ""));
  const me = requesterPubkeyFor(engine);
  const mentions = cleanMentions(engine, mentionedPubkeys);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.postSigningString(b64, mentions));
  const payloadString = KAPOSTS_PROTOCOL.postPayload(me, signature, b64, mentions);
  const payload = new TextEncoder().encode(payloadString);
  await engine.connect();
  const kaspa = engine.kaspa;
  const { entries } = await engine.withRpc(async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses([engine.address])), { retries: 1, label: "Scheduled post UTXO fetch" });
  if (Array.isArray(reusing)) {
    // An edit: exactly the original's coins, still reserved for it, so no reservation filter. A
    // missing coin means it went out only when a version of the post is in a mempool or on chain;
    // an unconfirmed split coin or a lagging node leaves one out too, and that's "try again", not
    // "already gone" (K 46bde0ad buildScheduledTransaction, audit 2026-12-01-2 L16).
    const ordered = scheduledEditCoins(reusing, sanitizeUtxoEntries(entries));
    if (!ordered) {
      const wentOut = await scheduledVersionWentOut({ engine, ids: avoidingIds, ...(isOnChain ? { isOnChain } : {}) });
      const error = new Error(wentOut ? KAPOSTS_SCHEDULED_EDIT_GONE_OUT : KAPOSTS_SCHEDULED_COINS_UNAVAILABLE);
      error.code = wentOut ? KAPOSTS_SCHEDULED_ALREADY_SENT : KAPOSTS_SCHEDULED_COINS_UNAVAILABLE_CODE;
      throw error;
    }
    // Every coin goes in, so this can't stop early the way a fresh post does: past the input cap or
    // the network's standard mass the node would refuse it, after the original's coins were already
    // promised to the edit (K 5d9bb760 buildPayloadSelfSendTxSpendingAll, audit 2026-12-01 M5).
    if (ordered.length > 80) throw new Error(KAPOSTS_SCHEDULED_TOO_LONG_FOR_COINS);
    const total = totalUtxoSompi(ordered);
    const draft = kaspa.createTransaction(ordered, [{ address: engine.address, amount: total - (total / 20n) }], 0n, payload);
    const rawFee = kaspa.calculateTransactionFee(NETWORK_ID, draft, 1);
    if (rawFee == null) throw new Error(KAPOSTS_SCHEDULED_TOO_LONG_FOR_COINS);
    const fee = BigInt(rawFee);
    // Signatures are deterministic (and a txid leaves the signature out), so the same text on the
    // same coins builds an earlier version's id again, and the indexer answers "scheduled" for an id
    // it already holds as cancelled: the post would never go out (audit 2026-12-01 H1). 1, 2, 3...
    // sompi more fee until the id is one no version had.
    return pickUnusedScheduledVersion({
      avoidingIds,
      build: (extraFeeSompi) => {
        const amount = total - fee - BigInt(extraFeeSompi);
        if (amount <= 0n || amount < 20_000_000n) throw new Error("Insufficient funds after fee");
        return signScheduledPost(engine, kaspa.createTransaction(ordered, [{ address: engine.address, amount }], 0n, payload), payloadString);
      },
    });
  }
  // A getter is read here, inside the send queue, so a post scheduled a moment earlier has
  // already reserved its coin.
  const reservedList = typeof reservedOutpoints === "function" ? reservedOutpoints() : reservedOutpoints;
  const reserved = new Set((reservedList || []).map(String));
  // Node-supplied amounts are checked before any sort or sum (iOS IOS-020). Coins a send just
  // spent are left out too: the node lists them until that spend is in a block, and a post signed
  // on one would be refused as a double spend when its time comes (iOS 3942a5b7).
  const usable = excludeCovenantUtxos(excludeJustSpentUtxos(sanitizeUtxoEntries(entries)))
    .filter((e) => !reserved.has(`${e?.outpoint?.transactionId}:${e?.outpoint?.index}`))
    .filter((e) => Number(e.blockDaaScore ?? 1) > 0 && !e.isCoinbase)
    .sort((a, b) => (utxoAmountSompi(a) > utxoAmountSompi(b) ? 1 : -1));
  if (!usable.length) throw new Error("No spendable coins for a scheduled post.");
  const build = (inputs) => {
    const total = totalUtxoSompi(inputs);
    const draft = kaspa.createTransaction(inputs, [{ address: engine.address, amount: total - (total / 20n) }], 0n, payload);
    const fee = BigInt(kaspa.calculateTransactionFee(NETWORK_ID, draft, 1) ?? 0n);
    const amount = total - fee;
    if (amount <= 0n || amount < 20_000_000n) return null; // the self-send output must clear dust
    return kaspa.createTransaction(inputs, [{ address: engine.address, amount }], 0n, payload);
  };
  let tx = null;
  let inputCount = 1;
  for (const candidate of usable) { tx = build([candidate]); if (tx) break; }
  if (!tx) { inputCount = Math.min(80, usable.length); tx = build(usable.slice(0, 80)); }
  if (!tx) throw new Error("Balance too low to schedule a post after network fees.");
  // every confirmed coin (or the only one) would wait with the post: set 1 KAS aside first
  if (!noSplit && inputCount === usable.length && totalUtxoSompi(usable) > SCHEDULE_SPLIT_ABOVE_SOMPI) {
    const error = new Error("Setting aside a coin for the scheduled post.");
    error.code = SCHEDULE_SPLIT_NEEDED;
    throw error;
  }
  return signScheduledPost(engine, tx, payloadString);
}

/** Signs a built scheduled post: { txId, payload, spentOutpoints, serialized, safeJson, restJson }. */
function signScheduledPost(engine, tx, payloadString) {
  const keyHex = engine.privateKeyHex || engine.privateKey;
  const signed = engine.kaspa.signTransaction(tx, [keyHex], true);
  const serialized = typeof signed.serializeToObject === "function" ? signed.serializeToObject() : signed;
  const txId = String(signed.id || serialized.id || "");
  if (!txId) throw new Error("Could not compute the scheduled post's transaction id.");
  const spentOutpoints = (serialized.inputs || []).map((i) => `${outpointOf(i)?.transactionId}:${num(outpointOf(i)?.index)}`);
  if (spentOutpoints.some((o) => o.startsWith("undefined:"))) throw new Error("Could not read the scheduled post's inputs.");
  const plain = JSON.parse(JSON.stringify(serialized, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
  // The safe JSON form round-trips through Transaction.deserializeFromSafeJSON for the local
  // fallback submit; the plain object is kept for display and older entries.
  let safeJson = null;
  try { safeJson = typeof signed.serializeToSafeJSON === "function" ? signed.serializeToSafeJSON() : null; } catch { safeJson = null; }
  return { txId, payload: payloadString, spentOutpoints, serialized: plain, safeJson, restJson: scheduledTransactionRestJson(serialized) };
}

/** The original's coins for an edit, in the original's order, out of the node's list; null when any
 *  is missing (the original has been spent: it went out). Pure (K 5d9bb760). */
export function scheduledEditCoins(reusing, utxoEntries) {
  const wanted = (reusing || []).map(String);
  if (!wanted.length) return null;
  const byKey = new Map((utxoEntries || []).map((e) => [`${e?.outpoint?.transactionId}:${e?.outpoint?.index}`, e]));
  const ordered = wanted.map((key) => byKey.get(key));
  return ordered.every(Boolean) && new Set(wanted).size === wanted.length ? ordered : null;
}

/** The first version `build(extraFeeSompi)` makes, for 0, 1, 2... sompi more fee, whose txId none of
 *  `avoidingIds` has: each fee gives another id, so at most avoidingIds.size + 1 builds (K 5d9bb760,
 *  audit 2026-12-01 H1). */
export function pickUnusedScheduledVersion({ build, avoidingIds = [] }) {
  const avoid = new Set([...(avoidingIds || [])].map((id) => String(id).toLowerCase()));
  for (let extra = 0; extra <= avoid.size; extra += 1) {
    const built = build(extra);
    if (!avoid.has(String(built?.txId || "").toLowerCase())) return built;
  }
  // Not reached: count + 1 different fees give count + 1 different ids.
  throw new Error("Could not compute the scheduled post's transaction id.");
}

/** Posts is turned off: nothing is scheduled with the indexer, and its list isn't asked for; owed
 *  cancels are the only scheduled-post calls made then (K 5d9bb760, audit 2026-12-01 L13). */
function refuseWhenPostsOff(postsOn) {
  if (postsOn === false) {
    const error = new Error(KAPOSTS_POSTS_OFF);
    error.code = KAPOSTS_POSTS_OFF_CODE;
    throw error;
  }
}

export async function scheduleOnServer({ engine, txId, notBeforeMs, restJson, postsOn = true }) {
  refuseWhenPostsOff(postsOn);
  const me = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.scheduleSigningString(txId, notBeforeMs));
  return kapostPostJson("schedule-post", { pubkey: me, txId, notBefore: notBeforeMs, signature, transaction: restJson });
}

export async function cancelScheduledOnServer({ engine, txId }) {
  const me = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.cancelScheduleSigningString(txId));
  return kapostPostJson("cancel-scheduled-post", { pubkey: me, txId, signature });
}

export async function fetchScheduledPosts({ engine, postsOn = true } = {}) {
  refuseWhenPostsOff(postsOn);
  const json = await kapostGet("scheduled-posts", { pubkey: requesterPubkeyFor(engine) });
  return Array.isArray(json?.posts) ? json.posts : [];
}

/** The local fallback: this device submits the signed transaction itself. */
export async function submitScheduledLocally({ engine, serialized, safeJson = null }) {
  // No connection means no node has seen it, whatever the error's words (iOS ee5ec98).
  try { await engine.connect(); }
  catch (error) { if (error && typeof error === "object") error.notSubmitted = true; throw error; }
  const Tx = engine.kaspa?.Transaction;
  let transaction = null;
  if (safeJson && typeof Tx?.deserializeFromSafeJSON === "function") {
    try { transaction = Tx.deserializeFromSafeJSON(safeJson); } catch { transaction = null; }
  }
  if (!transaction && serialized && typeof Tx?.deserializeFromObject === "function") {
    try { transaction = Tx.deserializeFromObject(serialized); } catch { transaction = null; }
  }
  if (!transaction) throw new Error("This scheduled post cannot be rebuilt on this device. Cancel it and schedule again.");
  // The server may already have sent it: a transaction the network has counts as sent (IOS-014).
  let localId = null;
  try { localId = String(transaction.id || serialized?.id || "") || null; } catch { localId = serialized?.id || null; }
  return submitConfirmingAcceptance({
    withRpc: engine.withRpc.bind(engine),
    submit: (rpc, { allowOrphan = false } = {}) => rpc.submitTransaction({ transaction, allowOrphan }),
    txid: localId,
    // the coins it spends stay out of the next send until it is in a block (iOS 3942a5b7)
    spends: (serialized?.inputs || []).map((i) => `${outpointOf(i)?.transactionId}:${num(outpointOf(i)?.index)}`),
    label: "Scheduled post submit",
    log: typeof engine.log === "function" ? engine.log : () => {},
    // a post moves no money: only money sends remember their coins after an unknown outcome, so a
    // post's lost answer doesn't steer the next payment (K 46bde0ad, audit 2026-12-01-2 L3)
    marksUnknownOutcome: false,
  });
}

// ---------------------------------------------------------------------------
// Chain reader (iOS KaPostChainReader): a post the indexer has not indexed yet - published seconds
// ago, or older than its window - is still on chain. Reads the transaction's payload straight
// from the Kaspa REST API and parses it, so a shared link or a notification opens either way.
// ---------------------------------------------------------------------------

/** Reads the legacy `k:1:` root as well as today's `kchat:1:`, so a pre-migration post opened by
 *  txId still reads. (The indexer indexes `kchat:1:` only - KAPOSTS_INDEXER.md "Root migration".)
 *  Returns { action, authorPubkey, message, referencedId } or null for a non-post payload. */
export function parseChainPayload(payload) {
  const text = String(payload || "");
  const root = ["kchat:1:", "k:1:"].find((r) => text.startsWith(r));
  if (!root) return null;
  // Base64 has no ":" and neither do pubkeys, signatures or ids, so the fields split cleanly.
  const fields = text.slice(root.length).split(":");
  if (fields.length < 4) return null;
  const action = fields[0];
  const pubkey = fields[1];
  const messageIndex = action === "post" || action === "poll" ? 3 : action === "reply" || action === "quote" ? 4 : -1;
  if (messageIndex < 0 || fields.length <= messageIndex) return null;
  const decoded = base64ToUtf8(fields[messageIndex]);
  if (decoded === null || decoded === undefined) return null;
  // only a KaChat post (KaPost 369794e): one without the marker came from another K client
  if (!isKaChatContent(decoded)) return null;
  return {
    action,
    authorPubkey: pubkey,
    message: stripKaChatMarker(decoded).trim(),
    referencedId: action === "post" || action === "poll" ? null : (fields[3] || null),
  };
}

const hexToUtf8 = (hex) => {
  const clean = String(hex || "");
  if (!clean || clean.length % 2) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
};

/** Null when the REST API has no such transaction, when it carries no payload, or when the
 *  payload is not a KaPosts message. Returns { txId, action, authorPubkey, message, referencedId, blockTimeMillis }. */
export async function fetchChainPost(txId) {
  const id = String(txId || "").trim();
  if (!id) return null;
  const base = String(getEndpoint("kaspaApi") || "").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`${base}/transactions/${encodeURIComponent(id)}?inputs=false&outputs=false&resolve_previous_outpoints=no`, { headers: { Accept: "application/json" }, signal: controller.signal });
    if (!response.ok) return null;
    const tx = await response.json();
    const payload = hexToUtf8(tx?.payload);
    const parsed = payload ? parseChainPayload(payload) : null;
    if (!parsed) return null;
    // A payload can name anyone as its author, so its Schnorr signature is checked whether or not the
    // indexer is up (KaPost 369794e: it was only checked during an outage).
    if (!chainPayloadIsSigned(payload)) return null;
    return { txId: id, ...parsed, blockTimeMillis: Number(tx?.block_time) || null };
  } catch { return null; }
  finally { clearTimeout(timer); }
}

/** vote ∈ upvote | downvote | unvote (unvote = the fork's removal counter-action). */
export async function submitKaPostVote({ engine, postId, vote, authorPubkey }) {
  const pubkey = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.voteSigningString(postId, vote, authorPubkey));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.votePayload(pubkey, signature, postId, vote, authorPubkey));
}

export async function submitKaPostFollow({ engine, follow, followedPubkey }) {
  const action = follow ? "follow" : "unfollow";
  const pubkey = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.followSigningString(action, followedPubkey));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.followPayload(pubkey, signature, action, followedPubkey));
}

/** K's repost mechanism IS the quote action: empty text = plain repost (marker-only message). */
export async function submitKaPostQuote({ engine, text = "", contentId, quotedAuthorPubkey }) {
  const b64 = utf8ToBase64(KACHAT_MARKER + String(text || ""));
  const pubkey = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.quoteSigningString(contentId, b64, quotedAuthorPubkey));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.quotePayload(pubkey, signature, contentId, b64, quotedAuthorPubkey));
}

/** Edits one of our own posts/replies/quotes (KAPOSTS_INDEXER.md §5.7). */
export async function submitKaPostEdit({ engine, postId, text, mentionedPubkeys = [] }) {
  const b64 = utf8ToBase64(KACHAT_MARKER + String(text || ""));
  const me = requesterPubkeyFor(engine);
  // once per x-only key, never yourself under either prefix (K 1c54aa68, audit 2026-12-10-5: 02 and 03 of one key were two)
  const mentions = cleanMentions(engine, mentionedPubkeys);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.editSigningString(postId, b64, mentions));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.editPayload(me, signature, postId, b64, mentions));
}

/** Deletes one of our own posts/replies/quotes (§5.8): the indexer stops serving it. */
export async function submitKaPostDelete({ engine, postId }) {
  const pubkey = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.deleteSigningString(postId));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.deletePayload(pubkey, signature, postId));
}

/** Removal counter-action: withdraws our quote/repost of `contentId`. */
export async function submitKaPostUnquote({ engine, contentId }) {
  const pubkey = requesterPubkeyFor(engine);
  const signature = signKaPostString(engine, KAPOSTS_PROTOCOL.unquoteSigningString(contentId));
  return submitKaPostPayload(engine, KAPOSTS_PROTOCOL.unquotePayload(pubkey, signature, contentId));
}

// ---------------------------------------------------------------------------
// The audit round of iOS ee5ec98, as plain logic so tools/test-kaposts-audit-remaining.mjs can
// run what ships: ui/kaposts.js and ui/broadcasts.js need a DOM and call these.
// ---------------------------------------------------------------------------

/** How long past its time a post is left to the indexer (it ticks once a minute, §5.10) before this
 *  browser sends it (iOS ee5ec98 KaPostsScheduledStore.indexerGrace). */
export const KAPOSTS_SCHEDULE_INDEXER_GRACE_MS = 150_000;
export const KAPOSTS_SCHEDULED_SENDING_SOON = "Sending as soon as the network answers";
export const KAPOSTS_SCHEDULED_ON_ITS_WAY = "This post is on its way right now, so it can't be cancelled.";
export const KAPOSTS_SCHEDULED_CANCEL_GONE_OUT = "This post has already gone out, so it can't be cancelled.";
export const KAPOSTS_SCHEDULED_CANCEL_UNREACHED = "Couldn't reach the server, so this post is still scheduled. Try again in a moment.";

// Editing scheduled posts (K 5d9bb760, owner 2026-12-01): text and time, until 2 minutes before
// they go out - the indexer sends on its next minute tick, so a later edit could lose to the
// original.
export const KAPOSTS_SCHEDULED_EDIT_MARGIN_MS = 120_000;
export const KAPOSTS_SCHEDULED_ALREADY_SENT = "KAPOSTS_SCHEDULED_ALREADY_SENT";
export const KAPOSTS_SCHEDULED_EDIT_GONE_OUT = "This post has already gone out, so it can't be edited.";
export const KAPOSTS_SCHEDULED_EDIT_CHANGED = "This post changed while you were editing it, so your changes weren't saved.";
export const KAPOSTS_SCHEDULED_EDIT_ABOUT_TO_GO = "This post is about to go out, so it can't be edited.";
export const KAPOSTS_SCHEDULED_EDIT_UNCHECKED = "Couldn't check whether this post has gone out, so it wasn't changed. Try again in a moment.";
export const KAPOSTS_SCHEDULED_EDIT_BUSY = "This post is busy right now. Try again in a moment.";
export const KAPOSTS_SCHEDULED_EDIT_SAVING = "This post's changes are being saved. Try again in a moment.";
export const KAPOSTS_SCHEDULED_TOO_LONG_FOR_COINS = "This post is too long for the coins it was scheduled on. Cancel it and schedule it again.";
export const KAPOSTS_SCHEDULED_EDIT_RESCUED = "Couldn't schedule the edited post. It's saved in Drafts.";
export const KAPOSTS_SCHEDULED_EDIT_RESCUED_ELSEWHERE = "The account changed, so the edited post wasn't scheduled. It's saved in that account's Drafts.";
export const KAPOSTS_SCHEDULED_EDIT_FAILED = "Couldn't save the changes";
export const KAPOSTS_SCHEDULED_ACCOUNT_CHANGED = "The account changed, so this wasn't sent.";
export const KAPOSTS_POSTS_OFF = "Posts is turned off.";
/** An edit whose original's coins aren't all listed right now, with no version of the post in a
 *  mempool or on chain: nothing was changed (K 46bde0ad, audit 2026-12-01-2 L16). */
export const KAPOSTS_SCHEDULED_COINS_UNAVAILABLE = "This post's coins aren't available right now, so your changes weren't saved. Try again in a moment.";
export const KAPOSTS_SCHEDULED_COINS_UNAVAILABLE_CODE = "KAPOSTS_SCHEDULED_COINS_UNAVAILABLE";
/** A post the indexer cancelled while this browser still held it as scheduled (K 46bde0ad, audit
 *  2026-12-01-2 M5): another device's cancel or edit, say. */
export const KAPOSTS_SCHEDULED_CANCELLED_ON_SERVER = "This post was cancelled on the server, so it won't go out.";
/** Added to a refused edit's message once its words are kept in Drafts (audit 2026-12-01-2 L12). */
export const KAPOSTS_SCHEDULED_EDIT_KEPT = "Your changes are saved in Drafts.";
export const KAPOSTS_SCHEDULED_EDIT_KEPT_ELSEWHERE = "Your changes are saved in that account's Drafts.";
export const KAPOSTS_POSTS_OFF_CODE = "KAPOSTS_POSTS_OFF";

/** This version's id and every earlier one's (K 5d9bb760 KaPostScheduledEntry.allIds). */
export function scheduledEntryAllIds(entry) {
  return new Set([entry?.id, ...(Array.isArray(entry?.previousIds) ? entry.previousIds : [])].filter(Boolean).map(String));
}

/** The previous ids the next version of `original` carries: every earlier one, oldest first, then
 *  the original's own (K 5d9bb760 saveScheduledEdit). */
export function scheduledEditPreviousIds(original) {
  return [...(Array.isArray(original?.previousIds) ? original.previousIds : []), original?.id].filter(Boolean).map(String);
}

/** Whether a row can still be edited: scheduled, more than 2 minutes out, and not being saved now.
 *  `now` is the list's minute tick, so the pencil goes at the cutoff (audit 2026-12-01 M5). */
export function canEditScheduledEntry(entry, { editing = null, now = Date.now(), awareNow = kaPostIndexerAwareNow } = {}) {
  // On the indexer's clock when it runs ahead of this computer's (K 46bde0ad, audit 2026-12-01-2 L15).
  return Boolean(entry) && entry.status === "scheduled"
    && Number(entry.notBefore) - awareNow(now) > KAPOSTS_SCHEDULED_EDIT_MARGIN_MS
    && !editing?.has?.(entry.id);
}

/** Whether a coin `entry` spends is gone from `utxoEntries` (the address's list): it went out. */
export function scheduledCoinsGone(entry, utxoEntries) {
  const unspent = new Set((utxoEntries || []).map((e) => `${e?.outpoint?.transactionId}:${e?.outpoint?.index}`));
  return !(entry?.spentOutpoints || []).every((key) => unspent.has(String(key)));
}

/** Whether a version of a scheduled post (any of `ids`: they spend the same coins) is in a node's
 *  mempool or on chain (K 46bde0ad). Mempool first for every id, then the chain. `isOnChain(id)` is
 *  replaceable for tests; a lookup that fails counts as not found. */
export async function scheduledVersionWentOut({ engine, ids = [], isOnChain = (id) => fetchChainPost(id) }) {
  const list = [...new Set([...(ids || [])].map(String).filter(Boolean))];
  for (const id of list) {
    try { if (await engine?.getMempoolEntry?.(id)) return true; } catch { /* the next */ }
  }
  for (const id of list) {
    try { if (await isOnChain(id)) return true; } catch { /* the next */ }
  }
  return false;
}

/** Whether `entry`'s transaction (this version or an earlier one: they spend the same coins) has
 *  left: in a node's mempool, or on chain. False only when every coin it spends is still on the
 *  address. Null when that can't be settled: the node couldn't be asked, or a coin is missing but no
 *  version is found in the mempool or on chain. A coin missing from one read alone (a lagging node)
 *  used to count as gone out, so the edit was refused, the post marked submitted, and it never
 *  posted (K 46bde0ad hasGoneOut, audit 2026-12-01-3 P4). */
export async function scheduledPostHasGoneOut({ engine, entry, address, isOnChain = undefined }) {
  const ids = [...scheduledEntryAllIds(entry)];
  for (const id of ids) {
    try { if (await engine?.getMempoolEntry?.(id)) return true; } catch { /* asked below */ }
  }
  let entries;
  try {
    const answer = await engine.withRpc(async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses([address])), { retries: 1, label: "Scheduled post edit check" });
    entries = sanitizeUtxoEntries(answer?.entries || []);
  } catch {
    return null;
  }
  if (!scheduledCoinsGone(entry, entries)) return false;
  // A coin is missing: only a version seen in the mempool or on chain says it went out.
  return (await scheduledVersionWentOut({ engine, ids, ...(isOnChain ? { isOnChain } : {}) })) ? true : null;
}

/** The cancel step of an edit, for an id held busy (K 5d9bb760 cancelForEdit). The original is read
 *  afresh and the margin checked again right before the indexer is asked, since the new version took
 *  a while to build. For an original the indexer held, NOT_FOUND may mean it just sent it: the node
 *  is asked (`hasGoneOut`: true, false or null), and if it has gone out the edit stops there.
 *  Returns { cancelled: entry } (gone from the list) or { refused: message } (left as it was). */
export async function cancelScheduledEntryForEdit({ id, readEntries, inFlight, stillOurs = () => true, now = () => kaPostIndexerAwareNow(), marginMs = KAPOSTS_SCHEDULED_EDIT_MARGIN_MS, pendingCancels = () => [], cancelOnServer, hasGoneOut, markSubmitted = () => {}, remove, rememberCancel = () => {}, isCancelledOnServer = async () => null, rememberLostCancel = () => {}, forgetLostCancel = () => {}, log = () => {} }) {
  if (!stillOurs()) return { refused: KAPOSTS_SCHEDULED_ACCOUNT_CHANGED };
  const current = readEntries().find((entry) => entry.id === id);
  if (!current) return { refused: KAPOSTS_SCHEDULED_EDIT_CHANGED };
  if (current.status !== "scheduled") {
    return { refused: current.status === "submitted" ? KAPOSTS_SCHEDULED_EDIT_GONE_OUT : KAPOSTS_SCHEDULED_EDIT_CHANGED };
  }
  if (Number(current.notBefore) - now() <= marginMs) return { refused: KAPOSTS_SCHEDULED_EDIT_ABOUT_TO_GO };
  // cancelled already, with the indexer still to be told
  if ((pendingCancels() || []).includes(id)) return { refused: KAPOSTS_SCHEDULED_EDIT_CHANGED };
  inFlight.add(id);
  try {
    try {
      await cancelOnServer(current);
    } catch (error) {
      if (error?.apiCode === "NOT_FOUND") {
        if (current.onServer) {
          // The indexer held it and now doesn't: maybe it just sent it.
          let gone = null;
          try { gone = await hasGoneOut(current); } catch { gone = null; }
          if (gone === true) {
            noteSpentOutpoints(current.spentOutpoints);
            if (stillOurs()) markSubmitted(current);
            return { refused: KAPOSTS_SCHEDULED_EDIT_GONE_OUT };
          }
          if (gone !== false) return { refused: KAPOSTS_SCHEDULED_EDIT_UNCHECKED };
        }
      } else {
        log(`Cancelling a scheduled post for an edit failed: ${error?.message || error}`);
        if (current.onServer) {
          // The cancel may have landed with only its answer lost: the indexer is asked once, and
          // the edit carries on when it lists the original cancelled. Otherwise the original stays,
          // remembered, and if the indexer did cancel it the next look at it reschedules it (K
          // 46bde0ad cancelForEdit, audit 2026-12-01-2 M5).
          let cancelled = null;
          try { cancelled = await isCancelledOnServer(current); } catch { cancelled = null; }
          if (cancelled !== true) {
            rememberLostCancel(id);
            return { refused: KAPOSTS_SCHEDULED_CANCEL_UNREACHED };
          }
        } else {
          // Only here, but the indexer may have it anyway (a lost answer): told again later, as a
          // cancel does. The new version spends the same coins, so only one can go out.
          rememberCancel(id);
        }
      }
    }
    forgetLostCancel(id);
    remove(current);
    return { cancelled: current };
  } finally {
    inFlight.delete(id);
  }
}

/** Posts off (K 5d9bb760 purgeForPostsOff, owner 2026-12-01; audit 2026-12-01 L13): every scheduled
 *  post is cancelled and deleted. Each still scheduled becomes an owed cancel and the list empties
 *  at once, so this browser never sends one. Returns { entries: [], pending }. Pure. */
export function purgeScheduledForPostsOff(entries, pending = []) {
  const scheduled = (entries || []).filter((entry) => entry?.status === "scheduled");
  const owed = scheduled.map((entry) => String(entry.id));
  // The words are kept in the account's Drafts (K 46bde0ad, audit 2026-12-01-2 M6, D4: an edit's
  // new version still being scheduled is in the list too).
  const rescued = scheduled.map((entry) => String(entry.text || "")).filter((text) => text.trim());
  return { entries: [], pending: [...new Set([...(pending || []).map(String), ...owed])], rescued };
}

const SCHEDULED_REJECTION_RE = /reject|invalid|already|orphan|missing|spent|insufficient|signature|mass|dust|not found|utxo/i;
const SCHEDULED_NOT_REACHED_RE = /could not connect|couldn't connect|failed to (?:fetch|connect)|no (?:public )?node|unreachable|offline|still connecting|still in connecting/i;

/** Whether a node turned this scheduled post down, which ends it and frees its coins. Anything else
 *  - offline, still connecting, no answer - leaves it scheduled for the next pass, and the same
 *  signed transaction can't pay twice (iOS ee5ec98). There is no typed rejection here, so the words
 *  decide, and a connection error can carry them: "WebSocket is already in CLOSING or CLOSED state". */
export function isScheduledPostRejection(error) {
  if (error?.code === SEND_OUTCOME_UNKNOWN || error?.notSubmitted === true) return false;
  const message = String(error?.message ?? error ?? "");
  if (/cannot be rebuilt/.test(message)) return true;
  if (isRpcConnectionError(error) || SCHEDULED_NOT_REACHED_RE.test(message)) return false;
  return SCHEDULED_REJECTION_RE.test(message);
}

/** Whether any post the indexer holds is past its time, so its outcome is worth asking for. */
export function scheduledPostsAwaitIndexer(entries, now = Date.now(), lostCancels = []) {
  // Also while an edit's cancel got no answer: if the indexer did cancel it, it's rescheduled before
  // its time (K 46bde0ad sendDueLocally, audit 2026-12-01-2 M5).
  const lost = new Set((lostCancels || []).map(String));
  return entries.some((entry) => entry.onServer && entry.status === "scheduled" && (entry.notBefore <= now || lost.has(String(entry.id))));
}

/** Whether the indexer's list (`remote`) has `id` as cancelled: true or false from it (K 46bde0ad
 *  isCancelledOnServer). */
export function scheduledListedCancelled(remote, id) {
  return (remote || []).find((row) => row?.txId === id)?.status === "cancelled";
}

/** Applies the indexer's list. A post past its time that it no longer knows turns local, so the next
 *  pass settles it: on chain, or rejected and its coins freed (iOS ee5ec98 pullServerOutcomes).
 *  Returns whether anything changed. */
export function applyScheduledOutcomes(entries, remote, inFlight = new Set(), now = Date.now(), { lost = [], owed = [], editing = null, toReschedule = null } = {}) {
  const byId = new Map((remote || []).map((row) => [row.txId, row]));
  const lostSet = new Set((lost || []).map(String));
  const owedSet = new Set((owed || []).map(String));
  let changed = false;
  for (const entry of entries) {
    if (!entry.onServer || inFlight.has(entry.id) || editing?.has?.(entry.id)) continue;
    const server = byId.get(entry.id);
    if (!server) {
      if (entry.status === "scheduled" && entry.notBefore <= now) {
        entry.onServer = false;
        changed = true;
      }
      continue;
    }
    const status = ["scheduled", "submitted", "failed", "cancelled"].includes(server.status) ? server.status : entry.status;
    // Cancelled on the indexer while this browser still holds it as scheduled (K 46bde0ad
    // pullServerOutcomes, audit 2026-12-01-2 M5). After a cancel whose answer was lost, the person
    // was told it's still scheduled: it goes to `toReschedule`, to be signed again. Any other
    // (another device's edit, say) is marked, and the row says so. A cancel this browser still owes
    // the indexer is its own.
    if (status === "cancelled" && entry.status === "scheduled" && !owedSet.has(String(entry.id))) {
      if (lostSet.has(String(entry.id))) {
        toReschedule?.push(entry.id);
        continue;
      }
      entry.status = "cancelled";
      entry.error = KAPOSTS_SCHEDULED_CANCELLED_ON_SERVER;
      changed = true;
      continue;
    }
    // Sent by the indexer: the node lists its coins until the spend is in a block, so they stay
    // held from the next builds (KaPost 369794e).
    if (status === "submitted" && entry.status === "scheduled") noteSpentOutpoints(entry.spentOutpoints);
    if (status !== entry.status || (server.error || null) !== (entry.error || null)) {
      entry.status = status;
      entry.error = server.error || null;
      entry.submittedAt = server.submittedAt ? Number(server.submittedAt) : entry.submittedAt;
      changed = true;
    }
  }
  return changed;
}

/** One pass over the scheduled posts: every post whose time has come and that the indexer isn't
 *  going to send goes out from here, and local future ones are offered to the indexer again (iOS
 *  ee5ec98 submitDue). `readEntries` is read afresh each turn, since each turn can wait on the
 *  network; `inFlight` keeps a post from being sent and cancelled at once. Returns whether anything
 *  changed. */
export async function submitDueScheduledPosts({ readEntries, inFlight, editing = null, postsOn = () => true, now = Date.now(), stillOurs = () => true, submit, handToIndexer, isOnChain = null, onChange = () => {}, log = () => {} }) {
  let changed = false;
  for (const id of readEntries().map((entry) => entry.id)) {
    if (!stillOurs()) return changed;
    const entry = readEntries().find((candidate) => candidate.id === id);
    // Nor one whose edit is being saved (K 5d9bb760, audit 2026-12-01 M5).
    if (!entry || entry.status !== "scheduled" || inFlight.has(id) || editing?.has?.(id)) continue;
    // Posts turned off during an earlier turn's wait: nothing more goes out (audit L13).
    if (!postsOn()) return changed;
    // The indexer's to send until it has had its tick. After that an indexer that's down would
    // strand the post, so this browser sends the same signed transaction.
    if (entry.onServer && entry.notBefore + KAPOSTS_SCHEDULE_INDEXER_GRACE_MS > now) continue;
    inFlight.add(id);
    try {
      if (entry.notBefore <= now) {
        try {
          await submit(entry);
          if (!stillOurs()) return changed;
          entry.status = "submitted";
          entry.submittedAt = Date.now();
          // Sent from here: an indexer that comes back late and fails on the same coins mustn't
          // turn this row into "Failed to post".
          entry.onServer = false;
        } catch (error) {
          if (!stillOurs()) return changed;
          const message = error?.message || String(error);
          if (!isScheduledPostRejection(error)) {
            log(`Scheduled post submit deferred: ${message}`);
            continue;
          }
          // Refused because it is already on chain - the indexer sent it after all and its answer
          // never arrived - is a post that went out (KaPost 369794e), not "Failed to post".
          let onChain = false;
          try { onChain = (await isOnChain?.(entry)) ?? (isOnChain ? null : false); } catch { onChain = false; }
          if (!stillOurs()) return changed;
          // Just sent, it's in a mempool or a coin of its is gone before the chain can show it, and it was marked Failed: not known
          // yet, so it's looked at again, for an hour (K 38e3570e, audit 2026-12-28).
          if (onChain == null && now - entry.notBefore < 3_600_000) { log(`Scheduled post not known yet: ${message}`); continue; }
          if (onChain) {
            entry.status = "submitted";
            entry.submittedAt = Date.now();
            entry.onServer = false;
          } else {
            entry.status = "failed";
            entry.error = message;
            log(`Scheduled post failed to submit: ${message}`);
          }
        }
        changed = true;
        onChange();
      } else {
        try {
          await handToIndexer(entry);
          if (!stillOurs()) return changed;
          entry.onServer = true;
          changed = true;
          onChange();
        } catch { /* still local */ }
      }
    } finally {
      inFlight.delete(id);
    }
  }
  return changed;
}

/** Cancels a post that has not gone out: told to the indexer if it holds it, then removed. Returns
 *  what to tell the person when it couldn't be, with the post still scheduled: an indexer that didn't
 *  answer will still send it (iOS ee5ec98 cancel). */
export async function cancelScheduledEntry({ id, readEntries, inFlight, editing = null, cancelOnServer, remove, rememberCancel = null, isCancelledOnServer = async () => null, forgetLostCancel = () => {}, hasGoneOut = null, markSubmitted = () => {}, log = () => {} }) {
  if (inFlight.has(id)) return KAPOSTS_SCHEDULED_ON_ITS_WAY;
  // Not one whose edit is being saved: no cancel and no remove meanwhile (K 5d9bb760, M5).
  if (editing?.has?.(id)) return KAPOSTS_SCHEDULED_EDIT_SAVING;
  inFlight.add(id);
  try {
    const current = readEntries().find((entry) => entry.id === id);
    if (!current) return null;
    // Told to the indexer even when it's kept only here (KaPost 369794e): a schedule whose answer
    // was lost reached it all the same.
    if (current.status === "scheduled") {
      try {
        await cancelOnServer(current);
      } catch (error) {
        // Only the indexer saying it doesn't hold it (NOT_FOUND) means nothing there to cancel. Any
        // other answer - a rate limit, a bad signature, a 5xx with a body - is no answer: it may
        // still send it (KaPost b78fdb0, which dropped the post on every answered error).
        if (error?.apiCode === "NOT_FOUND" && current.onServer && typeof hasGoneOut === "function") {
          // The indexer held it and now doesn't: maybe it just sent it, at its time. Never "cancelled" then, with its
          // coins let go (K audit 2026-12-17-2 M6, as the edit's cancel asks).
          let gone = null;
          try { gone = await hasGoneOut(current); } catch { gone = null; }
          if (gone === true) {
            noteSpentOutpoints(current.spentOutpoints);
            markSubmitted(current);
            return KAPOSTS_SCHEDULED_CANCEL_GONE_OUT;
          }
          if (gone !== false) return KAPOSTS_SCHEDULED_CANCEL_UNREACHED;
        }
        if (error?.apiCode !== "NOT_FOUND") {
          log(`Scheduled post cancel on the indexer failed: ${error?.message || error}`);
          if (current.onServer) {
            // The cancel may have landed with only its answer lost: asked once, and carried on
            // when the indexer lists it cancelled (K 46bde0ad cancel, audit 2026-12-01-2 M5).
            let cancelled = null;
            try { cancelled = await isCancelledOnServer(current); } catch { cancelled = null; }
            if (cancelled !== true) return KAPOSTS_SCHEDULED_CANCEL_UNREACHED;
          } else {
            // cancelled here now, and told to the indexer whenever it can be reached
            rememberCancel?.(current.id);
          }
        }
      }
    }
    forgetLostCancel(current.id);
    remove(current);
    return null;
  } finally {
    inFlight.delete(id);
  }
}

/** Tells the indexer about cancels it missed (KaPost 369794e flushPendingCancels). An id leaves the
 *  list once the cancel went through or the indexer said it doesn't hold it (NOT_FOUND, KaPost
 *  b78fdb0); every other failure keeps it, to try again. Returns the ids still owed of `ids`; the
 *  caller writes back `owedScheduledCancelsAfterFlush` of the list as it stands then. */
export async function flushPendingScheduledCancels({ ids, cancel, stillOurs = () => true }) {
  const left = [];
  const list = [...(ids || [])];
  for (let i = 0; i < list.length; i += 1) {
    // Signed by the current account: after a switch, the rest wait for their own account.
    if (!stillOurs()) { left.push(...list.slice(i)); break; }
    try { await cancel(list[i]); } catch (error) { if (error?.apiCode !== "NOT_FOUND") left.push(list[i]); }
  }
  return left;
}

/** The owed cancels to keep after a flush of `flushed` that left `left`, read from the list as it
 *  stands now (`current`): a cancel recorded during the waits stays owed (K 46bde0ad, audit
 *  2026-12-01-2 L11). Pure. */
export function owedScheduledCancelsAfterFlush(current, flushed, left) {
  const keep = new Set((left || []).map(String));
  const answered = new Set((flushed || []).map(String).filter((id) => !keep.has(id)));
  return (current || []).map(String).filter((id) => !answered.has(id));
}

/** The status line of a post still waiting: past its time, it's on its way (iOS scheduledLine). */
export function scheduledWaitingLine(entry, when, now = Date.now()) {
  if (entry.notBefore <= now) return KAPOSTS_SCHEDULED_SENDING_SOON;
  return entry.onServer ? `Goes out ${when}` : `Goes out ${when} - from this browser, so keep K open around then`;
}

export const KAPOSTS_DRAFT_SOURCE_LOADING = "Loading the post this draft is about...";
export const KAPOSTS_DRAFT_SOURCE_MISSING = "The post this draft is about couldn't be found right now, so it can't be posted yet. It stays in your drafts.";

/** What the composer says while a reopened draft's source hasn't loaded. Null: Post is free. A reply
 *  or quote is never posted as a plain post (iOS ee5ec98 sourceNotice). */
export function draftSourceNotice(kept) {
  if (!kept) return null;
  return kept.failed ? KAPOSTS_DRAFT_SOURCE_MISSING : KAPOSTS_DRAFT_SOURCE_LOADING;
}

/** The ids a draft is saved under: the loaded source's, or the ones it was reopened with. */
export function draftSourceIds({ quoteTarget = null, replyTarget = null, kept = null } = {}) {
  return {
    quotedRemoteId: quoteTarget?.remoteId || kept?.quotedRemoteId || null,
    replyRemoteId: replyTarget?.remoteId || kept?.replyRemoteId || null,
  };
}

export const KAPOSTS_THREAD_UNCONFIRMED_PROMPT = "The network didn't confirm part of your thread, so the rest wasn't sent. Save what's left as a draft? Its first post may have gone through, so check before posting it again.";

/** What's left of a thread as a draft, held the way the composer holds it: the last segment is the
 *  text, the others are stacked above it. A single reply left keeps its link to the post before it;
 *  several go back as a thread of their own (iOS ee5ec98 holdThreadRemainder). Null when nothing is
 *  left. */
export function threadRemainderDraft(state, id, savedAt = Date.now()) {
  const rest = [...(state?.rootText != null ? [state.rootText] : []), ...(state?.segments || [])];
  if (!rest.length) return null;
  return {
    id,
    text: rest[rest.length - 1],
    threadSegments: rest.slice(0, -1),
    quotedRemoteId: null,
    replyRemoteId: rest.length === 1 ? state.parentTxId || null : null,
    savedAt,
  };
}

/** Whether a send may have landed. Nothing that would act as if it hadn't may run then. */
export function kapostOutcomeUnknown(error) {
  return error?.code === SEND_OUTCOME_UNKNOWN;
}

/** A delete that failed lifts the dim. With an unknown outcome it stays dimmed and marked, with no
 *  second Delete on offer (iOS ee5ec98). */
export function settleFailedKaPostDelete(post, error) {
  if (kapostOutcomeUnknown(error)) post.delivery = "unconfirmed";
  else post.pendingDeletion = false;
}

/** A failed edit puts the old text back. With an unknown outcome the new text may be on chain, so it
 *  stays up, marked (iOS ee5ec98). */
export function settleFailedKaPostEdit(post, error, restore) {
  if (kapostOutcomeUnknown(error)) post.delivery = "unconfirmed";
  else restore(post);
}

/** A like or dislike that didn't go through: the post as it was when tapped (iOS voteFailed). */
export function restoreKaPostVote(target, before) {
  for (const [flag, count] of [["likedByMe", "likes"], ["dislikedByMe", "dislikes"]]) {
    const was = before[flag] === true;
    if ((target[flag] === true) === was) continue;
    target[count] = Math.max(0, (target[count] || 0) + (was ? 1 : -1));
    target[flag] = was;
  }
}

/** A repost or unrepost that didn't go through. */
export function restoreKaPostRepost(target, wasReposted) {
  if ((target.repostedByMe === true) === wasReposted) return;
  target.repostedByMe = wasReposted;
  target.reposts = Math.max(0, (target.reposts || 0) + (wasReposted ? 1 : -1));
}

/** The follow list after a follow or unfollow that didn't go through. */
export function followingAfterFailedFollow(following, address, willFollow) {
  if (following.includes(address) !== willFollow) return following;
  return willFollow ? following.filter((entry) => entry !== address) : [...following, address];
}

/** True when a page of new posts holds nothing already on screen and more lie behind it: posts
 *  between it and the feed were never fetched, so the pill reloads (iOS ee5ec98). */
export function feedPageLeavesGap(rawPosts, pagination, knownRemoteIds) {
  return pagination?.hasMore === true && !(rawPosts || []).some((post) => knownRemoteIds.has(post?.id));
}

/** Letters from more than one of the alphabets that share look-alike shapes, the way a Cyrillic "a"
 *  passes for a Latin one in a well-known room's name (iOS ee5ec98 hasMixedScripts). */
export function hasMixedScripts(name) {
  const seen = new Set();
  for (const character of String(name || "")) {
    if (!/\p{Alphabetic}/u.test(character)) continue;
    const code = character.codePointAt(0);
    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0xc0 && code <= 0x24f)) seen.add("latin");
    else if ((code >= 0x370 && code <= 0x3ff) || (code >= 0x1f00 && code <= 0x1fff)) seen.add("greek");
    else if ((code >= 0x400 && code <= 0x52f) || (code >= 0x2de0 && code <= 0x2dff) || (code >= 0xa640 && code <= 0xa69f)) seen.add("cyrillic");
    else if (code >= 0x530 && code <= 0x58f) seen.add("armenian");
    else if ((code >= 0x13a0 && code <= 0x13ff) || (code >= 0xab70 && code <= 0xabbf)) seen.add("cherokee");
  }
  return seen.size > 1;
}

/** What a room link asks before it adds a room (iOS ee5ec98 confirmJoin). */
export function roomLinkJoinPrompt(name, askMessage = null) {
  // a room handed over from the bell or a push asks in its own words (K 824a30bb askToJoinRoom)
  const message = askMessage || "A link wants to add this room to your Public Chats.";
  return {
    title: `Join #${name}?`,
    message: hasMixedScripts(name) ? `${message}\n\nThis name mixes letters from different alphabets, so it may be imitating another room.` : message,
    confirmLabel: "Join",
    cancelLabel: "Cancel",
  };
}

/** Stores one room edit. A delivered edit is only replaced by a newer one; one the network never
 *  confirmed, or a failed one an older build left, gives way to whatever the chain says (iOS ee5ec98
 *  upsertEditRow). Returns whether the store changed. */
export function recordRoomEdit(byTarget, txId, edit, editorAddress, blockTime, status = null) {
  if (!editorAddress || !edit?.targetTxId) return false;
  const existing = byTarget[edit.targetTxId];
  if (existing && existing.status !== "unconfirmed" && existing.status !== "failed") {
    if (txId && existing.txIds?.includes(txId)) return false;
    if (Number(existing.blockTime || 0) > blockTime) {
      if (txId) (existing.txIds ||= []).push(txId);
      return false;
    }
  }
  byTarget[edit.targetTxId] = {
    text: String(edit.text || ""), blockTime, editor: editorAddress,
    txIds: [...(existing?.txIds || []), ...(txId ? [txId] : [])].slice(-20),
    ...(status ? { status } : {}),
  };
  return true;
}

/** Puts a room edit back to `previous` (null: no edit at all) after the send failed. Leaves it alone
 *  if a delivered edit replaced the pending one meanwhile (iOS ee5ec98 restoreEdit). */
export function restoreRoomEdit(byTarget, targetTxId, previous) {
  if (byTarget[targetTxId]?.status !== "pending") return false;
  if (previous) byTarget[targetTxId] = previous;
  else delete byTarget[targetTxId];
  return true;
}

/** Where a room's poll must page back to: the newest time already seen, when more arrived since the
 *  last poll than the page holds. Null when there is no gap (iOS ee5ec98 indexerNewestSeen). */
export function roomPollGapFloor({ messages, hasMore }, newestSeen) {
  if (hasMore !== true || newestSeen == null || !messages?.length) return null;
  const oldest = messages.reduce((min, row) => Math.min(min, Number(row.blockTime) || Infinity), Infinity);
  return Number.isFinite(oldest) && oldest > newestSeen ? newestSeen : null;
}
