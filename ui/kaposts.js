// KaPosts tab UI — desktop port of iOS's KaPostsView. Self-contained: app.js calls
// initKaPosts(...) once with the shared helpers, and everything else lives here.
//
// State model mirrors iOS/Android: local session posts (optimistic composer output) overlay
// the indexer feed until their txids round-trip; post/quote/like/dislike submits are held
// behind a 5-second undo countdown — cancel and nothing ever touches the network.

import { guessLanguage, OTHER_LANGUAGE } from "./language-guess.js";
import { userFacingError, ACTION_TILE_ICONS, confirmDialog, DIALOG_PANEL_ICONS as PANEL } from "./dialogs.js";
import { receiveNotesHtml } from "./kusdt-screens.js";
import { attachRowSwipes } from "./row-swipe.js";
import {
  loadKaPostBellRemoval, isKaPostNotificationRemoved, oldestNotificationTime, reachedClearedThrough,
  clearAllThroughTime, dismissKaPostNotification, clearKaPostNotificationsThrough,
  untimedRowIds, dismissKaPostNotifications,
} from "./bell-removed.js";
import { setSettingItem } from "./settings-storage.js";
import { primary as primaryName } from "../engine/name-services.js";
import {
  KAPOSTS_POST_CHARACTER_LIMIT,
  fetchFollowingFeed,
  fetchFollowListAll,
  fetchFollowListPage,
  fetchPost,
  fetchChainPost,
  kaPostIndexerIsDown,
  KAPOST_PLACEHOLDER_REQUESTER,
  fetchThread,
  fetchGlobalFeed,
  fetchKaPostNotifications,
  fetchKaPostUserDetails,
  clampKaPostCount,
  fetchPostEngagement,
  fetchPostTippers,
  fetchReplies,
  fetchUserPosts,
  fetchUserReplies,
  decodePostContent,
  nextPageCursor,
  stripKaChatMarker,
  kaspaAddressFromPubkey,
  requesterPubkeyFor,
  submitKaPost,
  submitKaPostFollow,
  submitKaPostQuote,
  submitKaPostReply,
  submitKaPostUnquote,
  submitKaPostEdit,
  submitKaPostDelete,
  KAPOSTS_EDIT_WINDOW_MS,
  submitKaPostVote,
  submitKaPoll,
  submitKaPollVote,
  fetchPoll,
  buildScheduledPost,
  scheduleOnServer,
  cancelScheduledOnServer,
  fetchScheduledPosts,
  submitScheduledLocally,
  KAPOSTS_POLL_MIN_OPTIONS,
  KAPOSTS_POLL_MAX_OPTIONS,
  KAPOSTS_POLL_OPTION_MAX_LENGTH,
  pollOptionLength,
  prefixPollOption,
  KAPOSTS_SCHEDULE_MIN_MS,
  KAPOSTS_SCHEDULE_MAX_MS,
  pollClosesAt,
  lastOwnKaPostActivityAt,
  scheduledPostsAwaitIndexer,
  applyScheduledOutcomes,
  submitDueScheduledPosts,
  cancelScheduledEntry,
  flushPendingScheduledCancels,
  scheduledWaitingLine,
  KAPOSTS_SCHEDULED_EDIT_MARGIN_MS,
  KAPOSTS_SCHEDULED_EDIT_CHANGED,
  KAPOSTS_SCHEDULED_EDIT_ABOUT_TO_GO,
  KAPOSTS_SCHEDULED_EDIT_BUSY,
  KAPOSTS_SCHEDULED_EDIT_RESCUED,
  KAPOSTS_SCHEDULED_EDIT_RESCUED_ELSEWHERE,
  KAPOSTS_SCHEDULED_EDIT_FAILED,
  KAPOSTS_SCHEDULED_ACCOUNT_CHANGED,
  KAPOSTS_POSTS_OFF,
  scheduledEntryAllIds,
  scheduledEditPreviousIds,
  canEditScheduledEntry,
  scheduledPostHasGoneOut,
  cancelScheduledEntryForEdit,
  purgeScheduledForPostsOff,
  owedScheduledCancelsAfterFlush,
  scheduledListedCancelled,
  kaPostIndexerAwareNow,
  KAPOSTS_SCHEDULED_ALREADY_SENT,
  KAPOSTS_SCHEDULED_CANCELLED_ON_SERVER,
  KAPOSTS_SCHEDULED_EDIT_KEPT,
  KAPOSTS_SCHEDULED_EDIT_KEPT_ELSEWHERE,
  draftSourceNotice,
  draftSourceIds,
  threadRemainderDraft,
  KAPOSTS_THREAD_UNCONFIRMED_PROMPT,
  kapostOutcomeUnknown,
  settleFailedKaPostDelete,
  settleFailedKaPostEdit,
  restoreKaPostVote,
  restoreKaPostRepost,
  followingAfterFailedFollow,
  feedPageLeavesGap,
} from "../engine/kaposts.js";
import { configureKaPostSavedPages, kapostLiveFeed, mergeOutageRows, editAppliesTo, xOnlyKey } from "../engine/kaposts-chain-fallback.js";
import { indexerKey, isIndexerDown, onIndexerAvailabilityChange } from "../engine/indexer-health.js";
import { setReservedOutpoints, SEND_OUTCOME_UNKNOWN_MESSAGE } from "../engine/transactions.js";
import { getEndpoint } from "../engine/endpoints.js";
import { KAS_UNIT } from "../engine/network.js";
import { decodeAddress, AddressVersion } from "../engine/kachat-names/registry-state.js";
import { kasTextFromSompi } from "../engine/amounts.js";
import { renderKaPostsMarkdown, applyKaPostsMarkdownAction } from "./kaposts-markdown.js";
import { accountGuard } from "./account-guard.js";
import { createRepostOrigins, isPlainRepost, quoteCardShown, composerQuoteShown, repostSubjectOf, presentingReposts, repostOriginalsWanted } from "./kaposts-repost-origins.js";
import { stashFeedSource, restoredFeedIsFresh, feedStashLoadedAt } from "./kaposts-feed-sources.js";
import { setCapped } from "./capped-map.js";
import { sameWords, translationHttpStatusIsFinal, translationVerdictKey, withoutRetryableVerdicts } from "./kaposts-translate-verdicts.js";
import { isRecentForBanner, bellTimestamp, KAPOST_BANNER_MAX_AGE_MS } from "./notification-recency.js";
import {
  kapostsOwnedAction, dropKaPostsHeldActions, kapostsCanReplyTo, KAPOSTS_REPLY_NOT_ON_NETWORK,
  KAPOSTS_ACCOUNT_CHANGED, kapostsAccountChangedError,
} from "./kaposts-held.js";
import {
  kapostsCharCount,
  kapostsPostLength,
  kapostsClampBytes,
  kapostsFoldedPrefix,
  kapostsEditWindowText,
  kapostsLongRelativeTime,
  kapostsNamedRelativeTime,
  kapostsPaymentRequestIn,
  kapostsPreviewLinkIn,
  kapostsFailureDelivery,
  kapostsSubmitWithUtxoRetry,
  kapostsKeptPageFresh,
} from "./kaposts-format.js";
import { botChallengeIn, botChallengeTitle } from "../engine/chess-bot-links.js";
import { arcadeChallengeIn, arcadeChallengeTitle } from "../engine/arcade-services.js";
import { arcadeIconHtml } from "./arcade-icon.js";
// The phone header's hamburger and its slide-out card (iOS 865c9ab).
import "./kaposts-drawer.css";
// Following / Feed / Popular, Posts / Replies and Search's Posts / People: the cycle button (K 518fdc8c).
import { cycleButtonHtml, updateCycleButton, restartFade } from "./cycle-button.js";
import { registerTitlePicker, paintTitlePickers } from "./title-picker.js";
import { registerActionMenu, closeActionMenu, askInPanel, noticeInPanel, openMessageHold } from "./action-menu.js";
import { growField } from "./grow-field.js";
import "./kapost-terms.css";
// Conversations like X, View thread for the poster's own replies, notifications like X (K 961fc05a).
import "./kaposts-conversation.css";
// Scheduled posts can be edited until 2 minutes before they go out (K 5d9bb760).
import "./kaposts-scheduled.css";
import {
  nextSelfThreadSegment, pageHasPosterReply, createReplyOrderMemo, focusedTimestamp, replyingToAddress,
  kaPostsNotifPollDue, kaPostsNotifPollSoonDue, selfThreadChainRoot,
} from "./kaposts-x-rules.js";
// Kaspa Hub card links in a post and the composer (K 961fc05a KaspaHubLinkCard).
import { hubLinkIn, hubLinkUrl } from "./hub-links.js";
// And a public chat room's link (K 709ab132 PublicRoomLinkCard).
import { roomLinkIn, roomLinkUrl } from "./room-links.js";
import { postReportBody, sendContentReport, withBlockedAccount } from "./kapost-moderation.js";
// Who a poster is: their .kachat name, avatar, banner and bio (iOS 3d6fb7c, KachatLive.identityName /
// profileBanner / profileBio). Profiles are on every network (mainnet: profile-only identities).
import { kachatCachedDisplayLabel, kachatCachedAvatarUrl, kachatCachedProfilePieces, kachatRetryImage, onKachatIdentityChange, kachatProfileOpened, kachatCachedIdentity, kachatNameDisplay } from "./kachat-names-live.js";
import { MENTIONS_ENABLED, dropMentionEndings, mentionTokens, attachMentionSuggestions, kaPostMentionCandidates, noteKaPostPoster, recentKaPostPosters, resetKaPostPosters } from "./username-mentions.js";
import { kachatNamesUiEnabled } from "./kachat-names-runtime.js";
// Imported, not a string path: Vite only rewrites and emits assets it can SEE, and a path inside
// a template literal is invisible to it - which left this 404ing on the built site.
import kaspaLogoUrl from "./assets/kaspa-logo.png";

const UNDO_DELAY_MS = 5000;
const KAPOSTS_PREFS_KEY = "kachat-kaposts-prefs-v1"; // { following:[], muted:[], blocked:[] } — account-scoped

// Replies posted this session, by txid: kept at the top of their thread until the indexer
// returns them (iOS 7f82118).
const sessionReplyIds = new Set();
let deps = null; // { engine, escapeHtml, shortAddress, accountScopedKey, showToast, appendEngineLog }

// DOM
let feedEl, statusEl, feedHeadEl, threadEl, threadRootEl, threadRepliesEl, toastsEl;
let composerEl, composerInput, composerMeter, composerSubmit, composerTitle, composerQuote;

// State
let activeFeedTab = "feed";
let panelEl, panelTitleEl, panelBodyEl, popoverEl;
let panelRefreshEl = null; // the panel header's refresh button (built on first render)
let panelProfileQrEl = null; // someone's profile: their Chatting Address QR, top right (K 46bde0ad)
// activePanel: null | {type:"profile", address, pubkey, tab, posts, replies, details, loading}
//            | {type:"notifications", items, loading}
//            | {type:"engagement", postId, postTxId, tab, lists, loading}
//            | {type:"list", kind}  (bookmarks | muted | blocked | menu)
let activePanel = null;
/** The profile hero last drawn, so a redraw that would not change it keeps the one on screen. */
let lastProfileHeroHtml = "";
let myContentPosts = []; // own posts+replies fetched for share/notification resolution
let localPosts = [];      // newest first, optimistic
let remotePosts = [];
/// Posts the feed has fetched but not shown yet, behind the "Show N new posts" pill.
///
/// The feed is not rewritten under a reader's finger. Something arriving while you are three
/// screens down and pushing everything you were reading off the bottom is the behaviour this
/// avoids; the pill sits at the top until you ask for it. Matches iOS's pendingNewPosts.
let pendingNewPosts = [];
/// More than a page arrived, so splicing those in would leave a hole below them: the pill reloads
/// the feed instead (iOS ee5ec98).
let pendingNewPostsHaveGap = false;
let newPostsCheckTimer = null;
let checkingForNewPosts = false;
/// iOS uses 60s, and asks for page ONE only - this answers "is there anything new", not "fetch
/// everything I missed", and tapping the pill does a proper refresh anyway.
const NEW_POSTS_CHECK_INTERVAL_MS = 60_000;
let feedLoading = false;
let feedError = null;
/// Which endpoint remotePosts was filled from ("global" | "following"). Feed and Popular share the
/// global feed, so switching between them keeps every page already loaded (iOS loadedFeedSource).
let loadedFeedSource = null;
/// The source not on screen, as it was left (K 01f71184 stashedFeeds): "global" | "following" ->
/// { posts, pager, pendingNewPosts, pendingNewPostsHaveGap, loadedAt, scrollTop }. See
/// ui/kaposts-feed-sources.js and switchFeedSource.
const stashedFeeds = new Map();
/// When Popular last swept its ranking window; at most once per FEED_STALE_AFTER_MS unless a
/// page-one refresh threw that window away (iOS FeedLoadGates.popularSweptAt).
let popularSweptAt = 0;
function feedSourceFor(tab) { return tab === "following" ? "following" : "global"; }
let prefs = { following: [], muted: [], blocked: [] };
let threadStack = [];     // post ids (local ids)
// A panel opened from INSIDE an open thread (Post Activity, a poster's profile) presents OVER
// the thread and its Back returns to the thread — the desktop stand-in for the sheets iOS
// presents from the thread's own hierarchy. False = the thread owns the viewport.
let panelOverThread = false;
// What the screen is for (KaChat iOS 148a5331 KaPostsView RootMode): "feed" is the KaPost tab;
// "myProfile" is the dock's Profile tab, your KaPost profile as its root page (no way back from it,
// and anything opened from it closes back to it).
let rootMode = "feed";
// Reply-notification landing: the txid of the reply to scroll to once the parent thread's
// comment list contains it, and the txid currently flashing after that landing.
let pendingThreadScrollRemoteId = null;
let threadHighlightRemoteId = null;
let threadHighlightTimer = 0;
let replyInput, replyMeter, replySend;
let composerQuoteTarget = null; // post being quoted, when the composer is a quote composer
let composerPoll = null;        // { options: [..], lengthMs } while the composer carries a poll
let composerScheduleAt = null;  // ms when the post should go out, while scheduling
/// A scheduled post opened to edit, as it was: { id, text, notBefore } (K 5d9bb760 editingScheduled).
let composerScheduledEdit = null;
let composerReplyTarget = null; // post being replied to, when the composer is a reply composer
let composerEditTarget = null;  // one of our own posts being edited (iOS 2d483a7): Save replaces its text
let countdownTicker = null;
let savedFeedScroll = 0;
// The KaPosts scroller's last position while it was on screen: a hidden tab can come back at the
// top, and returning to the tab puts the reader back where they were (iOS c18fb77).
let contentScrollTop = 0;
// The feed as it was left for Profile, which is this same screen (setKaPostsRootMode).
let leftFeed = { top: 0, thread: [] };

// Endless-scroll state (see the "Endless scrolling" section below)
let feedPager = null;
let feedGeneration = 0;   // bumped on every reload/tab switch/account reset — stale-response guard
let threadGeneration = 0;
let panelGeneration = 0;
let lastFeedLoadAt = 0;
let renderedFeedIds = new Set(); // what the feed DOM currently holds, so appends never duplicate
const threadPagers = new Map();  // post id -> pager (a nested thread keeps its own cursor)

function kapostsScrollEl() {
  return document.querySelector(".kaposts-content");
}

function rememberFeedScroll() {
  // Only when actually LEAVING the feed (not when moving between thread levels/panels).
  if (threadStack.length === 0 && !activePanel) {
    savedFeedScroll = kapostsScrollEl()?.scrollTop || 0;
  }
}

// Back to Top (K 5d731967 backToTopButton): once the feed's top has scrolled away, a round up arrow
// shows above the compose button, as a chat's jump to the newest message; at the top it hides.
const TO_TOP_AFTER_PX = 160;
function syncFeedToTopButton() {
  const holder = document.querySelector("[data-kaposts-to-top-holder]");
  if (!holder) return;
  const scroller = kapostsScrollEl();
  const show = Boolean(scroller && feedEl && !feedEl.hidden && feedEl.getClientRects().length > 0)
    && threadStack.length === 0 && !activePanel
    && scroller.clientHeight > 0 && scroller.scrollTop > TO_TOP_AFTER_PX;
  if (holder.hidden === show) holder.hidden = !show;
}

function restoreFeedScroll() {
  requestAnimationFrame(() => {
    const el = kapostsScrollEl();
    if (el && threadStack.length === 0 && !activePanel) el.scrollTop = savedFeedScroll;
    syncFeedToTopButton();
  });
}

// key -> { deadline, timer, undo() } — pending 5s-undo actions
const pendingActions = new Map();

function nowId() {
  return typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `id-${Date.now()}-${Math.random()}`;
}

// ---------------------------------------------------------------------------
// Persistence (per account)
// ---------------------------------------------------------------------------

function loadPrefs() {
  try {
    const raw = localStorage.getItem(deps.accountScopedKey(KAPOSTS_PREFS_KEY));
    const parsed = raw ? JSON.parse(raw) : null;
    prefs = {
      following: Array.isArray(parsed?.following) ? parsed.following : [],
      muted: Array.isArray(parsed?.muted) ? parsed.muted : [],
      blocked: Array.isArray(parsed?.blocked) ? parsed.blocked : [],
    };
  } catch {
    prefs = { following: [], muted: [], blocked: [] };
  }
}

// Follows, mutes and blocks: never throws on a full storage, and caches give their space back
// first (audit 2026-11-25 #11, ui/settings-storage.js).
function savePrefs() {
  setSettingItem(deps.accountScopedKey(KAPOSTS_PREFS_KEY), JSON.stringify(prefs));
}

function isHiddenAuthor(address) {
  return prefs.muted.includes(address) || prefs.blocked.includes(address);
}

// KaPosts' bell (iOS a6bd60a KaPostsWatchStore, PUSH_EXTENSIONS.md 3a): the people this account
// wants to hear from whenever they post. Kept per account (each account is its own KaPosts
// identity), and follows the current account by itself through the account-scoped key.
// iOS sends the list to its push service as `kaposts_watch_authors` on every change; so does this
// app's Web Push registration (ui/web-push.js, as author keys read from these addresses).
const KAPOSTS_WATCH_KEY = "kachat-kaposts-watch-v1"; // [lowercased kaspa: address] - account-scoped
let watchCache = null; // { key, addresses: Set }

function watchedAuthors() {
  const key = deps.accountScopedKey(KAPOSTS_WATCH_KEY);
  if (watchCache?.key === key) return watchCache.addresses;
  let stored = [];
  try { stored = JSON.parse(localStorage.getItem(key) || "[]"); } catch { stored = []; }
  watchCache = { key, addresses: new Set((Array.isArray(stored) ? stored : []).map((a) => String(a).toLowerCase())) };
  return watchCache.addresses;
}

function isWatchingAuthor(address) {
  return watchedAuthors().has(String(address || "").toLowerCase());
}
/** The bell list, for the push registration (ui/web-push.js). Empty before KaPosts has started. */
export function kaPostsWatchedAuthorAddresses() {
  if (!deps) return [];
  // never someone muted or blocked (KaPost 369794e): their posts don't ring
  try { return [...watchedAuthors()].filter((address) => !isHiddenAuthorLower(address)); } catch { return []; }
}
function isHiddenAuthorLower(address) {
  const key = String(address || "").toLowerCase();
  return prefs.muted.some((a) => String(a).toLowerCase() === key) || prefs.blocked.some((a) => String(a).toLowerCase() === key);
}
/** Turns the bell off for `address`, if it was on. */
function unwatchAuthor(address) {
  const key = String(address || "").toLowerCase();
  const set = new Set(watchedAuthors());
  if (!set.delete(key)) return;
  const storageKey = deps.accountScopedKey(KAPOSTS_WATCH_KEY);
  watchCache = { key: storageKey, addresses: set };
  try { localStorage.setItem(storageKey, JSON.stringify([...set].sort())); } catch { /* kept for this session */ }
}

/** Turns the bell on or off for `address`; returns whether it is now on. */
function toggleWatchAuthor(address) {
  const key = String(address || "").toLowerCase();
  const own = String(deps.engine.address || "").toLowerCase();
  if (!key || !own || key === own) return false;
  const set = new Set(watchedAuthors());
  const on = !set.has(key);
  if (on) set.add(key); else set.delete(key);
  const storageKey = deps.accountScopedKey(KAPOSTS_WATCH_KEY);
  watchCache = { key: storageKey, addresses: set };
  try { localStorage.setItem(storageKey, JSON.stringify([...set].sort())); } catch { /* kept for this session */ }
  return on;
}

// What the bell just did, said for a moment under the name wherever that post shows (iOS bellNote):
// post id -> text, cleared after 2.8 s unless a newer note replaced it.
const bellNotes = new Map();

function toggleBell(post) {
  const on = toggleWatchAuthor(post.posterAddress);
  deps.onPushPreferencesChanged?.(); // the push registration carries the bell list
  const name = posterName(post.posterAddress);
  const note = on
    ? `You'll now be notified when ${name} posts.`
    : `You won't be notified about ${name}'s posts anymore.`;
  // The feed and thread, and a panel showing post cells (bookmarks, a profile, search) on top.
  const repaint = () => { renderAll(); if (activePanel) repaintPosterIdentities(); };
  bellNotes.set(post.id, note);
  repaint();
  window.setTimeout(() => {
    if (bellNotes.get(post.id) !== note) return;
    bellNotes.delete(post.id);
    repaint();
  }, 2800);
}

// ---------------------------------------------------------------------------
// Identity (contact custom name > .kachat name > short address)
// ---------------------------------------------------------------------------

/** The site a web link goes to, on its own line over the link itself; null when it isn't one to open.
 *  "https://share.kdigitalfreedom.app:...@evil.com" goes to evil.com: no honest link names a user (K audit
 *  2026-12-04 L26). */
function linkHost(href) {
  try {
    const url = new URL(href);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.hostname : null;
  } catch { return null; }
}
// Every link K hands out is https://share.kdigitalfreedom.app/... (K 7d1617b9, owner 2026-12-04): it unfurls a
// preview in any chat app, opens the installed app on a phone, and shows the post otherwise.
function postShareLink(remoteId) {
  return `https://share.kdigitalfreedom.app/post/${encodeURIComponent(String(remoteId || ""))}`;
}

// A post's tip goes only to the key that signed the post's own transaction (K f5def5c8, K Desktop's audit): the Posts
// indexer names the author, and a lying one could name itself as the author of someone else's post and collect its tips.
// One check at a time per post, so a second click meanwhile sends nothing.
const tipChecks = new Set();
const TIP_REREAD_MS = 2000;
async function tipPost(p) {
  // The tip names the post it is for, so the post counts it (iOS a6bd60a, KAPOSTS_INDEXER.md 5.11).
  const target = p?.remoteId && p?.posterPubkey ? { postId: p.remoteId, authorPubkey: p.posterPubkey } : null;
  // A tip sent counts on its post at once; the indexer's count takes over on the next refresh (iOS 0f241ce).
  const countTip = target ? () => { mutatePost(p.id, (post) => { post.tips = (Number(post.tips) || 0) + 1; }); renderAll(); } : null;
  if (p.remoteId) {
    if (tipChecks.has(p.id)) return;
    tipChecks.add(p.id);
    const owner = deps.engine?.address;
    const readPost = () => Promise.resolve().then(() => fetchChainPost(p.remoteId)).catch(() => null);
    let record = null;
    try {
      record = await readPost();
      // One slow or failed read, or a post the REST API hasn't indexed yet, would refuse the tip: read once more
      // after a short pause (K 74cfd3d8, as K Android 83f870be). An author that doesn't match is refused at once.
      if (!record) {
        await new Promise((resolve) => setTimeout(resolve, TIP_REREAD_MS));
        if (deps.engine?.address === owner && deps.postsEnabled?.() !== false) record = await readPost();
      }
    } finally { tipChecks.delete(p.id); }
    if (deps.engine?.address !== owner || deps.postsEnabled?.() === false) return;
    const claimed = String(p.posterPubkey || "").toLowerCase();
    const signer = String(record?.authorPubkey || "").toLowerCase();
    if (!record || !claimed || signer !== claimed || String(kaspaAddressFromPubkey(deps.engine, record.authorPubkey) || "").toLowerCase() !== String(p.posterAddress || "").toLowerCase()) {
      deps.appendEngineLog?.("[KaPosts] Tip refused: the post's author couldn't be confirmed on chain");
      deps.showToast?.("Tip didn't send. Try again in a moment.");
      return;
    }
  }
  deps.tipUser?.(p.posterAddress, posterName(p.posterAddress), target, countTip);
}
function posterName(address) {
  if (!address) return "Unknown";
  // Your saved contact name wins, then their .kachat name, then the short address —
  // same order iOS resolves display names for notifications and posts.
  const alias = deps.contactAliasFor?.(address);
  if (alias) return alias;
  // Who they are: their .kachat name, like the rest of the app (iOS 3d6fb7c; K 518fdc8c: the only
  // name service). It lands on its own (onKachatIdentityChange repaints).
  const label = kachatCachedDisplayLabel(address);
  if (label) return label;
  // No name: the app's one short form, kaspa:xxxx....xxxx (iOS a80d271).
  return deps.defaultAlias ? deps.defaultAlias(address) : deps.shortAddress(address);
}

const POSTER_GLYPH_SVG = '<svg viewBox="0 0 24 24"><path d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.5 20.118a7.5 7.5 0 0 1 15 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.5-1.632Z"/></svg>';

function posterAvatarHtml(address, { lookUpAnyone = true } = {}) {
  // The poster's .kachat avatar (yours on your own posts and profile), every network (iOS 3d6fb7c).
  // A picture that won't load retries once through the relay, then shows the glyph
  // (handlePosterImageError).
  // Inside Posts any author's avatar may be looked up (K d4edbbc6, owner 2026-11-30, as K Android
  // build 13): the feed, threads, profiles, search, follow lists and notifications all draw it here.
  // A KaPost link's card in a chat is outside Posts and passes `lookUpAnyone: false`.
  const avatarUrl = kachatCachedAvatarUrl(address, { lookUpAnyone });
  if (avatarUrl) {
    return `<span class="kaposts-avatar"><img src="${deps.escapeHtml(avatarUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-kaposts-kachat-img="avatar" /></span>`;
  }
  // Person glyph fallback (4.0 look — no initials).
  return `<span class="kaposts-avatar kaposts-avatar-fallback" aria-hidden="true">${POSTER_GLYPH_SVG}</span>`;
}

/** The .kachat banner and bio of a profile page (iOS 3d6fb7c, KachatLive.profileBanner /
 *  profileBio). */
function posterProfilePieces(address) {
  const pieces = kachatCachedProfilePieces(address) || {};
  return { bannerUrl: pieces.bannerUrl || null, bio: String(pieces.bio || "").trim() || null };
}

/** A .kachat picture in KaPosts that would not load: one retry through the relay, then the
 *  avatar goes back to the glyph and a banner goes away. */
function handlePosterImageError(event) {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.hasAttribute("data-kaposts-kachat-img")) return;
  const failed = img.getAttribute("src") || "";
  const giveUp = () => {
    if (img.dataset.kapostsKachatImg === "banner") { img.remove(); return; }
    const holder = img.parentElement;
    img.remove();
    if (holder && !holder.querySelector("img")) {
      holder.classList.add("kaposts-avatar-fallback");
      holder.setAttribute("aria-hidden", "true");
      holder.innerHTML = POSTER_GLYPH_SVG;
    }
  };
  if (!failed || img.dataset.kapostsRetried === failed) { giveUp(); return; }
  img.dataset.kapostsRetried = failed;
  kachatRetryImage(failed).then((next) => {
    if (!img.isConnected || img.getAttribute("src") !== failed) return;
    if (next) { img.dataset.kapostsRetried = next; img.src = next; } else giveUp();
  }, giveUp);
}

/** When a cached .kachat answer lands (a name, a face, a banner, a bio), repaint what KaPosts has
 *  on screen - at most once a second; offscreen it waits for the tab to come back. */
let posterRepaintTimer = null;
let posterRepaintAt = 0;
let posterRepaintPending = false;
function kapostsOnScreen() {
  const root = kapostsScrollEl();
  return Boolean(root && root.getClientRects().length > 0 && !document.hidden);
}
function schedulePosterRepaint() {
  if (posterRepaintTimer) return;
  const wait = Math.max(0, 1000 - (Date.now() - posterRepaintAt));
  posterRepaintTimer = window.setTimeout(() => {
    posterRepaintTimer = null;
    posterRepaintAt = Date.now();
    if (!kapostsOnScreen()) { posterRepaintPending = true; return; }
    repaintPosterIdentities();
  }, wait);
}
function repaintPosterIdentities() {
  posterRepaintPending = false;
  try {
    const thread = currentThreadPost();
    if (activePanel && (!thread || panelOverThread)) {
      if (activePanel.type === "search") renderSearchResults(activePanel);
      else renderPanel();
    } else if (thread) {
      renderThread();
    } else {
      renderFeed();
    }
  } catch (error) {
    deps?.appendEngineLog?.(`KaPosts .kachat repaint failed: ${error?.message || error}`);
  }
}

// ---------------------------------------------------------------------------
// Endless scrolling (shared paginator)
// ---------------------------------------------------------------------------
//
// Every KaPosts list is server-paginated with an opaque cursor ({hasMore, nextCursor}) but
// CLIENT-FILTERED afterwards: engine/kaposts.js keeps only KaChat-marked content, then muted
// and blocked authors drop out here, then the Following tab intersects with the local follow
// list and the profile Posts tab drops replies. A 50-row page can therefore yield ZERO
// visible rows, so "one fetch per sentinel hit" would either stall forever or thrash. Instead
// runPager keeps pulling pages until it has PAGER_TARGET_ROWS NEW VISIBLE rows or the server
// runs out — capped at PAGER_MAX_REQUESTS requests per trigger so one scroll can never
// stampede the indexer.

const PAGER_PAGE_SIZE = 50;
const PAGER_THREAD_PAGE_SIZE = 100;
const PAGER_TARGET_ROWS = 18;
const PAGER_MAX_REQUESTS = 5;
const PAGER_MAX_UNPRODUCTIVE = 1; // one all-filtered trigger (five requests) and we ask for a tap (iOS KaPostsPaginator)
// Page one loaded within this window is current enough to keep: coming back to the tab keeps the
// pages scrolled in and only looks for newer posts (iOS c18fb77, FeedLoadGates.staleAfter).
const FEED_STALE_AFTER_MS = 5 * 60_000;

function makePager({ pageSize = PAGER_PAGE_SIZE, target = PAGER_TARGET_ROWS } = {}) {
  return {
    cursor: null,
    hasMore: true,
    loading: false,
    error: null,
    stalled: false,
    unproductive: 0,
    seen: new Set(), // raw server ids already absorbed — dedupe across pages
    pageSize,
    target,
  };
}

/** Primes a pager from the surface's FIRST page (the one the open/refresh path fetched). */
function seedPager(pager, rawItems, pagination, idOf = (item) => item?.id) {
  if (!pager) return;
  pager.seen = new Set();
  for (const item of rawItems || []) {
    const id = idOf(item);
    if (id) pager.seen.add(String(id));
  }
  pager.cursor = nextPageCursor(pagination);
  pager.hasMore = Boolean(pager.cursor);
  pager.loading = false;
  pager.firstPageGeneration = null;
  pager.error = null;
  pager.stalled = false;
  pager.unproductive = 0;
}

/**
 * The filter-shrinkage loop. `fetchPage(before, limit)` returns {items, pagination};
 * `absorb(freshItems)` merges them into the surface's model, paints them and returns how many
 * VISIBLE rows that produced; `isStale()` reports whether the surface has moved on (tab
 * switch, panel close, thread pop, account change) — a stale response is dropped whole and
 * the cursor is left untouched, so the surface that comes back is never fed the old list's
 * rows. Exactly one run per pager at a time.
 */
async function runPager(pager, { fetchPage, absorb, isStale, onUpdate, idOf = (item) => item?.id }) {
  if (!pager || pager.loading || pager.stalled || !pager.hasMore || pager.error) return;
  pager.loading = true;
  onUpdate?.();
  let addedVisible = 0;
  let requests = 0;
  try {
    while (pager.hasMore && addedVisible < pager.target && requests < PAGER_MAX_REQUESTS) {
      requests += 1;
      const cursor = pager.cursor;
      const page = await fetchPage(cursor, pager.pageSize);
      if (isStale()) return; // drop the response AND keep the cursor where it was
      const items = Array.isArray(page?.items) ? page.items : [];
      const fresh = [];
      for (const item of items) {
        const id = idOf(item);
        if (!id) continue;
        const key = String(id);
        if (pager.seen.has(key)) continue;
        pager.seen.add(key);
        fresh.push(item);
      }
      const next = nextPageCursor(page?.pagination);
      pager.cursor = next;
      // Stop when the server runs out, repeats its cursor, or hands back a page we have
      // already absorbed in full — an indexer that silently ignored `before` would
      // otherwise re-serve page one forever.
      pager.hasMore = Boolean(next) && next !== cursor && !(items.length > 0 && fresh.length === 0);
      addedVisible += absorb(fresh) || 0;
    }
  } catch (error) {
    if (!isStale()) pager.error = error?.message || "Could not load more posts.";
    deps.appendEngineLog?.(`KaPosts load-more failed: ${userFacingError(error)}`);
  } finally {
    pager.loading = false;
    if (!isStale()) {
      // Nothing visible came back but the server still has rows: allow a few more automatic
      // sweeps, then fall back to an explicit "Load more" so we never spin on a feed whose
      // every page is filtered away.
      pager.unproductive = addedVisible > 0 ? 0 : pager.unproductive + 1;
      pager.stalled = pager.hasMore && !pager.error && pager.unproductive >= PAGER_MAX_UNPRODUCTIVE;
      onUpdate?.();
    }
  }
}

// --- sentinel + IntersectionObserver lifecycle -----------------------------

const pagerObservers = new Map(); // sentinel key -> IntersectionObserver
const pagerLoaders = new Map();   // sentinel key -> { pager, load } (for the retry button)

/** Nearest scrolling ancestor, so rootMargin prefetch works inside .kaposts-panel-body too. */
function scrollRootFor(element) {
  let node = element?.parentElement;
  while (node && node !== document.body) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

function clearPagerSentinel(key) {
  pagerObservers.get(key)?.disconnect();
  pagerObservers.delete(key);
  pagerLoaders.delete(key);
}

function clearPanelPagerSentinels() {
  for (const key of ["profile-posts", "profile-replies", "notifications", "engagement", "engagement-tips", "tippers", "followList"]) {
    clearPagerSentinel(key);
  }
}

function clearAllPagerSentinels() {
  for (const observer of pagerObservers.values()) observer.disconnect();
  pagerObservers.clear();
  pagerLoaders.clear();
}

function pagerFooterHtml(pager, key) {
  if (pager.loading) {
    return `<span class="kaposts-pager-spinner" aria-hidden="true"></span><span>Loading more...</span>`;
  }
  if (pager.error) {
    return `<button type="button" class="kaposts-pager-failure" data-kaposts-pager-retry="${deps.escapeHtml(key)}">
              <strong>Couldn't load more</strong>
              <span class="kaposts-pager-error">${deps.escapeHtml(pager.error)}</span>
              <span class="kaposts-pager-retry-hint">Tap to retry</span>
            </button>`;
  }
  if (pager.stalled) {
    return `<button type="button" data-kaposts-pager-retry="${deps.escapeHtml(key)}">Load more</button>`;
  }
  return "";
}

/**
 * (Re)places the bottom sentinel for `key` inside `container` and re-arms its observer.
 * Called at the END of every render of that surface — because the module rewrites list
 * innerHTML, the previous sentinel node is detached, and re-arming here (after an explicit
 * disconnect) is what keeps observers from leaking across views. Once the surface reports
 * end-of-list the sentinel is removed and nothing is observed at all.
 */
function mountPagerSentinel(key, container, pager, load) {
  clearPagerSentinel(key);
  container?.querySelector?.(`[data-kaposts-sentinel="${key}"]`)?.remove();
  if (!container || !pager) return;
  if (!pager.hasMore && !pager.loading && !pager.error) return; // end reached — stop observing
  const sentinel = document.createElement("div");
  sentinel.className = "kaposts-pager";
  sentinel.dataset.kapostsSentinel = key;
  sentinel.innerHTML = pagerFooterHtml(pager, key);
  container.appendChild(sentinel);
  pagerLoaders.set(key, { pager, load });
  if (pager.loading || pager.error || pager.stalled) return; // busy or waiting on the user
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) load();
  }, { root: scrollRootFor(sentinel), rootMargin: "0px 0px 600px 0px" });
  observer.observe(sentinel);
  pagerObservers.set(key, observer);
}

function retryPager(key) {
  const entry = pagerLoaders.get(key);
  if (!entry) return;
  entry.pager.error = null;
  entry.pager.stalled = false;
  entry.pager.unproductive = 0;
  entry.load();
}

// ---------------------------------------------------------------------------
// Feed data
// ---------------------------------------------------------------------------

/** A banner URL fit for a CSS url(): http(s) only, with every character that could close the
 *  url() or the declaration percent-encoded (escapeHtml's entities are decoded before CSS). */
const TX_ID_PATTERN = /^[0-9a-f]{64}$/i;
const txIdOrNull = (value) => (TX_ID_PATTERN.test(String(value || "")) ? String(value) : null);
function mapRemotePost(post) {
  // Every id from the indexer is a transaction id, and they end up in markup: anything else is
  // not a post, whatever a hostile or broken indexer sends.
  if (!txIdOrNull(post?.id)) return null;
  const content = decodePostContent(post);
  const address = kaspaAddressFromPubkey(deps.engine, post.userPublicKey);
  if (content === null || !address) return null;
  // a poster whose post was read: offered by the @ (K 157790b0 KaPostMentionSources.notePoster)
  noteKaPostPoster(address);
  let quoted = null;
  if (post.quote?.referencedSenderPubkey) {
    const quotedText = post.quote.referencedMessage ? decodePostContent({ postContent: post.quote.referencedMessage }) : null;
    const quotedAddress = kaspaAddressFromPubkey(deps.engine, post.quote.referencedSenderPubkey);
    if (quotedText !== null && quotedAddress) {
      quoted = {
        remoteId: txIdOrNull(post.quote.referencedContentId), text: stripKaChatMarker(quotedText), posterAddress: quotedAddress,
        timestamp: Number(post.quote.timestamp) || null,
        // a repost on a repost's row reposts this post, which needs its author's key (K 217f59ed)
        posterPubkey: post.quote.referencedSenderPubkey,
      };
    }
  }
  const text = stripKaChatMarker(content);
  const poll = mapRemotePoll(post.poll);
  // nothing left to show: a repost of a post that was deleted (K 2027-01-01)
  if (!quoted && !poll && !text.trim()) return null;
  return {
    id: `remote-${post.id}`, // stable identity across refreshes
    remoteId: post.id,
    posterPubkey: post.userPublicKey,
    posterAddress: address,
    // who each @token meant when the author wrote it; a tap opens one of these (iOS e493c97)
    mentionedPubkeys: Array.isArray(post.mentionedPubkeys) ? post.mentionedPubkeys.filter((k) => typeof k === "string") : [],
    text,
    timestamp: Number(post.timestamp) || Date.now(),
    likes: post.upVotesCount || 0,
    dislikes: post.downVotesCount || 0,
    reposts: post.quotesCount || 0,
    // How many times it was tipped (KAPOSTS_INDEXER.md 5.11, iOS a6bd60a); absent on an older indexer.
    tips: Number(post.tipsCount) || 0,
    likedByMe: post.isUpvoted === true,
    dislikedByMe: post.isDownvoted === true,
    repostedByMe: false,
    remoteReplyCount: post.repliesCount || 0,
    comments: [],
    quoted,
    parentRemoteId: txIdOrNull(post.parentPostId),
    delivery: "sent",
    // Set by the indexer once an edit was accepted; the cell shows "· edited".
    editedAt: post.editedAt ? Number(post.editedAt) || null : null,
    sentAt: null,
    poll,
  };
}

// A poll rides on a post (KAPOSTS_INDEXER.md §5.9): options (base64 on the wire), the counts,
// the closing time and the requester's vote. An older indexer serves the poll as a plain post.
function mapRemotePoll(poll) {
  if (!poll || !Array.isArray(poll.options) || poll.options.length < 2) return null;
  const options = poll.options.map((b64) => { try { return decodePostContent({ postContent: b64 }) ?? ""; } catch { return ""; } });
  const counts = Array.isArray(poll.counts) ? poll.counts.map((n) => Math.max(0, Number.isFinite(Number(n)) ? Number(n) : 0)) : options.map(() => 0);
  return {
    options,
    counts,
    total: Math.max(0, Number(poll.total ?? counts.reduce((a, b) => a + b, 0)) || 0),
    closesAt: Number(poll.closesAt) || 0,
    myVote: Number.isInteger(poll.myVote) ? poll.myVote : null,
  };
}

function fetchFeedPage(before, limit = PAGER_PAGE_SIZE) {
  const args = { engine: deps.engine, limit, before };
  // "Popular" is the global feed re-sorted client-side, so it pages the same endpoint.
  return activeFeedTab === "following" ? fetchFollowingFeed({ ...args, followingAddresses: prefs.following }) : fetchGlobalFeed(args);
}

/** Page one. Resets the endless-scroll window: new cursor, cleared end-reached, top of list. */
// One-shot per session: rebuild the LOCAL follow set from the on-chain follow graph. Every
// Follow button and the Following tab filter read prefs.following, which lives only in
// localStorage — a cleared profile left users "following 0" with Follow buttons beside
// people they already follow on-chain. Chain entries are only ever ADDED (never removed),
// so a just-clicked local unfollow the indexer hasn't caught up on can't be resurrected.
let followingChainSynced = false;
// Follows tapped in this session, per account: they win over a chain list read before they landed.
const followTapsThisSession = new Map(); // address -> true (follow) / false (unfollow)
// The last complete follow list read from the chain, per account (KaPost 369794e: follows sync both
// ways): an address on it that the chain no longer lists was unfollowed on another device.
const KAPOSTS_CHAIN_FOLLOWING_KEY = "kachat-kaposts-chain-following-v1";
function lastChainFollowing() {
  try {
    const list = JSON.parse(localStorage.getItem(deps.accountScopedKey(KAPOSTS_CHAIN_FOLLOWING_KEY)) || "null");
    return Array.isArray(list) ? new Set(list.map(String)) : null;
  } catch { return null; }
}
function saveChainFollowing(addresses) {
  try { localStorage.setItem(deps.accountScopedKey(KAPOSTS_CHAIN_FOLLOWING_KEY), JSON.stringify([...addresses].sort())); } catch { /* next sync */ }
}
async function syncFollowingFromChain() {
  if (followingChainSynced) return;
  followingChainSynced = true;
  try {
    const pubkey = safeRequesterPubkey();
    if (!pubkey) { followingChainSynced = false; return; }
    const raw = await fetchFollowListAll({ engine: deps.engine, pubkey, followers: false });
    const onChain = new Set();
    for (const item of raw || []) {
      const rowPubkey = item?.userPublicKey || item?.publicKey || item?.pubkey || item?.followedPubkey || item?.user || "";
      const address = item?.address || kaspaAddressFromPubkey(deps.engine, rowPubkey) || "";
      if (address) onChain.add(address);
    }
    onChain.delete(deps.engine.address || "");
    const before = lastChainFollowing();
    const merged = new Set(prefs.following);
    // A stale self-follow (an early build let you follow yourself) inflates your own count.
    merged.delete(deps.engine.address);
    for (const address of onChain) merged.add(address);
    // gone from the chain since the last complete read: unfollowed elsewhere
    if (before) for (const address of before) if (!onChain.has(address)) merged.delete(address);
    // this session's taps win
    for (const [address, follow] of followTapsThisSession) { if (follow) merged.add(address); else merged.delete(address); }
    merged.delete(deps.engine.address || "");
    saveChainFollowing(onChain);
    const changed = merged.size !== prefs.following.length || prefs.following.some((a) => !merged.has(a));
    if (changed) {
      prefs.following = [...merged];
      savePrefs();
      renderAll();
    }
  } catch (error) {
    followingChainSynced = false; // network miss - retry on the next feed load
    // Logged rather than swallowed: when this failed silently, the Following tab rendered
    // "Nothing here yet" with nothing anywhere saying the follow list had never loaded.
    deps.appendEngineLog?.(`KaPosts follow-list sync failed: ${userFacingError(error)}`);
  }
}

/// Asks whether anything newer than the top of the loaded feed exists, without touching what is
/// on screen.
async function checkForNewPosts() {
  if (!deps || checkingForNewPosts || feedLoading || !remotePosts.length) return;
  // Down, the block stream brings what's new (mergeLivePosts), and a saved page has nothing newer.
  if (kaPostIndexerIsDown()) return;
  const source = feedSourceFor(activeFeedTab);
  if (source !== loadedFeedSource) return;
  // The source alone is not enough: once the new account's first page is in after a switch, the
  // source reads the same again ("following" for both, with the other wallet's follows), and a
  // reload keeps it too. The feed generation moves on every reload, tab switch and account reset;
  // the owner pins the account.
  const generation = feedGeneration;
  const owner = accountGuard(() => deps?.engine?.address);
  checkingForNewPosts = true;
  try {
    const result = await fetchFeedPage(null);
    // The feed may have been refreshed or switched while this was in flight.
    if (source !== loadedFeedSource || feedLoading || generation !== feedGeneration || !owner.still()) return;
    const known = new Set(remotePosts.map((post) => post.remoteId).filter(Boolean));
    // Page one against what is on screen, muted and blocked authors left out: the pill never
    // counts a post it would not show (iOS checkForNewPosts).
    const fresh = result.posts
      .map(mapRemotePost)
      .filter(Boolean)
      .filter((post) => post.remoteId && !known.has(post.remoteId) && !isHiddenAuthor(post.posterAddress));
    if (fresh.length) {
      pendingNewPostsHaveGap = feedPageLeavesGap(result.posts, result.pagination, known);
      pendingNewPosts = fresh;
      renderAll();
    }
  } catch { /* the next tick asks again; a missed check costs nothing */ }
  finally {
    checkingForNewPosts = false;
  }
}

/// Folds the held-back posts into the feed and goes back to the top.
function showPendingNewPosts() {
  if (!pendingNewPosts.length) return;
  // The whole page was new: posts between it and the feed were never fetched (iOS ee5ec98). The
  // flag stays until the reload lands, so a failed one can't splice on the next click.
  if (pendingNewPostsHaveGap) {
    kapostsScrollEl()?.scrollTo({ top: 0, behavior: "smooth" });
    loadFeed();
    return;
  }
  const known = new Set(remotePosts.map((post) => post.remoteId).filter(Boolean));
  remotePosts = [...pendingNewPosts.filter((post) => !known.has(post.remoteId)), ...remotePosts];
  pendingNewPosts = [];
  renderAll();
  kapostsScrollEl()?.scrollTo({ top: 0, behavior: "smooth" });
}

/// Only while the feed is actually on screen, the way iOS ties its check to the view's lifetime -
/// nothing polls in the background for a tab nobody is looking at.
function startNewPostsCheck() {
  if (newPostsCheckTimer) return;
  newPostsCheckTimer = window.setInterval(() => {
    if (document.hidden) return;
    checkForNewPosts();
  }, NEW_POSTS_CHECK_INTERVAL_MS);
}

function stopNewPostsCheck() {
  if (!newPostsCheckTimer) return;
  window.clearInterval(newPostsCheckTimer);
  newPostsCheckTimer = null;
}

function newPostsPillHtml() {
  if (!pendingNewPosts.length) return "";
  const count = pendingNewPosts.length;
  // Floating over the feed, not a row in it (iOS overlay): a reader scrolled past a row would never
  // learn there is anything new. The zero-height sticky holder keeps it at the top of the screen.
  return `<div class="kaposts-new-pill-holder"><button class="kaposts-new-pill" type="button" data-kaposts-show-new>`
    + `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>`
    + `<span>${count === 1 ? "Show 1 new post" : `Show ${count} new posts`}</span></button></div>`;
}

async function loadFeed() {
  if (kapostsUnavailableHere()) { renderKaPostsUnavailable(); return; }
  syncFollowingFromChain();
  // The KaPosts tab can be clicked before initKaPosts has run (startup awaits storage/engine
  // first) — deps is still null then, and every deps.* access below would throw.
  if (!deps) return;
  const generation = ++feedGeneration; // any in-flight page from the previous tab is now stale
  // What's on screen, if it's this same feed: an outage read adds to it rather than replacing it.
  const sameFeedOnScreen = loadedFeedSource === feedSourceFor(activeFeedTab);
  clearPagerSentinel("feed");
  feedPager = makePager();
  // The page being fetched owns the footer's spinner (iOS feedPage.isLoading): "Loading more..."
  // under the posts already on screen, a spinner under the empty state when there are none.
  feedPager.loading = true;
  loadedFeedSource = feedSourceFor(activeFeedTab);
  feedLoading = true;
  feedError = null;
  renderStatus();
  renderFeed();
  let loaded = false;
  try {
    const result = await fetchFeedPage(null);
    if (generation !== feedGeneration) return;
    const page = result.posts.map(mapRemotePost).filter(Boolean);
    if (result.outage) {
      // Saved or chain rows can be older than the screen, and this load doesn't count as one:
      // the indexer, when it's back, has the final word.
      remotePosts = applyLiveAmendments(mergeOutageRows(sameFeedOnScreen ? remotePosts : [], page));
      if (!sameFeedOnScreen) { pendingNewPosts = []; pendingNewPostsHaveGap = false; }
      seedPager(feedPager, result.posts, null);
    } else {
      remotePosts = carryingUnsentComments(remotePosts, page);
      refreshPinnedPosts(remotePosts);
      // A refresh just delivered whatever the pill was offering.
      pendingNewPosts = [];
      pendingNewPostsHaveGap = false;
      seedPager(feedPager, result.posts, result.pagination);
      loaded = true;
      // A refresh re-arms Popular's deep sweep: the window it ranked was just thrown away. One
      // running now goes again once it ends (KaPost b78fdb0).
      popularSweptAt = 0;
      if (popularDeepening) popularSweepRearm = true;
    }
  } catch (error) {
    if (generation !== feedGeneration) return;
    feedError = userFacingError(error);
    // A failed refresh keeps whatever is already on screen, and the footer offers the retry
    // (iOS KaPostsLoadMoreFooter: "Couldn't load more" / the reason / "Tap to retry").
    feedPager.loading = false;
    feedPager.error = feedError;
    deps.appendEngineLog?.(`KaPosts feed load failed: ${feedError}`);
  } finally {
    if (generation === feedGeneration) {
      feedLoading = false;
      if (loaded) lastFeedLoadAt = Date.now();
      renderStatus();
      renderFeed({ resetScroll: loaded });
    }
  }
}

// Popular ranks over a real window of history, not over whatever page one happened to hold:
// with one page loaded, "most popular" meant "the most-liked of the last few dozen posts", and
// a genuinely big post from last week never appeared. Sweeps up to POPULAR_RANKING_DEPTH posts
// (or POPULAR_SWEEP_MAX_PASSES pager runs - a muted stretch of history can return two visible
// rows for a whole pass, so depth alone is not a bound) before trusting its own order. Runs only
// while Popular is on screen; a tab switch bumps feedGeneration, which this checks between passes.
const POPULAR_RANKING_DEPTH = 300;
const POPULAR_SWEEP_MAX_PASSES = 4;
let popularDeepening = false;
// Popular's row order while a sweep runs (ids), or null (KaPost b78fdb0).
let popularOrderHold = null;
// A refresh during a sweep: one more sweep once this one ends (KaPost b78fdb0).
let popularSweepRearm = false;
/** Where the sweep may run (KaPost b78fdb0): with Popular open, or in the background on the Feed
 *  tab when the connection isn't metered - only while the feed is on screen. */
function popularSweepAllowed() {
  if (!feedEl || feedEl.getClientRects().length === 0 || document.visibilityState === "hidden") return false;
  if (activeFeedTab === "popular") return true;
  if (activeFeedTab !== "feed") return false;
  const connection = navigator.connection;
  return !(connection && (connection.saveData || connection.type === "cellular"));
}
async function deepenPopularRanking() {
  if (popularDeepening) { popularSweepRearm = true; return; }
  if (!popularSweepAllowed() || !feedPager) return;
  // At most once per staleness window unless page one was refreshed in between (iOS
  // FeedLoadGates.popularSweptAt): a heavily filtered stretch of history never reaches the depth,
  // and every return to the tab would otherwise re-spend the whole request budget chasing it.
  if (popularSweptAt && Date.now() - popularSweptAt < FEED_STALE_AFTER_MS) return;
  popularSweptAt = Date.now();
  popularDeepening = true;
  popularSweepRearm = false;
  if (activeFeedTab === "popular") popularOrderHold = visibleFeedPosts().map((p) => p.id);
  let finished = false;
  try {
    let passes = 0;
    while (remotePosts.length < POPULAR_RANKING_DEPTH && passes < POPULAR_SWEEP_MAX_PASSES) {
      passes += 1;
      const generation = feedGeneration;
      if (!popularSweepAllowed() || !feedPager.hasMore || feedPager.stalled || feedPager.error) {
        // the end of history is a finished sweep; a tab switch or a failing page cuts it short
        finished = popularSweepAllowed() && !feedPager.stalled && !feedPager.error;
        return;
      }
      if (feedPager.loading) return;
      const before = remotePosts.length;
      await loadMoreFeed();
      if (generation !== feedGeneration) return;
      if (remotePosts.length <= before) { finished = true; return; } // a pass that added nothing would loop forever
    }
    finished = true;
  } finally {
    popularDeepening = false;
    const wasHeld = popularOrderHold != null;
    popularOrderHold = null;
    // cut short (a tab switch, a refresh, the screen going away): the next chance sweeps again
    if (!finished) popularSweptAt = 0;
    // the order is only right once the whole window is in: ranked once, now
    if (wasHeld && activeFeedTab === "popular") renderFeed();
    if (popularSweepRearm) { popularSweepRearm = false; popularSweptAt = 0; deepenPopularRanking(); }
  }
}

/** Sentinel hit at the bottom of the feed — keeps paging until ~a screenful is visible. */
function loadMoreFeed() {
  if (!deps || !feedPager) return;
  const generation = feedGeneration;
  const pager = feedPager; // a tab switch swaps the module-level one out from under us
  return runPager(pager, {
    fetchPage: async (before, limit) => {
      const result = await fetchFeedPage(before, limit);
      return { items: result.posts, pagination: result.pagination };
    },
    absorb: (fresh) => {
      const mapped = fresh.map(mapRemotePost).filter(Boolean);
      const known = new Set(remotePosts.map((post) => post.remoteId));
      const added = mapped.filter((post) => post.remoteId && !known.has(post.remoteId));
      remotePosts = [...remotePosts, ...added];
      const rendered = appendFeedRows(); // mute/block + Following-list filtering happens here
      return rendered;
    },
    isStale: () => generation !== feedGeneration,
    onUpdate: () => {
      if (generation === feedGeneration) mountPagerSentinel("feed", feedEl, pager, loadMoreFeed);
    },
  });
}

/** Interleaves session posts into the remote feed, newest first (iOS 77c2a89 mergeNewestFirst).
 *  The remote list keeps the server's order exactly; each local post goes in just above the first
 *  remote post older than it, and one older than the whole loaded window goes last. They used to
 *  be stacked on top, which pinned a just-sent post above everything posted after it. */
function mergeNewestFirst(local, remote) {
  if (!local.length) return remote;
  const localSorted = [...local].sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
  const merged = [];
  let li = 0;
  for (const post of remote) {
    while (li < localSorted.length && Number(localSorted[li].timestamp || 0) >= Number(post.timestamp || 0)) {
      merged.push(localSorted[li]);
      li += 1;
    }
    merged.push(post);
  }
  for (; li < localSorted.length; li += 1) merged.push(localSorted[li]);
  return merged;
}

function visibleFeedPosts() {
  const unhidden = mergeNewestFirst(
    localPosts,
    remotePosts.filter((r) => !localPosts.some((l) => l.remoteId && l.remoteId === r.remoteId)),
  ).filter((p) => !isHiddenAuthor(p.posterAddress));
  // Reposts drawn as X draws them (K 1d15c7e6), after Following's filter: there the reposter is who you follow.
  if (activeFeedTab === "following") return presentedReposts(unhidden.filter((p) => prefs.following.includes(p.posterAddress)));
  const combined = presentedReposts(unhidden);
  if (activeFeedTab === "popular") {
    // While the sweep ranks a deeper window, the order on screen holds (KaPost b78fdb0): its rows
    // stay where they are, showing their live posts (a deleted, muted or blocked one drops out),
    // and anything new goes at the end. It re-ranks once, when the sweep ends.
    if (popularOrderHold) {
      const byId = new Map(combined.map((p) => [p.id, p]));
      const held = popularOrderHold.map((id) => byId.get(id)).filter(Boolean);
      const heldIds = new Set(popularOrderHold);
      return [...held, ...combined.filter((p) => !heldIds.has(p.id))];
    }
    return [...combined].sort((a, b) => engagementScore(b) - engagementScore(a));
  }
  return combined;
}

// Tree helpers (posts + nested comments)
function allPostLists() {
  const extra = [];
  for (const panel of openPanels()) {
    if (panel.type === "profile") extra.push(...(panel.posts || []), ...(panel.replies || []));
  }
  // last, so a list's own copy is found first: reposted posts' fetched copies and stand-ins (K 1d15c7e6)
  return [...localPosts, ...remotePosts, ...myContentPosts, ...extra, ...repostOriginals.values(), ...repostStandIns.values()];
}

/**
 * Depth-first lookup over every collection that can hold a post node. Thread-chain copies are
 * searched LAST (iOS findPost): segments beyond the first live ONLY in threadChains, and
 * without that fallback a like/bookmark tap on a chain segment resolved to nothing at all.
 */
/** The posts a thread was opened on, findable while they show (K e15d1503 pinOpenedPost): one was found in a feed or a
 *  profile's list, and a reload of that list replaced it, so the thread read "This post could not be loaded" (a
 *  notification's first click). Searched last; emptied on an account switch; the 50 latest. */
const openedPosts = new Map();
function pinOpenedPost(post) {
  if (!post?.id) return;
  // pins go once their post is off every thread stack (K audit 2026-12-06 L22)
  for (const id of [...openedPosts.keys()]) if (!threadStack.includes(id)) openedPosts.delete(id);
  openedPosts.delete(post.id);
  openedPosts.set(post.id, post);
  while (openedPosts.size > 50) openedPosts.delete(openedPosts.keys().next().value);
}

/** A reload's fresh copies bring their counts (likes, reposts, tips, and yours) into the pinned ones, which keep their
 *  replies: the open thread kept the counts from when it opened (audit 2026-12-07 M12). */
function refreshPinnedPosts(list) {
  if (!openedPosts.size && !localPosts.length) return;
  // a post made since K opened keeps its own card: its likes, reposts, tips and replies stood still until the page was
  // reloaded (K 38e3570e, audit 2026-12-28 M13)
  const own = new Map(localPosts.filter((post) => post.remoteId).map((post) => [post.remoteId, post]));
  for (const fresh of list || []) {
    const mine = own.get(fresh?.remoteId);
    if (mine && mine !== fresh) {
      for (const key of ["tips", "remoteReplyCount"]) mine[key] = fresh[key] ?? mine[key];
      if (fresh.poll) mine.poll = fresh.poll;
      // one just tapped here isn't in the reload yet
      for (const [count, byMe] of [["likes", "likedByMe"], ["dislikes", "dislikedByMe"], ["reposts", "repostedByMe"]]) if (count === "reposts" ? !mine[byMe] || fresh[count] >= mine[count] : Boolean(mine[byMe]) === Boolean(fresh[byMe])) mine[count] = fresh[count];
    }
    const pinned = openedPosts.get(fresh?.id);
    if (!pinned || pinned === fresh) continue;
    for (const [key, value] of Object.entries(fresh)) if (key !== "comments" && value !== undefined) pinned[key] = value;
  }
}

function findPostWhere(match) {
  const search = (list) => {
    for (const post of list || []) {
      if (match(post)) return post;
      const hit = search(post.comments);
      if (hit) return hit;
    }
    return null;
  };
  const hit = search(allPostLists());
  if (hit) return hit;
  for (const chain of threadChains.values()) {
    const chainHit = search(chain);
    if (chainHit) return chainHit;
  }
  return search([...openedPosts.values()]);
}

function findPost(id) {
  // the open post's pinned copy wins while it's on the thread stack: it holds the replies fetched for it, and a feed
  // reload's copy has none (K audit 2026-12-06 M15)
  if (threadStack.includes(id) && openedPosts.has(id)) return openedPosts.get(id);
  return findPostWhere((post) => post.id === id);
}

/**
 * Applies `transform` to EVERY node carrying this id, in every collection and at any depth
 * (iOS mutatePost). Remote ids are a stable hash of the txid, so one post routinely exists as
 * several DISTINCT objects at once — a feed row, a comment nested under its parent, and a
 * thread-chain segment. Stopping at the first match updated whichever twin the search order
 * hit first, so a like/dislike/repost/bookmark made inside an open thread landed on the feed
 * twin and the thread kept rendering the untouched node until it was closed and reopened.
 * Nodes are de-duplicated by OBJECT identity: the same object can be reachable through two
 * lists (a chain segment is also its parent's comment), and a counter must not be bumped twice.
 */
function mutatePost(id, transform) {
  const visited = new Set();
  const walk = (list) => {
    for (const post of list || []) {
      if (!post || visited.has(post)) continue;
      visited.add(post);
      if (post.id === id) transform(post);
      walk(post.comments);
    }
  };
  walk(allPostLists());
  // The open thread's "Thread" section renders from threadChains copies, so sweep them too.
  for (const chain of threadChains.values()) walk(chain);
  // and the feed set aside, so a like or bookmark made here shows when it comes back (K 01f71184)
  for (const stashed of stashedFeeds.values()) walk(stashed.posts);
  // and the posts a thread was opened on, so the open one stays current through a reload (K e15d1503)
  walk([...openedPosts.values()]);
}

/// Every copy of every row whose Repost stands for `subjectId` (K 217f59ed): the post itself and plain reposts of it.
function mutateRepostSubject(subjectId, transform) {
  const ids = new Set();
  const visited = new Set();
  const walk = (list) => {
    for (const post of list || []) {
      if (!post || visited.has(post)) continue;
      visited.add(post);
      if (repostSubject(post)?.id === subjectId) ids.add(post.id);
      walk(post.comments);
    }
  };
  walk(allPostLists());
  for (const chain of threadChains.values()) walk(chain);
  for (const stashed of stashedFeeds.values()) walk(stashed.posts);
  walk([...openedPosts.values()]);
  for (const id of ids) mutatePost(id, transform);
}

/// Every copy of a post by its id on chain: one you posted this session and the same post read from the network have two ids
/// here (K 712ac6ae mutatePosts(remoteId:)).
function mutatePostsByRemoteId(remoteId, transform) {
  const ids = new Set();
  const visited = new Set();
  const walk = (list) => {
    for (const post of list || []) {
      if (!post || visited.has(post)) continue;
      visited.add(post);
      if (remoteId && post.remoteId === remoteId) ids.add(post.id);
      walk(post.comments);
    }
  };
  walk(allPostLists());
  for (const chain of threadChains.values()) walk(chain);
  for (const stashed of stashedFeeds.values()) walk(stashed.posts);
  walk([...openedPosts.values()]);
  for (const id of ids) mutatePost(id, transform);
}

function findPostByRemoteId(remoteId) {
  return findPostWhere((post) => post.remoteId === remoteId);
}

/// Everything bookmarked, posts and their comments alike, newest first (iOS bookmarkedPosts:
/// posts + their comments). One row per post: the same post can sit in several loaded lists.
function bookmarkedPostsAndComments() {
  const seen = new Set();
  const out = [];
  for (const post of allPostLists()) {
    for (const entry of [post, ...(post.comments || [])]) {
      if (!entry?.bookmarkedByMe || isHiddenAuthor(entry.posterAddress) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
    }
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/** Widens the resolution pool without dropping what it already holds (dedupe by txid). */
function mergeIntoResolutionPool(mapped) {
  const known = new Set(myContentPosts.map((post) => post.remoteId).filter(Boolean));
  const fresh = (mapped || []).filter((post) => post.remoteId && !known.has(post.remoteId));
  if (fresh.length) myContentPosts = [...myContentPosts, ...fresh];
}

/**
 * Own posts + replies into the resolution pool. Deep-link/notification targets are usually
 * YOUR content, which lives outside the feed window, and a reply notification's PARENT
 * always is. Returns false when there is nothing to fetch with.
 */
async function loadOwnContentIntoResolutionPool() {
  const pubkey = safeRequesterPubkey();
  if (!pubkey) return false;
  try {
    const [ownPosts, ownReplies] = await Promise.all([
      fetchUserPosts({ engine: deps.engine, pubkey }),
      fetchUserReplies({ engine: deps.engine, pubkey }).catch(() => ({ posts: [] })),
    ]);
    mergeIntoResolutionPool([...ownPosts.posts, ...ownReplies.posts].map(mapRemotePost).filter(Boolean));
    return true;
  } catch (error) {
    deps.appendEngineLog?.(`KaPost own-content fetch failed: ${error.message}`);
    return false;
  }
}

/**
 * A resolved deep-link/notification target that is itself a REPLY opens its PARENT's thread —
 * the post that was replied to on top, the reply itself scrolled into view below — instead of
 * presenting the bare reply as a context-free thread root (iOS openResolvedPost). The parent
 * resolves from what is already loaded, then from own posts+replies; when it still cannot be
 * found, the reply's own thread opens as before.
 */
// Ancestor chains from get-thread, keyed by the post's txid and held root first.
//
// Desktop's upward context used to be the navigation stack - i.e. only what you had tapped
// through to get here - so a reply opened from a profile, a link or a notification had nothing
// above it at all, and no way to reach the post it answered.
const fetchedAncestors = new Map();
/// Posts whose long text the reader expanded in place (Show more), by local id.
const expandedPostIds = new Set();
/// Comments whose reply chain is expanded inline in the thread, by local id.
const expandedCommentIds = new Set();
/// Pulls one comment's replies into its own comments array, for inline expansion, from page one
/// of its own pager (iOS expandReplies -> loadThreadReplies(reset: true), keyed by the comment's
/// id like every thread page). The pager is what lets the expander say which state it is in -
/// "Loading replies...", the failure with Retry, or "No replies" - and lets a long chain page on.
///
/// Reading a conversation used to mean opening each reply as its own thread and tapping Back for
/// every level; expanding in place keeps you where you are.
async function loadCommentReplies(comment) {
  if (!comment?.remoteId) return;
  // A page one still in flight for this comment blocks a second - unless navigation made it
  // stale, when it will never land here and would hold "View replies" dead (audit 2026-11-27).
  const current = threadPagers.get(comment.id);
  if (current?.loading && !threadFirstPageStale(current)) return;
  const pager = makePager({ pageSize: PAGER_THREAD_PAGE_SIZE });
  pager.loading = true;
  const generation = threadGeneration;
  pager.firstPageGeneration = generation;
  threadPagers.set(comment.id, pager);
  renderThread();
  try {
    const page = await fetchReplies({ engine: deps.engine, postId: comment.remoteId, limit: PAGER_THREAD_PAGE_SIZE });
    if (generation !== threadGeneration || threadPagers.get(comment.id) !== pager) { letThreadPagerGo(comment.id, pager); return; }
    const replies = (page?.posts || []).map(mapRemotePost).filter(Boolean);
    seedPager(pager, page?.posts, page?.pagination);
    mutatePost(comment.id, (target) => {
      const known = new Set(target.comments.map((entry) => entry.remoteId).filter(Boolean));
      target.comments = [...target.comments, ...replies.filter((reply) => !known.has(reply.remoteId))];
    });
  } catch (error) {
    if (generation !== threadGeneration || threadPagers.get(comment.id) !== pager) { letThreadPagerGo(comment.id, pager); return; }
    pager.loading = false;
    pager.firstPageGeneration = null;
    pager.error = userFacingError(error);
  }
  renderThread();
}

/// A thread or comment pager whose page one is still marked loading by a load that navigation
/// made stale (a newer thread generation): that load returns early and never clears it, so the
/// list would say "Loading..." forever and refuse to load again (audit 2026-11-27).
function threadFirstPageStale(pager) {
  return Boolean(pager?.loading && pager.firstPageGeneration != null && pager.firstPageGeneration !== threadGeneration);
}

/// A page one that came back stale lets go of the pager it was filling - if it is still the one
/// stored - so the thread or comment loads afresh when it is shown again (resumeRevealedThread,
/// a tap on View replies) instead of keeping a spinner nothing will stop.
function letThreadPagerGo(id, pager) {
  if (threadPagers.get(id) === pager) threadPagers.delete(id);
}

/// The thread Back revealed (or that is on top again after one was removed): whatever its page one
/// or its expanded comments' page ones lost to navigation loads again. A thread whose page did land
/// keeps it and its cursor, as before.
function resumeRevealedThread() {
  const id = threadStack[threadStack.length - 1];
  const post = id != null ? findPost(id) : null;
  if (!post?.remoteId) return;
  const pager = threadPagers.get(post.id);
  if (!pager || threadFirstPageStale(pager)) {
    loadThreadFirstPage(post, null).catch(() => {});
    return;
  }
  reloadExpandedReplies(post, { all: false });
}

/// The expanded comments of the open thread `post` that need their replies again: every one when
/// the thread's page one was just replaced (`all` - the fresh rows carry no nested replies), else
/// only those whose own page one never landed.
function reloadExpandedReplies(post, { all }) {
  const fresh = findPost(post.id) || post;
  for (const comment of fresh.comments || []) {
    if (!comment?.remoteId || !expandedCommentIds.has(comment.id)) continue;
    const pager = threadPagers.get(comment.id);
    if (!all && pager && !threadFirstPageStale(pager)) continue;
    if (all && pager?.loading && !threadFirstPageStale(pager)) continue; // already loading for this thread
    threadPagers.delete(comment.id);
    loadCommentReplies(comment);
  }
}

/// The next page of an expanded comment's inline chain (its footer sentinel).
function loadMoreCommentReplies(commentId) {
  const comment = findPost(commentId);
  const pager = threadPagers.get(commentId);
  if (!comment?.remoteId || !pager) return;
  return runPager(pager, {
    fetchPage: async (before, limit) => {
      const result = await fetchReplies({ engine: deps.engine, postId: comment.remoteId, limit, before });
      return { items: result.posts, pagination: result.pagination };
    },
    absorb: (fresh) => {
      const mapped = fresh.map(mapRemotePost).filter(Boolean);
      let added = 0;
      mutatePost(commentId, (p) => {
        const known = new Set(p.comments.map((c) => c.remoteId).filter(Boolean));
        const rows = mapped.filter((reply) => reply.remoteId && !known.has(reply.remoteId));
        p.comments = [...p.comments, ...rows];
        added = Math.max(added, rows.filter((reply) => !isHiddenAuthor(reply.posterAddress)).length);
      });
      renderThread();
      return added;
    },
    // Stale once this pager is replaced or dropped (every navigation that retires thread cursors
    // clears or replaces it), not on any newer thread generation: a quoted post opened and Back
    // while a page was in flight used to drop the page and leave "Loading more..." on screen.
    isStale: () => threadPagers.get(commentId) !== pager || !expandedCommentIds.has(commentId),
    onUpdate: () => renderThread(),
  });
}

/// One post from the indexer by txid, mapped and merged into the resolution pool so every later
/// findPostByRemoteId resolves it.
async function indexerPost(txId) {
  const { raw } = await askForPost(txId);
  const mapped = raw ? mapRemotePost(raw) : null;
  if (mapped) mergeIntoResolutionPool([mapped]);
  return mapped;
}
/** `{ raw, isMissing }`: the indexer's own row, and whether it answered that there's no such post (never a read that failed). */
async function askForPost(txId, { requesterPubkey = null } = {}) {
  if (!txId) return { raw: null, isMissing: false };
  try { return { raw: await fetchPost({ engine: deps.engine, id: String(txId), requesterPubkey }), isMissing: false }; }
  catch (error) { return { raw: null, isMissing: error?.apiCode === "NOT_FOUND" }; }
}
/** Minutes old, or not in a block yet: the indexer may not have read it, so its "no such post" isn't a delete. */
const CHAIN_POST_NEW_MS = 10 * 60_000;
const isNewChainPost = (record) => !record.blockTimeMillis || Date.now() - record.blockTimeMillis < CHAIN_POST_NEW_MS;
/** A post's own transaction, or null for one the indexer says isn't there: deleted by its author, which the chain never shows
 *  (K 2027-01-01). `isMissing` when the caller has asked already. */
async function chainRecordUnlessDeleted(txId, isMissing = null) {
  const [missing, record] = await Promise.all([isMissing ?? askForPost(txId).then((answer) => answer.isMissing), fetchChainPost(txId)]);
  return record && (!missing || isNewChainPost(record)) ? record : null;
}
/** A post by its id, `{ post, isGone }`: the indexer's, else the chain's own; `isGone` once the indexer has said there's no such
 *  post and it isn't minutes old. */
async function lookUpPost(txId) {
  const { raw, isMissing } = await askForPost(txId);
  if (raw) {
    const post = mapRemotePost(raw);
    if (post) mergeIntoResolutionPool([post]);
    return { post, isGone: !post };
  }
  const post = await chainPost(txId, { isMissing }).catch(() => null);
  return { post, isGone: isMissing && !post };
}

/// The chain itself, for a post the indexer does not serve (iOS KaPostChainReader): published
/// seconds ago, or older than the window. Engagement counts are unknown from here; a quoted
/// post is read with a second chain read.
async function chainPost(txId, { isMissing = false } = {}) {
  const record = await chainRecordUnlessDeleted(txId, isMissing);
  if (!record) return null;
  const address = kaspaAddressFromPubkey(deps.engine, record.authorPubkey);
  if (!address) return null;
  let quoted = null;
  if (record.action === "quote" && record.referencedId) {
    const q = await chainRecordUnlessDeleted(record.referencedId);
    const qAddress = q ? kaspaAddressFromPubkey(deps.engine, q.authorPubkey) : null;
    if (q && qAddress) quoted = { remoteId: q.txId, text: q.message, posterAddress: qAddress, timestamp: q.blockTimeMillis, posterPubkey: q.authorPubkey };
  }
  const post = {
    id: `remote-${record.txId}`, remoteId: record.txId, posterPubkey: record.authorPubkey, posterAddress: address,
    text: record.message, timestamp: record.blockTimeMillis || Date.now(),
    likes: 0, dislikes: 0, reposts: 0, likedByMe: false, dislikedByMe: false, repostedByMe: false,
    remoteReplyCount: 0, comments: [], quoted,
    parentRemoteId: record.action === "reply" ? record.referencedId : null,
    delivery: "sent", editedAt: null, sentAt: null, poll: null,
  };
  // Real numbers and this viewer's own votes from get-post-engagement, which answers for any post
  // id, instead of a row of zeros (iOS chainEngagement). A quote counts as a repost.
  try {
    const { engagement } = await fetchPostEngagement({ engine: deps.engine, postId: record.txId });
    const me = String(safeRequesterPubkey() || "").toLowerCase();
    const isRepost = (entry) => entry?.kind === "repost" || entry?.kind === "quote";
    const mine = (entry) => Boolean(me) && String(entry?.actorPubkey || "").toLowerCase() === me;
    post.likes = engagement.filter((entry) => entry?.kind === "upvote").length;
    post.dislikes = engagement.filter((entry) => entry?.kind === "downvote").length;
    post.reposts = engagement.filter(isRepost).length;
    post.likedByMe = engagement.some((entry) => entry?.kind === "upvote" && mine(entry));
    post.dislikedByMe = engagement.some((entry) => entry?.kind === "downvote" && mine(entry));
    post.repostedByMe = engagement.some((entry) => isRepost(entry) && mine(entry));
  } catch { /* the counts stay at zero */ }
  // Replace rather than duplicate, so a like made in the thread lands on one node.
  myContentPosts = myContentPosts.filter((entry) => entry.remoteId !== post.remoteId);
  mergeIntoResolutionPool([post]);
  return post;
}

/// The complete chain above a post, fetched once per post and rendered as real cells.
async function loadAncestorsFor(post) {
  const remoteId = post?.remoteId;
  if (!remoteId || !post.parentRemoteId || fetchedAncestors.has(remoteId)) return;
  // Claimed before the await: renderThread runs many times while this is in flight, and each
  // would otherwise start its own fetch of the same chain.
  fetchedAncestors.set(remoteId, []);
  try {
    const { ancestors } = await fetchThread({ engine: deps.engine, id: remoteId });
    const mapped = (ancestors || []).map(mapRemotePost).filter(Boolean);
    if (!mapped.length) return;
    mergeIntoResolutionPool(mapped);
    fetchedAncestors.set(remoteId, mapped);
    renderThread();
  } catch {
    // Unclaimed, so opening the post again retries rather than showing no context forever.
    fetchedAncestors.delete(remoteId);
  }
}

/// Who holds this comment, at any depth (iOS findParent(ofCommentId:)).
/** A page-one reset replaces its rows, whose comment trees only this device has: this carries over
 *  the replies that aren't on chain yet, pending or failed, with the replies above them (iOS ee5ec98). */
export function carryingUnsentComments(old, fresh) {
  const previous = new Map((old || []).map((post) => [post.id, post]));
  const unsentOf = (post) => (post.comments || []).flatMap((comment) => {
    if (!comment.remoteId) return [comment];
    const below = unsentOf(comment);
    return below.length ? [{ ...comment, comments: below }] : [];
  });
  return fresh.map((post) => {
    const prior = previous.get(post.id);
    const unsent = prior ? unsentOf(prior) : [];
    return unsent.length ? { ...post, comments: [...unsent, ...(post.comments || [])] } : post;
  });
}

function findParentOf(id) {
  const search = (list) => {
    for (const post of list || []) {
      if ((post.comments || []).some((comment) => comment.id === id)) return post;
      const hit = search(post.comments);
      if (hit) return hit;
    }
    return null;
  };
  return search(allPostLists());
}

/// The chain above `post` from what is in memory, oldest first, for when get-thread has not
/// answered (a session post, or the moment before the fetch lands) - iOS walkAncestorChain: the
/// levels walked down through (trusted only when the last of them really holds this post), then
/// the loaded tree upward from the oldest of those, at most eight hops.
function walkAncestorChain(post) {
  let walked = threadStack.slice(0, -1).map((id) => findPost(id)).filter(Boolean);
  const last = walked[walked.length - 1];
  if (last && findParentOf(post.id)?.id !== last.id && !(last.comments || []).some((c) => c.id === post.id)) {
    walked = [];
  }
  const above = [];
  let cursor = walked[0] || post;
  for (let hops = 0; cursor && hops < 8; hops += 1) {
    const parent = findParentOf(cursor.id);
    if (!parent) break;
    // A cycle would hang the view rather than merely look wrong.
    if (above.some((entry) => entry.id === parent.id) || walked.some((entry) => entry.id === parent.id)) break;
    above.push(parent);
    cursor = parent;
  }
  return [...above.reverse(), ...walked];
}

/// Own posts and replies, unless they were loaded within the staleness window (iOS
/// reloadMyProfileIfStale). Returns whether it fetched.
let ownContentLoadedAt = 0;
async function reloadOwnContentIfStale() {
  if (ownContentLoadedAt && Date.now() - ownContentLoadedAt < FEED_STALE_AFTER_MS) return false;
  const loaded = await loadOwnContentIntoResolutionPool();
  if (loaded) ownContentLoadedAt = Date.now();
  return loaded;
}

/**
 * A resolved deep-link/notification target that is itself a REPLY opens its PARENT's thread -
 * the post that was replied to on top, the reply scrolled into view below and spliced into the
 * comments when the indexer has not caught up on it yet (iOS openResolvedPost). The parent
 * resolves from what is loaded, then own posts+replies, then the indexer, then its own
 * transaction; when it still cannot be found, the reply's own thread opens.
 */
async function openResolvedPost(post, { parentRemoteIdHint = null } = {}) {
  const parentId = post.parentRemoteId || parentRemoteIdHint || null;
  // what it was opened from (the bell, search, a profile, another post) waits under it
  if (!parentId || parentId === post.remoteId) {
    openThread(post);
    return;
  }
  let parent = findPostByRemoteId(parentId);
  if (!parent && await reloadOwnContentIfStale()) parent = findPostByRemoteId(parentId);
  // Ask the indexer for the parent directly rather than hoping a feed contains it; not indexed yet, it's read off its
  // own transaction.
  if (!parent) parent = (await lookUpPost(parentId)).post;
  if (parent) openThread(parent, { scrollToRemoteId: post.remoteId, ensureComment: post });
  else openThread(post);
}

/**
 * Shared-link/notification landing, in iOS openSharedPost's order: what is loaded; page one again
 * only when nothing is loaded or it is over five minutes old (a reset throws away every page the
 * reader scrolled in); own posts+replies; the notification's author's posts+replies; the indexer's
 * single-post read; the post's own transaction. Nothing found says so, with the transaction.
 */
async function resolveAndOpenPost(txId, { parentRemoteIdHint = null } = {}) {
  let post = findPostByRemoteId(txId);
  if (!post && (remotePosts.length === 0 || Date.now() - lastFeedLoadAt >= FEED_STALE_AFTER_MS)) {
    await loadFeed();
    post = findPostByRemoteId(txId);
  }
  if (!post && await reloadOwnContentIfStale()) post = findPostByRemoteId(txId);
  if (!post) {
    // Still unresolved: the txid is usually a notification's ACTING content — someone
    // ELSE's reply/quote/mentioning post, which neither the feed window nor the own-content
    // fetch above ever returns (there is no fetch-post-by-id endpoint). The notification
    // stream knows who wrote it, so fetch THAT author's posts+replies and search those.
    try {
      const { notifications } = await fetchKaPostNotifications({ engine: deps.engine, limit: 100 });
      const n = (notifications || []).find((x) => String(x?.id || "") === String(txId));
      if (n?.userPublicKey) {
        const [theirPosts, theirReplies] = await Promise.all([
          fetchUserPosts({ engine: deps.engine, pubkey: n.userPublicKey }).catch(() => ({ posts: [] })),
          fetchUserReplies({ engine: deps.engine, pubkey: n.userPublicKey }).catch(() => ({ posts: [] })),
        ]);
        const mapped = [...theirPosts.posts, ...theirReplies.posts].map(mapRemotePost).filter(Boolean);
        // myContentPosts is purely the resolution pool behind findPostByRemoteId —
        // widening it with the actor's content is safe (nothing renders it directly).
        mergeIntoResolutionPool(mapped);
        post = findPostByRemoteId(txId);
        // For a reply notification the stream's contentId IS the parent — pass it through in
        // case the fetched mapping lost parentPostId.
        if (post && n.contentType === "reply" && n.contentId) parentRemoteIdHint = String(n.contentId);
        // A reply's own thread can open directly; but when the target still isn't
        // findable, fall back to the conversation it belongs to (the parent post) — that
        // parent IS the thread to show, so it opens as the root rather than resolving
        // one level further up.
        if (!post && n.contentId) {
          const parent = findPostByRemoteId(String(n.contentId));
          if (parent) {
            openThread(parent);
            return;
          }
        }
      }
    } catch (error) {
      deps.appendEngineLog?.(`KaPost actor-content fetch failed: ${error.message}`);
    }
  }
  // The indexer answers a single id, which is what every search above was working around. Last, the chain itself: a post the
  // indexer has not caught up on, never one its author deleted.
  let isGone = false;
  if (!post) ({ post, isGone } = await lookUpPost(txId));
  if (post) {
    await openResolvedPost(post, { parentRemoteIdHint });
  } else {
    showActionToast(isGone ? "This post isn't available. It may have been deleted." : "Post not found - it may be older than the current feed", txId);
  }
}

// ---------------------------------------------------------------------------
// 5-second undo scheduler
// ---------------------------------------------------------------------------

/** `label` overrides the key-derived toast wording (a like and an un-like share one key). `words`: what a post
 *  or a reply says, as a draft: kept until its countdown ends, so a reload or an account switch in those
 *  seconds leaves it in Drafts (K 345a03c3 KaPostsHeldPostStore, audit 2026-12-03 L11; it was lost). */
function scheduleUndoable(key, action, undo = null, label = null, words = null) {
  cancelUndoable(key);
  // KaPost Settings > Cool down before post off (iOS 4c0d5a8): no window and no Undo toast, the
  // action goes at once.
  if (deps.kaPostsCooldownEnabled?.() === false) {
    renderAll();
    action();
    return;
  }
  // The account that armed it, captured now: every submit signs with whatever key deps.engine
  // holds when the countdown ends, so a hold that outlived an account switch must not go out as
  // the new account. resetKaPostsForAccount drops every hold; this is the backstop.
  const ownedAction = kapostsOwnedAction(action, () => deps?.engine?.address, (owner) => {
    deps?.appendEngineLog?.(`KaPost ${key.split(":")[0]} dropped: armed by ${owner || "no account"}, which is no longer active`);
  });
  if (words) keepHeldWords(key, words);
  const timer = setTimeout(() => {
    pendingActions.delete(key);
    releaseHeldWords(key);
    stopTickerIfIdle();
    // Repaint every surface NOW rather than trusting the action to do it. The countdown is
    // not only a toast: pendingActionButtonHtml swaps the undo capsule in for the like/repost
    // button inside the post cell itself, so the cell has to be re-rendered for the button to
    // come back. The action re-renders at best one surface, and only after its network round
    // trip, which left a dead capsule on the cell.
    renderAll();
    ownedAction();
  }, UNDO_DELAY_MS);
  pendingActions.set(key, { deadline: Date.now() + UNDO_DELAY_MS, timer, undo, label });
  startTicker();
  renderAll();
}

function cancelUndoable(key) {
  const pending = pendingActions.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingActions.delete(key);
  releaseHeldWords(key);
  pending.undo?.();
  stopTickerIfIdle();
  renderAll();
}

function startTicker() {
  if (countdownTicker) return;
  countdownTicker = setInterval(() => {
    document.querySelectorAll("[data-kaposts-countdown]").forEach((el) => {
      const key = el.dataset.kapostsCountdown;
      const pending = pendingActions.get(key);
      if (pending) el.textContent = String(Math.max(0, Math.ceil((pending.deadline - Date.now()) / 1000)));
    });
  }, 200);
}

function stopTickerIfIdle() {
  if (pendingActions.size === 0 && countdownTicker) {
    clearInterval(countdownTicker);
    countdownTicker = null;
  }
}

// Account switch: every held post, like, repost, vote, reply, edit and delete was the previous
// account's, and its countdown would end signing with the new one's key. Dropped outright, not
// undone - see dropKaPostsHeldActions.
function dropAllUndoables() {
  dropKaPostsHeldActions(pendingActions, clearTimeout);
  stopTickerIfIdle();
}

/** The words still counting down, per account: `{ [key]: draft }`. Read into Drafts at the next load. */
const KAPOSTS_HELD_KEY = "kachat-kaposts-held-v1";
function editHeldWords(change) {
  const key = deps?.accountScopedKey?.(KAPOSTS_HELD_KEY);
  if (!key) return;
  try {
    const held = JSON.parse(localStorage.getItem(key) || "{}") || {};
    change(held);
    if (Object.keys(held).length) localStorage.setItem(key, JSON.stringify(held)); else localStorage.removeItem(key);
  } catch { /* a full quota is not worth losing the post over */ }
}
function keepHeldWords(key, { text = "", segments = [], quoteTarget = null, replyTarget = null }) {
  editHeldWords((held) => { held[key] = { id: nowId(), text, threadSegments: [...segments], ...draftSourceIds({ quoteTarget, replyTarget }), savedAt: Date.now() }; });
}
function releaseHeldWords(key) { editHeldWords((held) => { delete held[key]; }); }

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderAll() {
  renderFeed();
  renderThread();
  // an open page of posts too: a like, a deletion or a vote there showed only on the next visit, and a second click undid
  // it, paid for again. The bell, Followers and Post Activity hold no posts to act on.
  if (activePanel && panelOnTop() && !["notifications", "followList", "engagement", "tippers", "language"].includes(activePanel.type)) {
    if (activePanel.type === "search") renderSearchResults(activePanel);
    else renderPanel();
  }
  renderToasts();
}

// iOS has no feed status line: page one loading is the empty state's spinner (or the footer's
// "Loading more..." under posts already on screen), and a failed refresh is the footer's
// "Couldn't load more ... Tap to retry". The line stays hidden.
function renderStatus() {
  if (!statusEl) return;
  // The indexer is what lists posts: while it's away the feed says why it isn't complete.
  // Posts switched off: nothing reads the feed, so no outage line and no recovery probe (K e0ecf6ec)
  const down = postsFeatureOn() && !kapostsUnavailableHere() && kaPostIndexerIsDown();
  statusEl.hidden = !down;
  statusEl.textContent = down ? "Posts' server isn't answering. Showing saved posts and new ones from the network." : "";
}

/// New posts off the block stream while the indexer is down, into whichever feed is showing.
/** Edits and deletes read off the block stream during an outage, applied to the posts on screen
 *  (KaPost 369794e): a post removed or changed meanwhile doesn't stay as it was until the indexer
 *  is back. Each counts only on a post by the key that signed it; edits never on a poll. */
function applyLiveAmendments(posts) {
  const amendments = kapostLiveFeed.amendments?.();
  if (!amendments?.size) return posts;
  let changed = false;
  const out = [];
  for (const post of posts) {
    const found = post.remoteId && post.posterPubkey ? amendments.get(`${post.remoteId}|${xOnlyKey(post.posterPubkey)}`) : null;
    if (!found) { out.push(post); continue; }
    if (found.kind === "delete") { changed = true; continue; }
    if (Number(post.editedAt) >= found.timestampMs || !editAppliesTo({ timestamp: Number(post.timestamp) || 0, poll: post.poll }, found.timestampMs)) { out.push(post); continue; }
    const text = decodePostContent({ postContent: found.b64 });
    if (text == null) { out.push(post); continue; }
    out.push({ ...post, text, editedAt: found.timestampMs });
    changed = true;
  }
  return changed ? out : posts;
}
function mergeLivePosts(live) {
  if (!deps || !loadedFeedSource) return;
  // The feed set aside gets them too (K 01f71184), so it doesn't come back without them, or with a
  // post deleted meanwhile.
  for (const [source, stashed] of stashedFeeds) {
    stashed.posts = livePostsMerged(live, applyLiveAmendments(stashed.posts), source);
  }
  const amended = applyLiveAmendments(remotePosts);
  if (amended !== remotePosts) { remotePosts = amended; renderFeed(); }
  // an edit or deletion of an open post reaches its pinned copy too (audit 2026-12-07 M12)
  let pinsChanged = false;
  for (const [key, pinned] of [...openedPosts.entries()]) {
    const after = applyLiveAmendments([pinned]);
    if (after === undefined || after.length === 1 && after[0] === pinned) continue;
    pinsChanged = true;
    if (!after.length) openedPosts.delete(key);
    else Object.assign(pinned, { text: after[0].text, editedAt: after[0].editedAt });
  }
  if (pinsChanged && threadStack.length) renderThread();
  const merged = livePostsMerged(live, remotePosts, loadedFeedSource);
  if (merged === remotePosts) return;
  remotePosts = merged;
  renderFeed();
}
/** `list` with the new live posts for `source` on top, or `list` itself when none are new to it. */
function livePostsMerged(live, list, source) {
  const known = new Set(list.map((post) => post.remoteId).filter(Boolean));
  const following = new Set(prefs.following);
  const fresh = live
    .filter((post) => !post.parentPostId && !known.has(post.id))
    .map(mapRemotePost)
    .filter((post) => post && !isHiddenAuthor(post.posterAddress) && (source !== "following" || following.has(post.posterAddress)));
  if (!fresh.length) return list;
  return [...fresh.sort((a, b) => b.timestamp - a.timestamp), ...list];
}

/// The indexer went away or came back. Back, it has the final word: everything loaded during the
/// outage counts as stale, so each screen asks again.
function handleKaPostIndexerAvailability(change) {
  if (!deps || kapostsUnavailableHere() || change.key !== indexerKey(getEndpoint("kapostIndexer"))) return;
  kapostLiveFeed.setActive(deps.engine, change.down);
  renderStatus();
  if (change.down) return;
  lastFeedLoadAt = 0;
  stashedFeeds.clear(); // loaded during the outage: each source asks again
  ownContentLoadedAt = 0;
  popularSweptAt = 0;
  keptProfilePanel = null;
  keptNotificationsPanel = null;
  // The check only runs while the feed is the tab on screen; otherwise opening it reloads.
  if (newPostsCheckTimer) loadFeed();
  if (activePanel?.type === "profile") refreshProfilePanel(activePanel);
  if (activePanel?.type === "notifications") loadNotificationsFirstPage(activePanel);
}

const UNDO_ARROW_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>`;

/// A held action takes the place of its button (iOS countdownButton): the undo arrow in an
/// orange capsule, deliberately without the seconds - the ticking number belongs in the undo
/// toast. A click cancels it. Returns null when nothing is held under `key`.
function pendingActionButtonHtml(key) {
  if (!pendingActions.has(key)) return null;
  return `<button class="kaposts-action kaposts-undo-pill" type="button" data-kaposts-cancel-pending="${deps.escapeHtml(key)}" aria-label="Undo" title="Undo">${UNDO_ARROW_SVG}</button>`;
}

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

/** Escapes text and wraps URLs in clickable spans (confirmation popover on click). */
// @mention token: `@name` or `@name.kachat` by .kachat username (K bdf29425 UsernameMention, the
// shared rules in ui/username-mentions.js): at the start or after whitespace / an opening
// bracket-quote, `a-z 0-9 -`, 1-32, never part of an email. Only someone with a username can be
// @'d; `@word` that can't be one stays text. KaPost's mentions are back on (they were off from 5.2
// until mentions moved to .kachat).

// Escape a plain-text run, but wrap any @mention tokens in a highlight span first.
function escapeWithMentions(rawText) {
  const value = String(rawText || "");
  if (!MENTIONS_ENABLED) return deps.escapeHtml(value);
  let out = "";
  let last = 0;
  for (const token of mentionTokens(value)) {
    out += deps.escapeHtml(value.slice(last, token.start));
    // "@alice", never the ending, whatever the writer typed (K 522fd9f4 dropKachatEndings)
    out += `<span class="kaposts-mention" data-kaposts-mention="${deps.escapeHtml(token.name)}">${deps.escapeHtml(value.slice(token.start, token.end).replace(/\.kachat$/i, ""))}</span>`;
    last = token.end;
  }
  out += deps.escapeHtml(value.slice(last));
  return out;
}

// The owner address of an @mention token (iOS KaPostsView.mentionAddress, e493c97 IOS-068/069):
// - with the post's signed mentions (`signed`), the answer whose owner the author signed: who the
//   token meant when it was written, whoever holds the name today;
// - otherwise its .kachat owner (the only name service since 2026-11-23, K 518fdc8c).
async function mentionAddress(token, signed = [], signedForToken = null) {
  const results = (await deps.engine.resolveNameEverywhere?.(token)) || [];
  if (signed.length) {
    // on the x-only key (KaPost 369794e): an 03 key and the 02 guess an address gives are one person
    const keys = new Set(signed.map((k) => String(k).toLowerCase().slice(2)));
    const match = results.find((r) => {
      const pk = r.address ? deps.engine.kapostPubkeyForAddress?.(r.address) : null;
      return pk && keys.has(String(pk).toLowerCase().slice(2));
    });
    if (match) return match.address;
    // None is today's holder: the name changed hands since it was written. Who the author signed is opened, never today's
    // holder (K 47463893, audit 2026-12-17-2): the key signed for this token when the post makes that plain, else nothing.
    return signedForToken ? kaspaAddressFromPubkey(deps.engine, signedForToken) || null : null;
  }
  return primaryName(results)?.address || null;
}
/** The key the author signed for a post's only @mention (K keySignedForOnlyMention): one token in its text and one key of its
 *  own among the signed ones (a reply's parent poster left out); null when that isn't plain. */
function keySignedForOnlyMention(post) {
  const signed = Array.isArray(post?.mentionedPubkeys) ? post.mentionedPubkeys : [];
  if (!signed.length) return null;
  const xOnly = (key) => String(key || "").toLowerCase().slice(2);
  let parent = null;
  if (post.parentRemoteId) {
    parent = findPostByRemoteId(post.parentRemoteId)?.posterPubkey || null;
    if (!parent) return null;
  }
  if (mentionTokens(renderKaPostsMarkdown(String(post.text || "")).text).length !== 1) return null;
  const own = new Set(signed.map(xOnly).filter((key) => key !== (parent ? xOnly(parent) : null)));
  if (own.size !== 1) return null;
  const [only] = own;
  return signed.find((key) => xOnly(key) === only) || null;
}

// Resolve the @mentions in a post's text to the compressed pubkeys the indexer needs in
// mentioned_pubkeys. Each token resolves live as a .kachat name (owner address -> pubkey).
// Unresolvable tokens stay plain text.
async function mentionedPubkeysFor(text) {
  if (!MENTIONS_ENABLED) return [];
  const tokens = [];
  const seenTokens = new Set();
  // Scanned on the RENDERED text, as iOS does, so `**@alice**` still notifies alice: the mention
  // regex wants whitespace or line start before the "@", and the bold markers would hide that.
  for (const { name: token } of mentionTokens(renderKaPostsMarkdown(text).text)) {
    if (token && !seenTokens.has(token)) { seenTokens.add(token); tokens.push(token); }
  }
  if (!tokens.length) return [];
  const found = new Set();
  for (const token of tokens) {
    let pubkey = null;
    try {
      const address = await mentionAddress(token);
      // the person's real 02/03 key (KaPost 369794e), not the 02 guess the address gives: an 03
      // user was never notified
      if (address) pubkey = (await realMentionKey(address)) || deps.engine.kapostPubkeyForAddress?.(address) || null;
    } catch { /* unresolvable: plain text */ }
    if (pubkey) found.add(pubkey);
  }
  // once per person, in the order written (the engine checks again on the x-only key)
  const seen = new Set();
  return [...found].filter((k) => { const x = String(k).toLowerCase().slice(2); if (seen.has(x)) return false; seen.add(x); return true; });
}
/// The mentions for `text`, for the account `owner` took before the lookup (audit 2026-11-29, as
/// continueThread does): the lookup awaits the network, and a switch meanwhile would sign the post
/// with the new account's key. Desktop reloads on a switch, so this is the backstop K needed.
async function mentionsForOwner(text, owner) {
  const keys = await mentionedPubkeysFor(text);
  if (!owner.still()) throw kapostsAccountChangedError();
  return keys;
}
// Real mention keys, per x-only key, for this run: the lookup reads the indexer.
const realMentionKeys = new Map();
async function realMentionKey(address) {
  const guess = deps.engine.kapostPubkeyForAddress?.(address);
  if (!guess) return null;
  const xOnly = String(guess).toLowerCase().slice(2);
  if (realMentionKeys.has(xOnly)) return realMentionKeys.get(xOnly);
  const real = await resolveKaPostsPubkey(address).catch(() => null);
  if (real) setCapped(realMentionKeys, xOnly, real); // the oldest out past a few hundred (audit 2026-11-29)
  return real;
}

// Tapped @mention anywhere in KaPosts: open the profile of whoever the author signed for the
// token (the post's mentionedPubkeys, iOS e493c97 IOS-068), else its .kachat owner, at the
// resolved address (iOS 5316269) - anyone
// with a name, contact or not; never-posted owners get an honest empty profile.
// No key is handed over (iOS 474388a): the address gives only the x-only key, and a K key starts
// with 02 or 03 - the profile resolves which (XP-034), so Follow never posts for a guessed key
// (iOS 9fe4dd3). Search's open keeps its real key.
async function openMentionProfile(domain, signed = [], signedForToken = null) {
  try {
    const address = await mentionAddress(domain, signed, signedForToken);
    if (!address) { deps.showToast?.(`Couldn't resolve @${domain}.`); return; }
    openProfileFromTap(address, null);
  } catch (error) {
    deps.showToast?.(error?.message || `Couldn't resolve @${domain}.`);
  }
}

// Style classes for one markdown span. Mentions are never styled (an identity always looks the
// same), which the caller enforces by not asking for classes inside a mention.
function markdownClassList(style) {
  const classes = [];
  if (style.bold) classes.push("kaposts-md-b");
  if (style.italic) classes.push("kaposts-md-i");
  if (style.underline) classes.push("kaposts-md-u");
  if (style.strikethrough) classes.push("kaposts-md-s");
  if (style.subtext) classes.push("kaposts-md-sub");
  return classes;
}

// Post text ready to render: KaChat markdown applied (see ui/kaposts-markdown.js), bare URLs and
// @mentions made clickable. Markdown runs FIRST, because it decides what the text actually reads
// as (markers gone, bullets and numbers materialised) and the URL/mention offsets have to be into
// that string, not the source. Its spans are then layered over the same offsets.
//
// An explicit [label](url) wins over whatever the URL detector made of the same characters; a
// span crossing a mention styles the pieces either side of it, never the mention itself.
function linkifyPostText(text, { interactive = true } = {}) {
  const rendered = renderKaPostsMarkdown(String(text || ""));
  const value = rendered.text;
  if (!rendered.hasFormatting) return interactive ? linkifyPlainText(value) : deps.escapeHtml(value);

  const urls = [];
  for (const match of value.matchAll(URL_PATTERN)) {
    urls.push({ start: match.index, end: match.index + match[0].length, url: match[0] });
  }
  const mentions = [];
  for (const token of mentionTokens(value)) {
    const at = token.start;
    // A mention inside a bare URL is part of the URL, as the plain path already treats it.
    if (urls.some((u) => at >= u.start && at < u.end)) continue;
    mentions.push({ start: at, end: token.end, domain: token.name });
  }
  const boundaries = new Set([0, value.length]);
  for (const r of [...urls, ...mentions, ...rendered.spans]) { boundaries.add(r.start); boundaries.add(r.end); }
  const cuts = [...boundaries].filter((n) => n >= 0 && n <= value.length).sort((a, b) => a - b);

  let out = "";
  for (let k = 0; k + 1 < cuts.length; k += 1) {
    const a = cuts[k];
    const b = cuts[k + 1];
    if (b <= a) continue;
    const piece = deps.escapeHtml(value.slice(a, b));
    const mention = mentions.find((m) => a >= m.start && b <= m.end);
    if (mention) {
      // "@alice", never the ending, whatever the writer typed (K 522fd9f4 dropKachatEndings): the
      // mention's last piece loses ".kachat"; its link still names the username
      const shown = b === mention.end ? piece.replace(/\.kachat$/i, "") : piece;
      out += interactive && MENTIONS_ENABLED
        ? `<span class="kaposts-mention" data-kaposts-mention="${deps.escapeHtml(mention.domain.toLowerCase())}">${shown}</span>`
        : shown;
      continue;
    }
    const span = rendered.spans.find((sp) => a >= sp.start && b <= sp.end);
    const url = urls.find((u) => a >= u.start && b <= u.end);
    const classes = span ? markdownClassList(span.style) : [];
    const href = span?.style.link || url?.url || null;
    if (href && interactive) {
      out += `<span class="kaposts-link ${classes.join(" ")}" data-kaposts-link="${deps.escapeHtml(href)}">${piece}</span>`;
    } else if (href) {
      out += `<span class="kaposts-md-linktext ${classes.join(" ")}">${piece}</span>`;
    } else if (classes.length) {
      out += `<span class="${classes.join(" ")}">${piece}</span>`;
    } else {
      out += piece;
    }
  }
  return out;
}

/** A bio, always whole, its links K's own router's (K 0cfb9cd4 ProfileBioText, owner 2026-12-25). */
function linkifyBio(bio) {
  const text = String(bio);
  let html = "", last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(/[),.;:!?\]]+$/, ""), shown = deps.escapeHtml(url);
    html += `${deps.escapeHtml(dropMentionEndings(text.slice(last, match.index)))}<span class="kaposts-link" role="link" tabindex="0" data-kaposts-bio-link="${shown}">${shown}</span>`;
    last = match.index + url.length;
  }
  return html + deps.escapeHtml(dropMentionEndings(text.slice(last)));
}

// The pre-markdown path, kept for the overwhelmingly common plain post: URLs and mentions only.
function linkifyPlainText(value) {
  let result = "";
  let last = 0;
  for (const match of value.matchAll(URL_PATTERN)) {
    result += escapeWithMentions(value.slice(last, match.index));
    const url = match[0];
    result += `<span class="kaposts-link" data-kaposts-link="${deps.escapeHtml(url)}">${deps.escapeHtml(url)}</span>`;
    last = match.index + url.length;
  }
  result += escapeWithMentions(value.slice(last));
  return result;
}

// A quoted post's text for a preview card: markdown styling applied, but nothing tappable. The
// card is itself a button through to the quoted post, and a tappable link inside it would compete
// with that (iOS KaPostCellView.markdownPreview).
// The card shows five lines at most, so it's drawn from the first 1,200 characters, not a whole
// 25,000-character post (K 428a797b, audit #15).
const QUOTE_PREVIEW_CHARS = 1200;
function markdownPreviewHtml(text) {
  let shown = String(text ?? "");
  if (shown.length > QUOTE_PREVIEW_CHARS) {
    let end = QUOTE_PREVIEW_CHARS;
    const code = shown.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1; // never half an emoji
    shown = shown.slice(0, end);
  }
  return linkifyPostText(shown, { interactive: false });
}

const ICONS = {
  comment: `<svg viewBox="0 0 24 24"><path d="M8.625 12a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm3.75 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm3.75 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM21 12c0 4.556-4.03 8.25-9 8.25a9.76 9.76 0 0 1-2.555-.337A5.972 5.972 0 0 1 5.41 20.97a5.969 5.969 0 0 1-.474-.065 4.48 4.48 0 0 0 .978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25Z"/></svg>`,
  repost: `<svg viewBox="0 0 24 24"><path d="M19.5 12c0-1.232-.046-2.453-.138-3.662a4.006 4.006 0 0 0-3.7-3.7 48.678 48.678 0 0 0-7.324 0 4.006 4.006 0 0 0-3.7 3.7c-.017.22-.032.441-.046.662M19.5 12l3-3m-3 3-3-3m-12 3c0 1.232.046 2.453.138 3.662a4.006 4.006 0 0 0 3.7 3.7 48.656 48.656 0 0 0 7.324 0 4.006 4.006 0 0 0 3.7-3.7c.017-.22.032-.441.046-.662M4.5 12l3 3m-3-3-3 3"/></svg>`,
  like: `<svg viewBox="0 0 24 24"><path d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"/></svg>`,
  dislike: `<svg viewBox="0 0 24 24"><path d="M7.498 15.25H4.372c-1.026 0-1.945-.694-2.054-1.715a12.137 12.137 0 0 1-.068-1.285c0-2.848.992-5.464 2.649-7.521C5.287 4.247 5.886 4 6.504 4h4.016a4.5 4.5 0 0 1 1.423.23l3.114 1.04a4.5 4.5 0 0 0 1.423.23h1.294M7.498 15.25c.618 0 .991.724.725 1.282A7.471 7.471 0 0 0 7.5 19.75 2.25 2.25 0 0 0 9.75 22a.75.75 0 0 0 .75-.75v-.633c0-.573.11-1.14.322-1.672.304-.76.93-1.33 1.653-1.715a9.04 9.04 0 0 0 2.86-2.4c.498-.634 1.226-1.08 2.032-1.08h.384m-10.253 1.5H9.7m8.075-9.75c.01.05.027.1.05.148.593 1.2.925 2.55.925 3.977 0 1.487-.36 2.89-.999 4.125m.023-8.25c-.076-.365.183-.75.575-.75h.908c.889 0 1.713.518 1.972 1.368.339 1.11.521 2.287.521 3.507 0 1.553-.295 3.036-.831 4.398-.306.774-1.086 1.227-1.918 1.227h-1.053c-.472 0-.745-.556-.5-.96a8.95 8.95 0 0 0 .303-.54"/></svg>`,
  share: `<svg viewBox="0 0 24 24"><path d="M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z"/></svg>`,
  bookmark: `<svg viewBox="0 0 24 24"><path d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z"/></svg>`,
  tip: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.25"/><path d="M13.8 9.4c-.4-.7-1.1-1.15-2-1.15-1.24 0-2.05.83-2.05 1.83 0 1 .8 1.5 2.05 1.8 1.25.3 2.05.8 2.05 1.8 0 1-.81 1.84-2.05 1.84-.9 0-1.6-.45-2-1.15M11.85 6.7v10.6"/></svg>`,
};

// The head of a quoted-post card: a small avatar, the author's bold name and when they posted,
// so the quote reads as the post it is rather than a bare paragraph.
const sentCheckTimers = new Set();
function scheduleSentCheckExpiry(postId, at) {
  if (sentCheckTimers.has(postId)) return;
  sentCheckTimers.add(postId);
  setTimeout(() => { sentCheckTimers.delete(postId); renderAll(); }, Math.max(0, at - Date.now()) + 50);
}

// `withTime`: the composer's card also says when it was posted, relatively (iOS quotedPostCard:
// "5 minutes ago"); the feed's quote embed shows only the face and the name.
function quoteCardHeadHtml(quoted, { withTime = false } = {}) {
  const when = withTime && quoted.timestamp ? kapostsNamedRelativeTime(Number(quoted.timestamp)) : "";
  return `<span class="kaposts-quote-head">
    ${posterAvatarHtml(quoted.posterAddress)}
    <strong>${deps.escapeHtml(posterName(quoted.posterAddress))}</strong>
    ${when ? `<span class="kaposts-cell-time">${deps.escapeHtml(when)}</span>` : ""}
  </span>`;
}

// A repost of a repost (K 01f71184 KaPostQuotedEmbed): a plain repost is a quote with no words, so
// the card shows the post that one reposted, found once (ui/kaposts-repost-origins.js), and a click
// opens that original. While it's looked up the card shows a spinner in place of no words.
const repostOrigins = createRepostOrigins({ quoteOf: repostQuoteOf });
// Reposts drawn as X draws them (K 1d15c7e6 presentingReposts, owner 2026-12-09): a plain repost's row is the post it
// reposted, its own author, words, counts and time, every action acting on it, under "Alice reposted" / "You reposted"
// (a click opens the reposter). Its full copy is the list's own, else fetched once (`repostOriginals`), else a stand-in
// built from the repost's quote until then (`repostStandIns`, kept so a like on it sticks). Each post shows once per
// list. Feeds and profiles' Posts; a quote with words stays a quote card.
const REPOST_ORIGINALS_MAX = 600;
const repostOriginals = new Map();
const repostStandIns = new Map();
const repostOriginalsFetching = new Set();
function repostStandIn(origin, repost) {
  const id = String(origin.remoteId);
  let post = repostStandIns.get(id);
  if (!post) {
    post = {
      id: `remote-${id}`, remoteId: id, posterAddress: origin.posterAddress, posterPubkey: origin.posterPubkey || null,
      mentionedPubkeys: [], text: origin.text, timestamp: origin.timestamp ?? repost.timestamp,
      likes: 0, dislikes: 0, reposts: 0, tips: 0, likedByMe: false, dislikedByMe: false,
      // the only repost Desktop knows of is the one on screen: yours means you reposted it
      repostedByMe: sameAddress(repost.posterAddress, deps?.engine?.address || ""),
      remoteReplyCount: 0, comments: [], quoted: null, parentRemoteId: null, delivery: "sent", editedAt: null, sentAt: null, poll: null,
    };
    setCappedMap(repostStandIns, id, post);
  }
  return post;
}
function setCappedMap(map, key, value) {
  map.delete(key);
  map.set(key, value);
  while (map.size > REPOST_ORIGINALS_MAX) map.delete(map.keys().next().value);
}
function presentedReposts(list) {
  const cachedOriginOf = (quoted) => repostOrigins.cached(quoted);
  fetchRepostOriginals(list, cachedOriginOf);
  return presentingReposts(list, {
    originals: repostOriginals, cachedOriginOf, standIn: repostStandIn, isHidden: (address) => isHiddenAuthor(address),
  });
}
/** Fetches the full copy of each post `list`'s reposts reposted that isn't held yet, four at a time, so its row shows
 *  its own counts, poll and time (K 1d15c7e6 fetchRepostOriginals). One that can't be read keeps its stand-in and is
 *  asked for again on a later draw. */
function fetchRepostOriginals(list, cachedOriginOf) {
  if (!deps) return;
  const wanted = repostOriginalsWanted(list, {
    cachedOriginOf, known: (id) => repostOriginals.has(id) || repostOriginalsFetching.has(id),
  });
  if (!wanted.length) return;
  wanted.forEach((id) => repostOriginalsFetching.add(id));
  const owner = accountGuard(() => deps?.engine?.address);
  (async () => {
    for (let index = 0; index < wanted.length; index += 4) {
      const chunk = wanted.slice(index, index + 4);
      const fetched = await Promise.all(chunk.map((id) => fetchPost({ engine: deps.engine, id }).then((raw) => [id, raw], () => [id, null])));
      // the account changed under the fetch: its answers belonged to the old one
      if (!owner.still()) return;
      let landed = false;
      for (const [id, raw] of fetched) {
        const mapped = raw && raw.id === id ? mapRemotePost(raw) : null;
        if (!mapped) continue;
        // what was done on the stand-in in the meantime stays (yours, its replies)
        const standIn = repostStandIns.get(id);
        if (standIn) {
          for (const key of ["likedByMe", "dislikedByMe", "repostedByMe", "bookmarkedByMe"]) if (standIn[key]) mapped[key] = true;
          if (standIn.comments?.length) mapped.comments = standIn.comments;
          repostStandIns.delete(id);
        }
        setCappedMap(repostOriginals, id, mapped);
        landed = true;
      }
      // a miss is asked for again on a later draw, not straight away
      setTimeout(() => chunk.forEach((id) => repostOriginalsFetching.delete(id)), landed ? 0 : 60_000);
      if (landed) schedulePosterRepaint();
    }
  })().catch(() => wanted.forEach((id) => repostOriginalsFetching.delete(id)));
}
/** "You reposted" / "Alice reposted" over a repost drawn as X draws it; a click opens the reposter. */
function repostLineHtml(post) {
  const by = post.repostedBy;
  if (!by?.address) return "";
  const label = sameAddress(by.address, deps.engine.address || "") ? "You reposted" : `${posterName(by.address)} reposted`;
  return `<button class="kaposts-repost-line" type="button" data-kaposts-reposter="${deps.escapeHtml(by.address)}"${by.pubkey ? ` data-kaposts-reposter-pubkey="${deps.escapeHtml(by.pubkey)}"` : ""} title="${deps.escapeHtml(label)}">
        <span class="kaposts-repost-line-icon">${ICONS.repost}</span><span class="kaposts-repost-line-name">${deps.escapeHtml(label)}</span>
      </button>`;
}

/** What Repost on a row acts on (K 217f59ed): a plain repost's row stands for the post it reposted. */
function repostSubject(post) {
  return repostSubjectOf(post, post?.quoted ? repostOrigins.cached(post.quoted) : null);
}
/** The post `id` quotes, as a quote ref, or null: the indexer's get-post, else the chain. */
async function repostQuoteOf(id) {
  if (!deps) return null;
  const { raw, isMissing } = await askForPost(id);
  if (raw) {
    const quote = raw.quote;
    if (!quote?.referencedSenderPubkey) return null;
    const text = quote.referencedMessage ? decodePostContent({ postContent: quote.referencedMessage }) : "";
    const address = kaspaAddressFromPubkey(deps.engine, quote.referencedSenderPubkey);
    const remoteId = txIdOrNull(quote.referencedContentId);
    if (text === null || !address || !remoteId) return null;
    return { remoteId, text: stripKaChatMarker(text), posterAddress: address, timestamp: Number(quote.timestamp) || null, posterPubkey: quote.referencedSenderPubkey };
  }
  // The indexer is down or hasn't caught up: the chain has every post. One it says isn't there was deleted, unless it's new.
  const record = await chainRecordUnlessDeleted(id, isMissing);
  if (!record || record.action !== "quote" || !record.referencedId) return null;
  const quoted = await chainRecordUnlessDeleted(record.referencedId);
  const address = quoted ? kaspaAddressFromPubkey(deps.engine, quoted.authorPubkey) : null;
  if (!quoted || !address) return null;
  return { remoteId: quoted.txId, text: quoted.message, posterAddress: address, timestamp: quoted.blockTimeMillis || null, posterPubkey: quoted.authorPubkey };
}
/** Starts the lookup behind a plain repost's card once; the screen repaints when it lands. */
function lookUpRepostOrigin(quoted) {
  if (!repostOrigins.wants(quoted)) return;
  const owner = accountGuard(() => deps?.engine?.address);
  // found or not, the card's spinner goes
  repostOrigins.original(quoted).then(() => { if (owner.still()) schedulePosterRepaint(); }).catch(() => {});
}
/** The feed's quote card under a post (K KaPostQuotedEmbed). */
function quoteEmbedHtml(quoted) {
  const { shown } = quoteCardShown(quoted, repostOrigins.cached(quoted));
  // a quoted post by someone muted or blocked isn't shown (KaPost 369794e)
  if (isHiddenAuthorLower(shown.posterAddress)) {
    return `<div class="kaposts-quote-embed hidden-author"><span class="kaposts-muted">You muted or blocked this account</span></div>`;
  }
  lookUpRepostOrigin(quoted);
  const looking = isPlainRepost(shown) && repostOrigins.looking(quoted);
  return `<div class="kaposts-quote-embed" ${shown.remoteId ? `data-kaposts-open-remote="${deps.escapeHtml(shown.remoteId)}"` : ""}>
         ${quoteCardHeadHtml(shown)}
         ${looking
           ? `<span class="kaposts-quote-looking"><span class="kaposts-pager-spinner" aria-label="Loading"></span></span>`
           : `<span>${markdownPreviewHtml(shown.text || "")}</span>`}
       </div>`;
}

// The poll under the question (iOS 3b1aecf): options as buttons until you vote or the poll
// closes, then bars with percentages, your choice marked, the vote count and the time left.
// When the post was made (iOS b31ff59): the full date and time, in its own row under the
// actions, in the browser's locale. The name line carries only Follow / Following.
// iOS DateFormatter (.medium date, .short time): in English that reads "Oct 17, 2026 at 7:54 AM",
// where the browser's Intl writes a comma; other languages keep Intl's own joining.
function postTimestamp(timestampMs) {
  const date = new Date(Number(timestampMs) || Date.now());
  if (/^en\b/i.test(navigator.language || "en")) {
    return `${date.toLocaleDateString([], { dateStyle: "medium" })} at ${date.toLocaleTimeString([], { timeStyle: "short" })}`;
  }
  return date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function pollCardHtml(post) {
  const poll = post.poll;
  if (!poll) return "";
  const pid = deps.escapeHtml(String(post.id)); // DSK-015: never trust an id inside markup
  const closed = Boolean(poll.closesAt) && Date.now() >= poll.closesAt;
  const voted = poll.myVote != null;
  const showResults = closed || voted;
  // A held vote changes nothing yet (iOS votePoll applies it when the transaction lands): the
  // options stay, disabled, each with a clock at its end.
  const pending = pendingActions.has(`vote:${post.id}`) || pollVotesInFlight.has(post.remoteId);
  const canVote = !showResults && !pending && Boolean(post.remoteId) && post.delivery !== "failed";
  const clock = pending ? `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>` : "";
  const total = Math.max(0, Number(poll.total) || 0);
  const rows = poll.options.map((option, index) => {
    // whatever the server says, a bar is 0-100% (K 428a797b, audit #20)
    const count = Math.max(0, Number(poll.counts?.[index]) || 0);
    const share = total > 0 ? Math.min(1, count / total) : 0;
    if (!showResults) {
      return `<button class="kaposts-poll-option" type="button" data-kaposts-poll-vote="${pid}" data-index="${index}" ${canVote ? "" : "disabled"}><span>${deps.escapeHtml(option)}</span>${clock}</button>`;
    }
    return `
      <div class="kaposts-poll-bar${poll.myVote === index ? " mine" : ""}">
        <span class="kaposts-poll-fill" style="width:${Math.round(share * 100)}%"></span>
        <span class="kaposts-poll-label">${deps.escapeHtml(option)}${poll.myVote === index ? " ✓" : ""}</span>
        <span class="kaposts-poll-pct">${Math.round(share * 100)}%</span>
      </div>`;
  }).join("");
  const left = poll.closesAt - Date.now();
  const timeLeft = closed ? "Final results" : !poll.closesAt ? "" : left < 60 * 60 * 1000
    ? `${Math.max(1, Math.floor(left / 60000))}m left`
    : left < 24 * 60 * 60 * 1000 ? `${Math.floor(left / 3600000)}h left` : `${Math.floor(left / 86400000)}d left`;
  return `
    <div class="kaposts-poll" data-kaposts-poll="${pid}">
      ${rows}
      <div class="kaposts-poll-meta">${total} vote${total === 1 ? "" : "s"}${timeLeft ? ` · ${deps.escapeHtml(timeLeft)}` : ""}</div>
    </div>`;
}

// The bell beside Follow (iOS "bell" / "bell.fill"): outlined off, filled on (.kaposts-bell.on).
const KAPOSTS_BELL_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0"/></svg>`;

function sameAddress(a, b) {
  return Boolean(a) && String(a).toLowerCase() === String(b || "").toLowerCase();
}

/// The payment request link in a post's text as shown (a translation included), or null - see
/// kapostsPaymentRequestIn. Parsed through app.js's cached parser: its signature check would
/// otherwise run on every render.
function postPaymentRequestLink(post) {
  if (!deps.parsePaymentRequestLink) return null;
  return kapostsPaymentRequestIn(postDisplayText(post), deps.parsePaymentRequestLink);
}

const PAY_CARD_SEAL_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M12 2.5l2.2 1.6 2.7-.2.9 2.6 2.3 1.4-.7 2.6.7 2.6-2.3 1.4-.9 2.6-2.7-.2L12 19.5l-2.2-1.6-2.7.2-.9-2.6-2.3-1.4.7-2.6-.7-2.6 2.3-1.4.9-2.6 2.7.2Z"/><path d="m8.8 11 2.2 2.2 4.2-4.4"/></svg>`;
const PAY_CARD_WARNING_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M10.3 3.9a2 2 0 0 1 3.4 0l8 13.6A2 2 0 0 1 20 20.5H4a2 2 0 0 1-1.7-3Z"/><path d="M12 9v4.5M12 16.8v.2"/></svg>`;
const PAY_CARD_PAY_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle class="fill" cx="12" cy="12" r="9.5"/><path d="M12 16.5v-9M8 11.5l4-4 4 4"/></svg>`;
const PAY_CARD_VIEW_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;

/// A payment request in a post, as a card instead of the link's long text (iOS 0b9fd28
/// KaPostPaymentRequestCard): the amount and what it comes to in your currency, the memo, who
/// signed it, and Pay - or View, for your own. A click opens Desktop's own payment-request flow.
function paymentRequestCardHtml(request, pid) {
  // A price that lands later repaints the card with the currency value.
  const info = deps.paymentRequestCardInfo?.(request, () => renderAll()) || {};
  const own = Boolean(info.own);
  const signer = info.signer
    ? `<span class="kaposts-pay-card-signer">${PAY_CARD_SEAL_SVG}<span>${deps.escapeHtml(info.signer)}</span></span>`
    : `<span class="kaposts-pay-card-signer unsigned">${PAY_CARD_WARNING_SVG}<span>Not signed</span></span>`;
  return `
    <button type="button" class="kaposts-pay-card" data-kaposts-pay-card="${pid}" title="${own ? "Shows your payment request." : "Opens Send Kaspa to pay it."}">
      <span class="kaposts-pay-card-top">
        <img class="kaposts-pay-card-logo" src="${kaspaLogoUrl}" alt="" aria-hidden="true" />
        <span class="kaposts-pay-card-copy">
          <span class="kaposts-pay-card-eyebrow">Payment Request</span>
          <span class="kaposts-pay-card-amount"><strong>${deps.escapeHtml(info.amountText || "")}</strong>${info.fiatText ? `<span>${deps.escapeHtml(info.fiatText)}</span>` : ""}</span>
          ${request.memo ? `<span class="kaposts-pay-card-memo">${deps.escapeHtml(request.memo)}</span>` : ""}
        </span>
      </span>
      <span class="kaposts-pay-card-foot">
        ${signer}
        <span class="kaposts-pay-card-pill${own ? " own" : ""}">${own ? PAY_CARD_VIEW_SVG : PAY_CARD_PAY_SVG}${own ? "View" : "Pay"}</span>
      </span>
    </button>`;
}

const BOT_CARD_CROWN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5 7.5 11 12 4.5 16.5 11 21 7.5 19.5 18h-15Z"/><rect x="4.5" y="19" width="15" height="2" rx="1"/></svg>`;

/// A KaPlay bot challenge link in a post, as a card instead of the link's long text (KaPost 9e22075
/// KaPostBotChallengeCard). A click opens KaPlay on that bot.
function botChallengeCardHtml(challenge, pid) {
  return `
    <button type="button" class="kaposts-bot-card" data-kaposts-bot-challenge="${pid}" title="Opens Arcade to play this bot.">
      <span class="kaposts-bot-card-top">
        <span class="kaposts-bot-card-icon">${BOT_CARD_CROWN_SVG}</span>
        <span class="kaposts-bot-card-copy">
          <span class="kaposts-bot-card-eyebrow">Arcade Challenge</span>
          <span class="kaposts-bot-card-title">${deps.escapeHtml(botChallengeTitle(challenge))}</span>
        </span>
      </span>
      <span class="kaposts-bot-card-pill">Challenge</span>
    </button>`;
}

/// A KaPlay arcade score challenge in a post (K 518fdc8c KaPostArcadeChallengeCard): the game's icon,
/// "Beat 1,240 in Snake" and Play, which opens the game in KaPlay with the score to beat. `pid` is
/// the post's id for the feed's click handler; null draws it inert (the quick composer's preview).
function arcadeChallengeCardHtml(challenge, pid) {
  const inner = `
      <span class="kaposts-bot-card-top">
        <span class="kaposts-bot-card-icon kaposts-arcade-card-icon">${arcadeIconHtml(challenge.game)}</span>
        <span class="kaposts-bot-card-copy">
          <span class="kaposts-bot-card-eyebrow">Arcade Challenge</span>
          <span class="kaposts-bot-card-title">${deps.escapeHtml(arcadeChallengeTitle(challenge))}</span>
        </span>
      </span>
      <span class="kaposts-bot-card-pill">Play</span>`;
  return pid == null
    ? `<div class="kaposts-bot-card kaposts-arcade-card" inert>${inner}</div>`
    : `<button type="button" class="kaposts-bot-card kaposts-arcade-card" data-kaposts-arcade-challenge="${pid}" title="Opens Arcade to play this game.">${inner}</button>`;
}

/// Where a post's gift, invite, gift request, profile or post link's card goes (K 217f59ed): the link itself until
/// the card is in (fillKLinkCards), so nothing is lost if it can't be drawn.
function kLinkHolderHtml(raw, author, authorName) {
  const esc = deps.escapeHtml;
  return `<div class="kaposts-k-card" data-kaposts-k-card="${esc(raw)}" data-kaposts-k-author="${esc(author || "")}" data-kaposts-k-author-name="${esc(authorName || "")}">${linkifyPostText(raw)}</div>`;
}
function fillKLinkCards(root) {
  for (const holder of root.querySelectorAll("[data-kaposts-k-card]:not([data-filled])")) {
    holder.dataset.filled = "1";
    const card = deps.buildKaPostKCard?.(holder.dataset.kapostsKCard, { author: holder.dataset.kapostsKAuthor || null, authorName: holder.dataset.kapostsKAuthorName || null });
    if (card) holder.replaceChildren(card);
  }
}

/// Puts each post's site link card in place of its link once painted: the card is DOM, its image
/// loading through the relay, and the app's cache makes a repaint instant.
function fillSiteLinkCards(root) {
  fillKLinkCards(root);
  for (const holder of root.querySelectorAll("[data-kaposts-site-card]:not([data-filled])")) {
    holder.dataset.filled = "1";
    const url = holder.dataset.kapostsSiteCard;
    // KaPost's own cards (KaPost b78fdb0): fetched under its preview rules, the link kept when the
    // card can't load
    const place = () => {
      const card = deps.buildKaPostWebCard?.(url);
      if (card && holder.isConnected) holder.replaceChildren(card);
    };
    place();
    if (!holder.querySelector(".message-link-card")) deps.resolveKaPostWebPreview?.(url).then(place).catch(() => {});
  }
}

// `focused`: the post you opened, drawn as X's focused post (K 961fc05a). `replyingTo`: a reply
// shown outside its conversation (a profile's rows, Bookmarks) says whom it answers.
function postCellHtml(post, { inThread = false, isRoot = false, replyInline = true, openByRemote = false, truncates = false, showReply = true, profileOf = "", focused = false, replyingTo = false } = {}) {
  const pid = deps.escapeHtml(String(post.id)); // DSK-015: never trust an id inside markup
  const name = posterName(post.posterAddress);
  const isMine = post.posterAddress === deps.engine.address;
  const isFollowing = prefs.following.includes(post.posterAddress);
  // On that poster's own profile the header already has Follow: the rows keep their name whole.
  const showFollow = !isMine && !(profileOf && sameAddress(post.posterAddress, profileOf));
  // The bell beside Follow, and what it just did (iOS a6bd60a).
  const isWatching = !isMine && isWatchingAuthor(post.posterAddress);
  const bellNote = bellNotes.get(post.id) || "";
  // How many times it was tipped (iOS 8015069): inside the Tip button, beside it like the likes
  // beside the heart. Your own post has no Tip button: its Kaspa logo and count show on their own,
  // and a click lists who tipped (Post Activity > Tips lists them for any post).
  const tips = Math.max(0, Number(post.tips) || 0);
  // Measured on the text on screen (a translation can run longer than the original), with the
  // line count over the first 281 characters, as iOS does.
  // A payment request link is drawn as a card under the text and left out of the text itself
  // (iOS 0b9fd28 paymentRequestLink / bodyText).
  const payLink = postPaymentRequestLink(post);
  // So is a KaPlay bot challenge link (KaPost 9e22075 botChallengeLink).
  const botChallenge = botChallengeIn(payLink ? payLink.bodyText : postDisplayText(post));
  // And a KaPlay arcade score challenge (K 518fdc8c KaPostArcadeChallengeCard).
  const textBeforeArcade = botChallenge ? botChallenge.bodyText : payLink ? payLink.bodyText : postDisplayText(post);
  const arcadeChallenge = arcadeChallengeIn(textBeforeArcade);
  const textBeforeHub = arcadeChallenge ? arcadeChallenge.bodyText : textBeforeArcade;
  // And a Kaspa Hub card's link (K 961fc05a KaspaHubLinkCard): a card with Open, not the link's text.
  const hubLink = hubLinkIn(textBeforeHub);
  const textBeforeRoom = hubLink ? hubLink.bodyText : textBeforeHub;
  // And a public chat room's link (K 709ab132 PublicRoomLinkCard): a card with Join or Open.
  const roomLink = roomLinkIn(textBeforeRoom, deps.roomLinkChannel);
  const textBeforeK = roomLink ? roomLink.bodyText : textBeforeRoom;
  // And a gift, invite, gift request, profile or post link (K 217f59ed, owner 2026-12-09: a gift link showed as bare
  // text): the card chats draw for it, gifts, invites and referral links K's own (ui/kapost-covenant-cards.js).
  const kLink = deps.kLinkIn?.(textBeforeK) || null;
  const textWithoutCards = kLink ? kLink.bodyText : textBeforeK;
  // And a link drawn as its preview card, or the link itself if that can't load: KaChat's own site
  // (KaPost f81c467) or an allowed site's link (KaPost b78fdb0), whoever posted it (K f4e704f4).
  const siteLink = kapostsPreviewLinkIn(textWithoutCards);
  const shownText = siteLink ? siteLink.bodyText : textWithoutCards;
  const isLong = kapostsCharCount(shownText) > 280 || (shownText.slice(0, 281).match(/\n/g) || []).length >= 8;
  // Show more expands the post IN PLACE now. It used to open the thread, so the only way to read
  // a long post in a feed was to leave the feed - and on an ancestor it did nothing useful at
  // all. Opening the post is what tapping the post itself is for.
  // Ancestors fold too (iOS truncates: true): the focal post owns the screen, and the chain
  // above it is context you can expand or tap into, not a wall to scroll past.
  const foldText = (!inThread || truncates) && isLong && !expandedPostIds.has(post.id);
  const commentCount = Math.max(post.remoteReplyCount || 0, post.comments.filter((c) => !isHiddenAuthor(c.posterAddress)).length);

  // Delivery: a spinner while submitting, a green check for the first minute once the K
  // transaction is on the network, red Retry when it didn't go through - at the far end of the
  // action row (iOS). Only session posts and this session's replies carry a delivery state; feed
  // rows arrive as "sent" with an old timestamp and show nothing. An edit counts from the edit
  // landing (sentAt), not from the original post's time, so an edit on an old post still gets its
  // check (iOS 90331bc).
  const sentBasis = post.sentAt || post.timestamp;
  const sessionPost = Boolean(post.sentAt) || localPosts.some((p) => p.id === post.id) || sessionReplyIds.has(post.remoteId);
  const sentCheck = post.delivery === "sent" && post.remoteId && sessionPost && Date.now() - sentBasis < 60_000;
  if (sentCheck) scheduleSentCheckExpiry(post.id, sentBasis + 60_000);
  const deleting = pendingActions.has(`delete:${post.id}`) || post.pendingDeletion === true;
  const deliveryHtml = post.delivery === "pending"
    ? `<div class="kaposts-delivery pending" title="Posting"><span class="kaposts-spinner" aria-label="Posting"></span></div>`
    : post.delivery === "failed"
      ? `<div class="kaposts-delivery failed"><button type="button" data-kaposts-retry="${pid}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16v.5"/></svg>Retry</button></div>`
      // The network never answered, so it may have landed: an orange question mark and no Retry,
      // which could post and pay twice (iOS e5a9b11 KaPostCellView .unconfirmed).
      : post.delivery === "unconfirmed"
        ? `<div class="kaposts-delivery unconfirmed" role="img" aria-label="Not confirmed. It may have gone through. Check before posting it again." title="It may have gone through. Check before posting it again."><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.6a2.4 2.4 0 1 1 3.4 2.2c-.6.3-1 .8-1 1.5v.2M12 16.6v.4"/></svg><span aria-hidden="true">Not confirmed</span></div>`
      : sentCheck
        ? `<div class="kaposts-delivery sent" data-kaposts-sent-check="${(Number(post.timestamp) || 0) + 60_000}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/></svg></div>`
        : "";

  // A repost of a repost shows the post reposted; a muted or blocked author's isn't shown (quoteEmbedHtml).
  const quotedHtml = post.quoted ? quoteEmbedHtml(post.quoted) : "";

  const avatarHtml = `<span data-kaposts-profile="${pid}" class="kaposts-avatar-tap">${posterAvatarHtml(post.posterAddress)}</span>`;
  const headHtml = `
        <div class="kaposts-cell-head">
          <strong class="kaposts-cell-name" data-kaposts-profile="${pid}">${deps.escapeHtml(name)}</strong>
          ${showFollow ? `<button class="kaposts-follow${isFollowing ? " following" : ""}" type="button" data-kaposts-follow="${pid}">${isFollowing ? "Following" : "Follow"}</button>` : ""}
          ${showFollow ? `<button class="kaposts-bell${isWatching ? " on" : ""}" type="button" data-kaposts-bell="${pid}" aria-label="${isWatching ? "Stop post notifications" : "Notify me when they post"}" title="${isWatching ? "Stop post notifications" : "Notify me when they post"}">${KAPOSTS_BELL_SVG}</button>` : ""}
          <button class="kaposts-action kaposts-more" type="button" data-kaposts-more="${pid}" aria-label="More">
            <svg viewBox="0 0 24 24"><path d="M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z"/></svg>
          </button>
        </div>
        ${bellNote ? `<div class="kaposts-bell-note">${deps.escapeHtml(bellNote)}</div>` : ""}`;
  const contentHtml = `
        ${shownText ? `<div class="kaposts-cell-text${foldText ? " folded" : ""}">${linkifyPostText(foldText ? kapostsFoldedPrefix(shownText) : shownText)}</div>` : ""}
        ${(!inThread || truncates) && isLong ? `<button class="kaposts-show-more" type="button" data-kaposts-expand="${pid}">${foldText ? "Show more" : "Show less"}</button>` : ""}
        ${payLink ? paymentRequestCardHtml(payLink.request, pid) : ""}
        ${hubLink ? hubLinkCardHtml(hubLink.slug, pid) : ""}
        ${roomLink ? roomLinkCardHtml(roomLink.channel, pid) : ""}
        ${kLink ? kLinkHolderHtml(kLink.raw, post.posterAddress, name) : ""}
        ${botChallenge ? botChallengeCardHtml(botChallenge.challenge, pid) : ""}
        ${arcadeChallenge ? arcadeChallengeCardHtml(arcadeChallenge.challenge, pid) : ""}
        ${siteLink ? `<div class="kaposts-site-card" data-kaposts-site-card="${deps.escapeHtml(siteLink.url)}"><a href="${deps.escapeHtml(siteLink.url)}" target="_blank" rel="noopener noreferrer">${deps.escapeHtml(siteLink.raw)}</a></div>` : ""}
        ${translateAffordanceHtml(post)}
        ${pollCardHtml(post)}
        ${quotedHtml}`;
  const actionsHtml = `
        <div class="kaposts-actions">
          ${/* The focused post of a thread has no reply button of its own: its reply box is pinned
               under the thread (iOS threadCell onComment: isRoot ? nil). */ ""}
          ${/* A post with no txid yet (pending, failed, not confirmed) has nothing on the network to
               answer: Reply says so (sayCannotReplyYet). */ ""}
          ${showReply ? `<button class="kaposts-action" type="button" ${replyInline ? `data-kaposts-reply-to="${pid}"` : `data-kaposts-open="${pid}"`} title="${replyInline ? (kapostsCanReplyTo(post) ? "Reply" : "Not on the network yet") : "Replies"}" aria-label="${replyInline ? "Reply to this post" : "Open replies"}">
            ${ICONS.comment}${commentCount > 0 ? `<span>${commentCount}</span>` : ""}
          </button>` : ""}
          ${pendingActionButtonHtml(`like:${post.id}`) ?? `<button class="kaposts-action${post.likedByMe ? " active-like" : ""}" type="button" data-kaposts-like="${pid}" title="Like">
            ${ICONS.like}${(Number(post.likes) || 0) > 0 ? `<span>${Number(post.likes) || 0}</span>` : ""}
          </button>`}
          ${pendingActionButtonHtml(`dislike:${post.id}`) ?? `<button class="kaposts-action${post.dislikedByMe ? " active-dislike" : ""}" type="button" data-kaposts-dislike="${pid}" title="Dislike">
            ${ICONS.dislike}${(Number(post.dislikes) || 0) > 0 ? `<span>${Number(post.dislikes) || 0}</span>` : ""}
          </button>`}
          ${pendingActionButtonHtml(`repost:${post.id}`) ?? `<button class="kaposts-action${post.repostedByMe ? " active-repost" : ""}" type="button" data-kaposts-repost="${pid}" title="Repost">
            ${ICONS.repost}${(Number(post.reposts) || 0) > 0 ? `<span>${Number(post.reposts) || 0}</span>` : ""}
          </button>`}
          <button class="kaposts-action${post.bookmarkedByMe ? " active-bookmark" : ""}" type="button" data-kaposts-bookmark="${pid}" title="${post.bookmarkedByMe ? "Remove Bookmark" : "Bookmark"}">${ICONS.bookmark}</button>
          ${post.remoteId ? `<button class="kaposts-action" type="button" data-kaposts-share="${pid}" title="Copy share link">${ICONS.share}</button>` : ""}
          ${isMine ? "" : `<button class="kaposts-action kaposts-tip" type="button" data-kaposts-tip="${pid}" title="Send a Kaspa tip"><img class="kaposts-tip-logo" src="${kaspaLogoUrl}" alt="" aria-hidden="true" /><span>Tip</span></button>`}
          ${/* How many times it was tipped, the way likes show theirs (iOS 0f241ce): a gray number
               against the Tip button on someone else's post, the Kaspa mark and the count on your own.
               A tap lists who tipped. */ ""}
          ${tips > 0 && post.remoteId ? `<button class="kaposts-action kaposts-tips-count${isMine ? " own" : ""}" type="button" data-kaposts-tippers="${pid}" aria-label="Who tipped this post" title="Who tipped this post">${isMine ? `<img class="kaposts-tip-logo" src="${kaspaLogoUrl}" alt="" aria-hidden="true" />` : ""}<span>${tips}</span></button>` : ""}
          ${deliveryHtml}
        </div>`;
  const editedHtml = post.editedAt ? ` <span class="kaposts-cell-edited" title="Edited">· edited</span>` : "";
  const articleAttrs = `class="kaposts-cell${post.repostedBy && !focused ? " reposted" : ""}${isRoot ? " root" : ""}${focused ? " focused" : ""}${!isRoot ? " openable" : ""}${deleting ? " deleting" : ""}" data-kaposts-post="${pid}"${post.remoteId ? ` data-kaposts-remote-id="${deps.escapeHtml(post.remoteId)}"` : ""}${!isRoot ? (openByRemote && post.remoteId ? ` data-kaposts-open-remote="${deps.escapeHtml(post.remoteId)}"` : ` data-kaposts-open="${pid}"`) : ""}`;

  if (focused) {
    // X's focused post (K 961fc05a KaPostCellView.focusedLayout): the avatar and name on one line,
    // the text full width and larger under them, the full time ("12:00 PM · Nov 25, 2026"), then
    // the actions between two rules.
    return `
    <article ${articleAttrs}>
      <div class="kaposts-focused-head">
        ${avatarHtml}
        <div class="kaposts-focused-name">${headHtml}</div>
      </div>
      <div class="kaposts-cell-main kaposts-focused-body">
        ${contentHtml}
        <div class="kaposts-focused-stamp"><span class="kaposts-cell-stamp">${deps.escapeHtml(focusedTimestamp(post.timestamp))}${editedHtml}</span></div>
        <div class="kaposts-focused-actions">${actionsHtml}</div>
      </div>
    </article>`;
  }

  // "Replying to Alice" above a reply shown outside its conversation (K 961fc05a replyingToLabel);
  // inside a conversation the post it answers is right above it.
  const replyingToName = replyingTo ? replyingToName_(post) : null;
  const replyingToHtml = replyingToName
    ? `<div class="kaposts-replying-to">Replying to <span class="kaposts-replying-to-name">${deps.escapeHtml(replyingToName)}</span></div>`
    : "";
  // Feed rows keep the full date under the actions (K 961fc05a).
  return `
    <article ${articleAttrs}>
      ${repostLineHtml(post)}
      ${avatarHtml}
      <div class="kaposts-cell-main">
        ${replyingToHtml}
        ${headHtml}
        ${contentHtml}
        ${actionsHtml}
        <div class="kaposts-cell-foot"><span class="kaposts-cell-stamp">${deps.escapeHtml(postTimestamp(post.timestamp))}${editedHtml}</span></div>
        ${!inThread && isThreadRootPost(post) ? `<button class="kaposts-view-thread" type="button" data-kaposts-open="${pid}">⤷ View thread</button>` : ""}
      </div>
    </article>`;
}

/// Who a reply answers, by name, for "Replying to" (K 961fc05a replyingToLabel): the parent's
/// author when it's known (this session's reply carries the key, or the parent is loaded), else
/// the reply's first signed mention other than the poster, which K writes as the parent's author.
/// Null for a post.
function replyingToName_(post) {
  if (!post?.parentRemoteId) return null;
  const address = replyingToAddress(post, {
    addressFromPubkey: (pubkey) => kaspaAddressFromPubkey(deps.engine, pubkey),
    findParentAuthor: (parentId) => replyParentAuthor(parentId),
  });
  return address ? posterName(address) : null;
}

/// Parent post id -> its author's address. A miss is asked again after 15 seconds, not on every
/// redraw: the search walks every loaded list, and the parent may load later (K ReplyParentAuthors).
const replyParentAuthors = new Map();
const replyParentMisses = new Map();
function replyParentAuthor(parentId) {
  if (replyParentAuthors.has(parentId)) return replyParentAuthors.get(parentId);
  const missedAt = replyParentMisses.get(parentId);
  if (missedAt && Date.now() - missedAt < 15_000) return null;
  const parent = findPostByRemoteId(parentId);
  if (!parent?.posterAddress) { replyParentMisses.set(parentId, Date.now()); return null; }
  replyParentAuthors.set(parentId, parent.posterAddress);
  replyParentMisses.delete(parentId);
  return parent.posterAddress;
}

const HUB_CARD_OPEN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>`;
/// A Kaspa Hub card's link in a post (K 961fc05a KaspaHubLinkCard), in KaPost's own card style: the
/// card's icon, where it lives, its name and what it holds, and Open. A click opens that screen; a
/// right-click offers Copy Link and Open, as K's hold does. `pid` null draws it inert (the
/// composer's preview: nothing opens or copies there).
function hubLinkCardHtml(slug, pid) {
  const info = deps.hubCardInfo?.(slug);
  if (!info) return "";
  const inner = `
      <span class="kaposts-hub-card-icon" aria-hidden="true">${info.iconHtml || ""}</span>
      <span class="kaposts-hub-card-copy">
        <span class="kaposts-hub-card-eyebrow">${deps.escapeHtml(info.home)}</span>
        <span class="kaposts-hub-card-title">${deps.escapeHtml(info.label)}</span>
        <span class="kaposts-hub-card-blurb">${deps.escapeHtml(info.blurb)}</span>
      </span>
      <span class="kaposts-hub-card-pill">${HUB_CARD_OPEN_SVG}Open</span>`;
  return pid == null
    ? `<div class="kaposts-hub-card" inert>${inner}</div>`
    : `<button type="button" class="kaposts-hub-card" data-kaposts-hub-card="${deps.escapeHtml(info.slug)}" title="Opens it in K.">${inner}</button>`;
}

/// A public chat room's link in a post (K 709ab132 PublicRoomLinkCard, owner 2026-12-02), in the Hub
/// card's style: the room's name and Join, or Open once it's in your Public Chats. A room not in the
/// list is asked about before it's added. A right-click offers Copy Link and Open, as K's hold does.
/// `pid` null draws it inert (the composer's preview).
function roomLinkCardHtml(channel, pid) {
  const inner = `
      <span class="kaposts-hub-card-icon kaposts-room-card-icon" aria-hidden="true">#</span>
      <span class="kaposts-hub-card-copy">
        <span class="kaposts-hub-card-eyebrow">Public Chat Room</span>
        <span class="kaposts-hub-card-title">#${deps.escapeHtml(channel)}</span>
      </span>
      <span class="kaposts-hub-card-pill" data-kaposts-room-card-pill>${deps.isRoomInList?.(channel) ? "Open" : "Join"}</span>`;
  return pid == null
    ? `<div class="kaposts-hub-card kaposts-room-card" inert>${inner}</div>`
    : `<button type="button" class="kaposts-hub-card kaposts-room-card" data-kaposts-room-card="${deps.escapeHtml(channel)}">${inner}</button>`;
}
/// Join or Open on the cards already drawn: a room joined from one reads Open on coming back.
function syncRoomCards() {
  for (const card of document.querySelectorAll("[data-kaposts-room-card]")) {
    const pill = card.querySelector("[data-kaposts-room-card-pill]");
    const label = deps.isRoomInList?.(card.dataset.kapostsRoomCard) ? "Open" : "Join";
    if (pill && pill.textContent !== label) pill.textContent = label;
  }
}

// A post's popularity score. Every interaction counts - a post people argue with is popular in
// the same sense a post people like is - including comments, which the cell already shows.
function engagementScore(post) {
  const comments = Math.max(post.remoteReplyCount || 0, (post.comments || []).length);
  return (post.likes || 0) + (post.reposts || 0) + (post.dislikes || 0) + comments;
}

// iOS emptyStateIcon/Title/Body per feed tab.
const FEED_EMPTY_STATES = {
  following: {
    icon: `<svg class="kaposts-empty-icon" viewBox="0 0 24 24"><path d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z"/></svg>`,
    title: "Nothing from people you follow",
    body: "Posts from accounts you follow will show up here.",
  },
  feed: {
    icon: `<svg class="kaposts-empty-icon" viewBox="0 0 24 24"><path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10"/></svg>`,
    title: "No posts yet",
    body: "Be the first - tap the pencil to write a post.",
  },
  popular: {
    icon: `<svg class="kaposts-empty-icon" viewBox="0 0 24 24"><path d="M15.362 5.214A8.252 8.252 0 0 1 12 21 8.25 8.25 0 0 1 6.038 7.047 8.287 8.287 0 0 0 9 9.601a8.983 8.983 0 0 1 3.361-6.867 8.21 8.21 0 0 0 3 2.48Z"/><path d="M12 18a3.75 3.75 0 0 0 .495-7.468 5.99 5.99 0 0 0-1.925 3.547 5.975 5.975 0 0 1-2.133-1.001A3.75 3.75 0 0 0 12 18Z"/></svg>`,
    title: "Nothing trending yet",
    body: "The most liked, reposted and talked-about posts will show up here.",
  },
};

/** The HTML each feed cell was drawn from: a redraw replaces only the cells whose HTML changed. */
let feedCellHtml = new WeakMap();
const feedCellTemplate = typeof document !== "undefined" ? document.createElement("template") : null;
function feedCellNode(html) {
  feedCellTemplate.innerHTML = html;
  const node = feedCellTemplate.content.firstElementChild;
  if (node) feedCellHtml.set(node, html);
  return node;
}

/**
 * Brings the feed already on screen to `cells` ([post id, cell HTML], in order) by touching only
 * what changed: a like, a countdown tick or a name that resolved redraws its own post, not every
 * post on the page, so images, videos and link cards already loaded stay as they are and the scroll
 * position never moves. Returns false (the caller rewrites the feed) when the feed holds something
 * else (the empty state) or a post id twice.
 */
function patchFeedCells(cells) {
  if (!feedCellTemplate || renderedFeedIds.size === 0) return false;
  const ids = new Set(cells.map(([id]) => id));
  if (ids.size !== cells.length) return false;
  const onScreen = new Map();
  for (const child of feedEl.children) {
    if (child.matches("article.kaposts-cell[data-kaposts-post]")) onScreen.set(child.dataset.kapostsPost, child);
    else if (!child.matches(".kaposts-new-pill-holder, [data-kaposts-sentinel]")) return false;
  }
  // the new-posts pill, at the top
  const pillHtml = newPostsPillHtml();
  const pill = feedEl.querySelector(":scope > .kaposts-new-pill-holder");
  if (pill && feedCellHtml.get(pill) !== pillHtml) pill.remove();
  if (pillHtml && !(pill?.isConnected)) {
    const node = feedCellNode(pillHtml);
    if (node) feedEl.prepend(node);
  }
  for (const [id, node] of onScreen) if (!ids.has(id)) node.remove();
  let before = feedEl.querySelector(":scope > .kaposts-new-pill-holder");
  for (const [id, html] of cells) {
    let node = onScreen.get(id);
    if (!node || feedCellHtml.get(node) !== html) {
      const fresh = feedCellNode(html);
      if (!fresh) return false;
      if (node) node.replaceWith(fresh);
      node = fresh;
    }
    const want = before ? before.nextElementSibling : feedEl.firstElementChild;
    if (want !== node) feedEl.insertBefore(node, want);
    before = node;
  }
  return true;
}

/**
 * Full repaint. Keeps the scroll position by default — a like or a countdown tick calls
 * renderAll(), and with hundreds of paged-in rows a rewrite that jumped to the top would be
 * unusable. Only page-one loads pass resetScroll.
 */
function renderFeed({ resetScroll = false } = {}) {
  if (!feedEl) return;
  const scroller = kapostsScrollEl();
  const previousTop = scroller?.scrollTop || 0;
  const posts = visibleFeedPosts();
  if (posts.length === 0) {
    renderedFeedIds = new Set();
    // The tab's empty state, always (iOS feedContent): while page one loads a spinner sits under
    // it. Everything fetched so far was filtered away (all muted, or - on Following - none of it
    // from accounts you follow) while the server still has older pages: no auto-sentinel here,
    // with nothing on screen it would walk the whole history unattended, so this stays a tap.
    const loading = Boolean(feedPager?.loading) || feedLoading;
    const canLoadOlder = feedPager && !loading && feedPager.hasMore && feedPager.cursor;
    clearPagerSentinel("feed");
    // a feed that couldn't be read says so, with Try Again, never "No posts yet" (K 1c54aa68, audit 2026-12-10-5 M9)
    const failed = !loading && Boolean(feedError);
    feedEl.innerHTML = failed ? `
      <div class="no-results-card kaposts-empty">
        <strong>Couldn't load posts</strong>
        <span>${deps.escapeHtml(feedError)}</span>
        <button class="kaposts-load-older" type="button" data-kaposts-feed-retry>Try Again</button>
      </div>` : `
      <div class="no-results-card kaposts-empty">
        ${FEED_EMPTY_STATES[activeFeedTab].icon}
        <strong>${FEED_EMPTY_STATES[activeFeedTab].title}</strong>
        <span>${FEED_EMPTY_STATES[activeFeedTab].body}</span>
      </div>
      ${canLoadOlder && !failed ? `<button class="kaposts-load-older" type="button" data-kaposts-load-older>Load older posts</button>` : ""}
      ${loading ? `<div class="kaposts-empty-loading"><span class="kaposts-pager-spinner" aria-label="Loading"></span></div>` : ""}`;
    feedEl.querySelector("[data-kaposts-feed-retry]")?.addEventListener("click", () => { void loadFeed(); });
  } else {
    const cells = posts.map((post) => [post.id, postCellHtml(post)]);
    if (!patchFeedCells(cells)) {
      feedEl.innerHTML = newPostsPillHtml() + cells.map(([, html]) => html).join("");
      const htmlById = new Map(cells);
      for (const cell of feedEl.querySelectorAll(":scope > article.kaposts-cell[data-kaposts-post]")) {
        const html = htmlById.get(cell.dataset.kapostsPost);
        if (html !== undefined) feedCellHtml.set(cell, html);
      }
    }
    renderedFeedIds = new Set(posts.map((post) => post.id));
    // The footer: "Loading more..." while a page (page one included) is in flight, the failure
    // with "Tap to retry", or the sentinel that pulls the next page (iOS KaPostsLoadMoreFooter).
    mountPagerSentinel("feed", feedEl, feedPager, loadMoreFeed);
  }
  if (scroller) scroller.scrollTop = resetScroll ? 0 : previousTop;
  syncFeedToTopButton();
  // Thread-root probes for commented posts (throttled, once per post per session) so the
  // "View thread" link can appear on other people's threads too.
  probeThreadRoots(posts);
}

/**
 * Appends only the rows the DOM does not have yet, above the sentinel — never a rebuild, so
 * the scroll position is untouched. Returns how many rows actually landed (0 when the whole
 * page was muted/blocked/unfollowed away, which is what drives the shrinkage loop).
 */
function appendFeedRows() {
  if (!feedEl) return 0;
  const posts = visibleFeedPosts().filter((post) => !renderedFeedIds.has(post.id));
  if (posts.length === 0) return 0;
  if (renderedFeedIds.size === 0) { renderFeed(); return posts.length; } // replaces the empty card
  // Popular sorts client-side over the loaded window; a batch is ranked within itself and
  // parked below what is already on screen (a refresh re-sorts everything).
  const ordered = activeFeedTab === "popular"
    ? [...posts].sort((a, b) => engagementScore(b) - engagementScore(a))
    : posts;
  const sentinel = feedEl.querySelector('[data-kaposts-sentinel="feed"]');
  for (const post of ordered) {
    const node = feedCellNode(postCellHtml(post));
    if (node) feedEl.insertBefore(node, sentinel || null);
  }
  for (const post of ordered) renderedFeedIds.add(post.id);
  return ordered.length;
}

/**
 * The feed, the thread and the panel are `flex: 1` SIBLINGS in one scroller, so any two of
 * them visible at once produce a stacked split view with two back headers. Exactly one wins,
 * decided here in one place (both renderThread and renderPanel route through it):
 *
 *  - a panel opened from the feed wins whenever no thread is open;
 *  - a thread opened FROM a panel (profile row, bookmark) takes the viewport over, and the
 *    panel returns when the thread stack empties;
 *  - a panel opened from INSIDE a thread (Post Activity, a poster's profile) is presented
 *    OVER the thread — `panelOverThread` — and its Back returns to the thread, mirroring the
 *    nested sheets iOS presents from the thread's own hierarchy.
 */
// The action row tightens its gaps instead of overflowing (KaPosts-iPhone a714c97, ViewThatFits): the
// usual 18, then 12, then 8, so ordinary posts look exactly as before. Rows are measured when they
// are drawn and when the screen changes width; the gaps themselves are in ui/kaposts-drawer.css. If
// even 8 is too wide (a narrow window, four big counts) the row wraps, so Tip stays within reach.
const ACTION_ROW_GAPS = ["", "12", "8"];
function fitActionRow(row) {
  delete row.dataset.kapostsWrap;
  for (const gap of ACTION_ROW_GAPS) {
    if (gap) row.dataset.kapostsGap = gap;
    else delete row.dataset.kapostsGap;
    if (row.scrollWidth <= row.clientWidth) return;
  }
  row.dataset.kapostsWrap = "";
}
function watchActionRows() {
  const screen = document.querySelector('[data-app-tab-screen="kaposts"]');
  if (!screen || typeof MutationObserver === "undefined") return;
  let queued = new Set();
  let frame = 0;
  const fitQueued = () => {
    frame = 0;
    const rows = queued;
    queued = new Set();
    rows.forEach((row) => { if (row.isConnected) fitActionRow(row); });
  };
  const queue = (row) => {
    queued.add(row);
    if (!frame) frame = requestAnimationFrame(fitQueued);
  };
  new MutationObserver((records) => {
    for (const record of records) {
      const inside = record.target.closest?.(".kaposts-actions");
      if (inside) queue(inside);
      record.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        if (node.matches(".kaposts-actions")) queue(node);
        node.querySelectorAll(".kaposts-actions").forEach(queue);
      });
    }
  }).observe(screen, { childList: true, subtree: true });
  if (typeof ResizeObserver === "undefined") return;
  let width = -1;
  new ResizeObserver(() => {
    if (screen.clientWidth === width) return;
    width = screen.clientWidth;
    screen.querySelectorAll(".kaposts-actions").forEach(queue);
  }).observe(screen);
}

function syncSurfaces(threadPost) {
  const hasThread = Boolean(threadPost);
  const showPanel = Boolean(activePanel) && (!hasThread || panelOverThread);
  const showThread = hasThread && !showPanel;
  const showFeed = !showPanel && !showThread;
  if (threadEl) threadEl.hidden = !showThread;
  if (panelEl) panelEl.hidden = !showPanel;
  if (feedEl) feedEl.hidden = !showFeed;
  if (feedHeadEl) feedHeadEl.hidden = !showFeed;
  // A post opened over the Profile tab's profile (from the bell, a mention, a profile's post): the
  // thread scrolls as Posts' does and the compose button goes (Desktop-only, owner 2026-11-30: it
  // couldn't scroll, and the button sat on the reply bar).
  document.querySelector('[data-app-tab-screen="kaposts"]')?.classList.toggle("kaposts-thread-shown", showThread);
  syncComposeButton();
  syncFeedToTopButton();
}

function currentThreadPost() {
  const topId = threadStack[threadStack.length - 1];
  return topId ? findPost(topId) : null;
}

function syncReplyBarGate() {
  const replyBar = replyInput?.closest(".kaposts-reply-bar");
  if (!replyBar) return;
  const gated = Boolean(deps?.isChattingBalanceZero?.());
  replyBar.classList.toggle("gated", gated);
  if (replyInput) replyInput.readOnly = gated;
}

// Inline "View N replies" chains each own a footer sentinel; their keys are tracked so a rebuild
// of the replies list can drop the observers of the old ones.
const inlinePagerKeys = new Set();

// Each open post's reply order, kept while it's open (K 961fc05a CommentOrderMemo).
const replyOrderMemo = createReplyOrderMemo();

/**
 * The opened post's replies without its thread's segments (segment 2 IS a direct reply, but it
 * belongs to the poster's continuation above), in X's order (K 961fc05a commentsExcludingThread):
 * the poster's own replies first, then yours, then people you follow, then everyone else; within
 * each the most liked first, then the oldest. Ranked when the replies first show and then kept
 * while the post is open, so rows don't move as pages and likes land.
 */
function commentsExcludingThread(post) {
  const chainIds = new Set((threadChains.get(post.id) || []).map((segment) => segment.remoteId).filter(Boolean));
  const replies = (post.comments || []).filter((c) => !isHiddenAuthor(c.posterAddress)
    && !(c.remoteId && chainIds.has(c.remoteId)));
  return replyOrderMemo.ordered(replies, post.id, {
    posterAddress: post.posterAddress,
    me: deps.engine.address || "",
    isFollowing: (address) => prefs.following.includes(address),
  });
}

/** Half-typed replies by post, and the post the reply box is under: what was typed under one never goes to the next (K 38e3570e). */
const unsentReplies = new Map();
let replyBoxPostId = null;
function syncReplyBoxPost(post) {
  if (!replyInput || !post || post.id === replyBoxPostId) return;
  replyBoxPostId = post.id;
  replyInput.value = unsentReplies.get(post.id) || "";
  updateMeter(replyInput, replyMeter);
  autoGrowReply();
}
function renderThread() {
  syncReplyBarGate();
  // Closed posts are ranked afresh next time, with the likes as they are then.
  replyOrderMemo.retain(new Set(threadStack));
  const post = currentThreadPost();
  // A thread whose post cannot be resolved says so instead of falling back to the feed (iOS
  // postDetailSheet's "This post could not be loaded").
  const missing = !post && threadStack.length > 0;
  const showThread = Boolean(post) || missing;
  syncSurfaces(post || (missing ? { missing: true } : null));
  if (!post) clearPagerSentinel("thread");
  const replyBar = replyInput?.closest(".kaposts-reply-bar");
  if (replyBar) replyBar.hidden = !post;
  syncReplyBoxPost(post);
  if (missing && threadRootEl) {
    threadRootEl.innerHTML = `
      <div class="no-results-card kaposts-empty kaposts-thread-missing">
        <svg class="kaposts-empty-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10"/></svg>
        <strong>This post could not be loaded</strong>
        <span>It may have been removed, or the network may be unreachable.</span>
      </div>`;
    if (threadRepliesEl) threadRepliesEl.innerHTML = "";
  }
  if (!showThread || !post || !threadRootEl) return;
  const scroller = kapostsScrollEl();
  const previousTop = scroller?.scrollTop || 0;
  // Thread segments are the author's own continuation - they render as a connected section
  // under the root and are excluded from the replies list (segment 2 IS a direct reply).
  const chain = threadChains.get(post.id) || [];
  const comments = commentsExcludingThread(post);
  if (threadRootEl) {
    // Ancestors render as the posts they are - full cells, every action live - connected to the
    // post below by a rail down the avatar column, the way X draws a conversation. Tapping one
    // opens it.
    // The exact chain from get-thread once it has answered; until then (and for a session post,
    // which is all it has) the in-memory walk (iOS ancestorChain).
    const fetched = fetchedAncestors.get(post.remoteId) || [];
    // a muted or blocked author's posts aren't shown above it either (KaPost 369794e)
    const ancestors = (fetched.length ? fetched : walkAncestorChain(post)).filter((entry) => !isHiddenAuthorLower(entry.posterAddress));
    const ancestorsHtml = ancestors.length
      ? `<div class="kaposts-ancestors">${ancestors
          .map((entry) => `<div class="kaposts-ancestor" data-kaposts-ancestor="${deps.escapeHtml(String(entry.id))}">${postCellHtml(entry, { inThread: true, replyInline: true, truncates: true })}</div>`)
          .join("")}</div>`
      : "";
    // The post you opened is drawn as X's focused post (K 961fc05a KaPostCellView.focusedLayout),
    // and the poster's own continuation follows it, joined by the line down the avatar column, with
    // no "Thread" header (owner, 2026-11-25: "match X"). Everyone else's replies come after.
    threadRootEl.innerHTML = ancestorsHtml
      + `<div class="kaposts-focused-wrap">${postCellHtml(post, { inThread: true, isRoot: true, replyInline: true, showReply: false, focused: true })}</div>`
      + (chain.length ? `
      <div class="kaposts-thread-chain">
        ${chain.map((segment, index) => `<div class="kaposts-thread-chain-item${index < chain.length - 1 ? " continues" : ""}">${postCellHtml(segment, { inThread: true, replyInline: true })}</div>`).join("")}
      </div>` : "");
  }
  if (threadRepliesEl) {
    // Replies follow straight on, as on X: no heading, and nothing at all while there are none
    // (K 961fc05a).
    for (const key of inlinePagerKeys) clearPagerSentinel(key);
    inlinePagerKeys.clear();
    threadRepliesEl.innerHTML = `
      <div class="kaposts-thread-replies">
        ${comments.map((comment) => {
          const nested = (comment.comments || []).filter((c) => !isHiddenAuthor(c.posterAddress));
          const expanded = expandedCommentIds.has(comment.id);
          const inlinePager = threadPagers.get(comment.id);
          const hasReplies = (comment.remoteReplyCount || 0) > 0 || nested.length > 0;
          // Expands in place rather than opening its own thread. The empty case says which it is
          // from the chain's page state - still fetching, failed (with the reason and Retry), or
          // answered with nothing - since a count that is a whole subtree while get-replies returns
          // direct replies only would otherwise spin forever (iOS threadRepliesSection). With
          // replies on screen the chain pages on through its own footer.
          const nestedHtml = !expanded ? "" : `
            <div class="kaposts-inline-replies" data-kaposts-inline-replies="${deps.escapeHtml(String(comment.id))}">
              ${nested.length
                ? nested.map((reply) => `<div class="kaposts-thread-reply">${postCellHtml(reply, { inThread: true, replyInline: true, truncates: true })}</div>`).join("")
                : inlinePager?.loading
                  ? `<p class="kaposts-inline-note with-spinner"><span class="kaposts-pager-spinner" aria-hidden="true"></span><span>Loading replies...</span></p>`
                  : inlinePager?.error
                    ? `<p class="kaposts-inline-note">${deps.escapeHtml(inlinePager.error)} <button type="button" class="kaposts-inline-retry" data-kaposts-retry-replies="${deps.escapeHtml(String(comment.id))}">Retry</button></p>`
                    : `<p class="kaposts-inline-note">No replies</p>`}
            </div>`;
          return `
          <div class="kaposts-thread-reply">
            ${postCellHtml(comment, { inThread: true, replyInline: true, truncates: true })}
            ${hasReplies ? `<button class="kaposts-show-more" type="button" data-kaposts-expand-replies="${deps.escapeHtml(String(comment.id))}">${expanded ? "Hide replies" : `View ${Math.max(comment.remoteReplyCount || 0, nested.length)} ${Math.max(comment.remoteReplyCount || 0, nested.length) === 1 ? "reply" : "replies"}`}</button>` : ""}
            ${nestedHtml}
          </div>`;
        }).join("")}
      </div>`;
    const pager = threadPagers.get(post.id);
    mountPagerSentinel("thread", threadRepliesEl, pager, () => loadMoreThreadReplies(post.id));
    for (const comment of comments) {
      if (!expandedCommentIds.has(comment.id)) continue;
      const nested = (comment.comments || []).filter((c) => !isHiddenAuthor(c.posterAddress));
      const inlinePager = threadPagers.get(comment.id);
      if (!nested.length || !inlinePager) continue;
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(comment.id)) : String(comment.id);
      const holder = threadRepliesEl.querySelector(`[data-kaposts-inline-replies="${escaped}"]`);
      const key = `inline-${comment.id}`;
      inlinePagerKeys.add(key);
      mountPagerSentinel(key, holder, inlinePager, () => loadMoreCommentReplies(comment.id));
    }
    // The replies list is rebuilt whole (comment counts and countdowns live in every row),
    // so hold the scroll position explicitly or paging in older replies would jump the view.
    if (scroller) scroller.scrollTop = previousTop;
  }
  // Runs AFTER the scroll restore above, which would otherwise undo the landing scroll.
  applyPendingThreadScroll();
  applyThreadHighlight();
}

/** The rendered cell for a txid inside the open thread (replies first, then root/chain). */
function threadCellElementFor(remoteId) {
  if (!remoteId || !threadEl) return null;
  const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(remoteId) : remoteId;
  const selector = `[data-kaposts-remote-id="${escaped}"]`;
  return threadRepliesEl?.querySelector(selector) || threadEl.querySelector(selector);
}

/**
 * Reply-notification landing: the parent's thread is open, so as soon as the reply itself is
 * in the comment list, bring it into view and flash it. Stays pending until the reply lands
 * (openThread's reply fetch re-renders), and is cleared by the next openThread either way.
 */
function applyPendingThreadScroll() {
  // Measuring a hidden thread (a panel is presented over it) yields zero-sized rects — the
  // landing waits until the thread is the surface on screen again.
  if (!pendingThreadScrollRemoteId || !threadEl || threadEl.hidden) return;
  const target = threadCellElementFor(pendingThreadScrollRemoteId);
  const scroller = kapostsScrollEl();
  if (!target || !scroller) return;
  threadHighlightRemoteId = pendingThreadScrollRemoteId;
  pendingThreadScrollRemoteId = null;
  requestAnimationFrame(() => {
    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const centering = Math.max(0, (scroller.clientHeight - targetRect.height) / 2);
    scroller.scrollTop += targetRect.top - scrollerRect.top - centering;
    applyThreadHighlight();
  });
  window.clearTimeout(threadHighlightTimer);
  threadHighlightTimer = window.setTimeout(() => {
    threadHighlightRemoteId = null;
    threadEl?.querySelectorAll(".kaposts-cell-highlight")
      .forEach((el) => el.classList.remove("kaposts-cell-highlight"));
  }, 2600);
}

/** Re-applies the landing flash after a re-render rebuilt the replies list from scratch. */
function applyThreadHighlight() {
  if (!threadHighlightRemoteId) return;
  threadCellElementFor(threadHighlightRemoteId)?.classList.add("kaposts-cell-highlight");
}

/** Toast label per pending-action key: EVERY interaction gets a visible undo toast. */
function toastLabelFor(key) {
  if (key.startsWith("post:quote")) return "Posting quote";
  if (key.startsWith("post:")) return "Posting";
  if (key.startsWith("like:")) return "Liking";
  if (key.startsWith("dislike:")) return "Disliking";
  if (key.startsWith("repost:")) return "Reposting";
  if (key.startsWith("comment:")) return "Posting comment";
  return "Posting";
}

const actionToasts = [];
/** The feed's action toast (check, text, "View" on the explorer), for the app's instant tip
 *  (iOS KaPostsView showActionToast "Tipped ... to ..."). */
export function showKaPostsActionToast(text, txId = null, { failure = false } = {}) { showActionToast(text, txId, { failure }); }
function showActionToast(text, txId = null, { failure = false } = {}) {
  const toast = { text, txId, failure };
  actionToasts.push(toast);
  renderToasts();
  setTimeout(() => {
    const index = actionToasts.indexOf(toast);
    if (index >= 0) actionToasts.splice(index, 1);
    renderToasts();
  }, failure ? 6000 : 4000); // a failure stays longer, to be read (KaPost b78fdb0)
}

/// What didn't go through, on the red toast (iOS ee5ec98): "Couldn't follow: <why>". Nothing after
/// an unknown outcome: it may have landed.
function showFailureToast(action, error) {
  showActionToast(`${action}: ${actionErrorText(error)}`, null, { failure: true });
}

function renderToasts() {
  if (!toastsEl) return;
  const parts = [];
  for (const toast of actionToasts) {
    parts.push(`
      <div class="kaposts-toast kaposts-toast-action">
        ${toast.failure
    // Something didn't go through: the red mark instead of the check (iOS ee5ec98 isFailure).
    ? `<svg class="kaposts-toast-check" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" style="fill:var(--danger, #ff3b30)"/><path d="M12 7v6M12 17v.5"/></svg>`
    : `<svg class="kaposts-toast-check" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7.75 12.25 2.75 2.75 5.75-6"/></svg>`}
        <span>${deps.escapeHtml(toast.text)}</span>
        ${toast.txId && deps.explorerTxUrl ? `<a class="kaposts-toast-view" href="${deps.escapeHtml(deps.explorerTxUrl(toast.txId))}" target="_blank" rel="noopener">View</a>` : ""}
      </div>`);
  }
  for (const [key, pending] of pendingActions) {
    const seconds = Math.max(0, Math.ceil((pending.deadline - Date.now()) / 1000));
    parts.push(`
      <div class="kaposts-toast">
        <span>${deps.escapeHtml(pending.label || toastLabelFor(key))} in <span class="kaposts-countdown" data-kaposts-countdown="${deps.escapeHtml(key)}">${seconds}</span>s</span>
        <button type="button" data-kaposts-undo="${deps.escapeHtml(key)}">Undo</button>
      </div>`);
  }
  toastsEl.innerHTML = parts.join("");
}

function formatRelativeTime(timestampMs) {
  const delta = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (delta < 60) return "now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h`;
  if (delta < 7 * 86400) return `${Math.floor(delta / 86400)}d`;
  return new Date(timestampMs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function makeLocalPost(text, { quotedOf = null, poll = null } = {}) {
  return {
    poll,
    id: nowId(),
    remoteId: null,
    posterPubkey: safeRequesterPubkey(),
    posterAddress: deps.engine.address || "",
    text,
    timestamp: Date.now(),
    likes: 0, dislikes: 0, reposts: 0,
    likedByMe: false, dislikedByMe: false, repostedByMe: false,
    remoteReplyCount: 0,
    comments: [],
    quoted: quotedOf
      ? { remoteId: quotedOf.remoteId, text: quotedOf.text, posterAddress: quotedOf.posterAddress, posterPubkey: quotedOf.posterPubkey || null }
      : null,
    parentRemoteId: null,
    delivery: "pending",
  };
}

function safeRequesterPubkey() {
  try { return requesterPubkeyFor(deps.engine); } catch { return null; }
}

function schedulePost(text) {
  const post = makeLocalPost(text);
  localPosts.unshift(post);
  const key = `post:${post.id}`;
  scheduleUndoable(key, async () => {
    renderToasts();
    const owner = accountGuard(() => deps?.engine?.address);
    try {
      const txid = await submitKaPost({ engine: deps.engine, text, mentionedPubkeys: await mentionsForOwner(text, owner), postsOn: postsFeatureOn() });
      mutatePost(post.id, (p) => { p.remoteId = txid; p.delivery = "sent"; });
    } catch (error) {
      // The red Retry on the card is the whole report (iOS schedulePost): no toast.
      mutatePost(post.id, (p) => { p.delivery = kapostsFailureDelivery(error); p.failureReason = error?.message || String(error); });
      deps.appendEngineLog?.(`KaPost submit failed: ${error.message}`);
    }
    renderAll();
  }, () => {
    localPosts = localPosts.filter((p) => p.id !== post.id);
    restoreComposerDraft(text);
  }, null, { text });
}

// A poll (iOS 3b1aecf): the question is the post; the options and closing time go out with it,
// behind the usual 5 s undo. The card keeps its own numbers until the feed carries the
// indexer's.
function schedulePoll(question, options, lengthMs) {
  const closesAt = pollClosesAt(lengthMs); // XP-008: the 7-day option closes 5 min short
  const poll = { options, counts: options.map(() => 0), total: 0, closesAt, myVote: null };
  const post = makeLocalPost(question, { poll });
  // How long the author chose to keep it open (iOS df4aba6 KaPostPoll.length): a retry reopens it
  // for exactly this long from the retry. Re-deriving it as closesAt minus the post's time grew it
  // on every retry - the retry moves closesAt, the post's time stays.
  poll.length = closesAt - post.timestamp;
  localPosts.unshift(post);
  scheduleUndoable(`post:${post.id}`, async () => {
    renderToasts();
    const owner = accountGuard(() => deps?.engine?.address);
    try {
      const txid = await submitKaPoll({ engine: deps.engine, question, options, closesAtMs: closesAt, mentionedPubkeys: await mentionsForOwner(question, owner), postsOn: postsFeatureOn() });
      mutatePost(post.id, (p) => { p.remoteId = txid; p.delivery = "sent"; });
    } catch (error) {
      mutatePost(post.id, (p) => { p.delivery = kapostsFailureDelivery(error); p.failureReason = error?.message || String(error); });
      deps.appendEngineLog?.(`KaPost poll failed: ${error.message}`);
    }
    renderAll();
  }, () => {
    localPosts = localPosts.filter((p) => p.id !== post.id);
    restoreComposerDraft(question, { pollOptions: options });
  }, "Posting poll");
}

// A vote is one transaction behind the usual 5 s undo (iOS votePoll). Nothing changes on the card
// while it is held - Undo has nothing to put back - and the choice lands once the transaction is
// on the network, with the usual confirmation toast; the indexer's numbers follow.
function scheduleVote(post, optionIndex) {
  const closed = Boolean(post.poll?.closesAt) && Date.now() >= post.poll.closesAt;
  if (!post.remoteId || !post.poll || closed || optionIndex >= post.poll.options.length || pollVotesInFlight.has(post.remoteId)) return;
  scheduleUndoable(`vote:${post.id}`, async () => {
    // one at a time: a second click before the first is on the network would pay for a second vote
    const held = post.remoteId;
    if (pollVotesInFlight.has(held)) return;
    pollVotesInFlight.add(held);
    renderAll();
    // on every copy of the poll; one the network brought with this vote already in it isn't counted twice (K 712ac6ae)
    const showVote = () => mutatePostsByRemoteId(held, (p) => {
      if (!p.poll || p.poll.myVote === optionIndex) return;
      if (p.poll.myVote != null && p.poll.counts[p.poll.myVote] != null) p.poll.counts[p.poll.myVote] = Math.max(0, p.poll.counts[p.poll.myVote] - 1);
      else p.poll.total += 1;
      p.poll.counts[optionIndex] = (p.poll.counts[optionIndex] || 0) + 1;
      p.poll.myVote = optionIndex;
    });
    try {
      const txid = await submitKaPollVote({ engine: deps.engine, pollId: held, optionIndex }).finally(() => pollVotesInFlight.delete(held));
      showVote();
      renderAll();
      showActionToast("Vote posted to the network", txid);
      refreshPollNumbers(post);
    } catch (error) {
      // The card only moves once the vote has gone out, so there's nothing to undo (iOS ee5ec98).
      deps.appendEngineLog?.(`KaPost vote failed: ${error.message}`);
      if (!kapostOutcomeUnknown(error)) showFailureToast("Couldn't post your vote", error);
      else showVote(); // it may have gone out: shown, as a like is, or the live buttons ask for a second one
      renderAll();
    }
  }, null, "Voting");
}

async function refreshPollNumbers(post) {
  if (!post.remoteId) return;
  try {
    const fresh = mapRemotePoll(await fetchPoll({ engine: deps.engine, postId: post.remoteId }));
    // Right after a vote the indexer may not have seen the transaction yet and answers with no
    // vote of ours: keep the optimistic state rather than re-opening the options (a second
    // vote would be a second fee). The feed carries the settled numbers next time.
    if (fresh) { mutatePostsByRemoteId(post.remoteId, (p) => { if (fresh.myVote == null && p.poll?.myVote != null) return; p.poll = fresh; }); renderAll(); }
  } catch { /* the feed carries the numbers next time */ }
}

// --- X-style thread reading ---------------------------------------------------
// remoteId -> "its replies include one by the author" (thread root). false is cached too, so a
// post is probed at most once per session.
const threadRootProbe = new Map();
// A "no thread" answer goes stale (KaPost 369794e): the author may add one later. It is asked again
// after the post's age, at least 10 minutes and at most a day. remoteId -> ms.
const threadRootNoUntil = new Map();
function threadRootAnswerFresh(remoteId) {
  if (!threadRootProbe.has(remoteId)) return false;
  if (threadRootProbe.get(remoteId) !== false) return true;
  const until = threadRootNoUntil.get(remoteId);
  if (until == null || Date.now() < until) return true;
  threadRootProbe.delete(remoteId);
  threadRootNoUntil.delete(remoteId);
  return false;
}
// root post local id -> [segment posts] (the author's own continuation, in order).
const threadChains = new Map();
/** How long a "no thread" answer holds: the post's age, at least 10 minutes, at most a day. */
function threadRootNoLifetime(post) {
  const age = Math.max(0, Date.now() - (Number(post?.timestamp) || Date.now()));
  return Math.min(Math.max(age, 600_000), 86_400_000);
}

function isThreadRootPost(post) {
  if (post?.isThreadRoot) return true;
  return Boolean(post?.remoteId && threadRootProbe.get(post.remoteId));
}

// Cheap feed probe, a few posts per render pass: first reply page, any self-authored reply =
// thread root (X's own "Show this thread" heuristic).
function probeThreadRoots(posts) {
  const candidates = (posts || []).filter((p) => p.remoteId
    && !threadRootAnswerFresh(p.remoteId)
    && ((p.remoteReplyCount || 0) > 0 || (p.comments || []).length > 0)).slice(0, 10);
  if (!candidates.length) return;
  (async () => {
    let found = false;
    for (const post of candidates) {
      if (threadRootProbe.has(post.remoteId)) continue;
      threadRootProbe.set(post.remoteId, false); // claim: never probe twice
      try {
        const page = await fetchReplies({ engine: deps.engine, postId: post.remoteId, limit: 10 });
        const isThread = (page?.posts || []).some((reply) => {
          const mapped = mapRemotePost(reply);
          return mapped && mapped.posterAddress === post.posterAddress;
        });
        if (isThread) { threadRootProbe.set(post.remoteId, true); found = true; }
        else threadRootNoUntil.set(post.remoteId, Date.now() + threadRootNoLifetime(post));
      } catch {
        // No answer: the claim mustn't stop a later render from asking (iOS 33095ac unclaim).
        if (threadRootProbe.get(post.remoteId) === false) threadRootProbe.delete(post.remoteId);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (found) renderFeed();
  })();
}

// Walks the poster's own chain from an opened root (root <- seg2 <- seg3 ... by the same poster),
// fetching each next link. Capped defensively.
async function loadSelfThreadChain(post) {
  if (!post?.remoteId) return;
  const chain = [];
  let candidates = (post.comments || [])
    .filter((c) => c.remoteId && !isHiddenAuthor(c.posterAddress));
  let hops = 0;
  while (hops < 25) {
    // A thread is the poster's own posts, each under their previous one, as on X (K 961fc05a,
    // owner 2026-11-25): someone else's reply is a comment, never part of the thread, even when
    // it's the only reply. Following any lone reply made a post with one comment from someone
    // else show "View thread" and put that comment in the Thread section.
    const current = nextSelfThreadSegment(candidates, post.posterAddress);
    if (!current) break;
    chain.push(current);
    hops += 1;
    let page = null;
    try { page = await fetchReplies({ engine: deps.engine, postId: current.remoteId, limit: 25 }); }
    catch { break; }
    candidates = (page?.posts || []).map(mapRemotePost).filter(Boolean)
      .filter((reply) => reply.remoteId && !isHiddenAuthor(reply.posterAddress));
  }
  threadChains.set(post.id, chain);
  if (chain.length) { threadRootProbe.set(post.remoteId, true); threadRootNoUntil.delete(post.remoteId); return; }
  if (threadRootProbe.get(post.remoteId) !== true) return;
  // Marked as a root, but no reply of the poster's was found: it would show "View thread" for good
  // (K 961fc05a, audit 2026-11-25 L6). The loaded replies may be only part of them, or failed to
  // load, so the indexer's first page is asked once more, as the probe asks it; only an answer with
  // no reply by the poster unmarks it, held as long as a fresh probe's "no".
  let page = null;
  try { page = await fetchReplies({ engine: deps.engine, postId: post.remoteId, limit: 25 }); } catch { return; }
  const replies = (page?.posts || []).map(mapRemotePost).filter(Boolean);
  if (pageHasPosterReply(replies, post.posterAddress)) return;
  threadRootProbe.set(post.remoteId, false);
  threadRootNoUntil.set(post.remoteId, Date.now() + threadRootNoLifetime(post));
}

/**
 * Your reply to your own post, once sent, joins the post's thread as an indexed self-reply does (K
 * 01f71184 extendSelfThreadChain, release audit T4): the chain was walked only when the post
 * opened, so the reply showed as a comment with no thread line until the post was opened again. It
 * continues the chain when it answers the root with no chain yet, or the chain's last post.
 */
function extendSelfThreadChain(parentId, replyId) {
  const reply = findPost(replyId);
  if (!reply?.remoteId) return;
  const rootId = selfThreadChainRoot(threadChains, parentId);
  const root = rootId != null ? findPost(rootId) : null;
  if (!root?.remoteId || root.posterAddress !== reply.posterAddress) return;
  const chain = threadChains.get(rootId) || [];
  if (chain.some((segment) => segment.id === reply.id)) return;
  threadChains.set(rootId, [...chain, reply]);
  // a root now, as when walking the chain finds one
  threadRootProbe.set(root.remoteId, true);
  threadRootNoUntil.delete(root.remoteId);
}

// --- X-style thread posting --------------------------------------------------
// Unposted work per in-flight/failed thread, keyed by the root's LOCAL id: rootText until the
// root posts, the remaining segments, and the last landed txid. Kept until every segment lands
// so Retry RESUMES the chain from the first unposted segment (never duplicates).
const threadRemainders = new Map();

// Consecutive payload txs spend each other's change before the node indexes it (~1s blocks) -
// retry a few times with settle delays before giving up. Never after an unknown outcome, which is
// rethrown at once: the first one may have landed (iOS e5a9b11).
function submitWithUtxoRetry(op) {
  return kapostsSubmitWithUtxoRetry(op, {
    onRetry: (attempt, error) => deps.appendEngineLog?.(`KaPost thread segment retry ${attempt}: ${error.message}`),
  });
}

// First segment = top-level post, each following segment = reply to the PREVIOUS one. Segments
// submit sequentially once the countdown runs out (each one needs the previous txid), and the
// optimistic root carries pending/sent/failed for the whole chain.
//
// Same 5s hold as a single post. A thread used to submit the instant it was composed - the one
// compose action with no undo window at all, and the one where a mistake costs the most to fix,
// since every segment is its own transaction.
function scheduleThread(segments) {
  if (!segments.length) return;
  if (segments.length === 1) { schedulePost(segments[0]); return; }
  const post = makeLocalPost(segments[0]);
  post.isThreadRoot = true;
  localPosts.unshift(post);
  const key = `post:${post.id}`;
  scheduleUndoable(key, () => {
    // The remainder ledger is written HERE rather than up front, on purpose: it is what Retry
    // resumes from, so an undone thread must leave nothing behind for a later retry to pick up.
    threadRemainders.set(post.id, { rootText: segments[0], segments: segments.slice(1), parentTxId: null });
    continueThread(post.id);
  }, () => {
    localPosts = localPosts.filter((p) => p.id !== post.id);
    // Back the way the composer held it: every segment but the last is a stacked segment, and the
    // last is whatever was in the editor when Post All was pressed.
    restoreComposerDraft(segments[segments.length - 1], { segments: segments.slice(0, -1) });
  }, "Posting thread", { text: segments[segments.length - 1], segments: segments.slice(0, -1) });
}

async function continueThread(localId) {
  const state = threadRemainders.get(localId);
  if (!state) return;
  // The chain belongs to the account that started it. Each segment is its own transaction, signed
  // when it goes out, so a switch mid-chain would post the rest as the new account: stop at the
  // next segment once the account changed or the reset dropped this chain's ledger.
  const owner = accountGuard(() => deps?.engine?.address);
  const stillOurs = () => owner.still() && threadRemainders.get(localId) === state;
  mutatePost(localId, (p) => { p.delivery = "pending"; });
  renderAll();
  try {
    if (state.rootText != null) {
      const rootText = state.rootText;
      const txid = await submitWithUtxoRetry(async () => {
        const mentionedPubkeys = await mentionedPubkeysFor(rootText);
        if (!stillOurs()) throw kapostsAccountChangedError();
        return submitKaPost({ engine: deps.engine, text: rootText, mentionedPubkeys, postsOn: postsFeatureOn() });
      });
      mutatePost(localId, (p) => { p.remoteId = txid; });
      state.rootText = null;
      state.parentTxId = txid;
    }
    const myPubkey = safeRequesterPubkey();
    while (state.segments.length && state.parentTxId) {
      await new Promise((resolve) => setTimeout(resolve, 1500)); // let the previous change settle
      if (!stillOurs()) throw kapostsAccountChangedError();
      const segment = state.segments[0];
      const txid = await submitWithUtxoRetry(async () => {
        const mentionedPubkeys = await mentionedPubkeysFor(segment);
        // Re-checked on every try: a UTXO retry after a switch would sign with the new key.
        if (!stillOurs()) throw kapostsAccountChangedError();
        return submitKaPostReply({
          engine: deps.engine, text: segment, postId: state.parentTxId, parentAuthorPubkey: myPubkey, mentionedPubkeys,
        });
      });
      state.segments.shift();
      state.parentTxId = txid;
    }
    threadRemainders.delete(localId);
    mutatePost(localId, (p) => { p.delivery = "sent"; });
  } catch (error) {
    if (error?.code === KAPOSTS_ACCOUNT_CHANGED) {
      // Nothing to show: the cards were the previous account's and left with it.
      deps.appendEngineLog?.("KaPost thread stopped: the account changed before every segment went out");
      return;
    }
    // Not confirmed: the remainders stay, but with no Retry to resume them (iOS e5a9b11).
    mutatePost(localId, (p) => { p.delivery = kapostsFailureDelivery(error); p.failureReason = error?.message || String(error); });
    deps.appendEngineLog?.(`KaPost thread submit failed (resumable): ${error.message}`);
    // Not confirmed has no Retry, so nothing would ever send the rest (iOS ee5ec98).
    if (kapostOutcomeUnknown(error) && threadRemainders.get(localId) === state) offerThreadRemainderDraft(state);
  }
  renderAll();
}

/// The part of a thread a Not confirmed stopped, kept only if the person says so (iOS ee5ec98).
async function offerThreadRemainderDraft(state) {
  const owner = accountGuard(() => deps?.engine?.address);
  const save = await deps.confirmDialog?.({ title: "Posts", message: KAPOSTS_THREAD_UNCONFIRMED_PROMPT, confirmLabel: "Save as Draft", cancelLabel: "Not Now" });
  if (!save || !owner.still()) return;
  const draft = threadRemainderDraft(state, nowId());
  if (!draft) return;
  kapostDrafts = [draft, ...kapostDrafts];
  saveDrafts();
  renderAll();
}

function scheduleQuote(target, text) {
  const post = makeLocalPost(text, { quotedOf: target });
  localPosts.unshift(post);
  const key = `post:quote-${post.id}`;
  scheduleUndoable(key, async () => {
    renderToasts();
    const wasReposted = (findPost(target.id) || target).repostedByMe === true;
    mutatePost(target.id, (p) => { if (!p.repostedByMe) { p.repostedByMe = true; p.reposts += 1; } });
    try {
      const txid = await submitKaPostQuote({
        engine: deps.engine, text, contentId: target.remoteId, quotedAuthorPubkey: target.posterPubkey,
      });
      mutatePost(post.id, (p) => { p.remoteId = txid; p.delivery = "sent"; });
      showActionToast("Quote posted to the network", txid);
    } catch (error) {
      mutatePost(post.id, (p) => { p.delivery = kapostsFailureDelivery(error); p.failureReason = error?.message || String(error); });
      deps.appendEngineLog?.(`KaPost quote failed: ${error.message}`);
      // It says so on its own card, with Retry: only the repost mark comes off (iOS ee5ec98).
      if (!kapostOutcomeUnknown(error)) mutatePost(target.id, (p) => restoreKaPostRepost(p, wasReposted));
    }
    renderAll();
  }, () => {
    localPosts = localPosts.filter((p) => p.id !== post.id);
    restoreComposerDraft(text, { quoted: target });
  }, null, { text, quoteTarget: target });
}

/**
 * Same countdown-then-act rule as toggleVote (iOS handleRepostAction): nothing changes while the
 * repost is held - the button turns into the undo capsule - and the state lands with the
 * transaction once the countdown ends. Already reposted means the countdown ends in the fork's
 * `unquote` counter-action, which nets the repost out on the indexer (the chain keeps both
 * transactions) - iOS performUnrepost.
 */
function scheduleRepost(target) {
  const key = `repost:${target.id}`;
  if (pendingActions.has(key)) { cancelUndoable(key); return; }
  const wasReposted = (findPost(target.id) || target).repostedByMe === true;
  // a plain repost's row reposts the post it reposted, and undoing undoes yours of it (K 217f59ed repostSubject)
  const subject = repostSubject(findPost(target.id) || target);
  if (!subject?.id || (!wasReposted && !subject.pubkey)) return;
  scheduleUndoable(key, async () => {
    mutateRepostSubject(subject.id, (p) => {
      if (wasReposted && p.repostedByMe) { p.repostedByMe = false; p.reposts = Math.max(0, (p.reposts || 0) - 1); }
      else if (!wasReposted && !p.repostedByMe) { p.repostedByMe = true; p.reposts = (p.reposts || 0) + 1; }
    });
    renderAll();
    try {
      if (wasReposted) {
        const txid = await submitKaPostUnquote({ engine: deps.engine, contentId: subject.id });
        showActionToast("Repost removed on the network", txid);
      } else {
        const txid = await submitKaPostQuote({ engine: deps.engine, text: "", contentId: subject.id, quotedAuthorPubkey: subject.pubkey });
        showActionToast("Repost posted to the network", txid);
      }
    } catch (error) {
      deps.appendEngineLog?.(`KaPost ${wasReposted ? "unrepost" : "repost"} failed: ${error.message}`);
      // Not after an unknown outcome, which may have landed (iOS ee5ec98).
      if (kapostOutcomeUnknown(error)) return;
      mutateRepostSubject(subject.id, (p) => restoreKaPostRepost(p, wasReposted));
      renderAll();
      showFailureToast(wasReposted ? "Couldn't remove your repost" : "Couldn't repost", error);
    }
  }, null, wasReposted ? "Removing repost" : "Reposting");
}

function playVoteBurst(postId, kind) {
  const safeId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(postId)) : String(postId).replace(/["\\]/g, "\\$&");
  const selector = kind === "like" ? `[data-kaposts-like="${safeId}"]` : `[data-kaposts-dislike="${safeId}"]`;
  document.querySelectorAll(selector).forEach((button) => {
    button.classList.remove("kaposts-burst");
    void button.offsetWidth; // restart the animation
    button.classList.add("kaposts-burst");
    if (kind === "like") spawnKaspaLogoBurst(button);
  });
}

/** iOS-style like celebration: a burst of little Kaspa logos flying out of the heart. */
function spawnKaspaLogoBurst(anchor) {
  const rect = anchor.getBoundingClientRect();
  const originX = rect.left + rect.width / 2;
  const originY = rect.top + rect.height / 2;
  const count = 7;
  for (let i = 0; i < count; i += 1) {
    const particle = document.createElement("img");
    particle.src = kaspaLogoUrl;
    particle.alt = "";
    particle.className = "kaposts-logo-particle";
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
    const distance = 34 + Math.random() * 26;
    particle.style.left = `${originX}px`;
    particle.style.top = `${originY}px`;
    particle.style.setProperty("--burst-x", `${Math.cos(angle) * distance}px`);
    particle.style.setProperty("--burst-y", `${Math.sin(angle) * distance - 14}px`);
    particle.style.setProperty("--burst-rot", `${(Math.random() - 0.5) * 240}deg`);
    document.body.appendChild(particle);
    particle.addEventListener("animationend", () => particle.remove());
    // Safety net in case animationend never fires (tab hidden etc.).
    setTimeout(() => particle.remove(), 1200);
  }
}

/**
 * Like/dislike, as iOS toggleLike/toggleDislike: the tap holds the action for the 5 s undo and the
 * button becomes the undo capsule - nothing changes yet, so Undo (or a click on the capsule) has
 * nothing to put back. When the countdown ends the state lands on every copy of the post (filled
 * icon, count, the Kaspa-logo burst for a like) and the vote goes on chain. Removing a like from a
 * post that never reached the network is local and instant.
 */
// A post's like/dislike or delete still going out, by its txid (KaPost b78fdb0 KaPostsActionHolds):
// another tap meanwhile is ignored, so it can't send a second transaction for the same post.
const votesInFlight = new Set();
const pollVotesInFlight = new Set();
const deletesInFlight = new Set();
function toggleVote(post, kind) {
  const flag = kind === "like" ? "likedByMe" : "dislikedByMe";
  const key = `${kind}:${post.id}`;
  if (post.remoteId && votesInFlight.has(post.remoteId)) return;
  if (pendingActions.has(key)) { cancelUndoable(key); return; }
  const current = findPost(post.id) || post;
  const wasSet = current[flag] === true;
  if (wasSet && !current.remoteId) { performVote(post, kind, wasSet); return; }
  scheduleUndoable(key, () => performVote(post, kind, wasSet), null, wasSet
    ? (kind === "like" ? "Removing like" : "Removing dislike")
    : (kind === "like" ? "Liking" : "Disliking"));
}

/** The like/dislike landing once its countdown ran out (iOS performLike / performDislike). */
function performVote(post, kind, wasSet) {
  const flag = kind === "like" ? "likedByMe" : "dislikedByMe";
  const other = kind === "like" ? "dislikedByMe" : "likedByMe";
  const count = kind === "like" ? "likes" : "dislikes";
  const otherCount = kind === "like" ? "dislikes" : "likes";
  const current = findPost(post.id) || post;
  const before = { likedByMe: current.likedByMe === true, dislikedByMe: current.dislikedByMe === true };
  if (post.remoteId && post.posterPubkey) {
    if (votesInFlight.has(post.remoteId)) return;
    const vote = wasSet ? "unvote" : (kind === "like" ? "upvote" : "downvote");
    const held = post.remoteId;
    votesInFlight.add(held);
    submitKaPostVote({ engine: deps.engine, postId: post.remoteId, vote, authorPubkey: post.posterPubkey })
      .finally(() => votesInFlight.delete(held))
      .then((txid) => showActionToast(`${kind === "like" ? "Like" : "Dislike"} ${wasSet ? "removed on" : "posted to"} the network`, txid))
      .catch((error) => {
        deps.appendEngineLog?.(`KaPost vote failed: ${error.message}`);
        // The post goes back to what it was when tapped, and the person is told. Not after an
        // unknown outcome, which may have landed (iOS ee5ec98 voteFailed).
        if (kapostOutcomeUnknown(error)) return;
        mutatePost(post.id, (p) => restoreKaPostVote(p, before));
        renderAll();
        showFailureToast(`Couldn't ${wasSet ? "remove" : "post"} your ${kind}`, error);
      });
  }
  mutatePost(post.id, (p) => {
    if (p[flag]) { p[flag] = false; p[count] = Math.max(0, (p[count] || 0) - 1); }
    else {
      p[flag] = true; p[count] = (p[count] || 0) + 1;
      if (p[other]) { p[other] = false; p[otherCount] = Math.max(0, (p[otherCount] || 0) - 1); }
    }
  });
  renderAll();
  // The burst plays when the like actually lands, not on the tap that armed it (iOS).
  if (!wasSet && kind === "like") playVoteBurst(post.id, kind);
}

function toggleFollow(post) {
  const address = post.posterAddress;
  if (!address || address === deps.engine.address) return;
  const willFollow = !prefs.following.includes(address);
  prefs.following = willFollow ? [...prefs.following, address] : prefs.following.filter((a) => a !== address);
  followTapsThisSession.set(address, willFollow);
  savePrefs();
  renderAll();
  const owner = accountGuard(() => deps?.engine?.address); // prefs are the account's own
  // A post without its author's key still follows on chain (KaPost 369794e): the key the indexer's
  // data names for that address; with none known, the follow stays on this device.
  const keyFor = post.posterPubkey ? Promise.resolve(post.posterPubkey) : resolveKaPostsPubkey(address).catch(() => null);
  keyFor.then((followedPubkey) => {
    if (!followedPubkey || !owner.still()) return null;
    return submitKaPostFollow({ engine: deps.engine, follow: willFollow, followedPubkey })
    .then((txid) => showActionToast(willFollow ? "Follow posted to the network" : "Unfollow posted to the network", txid))
    .catch((error) => {
      deps.appendEngineLog?.(`KaPost follow failed: ${error.message}`);
      if (kapostOutcomeUnknown(error) || !owner.still()) return;
      prefs.following = followingAfterFailedFollow(prefs.following, address, willFollow);
      followTapsThisSession.delete(address);
      savePrefs();
      renderAll();
      showFailureToast(willFollow ? "Couldn't follow" : "Couldn't unfollow", error);
    });
  });
}

/**
 * `scrollToRemoteId` is the reply-notification landing: this thread is the PARENT of the reply
 * that was tapped, so once the comment list actually contains that reply it is scrolled into
 * view and flashed. It is cleared on every normal open, so a stale target from an earlier
 * landing can never yank a later thread around (iOS pendingThreadScrollRemoteId).
 */
async function openThread(post, { scrollToRemoteId = null, ensureComment = null } = {}) {
  rememberFeedScroll();
  pendingThreadScrollRemoteId = scrollToRemoteId;
  // A thread always takes over the viewport: any panel it was opened from waits underneath, where it was.
  if (panelOnTop()) activePanel.leftAt = { page: kapostsScrollEl()?.scrollTop || 0, body: panelBodyEl?.scrollTop || 0 };
  panelOverThread = false;
  pinOpenedPost(post);
  threadStack.push(post.id);
  // A new level opens at its top, not at the offset the level before (or the feed) was scrolled
  // to (K 01f71184, smoothness audit P5); renderThread keeps what it finds.
  const levelScroller = kapostsScrollEl();
  if (levelScroller) levelScroller.scrollTop = 0;
  // The first page owns the footer while it loads ("Loading more..."), and a failure stays there
  // with "Tap to retry" (iOS loadThreadReplies(reset: true) through the thread's page state).
  const pager = post.remoteId ? makePager({ pageSize: PAGER_THREAD_PAGE_SIZE }) : null;
  if (pager) { pager.loading = true; threadPagers.set(post.id, pager); }
  renderThread();
  // The real chain above this post, not just the levels you happened to tap through.
  loadAncestorsFor(post);
  if (!post.remoteId) return;
  await loadThreadFirstPage(post, pager, { ensureComment });
}

/**
 * A thread's page one of replies, into `pager` (a fresh one when null - Back revealing a thread
 * whose page never landed). A page made stale by navigation (a quoted post opened before the
 * replies came, the rail, the Profile tab) lets go of its pager rather than leaving it loading:
 * it used to return with `loading` still true, so Back showed the thread spinning forever
 * (audit 2026-11-27).
 */
async function loadThreadFirstPage(post, pager, { ensureComment = null } = {}) {
  if (!pager) {
    pager = makePager({ pageSize: PAGER_THREAD_PAGE_SIZE });
    pager.loading = true;
    threadPagers.set(post.id, pager);
    renderThread();
  }
  const generation = ++threadGeneration;
  pager.firstPageGeneration = generation;
  try {
    const result = await fetchReplies({ engine: deps.engine, postId: post.remoteId, limit: PAGER_THREAD_PAGE_SIZE });
    if (generation !== threadGeneration) { letThreadPagerGo(post.id, pager); return; }
    const replies = result.posts.map(mapRemotePost).filter(Boolean);
    seedPager(pager, result.posts, result.pagination);
    mutatePost(post.id, (p) => {
      // A reply of this session whose transaction is out but not yet indexed has a txid, so it
      // is not "local" - it is remembered by id and kept on top until the server returns it.
      const kept = p.comments.filter((c) => (!c.remoteId || sessionReplyIds.has(c.remoteId)) && !replies.some((r) => r.remoteId === c.remoteId));
      p.comments = result.outage ? mergeOutageRows(p.comments, replies) : [...kept, ...replies];
      // The reply a notification was tapped FOR: the indexer can lag the push by seconds, so a
      // brand-new reply is spliced in when the page came back without it (iOS openDetail
      // ensureComment) - the landing scroll then has something to land on.
      const ensuredId = ensureComment?.remoteId;
      if (ensuredId && !p.comments.some((c) => c.remoteId === ensuredId)) p.comments = [...p.comments, ensureComment];
    });
    renderThread();
    // Comments left expanded here came back without their replies: they load again.
    reloadExpandedReplies(post, { all: true });
    // Walk the author's own continuation (if any) so the Thread section can render.
    await loadSelfThreadChain(findPost(post.id) || post);
    if (generation === threadGeneration) renderThread();
  } catch (error) {
    if (generation !== threadGeneration) { letThreadPagerGo(post.id, pager); return; }
    pager.loading = false;
    pager.firstPageGeneration = null;
    pager.error = userFacingError(error);
    deps.appendEngineLog?.(`KaPost replies load failed: ${error.message}`);
    renderThread();
  }
}

/** Sentinel hit under a thread's comments — pages older replies in. */
function loadMoreThreadReplies(postId) {
  const post = findPost(postId);
  const pager = threadPagers.get(postId);
  if (!post?.remoteId || !pager) return;
  return runPager(pager, {
    fetchPage: async (before, limit) => {
      const result = await fetchReplies({ engine: deps.engine, postId: post.remoteId, limit, before });
      return { items: result.posts, pagination: result.pagination };
    },
    absorb: (fresh) => {
      const mapped = fresh.map(mapRemotePost).filter(Boolean);
      let added = 0;
      mutatePost(postId, (p) => {
        const known = new Set(p.comments.map((c) => c.remoteId).filter(Boolean));
        const rows = mapped.filter((reply) => reply.remoteId && !known.has(reply.remoteId));
        p.comments = [...p.comments, ...rows];
        // mutatePost now visits EVERY copy of this post and each carries its own comments
        // array, so the copies can disagree on how many rows were new — the pager's shrinkage
        // loop wants the largest, not whichever copy happened to be visited last.
        added = Math.max(added, rows.filter((reply) => !isHiddenAuthor(reply.posterAddress)).length);
      });
      renderThread();
      return added;
    },
    // As loadMoreCommentReplies: stale when the pager is replaced or dropped or the thread is not on
    // top, so a page that comes back after Back revealed this thread again still lands.
    isStale: () => threadPagers.get(postId) !== pager || threadStack[threadStack.length - 1] !== postId,
    onUpdate: () => renderThread(),
  });
}

/** Over the window, so it's seen wherever Reply was clicked (K 2027-01-01). */
function sayCannotReplyYet() { noticeInPanel("Can't Reply Yet", KAPOSTS_REPLY_NOT_ON_NETWORK); }

async function submitReply(parent, text) {
  // A reply names its parent by txid. To a post of yours still pending, failed or not confirmed
  // it would go out with no parent - the fee paid and the reply lost - so it waits, as Retry does
  // (the composer and the pinned bar check first and keep the words; this is the backstop). The
  // freshest copy is read: the one the composer captured may predate the parent landing.
  const freshParent = findPost(parent?.id) || parent;
  if (!kapostsCanReplyTo(freshParent)) {
    sayCannotReplyYet();
    return;
  }
  parent = freshParent;
  const comment = makeLocalPost(text);
  // What a retry needs if the parent has left memory by then (iOS ee5ec98).
  comment.parentRemoteId = parent.remoteId;
  comment.parentPosterPubkey = parent.posterPubkey || null;
  // The indexer orders replies newest first, so the new one goes to the TOP straight away
  // rather than out of view at the bottom (iOS 7f82118).
  mutatePost(parent.id, (p) => { p.comments = [comment, ...p.comments]; });
  // Answering a reply inside an open thread (someone's reply to your post): open its replies, so
  // yours shows right under it instead of behind "View 1 reply" (iOS da3e953). The page that loads
  // with it keeps this reply (loadCommentReplies merges by id). Only a reply listed under the
  // thread's post has replies that open in place.
  const openThread = findPost(threadStack[threadStack.length - 1]);
  if (openThread && openThread.id !== parent.id && !expandedCommentIds.has(parent.id)
    && (openThread.comments || []).some((entry) => entry.id === parent.id)) {
    expandedCommentIds.add(parent.id);
    loadCommentReplies(parent);
  }
  renderThread();
  // Same 5s undo window as every other interaction: the optimistic comment shows
  // immediately, the on-chain submit fires when the toast's countdown runs out,
  // and Undo removes the comment before anything hits the network.
  scheduleUndoable(`comment:${comment.id}`, async () => {
    const owner = accountGuard(() => deps?.engine?.address);
    try {
      const txid = await submitKaPostReply({
        engine: deps.engine, text, postId: parent.remoteId, parentAuthorPubkey: parent.posterPubkey,
        // @mentions work in comments exactly like in posts: resolved client-side to pubkeys.
        mentionedPubkeys: await mentionsForOwner(text, owner),
      });
      sessionReplyIds.add(txid);
      mutatePost(comment.id, (p) => { p.remoteId = txid; p.delivery = "sent"; });
      if (deps.engine?.address && parent.posterAddress === deps.engine.address) extendSelfThreadChain(parent.id, comment.id);
    } catch (error) {
      mutatePost(comment.id, (p) => { p.delivery = kapostsFailureDelivery(error); });
      deps.appendEngineLog?.(`KaPost reply failed: ${error.message}`);
    }
    renderThread();
  }, () => {
    mutatePost(parent.id, (p) => { p.comments = p.comments.filter((c) => c.id !== comment.id); });
    renderThread();
    // An undone reply reopens the reply composer with its parent attached and the words still in
    // it, wherever it was written - the pinned box or the composer (iOS restoreDraft).
    openComposer(null, { replyTarget: parent });
    if (composerInput && !composerEl.hidden) {
      composerInput.value = text;
      composerInput.dispatchEvent(new Event("input", { bubbles: true }));
      focusComposerAtEnd();
    }
  }, null, { text, replyTarget: parent });
}

function retryPost(post) {
  // Only a post that didn't go through: one not confirmed may have landed (iOS e5a9b11).
  if (post?.delivery !== "failed") return;
  // A failed THREAD resumes its remaining chain instead of re-posting just the root.
  if (threadRemainders.has(post.id)) {
    continueThread(post.id);
    return;
  }
  mutatePost(post.id, (p) => { p.delivery = "pending"; });
  renderAll();
  // A failed REPLY goes out again as a reply to the post it answers (iOS retryPost resolves the
  // parent); re-sending it as a top-level post would put a stray answer in the feed.
  const parent = findParentOf(post.id);
  const owner = accountGuard(() => deps?.engine?.address);
  (async () => {
    try {
      let txid;
      if (parent) {
        if (!parent.remoteId) throw new Error("The post this replies to is not on the network yet.");
        txid = await submitKaPostReply({
          engine: deps.engine, text: post.text, postId: parent.remoteId, parentAuthorPubkey: parent.posterPubkey,
          mentionedPubkeys: await mentionsForOwner(post.text, owner),
        });
        sessionReplyIds.add(txid);
      } else if (post.parentRemoteId) {
        // A reply whose parent has left memory (a thread segment, a page gone) is still a reply
        // (iOS ee5ec98): it never falls through to a top-level post.
        txid = await submitKaPostReply({
          engine: deps.engine, text: post.text, postId: post.parentRemoteId, parentAuthorPubkey: post.parentPosterPubkey,
          mentionedPubkeys: await mentionsForOwner(post.text, owner),
        });
        sessionReplyIds.add(txid);
      } else if (post.quoted) {
        // A failed quote goes out again as the quote it was, never as plain text (iOS f28f1dc).
        if (!post.quoted.remoteId || !post.quoted.posterPubkey) throw new Error("The quoted post can't be found to quote it again.");
        txid = await submitKaPostQuote({ engine: deps.engine, text: post.text, contentId: post.quoted.remoteId, quotedAuthorPubkey: post.quoted.posterPubkey });
        // The failure took the repost mark off (scheduleQuote), so it comes back with this.
        const quotedPost = allPostLists().find((candidate) => candidate.remoteId === post.quoted.remoteId);
        if (quotedPost) mutatePost(quotedPost.id, (p) => restoreKaPostRepost(p, true));
      } else if (post.poll) {
        // And a failed poll as the poll: its options, and its full length again from now, so a
        // late retry never puts an already-closed poll on chain (iOS IOS-093). The length is the
        // one chosen at compose time (iOS df4aba6), so a second retry is not longer than the first;
        // a poll without one (read from the network) keeps the old derivation.
        const chosen = Number(post.poll.length);
        const length = Math.max(Number.isFinite(chosen) && chosen > 0 ? chosen : (Number(post.poll.closesAt) || 0) - (Number(post.timestamp) || 0), 60 * 1000);
        const closesAt = Date.now() + length;
        mutatePost(post.id, (p) => { if (p.poll) p.poll.closesAt = closesAt; });
        txid = await submitKaPoll({ engine: deps.engine, question: post.text, options: post.poll.options, closesAtMs: closesAt, mentionedPubkeys: await mentionsForOwner(post.text, owner), postsOn: postsFeatureOn() });
      } else {
        txid = await submitKaPost({ engine: deps.engine, text: post.text, mentionedPubkeys: await mentionsForOwner(post.text, owner), postsOn: postsFeatureOn() });
      }
      mutatePost(post.id, (p) => { p.remoteId = txid; p.delivery = "sent"; });
    } catch (error) {
      mutatePost(post.id, (p) => { p.delivery = kapostsFailureDelivery(error); p.failureReason = error?.message || String(error); });
      deps.appendEngineLog?.(`KaPost retry failed: ${userFacingError(error)}`);
    }
    renderAll();
  })();
}

// ---------------------------------------------------------------------------
// Composer + meter
// ---------------------------------------------------------------------------

// iOS KaPostCharacterMeter: a ring filling toward the 25,000 limit, visible from the first
// character, orange with a live remaining count in the final 10%, red at the wall.
function updateMeter(input, meter, submit = null) {
  const limit = KAPOSTS_POST_CHARACTER_LIMIT;
  // Counted in UTF-8 bytes, what the transaction carries (KaPost 369794e postLength): an emoji is
  // four, a Chinese character three. Counted in characters, a post in a non-Latin script passed the
  // meter and was too long for one transaction.
  if (input.value.length * 3 > limit && kapostsPostLength(input.value) > limit) input.value = kapostsClampBytes(input.value, limit);
  const count = kapostsPostLength(input.value);
  const remaining = limit - count;
  const progress = Math.min(1, count / limit);
  const nearLimit = progress >= 0.9;
  meter.hidden = count === 0;
  meter.classList.toggle("near", nearLimit && remaining > 0);
  meter.classList.toggle("over", remaining <= 0);
  const circumference = 2 * Math.PI * 8;
  meter.innerHTML = `
    ${nearLimit ? `<span class="kaposts-meter-count">${remaining}</span>` : ""}
    <svg class="kaposts-meter-ring" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" class="track"/>
      <circle cx="10" cy="10" r="8" class="fill" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${(circumference * (1 - progress)).toFixed(2)}"/>
    </svg>`;
  if (submit) submit.disabled = input.value.trim().length === 0;
  if (input === composerInput) scheduleComposerFeeEstimate();
  // The pinned reply box's arrow is grey and inert while there is nothing to send (iOS).
  if (input === replyInput && replySend) replySend.disabled = input.value.trim().length === 0;
}

// Live network-fee estimate while typing (Settings > Show Fee Estimate), matching the chat
// composer's behaviour. Debounced: the estimate asks the node, and typing is faster than that.
let composerFeeTimer = null;
let composerFeeToken = 0;
function scheduleComposerFeeEstimate() {
  const row = composerEl?.querySelector("[data-kaposts-composer-fee]");
  if (!row) return;
  const text = String(composerInput?.value || "").trim();
  if (!text || !deps.showFeeEstimate?.() || !deps.estimatePostFeeKas) { row.hidden = true; return; }
  if (composerFeeTimer) clearTimeout(composerFeeTimer);
  const token = ++composerFeeToken;
  composerFeeTimer = setTimeout(async () => {
    try {
      const feeKas = await deps.estimatePostFeeKas(text);
      if (token !== composerFeeToken) return;
      if (feeKas == null) { row.hidden = true; return; }
      row.textContent = `Est. fee: ${Number(feeKas).toFixed(8)} ${KAS_UNIT}`;
      row.hidden = false;
    } catch {
      if (token === composerFeeToken) row.hidden = true;
    }
  }, 450);
}

// Thread segments stacked in the composer (X-style "+"), oldest first.
let composerThreadSegments = [];
/// Where the editor's post sits among them when an earlier one was brought back (K 5.7 467c7d75, owner 2026-12-30); null is the end.
let composerEditorIndex = null;
function composerEditorSlot() { return Math.min(composerEditorIndex ?? composerThreadSegments.length, composerThreadSegments.length); }
/// Everything that would be posted right now: the stacked posts, with the editor's text in its place.
function allComposerSegments(text = String(composerInput?.value || "").trim()) {
  const all = [...composerThreadSegments];
  if (text) all.splice(composerEditorSlot(), 0, text);
  return all;
}
/// A stacked post clicked: it comes back into the editor, and what was there takes its own place in the thread.
function bringBackThreadSegment(index) {
  if (!(index >= 0 && index < composerThreadSegments.length)) return;
  const slot = composerEditorSlot(), all = allComposerSegments();
  const target = all.length > composerThreadSegments.length && index >= slot ? index + 1 : index;
  const [body] = all.splice(target, 1);
  composerThreadSegments = all;
  composerEditorIndex = target === all.length ? null : target;
  composerInput.value = body;
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
  focusComposerAtEnd();
}
function removeThreadSegment(index) {
  if (!(index >= 0 && index < composerThreadSegments.length)) return;
  const slot = composerEditorSlot();
  composerThreadSegments.splice(index, 1);
  if (composerEditorIndex != null) {
    const moved = index < slot ? slot - 1 : slot;
    composerEditorIndex = moved >= composerThreadSegments.length ? null : moved;
  }
  renderComposerExtras();
}

function composerSegmentsAfterEl() { return document.querySelector("[data-kaposts-thread-segments-after]"); }
function composerSegmentsEl() { return document.querySelector("[data-kaposts-thread-segments]"); }
function composerThreadAddEl() { return document.querySelector("[data-kaposts-thread-add]"); }

// Applies a toolbar button to whatever is selected in the composer, then restores focus and puts
// the selection where the edit says it belongs (inside fresh markers, or over the link target).
function applyComposerFormatting(action) {
  if (!composerInput) return;
  const edit = applyKaPostsMarkdownAction(action, composerInput.value, composerInput.selectionStart, composerInput.selectionEnd);
  composerInput.value = edit.text;
  composerInput.focus();
  composerInput.setSelectionRange(edit.selectionStart, edit.selectionEnd);
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
}

function renderComposerThreadUi() {
  const listEl = composerSegmentsEl();
  const addBtn = composerThreadAddEl();
  const trimmed = composerInput ? composerInput.value.trim() : "";
  const total = composerThreadSegments.length + (trimmed ? 1 : 0);
  // the posts before the editor's over it, those after it under it; each is clicked to write on it again
  const slot = composerEditorSlot();
  const cardHtml = (segment, index) => `
      <div class="kaposts-thread-segment">
        <button type="button" class="kaposts-thread-segment-open" data-kaposts-thread-edit="${index}" title="Edit">
          <span class="kaposts-thread-segment-num">${index < slot ? index + 1 : index + 2}</span>
          <span class="kaposts-thread-segment-text">${deps.escapeHtml(segment)}</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/></svg>
        </button>
        <button type="button" class="kaposts-thread-segment-remove" data-kaposts-thread-remove="${index}" aria-label="Remove segment">×</button>
      </div>`;
  const cards = composerThreadSegments.map(cardHtml);
  for (const [el, shown] of [[listEl, cards.slice(0, slot)], [composerSegmentsAfterEl(), cards.slice(slot)]]) {
    if (!el) continue;
    el.hidden = shown.length === 0;
    el.innerHTML = shown.join("");
  }
  // The + appears once you type, and never while quoting or replying - both are one post about
  // one other post, so neither stacks into a thread.
  if (addBtn) addBtn.hidden = Boolean(composerKeptSource) || Boolean(composerQuoteTarget) || Boolean(composerReplyTarget) || Boolean(composerEditTarget) || !trimmed || Boolean(composerPoll) || composerScheduleAt != null || Boolean(composerScheduledEdit) || Boolean(quickCompose);
  // Create Thread beside Poll and Schedule; with a thread begun, + Add to thread on its own row (K 5.7 467c7d75)
  if (addBtn) {
    const begun = composerThreadSegments.length > 0;
    addBtn.textContent = begun ? "＋ Add to thread" : "Create Thread";
    addBtn.className = begun ? "kaposts-thread-add" : "kaposts-chip";
  }
  // iOS KaPostComposerView's header: an edit is "Edit Post" / "Save" whatever it edits, a reply
  // "Reply to Post" / "Reply", a quote "Quote Post"; this runs on every keystroke, so each mode
  // has to win here or the next render resets it.
  if (composerTitle) {
    composerTitle.textContent = composerEditTarget ? "Edit Post"
      : composerScheduledEdit ? "Edit Scheduled Post"
        : composerReplyTarget ? "Reply to Post"
        : composerQuoteTarget ? "Quote Post"
          : (composerThreadSegments.length ? "New Thread" : "New Post");
  }
  if (composerSubmit) {
    composerSubmit.textContent = composerEditTarget || composerScheduledEdit ? "Save"
      : composerReplyTarget ? "Reply"
        : composerPoll ? "Post Poll"
          : composerScheduleAt != null ? "Schedule"
            : (total > 1 ? `Post All (${total})` : "Post");
    // A poll posts only with its question and two to four valid options (iOS canPost).
    // A reply or quote is never posted as a plain post: off until its source loads (iOS ee5ec98).
    composerSubmit.disabled = composerKeptSource ? true : composerPoll ? !(trimmed && pollEditorValid()) : total === 0 && !quickCompose?.link;
  }
  renderComposerSourceNotice();
  if (composerInput) {
    composerInput.placeholder = composerReplyTarget
      ? "Post your reply"
      : composerQuoteTarget
        ? "Add a comment"
        : (composerThreadSegments.length ? "Add another post" : "What's happening on Kaspa?");
  }
}

/// Puts an undone draft back where it was written, so the five seconds are a chance to fix
/// something rather than a chance to lose it (iOS restoreDraft).
function restoreComposerDraft(text, { quoted = null, segments = [], pollOptions = null } = {}) {
  const value = String(text || "");
  if (!value.trim()) return;
  // Straight back into the composer, as iOS restoreDraft does: the zero-balance gate guards the
  // create-post button, not the way back to writing already done.
  openComposer(quoted);
  composerThreadSegments = [...segments];
  composerEditorIndex = null;
  // An undone poll comes back as a poll, its options filled in (iOS 2c9e1ec); the length is not
  // carried and starts again at the default 24 hours, as on iOS.
  if (Array.isArray(pollOptions) && pollOptions.length) {
    composerPoll = { options: [...pollOptions], lengthMs: 86400000 };
    composerScheduleAt = null;
    renderComposerExtras();
  }
  composerInput.value = value;
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
  renderComposerThreadUi();
  focusComposerAtEnd();
}

/// The reply bar grows with what is being typed instead of staying one line tall and scrolling
/// its own middle out of view - the same rule the chat and group composers already follow. Capped
/// at the field's CSS max-height so the two cannot disagree; past that it scrolls, because a reply
/// box that keeps growing pushes the post being replied to off the screen (iOS caps it at 92pt for
/// exactly that reason).
/// The inline reply box grows with what is typed, then scrolls - a box that keeps growing pushes
/// the post being answered off the screen.
const REPLY_MAX_HEIGHT_PX = 140;
function autoGrowReply() {
  growField(replyInput, REPLY_MAX_HEIGHT_PX);
}

// The zero-balance gate lives on the create-post button (iOS createPostButton) and on the
// thread's pinned reply box - not here: a reply or quote composer, an edit, a reopened draft and
// an undone post all open as they are.
function openComposer(quoteTarget = null, { replyTarget = null, editTarget = null } = {}) {
  quickCompose = null;
  renderQuickComposerCard();
  editingDraftId = null;
  composerKeptSource = null;
  composerScheduledEdit = null;
  composerEditTarget = editTarget;
  // Replying is a composer now, not a bar under the thread: the whole screen to write in, with
  // the post being answered rendered below - the same card a quote shows.
  composerReplyTarget = replyTarget;
  quoteTarget = replyTarget || quoteTarget;
  composerQuoteTarget = replyTarget ? null : quoteTarget;
  if (composerInput) composerInput.placeholder = replyTarget ? "Post your reply" : quoteTarget ? "Add a comment" : "What's happening on Kaspa?";
  // Edit mode opens on the post's current text (no threading, no draft prompt on close).
  composerInput.value = editTarget ? dropMentionEndings(editTarget.text) : "";
  composerSubmit.disabled = !editTarget;
  composerMeter.hidden = true;
  composerThreadSegments = [];
  composerEditorIndex = null;
  renderComposerQuoteCard(quoteTarget);
  composerPoll = null;
  composerScheduleAt = null;
  renderComposerExtras();
  renderComposerThreadUi();
  composerEl.hidden = false;
  renderComposerHubCard();
  renderComposerRoomCard();
  renderComposerKCard();
  focusComposerAtEnd();
}

/// Focuses the composer with the caret at the end of what it holds (K 9e6d97bf): an edit, a
/// reopened draft or an undone post carries on from where its words stop, not before the first
/// letter. Set before the focus too, so the @suggestions (which follow the caret) read it there.
function focusComposerAtEnd() {
  if (!composerInput) return;
  const toEnd = () => {
    const end = composerInput.value.length;
    try { composerInput.setSelectionRange(end, end); } catch { /* not a text field */ }
  };
  toEnd();
  composerInput.focus();
  toEnd();
}

/// The post this composer is about, five lines of it, with who wrote it and when (iOS
/// quotedPostCard).
// Quoting a plain repost (no words of its own) shows the post it reposted, as the feed's quote card
// does (K 01f71184 quotedPostCard); the quote still names the repost you picked.
function renderComposerQuoteCard(target) {
  composerQuote.hidden = !target;
  const shown = composerQuoteShown(target, target?.quoted ? repostOrigins.cached(target.quoted) : null);
  composerQuote.innerHTML = shown
    ? `
      ${quoteCardHeadHtml(shown, { withTime: true })}
      <span>${markdownPreviewHtml(shown.text)}</span>`
    : "";
}

/// Says why Post is off while a reopened draft's source hasn't loaded (iOS ee5ec98 sourceNotice).
function renderComposerSourceNotice() {
  if (!composerQuote) return;
  let notice = composerQuote.parentElement?.querySelector("[data-kaposts-composer-source-notice]");
  const text = draftSourceNotice(composerKeptSource);
  if (!notice) {
    if (!text) return;
    notice = document.createElement("p");
    notice.className = "field-hint";
    notice.dataset.kapostsComposerSourceNotice = "";
    composerQuote.after(notice);
  }
  notice.hidden = !text;
  notice.textContent = text || "";
}

/// A pre-written post from KaPlay's Share to KaPost (KaPost 9e22075 presentPendingComposeLink): the
/// new-post composer, filled in; nothing is sent until the person clicks Post. A composer already
/// open keeps what is being written, and this post opens when it closes. A confirmed 0 KAS gets the
/// funding card, as the create-post button does.
let pendingComposeText = null;
export function openKaPostComposerWithText(text) {
  if (!deps || !composerEl) return;
  if (!composerEl.hidden) { pendingComposeText = text; return; }
  if (deps.isChattingBalanceZero?.()) { deps.showFundingGate?.(); return; }
  openComposer();
  composerInput.value = kapostsClampBytes(String(text || ""), KAPOSTS_POST_CHARACTER_LIMIT);
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
}

/// KaPost's composer over another screen (K 518fdc8c KaPostQuickComposer): KaPlay's Share to KaPost
/// slides it up over the game instead of leaving for KaPost. Post sends the post at once - there is
/// no feed here for the five-second undo - and the X closes it, leaving you where you were. A
/// challenge link in the text shows as the card the feed will draw, and goes back on the end of
/// the post when it is sent. `onPosting()` runs on Post; `onResult({ ok, txId } | { unknown,
/// error } | { error })` when the send is over - an unknown outcome may have gone out, so the
/// caller must not offer a second post (audit 2026-11-24 #8). False when it couldn't open (another
/// post being written, or no KAS: the funding card shows).
let quickCompose = null;   // { onPosting, onResult, link }
export function openKaPostQuickComposer(text, { onPosting = () => {}, onResult = () => {} } = {}) {
  if (!deps || !composerEl || !composerEl.hidden) return false;
  if (deps.isChattingBalanceZero?.()) { deps.showFundingGate?.(); return false; }
  const value = kapostsClampBytes(String(text || ""), KAPOSTS_POST_CHARACTER_LIMIT);
  const found = arcadeChallengeIn(value);
  openComposer();
  quickCompose = { onPosting, onResult, link: found ? found.raw : null, challenge: found?.challenge || null };
  composerInput.value = found ? found.bodyText : value;
  renderQuickComposerCard();
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
  renderComposerExtras();
  return true;
}

/// The quick composer's challenge card, under the text (gone in every other composer).
function renderQuickComposerCard() {
  let holder = composerEl?.querySelector("[data-kaposts-composer-link-card]");
  if (!quickCompose?.challenge) { if (holder) holder.hidden = true; return; }
  if (!holder) {
    holder = document.createElement("div");
    holder.className = "kaposts-composer-link-card";
    holder.dataset.kapostsComposerLinkCard = "";
    composerInput.after(holder);
  }
  holder.hidden = false;
  holder.innerHTML = arcadeChallengeCardHtml(quickCompose.challenge, null);
}

/// A Kaspa Hub card's link in the text being written, drawn under it as the post will draw it (K
/// 961fc05a: KaspaHubLinkCard in the composer, inert there), with an x that takes the link out.
function renderComposerHubCard() {
  if (!composerEl || !composerInput) return;
  const found = composerEl.hidden ? null : hubLinkIn(composerInput.value);
  let holder = composerEl.querySelector("[data-kaposts-composer-hub-card]");
  if (!found) { if (holder) { holder.hidden = true; holder.dataset.slug = ""; } return; }
  if (!holder) {
    holder = document.createElement("div");
    holder.className = "kaposts-composer-link-card kaposts-composer-hub-card";
    holder.dataset.kapostsComposerHubCard = "";
    holder.addEventListener("click", (event) => {
      if (!event.target.closest("[data-kaposts-composer-hub-remove]")) return;
      const link = hubLinkIn(composerInput.value);
      if (!link) return;
      composerInput.value = composerInput.value.split(link.raw).join("").trim();
      composerInput.dispatchEvent(new Event("input", { bubbles: true }));
      composerInput.focus();
    });
    composerInput.after(holder);
  }
  holder.hidden = false;
  // Only when the card itself changes, so typing stays cheap.
  if (holder.dataset.slug === found.slug) return;
  holder.dataset.slug = found.slug;
  holder.innerHTML = `${hubLinkCardHtml(found.slug, null)}<button type="button" class="kaposts-composer-hub-remove" data-kaposts-composer-hub-remove aria-label="Remove"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m9 9 6 6M15 9l-6 6"/></svg></button>`;
}

/// A public chat room's link in the text being written, the same way (K 709ab132 removablePreview).
function renderComposerRoomCard() {
  if (!composerEl || !composerInput) return;
  const found = composerEl.hidden ? null : roomLinkIn(composerInput.value, deps.roomLinkChannel);
  let holder = composerEl.querySelector("[data-kaposts-composer-room-card]");
  if (!found) { if (holder) { holder.hidden = true; holder.dataset.room = ""; } return; }
  if (!holder) {
    holder = document.createElement("div");
    holder.className = "kaposts-composer-link-card kaposts-composer-hub-card";
    holder.dataset.kapostsComposerRoomCard = "";
    holder.addEventListener("click", (event) => {
      if (!event.target.closest("[data-kaposts-composer-room-remove]")) return;
      const link = roomLinkIn(composerInput.value, deps.roomLinkChannel);
      if (!link) return;
      composerInput.value = link.bodyText;
      composerInput.dispatchEvent(new Event("input", { bubbles: true }));
      composerInput.focus();
    });
    composerInput.after(holder);
  }
  holder.hidden = false;
  if (holder.dataset.room === found.channel) return;
  holder.dataset.room = found.channel;
  holder.innerHTML = `${roomLinkCardHtml(found.channel, null)}<button type="button" class="kaposts-composer-hub-remove" data-kaposts-composer-room-remove aria-label="Remove"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m9 9 6 6M15 9l-6 6"/></svg></button>`;
}

/// A gift, invite, gift request, profile or post link in the text being written, drawn under it as the post will draw
/// it (K 217f59ed, inert there), with an x that takes the link out.
function renderComposerKCard() {
  if (!composerEl || !composerInput) return;
  const found = composerEl.hidden ? null : deps.kLinkIn?.(composerInput.value) || null;
  let holder = composerEl.querySelector("[data-kaposts-composer-k-card]");
  if (!found) { if (holder) { holder.hidden = true; holder.dataset.raw = ""; } return; }
  if (!holder) {
    holder = document.createElement("div");
    holder.className = "kaposts-composer-link-card kaposts-composer-hub-card";
    holder.dataset.kapostsComposerKCard = "";
    holder.addEventListener("click", (event) => {
      if (!event.target.closest("[data-kaposts-composer-k-remove]")) return;
      const link = deps.kLinkIn?.(composerInput.value);
      if (!link) return;
      composerInput.value = link.bodyText;
      composerInput.dispatchEvent(new Event("input", { bubbles: true }));
      composerInput.focus();
    });
    composerInput.after(holder);
  }
  holder.hidden = false;
  if (holder.dataset.raw === found.raw) return;
  holder.dataset.raw = found.raw;
  const card = deps.buildKaPostKCard?.(found.raw, { author: deps.engine?.address || null, interactive: false });
  holder.replaceChildren(...(card ? [card] : []));
  holder.insertAdjacentHTML("beforeend", `<button type="button" class="kaposts-composer-hub-remove" data-kaposts-composer-k-remove aria-label="Remove"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m9 9 6 6M15 9l-6 6"/></svg></button>`);
}

/// Post in the quick composer: sent now, the link back on the end.
function submitQuickComposer() {
  const handlers = quickCompose;
  const body = String(composerInput.value || "").trim();
  const text = handlers.link ? (body ? `${body}\n\n${handlers.link}` : handlers.link) : body;
  if (!text) return;
  closeComposer({ keepDraft: false });
  try { handlers.onPosting(); } catch { /* the caller's state only */ }
  const owner = accountGuard(() => deps?.engine?.address);
  (async () => {
    try {
      const txid = await submitKaPost({ engine: deps.engine, text, mentionedPubkeys: await mentionsForOwner(text, owner), postsOn: postsFeatureOn() });
      const post = makeLocalPost(text);
      post.remoteId = txid;
      post.delivery = "sent";
      localPosts.unshift(post);
      renderAll();
      try { handlers.onResult({ ok: true, txId: txid }); } catch { /* the caller's state only */ }
    } catch (error) {
      deps.appendEngineLog?.(`KaPost quick post failed: ${error?.message || error}`);
      // what was written isn't lost with the closed composer; one that may have gone out isn't kept, or it would be posted twice
      const unknown = kapostOutcomeUnknown(error);
      const kept = !unknown && saveRescuedScheduledDraft(text, owner.account);
      try { handlers.onResult(unknown ? { unknown: true, error } : { error, note: kept ? DRAFTS_KEPT : "" }); } catch { /* the caller's state only */ }
    }
  })();
}

// Poll and Schedule (iOS 3b1aecf extrasAvailable) belong to a plain new post: never to a reply, a
// quote, an edit, a thread - or a reopened draft, whose composer iOS opens without them - nor to
// the quick composer over a game, which posts one post at once.
function composerExtrasAllowed() {
  return !composerQuoteTarget && !composerReplyTarget && !composerEditTarget && (!editingDraftId || draftIsPoll)
    && !composerScheduledEdit && composerThreadSegments.length === 0 && !quickCompose;
}

/// "Sep 24, 2026 at 9:27 AM" style, as iOS DateFormatter.localizedString(.medium, .short).
function scheduleWhenText(ms) {
  return new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function renderComposerExtras() {
  const pollEditor = document.querySelector("[data-kaposts-poll-editor]");
  const scheduleRow = document.querySelector("[data-kaposts-schedule-editor]");
  const pollToggle = document.querySelector("[data-kaposts-poll-toggle]");
  const scheduleToggle = document.querySelector("[data-kaposts-schedule-toggle]");
  const allowed = composerExtrasAllowed();
  // An edited scheduled post keeps Schedule (Reschedule) and its time, never a poll; the time can't
  // be cleared (K 5d9bb760 extrasRow / scheduleRow).
  const scheduleAllowed = allowed || Boolean(composerScheduledEdit);
  // iOS extrasRow: both chips stay while extras are allowed. Poll toggles to a filled "Remove
  // poll"; Schedule reads "Reschedule" (filled) once a time is set, and is dimmed and disabled
  // while a poll is on.
  if (pollToggle) {
    pollToggle.hidden = !allowed;
    pollToggle.classList.toggle("filled", Boolean(composerPoll));
    const label = pollToggle.querySelector("span");
    if (label) label.textContent = composerPoll ? "Remove poll" : "Poll";
  }
  if (scheduleToggle) {
    scheduleToggle.hidden = !scheduleAllowed;
    scheduleToggle.disabled = Boolean(composerPoll);
    scheduleToggle.classList.toggle("filled", composerScheduleAt != null);
    const label = scheduleToggle.querySelector("span");
    if (label) label.textContent = composerScheduleAt != null ? "Reschedule" : "Schedule";
  }
  if (pollEditor) {
    pollEditor.hidden = !(allowed && composerPoll);
    if (composerPoll) {
      const list = pollEditor.querySelector("[data-kaposts-poll-options]");
      if (list) {
        list.innerHTML = composerPoll.options.map((option, index) => `
          <div class="kaposts-poll-option-row">
            <input class="kaposts-reply-input" type="text" placeholder="Option ${index + 1}" value="${deps.escapeHtml(option)}" data-kaposts-poll-option="${index}" />
            ${composerPoll.options.length > KAPOSTS_POLL_MIN_OPTIONS ? `<button type="button" class="kaposts-thread-segment-remove" data-kaposts-poll-option-remove="${index}" aria-label="Remove option">×</button>` : ""}
          </div>`).join("");
      }
      const add = pollEditor.querySelector("[data-kaposts-poll-add]");
      if (add) add.hidden = composerPoll.options.length >= KAPOSTS_POLL_MAX_OPTIONS;
      const length = pollEditor.querySelector("[data-kaposts-poll-length]");
      if (length) length.value = String(composerPoll.lengthMs);
    }
  }
  if (scheduleRow) {
    scheduleRow.hidden = !(scheduleAllowed && composerScheduleAt != null);
    const remove = scheduleRow.querySelector("[data-kaposts-schedule-remove]");
    if (remove) remove.hidden = Boolean(composerScheduledEdit);
    const label = scheduleRow.querySelector("[data-kaposts-schedule-label]");
    if (label) label.textContent = composerScheduleAt != null ? `Scheduled for ${scheduleWhenText(composerScheduleAt)}` : "";
  }
  renderComposerThreadUi();
}

/// The options a poll would post: trimmed, the empty ones left out (iOS validPollOptions).
function validPollOptions() {
  return (composerPoll?.options || []).map((o) => String(o || "").trim()).filter(Boolean);
}
function pollEditorValid() {
  if (!composerPoll) return true;
  const options = validPollOptions();
  if (options.length < KAPOSTS_POLL_MIN_OPTIONS || options.length > KAPOSTS_POLL_MAX_OPTIONS) return false;
  // XP-007: counted in Unicode scalars, as the indexer counts them (not UTF-16 `length`).
  if (options.some((o) => pollOptionLength(o) > KAPOSTS_POLL_OPTION_MAX_LENGTH)) return false;
  return new Set(options).size === options.length;
}

// --- Schedule picker (iOS extrasRow's sheet): a time 5 minutes to 30 days out ---------------
function scheduleSheetEl() { return document.querySelector("[data-kaposts-schedule-sheet]"); }
function localInputValue(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function scheduleSheetPick() {
  const input = scheduleSheetEl()?.querySelector("[data-kaposts-schedule-input]");
  const when = input ? new Date(input.value).getTime() : NaN;
  if (!Number.isFinite(when)) return null;
  // Clamped into the picker's range, as the iOS DatePicker's `in:` range clamps.
  const now = Date.now();
  return Math.min(now + KAPOSTS_SCHEDULE_MAX_MS, Math.max(now + KAPOSTS_SCHEDULE_MIN_MS, when));
}
function syncScheduleSheetButton() {
  const sheet = scheduleSheetEl();
  const confirm = sheet?.querySelector("[data-kaposts-schedule-confirm]");
  if (!confirm) return;
  const pick = scheduleSheetPick();
  confirm.textContent = pick != null ? `Schedule for ${scheduleWhenText(pick)}` : "Schedule";
  confirm.disabled = pick == null;
}
function openScheduleSheet() {
  const sheet = scheduleSheetEl();
  const input = sheet?.querySelector("[data-kaposts-schedule-input]");
  if (!sheet || !input) return;
  const now = Date.now();
  input.min = localInputValue(now + KAPOSTS_SCHEDULE_MIN_MS);
  input.max = localInputValue(now + KAPOSTS_SCHEDULE_MAX_MS);
  input.value = localInputValue(composerScheduleAt ?? now + 60 * 60 * 1000);
  syncScheduleSheetButton();
  sheet.hidden = false;
  input.focus();
}
function closeScheduleSheet() {
  const sheet = scheduleSheetEl();
  if (sheet) sheet.hidden = true;
}

async function closeComposer({ keepDraft = null } = {}) {
  // Closing with unfinished writing in the box is the moment a draft is worth anything. Asked
  // rather than assumed in both directions: saving silently fills the list with abandoned
  // half-sentences, and discarding silently is how people lose what they were writing.
  const hasContent = [String(composerInput?.value || ""), ...composerThreadSegments].some((s) => s.trim());
  let save = keepDraft;
  if (composerEditTarget) save = false; // an edit is not a draft
  if (composerScheduledEdit) save = false; // closing an edited scheduled post discards the changes (K 5d9bb760)
  // The quick composer's X just closes it, back to the game (K KaPostQuickComposer).
  if (quickCompose) save = false;
  if (save === null && hasContent) {
    // iOS ComposerCloseOptionsSheet: each choice says what happens to the post. Closing the
    // chooser itself (Escape, backdrop) keeps you in the composer with nothing lost.
    const choice = await deps.chooseDialog?.({
      title: "Save this post?",
      options: [
        { id: "save", title: "Save Draft", subtitle: "Keep it in Drafts to finish later." },
        { id: "discard", title: "Discard", subtitle: "Throw this away.", destructive: true },
      ],
    });
    if (choice == null) return;
    save = choice === "save";
  }
  if (save) saveDraftFromComposer();

  closeScheduleSheet();
  composerEl.hidden = true;
  renderComposerHubCard();
  renderComposerRoomCard();
  renderComposerKCard();
  composerPoll = null;
  composerScheduleAt = null;
  composerQuoteTarget = null;
  // Cleared with the rest: a reply composer closed and reopened as a new post would otherwise
  // still submit as a reply to whatever it was last pointed at.
  composerReplyTarget = null;
  composerEditTarget = null;
  composerScheduledEdit = null;
  composerThreadSegments = [];
  composerEditorIndex = null;
  editingDraftId = null;
  composerKeptSource = null;
  quickCompose = null;
  renderQuickComposerCard();
  renderComposerThreadUi();
  if (save) renderAll();
  if (pendingComposeText != null) {
    const text = pendingComposeText;
    pendingComposeText = null;
    openKaPostComposerWithText(text);
  }
}

// Saving an edit (iOS 2d483a7, 90331bc): the new text shows at once, the usual 5s undo puts
// the previous text back exactly, then the edit goes on chain; a failed transaction restores
// the old text. The green check counts from the edit landing.
const DRAFTS_KEPT = "Your text is in Drafts.";
function scheduleEdit(post, text) {
  const next = String(text || "").trim();
  // an old mention opens in the editor without its ending: that alone is no change to send
  if (!post.remoteId || !next || next === post.text || next === dropMentionEndings(post.text)) return;
  // A second edit while the first is still in its undo window replaces it (KaPost 369794e): the
  // held one is undone first - back to the text before both, which never left - so the new edit
  // starts from there and its own Undo goes back to it. Cancelling it after showing the new text
  // ran the first one's Undo over it, and the post showed its old text while the new one went out.
  cancelUndoable(`edit:${post.id}`);
  // the two hours ended while it was being written: said, and its words kept (K 734f65fe)
  if (KAPOSTS_EDIT_WINDOW_MS - (Date.now() - post.timestamp) <= 0) {
    saveRescuedScheduledDraft(next, post.posterAddress);
    deps.alertDialog?.({ title: "Posts", message: "A post can be edited for two hours, and they're over for this one. Your text is in Drafts.", confirmLabel: "OK" });
    renderAll();
    return;
  }
  const previous = post.text;
  const previousEditedAt = post.editedAt ?? null;
  if (next === previous) return;
  // Shown at once as an edit in flight (iOS editPost): the new text, "· edited" and the spinner.
  // Undo, or a failed transaction, puts the text and its edited state back exactly.
  const restore = (p) => { p.text = previous; p.editedAt = previousEditedAt; p.delivery = "sent"; };
  mutatePost(post.id, (p) => { p.text = next; p.editedAt = Date.now(); p.delivery = "pending"; });
  renderAll();
  scheduleUndoable(`edit:${post.id}`, async () => {
    const owner = accountGuard(() => deps?.engine?.address);
    try {
      await submitKaPostEdit({ engine: deps.engine, postId: post.remoteId, text: next, mentionedPubkeys: await mentionsForOwner(next, owner) });
      mutatePost(post.id, (p) => { p.sentAt = Date.now(); p.delivery = "sent"; });
    } catch (error) {
      // It may have landed, so the new text stays up, marked as unconfirmed (iOS ee5ec98).
      mutatePost(post.id, (p) => settleFailedKaPostEdit(p, error, restore));
      deps.appendEngineLog?.(`KaPost edit failed: ${error.message}`);
      // iOS fae6686: a failed edit says so in an alert (it used to be logged and nothing more).
      // Its words are in the Drafts of the account that wrote them (K 2d31512f).
      const kept = !kapostOutcomeUnknown(error) && saveRescuedScheduledDraft(next, owner.account);
      deps.alertDialog?.({ title: "Posts", message: kapostOutcomeUnknown(error) ? SEND_OUTCOME_UNKNOWN_MESSAGE : `Couldn't save the edit: ${actionErrorText(error)}${kept ? ` ${DRAFTS_KEPT}` : ""}`, confirmLabel: "OK" });
    }
    renderAll();
  }, () => {
    mutatePost(post.id, restore);
    renderAll();
  }, "Saving edit");
}

// Deleting one of our own posts (iOS 5a55f62): the card dims behind the 5s undo countdown -
// Undo just lifts it - then the delete goes on chain and the post leaves every list and
// comment tree; deleting the post an open thread is about closes the thread.
function scheduleDelete(post) {
  if (!post.remoteId || post.delivery !== "sent" || post.pendingDeletion || deletesInFlight.has(post.remoteId)) return;
  // The card stays dimmed until the delete is on chain (iOS pendingDeletion); the post leaving
  // every list is the whole confirmation, and a failed delete just lifts the dim.
  mutatePost(post.id, (p) => { p.pendingDeletion = true; });
  scheduleUndoable(`delete:${post.id}`, async () => {
    if (deletesInFlight.has(post.remoteId)) return;
    deletesInFlight.add(post.remoteId);
    try {
      await submitKaPostDelete({ engine: deps.engine, postId: post.remoteId });
      // its post counts one reply less, when the count had this one in it (K 38e3570e)
      const parent = post.parentRemoteId ? allPostLists().find((one) => one?.remoteId === post.parentRemoteId) : null;
      if (parent) mutatePost(parent.id, (p) => { if (p.remoteReplyCount >= Math.max((p.comments || []).length, 1)) p.remoteReplyCount -= 1; });
      removePostEverywhere(post);
    } catch (error) {
      // It may have landed: the card stays dimmed, with no second Delete on offer (iOS ee5ec98).
      mutatePost(post.id, (p) => settleFailedKaPostDelete(p, error));
      deps.appendEngineLog?.(`KaPost delete failed: ${error.message}`);
      deps.alertDialog?.({ title: "Posts", message: kapostOutcomeUnknown(error) ? SEND_OUTCOME_UNKNOWN_MESSAGE : `Couldn't delete the post: ${actionErrorText(error)}`, confirmLabel: "OK" });
    } finally {
      deletesInFlight.delete(post.remoteId);
    }
    renderAll();
  }, () => {
    mutatePost(post.id, (p) => { p.pendingDeletion = false; });
  }, "Deleting post");
}

/// The reason a KaPosts action failed, in the words the app uses elsewhere (iOS UserFacingError).
function actionErrorText(error) {
  return userFacingError(error) || String(error?.message || error || "Something went wrong.");
}

function removePostEverywhere(post) {
  const id = post.id;
  const remoteId = post.remoteId || null;
  const gone = (p) => p && (p.id === id || (remoteId && p.remoteId === remoteId));
  const prune = (list) => {
    if (!Array.isArray(list)) return list;
    const kept = list.filter((p) => !gone(p));
    for (const p of kept) if (Array.isArray(p.comments)) p.comments = prune(p.comments);
    return kept;
  };
  localPosts = prune(localPosts);
  remotePosts = prune(remotePosts);
  pendingNewPosts = prune(pendingNewPosts);
  for (const stashed of stashedFeeds.values()) {
    stashed.posts = prune(stashed.posts);
    stashed.pendingNewPosts = prune(stashed.pendingNewPosts);
  }
  myContentPosts = prune(myContentPosts);
  for (const panel of openPanels()) {
    if (panel.posts) panel.posts = prune(panel.posts);
    if (panel.replies) panel.replies = prune(panel.replies);
  }
  for (const [key, chain] of threadChains.entries()) threadChains.set(key, prune(chain));
  // and the pinned copies of open posts: the pin wins while its thread is open, so a deleted reply stayed on screen
  // (audit 2026-12-07 M12)
  for (const [key, pinned] of [...openedPosts.entries()]) {
    if (gone(pinned)) openedPosts.delete(key);
    else if (Array.isArray(pinned.comments)) pinned.comments = prune(pinned.comments);
  }
  if (threadStack.includes(id)) {
    // under someone's profile: it's gone once that closes, never that instead (K 734f65fe)
    for (const panel of openPanels()) panel.depth = threadStack.slice(0, panel.depth || 0).filter((entry) => entry !== id).length;
    threadStack = threadStack.filter((entry) => entry !== id);
    panelOverThread = threadStack.length > 0 && panelOnTop();
    pendingThreadScrollRemoteId = null;
    threadHighlightRemoteId = null;
  }
}

// ---------------------------------------------------------------------------
// Panels (profile / notifications / engagement / bookmarks / muted / blocked / menu)
// ---------------------------------------------------------------------------

// person.text.rectangle and rectangle.portrait.and.arrow.right:
// the Profile tab's header buttons (KaChat iOS 148a5331 profileHeaderButtonLabel).
// link: Profile's Referral Link button (K 74b32282)
const REFERRAL_LINK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7"/><path d="M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/></svg>';
const LOGOUT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5.75A1.75 1.75 0 0 0 4 5.75v12.5C4 19.22 4.78 20 5.75 20H10"/><path d="M14 8l4 4-4 4"/><path d="M18 12H9"/></svg>';
/** Edit Profile and Log Out under your name on the Profile tab (Log Out lived on the old Profile
 *  screen). Share Profile sits beside the Profile title (K 804cbcb7, index.html). */
function rootProfileButtonsHtml() {
  return `<span class="kaposts-profile-buttons kaposts-root-buttons">`
    + `<button class="kaposts-edit-kns" type="button" data-kaposts-edit-profile><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS.idCard}"/></svg>Edit Profile</button>`
    + `<button class="kaposts-edit-kns kaposts-logout" type="button" data-kaposts-log-out>${LOGOUT_SVG}Log Out</button>`
    + `</span>`;
}

/** Posts and Replies on a profile: the cycle button, fading to the other page as KaPost's feeds do
 *  (K 518fdc8c profileFeedTabBar; owner, 2026-11-24: no sideways swipe). */
const PROFILE_PAGES = [["posts", "Posts"], ["replies", "Replies"]];

/** Shows a profile's other page; its posts fade in (the header stays put). */
function showProfileTab(next) {
  if (activePanel?.type !== "profile") return;
  const current = activePanel.tab === "replies" ? "replies" : "posts";
  if (next === current) return;
  activePanel.tab = next;
  renderPanel();
  restartFade(panelBodyEl?.querySelector("[data-kaposts-panel-list]"));
}

/** Your own profile, as the Profile tab's page (not over a thread). */
function isRootProfilePanel(panel) {
  return rootMode === "myProfile" && panel?.type === "profile" && !panelOverThread
    && Boolean(deps?.engine?.address) && sameAddress(panel.address, deps.engine.address);
}

/**
 * The dock's Profile tab is your KaPost profile (KaChat iOS 148a5331, `KaPostsView(rootMode:
 * .myProfile)`): this screen with the profile as its root page; the KaPost tab is the feed. What one tab
 * had open is not carried into the other, but coming back to Posts finds the feed where you left it, with
 * the post you had open (K 1de489f0: two tabs there, each kept as it was).
 */
export function setKaPostsRootMode(mode) {
  if (!deps) return;
  const next = mode === "myProfile" ? "myProfile" : "feed";
  const changed = next !== rootMode;
  rootMode = next;
  document.querySelector('[data-app-tab-screen="kaposts"]')?.classList.toggle("kaposts-root-profile", next === "myProfile");
  closeActionMenu();
  syncRoomCards();
  if (next === "myProfile") {
    // Profile's bell shows: its count and banners catch up now (K 961fc05a pollForBell).
    pollKaPostNotificationsSoon();
    if (!changed && isRootProfilePanel(activePanel) && threadStack.length === 0) { renderPanel(); return; }
    if (changed) leftFeed = { top: threadStack.length || activePanel ? savedFeedScroll : contentScrollTop, thread: [...threadStack] };
    threadStack = [];
    threadGeneration += 1;
    threadPagers.clear(); // as openKaPostsSection: no pager left loading by the thread we left
    clearPagerSentinel("thread");
    panelOverThread = false;
    pendingThreadScrollRemoteId = null;
    activePanel = null; // your profile is this tab's root: nothing Posts had open stays under it for Back to find
    if (deps.engine.address) openPosterProfile(deps.engine.address, safeRequesterPubkey());
    else renderPanel();
    renderThread();
    syncUnseenBadge();
    return;
  }
  if (!changed) return;
  threadStack = leftFeed.thread.filter((id) => findPost(id));
  savedFeedScroll = leftFeed.top;
  contentScrollTop = threadStack.length ? 0 : leftFeed.top; // refreshKaPostsFeed puts it back
  leftFeed = { top: 0, thread: [] };
  threadGeneration += 1;
  threadPagers.clear();
  clearPagerSentinel("thread");
  panelOverThread = false;
  pendingThreadScrollRemoteId = null;
  activePanel = null;
  panelGeneration += 1;
  clearPanelPagerSentinels();
  renderPanel();
  renderThread();
  renderFeed();
  syncUnseenBadge();
  if (threadStack.length > 0) resumeRevealedThread();
  else restoreFeedScroll();
}

/** Everything unseen behind Profile's bell: KaPost activity and the wallet's (KaChat iOS 148a5331
 *  AllNotificationsBadge). */
function allNotificationsUnseen() {
  // Posts switched off: its activity doesn't count (K 09c9e601 audit L13)
  return (postsFeatureOn() ? loadUnseenKaPostsCount() : 0) + (Number(deps?.walletNotificationsUnseen?.()) || 0);
}

let rootBellEl = null;
/** Profile's bell, top left (K 1de489f0; Settings' gear is top right): every notification, KaPost's and the wallet's, in one list. A dot
 *  while any is unseen. */
function ensureRootBell() {
  if (rootBellEl || !panelEl) return rootBellEl;
  const header = panelEl.querySelector(".kaposts-thread-header");
  if (!header) return null;
  rootBellEl = document.createElement("button");
  rootBellEl.type = "button";
  rootBellEl.className = "kaposts-icon-button kaposts-root-bell";
  rootBellEl.setAttribute("data-kaposts-root-bell", "");
  rootBellEl.setAttribute("aria-label", "Notifications");
  rootBellEl.title = "Notifications";
  rootBellEl.hidden = true;
  rootBellEl.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS.bell}"/></svg><span class="kaposts-root-bell-dot" data-kaposts-root-bell-dot hidden></span>`;
  rootBellEl.addEventListener("click", () => openNotificationsPanel());
  header.appendChild(rootBellEl);
  return rootBellEl;
}
/** Redraws the bell's dot: the app calls it when the wallet's notifications change. */
export function syncKaPostsBell() {
  if (!deps) return;
  const bell = ensureRootBell();
  if (!bell) return;
  // a chat-only account has no list of notifications, and Settings is on its dock (K 5.7)
  bell.hidden = !isRootProfilePanel(activePanel) || deps.chatOnly?.() === true;
  const unseen = allNotificationsUnseen();
  const dot = bell.querySelector("[data-kaposts-root-bell-dot]");
  if (dot) dot.hidden = unseen === 0;
  bell.setAttribute("aria-label", unseen ? "Notifications, unread" : "Notifications");
}

/** The action button (K createPostButton): over the feed only. Profile has none since Posts is on the dock
 *  (K 1de489f0, owner 2026-12-03). */
function syncComposeButton() {
  const button = document.querySelector("[data-kaposts-compose]");
  if (!button) return;
  button.hidden = !feedEl || feedEl.hidden || !postsFeatureOn();
}

/**
 * Prepares a panel for display, deciding whether it takes the viewport or is presented OVER an
 * open thread. Opened from inside a thread it is an over-thread panel, and whatever panel the
 * thread itself was opened from is parked in `beneath` so closing this one restores the thread
 * and a later thread-back still lands on that original panel.
 */
function beginPanel(next) {
  next.beneath = panelOnTop() ? (activePanel.beneath || null) : (activePanel || null);
  next.depth = threadStack.length;
  panelOverThread = threadStack.length > 0;
  return next;
}
/** The open panels, the newest first. Each keeps how many posts are open under it (`depth`), so Back goes one step at a time
 *  however they're stacked: a post, its poster's profile, a post of theirs (K 180bcc63, 734f65fe). */
function openPanels() {
  const panels = [];
  for (let panel = activePanel; panel && !panels.includes(panel); panel = panel.beneath) panels.push(panel);
  return panels;
}
/** Whether the newest panel is what's on screen, not a post opened from it. */
function panelOnTop() {
  return Boolean(activePanel) && (activePanel.depth || 0) >= threadStack.length;
}
/** After posts closed: panels opened over them go too, and the one they were opened from is shown again. */
function settlePanelsOverThread() {
  while (activePanel && (activePanel.depth || 0) > threadStack.length) activePanel = activePanel.beneath || null;
  panelOverThread = threadStack.length > 0 && panelOnTop();
}
/** A panel under the one that closed: what it was loading then was dropped, so it loads again. */
function resumeRevealedPanel(panel) {
  if (!panel) return;
  for (const pager of [panel.pager, panel.tipsPager, ...Object.values(panel.pagers || {})]) if (pager?.loading) pager.loading = false;
  if (panel.tipsLoaded === false) loadFirstTips(panel);
  if (panel.type === "engagement" && panel.loading) { loadFirstEngagement(panel, findPost(panel.postId) || { remoteId: panel.postTxId }); return; }
  if (!panel.loading) return;
  if (panel.type === "profile") loadProfilePanel(panel, panel.pubkey).catch(() => {});
  else if (panel.type === "notifications") loadNotificationsFirstPage(panel);
  else if (panel.type === "followList") { panel.loading = false; refreshFollowList(panel); }
  else panel.loading = false;
}

function closePanel() {
  // The Profile tab's own profile is its page, not something to close.
  if (isRootProfilePanel(activePanel)) return;
  // An over-thread panel closes back to the thread, handing the viewport to whatever panel
  // the thread was opened from (usually none).
  activePanel = activePanel?.beneath || null;
  // On the Profile tab, closing the last thing opened from your profile lands back on it.
  if (!activePanel && rootMode === "myProfile" && threadStack.length === 0 && deps?.engine?.address) {
    panelOverThread = false;
    openPosterProfile(deps.engine.address, safeRequesterPubkey());
    return;
  }
  panelOverThread = threadStack.length > 0 && panelOnTop();
  panelGeneration += 1; // any page still in flight for the panel we just left is now stale
  clearPanelPagerSentinels();
  resumeRevealedPanel(activePanel);
  renderPanel();
  if (threadStack.length > 0) {
    renderThread();
    if (!panelOnTop()) resumeRevealedThread(); // replies still on their way when it was covered load again
  }
  syncUnseenBadge();
  restoreFeedScroll();
}

// Outline paths for the side-menu panels' empty states and row marks, standing in for the SF
// Symbols iOS uses there (KaPostsView.swift profileFeedPage / KaPostsFollowListView /
// KaPostsNotificationsView / moderationSheet / scheduledSheet / bookmarksSheet).
const PANEL_ICONS = {
  compose: "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10", // square.and.pencil
  bubble: "M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.076-4.076a1.526 1.526 0 0 1 1.037-.443 48.282 48.282 0 0 0 5.68-.494c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z", // bubble.left
  idCard: "M15 9h3.75M15 12h3.75M15 15h3.75M4.5 19.5h15a2.25 2.25 0 0 0 2.25-2.25V6.75A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25v10.5A2.25 2.25 0 0 0 4.5 19.5Zm6-10.125a1.875 1.875 0 1 1-3.75 0 1.875 1.875 0 0 1 3.75 0Zm1.294 6.336a6.721 6.721 0 0 1-3.17.789 6.721 6.721 0 0 1-3.168-.789 3.376 3.376 0 0 1 6.338 0Z", // person.text.rectangle
  personPlus: "M19 7.5v3m0 0v3m0-3h3m-3 0h-3m-2.25-4.125a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0ZM4 19.235v-.11a6.375 6.375 0 0 1 12.75 0v.109A12.318 12.318 0 0 1 10.374 21c-2.331 0-4.512-.645-6.374-1.766Z", // person.badge.plus
  people: "M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z", // person.2
  bell: "M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0", // bell
  bookmark: "M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z", // bookmark
  speakerSlash: "M17.25 9.75 19.5 12m0 0 2.25 2.25M19.5 12l2.25-2.25M19.5 12l-2.25 2.25m-10.5-6 4.72-4.72a.75.75 0 0 1 1.28.53v15.88a.75.75 0 0 1-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.009 9.009 0 0 1 2.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75Z", // speaker.slash
  handRaised: "M10.05 4.575a1.575 1.575 0 1 0-3.15 0v3m3.15-3v-1.5a1.575 1.575 0 0 1 3.15 0v1.5m-3.15 0 .075 5.925m3.075.75V4.575m0 0a1.575 1.575 0 0 1 3.15 0V15M6.9 7.575a1.575 1.575 0 1 0-3.15 0v8.175a6.75 6.75 0 0 0 6.75 6.75h2.018a5.25 5.25 0 0 0 3.712-1.538l1.732-1.732a5.25 5.25 0 0 0 1.538-3.712l.003-2.024a.668.668 0 0 1 .198-.471 1.575 1.575 0 1 0-2.228-2.228 3.818 3.818 0 0 0-1.12 2.687M6.9 7.575V12m6.27 4.318A4.49 4.49 0 0 1 16.35 15m.002 0h-.002", // hand.raised
  clock: "M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", // clock
  computer: "M9 17.25v1.007a3 3 0 0 1-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0 1 15 18.257V17.25m6-12V15a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 15V5.25m18 0A2.25 2.25 0 0 0 18.75 3H5.25A2.25 2.25 0 0 0 3 5.25m18 0V12a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 12V5.25", // iphone: "held on this device"
  checkCircle: "M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", // checkmark.circle.fill
  alertCircle: "M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z", // exclamationmark.circle.fill
  xCircle: "m9.75 9.75 4.5 4.5m0-4.5-4.5 4.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", // xmark.circle
  chevron: "m8.25 4.5 7.5 7.5-7.5 7.5", // chevron.right
  at: "M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Zm0 0c0 1.657 1.007 3 2.25 3S21 13.657 21 12a9 9 0 1 0-2.636 6.364M16.5 12V8.25", // at
};

/** A wallet notification in Profile's one list: the coin it was about, what happened, when. */
function walletNotificationRowHtml(item) {
  const icon = item.kind === "kusdt"
    ? `<span class="kaposts-wallet-notification-icon kusdt" aria-hidden="true">$</span>`
    : item.kind === "kaspa"
      ? `<span class="kaposts-wallet-notification-icon" aria-hidden="true"><img src="${kaspaLogoUrl}" alt="" /></span>`
      // an @mention of you in a room or group (K d089011f, the "at" symbol)
      : `<span class="kaposts-wallet-notification-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="${item.kind === "mention" ? PANEL_ICONS.at : PANEL_ICONS.bell}"/></svg></span>`;
  return `
            <div class="kaposts-notification-row openable" data-kaposts-wallet-notification="${deps.escapeHtml(item.id)}" data-kaposts-notif-swipe="w:${deps.escapeHtml(item.id)}">
              <span class="kaposts-notification-avatar">${icon}</span>
              <div class="kaposts-notification-main">
                <span><strong>${deps.escapeHtml(item.title || "")}</strong></span>
                ${item.body ? `<span class="kaposts-notification-snippet">${deps.escapeHtml(dropMentionEndings(item.body))}</span>` : ""}
                <span class="kaposts-cell-time">${deps.escapeHtml(formatRelativeTime(item.timestamp))}</span>
              </div>
              <svg class="kaposts-search-chevron kaposts-notification-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS.chevron}"/></svg>
            </div>`;
}

/** iOS's empty-state stack: a large secondary icon, a headline, then the optional body line. */
function panelEmptyHtml(icon, title, body = null) {
  return `<div class="no-results-card kaposts-empty">`
    + (PANEL_ICONS[icon] ? `<svg class="kaposts-empty-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS[icon]}"/></svg>` : "")
    + `<strong>${deps.escapeHtml(title)}</strong>`
    + (body ? `<span>${deps.escapeHtml(body)}</span>` : "")
    + `</div>`;
}

// The panels iOS gives a pull-to-refresh: a profile, Followers / Following, Notifications and
// Scheduled. A mouse has no pull gesture, so the header's refresh button stands in for it.
function panelHasRefresh(panel) {
  return panel?.type === "profile" || panel?.type === "followList" || panel?.type === "notifications"
    || (panel?.type === "list" && panel.kind === "scheduled");
}

function ensurePanelRefreshButton() {
  if (panelRefreshEl || !panelEl) return panelRefreshEl;
  const header = panelEl.querySelector(".kaposts-thread-header");
  if (!header) return null;
  panelRefreshEl = document.createElement("button");
  panelRefreshEl.type = "button";
  panelRefreshEl.className = "kaposts-feed-refresh kaposts-panel-refresh";
  panelRefreshEl.setAttribute("aria-label", "Refresh");
  panelRefreshEl.title = "Refresh";
  panelRefreshEl.hidden = true;
  panelRefreshEl.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>`;
  panelRefreshEl.addEventListener("click", () => refreshActivePanel());
  header.appendChild(panelRefreshEl);
  return panelRefreshEl;
}

/** Someone's Posts profile, top right (K 46bde0ad, owner 2026-12-01): their Chatting Address as a
 *  QR. Built once, shown only on another person's profile. */
const PROFILE_QR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0 1 3.75 9.375v-4.5ZM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 0 1-1.125-1.125v-4.5ZM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0 1 13.5 9.375v-4.5Z"/><path d="M6.75 6.75h.75v.75h-.75v-.75ZM6.75 16.5h.75v.75h-.75v-.75ZM16.5 6.75h.75v.75h-.75v-.75ZM13.5 13.5h.75v.75h-.75v-.75ZM13.5 19.5h.75v.75h-.75v-.75ZM19.5 13.5h.75v.75h-.75v-.75ZM19.5 19.5h.75v.75h-.75v-.75ZM16.5 16.5h.75v.75h-.75v-.75Z"/></svg>';
function ensureProfileQrButton() {
  if (panelProfileQrEl || !panelEl) return panelProfileQrEl;
  const header = panelEl.querySelector(".kaposts-thread-header");
  if (!header) return null;
  panelProfileQrEl = document.createElement("button");
  panelProfileQrEl.type = "button";
  panelProfileQrEl.className = "kaposts-feed-refresh kaposts-panel-refresh kaposts-profile-qr";
  panelProfileQrEl.setAttribute("aria-label", "Chatting Address");
  panelProfileQrEl.title = "Chatting Address";
  panelProfileQrEl.dataset.kapostsProfileQr = "";
  panelProfileQrEl.hidden = true;
  panelProfileQrEl.innerHTML = PROFILE_QR_SVG;
  panelProfileQrEl.addEventListener("click", () => {
    if (activePanel?.type === "profile" && activePanel.address) openPosterAddressQr(activePanel.address);
  });
  header.appendChild(panelProfileQrEl);
  return panelProfileQrEl;
}
/** Whether a profile page is someone else's: the QR, the Tip and the full-screen pictures are theirs. */
function isOthersProfilePanel(panel) {
  return panel?.type === "profile" && Boolean(panel.address) && !sameAddress(panel.address, deps?.engine?.address);
}

// Someone's Chatting Address from their Posts profile (K 46bde0ad posterAddressQRSheet, owner
// 2026-12-01): their name and picture, the QR, the full address (tap anywhere to copy), the Kaspa and
// kUSDT note, View in Explorer, Done. User Info's Show QR and Profile's Share Profile are the same
// screen (K 709ab132, owner 2026-12-02: one look for QR screens); Share Profile has Copy Share Link
// at the bottom. The card is the app's receive card (styles.css .chatting-address-card), built here once.
let posterQrEl = null;
let posterQrAddress = null;
let posterQrShareUrl = null;
function ensurePosterQrScreen() {
  if (posterQrEl) return posterQrEl;
  posterQrEl = document.createElement("div");
  posterQrEl.className = "chatting-address-screen kaposts-poster-qr-screen";
  posterQrEl.hidden = true;
  posterQrEl.setAttribute("role", "dialog");
  posterQrEl.setAttribute("aria-modal", "true");
  posterQrEl.setAttribute("aria-label", "Chatting Address");
  posterQrEl.dataset.kapostsPosterQr = "";
  posterQrEl.innerHTML = `
    <div class="chatting-address-card">
      <header class="chatting-address-header">
        <span class="chatting-address-header-spacer" aria-hidden="true"></span>
        <span class="chatting-address-balance kaposts-poster-qr-title" data-kaposts-poster-qr-title></span>
        <button class="chatting-address-back spending-visibility-done" type="button" data-kaposts-poster-qr-done>Done</button>
      </header>
      <div class="chatting-address-body">
        <span class="kaposts-poster-qr-label" data-kaposts-poster-qr-label></span>
        <div class="chatting-address-qr-frame"><canvas width="512" height="512" data-kaposts-poster-qr-canvas></canvas></div>
        <p class="chatting-address-value" data-kaposts-poster-qr-address></p>
        <p class="receive-privacy" data-kaposts-poster-qr-privacy hidden></p>
        <p class="qr-tap-hint dark">Tap anywhere to copy</p>
        <div class="receive-notes" data-kaposts-poster-qr-notes></div>
        <a class="kaposts-poster-qr-explorer" data-kaposts-poster-qr-explorer target="_blank" rel="noopener noreferrer">View in Explorer</a>
      </div>
      <div class="kaposts-poster-qr-bar" data-kaposts-poster-qr-bar hidden>
        <button type="button" class="kaposts-poster-qr-share" data-kaposts-poster-qr-share><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/></svg>Copy Share Link</button>
      </div>
    </div>`;
  document.body.appendChild(posterQrEl);
  posterQrEl.addEventListener("mousedown", (event) => { if (event.target === posterQrEl) closePosterAddressQr(); });
  posterQrEl.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closePosterAddressQr(); }
  });
  posterQrEl.addEventListener("click", async (event) => {
    if (event.target.closest("[data-kaposts-poster-qr-done]")) { closePosterAddressQr(); return; }
    // View in Explorer opens the link and closes the sheet; anywhere else on the card copies
    if (event.target.closest("[data-kaposts-poster-qr-explorer]")) { window.setTimeout(closePosterAddressQr, 0); return; }
    if (event.target.closest("[data-kaposts-poster-qr-bar]")) {
      if (!event.target.closest("[data-kaposts-poster-qr-share]") || !posterQrShareUrl) return;
      try { await deps.copyText?.(posterQrShareUrl); deps.showToast?.("Share link copied."); }
      catch { deps.showToast?.("Copy failed"); }
      return;
    }
    if (!event.target.closest(".chatting-address-card") || !posterQrAddress) return;
    const address = posterQrAddress;
    try {
      await deps.copyText?.(address);
      deps.showToast?.(deps.addressCopiedToastText ? deps.addressCopiedToastText(address) : "Address copied");
    } catch (error) { deps.appendEngineLog?.(error?.message || String(error)); }
  });
  return posterQrEl;
}
/** User Info's Show QR and Profile's Share Profile (K 709ab132). `explorer: false` leaves View in
 *  Explorer out (User Info has it as a row of its own); `shareUrl` adds Copy Share Link; `plain`: any address, not a person's (the
 *  Explorer's: "Address" with the Kaspa logo, and nothing said about what it takes, K 75f61141). */
export function openAddressQr(address, options = {}) {
  if (!deps) return;
  openPosterAddressQr(address, options).catch(() => {});
}
async function openPosterAddressQr(address, { explorer: showsExplorer = true, shareUrl = null, plain = false } = {}) {
  const el = ensurePosterQrScreen();
  if (!el || !address) return;
  posterQrAddress = address;
  posterQrShareUrl = shareUrl;
  el.querySelector("[data-kaposts-poster-qr-bar]").hidden = !shareUrl;
  // What your own Chatting Address means for privacy (K ChatInfoView isSelf), not on Share Profile.
  const privacyEl = el.querySelector("[data-kaposts-poster-qr-privacy]");
  const privacyHtml = !shareUrl && !plain && sameAddress(address, deps.engine?.address) ? receiveNotesHtml("chatting").privacyHtml : "";
  privacyEl.innerHTML = privacyHtml;
  privacyEl.hidden = !privacyHtml;
  el.querySelector("[data-kaposts-poster-qr-title]").textContent = plain ? "" : posterName(address);
  el.setAttribute("aria-label", plain ? "Address" : "Chatting Address");
  el.querySelector("[data-kaposts-poster-qr-label]").innerHTML = plain ? `<img src="${kaspaLogoUrl}" alt="" width="28" height="28" /><span>Address</span>`
    : `${posterAvatarHtml(address)}<span>Chatting Address</span>`;
  el.querySelector("[data-kaposts-poster-qr-address]").textContent = address;
  // A Chatting Address takes Kaspa and kUSDT (K ReceiveNotes.kaspaAndKusdt).
  const notes = el.querySelector("[data-kaposts-poster-qr-notes]");
  notes.innerHTML = plain ? "" : receiveNotesHtml("spending").notesHtml;
  notes.style.display = plain ? "none" : "";
  const explorer = el.querySelector("[data-kaposts-poster-qr-explorer]");
  const url = deps.explorerAddressUrl?.(address);
  explorer.hidden = !url || !showsExplorer;
  if (url) explorer.href = url;
  el.hidden = false;
  el.querySelector("[data-kaposts-poster-qr-done]")?.focus();
  const canvas = el.querySelector("[data-kaposts-poster-qr-canvas]");
  canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  try { await deps.engine?.drawQrFor?.(canvas, address, { dark: "#06110f", light: "#ffffff" }); }
  catch (error) { deps.appendEngineLog?.(`QR failed: ${error?.message || error}`); }
}
function closePosterAddressQr() {
  if (posterQrEl) posterQrEl.hidden = true;
  posterQrAddress = null;
  posterQrShareUrl = null;
}

/** Someone's Posts profile picture or banner, tapped: full screen in the app's photo viewer (K
 *  46bde0ad ProfilePhotoPreview, owner 2026-12-01). Nothing when there's no picture. */
function openProfilePhoto(address, which) {
  const url = which === "banner" ? posterProfilePieces(address).bannerUrl : kachatCachedAvatarUrl(address);
  if (!url) return;
  deps.openPhotoPreview?.(url, posterName(address));
}

function refreshActivePanel() {
  const panel = activePanel;
  if (!panelHasRefresh(panel)) return;
  if (panel.type === "profile") refreshProfilePanel(panel);
  else if (panel.type === "followList") refreshFollowList(panel);
  else if (panel.type === "notifications") {
    // a refresh that worked is the list's new load time (iOS 33095ac)
    loadNotificationsFirstPage(panel).then((loaded) => { if (loaded) keptNotificationsPanel = { panel, loadedAt: Date.now() }; });
  }
  else if (panel.type === "list" && panel.kind === "scheduled") refreshScheduledPanel(panel);
}

function renderPanel() {
  const show = Boolean(activePanel);
  syncSurfaces(currentThreadPost());
  if (!show) clearPanelPagerSentinels();
  const refreshButton = ensurePanelRefreshButton();
  if (refreshButton) refreshButton.hidden = !show || !panelHasRefresh(activePanel);
  const qrButton = ensureProfileQrButton();
  if (qrButton) qrButton.hidden = !show || !isOthersProfilePanel(activePanel);
  // No cog on the notifications list any more (KaChat iOS 148a5331: one list, no settings gear;
  // KaPost's switches are in Settings > Notifications).
  const cog = ensureNotificationSettingsButton();
  if (cog) cog.hidden = true;
  // Clear All, top left of the bell (K a0271930); off while the list has no rows.
  const clearAllButton = ensureNotificationsClearAllButton();
  if (clearAllButton) {
    const onBell = show && activePanel?.type === "notifications";
    clearAllButton.hidden = !onBell;
    clearAllButton.disabled = !onBell || bellRowCount(activePanel) === 0;
  }
  panelEl?.toggleAttribute("data-kaposts-panel-notifications", show && activePanel?.type === "notifications");
  // The Profile tab's own profile: no back arrow, the bell top right, the compose button.
  panelEl?.toggleAttribute("data-kaposts-panel-root", show && isRootProfilePanel(activePanel));
  syncKaPostsBell();
  syncComposeButton();
  if (!show || !panelBodyEl) return;
  const panel = activePanel;
  // A Post Activity kind's list is a screen pushed inside the sheet: at phone width its header
  // carries a back arrow, not the sheet's Done (iOS NavigationLink).
  panelEl?.toggleAttribute("data-kaposts-panel-pushed", panel.type === "engagement" && Boolean(panel.tab));
  // Panels rebuild their body wholesale (hero, tab bar and rows share one template), so the
  // scroll position has to be carried over by hand when a page of rows lands.
  const previousTop = panelBodyEl.scrollTop || 0;
  const restorePanelScroll = () => { panelBodyEl.scrollTop = previousTop; };
  const titles = {
    profile: "Profile", notifications: "Notifications", engagement: "Post Activity", tippers: "Tips", search: "Search",
    bookmarks: "Bookmarks", drafts: "Drafts", scheduled: "Scheduled", menu: "Posts",
  };
  panelTitleEl.textContent = titles[panel.type === "list" ? panel.kind : panel.type] || "Panel";

  if (panel.type === "search") {
    renderSearchPanel(panel);
    return;
  }

  if (panel.type === "profile") {
    const address = panel.address;
    // Both profile pages - yours and a tapped poster's - show the .kachat banner and bio (iOS 3d6fb7c).
    const profile = posterProfilePieces(address);
    // The .kachat banner is an <img> (no referrer, one relay retry).
    const isMine = sameAddress(address, deps.engine.address);
    // The banner and picture open full screen when tapped, your own too (K 46bde0ad, K 5.7 6a7f2fe9).
    const kachatBanner = profile.bannerUrl
      ? `<img class="kaposts-profile-banner-img" alt="" decoding="async" referrerpolicy="no-referrer" data-banner-fit data-kaposts-kachat-img="banner" src="${deps.escapeHtml(profile.bannerUrl)}" data-kaposts-profile-photo="banner" role="button" tabindex="0" aria-label="Banner" />`
      : "";
    const avatarHtml = kachatCachedAvatarUrl(address)
      ? `<button class="kaposts-profile-photo-open" type="button" data-kaposts-profile-photo="avatar" aria-label="Avatar">${posterAvatarHtml(address)}</button>`
      : posterAvatarHtml(address);
    // Posts switched off (K 09c9e601): Profile keeps only who you are - no follow counts,
    // Posts / Replies or their rows.
    const bare = isRootProfilePanel(panel) && !postsFeatureOn();
    const isFollowing = prefs.following.includes(address);
    // Your own profile merges session posts the indexer has not stamped yet (still pending, or
    // too fresh), newest first - a post you just made belongs on your own Posts tab.
    const remoteItems = panel.tab === "replies" ? (panel.replies || []) : (panel.posts || []);
    const feedItems = isMine && panel.tab !== "replies"
      ? [...remoteItems, ...localPosts.filter((post) => post.posterAddress === address
          && !remoteItems.some((row) => row.remoteId && row.remoteId === post.remoteId))]
          .sort((a, b) => b.timestamp - a.timestamp)
      : remoteItems;
    const heroHtml = `
      <div class="kaposts-profile-hero">
        <div class="kaposts-profile-banner${kachatBanner ? " has-img" : ""}">${kachatBanner}</div>
        ${/* Someone else's: the avatar on its own, the name the full width below it, and Follow
             and Chat under the follow counts (K 518fdc8c; owner, 2026-11-23), so a long name never
             squeezes them. */ ""}
        <div class="kaposts-profile-row${isMine && !isRootProfilePanel(panel) ? "" : " other"}">
          ${avatarHtml}
          ${/* Your referral link, its pot and the gifts you've given: at the right under the banner (K cbf88b2d, 74b32282;
               a Wallet square before). */ ""}
          ${isMine && isRootProfilePanel(panel) && deps.referralLinkOffered?.() ? `<span class="kaposts-profile-actions kaposts-referral-actions"><button class="kaposts-edit-kns kaposts-referral" type="button" data-kaposts-referral>${REFERRAL_LINK_SVG}Referral Link</button></span>` : ""}
          <div class="kaposts-profile-meta">
            ${/* iOS myProfileSheet / posterProfileSheet order: name, counts, bio, then (own
                 profile only) the Edit Profile capsule. Counts read 0 until they load. */ ""}
            <strong>${deps.escapeHtml(posterName(address))}</strong>
            ${/* The counts are numbers again here, whatever the indexer sent (audit 2026-11-25
                 #7): profileCountText never lets text from its JSON into the page. */ ""}
            ${bare ? "" : `<span class="kaposts-profile-counts">
              <button type="button" class="kaposts-count-link" data-kaposts-follow-list="following"${panel.pubkey ? "" : " disabled"}><b>${profileCountText(isMine ? prefs.following.filter((a) => a !== address).length : panel.details?.followingCount)}</b> Following</button>&nbsp;&nbsp;
              <button type="button" class="kaposts-count-link" data-kaposts-follow-list="followers"${panel.pubkey ? "" : " disabled"}><b>${profileCountText(panel.details?.followersCount)}</b> Followers</button>
            </span>`}
            ${!isMine ? `<span class="kaposts-profile-actions kaposts-under-counts">
              <button class="kaposts-follow${isFollowing ? " following" : ""}" type="button" data-kaposts-profile-follow>${isFollowing ? "Following" : "Follow"}</button>
              <button class="kaposts-profile-chat" type="button" data-kaposts-profile-chat title="Open a chat with ${deps.escapeHtml(posterName(address))}">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.25 8.511c.884.284 1.5 1.128 1.5 2.097v4.286c0 1.136-.847 2.1-1.98 2.193-.34.027-.68.052-1.02.072v3.091l-3-3c-1.354 0-2.694-.055-4.02-.163a2.115 2.115 0 0 1-.825-.242m9.345-8.334a2.126 2.126 0 0 0-.476-.095 48.64 48.64 0 0 0-8.048 0c-1.131.094-1.976 1.057-1.976 2.192v4.286c0 .837.46 1.58 1.155 1.951m9.345-8.334V6.637c0-1.621-1.152-3.026-2.76-3.235A48.455 48.455 0 0 0 11.25 3c-2.115 0-4.198.137-6.24.402-1.608.209-2.76 1.614-2.76 3.235v6.226c0 1.621 1.152 3.026 2.76 3.235.577.075 1.157.14 1.74.194V21l4.155-4.155"/></svg>
                Chat
              </button>
              ${/* Tip beside Chat (K 46bde0ad, owner 2026-12-01): the tip sheet, as Tip In sets. */ ""}
              <button class="kaposts-profile-chat kaposts-profile-tip" type="button" data-kaposts-profile-tip title="Tip ${deps.escapeHtml(posterName(address))}"><img src="${kaspaLogoUrl}" alt="" aria-hidden="true" />Tip</button>
            </span>` : ""}
            ${profile.bio ? `<span class="kaposts-profile-bio" data-kaposts-profile-bio>${linkifyBio(profile.bio)}</span>` : ""}
            ${isMine && isRootProfilePanel(panel) ? rootProfileButtonsHtml() : ""}
            ${isMine && !isRootProfilePanel(panel) ? `<span class="kaposts-profile-buttons"><button class="kaposts-edit-kns" type="button" data-kaposts-edit-profile><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS.idCard}"/></svg>Edit Profile</button>${/* Beside it, Wallet (iOS 865c9ab): the chatting address's balance, history and coins -
                 Desktop's Manage Address screen. */ ""}${deps.openChattingWallet && deps.engine.address ? `<button class="kaposts-edit-kns kaposts-wallet-button" type="button" data-kaposts-wallet>${WALLET_SVG}Wallet</button>` : ""}${/* And Request (KaPost 9653c04): a payment request link to copy or share. */ ""}${deps.openRequestPayment && deps.engine.address ? `<button class="kaposts-edit-kns kaposts-wallet-button" type="button" data-kaposts-request aria-label="Request Payment">${REQUEST_SVG}Request</button>` : ""}</span>` : ""}
          </div>
        </div>
      </div>`;
    const pageHtml = bare ? (deps.chatOnly?.() ? deps.chatOnlySquaresHtml?.() || "" : "") : `
      <div class="cycle-bar kaposts-profile-cycle">${cycleButtonHtml({ name: "kaposts-profile", options: PROFILE_PAGES, value: panel.tab === "replies" ? "replies" : "posts", attrs: "data-kaposts-profile-cycle" })}</div>
      <div class="kaposts-panel-list" data-kaposts-panel-list>
        ${panel.loading && feedItems.length === 0
          ? `<div class="kaposts-feed-status">Loading…</div>`
          : feedItems.length === 0 && (panel.failed || (panel.tab === "replies" && panel.repliesFailed))
            ? activityFailedHtml()
          : feedItems.length === 0
            ? panelEmptyHtml(
                panel.tab === "replies" ? "bubble" : "compose",
                panel.tab === "replies" ? "No replies yet" : "No posts yet",
                isMine ? (panel.tab === "replies" ? "Replies you post will show up here." : "Your posts will show up here.") : null,
              )
            : (panel.tab === "replies" ? feedItems : presentedReposts(feedItems))
              .map((post) => postCellHtml(post, { inThread: true, openByRemote: true, profileOf: address, replyingTo: true })).join("")}
      </div>`;
    // The banner, picture and name stay as they are when only the page under them changes (Posts /
    // Replies, a page of rows landing): drawing them again reloaded the banner, which sizes itself
    // when it loads, so the whole screen jumped on every switch (owner, 2026-11-24).
    const keptHero = panelBodyEl.querySelector(":scope > .kaposts-profile-hero");
    if (keptHero && lastProfileHeroHtml === heroHtml) {
      while (keptHero.nextSibling) keptHero.nextSibling.remove();
      keptHero.insertAdjacentHTML("afterend", pageHtml);
    } else {
      panelBodyEl.innerHTML = heroHtml + pageHtml;
    }
    lastProfileHeroHtml = heroHtml;
    // The whole banner at the full width, at its own proportions (iOS c66bfc7).
    // The .kachat <img> banner sizes its box itself when it loads (banner-fit.js data-banner-fit).
    const profileTab = panel.tab === "replies" ? "replies" : "posts";
    mountPagerSentinel(
      `profile-${profileTab}`,
      panelBodyEl.querySelector("[data-kaposts-panel-list]"),
      panel.loading ? null : panel.pagers?.[profileTab], // the first page owns the Loading… state
      () => loadMoreProfile(profileTab),
    );
    clearPagerSentinel(profileTab === "posts" ? "profile-replies" : "profile-posts");
    restorePanelScroll();
    return;
  }

  if (panel.type === "notifications") {
    // One list, newest first: KaPost activity and the wallet's (Kaspa and kUSDT received, news about
    // your .kachat names), KaChat iOS 148a5331 KaPostsNotificationsView(allInOne: true).
    const walletRows = (deps.walletNotifications?.() || []).map((row) => ({ ...row, wallet: true }));
    const items = [...(postsFeatureOn() ? panel.items || [] : []), ...walletRows]
      .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
    // What Clear All may take of the wallet's: only rows on screen (audit 2026-11-29)
    bellDrawnWalletIds = panel.loading && items.length === 0 ? [] : walletRows.map((row) => row.id);
    panelBodyEl.innerHTML = `<div class="kaposts-panel-list" data-kaposts-panel-list>${
      panel.loading && items.length === 0
      ? `<div class="kaposts-feed-status">Loading…</div>`
      : items.length === 0 && panel.failed
        ? activityFailedHtml()
      : items.length === 0
        ? panelEmptyHtml("bell", "Nothing yet", "Likes, replies and shares of your posts, the Kaspa and kUSDT you receive, and mentions of you in chats show up here.")
        : items.map((item) => item.wallet ? walletNotificationRowHtml(item) : `
            <div class="kaposts-notification-row openable" data-kaposts-notification="${deps.escapeHtml(item.id)}" data-kaposts-notif-swipe="k:${deps.escapeHtml(item.id)}">
              <span class="kaposts-notification-avatar">
                ${posterAvatarHtml(item.actorAddress)}
                <span class="kaposts-notification-kind kind-${item.kind}">${item.kind === "tip" ? `<img src="${kaspaLogoUrl}" alt="" aria-hidden="true" />` : (NOTIFICATION_KIND_ICONS[item.kind] || NOTIFICATION_KIND_ICONS.other)}</span>
              </span>
              <div class="kaposts-notification-main">
                <span><strong>${deps.escapeHtml(posterName(item.actorAddress))}</strong> ${deps.escapeHtml(item.action)}</span>
                ${item.snippet ? `<span class="kaposts-notification-snippet">${deps.escapeHtml(dropMentionEndings(item.snippet))}</span>` : ""}
                <span class="kaposts-cell-time">${item.timestamp ? deps.escapeHtml(formatRelativeTime(item.timestamp)) : ""}</span>
              </div>
              <svg class="kaposts-search-chevron kaposts-notification-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS.chevron}"/></svg>
            </div>`).join("")
    }</div>`;
    mountPagerSentinel(
      "notifications",
      panelBodyEl.querySelector("[data-kaposts-panel-list]"),
      panel.loading ? null : panel.pager,
      loadMoreNotifications,
    );
    notifRowSwipes?.refresh(); // the row left open, put back after the redraw
    restorePanelScroll();
    return;
  }

  if (panel.type === "engagement") {
    const lists = panel.lists || { likes: [], dislikes: [], reposts: [], quotes: [] };
    // No kind picked: one square card per kind with its count (iOS 8ffa130). A card opens
    // that kind's list in the same panel, titled with the kind's name; Back returns here.
    if (!panel.tab) {
      clearPagerSentinel("engagement");
      clearPagerSentinel("engagement-tips");
      const activityPost = findPost(panel.postId);
      panelBodyEl.innerHTML = `
        <div class="kaposts-activity-grid">
          ${ENGAGEMENT_KINDS.map((kind) => `
            <button type="button" class="hub-tile kaposts-activity-tile" data-kaposts-engagement-tab="${kind.key}">
              <span class="kaposts-activity-icon kind-${kind.key}">${engagementKindIconHtml(kind.key)}</span>
              <span class="kaposts-activity-count">${deps.escapeHtml(engagementCountText(panel, lists, activityPost, kind.key))}</span>
              <span class="kaposts-activity-name">${kind.label}</span>
            </button>`).join("")}
        </div>
        ${panel.postTxId ? `<a class="kaposts-view-link kaposts-post-tx-link kaposts-activity-tx-link" href="${deps.escapeHtml(deps.explorerTxUrl(panel.postTxId))}" target="_blank" rel="noopener">View Post Transaction in Explorer</a>` : ""}`;
      restorePanelScroll();
      return;
    }
    const tab = panel.tab;
    panelTitleEl.textContent = ENGAGEMENT_KINDS.find((kind) => kind.key === tab)?.label || "Post Activity";
    const rows = lists[tab] || [];
    // Tips (iOS 8015069): who tipped, how much and when, from get-post-tippers on its own cursor.
    const listHtml = tab === "tips"
      ? tipperRowsHtml(panel)
      : panel.loading
        ? `<div class="kaposts-feed-status">Loading…</div>`
        : rows.length === 0 && panel.loadFailed
          ? activityFailedHtml()
          : rows.length === 0
          ? `<div class="no-results-card"><strong>Nothing here yet</strong><span>When someone engages with this post, they'll show up here.</span></div>`
          : rows.map((entry) => `
                <div class="kaposts-notification-row">
                  ${posterAvatarHtml(entry.actorAddress)}
                  <div class="kaposts-notification-main">
                    <span><strong>${deps.escapeHtml(posterName(entry.actorAddress))}</strong></span>
                    <span class="kaposts-cell-time">${deps.escapeHtml(formatRelativeTime(entry.timestamp))}</span>
                  </div>
                  <a class="kaposts-view-link" href="${deps.escapeHtml(deps.explorerTxUrl(entry.actionTxId))}" target="_blank" rel="noopener">View</a>
                </div>`).join("");
    panelBodyEl.innerHTML = `
      <div class="kaposts-panel-list" data-kaposts-panel-list>
        ${listHtml}
      </div>`;
    const listEl = panelBodyEl.querySelector("[data-kaposts-panel-list]");
    if (tab === "tips") {
      clearPagerSentinel("engagement");
      mountPagerSentinel("engagement-tips", listEl, panel.tipsLoaded ? panel.tipsPager : null, loadMoreTips);
    } else {
      clearPagerSentinel("engagement-tips");
      mountPagerSentinel("engagement", listEl, panel.loading ? null : panel.pager, loadMoreEngagement);
    }
    restorePanelScroll();
    return;
  }

  if (panel.type === "tippers") {
    // Who tipped a post (iOS a6bd60a KaPostTippersView): opened from your own post's tip count.
    panelBodyEl.innerHTML = `<div class="kaposts-panel-list" data-kaposts-panel-list>${tipperRowsHtml(panel)}</div>`;
    mountPagerSentinel(
      "tippers",
      panelBodyEl.querySelector("[data-kaposts-panel-list]"),
      panel.tipsLoaded ? panel.tipsPager : null,
      loadMoreTips,
    );
    restorePanelScroll();
    return;
  }

  if (panel.type === "followList") {
    clearPanelPagerSentinels();
    panelTitleEl.textContent = panel.mode === "followers" ? "Followers" : "Following";
    const rows = panel.rows || [];
    panelBodyEl.innerHTML = `<div class="kaposts-panel-list" data-kaposts-panel-list>${
      panel.loading && rows.length === 0
        ? `<div class="kaposts-feed-status">Loading…</div>`
        : rows.length === 0
          ? (panel.mode === "followers"
            ? panelEmptyHtml("people", "No followers yet", "When someone follows you, they'll show up here.")
            : panelEmptyHtml("personPlus", "Not following anyone yet", "Accounts you follow will show up here."))
          : rows.map((row) => {
              const isMe = row.address === deps.engine.address;
              const isFollowing = prefs.following.includes(row.address);
              // Unfollow in the Following list; Follow Back (or Unfollow) in your own
              // Followers list (K 3404f8b7: somebody else's followers don't follow you).
              // Rows stay in place after a toggle so it's reversible.
              const label = isFollowing ? "Unfollow" : (panel.mode === "followers" && panel.address === deps.engine.address ? "Follow Back" : "Follow");
              // The row itself does nothing (iOS entryRow has no tap); only its button acts.
              return `
              <div class="kaposts-notification-row">
                ${posterAvatarHtml(row.address)}
                <div class="kaposts-notification-main">
                  <span><strong>${deps.escapeHtml(posterName(row.address))}</strong></span>
                  ${row.timestamp ? `<span class="kaposts-cell-time">${deps.escapeHtml(formatRelativeTime(row.timestamp))}</span>` : ""}
                </div>
                ${isMe ? "" : `<button class="kaposts-follow${isFollowing ? " following" : ""}" type="button" data-kaposts-follow-list-follow data-address="${deps.escapeHtml(row.address)}" data-pubkey="${deps.escapeHtml(row.pubkey || "")}">${label}</button>`}
              </div>`;
            }).join("")
    }</div>`;
    // Endless scroll on the server list (iOS KaPostsFollowListView: trigger row + load-more footer).
    if (rows.length > 0) {
      mountPagerSentinel("followList", panelBodyEl.querySelector("[data-kaposts-panel-list]"), panel.pager, loadMoreFollowList);
    }
    restorePanelScroll();
    return;
  }

  if (panel.type === "list") {
    // Bookmarks/Muted/Blocked are pure client-side lists (see the note on openBookmarks-style
    // panels below) — nothing to page, so no sentinel may survive here.
    clearPanelPagerSentinels();
    if (panel.kind === "bookmarks") {
      // Bookmarks are a local flag on already-loaded posts — the indexer has no bookmark
      // endpoint and no cursor to follow, so this list grows as the feed pages in rather
      // than paging itself.
      const bookmarks = bookmarkedPostsAndComments();
      panelBodyEl.innerHTML = bookmarks.length === 0
        ? panelEmptyHtml("bookmark", "No bookmarks yet", "Tap the bookmark on any post to save it here.")
        : bookmarks.map((post) => postCellHtml(post, { inThread: true, openByRemote: true, replyingTo: true })).join("");
      // iOS bookmarksSheet: the card tap stays inert and the name/avatar open nothing
      // (onOpenProfile: {}); the post's own buttons and a quoted post's embed still work.
      panelBodyEl.querySelectorAll(".kaposts-cell").forEach((cell) => {
        cell.classList.remove("openable");
        cell.removeAttribute("data-kaposts-open-remote");
        cell.removeAttribute("data-kaposts-open");
        cell.querySelectorAll("[data-kaposts-profile]").forEach((tap) => {
          tap.removeAttribute("data-kaposts-profile");
          tap.classList.remove("kaposts-avatar-tap");
        });
      });
      restorePanelScroll();
      return;
    }
    if (panel.kind === "drafts") {
      panelBodyEl.innerHTML = draftsPanelHtml();
      restorePanelScroll();
      return;
    }
    if (panel.kind === "scheduled") {
      panelBodyEl.innerHTML = scheduledPanelHtml();
      scheduledRowSwipes?.refresh(); // the row left open, put back after the redraw
      restorePanelScroll();
      if (!panel.refreshed) { panel.refreshed = true; refreshScheduledPanel(panel); }
      return;
    }
  }
}

/** Settings > Chats & Posts > Muted and Blocked (K db9dc228 KaPostsModerationList; they were in Posts' menu):
 *  how many, and the accounts with their way back, sorted as iOS lists them. */
/** The blocked, and the rejected and blocked of private chats: one list (K 38e3570e, audit 2026-12-28 M2). */
function blockedEverywhere() {
  const here = new Set(prefs.blocked.map((a) => String(a).toLowerCase()));
  return [...prefs.blocked, ...(deps.chatBlockedAddresses?.() || []).filter((a) => !here.has(a))];
}
export function kaPostsModerationCounts() {
  return { muted: deps ? prefs.muted.length : 0, blocked: deps ? blockedEverywhere().length : 0 };
}
export function kaPostsModerationListHtml(kind) {
  if (!deps) return "";
  const muted = kind === "muted";
  const addresses = [...(muted ? prefs.muted : blockedEverywhere())].sort();
  if (!addresses.length) {
    return panelEmptyHtml(muted ? "speakerSlash" : "handRaised", muted ? "No muted accounts" : "No blocked accounts", muted
      ? "Accounts you mute disappear from your feeds but can still interact with you."
      : "Blocked accounts are removed everywhere and can't interact with you.");
  }
  return addresses.map((address) => `
    <div class="kaposts-notification-row">
      ${posterAvatarHtml(address)}
      <div class="kaposts-notification-main"><span><strong>${deps.escapeHtml(posterName(address))}</strong></span></div>
      <button class="kaposts-view-link" type="button" data-kaposts-unhide="${deps.escapeHtml(address)}" data-kaposts-unhide-kind="${muted ? "muted" : "blocked"}">${muted ? "Unmute" : "Unblock"}</button>
    </div>`).join("");
}
/** Unmute or Unblock: their posts, rooms' messages and pushes come back. */
export function kaPostsUnhide(address, kind) {
  if (!deps || !address) return;
  if (kind === "muted") prefs.muted = prefs.muted.filter((a) => a !== address);
  else prefs.blocked = prefs.blocked.filter((a) => String(a).toLowerCase() !== String(address).toLowerCase());
  savePrefs();
  if (kind !== "muted") deps.onUnblocked?.(address);
  renderAll();
  if (kind !== "muted") deps.onBlockedAccountsChanged?.();
  deps.onPushPreferencesChanged?.(); // their pushes ring again
}

// ---------------------------------------------------------------------------
// Search (iOS KaPostsSearchView)
// ---------------------------------------------------------------------------
//
// CLIENT-SIDE, because the K indexer has no search endpoint - every one of its routes is a feed
// or a lookup by id. So this pages the global feed and filters what comes back, which has one
// honest consequence worth stating in the UI rather than hiding: it searches as far back as it
// has paged, not the whole chain. "Keep looking" / "Search older posts" is how the user asks it
// to go further, and it says how far it has got.
//
// People are derived from the authors of the posts it scans, which is what makes "only people
// who have posted" true by construction: an address is only ever offered because a post of
// theirs was read.

function openSearchPanel() {
  rememberFeedScroll();
  panelGeneration += 1;
  clearPanelPagerSentinels();
  activePanel = beginPanel({
    type: "search", scope: "posts", query: "", scanned: [], loadFailed: false,
    pager: makePager(),
  });
  renderPanel();
  syncUnseenBadge();
  // One page up front so the first search has something to answer with.
  loadMoreSearch();
  panelBodyEl?.querySelector("[data-kaposts-search-input]")?.focus();
}

function loadMoreSearch() {
  const panel = activePanel;
  if (panel?.type !== "search" || !panel.pager) return;
  const generation = panelGeneration;
  panel.pager.error = null;
  panel.pager.stalled = false;
  panel.pager.unproductive = 0;
  panel.loadFailed = false;
  const known = new Set(panel.scanned.map((post) => post.remoteId));
  return runPager(panel.pager, {
    fetchPage: async (before, limit) => {
      // Always the global feed, whichever feed tab is showing (iOS KaPostsSearchView pages
      // fetchGlobalFeed): searching from Following must not search only the people you follow.
      const result = await fetchGlobalFeed({ engine: deps.engine, limit, before });
      return { items: result.posts, pagination: result.pagination };
    },
    absorb: (fresh) => {
      const mapped = fresh.map(mapRemotePost).filter((post) => post && post.remoteId && !known.has(post.remoteId));
      mapped.forEach((post) => known.add(post.remoteId));
      panel.scanned = [...panel.scanned, ...mapped];
      renderSearchResults(panel);
      // Every scanned post counts as progress here - the search's own filter is the query,
      // not the pager's visibility rule.
      return mapped.length;
    },
    isStale: () => generation !== panelGeneration || activePanel !== panel,
    onUpdate: () => {
      if (activePanel === panel) {
        if (panel.pager.error) { panel.loadFailed = true; panel.pager.error = null; }
        renderSearchResults(panel);
      }
    },
  });
}

function searchQuery(panel) {
  return String(panel.query || "").trim().toLowerCase();
}
/** Whether `query` names this author: the name shown, the saved contact name, and a .kachat name
 *  in either form - "alice" or "alice.kachat" - whatever Show .kachat Endings says (KaPost 369794e). */
function searchMatchesAuthor(address, query) {
  if (!address || !query) return false;
  const names = [posterName(address), deps.contactAliasFor?.(address) || ""];
  if (kachatNamesUiEnabled()) {
    const label = String(kachatCachedDisplayLabel(address) || "").replace(/\.kachat$/i, "");
    if (label) names.push(label, `${label}.kachat`);
  }
  return names.some((name) => String(name || "").toLowerCase().includes(query));
}

function matchingSearchPosts(panel) {
  const query = searchQuery(panel);
  if (!query) return [];
  return panel.scanned.filter((post) => {
    if (isHiddenAuthor(post.posterAddress)) return false;
    if (post.text.toLowerCase().includes(query)) return true;
    // A post also matches on WHO wrote it, so searching a name finds their posts without
    // having to switch tabs to find them first.
    return searchMatchesAuthor(post.posterAddress, query);
  });
}

// One row per author, with how many of their scanned posts matched - so the list is ordered
// by who is actually active on this term rather than by whoever posted most recently.
function matchingSearchPeople(panel) {
  const query = searchQuery(panel);
  if (!query) return [];
  const counts = new Map();
  const pubkeys = new Map();
  for (const post of panel.scanned) {
    if (!post.posterAddress || isHiddenAuthor(post.posterAddress)) continue;
    counts.set(post.posterAddress, (counts.get(post.posterAddress) || 0) + 1);
    if (post.posterPubkey && !pubkeys.has(post.posterAddress)) pubkeys.set(post.posterAddress, post.posterPubkey);
  }
  return [...counts.entries()]
    .filter(([address]) => searchMatchesAuthor(address, query) || address.toLowerCase().includes(query))
    .map(([address, postCount]) => ({ address, postCount, pubkey: pubkeys.get(address) || null }))
    .sort((a, b) => (a.postCount === b.postCount
      ? posterName(a.address).localeCompare(posterName(b.address))
      : b.postCount - a.postCount));
}

/** Search's two pages, in the cycle button's order (K KaPostsSearchView.Scope). */
const SEARCH_SCOPES = [["posts", "Posts"], ["people", "People"]];

// The shell (scope picker + field) is built once per panel so typing never loses focus; only
// the results box below it is rebuilt.
function renderSearchPanel(panel) {
  clearPanelPagerSentinels();
  if (!panelBodyEl.querySelector("[data-kaposts-search-root]")) {
    panelBodyEl.innerHTML = `
      <div class="kaposts-search-root" data-kaposts-search-root>
        ${/* iOS: the search field sits in the navigation bar drawer, above the Posts | People picker. */ ""}
        <input class="kaposts-search-input" type="search" data-kaposts-search-input placeholder="Posts and people" autocomplete="off" spellcheck="false" />
        ${/* Posts / People on the cycle button every page switch uses, with a screen-reader name
             (K 518fdc8c, audit 2026-11-24 #37). Painted by renderSearchResults. */ ""}
        <div class="cycle-bar kaposts-search-scope"><button class="cycle-button" type="button" data-cycle="kaposts-search" data-kaposts-search-scope></button></div>
        <div class="kaposts-search-results" data-kaposts-search-results></div>
      </div>`;
  }
  const input = panelBodyEl.querySelector("[data-kaposts-search-input]");
  if (input && input.value !== panel.query) input.value = panel.query;
  renderSearchResults(panel);
}

function renderSearchResults(panel) {
  const root = panelBodyEl?.querySelector("[data-kaposts-search-root]");
  const results = root?.querySelector("[data-kaposts-search-results]");
  if (!root || !results || activePanel !== panel) return;
  updateCycleButton(root.querySelector("[data-kaposts-search-scope]"), { options: SEARCH_SCOPES, value: panel.scope === "people" ? "people" : "posts" });
  const query = searchQuery(panel);
  const loading = Boolean(panel.pager?.loading);
  const hasMore = Boolean(panel.pager?.hasMore);
  const scannedCount = panel.scanned.length;

  if (!query) {
    results.innerHTML = `
      <div class="no-results-card kaposts-empty">
        <svg class="kaposts-empty-icon" viewBox="0 0 24 24"><path d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"/></svg>
        <strong>Search Posts</strong>
        <span>Find posts by what they say, and people by their name or domain. Only people who have posted appear.</span>
      </div>`;
    return;
  }

  // Says how deep the search has gone, and offers to go deeper. Shown under the results rather
  // than only when empty: a handful of hits does not mean there are no more.
  const depthFooter = hasMore
    ? `<button class="kaposts-search-depth" type="button" data-kaposts-search-more ${loading ? "disabled" : ""}>
         <span>${loading ? "Reading older posts" : "Search older posts"}</span>
         <small>${scannedCount} read</small>
       </button>`
    : panel.loadFailed
      ? `<p class="kaposts-inline-note">Could not read any further just now.</p>`
      : "";

  const rows = panel.scope === "people" ? matchingSearchPeople(panel) : matchingSearchPosts(panel);
  if (rows.length === 0 && !loading) {
    results.innerHTML = `
      <div class="no-results-card kaposts-empty">
        <strong>Nothing found yet</strong>
        <span>${hasMore
          ? `Searched the most recent ${scannedCount} posts. Older ones have not been read yet.`
          : "Searched every post available."}</span>
        ${hasMore ? `<button class="primary-button kaposts-search-keep" type="button" data-kaposts-search-more>Keep looking</button>` : ""}
      </div>`;
    return;
  }
  if (rows.length === 0) {
    // Still reading with nothing matched yet: iOS shows the empty list with only its depth
    // footer ("Reading older posts" / "N read").
    results.innerHTML = depthFooter;
    return;
  }
  results.innerHTML = (panel.scope === "people"
    ? rows.map((person) => `
        <button type="button" class="kaposts-search-row kaposts-search-person" data-kaposts-search-person="${deps.escapeHtml(person.address)}" data-kaposts-search-pubkey="${deps.escapeHtml(person.pubkey || "")}">
          ${posterAvatarHtml(person.address)}
          <span class="kaposts-search-row-main">
            <strong>${deps.escapeHtml(posterName(person.address))}</strong>
            <small>${person.postCount === 1 ? "1 post found" : `${person.postCount} posts found`}</small>
          </span>
          <svg class="kaposts-search-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m8.25 4.5 7.5 7.5-7.5 7.5"/></svg>
        </button>`)
    : rows.map((post) => `
        <button type="button" class="kaposts-search-row kaposts-search-post" data-kaposts-search-post="${deps.escapeHtml(post.remoteId)}">
          <span class="kaposts-search-row-main">
            <strong>${deps.escapeHtml(posterName(post.posterAddress))}</strong>
            ${/* iOS: the post's plain text in three lines, then how long ago, spelled out */ ""}
            <span class="kaposts-search-snippet plain">${deps.escapeHtml(dropMentionEndings(post.text))}</span>
            <small>${deps.escapeHtml(kapostsLongRelativeTime(post.timestamp))}</small>
          </span>
        </button>`)
  ).join("") + depthFooter;
}

/// The K pubkey a Schnorr address derives ("02" + its x-only key), as @mentions use it (iOS
/// KaPostsAPIClient.kapostPubkey(fromAddress:)); null for anything else.
function kapostPubkeyFromAddress(address) {
  const decoded = decodeAddress(String(address || "").toLowerCase());
  if (!decoded || decoded.version !== AddressVersion.pubKey || decoded.payload.length !== 32) return null;
  return `02${Array.from(decoded.payload, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/// The K pubkey behind an address: "02" or "03" + its x-only key, as the indexer's DATA names it -
/// the key on the person's posts (or replies) - accepted only when its x-only half is the address's. Never the probe: the indexer answers a probe in either parity
/// form (kachat-indexer 12543eb), so returning whichever probe "had data" handed back the 02 guess
/// for an 03 user, and Follow posted it on chain (XP-034; iOS 0a0c914, IOS-099). Null when the data
/// names no key: Follow then stays local-only.
async function resolveKaPostsPubkey(address) {
  const even = kapostPubkeyFromAddress(address);
  if (!even) return null;
  const xOnly = even.slice(2).toLowerCase();
  const named = (key) => {
    const k = String(key || "").trim().toLowerCase();
    return k.length === 66 && (k.startsWith("02") || k.startsWith("03")) && k.slice(2) === xOnly ? k : null;
  };
  const keyIn = (rows) => (rows || []).map((row) => named(row?.userPublicKey)).find(Boolean) || null;
  const candidates = [even.toLowerCase(), `03${xOnly}`];
  for (const candidate of candidates) {
    // iOS asks get-posts with replies included; here replies are their own endpoint
    const posts = await fetchUserPosts({ engine: deps.engine, pubkey: candidate, limit: 1 }).catch(() => null);
    const fromPosts = keyIn(posts?.posts);
    if (fromPosts) return fromPosts;
    const replies = await fetchUserReplies({ engine: deps.engine, pubkey: candidate, limit: 1 }).catch(() => null);
    const fromReplies = keyIn(replies?.posts);
    if (fromReplies) return fromReplies;
  }
  // No profile-details fallback (iOS 21e1c5d): get-user-details echoes back whichever key it was
  // asked with, so it would hand back the probe again. No posts or replies: null.
  return null;
}

// Coming back to a profile keeps the pages already scrolled in, as on the Feed (iOS e5a9b11
// FeedLoadGates): page one is pulled again only when nothing is loaded or it is five minutes old.
// Refresh still reloads. The last profile and the Notifications list, cleared on an account switch.
const PROFILE_FRESH_MS = 5 * 60 * 1000;
const NOTIFICATIONS_FRESH_MS = 120 * 1000;
let keptProfilePanel = null;       // { address, panel, loadedAt }
let keptNotificationsPanel = null; // { panel, loadedAt }

/** The profile panel to show again for `address`, or null when it has to load. */
function freshKeptProfilePanel(address, passedPubkey) {
  const kept = keptProfilePanel;
  // Your own profile loaded before your last post, edit or delete is out of date (iOS 33095ac).
  if (!kept || kept.address !== address
    || !kapostsKeptPageFresh({ loadedAt: kept.loadedAt, freshMs: PROFILE_FRESH_MS, changedAt: lastOwnKaPostActivityAt(address) })) return null;
  const panel = kept.panel;
  if (panel.loading || !(panel.posts.length || panel.replies.length)) return null;
  // A tab still marked loading belongs to a load from before this open (the caller has just moved
  // panelGeneration on, so it no longer applies and won't clear it here): that panel would come
  // back spinning with its refresh dead, so it loads afresh instead (audit 2026-11-27).
  if (Object.values(panel.pagers || {}).some((pager) => pager?.loading)) return null;
  if (passedPubkey && panel.pubkey && passedPubkey.toLowerCase() !== panel.pubkey.toLowerCase()) return null;
  return panel;
}

/** Someone's profile from a tap (an @mention, a poster, a notification, search). Your own opens
 *  the Profile tab instead (K d089011f KaPostsDeepLink.openProfile), not a visitor's copy. */
function openProfileFromTap(address, passedPubkey) {
  if (deps?.engine?.address && deps.openProfileTab && sameAddress(address, deps.engine.address)) {
    deps.openProfileTab();
    return;
  }
  openPosterProfile(address, passedPubkey);
}

/** User Info's header (K 2251f15c ChatInfoView): someone's Following / Followers counts and the
 *  key their lists are read under. null pubkey when the indexer knows no key for them. Your own
 *  Following counts this device's list, and you're never your own follower (as Profile shows). */
export async function kaPostsFollowCounts(address) {
  if (!deps || !address) return { pubkey: null, following: 0, followers: 0 };
  const mine = Boolean(deps.engine?.address) && sameAddress(address, deps.engine.address);
  const pubkey = mine ? (safeRequesterPubkey() || await resolveKaPostsPubkey(address)) : await resolveKaPostsPubkey(address);
  if (!pubkey) return { pubkey: null, following: mine ? prefs.following.filter((a) => a !== address).length : 0, followers: 0 };
  let details = await fetchKaPostUserDetails({ engine: deps.engine, pubkey }).catch(() => null);
  if (mine) details = ownProfileDetails(details, pubkey);
  const whole = (value) => Math.max(0, Math.floor(Number(value) || 0));
  return {
    pubkey,
    following: mine ? prefs.following.filter((a) => a !== address).length : whole(details?.followingCount),
    followers: whole(details?.followersCount),
  };
}

/** See All Posts in User Info: their KaPost profile, posts and replies, on Posts; yours is the
 *  Profile tab (K 2251f15c). */
export function openKaPostsProfileFor(address) {
  if (!deps || !address || !postsFeatureOn()) return;
  if (deps.engine?.address && sameAddress(address, deps.engine.address)) { deps.openProfileTab?.(); return; }
  deps.openKaPostsTab?.();
  openPosterProfile(address, null);
}

/** Following / Followers tapped in User Info: the list, on Posts over their profile (on the Profile
 *  tab over yours), with Back to that profile. */
export function openKaPostsFollowList(address, pubkey, mode) {
  if (!deps || !address || !postsFeatureOn()) return;
  const which = mode === "followers" ? "followers" : "following";
  if (deps.engine?.address && sameAddress(address, deps.engine.address)) deps.openProfileTab?.();
  else deps.openKaPostsTab?.();
  openFollowListPanel({ address, pubkey, mode: which, parent: { address, pubkey } });
}

async function openPosterProfile(address, passedPubkey) {
  // opening it is what lets its .kachat pictures be looked up (K 428a797b)
  try { kachatProfileOpened(address); } catch { /* names not started */ }
  rememberFeedScroll();
  panelGeneration += 1;
  clearPanelPagerSentinels();
  const generation = panelGeneration;
  const kept = freshKeptProfilePanel(address, passedPubkey);
  // one still open further down is left as it is there, and this is another
  if (kept && !(openPanels().includes(kept) && !(panelOnTop() && kept === activePanel))) {
    activePanel = beginPanel(kept);
    renderPanel();
    syncUnseenBadge();
    return;
  }
  activePanel = beginPanel({
    type: "profile", address, pubkey: passedPubkey || null, tab: "posts", posts: [], replies: [], details: null, loading: true,
    pagers: { posts: makePager(), replies: makePager() },
  });
  await loadProfilePanel(activePanel, passedPubkey);
}

async function loadProfilePanel(panel, passedPubkey) {
  const generation = panelGeneration;
  const address = panel.address;
  panel.failed = false;
  panel.repliesFailed = false;
  renderPanel();
  syncUnseenBadge();
  // Posts switched off: your profile is only who you are, nothing of Posts to load (K 09c9e601)
  if (isRootProfilePanel(panel) && !postsFeatureOn()) {
    panel.loading = false;
    panel.pagers.posts.hasMore = false;
    panel.pagers.replies.hasMore = false;
    renderPanel();
    return;
  }
  // No pubkey handed over: the address gives the x-only key, but a K key starts with 02 or 03 -
  // try both and keep the one the indexer has data for (iOS XP-034). The panel's pubkey is what
  // Follow and the counts use, so it is never a guess: null when neither has any.
  const pubkey = passedPubkey || await resolveKaPostsPubkey(address);
  if (activePanel !== panel || generation !== panelGeneration) return;
  panel.pubkey = pubkey;
  if (!pubkey) {
    panel.loading = false;
    panel.pagers.posts.hasMore = false;
    panel.pagers.replies.hasMore = false;
    renderPanel();
    return;
  }
  try {
    const [details, content, repliesContent] = await Promise.all([
      fetchKaPostUserDetails({ engine: deps.engine, pubkey }).catch(() => null),
      fetchUserPosts({ engine: deps.engine, pubkey, limit: PAGER_PAGE_SIZE }),
      // Separate endpoint — get-posts never returns replies (see fetchUserPosts' note). A
      // replies failure must not blank the Posts tab.
      fetchUserReplies({ engine: deps.engine, pubkey, limit: PAGER_PAGE_SIZE })
        .catch(() => { panel.repliesFailed = true; return { posts: [], pagination: null }; }),
    ]);
    if (activePanel !== panel || generation !== panelGeneration) return;
    const mapped = content.posts.map(mapRemotePost).filter(Boolean);
    panel.posts = mapped.filter((p) => !p.parentRemoteId);
    panel.replies = repliesContent.posts.map(mapRemotePost).filter(Boolean);
    panel.details = address === deps.engine.address ? ownProfileDetails(details, pubkey) : details;
    panel.loading = false;
    seedPager(panel.pagers.posts, content.posts, content.pagination);
    seedPager(panel.pagers.replies, repliesContent.posts, repliesContent.pagination);
    // Read from saved pages or the chain, it's opened afresh next time.
    if (!content.outage) keptProfilePanel = { address, panel, loadedAt: Date.now() };
    renderPanel();
  } catch (error) {
    deps.appendEngineLog?.(`KaPost profile load failed: ${error.message}`);
    if (activePanel === panel) {
      panel.loading = false;
      panel.failed = true; // said, with Try Again, never that there are no posts
      panel.pagers.posts.hasMore = false;
      panel.pagers.replies.hasMore = false;
      renderPanel();
    }
  }
}

// Your own profile never counts you as your own follower (iOS myProfileSheet .task):
// `followedUser` there means "requester follows user", and with both being you, true is a stale
// on-chain self-follow from before the no-self-follow rule. Shown without it, and one unfollow
// per session scrubs it from the indexer.
const selfUnfollowScrubbed = new Set();
function ownProfileDetails(details, pubkey) {
  if (!details || details.followedUser !== true) return details;
  if (pubkey && !selfUnfollowScrubbed.has(pubkey)) {
    selfUnfollowScrubbed.add(pubkey);
    submitKaPostFollow({ engine: deps.engine, follow: false, followedPubkey: pubkey })
      .then(() => deps.appendEngineLog?.("KaPosts: submitted self-unfollow scrub"))
      .catch((error) => deps.appendEngineLog?.(`KaPosts self-unfollow scrub failed: ${error.message}`));
  }
  return { ...details, followersCount: Math.max(0, (Number(details.followersCount) || 0) - 1) };
}

/** A follower / following count for the profile header: a clamped whole number, grouped for the
 *  reader's locale ("1,234"). Digits and group marks only, so it is safe in the page as is
 *  (audit 2026-11-25 #7). */
function profileCountText(value) {
  return clampKaPostCount(value).toLocaleString();
}

/** Pull-to-refresh on a profile (iOS profileFeedPage onRefresh): page one of the tab on screen. */
async function refreshProfilePanel(panel) {
  if (!panel?.pubkey) return;
  const tab = panel.tab === "replies" ? "replies" : "posts";
  if (panel.pagers?.[tab]?.loading) return;
  const generation = panelGeneration;
  // A fresh pager: a load-more still in flight on the old one sees it was replaced and drops out.
  const previous = panel.pagers[tab];
  const pager = makePager();
  panel.pagers[tab] = pager;
  pager.loading = true;
  renderPanel();
  // A refresh made stale by navigation (Followers opened, then Back) hands the tab its old pager
  // back, with the rows it still shows: it used to return with this one loading for good, so the
  // kept panel came back with a dead refresh button and no more pages (audit 2026-11-27).
  const giveBack = () => {
    if (panel.pagers[tab] !== pager) return;
    panel.pagers[tab] = previous || makePager();
    if (activePanel === panel) renderPanel();
  };
  try {
    const content = tab === "replies"
      ? await fetchUserReplies({ engine: deps.engine, pubkey: panel.pubkey, limit: PAGER_PAGE_SIZE })
      : await fetchUserPosts({ engine: deps.engine, pubkey: panel.pubkey, limit: PAGER_PAGE_SIZE });
    if (activePanel !== panel || generation !== panelGeneration || panel.pagers[tab] !== pager) { giveBack(); return; }
    const mapped = content.posts.map(mapRemotePost).filter(Boolean);
    const rows = tab === "replies" ? mapped : mapped.filter((post) => !post.parentRemoteId);
    panel[tab] = content.outage ? mergeOutageRows(panel[tab] || [], rows) : rows;
    seedPager(pager, content.posts, content.pagination);
    if (keptProfilePanel?.panel === panel && !content.outage) keptProfilePanel.loadedAt = Date.now();
    renderPanel();
  } catch (error) {
    deps.appendEngineLog?.(`KaPost profile refresh failed: ${error.message}`);
    if (activePanel === panel && generation === panelGeneration && panel.pagers[tab] === pager) {
      pager.loading = false;
      pager.error = userFacingError(error);
      renderPanel();
    } else giveBack();
  }
}

// Followers / Following list, opened by tapping a profile's counts. `parent` carries the profile
// we came from so the panel's Back button returns there instead of dropping to the feed.
// Pages the server list newest-first on its own cursor (iOS KaPostsFollowListView.loadPage).
async function openFollowListPanel({ address, pubkey, mode, parent }) {
  if (!pubkey) { deps.showToast?.("This profile has no public key to look up yet."); return; }
  panelGeneration += 1;
  clearPanelPagerSentinels();
  activePanel = beginPanel({
    type: "followList", mode, address, pubkey, parent: parent || null,
    rows: [], serverRows: [], loading: true, pager: makePager(),
  });
  renderPanel();
  syncUnseenBadge();
  loadMoreFollowList();
}

// The list endpoints return each user under one of several possible pubkey fields.
function followItemPubkey(item) {
  return item?.userPublicKey || item?.publicKey || item?.pubkey
    || item?.followedPubkey || item?.followerPubkey || item?.user || "";
}

/** Follows made on this device that the indexer has not reported yet: a fixed tail after the
 *  server rows, own Following list only (iOS localOnlyEntries). */
function followListLocalTail(panel, known) {
  if (panel.mode !== "following" || panel.address !== deps.engine.address) return [];
  return [...prefs.following]
    .filter((address) => address !== deps.engine.address && !known.has(address))
    .sort()
    .map((address) => ({ address, pubkey: null, timestamp: null }));
}

function loadMoreFollowList() {
  const panel = activePanel;
  if (panel?.type !== "followList" || !panel.pager) return;
  const pager = panel.pager;
  const generation = panelGeneration;
  // Only your OWN list hides you (you never follow yourself); on someone else's list you may
  // legitimately appear, and the row just has no Follow button.
  const ownList = panel.address === deps.engine.address;
  const isStale = () => generation !== panelGeneration || activePanel !== panel || panel.pager !== pager;
  const recompute = () => {
    panel.rows = [...panel.serverRows, ...followListLocalTail(panel, new Set(panel.serverRows.map((row) => row.address)))];
  };
  return runPager(pager, {
    fetchPage: async (before, limit) => {
      const page = await fetchFollowListPage({
        engine: deps.engine, pubkey: panel.pubkey, followers: panel.mode === "followers", limit, before,
      });
      return { items: page.users, pagination: page.pagination };
    },
    idOf: (item) => followItemPubkey(item) || item?.address || null,
    absorb: (fresh) => {
      const seen = new Set(panel.serverRows.map((row) => row.address));
      const added = [];
      for (const item of fresh) {
        const rowPubkey = followItemPubkey(item);
        const rowAddress = item?.address || kaspaAddressFromPubkey(deps.engine, rowPubkey) || "";
        if (!rowAddress || seen.has(rowAddress) || (ownList && rowAddress === deps.engine.address)) continue;
        seen.add(rowAddress);
        const timestamp = Number(item?.timestamp || item?.createdAt || item?.followedAt) || null;
        added.push({ address: rowAddress, pubkey: rowPubkey || null, timestamp });
      }
      panel.serverRows = [...panel.serverRows, ...added];
      panel.loading = false;
      recompute();
      renderPanel();
      return added.length;
    },
    isStale,
    onUpdate: () => {
      // A failed first page still shows your local follows rather than an empty screen.
      if (!pager.loading) { panel.loading = false; recompute(); }
      renderPanel();
    },
  });
}

/** Pull-to-refresh on a follow list: back to page one; the rows on screen stay until it lands. */
function refreshFollowList(panel) {
  if (panel?.type !== "followList" || panel.pager?.loading) return;
  panel.pager = makePager();
  panel.serverRows = [];
  return loadMoreFollowList();
}

/** Sentinel hit under a profile's Posts or Replies tab (own profile and other users' alike). */
function loadMoreProfile(tab) {
  const panel = activePanel;
  if (panel?.type !== "profile" || !panel.pubkey) return;
  const pager = panel.pagers?.[tab];
  if (!pager) return;
  const generation = panelGeneration;
  const listKey = tab === "replies" ? "replies" : "posts";
  return runPager(pager, {
    fetchPage: async (before, limit) => {
      const result = tab === "replies"
        ? await fetchUserReplies({ engine: deps.engine, pubkey: panel.pubkey, limit, before })
        : await fetchUserPosts({ engine: deps.engine, pubkey: panel.pubkey, limit, before });
      return { items: result.posts, pagination: result.pagination };
    },
    absorb: (fresh) => {
      const mapped = fresh.map(mapRemotePost).filter(Boolean);
      // get-posts is hard-filtered to posts/quotes server-side, but a stray reply would
      // belong on the other tab — the Posts tab shows top-level content only.
      const rows = tab === "replies" ? mapped : mapped.filter((post) => !post.parentRemoteId);
      const known = new Set((panel[listKey] || []).map((post) => post.id));
      const added = rows.filter((post) => !known.has(post.id));
      panel[listKey] = [...(panel[listKey] || []), ...added];
      renderPanel();
      return added.length;
    },
    isStale: () => generation !== panelGeneration
      || activePanel !== panel
      || panel.pagers?.[tab] !== pager // a refresh started page one over again
      || (panel.tab === "replies" ? "replies" : "posts") !== tab,
    onUpdate: () => renderPanel(),
  });
}

// ---------------------------------------------------------------------------
// Background notification polling (iOS parity: KaPosts activity pings, gated by
// Settings > Notifications > KaPosts per-type toggles via
// deps.shouldNotifyKaPostsAction). Polls the same get-notifications endpoint
// the panel uses, dedupes by notification id (account-scoped, persisted), and
// posts a desktop notification per fresh item. First run for an account seeds
// the baseline silently so enabling never blasts history.
// ---------------------------------------------------------------------------

const KAPOSTS_SEEN_NOTIFS_KEY = "kachat-kaposts-seen-notifications-v1";
// KaPost notifications work like X (K 961fc05a, owner 2026-11-25): with push registered the push is
// the notice and asks for a poll (pollKaPostNotificationsSoon); the poll also runs when K opens or
// comes back, when Profile (the bell) shows, and every 5 minutes as a safety net. Without push, the
// usual 90 s poll (ui/kaposts-x-rules.js). The timer only checks every 30 s; the rules decide.
const KAPOSTS_NOTIF_TICK_MS = 30_000;
let kaPostsNotifPollTimer = 0;
let kaPostsNotifLastPollAt = 0;

// Unseen KaPosts activity, per account (iOS KaPostsNotificationCenter). Bumped by the poller
// for every arrival that passes the same filters as a ping, cleared the moment the list opens:
// opening the list IS seeing them. Capped in the label rather than the stored value, so the
// real number survives a long absence and only its rendering is abbreviated.
const KAPOSTS_UNSEEN_KEY = "kachat-kaposts-unseen-v1";
function loadUnseenKaPostsCount() {
  try { return Math.max(0, Number(localStorage.getItem(deps.accountScopedKey(KAPOSTS_UNSEEN_KEY))) || 0); }
  catch { return 0; }
}
function saveUnseenKaPostsCount(count) {
  try { localStorage.setItem(deps.accountScopedKey(KAPOSTS_UNSEEN_KEY), String(Math.max(0, count | 0))); }
  catch {}
}
// When activity last arrived (this run): the Notifications list reloads when it is newer than its
// own last load (iOS 33095ac KaPostsNotificationCenter.lastArrivalAt).
let lastKaPostsArrivalAt = 0;
function recordUnseenKaPostsArrivals(count) {
  if (count <= 0) return;
  lastKaPostsArrivalAt = Date.now();
  saveUnseenKaPostsCount(loadUnseenKaPostsCount() + count);
  syncUnseenBadge();
}
function markAllKaPostsNotificationsSeen() {
  if (loadUnseenKaPostsCount() === 0) return;
  saveUnseenKaPostsCount(0);
  syncUnseenBadge();
}
export function kaPostsUnseenCount() {
  return deps && postsFeatureOn() ? loadUnseenKaPostsCount() : 0;
}
/** Posts as a feature (K 09c9e601 KaPostsFeature). It can't be turned off (K 345a03c3), so this is always
 *  true; the paths that asked still ask. */
function postsFeatureOn() {
  try { return deps?.postsEnabled ? deps.postsEnabled() !== false : true; } catch { return true; }
}
/** The unseen count shows as the Profile tab's dot and its bell's (KaChat iOS 148a5331). */
function syncUnseenBadge() {
  if (!deps) return;
  syncKaPostsBell();
  deps.onKaPostsUnseenChanged?.();
}

/** In the seen list when the first look found nothing: the list isn't empty, so what comes next is announced. */
const KAPOSTS_SEEN_NONE = "none-yet";
function loadSeenKaPostNotificationIds() {
  try { return JSON.parse(localStorage.getItem(deps.accountScopedKey(KAPOSTS_SEEN_NOTIFS_KEY)) || "[]"); }
  catch { return []; }
}

function saveSeenKaPostNotificationIds(ids) {
  try { localStorage.setItem(deps.accountScopedKey(KAPOSTS_SEEN_NOTIFS_KEY), JSON.stringify(ids.slice(-300))); }
  catch {}
}

/** "tipped your post: 1.5 KAS" (iOS 09f6ae0): contentType "tip" rows carry what the tip paid you. */
function kaPostsTipActionText(n) {
  const amount = n?.tipAmountSompi;
  return amount != null && amount !== "" ? `tipped your post: ${kasTextFromSompi(amount)} ${KAS_UNIT}` : "tipped your post";
}

function kaPostsNotificationAction(n, text) {
  if (n.contentType === "vote") return n.voteType === "downvote" ? "disliked your post" : "liked your post";
  if (n.contentType === "tip") return kaPostsTipActionText(n);
  if (n.contentType === "reply") return "replied to your post";
  if (n.contentType === "quote") return text ? "quoted your post" : "reposted your post";
  if (n.contentType === "follow") return "followed you";
  if (n.contentType === "mention") return "mentioned you in a post";
  return "interacted with your post";
}

async function pollKaPostNotificationsForPings() {
  if (!deps?.engine?.address) return;
  // The notifications are the account's that asked. Landing after a switch they would be read
  // against the new account's seen list - seeding it with ids that are not its own, or pinging
  // the new account about the previous one's likes and replies - so they are dropped.
  const owner = accountGuard(() => deps?.engine?.address);
  let raw, outage = false;
  try { ({ notifications: raw, outage = false } = await fetchKaPostNotifications({ engine: deps.engine })); } catch { return; }
  if (!owner.still() || !Array.isArray(raw)) return;
  if (!raw.length) {
    // none yet, and that was the first look: the account's first like or reply is news, not history
    if (!outage && !loadSeenKaPostNotificationIds().length) saveSeenKaPostNotificationIds([KAPOSTS_SEEN_NONE]);
    return;
  }

  // a tip is a payment too: in Your Address as soon as it's in the bell (K 12f86a71, owner 2027-01-01)
  for (const tip of raw) if (tip?.contentType === "tip") deps.followReceivedTip?.(tip.id, bellTimestamp(tip.timestamp));

  const my = owner.account;
  const seen = loadSeenKaPostNotificationIds().map(String);
  const seenSet = new Set(seen);
  const firstRun = seen.length === 0;
  const fresh = [];
  const removal = kaPostBellRemoval();
  for (const n of raw) {
    const id = String(n?.id || "");
    if (!id || seenSet.has(id)) continue;
    seenSet.add(id);
    seen.push(id);
    if (firstRun) continue; // baseline seeding — history never notifies
    // deleted or cleared from the bell: never counted, never rung (K a0271930)
    if (isKaPostNotificationRemoved(removal, id, n.timestamp)) continue;
    const actorAddress = kaspaAddressFromPubkey(deps.engine, n.userPublicKey);
    if (!actorAddress || actorAddress === my || isHiddenAuthor(actorAddress)) continue;
    // The global notification center lists every fresh KaPosts action (mentions included),
    // independent of the per-type OS-ping gate below.
    const centerText = stripKaChatMarker(n.postContent ? (decodePostContent({ postContent: n.postContent }) || "") : "").trim();
    deps.recordGlobalNotification?.({
      source: "kaposts",
      id: `kaposts-${n.id}`,
      title: `${posterName(actorAddress)} ${kaPostsNotificationAction(n, centerText)}`,
      body: centerText ? `"${centerText.slice(0, 90)}${centerText.length > 90 ? "…" : ""}"` : "",
      timestamp: bellTimestamp(n.timestamp),
      targetKind: "kaposts",
      // Clicking the bell row deep-opens the exact post/comment (same per-kind
      // target rule as the in-app notifications panel).
      targetId: notificationTargetTxId(n, centerText) || undefined,
    });
    // Per-type gate (Settings > Notifications > KaPosts). Disabled types are
    // silently skipped — never queued for later. Unknown kinds always notify.
    if (deps.shouldNotifyKaPostsAction && !deps.shouldNotifyKaPostsAction(n.contentType, n.voteType)) continue;
    fresh.push({ n, actorAddress });
  }
  saveSeenKaPostNotificationIds(seen);
  // Counted only while the list is closed: with it open, the rows are already in front of you.
  const bellShown = activePanel?.type === "notifications" && panelOnTop();
  if (!bellShown) recordUnseenKaPostsArrivals(fresh.length);

  // One notification per new action (K 428a797b), no longer the first five of a poll.
  for (const { n, actorAddress } of fresh) {
    const text = stripKaChatMarker(n.postContent ? (decodePostContent({ postContent: n.postContent }) || "") : "").trim();
    const target = notificationTargetTxId(n, text);
    if (bellShown && document.hasFocus()) continue; // the screen itself is the notification
    // A tip is a payment in the tipper's chat: that chat's notification says "Received a tip" and
    // opens the chat, so this would be a second one for it (K b0f0a4e6).
    if (n.contentType === "tip") continue;
    // Only news rings (K 961fc05a): activity more than ten minutes old when a poll finds it (a
    // return after a long absence, an account switch) is in the bell, not a stack of banners.
    if (!isRecentForBanner(n.timestamp, { maxAgeMs: KAPOST_BANNER_MAX_AGE_MS })) continue;
    if (!claimKaPostsBanner(`${actorAddress}|${target || n.postId || ""}|${n.contentType || ""}|${n.voteType || ""}`)) continue;
    deps.postDesktopNotification?.({
      title: "Posts",
      body: `${posterName(actorAddress)} ${kaPostsNotificationAction(n, text)}`,
      tag: `kachat-kaposts-${n.id}`,
      key: n.id, // its push's tx_id: none if that push already came (K b0f0a4e6)
      // A tap that comes back after the app was closed has no closure to call: the route opens
      // the post (or the KaPosts tab) instead.
      route: target ? { kind: "kapost", txId: target } : { kind: "tab", tab: "kaposts" },
      // Land on the exact post/comment: switch to the KaPosts tab first (the
      // notification can arrive while another tab is active), then deep-open.
      onClick: () => {
        // false: Posts was switched off since (Settings > Appearance > Kaspa Hub)
        if (deps.openKaPostsTab?.() === false) return;
        if (target) resolveAndOpenPost(target, { parentRemoteIdHint: notificationParentTxId(n) });
        else openNotificationsPanel();
      },
    });
  }
}

// The same person, post and kind rings once in 15 minutes (K 428a797b KaPostsBannerLedger): a like
// taken back and given again, or a reply deleted and re-posted, doesn't notify twice.
const KAPOSTS_BANNER_WINDOW_MS = 15 * 60_000;
const kaPostsBannerLedger = new Map();
function claimKaPostsBanner(key, now = Date.now()) {
  for (const [k, at] of kaPostsBannerLedger) if (now - at > KAPOSTS_BANNER_WINDOW_MS) kaPostsBannerLedger.delete(k);
  if (kaPostsBannerLedger.has(key)) return false;
  kaPostsBannerLedger.set(key, now);
  return true;
}

/** Which post/comment a notification should open — same per-kind rule as mapNotificationRow. */
function notificationTargetTxId(n, decodedText = "") {
  if (n.contentType === "reply") return n.id;
  if (n.contentType === "quote") return decodedText ? n.id : (n.contentId || null);
  if (n.contentType === "follow") return null;
  // A mention's acting content IS the post/comment that mentions you, so when the
  // indexer leaves contentId empty (nothing of YOURS was acted on), fall back to
  // the notification's own txid — without this, mention rows had no target at all.
  if (n.contentType === "mention") return n.contentId || n.id || null;
  return n.contentId || null; // vote, unknown kinds
}

/**
 * A reply notification's target is the REPLY, and the conversation it belongs to is the
 * notification's contentId — the post of yours that was replied to. Handing that through as
 * the parent hint means the parent thread opens even when the indexer's mapping for the reply
 * itself lost parentPostId (iOS parentRemoteIdHint).
 */
function notificationParentTxId(n) {
  return n?.contentType === "reply" && n.contentId ? String(n.contentId) : null;
}

/** Deep-open a post/comment by txid from OUTSIDE this module (the global bell center). */
// What a shared post link shows before it is opened (iOS KaPostLinkPreviewCache): the author,
// a snippet, and whether it is a reply or a quote. Resolved once per post id.
const kaPostLinkPreviews = new Map();
const kaPostLinkPreviewPending = new Map();
// A post not found is asked again after five minutes at most (iOS 23920c8): one just made can turn
// up, and every repaint of the chat would ask otherwise.
const kaPostLinkPreviewMisses = new Map();
const KAPOST_LINK_PREVIEW_RETRY_MS = 5 * 60 * 1000;
const KAPOST_LINK_SNIPPET_MAX = 300;
/** Someone else's text in a small card (iOS a8a5807a, 23920c8): one paragraph, no control or
 *  direction marks (KaPost's invisible marker among them), at most 300 characters. */
export function kaPostLinkSnippet(raw) {
  const cleaned = String(raw ?? "").replace(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const characters = Array.from(cleaned);
  return characters.length > KAPOST_LINK_SNIPPET_MAX ? `${characters.slice(0, KAPOST_LINK_SNIPPET_MAX).join("")}…` : cleaned;
}
/** The poster as the card names them: their .kachat name first, then the name you gave them, then
 *  the short address (iOS 23920c8). A post's own rows put your contact name first (posterName). */
function kaPostLinkAuthorName(address) {
  if (!address) return null;
  return kachatCachedDisplayLabel(address) || posterName(address);
}
function kaPostLinkPreviewEntry(post) {
  if (!post) return null;
  return {
    authorAddress: post.posterAddress,
    snippet: kaPostLinkSnippet(dropMentionEndings(post.text)),
    action: post.parentRemoteId ? "reply" : post.quoted ? "quote" : "post",
  };
}
// The name and picture are read at each paint, so one that arrives later shows. The card shows in
// chats, outside Posts: its author's avatar is looked up only past the gate (K d4edbbc6).
function kaPostLinkPreviewShown(entry) {
  return entry ? { ...entry, authorName: kaPostLinkAuthorName(entry.authorAddress), avatarHtml: posterAvatarHtml(entry.authorAddress, { lookUpAnyone: false }) } : null;
}
/** The post a card names, with no reader key sent: the indexer (iOS KaPostPreviewLoader), then the
 *  chain for one the indexer hasn't got (iOS KaPostChainReader). */
async function kaPostLinkPost(id) {
  const { raw, isMissing } = await askForPost(id, { requesterPubkey: KAPOST_PLACEHOLDER_REQUESTER });
  if (raw) return mapRemotePost(raw);
  const record = await chainRecordUnlessDeleted(id, isMissing);
  const posterAddress = record ? kaspaAddressFromPubkey(deps.engine, record.authorPubkey) : null;
  if (!posterAddress) return null;
  return { posterAddress, text: record.message, parentRemoteId: record.action === "reply" ? record.referencedId : null, quoted: record.action === "quote" };
}
export function peekKaPostLinkPreview(txId) {
  const id = String(txId || "");
  if (!id || !deps) return null;
  if (kaPostLinkPreviews.has(id)) return kaPostLinkPreviewShown(kaPostLinkPreviews.get(id));
  const local = findPostByRemoteId(id);
  if (local) { const entry = kaPostLinkPreviewEntry(local); setCapped(kaPostLinkPreviews, id, entry); return kaPostLinkPreviewShown(entry); }
  return null;
}
export async function resolveKaPostLinkPreview(txId) {
  const id = String(txId || "");
  if (!id || !deps) return null;
  const known = peekKaPostLinkPreview(id);
  if (known) return known;
  if (kaPostLinkPreviewPending.has(id)) return kaPostLinkPreviewPending.get(id);
  const missedAt = kaPostLinkPreviewMisses.get(id);
  if (missedAt && Date.now() - missedAt < KAPOST_LINK_PREVIEW_RETRY_MS) return null;
  const promise = kaPostLinkPost(id).then((post) => {
    const entry = kaPostLinkPreviewEntry(post);
    // both kept for the run, the oldest out past a few hundred (audit 2026-11-29)
    if (entry) { setCapped(kaPostLinkPreviews, id, entry); kaPostLinkPreviewMisses.delete(id); }
    else setCapped(kaPostLinkPreviewMisses, id, Date.now());
    return kaPostLinkPreviewShown(entry);
  }).catch(() => { setCapped(kaPostLinkPreviewMisses, id, Date.now()); return null; }).finally(() => kaPostLinkPreviewPending.delete(id));
  kaPostLinkPreviewPending.set(id, promise);
  return promise;
}

/** A post notification clicked before Posts started: opened once it has (K audit 2026-12-06 L24). */
let pendingNotificationPost;
export function openKaPostFromNotification(txId) {
  if (!deps) { pendingNotificationPost = txId || null; return; }
  if (!postsFeatureOn()) return;
  if (txId) resolveAndOpenPost(txId);
  else openNotificationsPanel();
}

/** Push is on and this browser is registered: KaPost activity arrives as pushes. */
function kaPostsPushBringsActivity() {
  try { return Boolean(deps?.kaPostsPushRegistered?.()); } catch { return false; }
}
function runKaPostNotificationPoll() {
  // Posts switched off: no poll (K 09c9e601 KaPostsFeature)
  if (!postsFeatureOn()) return Promise.resolve();
  kaPostsNotifLastPollAt = Date.now();
  return pollKaPostNotificationsForPings();
}
function startKaPostsNotificationPolling() {
  if (kaPostsNotifPollTimer) window.clearInterval(kaPostsNotifPollTimer);
  kaPostsNotifPollTimer = window.setInterval(() => {
    if (document.hidden) return;
    // Asked each tick, so registering or losing push takes effect at once.
    if (!kaPostsNotifPollDue({ now: Date.now(), lastPollAt: kaPostsNotifLastPollAt, pushRegistered: kaPostsPushBringsActivity() })) return;
    runKaPostNotificationPoll();
  }, KAPOSTS_NOTIF_TICK_MS);
  // At once, or nearly: K just opened (the engine needs a moment for its address).
  window.setTimeout(runKaPostNotificationPoll, 10_000);
  if (!startKaPostsNotificationPolling.visibilityWired) {
    startKaPostsNotificationPolling.visibilityWired = true;
    // K came back to the front: its count and banners catch up now.
    document.addEventListener("visibilitychange", () => { if (!document.hidden) pollKaPostNotificationsSoon(); });
  }
}

/** A KaPost push arrived while K is open, K came back, or Profile's bell showed: poll now (the
 *  bell's count comes from the poll), unless one ran in the last 15 s (K pollSoon). A hidden page
 *  waits until it shows: the push itself is the notice meanwhile. */
export function pollKaPostNotificationsSoon() {
  if (!deps || document.hidden) return;
  if (!kaPostsNotifPollSoonDue({ now: Date.now(), lastPollAt: kaPostsNotifLastPollAt })) return;
  runKaPostNotificationPoll();
}

/** One indexer notification -> one panel row, or null when it must not be shown. */
// The kind badge on a notification's avatar (iOS Item.Kind.icon/tint).
const NOTIFICATION_KIND_ICONS = {
  like: `<svg viewBox="0 0 24 24"><path d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"/></svg>`,
  dislike: `<svg viewBox="0 0 24 24"><path d="M7.5 15h2.25m8.024-9.75c.011.05.028.1.052.148.591 1.2.924 2.55.924 3.977a8.96 8.96 0 0 1-.999 4.125m.023-8.25c-.076-.365.183-.75.575-.75h.908c.889 0 1.713.518 1.972 1.368.339 1.11.521 2.287.521 3.507 0 1.553-.295 3.036-.831 4.398-.306.774-1.086 1.227-1.918 1.227h-1.053c-.472 0-.745-.556-.5-.96a8.95 8.95 0 0 0 .303-.54m.023-8.25H16.48a4.5 4.5 0 0 1-1.423-.23l-3.114-1.04a4.5 4.5 0 0 0-1.423-.23H6.504c-.618 0-1.217.247-1.605.729A11.95 11.95 0 0 0 2.25 12c0 .434.023.863.068 1.285C2.427 14.306 3.346 15 4.372 15h3.126c.618 0 .991.724.725 1.282A7.471 7.471 0 0 0 7.5 19.5a2.25 2.25 0 0 0 2.25 2.25.75.75 0 0 0 .75-.75v-.633c0-.573.11-1.14.322-1.672.304-.76.93-1.33 1.653-1.715a9.04 9.04 0 0 0 2.86-2.4c.498-.634 1.226-1.08 2.032-1.08h.384"/></svg>`,
  reply: `<svg viewBox="0 0 24 24"><path d="M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.076-4.076a1.526 1.526 0 0 1 1.037-.443 48.282 48.282 0 0 0 5.68-.494c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"/></svg>`,
  quote: `<svg viewBox="0 0 24 24"><path d="M19.5 12c0-1.232-.046-2.453-.138-3.662a4.006 4.006 0 0 0-3.7-3.7 48.678 48.678 0 0 0-7.324 0 4.006 4.006 0 0 0-3.7 3.7c-.017.22-.032.441-.046.662M19.5 12l3-3m-3 3-3-3m-12 3c0 1.232.046 2.453.138 3.662a4.006 4.006 0 0 0 3.7 3.7 48.656 48.656 0 0 0 7.324 0 4.006 4.006 0 0 0 3.7-3.7c.017-.22.032-.441.046-.662M4.5 12l3 3m-3-3-3 3"/></svg>`,
  repost: `<svg viewBox="0 0 24 24"><path d="M19.5 12c0-1.232-.046-2.453-.138-3.662a4.006 4.006 0 0 0-3.7-3.7 48.678 48.678 0 0 0-7.324 0 4.006 4.006 0 0 0-3.7 3.7c-.017.22-.032.441-.046.662M19.5 12l3-3m-3 3-3-3m-12 3c0 1.232.046 2.453.138 3.662a4.006 4.006 0 0 0 3.7 3.7 48.656 48.656 0 0 0 7.324 0 4.006 4.006 0 0 0 3.7-3.7c.017-.22.032-.441.046-.662M4.5 12l3 3m-3-3-3 3"/></svg>`,
  follow: `<svg viewBox="0 0 24 24"><path d="M19 7.5v3m0 0v3m0-3h3m-3 0h-3m-2.25-4.125a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0ZM4 19.235v-.11a6.375 6.375 0 0 1 12.75 0v.109A12.318 12.318 0 0 1 10.374 21c-2.331 0-4.512-.645-6.374-1.766Z"/></svg>`,
  mention: `<svg viewBox="0 0 24 24"><path d="M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Zm0 0c0 1.657 1.007 3 2.25 3S21 13.657 21 12a9 9 0 1 0-2.636 6.364"/></svg>`,
  other: `<svg viewBox="0 0 24 24"><path d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0"/></svg>`,
};

function mapNotificationRow(n) {
  const actorAddress = kaspaAddressFromPubkey(deps.engine, n.userPublicKey);
  if (!actorAddress || actorAddress === deps.engine.address || isHiddenAuthor(actorAddress)) return null;
  // Settings > Notifications > KaPosts: anything switched off sends no notification and does
  // not appear in this list either.
  if (deps.shouldNotifyKaPostsAction && !deps.shouldNotifyKaPostsAction(n.contentType, n.voteType)) return null;
  const text = stripKaChatMarker(n.postContent ? (decodePostContent({ postContent: n.postContent }) || "") : "").trim();
  let action = "interacted with your post";
  let targetTxId = n.contentId || null;
  if (n.contentType === "vote") action = n.voteType === "downvote" ? "disliked your post" : "liked your post";
  else if (n.contentType === "reply") { action = "replied to your post"; targetTxId = n.id; }
  else if (n.contentType === "quote") {
    action = text ? "quoted your post" : "reposted your post";
    targetTxId = text ? n.id : n.contentId;
  } else if (n.contentType === "follow") { action = "followed you"; targetTxId = null; }
  else if (n.contentType === "mention") { action = "mentioned you in a post"; targetTxId = n.contentId || n.id; }
  // A tip opens the tipped post (contentId), iOS 09f6ae0.
  else if (n.contentType === "tip") { action = kaPostsTipActionText(n); targetTxId = n.contentId || null; }
  const kind = n.contentType === "vote" ? (n.voteType === "downvote" ? "dislike" : "like")
    : n.contentType === "quote" ? (text ? "quote" : "repost")
    : ["reply", "follow", "mention", "tip"].includes(n.contentType) ? n.contentType : "other";
  return {
    kind,
    id: n.id, actorAddress, action, snippet: text || null,
    // no time stays 0 (audit 2026-11-29): "now" made Clear All's cut-off now, and the row came
    // back newer than it on every load; Clear All takes such rows by id
    timestamp: Number(n.timestamp) || 0,
    targetTxId, parentTxId: notificationParentTxId(n),
  };
}

async function openNotificationsPanel() {
  rememberFeedScroll();
  panelGeneration += 1;
  clearPanelPagerSentinels();
  const generation = panelGeneration;
  // Within two minutes of the last load the list comes back as it was, pages and all, unless
  // something arrived since; pull to refresh still reloads (iOS 33095ac KaPostsNotificationsView
  // lastLoadedAt). Only a load that worked is kept.
  const kept = keptNotificationsPanel;
  const reuse = kept && !kept.panel.loading && !(openPanels().includes(kept.panel) && !(panelOnTop() && kept.panel === activePanel))
    && kapostsKeptPageFresh({ loadedAt: kept.loadedAt, freshMs: NOTIFICATIONS_FRESH_MS, changedAt: lastKaPostsArrivalAt });
  activePanel = beginPanel(reuse ? kept.panel : { type: "notifications", items: [], loading: true, pager: makePager({ pageSize: PAGER_THREAD_PAGE_SIZE }) });
  const panel = activePanel;
  renderPanel();
  syncUnseenBadge();
  // Opening the list IS seeing them - cleared on open rather than on close so the badge does
  // not sit there while you read. The wallet's rows are in the same list (KaChat iOS 148a5331).
  deps.markWalletNotificationsSeen?.();
  markAllKaPostsNotificationsSeen();
  syncKaPostsBell();
  if (reuse || generation !== panelGeneration) return;
  keptNotificationsPanel = null;
  if (await loadNotificationsFirstPage(panel)) keptNotificationsPanel = { panel, loadedAt: Date.now() };
}

/** Page one of the notification stream - the open and the pull-to-refresh (iOS loadPage(reset:)).
 *  Whether it loaded, for this panel still on screen (iOS 33095ac load() -> Bool). */
async function loadNotificationsFirstPage(panel) {
  if (panel?.type !== "notifications") return false;
  // Posts switched off: the bell lists the wallet's rows and mentions only (K 09c9e601)
  if (!postsFeatureOn()) { panel.items = []; panel.loading = false; if (panel.pager) panel.pager.hasMore = false; renderPanel(); return false; }
  const generation = panelGeneration;
  // A fresh pager: a load-more still in flight on the old one sees it was replaced and drops out.
  const pager = makePager({ pageSize: PAGER_THREAD_PAGE_SIZE });
  panel.pager = pager;
  panel.loading = true;
  panel.failed = false;
  renderPanel();
  try {
    const page = await fetchKaPostNotifications({ engine: deps.engine, limit: PAGER_THREAD_PAGE_SIZE });
    if (activePanel !== panel || generation !== panelGeneration || panel.pager !== pager) return false;
    // Deleted or cleared from the bell (K a0271930): the indexer serves them again on every load.
    const removal = kaPostBellRemoval();
    const rows = page.notifications.map(mapNotificationRow).filter(Boolean).filter((row) => !isKaPostNotificationRemoved(removal, row.id, row.timestamp));
    panel.items = page.outage ? mergeOutageRows(panel.items || [], rows, (row) => row?.id) : rows;
    panel.loading = false;
    seedPager(pager, page.notifications, page.pagination);
    // Past Clear All everything is hidden: no paging through history that can't show.
    if (reachedClearedThrough(oldestNotificationTime(page.notifications), removal.clearedThrough)) pager.hasMore = false;
    // Everything now on screen counts as seen - the background poller will not ping for it
    // later (iOS markSeen(upTo:), only the first, newest page advances it).
    const seen = loadSeenKaPostNotificationIds().map(String);
    const seenSet = new Set(seen);
    for (const n of page.notifications) {
      const id = String(n?.id || "");
      if (id && !seenSet.has(id)) { seenSet.add(id); seen.push(id); }
    }
    saveSeenKaPostNotificationIds(seen);
    renderPanel();
    // A saved list isn't kept as if it had loaded: the next open asks again.
    return !page.outage;
  } catch (error) {
    deps.appendEngineLog?.(`KaPost notifications load failed: ${error.message}`);
    if (activePanel === panel && panel.pager === pager) { panel.loading = false; panel.failed = true; pager.hasMore = false; renderPanel(); }
    return false;
  }
}

/** Sentinel hit at the bottom of the notifications panel. */
function loadMoreNotifications() {
  const panel = activePanel;
  if (panel?.type !== "notifications" || !panel.pager || !postsFeatureOn()) return;
  const generation = panelGeneration;
  const pager = panel.pager;
  return runPager(pager, {
    fetchPage: async (before, limit) => {
      const page = await fetchKaPostNotifications({ engine: deps.engine, limit, before });
      return { items: page.notifications, pagination: page.pagination };
    },
    absorb: (fresh) => {
      // Own actions and muted/blocked actors drop out here — that filtering is why the
      // shrinkage loop keeps pulling instead of settling for one page.
      const removal = kaPostBellRemoval();
      const rows = fresh.map(mapNotificationRow).filter(Boolean).filter((row) => !isKaPostNotificationRemoved(removal, row.id, row.timestamp));
      // the page reached what Clear All hid: nothing older can show, so the paging stops (K a0271930)
      if (reachedClearedThrough(oldestNotificationTime(fresh), removal.clearedThrough)) pager.hasMore = false;
      panel.items = [...panel.items, ...rows];
      renderPanel();
      return rows.length;
    },
    isStale: () => generation !== panelGeneration || activePanel !== panel || panel.pager !== pager,
    onUpdate: () => renderPanel(),
  });
}

// --- Clear All and swipe to delete in Profile's bell (K a0271930, owner 2026-11-28) -------------
// Rows stay gone on this device: the wallet's by id (ui/app.js removeWalletNotification /
// clearWalletNotifications), KaPost's by id and by Clear All's time (ui/bell-removed.js), since the
// indexer serves them again on every load. A row swipes left to Delete on touch; a mouse
// right-clicks it for the same Delete, as the chat rows keep their right-click.

let notifRowSwipes = null;
let notifClearAllEl = null;
// The wallet rows the bell last drew: all Clear All takes of them (audit 2026-11-29).
let bellDrawnWalletIds = [];

/** The bell list is on screen: the KaPost tab showing, its panel up, the window visible. */
function bellOnScreen() {
  if (activePanel?.type !== "notifications" || !panelEl || panelEl.hidden || document.hidden) return false;
  return !panelEl.closest("[data-app-tab-screen]")?.hidden;
}

/** The wallet's rows changed (ui/app.js recordGlobalNotification and co, audit 2026-11-29): an open
 *  bell redraws, so Clear All never takes a row it didn't show, and while it is on screen they are
 *  seen, as opening it sees them. */
export function kaPostsWalletNotificationsChanged() {
  if (!deps || activePanel?.type !== "notifications") return;
  renderPanel();
  if (bellOnScreen()) deps.markWalletNotificationsSeen?.();
}
const BELL_DELETE_ACTIONS = { left: [{ id: "delete", title: "Delete", icon: "trash", tint: "red" }], right: [], fullLeft: true };

/** What this account removed of KaPost's rows. */
function kaPostBellRemoval() {
  return loadKaPostBellRemoval(localStorage, (base) => deps.accountScopedKey(base));
}

/** Rows the bell shows now: KaPost's loaded ones and the wallet's. */
function bellRowCount(panel) {
  if (panel?.type !== "notifications") return 0;
  return (panel.items?.length || 0) + ((deps.walletNotifications?.() || []).length);
}

function ensureNotificationsClearAllButton() {
  if (notifClearAllEl || !panelEl) return notifClearAllEl;
  const header = panelEl.querySelector(".kaposts-thread-header");
  if (!header) return null;
  notifClearAllEl = document.createElement("button");
  notifClearAllEl.type = "button";
  notifClearAllEl.className = "kaposts-panel-clear-all";
  notifClearAllEl.setAttribute("data-kaposts-notif-clear", "");
  notifClearAllEl.textContent = "Clear All";
  notifClearAllEl.hidden = true;
  // Asks first, in the app's panel (K 4b37172c panelQuestion; a popover before).
  notifClearAllEl.addEventListener("click", async () => {
    if (notifClearAllEl.disabled || activePanel?.type !== "notifications") return;
    notifRowSwipes?.close();
    const ok = await confirmDialog({
      title: "Clear All Notifications?",
      message: "They're removed from this list on this device. New notifications still come in.",
      confirmLabel: "Clear All", destructive: true, icon: PANEL.trash,
    });
    if (ok && activePanel?.type === "notifications") clearAllBellNotifications();
  });
  const back = header.querySelector("[data-kaposts-panel-back]");
  if (back) back.after(notifClearAllEl); else header.prepend(notifClearAllEl);
  return notifClearAllEl;
}

/** Clear All: the wallet's rows go with their ids, KaPost's up to the newest one loaded (K clearAll()). */
function clearAllBellNotifications() {
  const panel = activePanel;
  if (panel?.type !== "notifications") return;
  // Only rows loaded set the cut-off: none loaded (still loading, the indexer down) hides nothing
  // unseen for good (K 09c9e601, audit 2026-11-28 M9; clearAllThroughTime is then 0).
  const through = clearAllThroughTime((panel.items || []).map((item) => item.timestamp));
  clearKaPostNotificationsThrough(localStorage, (base) => deps.accountScopedKey(base), through);
  // rows with no time: no cut-off reaches them, so by id (audit 2026-11-29)
  dismissKaPostNotifications(localStorage, (base) => deps.accountScopedKey(base), untimedRowIds(panel.items));
  // the wallet's rows the list last drew, not one recorded since (audit 2026-11-29)
  deps.clearWalletNotifications?.(bellDrawnWalletIds.slice());
  panel.items = [];
  // A fresh pager: a page still loading sees it was replaced and drops out, so it can't put
  // cleared rows back (K page.reset()).
  panel.pager = makePager({ pageSize: PAGER_THREAD_PAGE_SIZE });
  panel.pager.hasMore = false;
  panel.loading = false;
  renderPanel();
}

/** One row's Delete: `key` is "k:<id>" for KaPost's, "w:<id>" for the wallet's. */
function deleteBellRow(key) {
  const panel = activePanel;
  if (panel?.type !== "notifications") return;
  const raw = String(key || "");
  const id = raw.slice(2);
  if (!id) return;
  if (raw.startsWith("w:")) deps.removeWalletNotification?.(id);
  else if (raw.startsWith("k:")) {
    dismissKaPostNotification(localStorage, (base) => deps.accountScopedKey(base), id);
    panel.items = (panel.items || []).filter((item) => String(item.id) !== id);
  } else return;
  renderPanel();
}

/** The bell's rows swipe left to Delete (ui/row-swipe.js, the chat rows' machinery). The panel body
 *  stays while its rows are rebuilt, so the swipes live on it. */
function attachBellRowSwipes() {
  if (notifRowSwipes || !panelBodyEl) return;
  notifRowSwipes = attachRowSwipes(panelBodyEl, {
    rowAttr: "data-kaposts-notif-swipe",
    enabled: () => activePanel?.type === "notifications",
    actionsFor: () => BELL_DELETE_ACTIONS,
    iconFor: (key) => ACTION_TILE_ICONS[key] || "",
    onAction(id, actionId) { if (actionId === "delete") deleteBellRow(id); },
  });
}

/** Post Activity's kinds, in card order (iOS KaPostEngagementView.EngagementTab). */
const ENGAGEMENT_KINDS = [
  { key: "likes", label: "Likes" },
  { key: "dislikes", label: "Dislikes" },
  { key: "reposts", label: "Reposts" },
  { key: "quotes", label: "Quotes" },
  { key: "tips", label: "Tips" },
];

// The cards' marks, filled as iOS's heart.fill / hand.thumbsdown.fill / quote.bubble.fill; the
// repost arrows as the action bar's; the Kaspa logo for tips.
const ENGAGEMENT_KIND_ICONS = {
  likes: `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"/></svg>`,
  dislikes: `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M15.73 5.5h1.035A7.465 7.465 0 0 1 18 9.625a7.465 7.465 0 0 1-1.235 4.125h-.148c-.806 0-1.534.446-2.031 1.08a9.04 9.04 0 0 1-2.861 2.4c-.723.384-1.35.956-1.653 1.715a4.499 4.499 0 0 0-.322 1.672v.633A.75.75 0 0 1 9 22a2.25 2.25 0 0 1-2.25-2.25c0-1.152.26-2.243.723-3.218.266-.558-.107-1.282-.725-1.282H3.622c-1.026 0-1.945-.694-2.054-1.715A12.137 12.137 0 0 1 1.5 12.25c0-2.848.992-5.464 2.649-7.521C4.537 4.247 5.136 4 5.754 4H9.77a4.5 4.5 0 0 1 1.423.23l3.114 1.04a4.5 4.5 0 0 0 1.423.23ZM21.669 14.023c.536-1.362.831-2.845.831-4.398 0-1.22-.182-2.398-.52-3.507-.26-.85-1.084-1.368-1.973-1.368H19.1c-.445 0-.72.498-.523.898.591 1.2.924 2.55.924 3.977a8.958 8.958 0 0 1-1.302 4.666c-.245.403.028.959.5.959h1.053c.832 0 1.612-.453 1.918-1.227Z"/></svg>`,
  reposts: `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="stroke" d="M19.5 12c0-1.232-.046-2.453-.138-3.662a4.006 4.006 0 0 0-3.7-3.7 48.678 48.678 0 0 0-7.324 0 4.006 4.006 0 0 0-3.7 3.7c-.017.22-.032.441-.046.662M19.5 12l3-3m-3 3-3-3m-12 3c0 1.232.046 2.453.138 3.662a4.006 4.006 0 0 0 3.7 3.7 48.656 48.656 0 0 0 7.324 0 4.006 4.006 0 0 0 3.7-3.7c.017-.22.032-.441.046-.662M4.5 12l3 3m-3-3-3 3"/></svg>`,
  quotes: `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" fill-rule="evenodd" d="M4.848 2.771A49.144 49.144 0 0 1 12 2.25c2.43 0 4.817.178 7.152.52 1.978.292 3.348 2.024 3.348 3.97v6.02c0 1.946-1.37 3.678-3.348 3.97a48.901 48.901 0 0 1-3.476.383.39.39 0 0 0-.297.17l-2.755 4.133a.75.75 0 0 1-1.248 0l-2.755-4.133a.39.39 0 0 0-.297-.17 48.9 48.9 0 0 1-3.476-.384c-1.978-.29-3.348-2.024-3.348-3.97V6.741c0-1.946 1.37-3.68 3.348-3.97ZM7.6 7h3.2v3.2c0 1.9-1 3.2-2.7 3.8l-.5-1.1c.8-.35 1.3-1 1.4-1.8H7.6ZM13.2 7h3.2v3.2c0 1.9-1 3.2-2.7 3.8l-.5-1.1c.8-.35 1.3-1 1.4-1.8h-1.4Z"/></svg>`,
};

function engagementKindIconHtml(key) {
  return key === "tips" ? `<img src="${kaspaLogoUrl}" alt="" aria-hidden="true" />` : (ENGAGEMENT_KIND_ICONS[key] || "");
}

/**
 * A card's number (iOS countText). Likes, dislikes and tips also have the post's own counters, so
 * the larger of those and the people loaded so far; reposts and quotes are counted from the list,
 * with a "+" while more pages are still to load. An en dash until the first page (or, for tips,
 * the tips list) is in, unless the post's own counter already has a number.
 */
function engagementCountText(panel, lists, post, key) {
  const dash = "–";
  if (key === "tips") {
    const counter = Math.max(0, Number(post?.tips) || 0);
    return (panel.tipsLoaded && !panel.tipsError) || counter > 0 ? String(Math.max(counter, (panel.tips || []).length)) : dash;
  }
  const loaded = (lists[key] || []).length;
  // a failed read says nothing about how many (K 2d31512f)
  const firstPageIn = (!panel.loading && !(panel.loadFailed && !loaded)) || !panel.postTxId;
  if (key === "likes" || key === "dislikes") {
    const counter = Math.max(0, Number(post?.[key]) || 0);
    return firstPageIn || counter > 0 ? String(Math.max(counter, loaded)) : dash;
  }
  if (!firstPageIn) return dash;
  return panel.pager?.hasMore && loaded > 0 ? `${loaded}+` : String(loaded);
}

/** Distributes engagement rows into the four tab lists; returns how many landed per tab. */
function absorbEngagementRows(lists, rows) {
  const counts = { likes: 0, dislikes: 0, reposts: 0, quotes: 0 };
  for (const row of rows || []) {
    const actorAddress = kaspaAddressFromPubkey(deps.engine, row.actorPubkey);
    if (!actorAddress) continue;
    const entry = { actionTxId: row.actionTxId, actorAddress, timestamp: Number(row.timestamp) || Date.now() };
    const bucket = row.kind === "upvote" ? "likes"
      : row.kind === "downvote" ? "dislikes"
        : row.kind === "repost" ? "reposts"
          : row.kind === "quote" ? "quotes" : null;
    if (!bucket) continue;
    lists[bucket].push(entry);
    counts[bucket] += 1;
  }
  return counts;
}

async function openEngagementPanel(post) {
  panelGeneration += 1;
  clearPanelPagerSentinels();
  const generation = panelGeneration;
  // Post Activity opened from inside a thread presents OVER that thread and returns to it on
  // Back (iOS threadEngagementTarget); from the feed it takes the viewport as before.
  activePanel = beginPanel({
    // tab: null = the count cards; a kind's key = that kind's list (iOS 8ffa130)
    type: "engagement", postId: post.id, postTxId: post.remoteId, tab: null, lists: null, loading: true,
    pager: makePager({ pageSize: PAGER_THREAD_PAGE_SIZE }),
    // the Tips tab's own list (iOS 8015069)
    tips: [], tipsLoaded: false, tipsError: "", tipsPager: makePager({ pageSize: KAPOSTS_TIPPERS_PAGE_SIZE }),
  });
  const panel = activePanel;
  renderPanel();
  loadFirstTips(panel);
  await loadFirstEngagement(panel, post);
}

async function loadFirstEngagement(panel, post) {
  const generation = panelGeneration;
  panel.loadFailed = false;
  let failed = false;
  const lists = { likes: [], dislikes: [], reposts: [], quotes: [] };
  try {
    const page = await fetchPostEngagement({
      engine: deps.engine, postId: post.remoteId, limit: PAGER_THREAD_PAGE_SIZE,
    });
    absorbEngagementRows(lists, page.engagement);
    seedPager(panel.pager, page.engagement, page.pagination, (row) => row?.actionTxId);
  } catch (error) {
    // Older deployments: derive from the notification stream (own posts only) — a one-shot
    // list with no cursor of its own, so paging stops here.
    panel.pager.hasMore = false;
    failed = true;
    if (post.posterAddress === deps.engine.address) {
      try {
        const raw = (await fetchKaPostNotifications({ engine: deps.engine })).notifications;
        for (const n of raw) {
          if (n.contentId !== post.remoteId) continue;
          const actorAddress = kaspaAddressFromPubkey(deps.engine, n.userPublicKey);
          if (!actorAddress) continue;
          const entry = { actionTxId: n.id, actorAddress, timestamp: Number(n.timestamp) || Date.now() };
          if (n.contentType === "vote") {
            if (n.voteType === "upvote") lists.likes.push(entry);
            else if (n.voteType === "downvote") lists.dislikes.push(entry);
          } else if (n.contentType === "quote") {
            const text = stripKaChatMarker(decodePostContent({ postContent: n.postContent }) || "").trim();
            (text ? lists.quotes : lists.reposts).push(entry);
          }
        }
      } catch { /* leave empty */ }
    }
  }
  if (activePanel !== panel || generation !== panelGeneration) return;
  panel.lists = lists;
  panel.loadFailed = failed;
  panel.loading = false;
  renderPanel();
}
/** Try Again on a list that couldn't be read. */
function retryActivity() {
  const panel = activePanel;
  if (panel?.type === "tippers" || (panel?.type === "engagement" && panel.tab === "tips")) {
    panel.tipsLoaded = false;
    panel.tipsPager = makePager({ pageSize: KAPOSTS_TIPPERS_PAGE_SIZE });
    renderPanel();
    loadFirstTips(panel);
  } else if (panel?.type === "engagement") {
    panel.loading = true;
    panel.pager = makePager({ pageSize: PAGER_THREAD_PAGE_SIZE });
    renderPanel();
    loadFirstEngagement(panel, findPost(panel.postId) || { remoteId: panel.postTxId });
  } else if (panel?.type === "profile") {
    panel.loading = true;
    panel.pagers = { posts: makePager(), replies: makePager() };
    loadProfilePanel(panel, panel.pubkey).catch(() => {});
  } else if (panel?.type === "notifications") loadNotificationsFirstPage(panel);
}

// ---------------------------------------------------------------------------
// Tips of a post (KAPOSTS_INDEXER.md 5.11): Post Activity's Tips tab (iOS 8015069) and the list
// your own post's tip count opens (iOS a6bd60a KaPostTippersView). Both page get-post-tippers,
// newest first: who tipped, how much and when.
// ---------------------------------------------------------------------------

const KAPOSTS_TIPPERS_PAGE_SIZE = 50;

function mapTipperRow(row) {
  const actorAddress = kaspaAddressFromPubkey(deps.engine, row?.userPublicKey);
  if (!actorAddress || !row?.id) return null;
  return { id: String(row.id), actorAddress, amountSompi: row.amountSompi ?? 0, timestamp: Number(row.timestamp) || Date.now() };
}

/** A list of who did what that couldn't be read: said, with Try Again, never that there are none (K 2d31512f). */
function activityFailedHtml() {
  return `<div class="no-results-card"><strong>Couldn't reach the network. Try again in a moment.</strong>
    <button class="kaposts-load-older" type="button" data-kaposts-activity-retry>Try Again</button></div>`;
}
/** The rows of a panel holding { tips, tipsLoaded, tipsError }. */
function tipperRowsHtml(panel) {
  if (!panel.tipsLoaded) return `<div class="kaposts-feed-status">Loading…</div>`;
  if (!panel.tips.length) {
    if (panel.tipsError) return activityFailedHtml();
    return `<div class="no-results-card"><strong>No tips yet.</strong></div>`;
  }
  return panel.tips.map((tip) => `
    <div class="kaposts-notification-row">
      ${posterAvatarHtml(tip.actorAddress)}
      <div class="kaposts-notification-main">
        <span><strong>${deps.escapeHtml(posterName(tip.actorAddress))}</strong></span>
        <span class="kaposts-cell-time">${deps.escapeHtml(formatRelativeTime(tip.timestamp))}</span>
      </div>
      <span class="kaposts-tipper-amount">${deps.escapeHtml(`${kasTextFromSompi(tip.amountSompi)} ${KAS_UNIT}`)}</span>
    </div>`).join("");
}

async function loadFirstTips(panel) {
  const generation = panelGeneration;
  const isStale = () => generation !== panelGeneration || activePanel !== panel;
  panel.tipsError = "";
  if (!panel.postTxId) { panel.tipsLoaded = true; panel.tipsPager.hasMore = false; return; }
  try {
    const page = await fetchPostTippers({ postId: panel.postTxId, limit: KAPOSTS_TIPPERS_PAGE_SIZE });
    if (isStale()) return;
    panel.tips = page.tippers.map(mapTipperRow).filter(Boolean);
    seedPager(panel.tipsPager, page.tippers, page.pagination);
  } catch (error) {
    if (isStale()) return;
    panel.tipsError = userFacingError(error);
    panel.tipsPager.hasMore = false;
  }
  panel.tipsLoaded = true;
  renderPanel();
}

function loadMoreTips() {
  const panel = activePanel;
  if (!panel?.tipsPager || !panel.postTxId) return;
  const generation = panelGeneration;
  return runPager(panel.tipsPager, {
    fetchPage: async (before, limit) => {
      const page = await fetchPostTippers({ postId: panel.postTxId, limit, before });
      return { items: page.tippers, pagination: page.pagination };
    },
    absorb: (fresh) => {
      const rows = fresh.map(mapTipperRow).filter(Boolean);
      panel.tips = [...panel.tips, ...rows];
      renderPanel();
      return rows.length;
    },
    isStale: () => generation !== panelGeneration || activePanel !== panel,
    onUpdate: () => renderPanel(),
  });
}

function openTippersPanel(post) {
  rememberFeedScroll();
  panelGeneration += 1;
  clearPanelPagerSentinels();
  activePanel = beginPanel({
    type: "tippers", postId: post.id, postTxId: post.remoteId,
    tips: [], tipsLoaded: false, tipsError: "", tipsPager: makePager({ pageSize: KAPOSTS_TIPPERS_PAGE_SIZE }),
  });
  const panel = activePanel;
  renderPanel();
  loadFirstTips(panel);
}

/**
 * Sentinel hit under a "who liked / reposted" list. One cursor covers the mixed stream the
 * indexer returns, so a page feeds all four tabs at once; only rows landing on the tab the
 * user is looking at count towards the target.
 */
function loadMoreEngagement() {
  const panel = activePanel;
  if (panel?.type !== "engagement" || !panel.pager || !panel.postTxId) return;
  const generation = panelGeneration;
  return runPager(panel.pager, {
    idOf: (row) => row?.actionTxId,
    fetchPage: async (before, limit) => {
      const page = await fetchPostEngagement({
        engine: deps.engine, postId: panel.postTxId, limit, before,
      });
      return { items: page.engagement, pagination: page.pagination };
    },
    absorb: (fresh) => {
      const lists = panel.lists || (panel.lists = { likes: [], dislikes: [], reposts: [], quotes: [] });
      const counts = absorbEngagementRows(lists, fresh);
      renderPanel();
      return counts[panel.tab || "likes"] || 0;
    },
    isStale: () => generation !== panelGeneration || activePanel !== panel,
    onUpdate: () => renderPanel(),
  });
}

// ---------------------------------------------------------------------------
// Popovers (repost/quote chooser + per-post ⋯ menu)
// ---------------------------------------------------------------------------

function setKaPostsScrollLock(locked) {
  document.querySelector('[data-app-tab-screen="kaposts"]')?.classList.toggle("scroll-locked", locked);
}

function closePopover() {
  if (popoverEl) { popoverEl.hidden = true; popoverEl.innerHTML = ""; }
  setKaPostsScrollLock(false);
}

function openPopover(anchor, itemsHtml) {
  if (!popoverEl || !anchor) return;
  popoverEl.innerHTML = itemsHtml;
  popoverEl.hidden = false;
  const screenRect = popoverEl.offsetParent?.getBoundingClientRect?.() || { left: 0, top: 0 };
  const rect = anchor.getBoundingClientRect();
  popoverEl.style.left = `${Math.max(8, rect.left - screenRect.left - 120)}px`;
  popoverEl.style.top = `${rect.bottom - screenRect.top + 6}px`;
}

// iOS RepostActionsSheet: when the post is already reposted the first row offers to take it back. The
// app's panel (K 4b37172c; a popover before), Cancel last.
async function openRepostPopover(anchor, post) {
  void anchor;
  const isReposted = post.repostedByMe === true;
  const choice = await askInPanel({
    title: isReposted ? "Reposted" : "Repost",
    choices: [
      isReposted
        ? { id: "repost", title: "Undo Repost", hint: "Removes it from your profile.", showsHint: true, icon: PANEL.undo, destructive: true }
        : { id: "repost", title: "Repost", hint: "Shares it to your followers as-is.", showsHint: true, icon: PANEL.repost },
      { id: "quote", title: "Quote", hint: "Adds your own words above it.", showsHint: true, icon: PANEL.quote },
      { id: "cancel", title: "Cancel", icon: PANEL.xmark, startsGroup: true },
    ],
  });
  if (choice === "repost" || choice === "quote") handlePopoverAction(choice, findPost(post.id) || post);
}

/** A link as the panel shows it (K shownLink): a very long one keeps its start and its end. */
export function shownLink(href) {
  const text = String(href || "");
  return text.length > 240 ? `${text.slice(0, 150)}…${text.slice(-80)}` : text;
}
function openPostLink(href) {
  // KaChat links open in the app; everything else only if it is web (iOS 5090ad9).
  if (deps.openKaChatLink?.(href)) return;
  if (linkHost(href)) window.open(href, "_blank", "noopener,noreferrer");
  else deps.showToast?.("That link hides where it goes, so K won't open it.", { style: "error" });
}
function copyPostLink(url) {
  navigator.clipboard?.writeText(url);
  deps.showToast?.("Link copied");
}
/** A link in a post (iOS LinkActionsSheet): the panel, with the link itself to read under its host. */
function openLinkPanel(href) {
  askInPanel({
    title: linkHost(href) || "Link",
    note: shownLink(href),
    choices: [
      { id: "open", title: "Open Link", hint: deps.isKaChatLink?.(href) ? "Opens in K." : "Opens in your browser.", icon: PANEL.globe },
      { id: "copy", title: "Copy Link", hint: "Copies the address to your clipboard.", icon: PANEL.copy },
      { id: "cancel", title: "Cancel", icon: PANEL.xmark, startsGroup: true },
    ],
  }).then((choice) => {
    if (choice === "open") openPostLink(href);
    else if (choice === "copy") copyPostLink(href);
  });
}
/** A card held or right-clicked: it lifts with its panel, as a held message does (K messageActions). */
function liftCard(card, items, label) {
  openMessageHold({ source: card, label, items });
}

function openMorePopover(anchor, post) {
  const isMine = post.posterAddress === deps.engine.address;
  // Bookmark and Share are their own buttons on every post's action bar (matches iOS), so they
  // are not in the ⋯ menu.
  // The name is in the label ("Mute alice"), as iOS words it: a bare "Mute" on a busy feed
  // leaves you checking which post the menu came from.
  const name = posterName(post.posterAddress);
  // The same half sheet every other menu in the app uses, each row saying what it does (iOS
  // e9fa63e), rather than a popover of bare labels.
  void anchor;
  // iOS overflowSheet, in its order: Edit (on chain, settled and inside the two-hour window),
  // Post Activity, Delete (on chain, settled, not already going), then for someone else's post
  // Report, Mute and Block.
  const options = [];
  const editLeft = KAPOSTS_EDIT_WINDOW_MS - (Date.now() - post.timestamp);
  if (isMine && post.remoteId && post.delivery === "sent" && editLeft > 0) {
    options.push({ id: "edit", title: "Edit", subtitle: `Change the text. Posts can be edited for two hours; after that they stay as they are. ${kapostsEditWindowText(editLeft)}.` });
  }
  if (post.remoteId) options.push({ id: "activity", title: "Post Activity", subtitle: "Who liked, disliked, reposted and quoted this post." });
  if (isMine && post.remoteId && post.delivery === "sent" && !post.pendingDeletion && !pendingActions.has(`delete:${post.id}`)) {
    options.push({ id: "delete", title: "Delete", subtitle: "Removes this post everywhere. You have five seconds to undo.", destructive: true });
  }
  if (!isMine) {
    // Reporting (iOS dd58e26): the post goes to support by email. Posts are on a public chain and
    // cannot be taken down, so Mute and Block under it are the remedies that act at once.
    options.push({ id: "report", title: "Report", subtitle: "Report abusive or objectionable content. Opens an email with this post attached.", destructive: true });
    options.push({ id: "mute", title: `Mute ${name}`, subtitle: "Hides their posts everywhere. They can still interact with you." });
    options.push({ id: "block", title: `Block ${name}`, subtitle: "Hides their chat, posts and room messages, and stops them interacting with you.", destructive: true });
  }
  if (!options.length) return;
  if (typeof deps.chooseDialog !== "function") {
    openPopover(anchor, options.map((o) => `<button type="button" data-kaposts-pop="${deps.escapeHtml(String(o.id))}" data-kaposts-pop-id="${deps.escapeHtml(String(post.id))}"${o.destructive ? ' class="danger"' : ""}>${deps.escapeHtml(o.title)}</button>`).join(""));
    return;
  }
  deps.chooseDialog({ title: isMine ? "Your post" : name, options }).then((choice) => {
    if (choice) handlePopoverAction(choice, post);
  });
}

// Reporting (KaPosts-iPhone 9e22075 ContentReport): works with no mail app, see sendContentReport.
function reportPost(post) {
  sendContentReport(postReportBody(post), { copyText: deps.copyText, confirm: deps.confirmDialog });
}

/** Block, from a post's menu or a room's (KaPosts-iPhone 9e22075): their posts go from KaPost, and
 *  the rooms hear about it, so they leave every room and the room pushes stop. */
export function blockKaPostAccount(address) {
  if (!deps || !address) return;
  prefs = withBlockedAccount(prefs, address);
  savePrefs();
  // blocking turns the bell off too (KaPost 369794e)
  unwatchAuthor(address);
  deps.onPushPreferencesChanged?.();
  renderAll();
  deps.onBlockedAccountsChanged?.();
}

/** The x-only keys of everyone this account muted or blocked on KaPost, for the push worker: their
 *  likes, replies and mentions never ring (KaPost 369794e). */
export function kaPostsHiddenXOnlyKeys() {
  if (!deps) return [];
  const keys = new Set();
  for (const address of [...prefs.muted, ...prefs.blocked]) {
    const key = deps.engine.kapostPubkeyForAddress?.(address);
    if (key) keys.add(String(key).toLowerCase().slice(2));
  }
  return [...keys].slice(0, 2000);
}

/** Who this account has blocked. kaposts.js owns the list (iOS KaPostsModerationStore). */
export function kaPostsBlockedAddresses() {
  return deps ? prefs.blocked : [];
}

function handlePopoverAction(action, post) {
  closePopover();
  if (!post) return;
  if (action === "repost") scheduleRepost(post);
  else if (action === "quote") openComposer(post);
  else if (action === "share") {
    // The bare link, nothing else: it unfurls the post's preview by itself, and
    // every paste target wants a URL, not a paragraph (iOS 1c72cd3, 688a02e).
    navigator.clipboard?.writeText(postShareLink(post.remoteId));
    deps.showToast?.("Link copied");
  } else if (action === "activity") openEngagementPanel(post);
  else if (action === "report") reportPost(post);
  else if (action === "edit") openComposer(null, { editTarget: post });
  else if (action === "delete") scheduleDelete(post);
  else if (action === "bookmark") { mutatePost(post.id, (p) => { p.bookmarkedByMe = !p.bookmarkedByMe; }); renderAll(); }
  else if (action === "mute") { prefs.muted = [...new Set([...prefs.muted, post.posterAddress])]; savePrefs(); renderAll(); deps.onPushPreferencesChanged?.(); }
  else if (action === "block") blockKaPostAccount(post.posterAddress);
}

// ---------------------------------------------------------------------------
// Init + events
// ---------------------------------------------------------------------------

/**
 * Tab activation. Keeps an already-loaded (and still fresh) endless-scroll window instead of
 * snapping back to page one — leaving KaPosts for a moment must not throw away everything the
 * user scrolled in. The Refresh button always reloads.
 */
/// The addresses this account follows, as KaPosts knows them locally.
///
/// Create Chat merges this with both indexer follow lists, the way iOS merges KaPostsFollowStore
/// with them: a follow made on this device is in localStorage the instant it is tapped, while the
/// indexer may not have caught up on it yet.
// ---------------------------------------------------------------------------
// Post drafts (iOS KaPostsDraftStore)
// ---------------------------------------------------------------------------

const KAPOSTS_DRAFTS_KEY = "kachat-kaposts-drafts-v1";

/// Saved drafts, newest first. Local and unsynced on purpose, exactly as on iOS: a draft is
/// unfinished writing, and putting it on chain or in a shared backup publishes something the
/// writer never decided to publish.
let kapostDrafts = [];
/// The draft currently open in the composer, so saving again updates it rather than piling up a
/// second copy of the same unfinished post.
let editingDraftId = null;
/// It came back as a poll, so Poll and Schedule are there (K 38e3570e).
let draftIsPoll = false;
/// A reopened draft whose source hasn't loaded: { quotedRemoteId, replyRemoteId, failed }. Post stays
/// off and saving again keeps these ids (iOS ee5ec98 keptQuotedRemoteId).
let composerKeptSource = null;

function loadDrafts() {
  try {
    const raw = JSON.parse(localStorage.getItem(deps.accountScopedKey(KAPOSTS_DRAFTS_KEY)) || "[]");
    kapostDrafts = Array.isArray(raw) ? raw : [];
  } catch {
    kapostDrafts = [];
  }
  // a post or a reply whose countdown never ended here: the page was reloaded or the account left
  editHeldWords((held) => {
    const left = Object.entries(held).filter(([key]) => !pendingActions.has(key));
    if (!left.length) return;
    kapostDrafts = [...left.map(([, draft]) => draft).sort((a, b) => b.savedAt - a.savedAt), ...kapostDrafts];
    saveDrafts();
    for (const [key] of left) delete held[key];
  });
}

function saveDrafts() {
  try {
    localStorage.setItem(deps.accountScopedKey(KAPOSTS_DRAFTS_KEY), JSON.stringify(kapostDrafts));
  } catch { /* a full quota is not worth losing the composer over */ }
}

/// One line for the list: the first segment with anything in it.
function draftPreview(draft) {
  const segments = [draft?.text || "", ...(draft?.threadSegments || [])];
  return dropMentionEndings(segments.find((segment) => segment.trim()) || "").trim();
}

/// Everything this draft would post, for the "3 posts" count on its row.
function draftSegmentCount(draft) {
  return [draft?.text || "", ...(draft?.threadSegments || [])].filter((segment) => segment.trim()).length;
}

/// Saves what is in the composer, or updates the draft it was opened from. Returns the draft, or
/// null when there was nothing worth keeping.
function saveDraftFromComposer() {
  // a draft keeps the last post as its text: with an earlier one in the editor, the thread is put back in order
  const inOrder = composerEditorIndex == null ? null : allComposerSegments();
  const text = inOrder ? inOrder.at(-1) || "" : String(composerInput?.value || "");
  const threadSegments = inOrder ? inOrder.slice(0, -1) : [...composerThreadSegments];
  if (![text, ...threadSegments].some((segment) => segment.trim())) return null;
  const draft = {
    id: editingDraftId || nowId(),
    text,
    threadSegments,
    // Separate from quotedRemoteId rather than one id plus a kind, so drafts saved before replies
    // had a composer still reopen as the quotes they were.
    ...draftSourceIds({ quoteTarget: composerQuoteTarget, replyTarget: composerReplyTarget, kept: composerKeptSource }),
    // a poll's options and how long its voting stays open: only its question was kept (K 38e3570e)
    ...(composerPoll ? { pollOptions: [...composerPoll.options], pollLengthMs: composerPoll.lengthMs } : {}),
    savedAt: Date.now(),
  };
  kapostDrafts = [draft, ...kapostDrafts.filter((entry) => entry.id !== draft.id)];
  saveDrafts();
  return draft;
}

function deleteDraft(id) {
  const before = kapostDrafts.length;
  kapostDrafts = kapostDrafts.filter((entry) => entry.id !== id);
  if (kapostDrafts.length !== before) saveDrafts();
}

/** The same for `address`'s draft, whose account may not be the open one any more. */
function deleteDraftOf(address, id) {
  if (address === (deps?.engine?.address || "")) { deleteDraft(id); return; }
  try {
    const key = deps.accountScopedKey(KAPOSTS_DRAFTS_KEY, address);
    const stored = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(stored)) localStorage.setItem(key, JSON.stringify(stored.filter((entry) => entry?.id !== id)));
  } catch { /* stays a draft */ }
}
function draftSegmentText(id) { return String(kapostDrafts.find((entry) => entry.id === id)?.text || "").trim(); }

/// Reopens a draft in the composer. The draft stays saved until the post actually goes out -
/// losing it the moment it is opened would mean a reader who changed their mind has nothing left.
async function openDraft(id) {
  const draft = kapostDrafts.find((entry) => entry.id === id);
  if (!draft) return;
  // A draft keeps only the ID of the post it was about (never a stale copy of someone else's
  // post), so resolve it here - loaded lists first, then the indexer. Until get-post existed this
  // lookup could not be done at all, so a quote draft reopened as a plain post and lost its
  // source; the same resolution now brings a reply draft back with the post it answers. The
  // composer opens at once with Post off, and a source that can't be found leaves it off rather
  // than posting a reply or quote as a plain post (iOS ee5ec98).
  const sourceId = draft.replyRemoteId || draft.quotedRemoteId || null;
  const loaded = sourceId ? allPostLists().find((post) => post.remoteId === sourceId) || null : null;
  if (draft.replyRemoteId && loaded) openComposer(null, { replyTarget: loaded });
  else openComposer(loaded);
  editingDraftId = draft.id;
  draftIsPoll = Boolean(draft.pollOptions?.length) && !sourceId;
  const kept = sourceId && !loaded ? { quotedRemoteId: draft.quotedRemoteId || null, replyRemoteId: draft.replyRemoteId || null, failed: false } : null;
  composerKeptSource = kept;
  composerThreadSegments = (draft.threadSegments || []).map(dropMentionEndings);
  composerEditorIndex = null;
  composerInput.value = dropMentionEndings(draft.text || "");
  // a poll's draft comes back as a poll
  if (draftIsPoll) {
    composerPoll = { options: [...draft.pollOptions.slice(0, 4), "", ""].slice(0, Math.max(2, Math.min(4, draft.pollOptions.length))), lengthMs: Number(draft.pollLengthMs) || 86400000 };
  }
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
  // A reopened draft's composer has no Poll or Schedule (iOS draftComposer), but a poll's own.
  renderComposerExtras();
  focusComposerAtEnd();
  if (!kept) return;
  const { post: source } = await lookUpPost(sourceId);
  if (composerKeptSource !== kept) return; // closed, or another draft was opened meanwhile
  if (source) {
    composerKeptSource = null;
    if (kept.replyRemoteId) composerReplyTarget = source;
    else composerQuoteTarget = source;
    renderComposerQuoteCard(source);
  } else {
    kept.failed = true;
  }
  renderComposerThreadUi();
}

// ---------------------------------------------------------------------------
// Scheduled posts (iOS 3b1aecf, KAPOSTS_INDEXER.md §5.10): built and signed when the author
// chose the time, submitted by the indexer at that time - or by this browser, if the indexer
// could not be reached, the next time the app runs after it. The coins a scheduled post spends
// stay reserved until it is on chain.
// ---------------------------------------------------------------------------
const SCHEDULED_KEY = "kachat-kaposts-scheduled-v1";
/// Posts being handed to the indexer, submitted or cancelled right now. Whichever started first
/// decides, so a cancel can't race a submit and a second pass can't submit again (iOS ee5ec98).
const scheduledInFlight = new Set();
/// Posts whose edit is being saved right now (K 5d9bb760 KaPostsScheduledStore.editing, audit
/// 2026-12-01 M5): held from Save until the new version is scheduled or the edit gives up. Nothing
/// submits, cancels or removes them meanwhile, and their row can't be tapped.
const scheduledEditing = new Set();
/// Their coins, held from the next builds for the whole edit: the original leaves the list at the
/// cancel, a moment before the new version on the same coins is filed.
const scheduledEditHeld = new Map();
/// Moves on when another account's list is loaded: work that was waiting on the network stops.
let scheduledGeneration = 0;
let scheduledPosts = [];   // { id (txId), text, notBefore, createdAt, spentOutpoints, serialized, restJson, onServer, status, error, submittedAt, previousIds? }
function loadScheduled() {
  scheduledGeneration += 1;
  try { scheduledPosts = JSON.parse(localStorage.getItem(deps.accountScopedKey(SCHEDULED_KEY)) || "[]") || []; }
  catch { scheduledPosts = []; }
  if (!Array.isArray(scheduledPosts)) scheduledPosts = [];
  publishReserved();
  // Posts off (K 5d9bb760, owner 2026-12-01): an account signed in with Posts off has its scheduled
  // posts cancelled and deleted too.
  if (!scheduledPostsGoOut() && scheduledPosts.length) purgeScheduledPostsForPostsOff().catch(() => {});
  // nothing on a wallet-only or chat-only account's screens sends them, so this does (K audit 2026-12-21 M5)
  else if (noPostsAccount() && scheduledPosts.some((e) => e.status === "scheduled")) sendDueScheduled().catch(() => {});
}
/** An account with no Posts at all: wallet only, or chat only (K 5.7). */
function noPostsAccount() {
  try { return deps?.noPostsHere?.() === true; } catch { return false; }
}
/** Whether scheduled posts go out: with Posts on, and on a wallet-only or chat-only account, which has no Posts but whose words' scheduled
 *  posts still go out, sent, handed over and read (K KaPostsScheduledStore.sendsScheduled, audit 2026-12-21 M5: they stayed
 *  held, their coins reserved). */
function scheduledPostsGoOut() { return postsFeatureOn() || noPostsAccount(); }
function saveScheduled() {
  scheduledPosts.sort((a, b) => a.notBefore - b.notBefore);
  try { localStorage.setItem(deps.accountScopedKey(SCHEDULED_KEY), JSON.stringify(scheduledPosts)); } catch { /* fine */ }
  publishReserved();
}
function reservedOutpoints() {
  return [
    ...scheduledPosts.filter((e) => e.status === "scheduled").flatMap((e) => e.spentOutpoints || []),
    ...[...scheduledEditHeld.values()].flat(),
  ];
}
function publishReserved() { setReservedOutpoints(reservedOutpoints()); }

/** In Drafts until it's scheduled: a failure, or K closing meanwhile, loses nothing (K 2d31512f). `draftId`: the draft it was
 *  opened from, which has its words from before they were changed here. */
async function scheduleForLater(text, notBefore, draftId = null) {
  // Built, signed and stored for the account that pressed Post. An account switch during the
  // build would file the transaction in the NEW account's list (and register it on the indexer
  // under the new key) while it spends the previous account's coins - so it is dropped.
  const owner = accountGuard(() => deps?.engine?.address);
  let kept = draftId && kapostDrafts.some((entry) => entry.id === draftId) ? draftId : null;
  const changed = kept != null && draftSegmentText(kept) !== text.trim();
  if (kept == null && saveRescuedScheduledDraft(text, owner.account)) kept = kapostDrafts[0]?.id || null;
  const failed = (message) => {
    if (changed) saveRescuedScheduledDraft(text, owner.account);
    showActionToast(kept ? `${message}\n${DRAFTS_KEPT}` : message);
  };
  let built;
  try {
    const mentionedPubkeys = await mentionedPubkeysFor(text);
    // The mention lookup waits on the network: an account switched meanwhile must not sign it
    // (K e0ecf6ec buildScheduledPost expectedOwner).
    if (!owner.still()) {
      deps.appendEngineLog?.("KaPost schedule dropped: the account changed during the mention lookup");
      if (changed) saveRescuedScheduledDraft(text, owner.account);
      return;
    }
    built = await buildScheduledPost({ engine: deps.engine, text, mentionedPubkeys, reservedOutpoints, postsOn: postsFeatureOn });
  } catch (error) {
    if (!owner.still()) { if (changed) saveRescuedScheduledDraft(text, owner.account); return; }
    deps.appendEngineLog?.(`KaPost schedule build failed: ${error.message}`);
    // iOS scheduleDelayedPost reports both outcomes on the KaPosts confirmation toast, with no
    // explorer link: nothing is on chain until its time comes.
    failed(`Couldn't schedule: ${userFacingError(error)}`);
    return;
  }
  if (!owner.still()) {
    deps.appendEngineLog?.("KaPost schedule dropped: the account changed while it was being built");
    if (changed) saveRescuedScheduledDraft(text, owner.account);
    showActionToast("Not scheduled - the account changed");
    return;
  }
  const entry = await addScheduledEntry(built, text, notBefore, { owner });
  if (!entry) { failed(`Couldn't schedule: ${KAPOSTS_POSTS_OFF}`); return; }
  if (kept) deleteDraftOf(owner.account, kept);
  if (!owner.still()) return;
  const when = scheduleWhenText(notBefore);
  showActionToast(entry.onServer ? `Scheduled for ${when}` : `Scheduled for ${when} - sends from this browser`);
  renderAll();
}

/** Records a signed post for `notBefore`, hands it to the indexer, and - when the indexer can't be
 *  reached - keeps it for this browser to submit later (K 5d9bb760 KaPostsScheduledStore.add).
 *  `previousIds`: an edit's earlier versions. Null, and nothing recorded, while Posts is off: nothing
 *  is scheduled then (audit 2026-12-01 L13). The caller checks `owner` just before. */
async function addScheduledEntry(built, text, notBefore, { owner, previousIds = null } = {}) {
  if (!postsFeatureOn()) return null;
  const entry = { id: built.txId, text, notBefore, createdAt: Date.now(), spentOutpoints: built.spentOutpoints, serialized: built.serialized, safeJson: built.safeJson || null, restJson: built.restJson, onServer: false, status: "scheduled", error: null, submittedAt: null };
  if (Array.isArray(previousIds) && previousIds.length) entry.previousIds = [...previousIds];
  scheduledPosts = scheduledPosts.filter((e) => e.id !== entry.id);
  scheduledPosts.push(entry);
  saveScheduled();
  scheduledInFlight.add(entry.id);
  try {
    await scheduleOnServer({ engine: deps.engine, txId: built.txId, notBeforeMs: notBefore, restJson: built.restJson, postsOn: postsFeatureOn() });
    // Posts turned off while the indexer was asked: the purge may have missed this one on the
    // indexer, so its cancel is owed too (K 5d9bb760, audit 2026-12-01 L13).
    if (!postsFeatureOn()) {
      savePendingScheduledCancels([...pendingScheduledCancels(owner.account || undefined), entry.id], owner.account || undefined);
      flushScheduledCancels().catch(() => {});
      entry.onServer = true;
      return entry;
    }
    // Stored under the account that is active NOW: after a switch that is someone else's list.
    // The entry stays saved in its own account as local-only, which sends the same transaction.
    if (!owner.still()) { entry.onServer = true; return entry; }
    entry.onServer = true;
    saveScheduled();
  } catch (error) {
    if (owner.still()) deps.appendEngineLog?.(`Scheduling on the indexer failed, keeping it local: ${error.message}`);
  } finally {
    scheduledInFlight.delete(entry.id);
  }
  return entry;
}

/** One pass at a time: the 15 s first tick and the minute interval must not both submit the same
 *  transaction. What the indexer did with posts past their time comes first; a post it didn't send
 *  within 150 s goes out from here, and one a node refuses is marked failed, while a connection that
 *  is not up yet leaves it scheduled for the next pass (iOS ee5ec98). */
let dueInFlight = null;
function sendDueScheduled() {
  if (dueInFlight) return dueInFlight;
  dueInFlight = sendDueScheduledNow().finally(() => { dueInFlight = null; });
  return dueInFlight;
}
// Cancels the indexer missed (KaPost 369794e), per account: told to it before the next pass.
const KAPOSTS_PENDING_CANCELS_KEY = "kachat-kaposts-pending-cancels-v1";
function pendingScheduledCancels(address = undefined) {
  try {
    const list = JSON.parse(localStorage.getItem(deps.accountScopedKey(KAPOSTS_PENDING_CANCELS_KEY, address)) || "[]");
    return Array.isArray(list) ? list.map(String) : [];
  } catch { return []; }
}
function savePendingScheduledCancels(ids, address = undefined) {
  try {
    const key = deps.accountScopedKey(KAPOSTS_PENDING_CANCELS_KEY, address);
    if (ids.length) localStorage.setItem(key, JSON.stringify([...new Set(ids)]));
    else localStorage.removeItem(key);
  } catch { /* kept for the next try */ }
}
async function flushScheduledCancels() {
  const ids = pendingScheduledCancels();
  if (!ids.length) return;
  const generation = scheduledGeneration;
  const owner = deps?.engine?.address || "";
  const left = await flushPendingScheduledCancels({
    ids,
    cancel: (txId) => cancelScheduledOnServer({ engine: deps.engine, txId }),
    stillOurs: () => generation === scheduledGeneration,
  });
  // Read again before writing: a cancel recorded during the waits stays owed (K 46bde0ad, audit
  // 2026-12-01-2 L11). Written to the account that flushed, even after a switch; not written back
  // when removing the account took its list meanwhile.
  if (!owner) return;
  let current;
  try {
    const raw = localStorage.getItem(deps.accountScopedKey(KAPOSTS_PENDING_CANCELS_KEY, owner));
    if (raw == null) return;
    current = JSON.parse(raw);
  } catch { return; }
  if (!Array.isArray(current)) return;
  savePendingScheduledCancels(owedScheduledCancelsAfterFlush(current, ids, left), owner);
}

// Posts the indexer held whose edit's cancel got no answer, while the person was told they're still
// scheduled (K 46bde0ad lostCancels, audit 2026-12-01-2 M5), per account. If the indexer turns out
// to have cancelled one after all, the next look at it signs it again and reschedules it.
const KAPOSTS_LOST_CANCELS_KEY = "kachat-kaposts-lost-cancels-v1";
function lostScheduledCancels(address = undefined) {
  try {
    const list = JSON.parse(localStorage.getItem(deps.accountScopedKey(KAPOSTS_LOST_CANCELS_KEY, address)) || "[]");
    return Array.isArray(list) ? list.map(String) : [];
  } catch { return []; }
}
function saveLostScheduledCancels(ids, address = undefined) {
  try {
    const key = deps.accountScopedKey(KAPOSTS_LOST_CANCELS_KEY, address);
    if (ids.length) localStorage.setItem(key, JSON.stringify([...new Set(ids)]));
    else localStorage.removeItem(key);
  } catch { /* kept as it was */ }
}
function rememberLostScheduledCancel(id, address = undefined) {
  const ids = lostScheduledCancels(address);
  if (!ids.includes(id)) saveLostScheduledCancels([...ids, id], address);
}
function forgetLostScheduledCancel(id, address = undefined) {
  const ids = lostScheduledCancels(address);
  if (ids.includes(id)) saveLostScheduledCancels(ids.filter((x) => x !== id), address);
}
/** Whether the indexer lists `id` as cancelled: true or false from its answer, null when it couldn't
 *  be asked for the account that started (K 46bde0ad isCancelledOnServer). */
async function scheduledCancelledOnServer(id, stillOurs) {
  if (!stillOurs()) return null;
  let remote;
  try { remote = await fetchScheduledPosts({ engine: deps.engine, postsOn: postsFeatureOn() }); } catch { return null; }
  if (!stillOurs()) return null;
  return scheduledListedCancelled(remote, id);
}

/** Signs a post the indexer cancelled after a lost answer again, on the same coins with an id no
 *  version had, and schedules it as it was: the person was told it's still going out (K 46bde0ad
 *  rescheduleAfterLostCancel). */
async function rescheduleAfterLostCancel(id) {
  if (!postsFeatureOn() || scheduledInFlight.has(id) || scheduledEditing.has(id)) return;
  const entry = scheduledPosts.find((e) => e.id === id);
  if (!entry || entry.status !== "scheduled") return;
  const owner = accountGuard(() => deps?.engine?.address);
  const generation = scheduledGeneration;
  const stillOurs = () => owner.still() && generation === scheduledGeneration;
  scheduledInFlight.add(id);
  try {
    let built;
    try {
      const mentionedPubkeys = await mentionedPubkeysFor(entry.text);
      if (!stillOurs()) return;
      built = await buildScheduledPost({
        engine: deps.engine, text: entry.text, mentionedPubkeys, postsOn: postsFeatureOn,
        reusing: entry.spentOutpoints || [], avoidingIds: scheduledEntryAllIds(entry),
      });
    } catch (error) {
      if (!stillOurs()) return;
      if (error?.code === KAPOSTS_SCHEDULED_ALREADY_SENT) {
        // A version is in a mempool or on chain: nothing to reschedule.
        const row = scheduledPosts.find((e) => e.id === id);
        if (row) { row.status = "cancelled"; row.error = KAPOSTS_SCHEDULED_CANCELLED_ON_SERVER; saveScheduled(); }
        forgetLostScheduledCancel(id, owner.account);
        return;
      }
      // tried again on the next look at the indexer
      deps.appendEngineLog?.(`Rescheduling after a lost cancel failed: ${error?.message || error}`);
      return;
    }
    if (!postsFeatureOn() || !stillOurs() || !scheduledPosts.some((e) => e.id === id && e.status === "scheduled")) return;
    scheduledPosts = scheduledPosts.filter((e) => e.id !== id);
    saveScheduled();
    forgetLostScheduledCancel(id, owner.account);
    deps.appendEngineLog?.(`Rescheduling a post the indexer cancelled after a lost answer: ${String(id).slice(0, 12)}`);
    scheduledInFlight.delete(id);
    const added = await addScheduledEntry(built, entry.text, entry.notBefore, { owner, previousIds: scheduledEditPreviousIds(entry) });
    // Posts went off meanwhile: the words go to Drafts, as the purge's do.
    if (!added) saveRescuedScheduledDraft(entry.text, owner.account);
  } finally {
    scheduledInFlight.delete(id);
  }
}

async function sendDueScheduledNow() {
  // Posts off: nothing is sent or scheduled, only owed cancels told (K 5d9bb760, audit L13) - here,
  // every minute while K shows, they're retried until the indexer has them.
  if (!scheduledPostsGoOut()) { await purgeScheduledPostsForPostsOff(); return; }
  try { await flushScheduledCancels(); } catch { /* the next pass */ }
  if (scheduledPostsAwaitIndexer(scheduledPosts, Date.now(), lostScheduledCancels())) await refreshScheduledFromServer();
  const generation = scheduledGeneration;
  const changed = await submitDueScheduledPosts({
    readEntries: () => scheduledPosts,
    inFlight: scheduledInFlight,
    editing: scheduledEditing,
    postsOn: scheduledPostsGoOut,
    stillOurs: () => generation === scheduledGeneration,
    submit: (entry) => submitScheduledLocally({ engine: deps.engine, serialized: entry.serialized, safeJson: entry.safeJson || null }),
    handToIndexer: (entry) => scheduleOnServer({ engine: deps.engine, txId: entry.id, notBeforeMs: entry.notBefore, restJson: entry.restJson, postsOn: scheduledPostsGoOut() }),
    // null while nobody can say
    isOnChain: async (entry) => {
      const out = await scheduledPostHasGoneOut({ engine: deps.engine, entry, address: deps.engine.address });
      return out === true || Boolean(await fetchChainPost(entry.id).catch(() => null)) ? true : out;
    },
    onChange: saveScheduled,
    log: (line) => deps.appendEngineLog?.(line),
  });
  if (changed && generation === scheduledGeneration) renderAll();
}

async function refreshScheduledFromServer() {
  if (!scheduledPostsGoOut()) { await purgeScheduledPostsForPostsOff(); return; }
  try { await flushScheduledCancels(); } catch { /* the next pass */ }
  // Only posts the server holds have anything to learn from it (iOS e5a9b11).
  if (!scheduledPosts.some((entry) => entry.onServer)) return;
  const generation = scheduledGeneration;
  let remote;
  try { remote = await fetchScheduledPosts({ engine: deps.engine, postsOn: scheduledPostsGoOut() }); } catch { return; }
  if (generation !== scheduledGeneration) return;
  const toReschedule = [];
  const changed = applyScheduledOutcomes(scheduledPosts, remote, scheduledInFlight, Date.now(), {
    lost: lostScheduledCancels(), owed: pendingScheduledCancels(), editing: scheduledEditing, toReschedule,
  });
  if (changed) saveScheduled();
  for (const id of toReschedule) {
    if (generation !== scheduledGeneration) return;
    await rescheduleAfterLostCancel(id);
  }
  if (toReschedule.length && generation === scheduledGeneration) renderScheduledPanelIfOpen();
}

// iOS KaPostsScheduledStore.cancel / remove: straight from the row's button, no confirmation. A
// cancel the indexer did not hear stays scheduled and says so: the indexer will still send it, and
// its coins are not free (iOS ee5ec98).
async function cancelScheduledPost(id) {
  // The account the post belongs to, captured before the indexer call: a switch during it loads
  // another account's list, and removing from that left the post scheduled on its own account,
  // where one kept only here still went out (K e0ecf6ec KaPostsScheduledStore.removeEntry).
  const owner = deps?.engine?.address || "";
  const generation = scheduledGeneration;
  const problem = await cancelScheduledEntry({
    id,
    readEntries: () => scheduledPosts,
    inFlight: scheduledInFlight,
    editing: scheduledEditing,
    cancelOnServer: (entry) => cancelScheduledOnServer({ engine: deps.engine, txId: entry.id }),
    remove: (entry) => removeScheduledEntry(entry.id, { owner, generation }),
    // owed to the indexer by the account that cancelled it
    rememberCancel: (txId) => savePendingScheduledCancels([...pendingScheduledCancels(owner || undefined), txId], owner || undefined),
    // a cancel whose answer was lost: carried on when the indexer lists it cancelled (M5)
    isCancelledOnServer: (entry) => scheduledCancelledOnServer(entry.id, () => generation === scheduledGeneration),
    forgetLostCancel: (txId) => forgetLostScheduledCancel(txId, owner || undefined),
    // at its time it may have just gone out: asked, never "cancelled" then (K audit 2026-12-17-2 M6)
    hasGoneOut: (entry) => scheduledPostHasGoneOut({ engine: deps.engine, entry, address: owner }),
    markSubmitted: (entry) => {
      if (generation !== scheduledGeneration) return;
      const row = scheduledPosts.find((e) => e.id === entry.id);
      if (!row || row.status !== "scheduled") return;
      row.status = "submitted";
      row.submittedAt = Date.now();
      saveScheduled();
    },
    log: (line) => deps.appendEngineLog?.(line),
  });
  if (problem) deps.alertDialog?.({ title: "Posts", message: problem, confirmLabel: "OK" });
  renderAll();
}

/** Drops one scheduled post from its own account's list: the loaded one, or the stored copy when
 *  another account has loaded since (K e0ecf6ec removeEntry). */
function removeScheduledEntry(id, { owner, generation }) {
  if (generation === scheduledGeneration || owner === (deps?.engine?.address || "")) {
    scheduledPosts = scheduledPosts.filter((e) => e.id !== id);
    saveScheduled();
    return;
  }
  if (!owner) return;
  try {
    const key = deps.accountScopedKey(SCHEDULED_KEY, owner);
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(stored)) return;
    const kept = stored.filter((e) => e?.id !== id);
    if (kept.length !== stored.length) localStorage.setItem(key, JSON.stringify(kept));
  } catch { /* kept as it was */ }
}

/** Posts turned off (K 5d9bb760 purgeForPostsOff, owner 2026-12-01; audit 2026-12-01 L13): every
 *  scheduled post of the loaded account is cancelled and deleted. Each still scheduled becomes an
 *  owed cancel and the list is emptied at once, so this browser never sends one; its coins go with
 *  it. The owed cancels then go to the indexer (the one last call); any that fail stay owed, and owed
 *  cancels are the only Posts indexer calls made while Posts is off (sendDueScheduledNow,
 *  refreshScheduledFromServer), retried each minute while K shows. */
async function purgeScheduledPostsForPostsOff() {
  if (!deps?.engine?.address) return;
  if (scheduledPosts.length) {
    const purged = purgeScheduledForPostsOff(scheduledPosts, pendingScheduledCancels());
    savePendingScheduledCancels(purged.pending);
    // their words are kept in this account's Drafts (K 46bde0ad, audit 2026-12-01-2 M6, D4)
    for (const text of purged.rescued) saveRescuedScheduledDraft(text, deps.engine.address);
    saveLostScheduledCancels([]);
    scheduledPosts = purged.entries;
    saveScheduled();
    if (activePanel?.type === "list" && activePanel.kind === "scheduled") renderPanel();
  }
  try { await flushScheduledCancels(); } catch { /* owed still, the next pass */ }
}

// ---------------------------------------------------------------------------
// Editing scheduled posts (K 5d9bb760, owner 2026-12-01): text and time, until 2 minutes before they
// go out. Tap a row on the Scheduled screen (or swipe it right); a pencil marks the ones that can
// be, redrawn each minute. Save signs the new version on exactly the original's coins, its id one
// no earlier version had; the original is cancelled, then the new one scheduled.
// ---------------------------------------------------------------------------

/** Holds `id` busy for a whole edit. False when it's being submitted, cancelled or edited. */
function beginScheduledEdit(id) {
  if (scheduledInFlight.has(id) || scheduledEditing.has(id)) return false;
  scheduledEditing.add(id);
  const entry = scheduledPosts.find((e) => e.id === id);
  if (entry) scheduledEditHeld.set(id, [...(entry.spentOutpoints || [])]);
  return true;
}
function endScheduledEdit(id) {
  scheduledEditing.delete(id);
  scheduledEditHeld.delete(id);
  publishReserved();
}

/** The composer as Edit Scheduled Post: text and time, no poll or thread, the time can't be cleared,
 *  and closing discards the changes (K 5d9bb760 editingScheduled). */
function openScheduledEdit(id) {
  const entry = scheduledPosts.find((e) => e.id === id);
  if (!entry || !canEditScheduledEntry(entry, { editing: scheduledEditing })) return;
  openComposer();
  composerScheduledEdit = { id: entry.id, text: dropMentionEndings(entry.text), notBefore: entry.notBefore };
  composerInput.value = dropMentionEndings(entry.text || "");
  composerScheduleAt = entry.notBefore;
  composerInput.dispatchEvent(new Event("input", { bubbles: true }));
  renderComposerExtras();
  focusComposerAtEnd();
}

/** Saves a scheduled post's edit, under the account that keeps its Drafts. False when nothing was
 *  written: no text, or that account is no longer in this browser (K 5d9bb760 saveRescued). */
function saveRescuedScheduledDraft(text, address) {
  if (!String(text || "").trim() || !address) return false;
  const draft = { id: nowId(), text, threadSegments: [], quotedRemoteId: null, replyRemoteId: null, savedAt: Date.now() };
  if (address === (deps?.engine?.address || "")) {
    kapostDrafts = [draft, ...kapostDrafts];
    saveDrafts();
    return true;
  }
  try {
    // Removing an account clears everything under its prefix, its scheduled list included.
    if (localStorage.getItem(deps.accountScopedKey(SCHEDULED_KEY, address)) == null) return false;
    const key = deps.accountScopedKey(KAPOSTS_DRAFTS_KEY, address);
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    localStorage.setItem(key, JSON.stringify([draft, ...(Array.isArray(stored) ? stored : [])]));
    return true;
  } catch {
    return false;
  }
}

/** Saves an edited scheduled post (K 5d9bb760 saveScheduledEdit): a new version signed on the
 *  original's own coins (so the two can never both go out), the original cancelled, then the new one
 *  scheduled. If the original can't be cancelled it stays as it was; if the new one can't be
 *  scheduled after that, its text is kept as a draft of the account it belonged to.
 *
 *  Audit 2026-12-01 M5: the original is held busy for the whole edit (no submit, cancel, remove or
 *  second edit meanwhile); it's read afresh and the margin checked again right before the cancel,
 *  and NOT_FOUND for one the indexer held is "maybe sent". H1: the new version's id is one no
 *  earlier version had, and the list of them goes on. Everything is said in the Posts alert. */
async function saveScheduledEdit(edit, text, notBefore) {
  if (!edit || (text === edit.text && notBefore === edit.notBefore)) return;
  const id = edit.id;
  const owner = accountGuard(() => deps?.engine?.address);
  const say = (message) => deps.alertDialog?.({ title: "Posts", message, confirmLabel: "OK" });
  // Every refusal keeps the edited words in the owner's Drafts and says so (K 46bde0ad, audit
  // 2026-12-01-2 L12): the composer has closed, so they'd be gone otherwise.
  const refuse = (message) => {
    if (text === edit.text || !saveRescuedScheduledDraft(text, owner.account)) { say(message); return; }
    say(`${message} ${owner.still() ? KAPOSTS_SCHEDULED_EDIT_KEPT : KAPOSTS_SCHEDULED_EDIT_KEPT_ELSEWHERE}`);
  };
  if (!beginScheduledEdit(id)) { refuse(KAPOSTS_SCHEDULED_EDIT_BUSY); return; }
  renderScheduledPanelIfOpen();
  let cancelled = false;
  try {
    if (!owner.account) throw new Error("No active wallet");
    if (!postsFeatureOn()) throw new Error(KAPOSTS_POSTS_OFF);
    // The stored copy: it carries every earlier version's id.
    const current = scheduledPosts.find((e) => e.id === id);
    if (!current || current.status !== "scheduled") { refuse(KAPOSTS_SCHEDULED_EDIT_CHANGED); return; }
    // On the indexer's clock when it runs ahead of this computer's (K 46bde0ad, audit L15).
    if (current.notBefore - kaPostIndexerAwareNow() <= KAPOSTS_SCHEDULED_EDIT_MARGIN_MS) { refuse(KAPOSTS_SCHEDULED_EDIT_ABOUT_TO_GO); return; }
    const mentionedPubkeys = await mentionedPubkeysFor(text);
    if (!owner.still()) throw new Error(KAPOSTS_SCHEDULED_ACCOUNT_CHANGED);
    // Built (and its mass checked) before anything is cancelled.
    const built = await buildScheduledPost({
      engine: deps.engine, text, mentionedPubkeys, postsOn: postsFeatureOn,
      reusing: current.spentOutpoints || [], avoidingIds: scheduledEntryAllIds(current),
    });
    if (!owner.still()) throw new Error(KAPOSTS_SCHEDULED_ACCOUNT_CHANGED);
    const generation = scheduledGeneration;
    const outcome = await cancelScheduledEntryForEdit({
      id,
      readEntries: () => scheduledPosts,
      inFlight: scheduledInFlight,
      stillOurs: () => owner.still() && generation === scheduledGeneration,
      pendingCancels: () => pendingScheduledCancels(owner.account),
      cancelOnServer: (entry) => cancelScheduledOnServer({ engine: deps.engine, txId: entry.id }),
      hasGoneOut: (entry) => scheduledPostHasGoneOut({ engine: deps.engine, entry, address: owner.account }),
      markSubmitted: (entry) => {
        const row = scheduledPosts.find((e) => e.id === entry.id);
        if (!row || row.status !== "scheduled") return;
        row.status = "submitted";
        row.submittedAt = Date.now();
        saveScheduled();
      },
      remove: (entry) => removeScheduledEntry(entry.id, { owner: owner.account, generation }),
      rememberCancel: (txId) => savePendingScheduledCancels([...pendingScheduledCancels(owner.account), txId], owner.account),
      // a cancel whose answer was lost: carried on when the indexer lists it cancelled, else
      // remembered, and rescheduled if the indexer did cancel it after all (M5)
      isCancelledOnServer: (entry) => scheduledCancelledOnServer(entry.id, () => owner.still() && generation === scheduledGeneration),
      rememberLostCancel: (txId) => rememberLostScheduledCancel(txId, owner.account),
      forgetLostCancel: (txId) => forgetLostScheduledCancel(txId, owner.account),
      log: (line) => deps.appendEngineLog?.(line),
    });
    if (outcome.refused) { refuse(outcome.refused); return; }
    const previousIds = scheduledEditPreviousIds(outcome.cancelled);
    cancelled = true;
    if (!owner.still()) throw new Error(KAPOSTS_SCHEDULED_ACCOUNT_CHANGED);
    const added = await addScheduledEntry(built, text, notBefore, { owner, previousIds });
    if (!added) throw new Error(KAPOSTS_POSTS_OFF);
    if (!added.onServer && owner.still()) say(`Scheduled for ${scheduleWhenText(notBefore)} - sends from this browser`);
  } catch (error) {
    deps.appendEngineLog?.(`Editing a scheduled post failed: ${error?.message || error}`);
    if (cancelled && saveRescuedScheduledDraft(text, owner.account)) {
      // The original is gone and the new version isn't scheduled: the words are kept, under the
      // account the post belonged to.
      say(owner.still() ? KAPOSTS_SCHEDULED_EDIT_RESCUED : KAPOSTS_SCHEDULED_EDIT_RESCUED_ELSEWHERE);
    } else if (cancelled) {
      say(`${KAPOSTS_SCHEDULED_EDIT_FAILED}: ${userFacingError(error)}`);
    } else {
      // nothing was changed: the edited words go to Drafts (L12)
      refuse(`${KAPOSTS_SCHEDULED_EDIT_FAILED}: ${userFacingError(error)}`);
    }
  } finally {
    endScheduledEdit(id);
    renderAll();
  }
}

function renderScheduledPanelIfOpen() {
  if (activePanel?.type === "list" && activePanel.kind === "scheduled") renderPanel();
}

/** The Scheduled list is drawn again at each minute, so the pencil and the tap go at the edit
 *  cutoff (K 5d9bb760 TimelineView(.everyMinute), audit 2026-12-01 M5). */
function startScheduledMinuteRedraw() {
  if (startScheduledMinuteRedraw.started) return;
  startScheduledMinuteRedraw.started = true;
  const tick = () => {
    if (!document.hidden) renderScheduledPanelIfOpen();
    window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
  };
  window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
}

// Swipe a row right to edit it (K 5d9bb760 swipeActions(edge: .leading)): touch only, the full swipe
// runs it. The tap does the same with a mouse.
const SCHEDULED_EDIT_ACTIONS = { left: [], right: [{ id: "edit", title: "Edit", icon: "pencil", tint: "accent" }] };
const SCHEDULED_PENCIL_PATH = "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L6.832 19.82a4.5 4.5 0 0 1-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 0 1 1.13-1.897L16.863 4.487Zm0 0L19.5 7.125"; // pencil
let scheduledRowSwipes = null;
function attachScheduledRowSwipes() {
  if (scheduledRowSwipes || !panelBodyEl) return;
  scheduledRowSwipes = attachRowSwipes(panelBodyEl, {
    rowAttr: "data-kaposts-scheduled-swipe",
    enabled: () => activePanel?.type === "list" && activePanel.kind === "scheduled",
    actionsFor: (id) => (canEditScheduledEntry(scheduledPosts.find((e) => e.id === id), { editing: scheduledEditing }) ? SCHEDULED_EDIT_ACTIONS : null),
    iconFor: (key) => (key === "pencil" ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SCHEDULED_PENCIL_PATH}"/></svg>` : ""),
    onAction(id, actionId) { if (actionId === "edit") openScheduledEdit(id); },
  });
}

/** What the Scheduled screen does on appear and on pull-to-refresh (iOS scheduledSheet):
 *  send what is due from here first, then read the indexer's statuses. */
async function refreshScheduledPanel(panel) {
  try { await sendDueScheduled(); } catch { /* the next pass retries */ }
  await refreshScheduledFromServer();
  // Whatever that turned local goes out now (iOS ee5ec98 refreshFromServer).
  try { await sendDueScheduled(); } catch { /* the next pass retries */ }
  if (activePanel === panel) renderPanel();
}

function scheduledPanelHtml() {
  if (!scheduledPosts.length) {
    return panelEmptyHtml("clock", "No scheduled posts", "Write a post, tap Schedule in the composer and pick a time. It is signed now and goes out then.");
  }
  const fmt = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const now = Date.now();
  return scheduledPosts.map((entry) => {
    const when = fmt(entry.notBefore);
    // iOS scheduledIcon / scheduledLine: a status mark in the line's tint, the error on its own line.
    let meta;
    let icon;
    if (entry.status === "submitted") { meta = `Posted ${entry.submittedAt ? fmt(entry.submittedAt) : when}`; icon = "checkCircle"; }
    else if (entry.status === "failed") { meta = `Failed to post at ${when}`; icon = "alertCircle"; }
    else if (entry.status === "cancelled") { meta = "Cancelled"; icon = "xCircle"; }
    else {
      meta = scheduledWaitingLine(entry, when);
      icon = entry.onServer ? "clock" : "computer";
    }
    // K 5d9bb760: a pencil on the ones that can still be edited (tap or swipe right), a spinner on
    // one being saved - which can't be tapped, cancelled or removed meanwhile.
    const saving = scheduledEditing.has(entry.id);
    const editable = canEditScheduledEntry(entry, { editing: scheduledEditing, now });
    const id = deps.escapeHtml(entry.id);
    const mark = saving
      ? `<span class="kaposts-scheduled-saving" role="status" aria-label="Saving"></span>`
      : editable ? `<svg class="kaposts-scheduled-pencil" viewBox="0 0 24 24" aria-hidden="true"><path d="${SCHEDULED_PENCIL_PATH}"/></svg>` : "";
    const body = `
          <span class="kaposts-draft-preview">${deps.escapeHtml(dropMentionEndings(entry.text))}</span>
          <span class="kaposts-draft-meta kaposts-scheduled-line"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PANEL_ICONS[icon]}"/></svg>${deps.escapeHtml(meta)}${mark}</span>
          ${(entry.status === "failed" || entry.status === "cancelled") && entry.error ? `<span class="kaposts-scheduled-error">${deps.escapeHtml(entry.error)}</span>` : ""}`;
    const open = editable
      ? `<button class="kaposts-draft-open editable" type="button" data-kaposts-edit-scheduled="${id}" aria-label="Edit scheduled post">${body}</button>`
      : `<div class="kaposts-draft-open">${body}</div>`;
    return `
      <div class="kaposts-draft-row kaposts-scheduled-row ${entry.status}${saving ? " saving" : ""}" data-kaposts-scheduled-swipe="${id}">
        ${open}
        <button class="kaposts-draft-delete" type="button" data-kaposts-cancel-scheduled="${id}"${saving ? " disabled" : ""} aria-label="${entry.status === "scheduled" ? "Cancel scheduled post" : "Remove"}" title="${entry.status === "scheduled" ? "Cancel" : "Remove"}">&times;</button>
      </div>`;
  }).join("");
}

function draftsPanelHtml() {
  if (!kapostDrafts.length) {
    return `<div class="no-results-card"><strong>No drafts</strong>`
      + `<span>Close the composer with something written and you'll be offered a draft.</span></div>`;
  }
  return kapostDrafts.map((draft) => {
    const count = draftSegmentCount(draft);
    // When it was saved, spelled out ("2 hours, 23 minutes"), as iOS's Text(savedAt, style: .relative).
    const meta = [kapostsLongRelativeTime(draft.savedAt), count > 1 ? `${count} posts` : ""].filter(Boolean).join(" · ");
    return `
      <div class="kaposts-draft-row">
        <button class="kaposts-draft-open" type="button" data-kaposts-open-draft="${deps.escapeHtml(draft.id)}">
          <span class="kaposts-draft-preview">${deps.escapeHtml(draftPreview(draft))}</span>
          <span class="kaposts-draft-meta">${deps.escapeHtml(meta)}</span>
        </button>
        <button class="kaposts-draft-delete" type="button" data-kaposts-delete-draft="${deps.escapeHtml(draft.id)}" aria-label="Delete draft">&times;</button>
      </div>`;
  }).join("");
}

// ---------------------------------------------------------------------------
// Post translation (iOS PostTranslationService)
// ---------------------------------------------------------------------------

/// Per-post translation state, keyed the way iOS keys it: by post id when there is one, else by
/// the text itself so an unsent or local-only post still has somewhere to hold its result.
///
/// Values are { status, text, sourceName, reason } where status is one of "translating",
/// "translated", "failed" or "unavailable". "failed" is retryable - a dropped connection, a server
/// briefly away - and "unavailable" is terminal for this post and this reader: the pair is not
/// served, the post was too long, or it was already in their language. Saying which matters,
/// because one invites a second tap and the other makes it pointless.
const kapostTranslations = new Map();
const kapostShowingOriginal = new Set();
let kapostLanguages = null;
let kapostLanguagesUrl = "";

/// Terminal verdicts, keyed "<txid>:<target>" -> reason.
///
/// Persisted, because the alternative is what this fixes: the map above lives in memory, so every
/// reload forgot that the server had already answered "already in your language" and the offer
/// came back on a post that will never need translating. Only the short reason is stored - a
/// translated 25,000-character post has no business in localStorage.
const KAPOSTS_TRANSLATION_VERDICTS_KEY = "kachat-kaposts-translation-verdicts-v1";
const KAPOSTS_VERDICT_LIMIT = 500;
let kapostTerminalVerdicts = {};

function loadTranslationVerdicts() {
  try {
    const raw = JSON.parse(localStorage.getItem(deps.accountScopedKey(KAPOSTS_TRANSLATION_VERDICTS_KEY)) || "{}");
    // a timeout or rate limit older builds kept as final offers Translate again (audit 2026-11-29)
    kapostTerminalVerdicts = withoutRetryableVerdicts(raw && typeof raw === "object" ? raw : {});
  } catch { kapostTerminalVerdicts = {}; }
}

function saveTranslationVerdicts() {
  try {
    const entries = Object.entries(kapostTerminalVerdicts);
    // Oldest out first past the cap: this only ever grows otherwise, and a reader who scrolls for
    // months should not carry every verdict they have ever collected.
    if (entries.length > KAPOSTS_VERDICT_LIMIT) {
      kapostTerminalVerdicts = Object.fromEntries(entries.slice(entries.length - KAPOSTS_VERDICT_LIMIT));
    }
    localStorage.setItem(deps.accountScopedKey(KAPOSTS_TRANSLATION_VERDICTS_KEY), JSON.stringify(kapostTerminalVerdicts));
  } catch { /* a full quota costs the memo, not the translation */ }
}

/// The post's TRANSACTION id plus the reader's language, and the text's hash once it was edited
/// (audit 2026-11-29: the answer was about the text before the edit). A local session post has no
/// txid, so its verdict stays in memory - there is nothing stable to file it under.
function verdictKeyFor(post) {
  return translationVerdictKey(post, readerLanguage(), textHash);
}

function rememberTerminalVerdict(post, reason) {
  const key = verdictKeyFor(post);
  if (!key) return;
  kapostTerminalVerdicts[key] = String(reason || "Translation unavailable");
  saveTranslationVerdicts();
}

function rememberedVerdict(post) {
  const key = verdictKeyFor(post);
  return key ? kapostTerminalVerdicts[key] || null : null;
}

// --- Language detection -------------------------------------------------------------------
// Offering to translate a post that is already in the reader's language is the one failure worth
// engineering against: it is wrong on every render, for every reader, on most of the feed. iOS
// asks NLLanguageRecognizer offline before offering; the browser's equivalent is the built-in
// LanguageDetector, which only recent Chromium has - so this ASKS where it can, and lets the
// server settle it (once, now remembered) where it cannot.
// iOS PostTranslationService: four letters are needed to run the recognizer at all ("gm" and
// emoji-only posts drop out). Text in a dominant non-Latin script takes the recognizer's answer
// with no confidence floor - the script has settled the question. Latin-script text keeps a
// floor that scales with length: 0.55 from twelve letters up, 0.75 below (admits "bom dia",
// rejects "hola").
const KAPOSTS_MIN_DETECT_LETTERS = 4;
// The same floor for text in another script, where a character carries far more: "大家好" ("hello
// everyone") is three characters and showed no Translate link (K b2d6775c, owner 2026-11-28).
const KAPOSTS_MIN_DETECT_NONLATIN_LETTERS = 2;
/// Enough text to ask about its language: 2 letters in a non-Latin script, else 4 letters (and the
/// 8 characters a Latin text has always needed, so "gm gm" stays out).
export function hasEnoughTextToDetect(text) {
  const stripped = strippedForDetection(text);
  const letters = detectableLetterCount(stripped);
  if (!dominantScriptIsLatin(stripped)) return letters >= KAPOSTS_MIN_DETECT_NONLATIN_LETTERS;
  return letters >= KAPOSTS_MIN_DETECT_LETTERS && String(text || "").trim().length >= 8;
}
const KAPOSTS_LATIN_LONG_LETTERS = 12;
const KAPOSTS_MIN_DETECT_CONFIDENCE = 0.55;
const KAPOSTS_SHORT_LATIN_CONFIDENCE = 0.75;
function dominantScriptIsLatin(text) {
  const letters = String(text || "").match(/\p{L}/gu) || [];
  if (!letters.length) return true;
  const latin = letters.filter((ch) => /\p{Script=Latin}/u.test(ch)).length;
  return latin * 2 >= letters.length;
}
function detectConfidenceFloor(text) {
  if (!dominantScriptIsLatin(text)) return 0;
  return detectableLetterCount(text) >= KAPOSTS_LATIN_LONG_LETTERS ? KAPOSTS_MIN_DETECT_CONFIDENCE : KAPOSTS_SHORT_LATIN_CONFIDENCE;
}
// K 09c9e601 (audit 2026-11-28 L10): two or three letters of non-Latin text need a fairly sure
// answer, its language's variants counted together ("大家好" is zh-Hant 0.46 + zh-Hans 0.45).
const KAPOSTS_SHORT_NONLATIN_CONFIDENCE = 0.5;
/// The detector's answer for this text, or "" - the floor above, plus L10's short non-Latin one.
export function pickDetectedLanguage(text, results) {
  const rows = (Array.isArray(results) ? results : []).filter((row) => row?.detectedLanguage && row.detectedLanguage !== "und");
  const best = rows[0];
  if (!best || !(Number(best.confidence) >= detectConfidenceFloor(text))) return "";
  const base = (code) => String(code).split("-")[0].toLowerCase();
  const code = base(best.detectedLanguage);
  if (!dominantScriptIsLatin(text) && detectableLetterCount(text) < KAPOSTS_MIN_DETECT_LETTERS) {
    const total = rows.filter((row) => base(row.detectedLanguage) === code).reduce((sum, row) => sum + (Number(row.confidence) || 0), 0);
    if (total < KAPOSTS_SHORT_NONLATIN_CONFIDENCE) return "";
  }
  return code;
}
/// Hangul letters on their own ("ㅋㅋ", "ㅠㅠ") are laughter and crying, not Korean to translate (L10).
export function isHangulJamoOnly(text) {
  const letters = String(text || "").match(/\p{L}/gu) || [];
  return letters.length > 0 && letters.every((ch) => /[ᄀ-ᇿ㄰-㆏]/u.test(ch));
}
/// Under four letters, every one a Han character (no kana): a few Kanji read as Chinese, but a
/// Japanese reader reads them as they are (L10).
export function isShortHanOnly(text) {
  const letters = strippedForDetection(text).match(/\p{L}/gu) || [];
  return letters.length > 0 && letters.length < KAPOSTS_MIN_DETECT_LETTERS && letters.every((ch) => /\p{Script=Han}/u.test(ch));
}
const KAPOSTS_DETECT_CACHE_LIMIT = 400;     // iOS detectionCache.countLimit
/// stripped text -> language code, or "" for "could not tell". Keyed by content, like iOS.
const kapostDetected = new Map();
const kapostDetecting = new Set();
let kapostDetectorPromise = null;
let kapostDetectRepaintTimer = null;

/// URLs and @mentions go first: a post that is mostly a link otherwise identifies as whatever
/// language the URL's letters resemble (iOS strippedForDetection).
function strippedForDetection(text) {
  return String(text || "").replace(/https?:\/\/\S+/g, " ").replace(/@[A-Za-z0-9._-]+/g, " ");
}
/// The detection cache's key: the trimmed text, stripped (audit 2026-11-29). canOfferTranslation
/// looks up the trimmed text, and a post ending in a space or newline was filed untrimmed, so it
/// never offered Translate.
function detectionKeyFor(text) {
  return strippedForDetection(String(text || "").trim());
}

function detectableLetterCount(text) {
  const matched = String(text || "").match(/\p{L}/gu);
  return matched ? matched.length : 0;
}

/// The browser's detector, or null where there isn't one. Created once and shared.
function ensureLanguageDetector() {
  if (kapostDetectorPromise) return kapostDetectorPromise;
  const Detector = typeof window !== "undefined" ? window.LanguageDetector : null;
  if (!Detector || typeof Detector.create !== "function") {
    kapostDetectorPromise = Promise.resolve(null);
    return kapostDetectorPromise;
  }
  kapostDetectorPromise = (async () => {
    try {
      if (typeof Detector.availability === "function") {
        const availability = await Detector.availability();
        if (availability === "downloadable" || availability === "downloading") {
          // iOS has its detector built in, and without one Translate is never offered (iOS
          // canOffer), so the browser's small detection model is fetched - which Chrome allows
          // only from a user gesture: the next click or key press starts it. Until it is ready
          // the texts read as "could not tell"; then they are detected again.
          fetchLanguageDetectorOnNextGesture(Detector);
          return null;
        }
        if (availability !== "available") return null;
      }
      return await Detector.create();
    } catch { return null; }
  })();
  return kapostDetectorPromise;
}

let kapostDetectorFetchArmed = false;
function fetchLanguageDetectorOnNextGesture(Detector) {
  if (kapostDetectorFetchArmed || typeof window === "undefined") return;
  kapostDetectorFetchArmed = true;
  const start = () => {
    window.removeEventListener("pointerdown", start, true);
    window.removeEventListener("keydown", start, true);
    Detector.create().then((detector) => {
      kapostDetectorPromise = Promise.resolve(detector);
      // Forget the "could not tell" verdicts made without it, so every text is looked at again.
      for (const [text, code] of [...kapostDetected]) if (!code) kapostDetected.delete(text);
      scheduleDetectionRepaint();
    }).catch(() => { kapostDetectorFetchArmed = false; });
  };
  window.addEventListener("pointerdown", start, true);
  window.addEventListener("keydown", start, true);
}

/// Other screens that draw translations (public chat rooms) repaint through here.
const translationListeners = new Set();
export function onTranslationChange(listener) {
  translationListeners.add(listener);
  return () => translationListeners.delete(listener);
}
function notifyTranslationListeners() {
  for (const listener of translationListeners) { try { listener(); } catch { /* a listener's fault */ } }
}
/// One repaint per burst. Detection resolves per post, and a feed of fifty would otherwise
/// re-render fifty times.
function scheduleDetectionRepaint() {
  if (kapostDetectRepaintTimer) return;
  kapostDetectRepaintTimer = setTimeout(() => {
    kapostDetectRepaintTimer = null;
    renderAll();
    notifyTranslationListeners();
  }, 60);
}

/// Fills the detection cache for a post, then schedules the repaint that reveals or withholds its
/// Translate link. Rendering is synchronous and detection is not, hence cache-first.
function detectLanguageSoon(post) {
  const stripped = detectionKeyFor(post?.text);
  if (kapostDetected.has(stripped) || kapostDetecting.has(stripped)) return;
  // Too little text, or Hangul jamo alone (L10): "could not tell", which offers nothing - so no
  // repaint either (M10).
  if (!hasEnoughTextToDetect(stripped) || isHangulJamoOnly(stripped)) {
    kapostDetected.set(stripped, "");
    return;
  }
  kapostDetecting.add(stripped);
  ensureLanguageDetector().then(async (detector) => {
    let code = "";
    // No detector in this browser (Safari, Chrome on Android): a script / common-word guess, so a
    // phone is offered Translate too. The service's answer corrects a wrong guess (see translatePost).
    if (!detector) code = guessLanguage(stripped, readerLanguage());
    if (detector) {
      try {
        code = pickDetectedLanguage(stripped, await detector.detect(stripped));
      } catch { code = ""; }
    }
    // Oldest out, not everything: clearing the whole cache made the next render re-detect every
    // post on screen, whose results refilled it past the limit and cleared it again - a repaint
    // loop on a long feed.
    while (kapostDetected.size >= KAPOSTS_DETECT_CACHE_LIMIT * 4) kapostDetected.delete(kapostDetected.keys().next().value);
    kapostDetected.set(stripped, code);
    kapostDetecting.delete(stripped);
    // Only a text that now offers Translate repaints (K 09c9e601, audit M10: every detection
    // redrew the feed and the open room, though a text with no offer looks the same either way).
    if (detectionOffers(stripped, code)) scheduleDetectionRepaint();
  }).catch(() => {
    kapostDetecting.delete(stripped);
  });
}

function translationServiceUrl() {
  // Settings > Advanced > Connection Settings > Translation Service (iOS): its own endpoint, defaulting to the
  // KaPost indexer's box.
  return String(getEndpoint("translationService") || getEndpoint("kapostIndexer") || "").replace(/\/+$/, "");
}

// The browser's language changing drops the translations on screen, else a post read before stayed in the old one (K audit 2026-12-20).
let translationsLanguage = null;
globalThis.window?.addEventListener?.("languagechange", () => {
  const language = readerLanguage();
  if (language === translationsLanguage) return;
  translationsLanguage = language;
  if (!kapostTranslations.size && !kapostShowingOriginal.size) return;
  kapostTranslations.clear();
  kapostShowingOriginal.clear();
  notifyTranslationListeners();
});
/// The reader's language, as a bare code: "pt-BR" is a Portuguese reader.
function readerLanguage() {
  const raw = String(navigator.language || "en");
  return raw.split("-")[0].toLowerCase();
}

/** A translation belongs to the text it translated: an edited post's key carries a hash of its
 *  current text, so an edit makes a fresh translation (KaPost 369794e), not the old one's. */
function translationKeyFor(post) {
  const base = post?.id || `text:${String(post?.text || "").slice(0, 120)}`;
  return post?.editedAt ? `${base}#${textHash(String(post.text || ""))}` : base;
}
function textHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

/// What the service can actually translate. Cached per service URL, and a failure to answer is not
/// treated as "nothing is supported" - the link is offered anyway and the real request decides,
/// which is what iOS does. A deployment that has not built this endpoint yet should not silently
/// remove the feature.
// Translation sends no cookies, cache or referrer (K 428a797b, audit #24: its own session), so a
// translation can't be tied to the reader by anything but the text itself, even when the
// translator sits on the KaPost indexer's host.
const TRANSLATE_FETCH = Object.freeze({ credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });

async function ensureTranslationLanguages() {
  const base = translationServiceUrl();
  if (!base) return null;
  if (kapostLanguages && kapostLanguagesUrl === base) return kapostLanguages;
  try {
    const response = await fetch(`${base}/translate/languages`, { headers: { Accept: "application/json" }, ...TRANSLATE_FETCH });
    if (!response.ok) return null;
    const json = await response.json();
    kapostLanguages = {
      source: new Set((json?.source || []).map(String)),
      target: new Set((json?.target || []).map(String)),
    };
    kapostLanguagesUrl = base;
    return kapostLanguages;
  } catch {
    return null;
  }
}

/// Is this post worth offering to translate?
///
/// iOS asks a real language detector first and only offers when the detected language differs from
/// the reader's. A browser has no such detector it can rely on, so this deliberately asks less and
/// lets the SERVER decide: anything with enough text to detect gets the offer, and a post that
/// comes back already in the reader's language is marked unavailable so the offer disappears and
/// does not come back. One wasted request, once, per post that did not need translating - against
/// guessing with a character-frequency heuristic and being wrong about somebody's language.
function canOfferTranslation(post) {
  if (!translationServiceUrl()) return false;
  const text = String(post?.text || "").trim();
  if (!hasEnoughTextToDetect(text)) return false;
  const state = kapostTranslations.get(translationKeyFor(post));
  if (state?.status === "unavailable") return false;
  // A verdict this reader already collected, from any earlier session: the post was already in
  // their language, or the pair is not served. Settled questions stay settled.
  if (rememberedVerdict(post)) return false;
  // Withheld while detection is pending rather than shown-then-retracted: a link that appears and
  // vanishes is the same wrong affordance, just briefly.
  const detected = kapostDetected.get(detectionKeyFor(text));
  if (detected === undefined) {
    detectLanguageSoon(post);
    return false;
  }
  return detectionOffers(text, detected);
}

/// detectedLanguageIsOfferable, less a few Kanji for a Japanese reader (L10): they read as
/// Chinese, but a Japanese reader reads them as they are.
function detectionOffers(text, detected) {
  if (detected === "zh" && readerLanguage() === "ja" && isShortHanOnly(text)) return false;
  return detectedLanguageIsOfferable(detected);
}

/// iOS PostTranslationService.canOffer: only a text CONFIDENTLY in another language than the
/// reader's - "could not tell" (no detector in this browser, too few letters, low confidence)
/// offers nothing - and, once the service's language list is known, only a pair it serves.
function detectedLanguageIsOfferable(detected) {
  const target = readerLanguage();
  if (!detected || detected === target) return false;
  // "Not the reader's language, not sure which": offered, and the service decides.
  if (detected === OTHER_LANGUAGE) return true;
  const languages = kapostLanguages;
  if (!languages || kapostLanguagesUrl !== translationServiceUrl()) return true;
  return languages.source.has(detected) && languages.target.has(target);
}

async function translatePost(post) {
  const key = translationKeyFor(post);
  const existing = kapostTranslations.get(key);
  if (existing?.status === "translating") return;
  const base = translationServiceUrl();
  if (!base) return;

  kapostTranslations.set(key, { status: "translating" });
  kapostShowingOriginal.delete(key);
  renderAll();

  await ensureTranslationLanguages();
  const target = readerLanguage();

  try {
    // The service's id is the post's TRANSACTION id (64 hex), which is what it caches by. post.id
    // is the local render id - "remote-<txid>" for a fetched post - so sending it got every
    // translation refused with "Invalid post id. Must be 64 hex characters." A local session post
    // has no txid yet; sending no id at all is how iOS handles that, and the post is still
    // translated, just not cached for the next reader.
    // An edited post is sent without its id (KaPost 369794e): the service caches by id, and would
    // answer with the translation of the text before the edit.
    const txId = !post.editedAt && /^[0-9a-f]{64}$/i.test(String(post.remoteId || "")) ? String(post.remoteId) : null;
    const body = { target, posts: [txId ? { id: txId, text: post.text } : { text: post.text }] };
    const response = await fetch(`${base}/translate`, {
      ...TRANSLATE_FETCH,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      // Generous, because the FIRST request for a language pair can make the server load that
      // pair's model. Everyone after is answered from its cache; only the reader who asked first
      // ever waits, and a short timeout turned that one reader's wait into an error.
      signal: AbortSignal.timeout ? AbortSignal.timeout(45_000) : undefined,
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try { message = (await response.json())?.error || message; } catch {}
      // 4xx is the server saying this will never work; 408, 429, 5xx and the rest are worth
      // another tap (audit 2026-11-29: a timeout or rate limit was kept as final, forever).
      const terminal = translationHttpStatusIsFinal(response.status);
      kapostTranslations.set(key, terminal ? { status: "unavailable", reason: message } : { status: "failed" });
      if (terminal) rememberTerminalVerdict(post, message);
      renderAll();
      return;
    }
    const entry = (await response.json())?.translations?.[0];
    if (!entry || entry.error) {
      const reason = entry?.error || "Translation unavailable";
      kapostTranslations.set(key, { status: "unavailable", reason });
      rememberTerminalVerdict(post, reason);
    } else if (entry.untranslated || !entry.text || entry.source === target) {
      // Already in the reader's language. Terminal: no amount of tapping changes it, and the
      // offer should stop appearing on this post - in this session and every later one.
      kapostTranslations.set(key, { status: "unavailable", reason: "Already in your language" });
      rememberTerminalVerdict(post, "Already in your language");
      // The server just said what the post's language is; believe it, so every other copy of this
      // text on screen stops offering too.
      if (entry.source) kapostDetected.set(detectionKeyFor(post.text), String(entry.source).split("-")[0].toLowerCase());
    } else if (sameWords(entry.text, post.text)) {
      kapostTranslations.set(key, { status: "unavailable", reason: "Translation unavailable" });
    } else {
      kapostTranslations.set(key, {
        status: "translated",
        text: String(entry.text),
        sourceName: languageDisplayName(entry.source),
      });
    }
  } catch {
    kapostTranslations.set(key, { status: "failed" });
  }
  renderAll();
}

// --- Text translation for other screens (iOS 03e5128: public chat messages) --------------------
// The same service, detection and state maps, addressed by a caller-chosen key and bare text:
// no id is sent, so the server translates without caching (TRANSLATION_SERVICE.md). Only ever
// for text that is public already - 1:1 and group messages are encrypted and never leave the device.

/** Worth offering: enough text, confidently detected in another language than the reader's, and a
 *  pair the service serves (iOS canOffer - nothing when the language could not be told). */
export function canOfferTextTranslation(key, text) {
  if (!translationServiceUrl()) return false;
  const clean = String(text || "").trim();
  if (!hasEnoughTextToDetect(clean)) return false;
  const state = kapostTranslations.get(key);
  if (state?.status === "unavailable") return false;
  const detected = kapostDetected.get(detectionKeyFor(clean));
  if (detected === undefined) { detectLanguageSoon({ text: clean }); return false; }
  return detectionOffers(clean, detected);
}
export function textTranslationState(key) {
  const state = kapostTranslations.get(key) || null;
  return state ? { ...state, showingOriginal: kapostShowingOriginal.has(key) } : null;
}
/** The text to draw: the translation, unless the reader asked for the original. */
export function translatedTextFor(key, original) {
  const state = kapostTranslations.get(key);
  if (state?.status !== "translated" || kapostShowingOriginal.has(key)) return original;
  return state.text;
}
export function showOriginalText(key) { kapostShowingOriginal.add(key); notifyTranslationListeners(); }
export function showTranslatedText(key) { kapostShowingOriginal.delete(key); notifyTranslationListeners(); }
/** The reader's own language by name ("English"), for "Translate into English". */
export function readerLanguageName() {
  return languageDisplayName(readerLanguage());
}
export async function translateText(key, text) {
  const existing = kapostTranslations.get(key);
  if (existing?.status === "translating") return;
  const base = translationServiceUrl();
  if (!base) return;
  kapostTranslations.set(key, { status: "translating" });
  kapostShowingOriginal.delete(key);
  notifyTranslationListeners();
  await ensureTranslationLanguages();
  const target = readerLanguage();
  try {
    const response = await fetch(`${base}/translate`, {
      ...TRANSLATE_FETCH,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ target, posts: [{ text: String(text || "") }] }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(45_000) : undefined,
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try { message = (await response.json())?.error || message; } catch {}
      const terminal = translationHttpStatusIsFinal(response.status);
      kapostTranslations.set(key, terminal ? { status: "unavailable", reason: message } : { status: "failed" });
    } else {
      const entry = (await response.json())?.translations?.[0];
      if (!entry || entry.error) {
        kapostTranslations.set(key, { status: "unavailable", reason: entry?.error || "Translation unavailable" });
      } else if (entry.untranslated || !entry.text || entry.source === target) {
        kapostTranslations.set(key, { status: "unavailable", reason: "Already in your language" });
        if (entry.source) kapostDetected.set(detectionKeyFor(text), String(entry.source).split("-")[0].toLowerCase());
      } else if (sameWords(entry.text, text)) {
        kapostTranslations.set(key, { status: "unavailable", reason: "Translation unavailable" });
      } else {
        kapostTranslations.set(key, { status: "translated", text: String(entry.text), sourceName: languageDisplayName(entry.source) });
      }
    }
  } catch {
    kapostTranslations.set(key, { status: "failed" });
  }
  notifyTranslationListeners();
}

/// "ru" -> "Russian", in the reader's own language, falling back to the code itself.
function languageDisplayName(code) {
  const raw = String(code || "").trim();
  if (!raw) return "another language";
  try {
    const names = new Intl.DisplayNames([navigator.language || "en"], { type: "language" });
    return names.of(raw) || raw;
  } catch {
    return raw;
  }
}

/// The line under a post's text: an offer, a progress note, or where the text came from.
function translateAffordanceHtml(post) {
  const key = translationKeyFor(post);
  const state = kapostTranslations.get(key);
  const id = deps.escapeHtml(String(post.id || ""));
  const link = (label) => `<button class="kaposts-translate-link" type="button" data-kaposts-translate="${id}">${deps.escapeHtml(label)}</button>`;

  if (!state) return canOfferTranslation(post) ? link("Translate post") : "";
  if (state.status === "translating") return `<span class="kaposts-translate-note with-spinner"><span class="kaposts-spinner" aria-hidden="true"></span>Translating...</span>`;
  if (state.status === "failed") return link("Translation unavailable - try again");
  if (state.status === "unavailable") return `<span class="kaposts-translate-note">${deps.escapeHtml(state.reason || "Translation unavailable")}</span>`;
  if (kapostShowingOriginal.has(key)) {
    return `<button class="kaposts-translate-link" type="button" data-kaposts-show-translation="${id}">Show translation</button>`;
  }
  return `<span class="kaposts-translate-note">Translated from ${deps.escapeHtml(state.sourceName || "another language")}`
    + ` - <button class="kaposts-translate-link" type="button" data-kaposts-show-original="${id}">Show original</button></span>`;
}

/// The text a post should render with: its translation, unless the reader asked for the original.
// (A folded cell lays out only kapostsFoldedPrefix of it - eight lines never need more than
// ~1 200 characters, and laying out a 25 000-character post to clip it was the feed's lag, iOS
// a3a7524. Unfolding shows it all.)
function postDisplayText(post) {
  const key = translationKeyFor(post);
  const state = kapostTranslations.get(key);
  if (state?.status !== "translated" || kapostShowingOriginal.has(key)) return post.text;
  return state.text;
}

// The outage's block stream reads blocks only while Posts is on screen and the connection isn't
// metered (K 01f71184, release audit B1): it used to stream on every tab, on cellular too. The
// browser says "metered" through navigator.connection (Save Data, or a cellular link) where it can.
let postsTabShown = false;
function setPostsTabOnScreen(shown) {
  postsTabShown = Boolean(shown);
  kapostLiveFeed.setOnScreen(postsTabShown && !document.hidden);
}
export function kapostsPathIsExpensive(connection = globalThis.navigator?.connection) {
  return Boolean(connection && (connection.saveData === true || connection.type === "cellular"));
}
function wireLiveFeedGates() {
  kapostLiveFeed.setExpensivePath(kapostsPathIsExpensive());
  document.addEventListener("visibilitychange", () => kapostLiveFeed.setOnScreen(postsTabShown && !document.hidden));
  try {
    navigator.connection?.addEventListener?.("change", () => kapostLiveFeed.setExpensivePath(kapostsPathIsExpensive()));
  } catch { /* no Network Information API */ }
}

/// Stops the new-posts check when the tab is left, mirroring how iOS tears its check down with the
/// view. Exported so the tab switch can call it the way it already calls stopBroadcastPolling.
export function stopKaPostsPolling() {
  feedRefreshWanted = false;
  stopNewPostsCheck();
  // Leaving KaPosts (a notification tap, a link, another tab) takes the drawer with it, so it
  // never stays over the next screen. Not when Posts wasn't on screen: the window crossing to a phone's width picks
  // the same tab again, and a question there stays up.
  if (postsTabShown) closeActionMenu();
  setPostsTabOnScreen(false);
}

/** No KaPost indexer on this network (testnet has none yet, iOS 0bda85e): say so, rather than
 *  run feed work and polling against nothing - or against the mainnet indexer, which would serve
 *  mainnet posts under testnet addresses. */
function kapostsUnavailableHere() { return !String(getEndpoint("kapostIndexer") || "").trim(); }
function renderKaPostsUnavailable() {
  if (statusEl) statusEl.hidden = true;
  if (!feedEl) return;
  feedEl.innerHTML = `
    <div class="no-results-card kaposts-empty">
      ${/* iOS KaPostsUnavailableView's "text.bubble" */ ""}
      <svg class="kaposts-empty-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 0 1 .865-.501 48.172 48.172 0 0 0 3.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"/></svg>
      <strong>Posts isn't available on Testnet yet</strong>
      <span>There is no Posts indexer for testnet. Turn off Testnet in Settings > Advanced to read and post on mainnet.</span>
    </div>`;
}

// Posts asked for before it can load (owner, 2026-11-30: opening the app straight onto Posts
// showed "No posts yet" until refreshed a few times): before initKaPosts has run (startup awaits
// storage and the engine first), or before the account's key is unlocked (the feed is read as
// this account, and failed with "Generate or import a private key first."). The feed shows its
// loading state meanwhile and loads the moment it can, unless the tab was left first.
let feedRefreshWanted = false;
let feedKeyWaitTimer = 0;
const FEED_KEY_WAIT_MS = 400;
const FEED_KEY_WAIT_LIMIT_MS = 120_000;
function accountKeyReady() {
  return Boolean(deps?.engine?.address && deps.engine.privateKeyHex);
}
function waitForAccountKeyThenLoad() {
  if (feedKeyWaitTimer) return;
  const startedAt = Date.now();
  feedLoading = true;
  if (feedPager) feedPager.loading = true;
  try { renderStatus(); renderFeed(); } catch { /* not drawn yet */ }
  feedKeyWaitTimer = window.setInterval(() => {
    const ready = accountKeyReady();
    if (feedRefreshWanted && !ready && Date.now() - startedAt < FEED_KEY_WAIT_LIMIT_MS) return;
    window.clearInterval(feedKeyWaitTimer);
    feedKeyWaitTimer = 0;
    feedLoading = false;
    if (!feedRefreshWanted) return; // the tab was left meanwhile
    feedRefreshWanted = false;
    // the key came: open the tab as usual; two minutes and still none: load, to show the error
    if (ready) refreshKaPostsFeed(); else loadFeed();
  }, FEED_KEY_WAIT_MS);
}
export function refreshKaPostsFeed() {
  if (!deps) { feedRefreshWanted = true; return; }
  syncComposeButton(); // the account before this one may have had no Posts (wallet only)
  if (!kapostsUnavailableHere() && !accountKeyReady()) {
    feedRefreshWanted = true;
    waitForAccountKeyThenLoad();
    return;
  }
  feedRefreshWanted = false;
  if (kapostsUnavailableHere()) { stopNewPostsCheck(); renderKaPostsUnavailable(); return; }
  // Opening the tab is what arms the check, and it only runs while the tab is the one on screen -
  // nothing polls a feed nobody is looking at.
  startNewPostsCheck();
  setPostsTabOnScreen(true);
  // .kachat answers that landed while the tab was away (the feed itself repaints below).
  if (posterRepaintPending && (activePanel || currentThreadPost())) repaintPosterIdentities();
  posterRepaintPending = false;
  // Coming back to the tab keeps the pages already scrolled in and the reader's place: page one
  // is re-pulled only when nothing is loaded or it is over 5 minutes old, otherwise just the
  // newer posts are looked for (iOS c18fb77).
  if (remotePosts.length > 0 && Date.now() - lastFeedLoadAt < FEED_STALE_AFTER_MS) {
    const keepTop = contentScrollTop;
    renderFeed();
    const scroller = kapostsScrollEl();
    if (scroller && keepTop && scroller.scrollTop !== keepTop) scroller.scrollTop = keepTop;
    checkForNewPosts();
    return;
  }
  loadFeed();
}

export function resetKaPostsForAccount() {
  // Held actions and thread chains first, before anything else can yield: their countdowns and
  // segments would otherwise go out signed with the NEW account's key. Clearing the remainder
  // ledger is what stops a chain mid-way (continueThread checks it before every segment), and a
  // failed thread of the old account has no card left to Retry from.
  dropAllUndoables();
  threadRemainders.clear();
  followTapsThisSession.clear(); // the old account's taps aren't this one's
  resetKaPostPosters(); // the @ suggests what this account has read
  closeActionMenu();
  syncUnseenBadge();
  loadPrefs();
  loadDrafts();
  loadScheduled();
  editingDraftId = null;
  localPosts = [];
  remotePosts = [];
  stashedFeeds.clear();
  openedPosts.clear();
  repostOrigins.clear();
  repostOriginals.clear();
  repostStandIns.clear();
  repostOriginalsFetching.clear();
  pendingNewPosts = [];
  pendingNewPostsHaveGap = false;
  // Another account's translations are not this one's, and the state is keyed by post id.
  kapostTranslations.clear();
  kapostShowingOriginal.clear();
  // Verdicts are stored per account, so the new one reads its own. Detection is keyed by text,
  // not by account, but the feed is about to be replaced anyway.
  loadTranslationVerdicts();
  kapostDetected.clear();
  kapostDetecting.clear();
  myContentPosts = [];
  threadStack = [];
  unsentReplies.clear();
  replyBoxPostId = null;
  if (replyInput) replyInput.value = "";
  leftFeed = { top: 0, thread: [] };
  activePanel = null;
  // The kept profile and Notifications pages were the old account's.
  keptProfilePanel = null;
  keptNotificationsPanel = null;
  panelOverThread = false;
  pendingThreadScrollRemoteId = null;
  threadHighlightRemoteId = null;
  // The one-shot on-chain follow sync is a module latch: without clearing it the SECOND
  // account of a session never rebuilt its local follow set and sat at "following 0" until
  // the app was reloaded.
  followingChainSynced = false;
  // Account change: every cursor, every in-flight page and every observer belongs to the old
  // wallet's lists.
  feedGeneration += 1;
  threadGeneration += 1;
  panelGeneration += 1;
  feedPager = makePager();
  threadPagers.clear();
  // Chains and the thread-root probe cache hold the previous wallet's posts, and both are
  // searched by findPost now — they must not survive the switch.
  threadChains.clear();
  threadRootProbe.clear();
  threadRootNoUntil.clear();
  // The reply order and "Replying to" authors were the previous wallet's reading (K 961fc05a), and
  // the next account's notifications are asked at the next tick, not after the last one's wait.
  replyOrderMemo.clear();
  replyParentAuthors.clear();
  replyParentMisses.clear();
  kaPostsNotifLastPollAt = 0;
  renderedFeedIds = new Set();
  lastFeedLoadAt = 0;
  // Nothing loaded belongs to the new identity (iOS loadGates.reset, loadedFeedSource = nil).
  loadedFeedSource = null;
  popularSweptAt = 0;
  ownContentLoadedAt = 0;
  fetchedAncestors.clear();
  clearAllPagerSentinels();
  inlinePagerKeys.clear();
  renderAll();
  renderPanel();
}

// --- @mention autocomplete --------------------------------------------------
// Typing "@" in a composer suggests, in order, the people you follow, people whose posts you've
// seen lately, then your contacts - only those with a .kachat username, never you - plus a name
// looked up as you type (K 157790b0 KaPostMentionSources). The list follows the names registry,
// so people show as their usernames arrive. Picking one writes "@name.kachat ".
// The suggestions follow the caret, not the end of the text (K 9e6d97bf, owner 2026-11-30), so
// editing a post or typing mid-post offers names; a pick replaces the whole token at the caret.
function attachMentionAutocomplete(textarea) {
  if (!MENTIONS_ENABLED || !textarea) return;
  attachMentionSuggestions(textarea, {
    className: "mention-suggest",
    followCaret: true,
    source: (query, lookedUp) => kaPostMentionCandidates({
      query,
      me: deps.engine?.address || "",
      following: prefs.following || [],
      recentPosters: recentKaPostPosters(),
      contacts: deps.getMentionContactAddresses?.() || [],
      labelOf: (address) => kachatCachedIdentity(address)?.label || null,
      lookedUp,
    }),
    // anyone with a username, not only people seen here
    lookup: async (typed) => {
      const results = (await deps.engine.resolveNameEverywhere?.(typed)) || [];
      const found = primaryName(results);
      return found?.name && found.address ? { address: found.address, name: found.name } : null;
    },
    subscribe: (fn) => { try { onKachatIdentityChange(fn); } catch { /* names not started */ } },
    avatarHtml: deps.mentionAvatarHtml || null,
    displayName: kachatNameDisplay,
    escapeHtml: deps.escapeHtml,
  });
}

/** The three feeds, in the title's menu order (K FeedTab.allCases): person.2, newspaper, flame. */
const FEED_CHOICES = [
  { id: "following", title: "Following", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M2.5 19.5c.6-3.9 3-6.3 6.5-6.3s5.9 2.4 6.5 6.3"/><path d="M16.3 6.2a3.2 3.2 0 1 1 1.9 5.8"/><path d="M15.8 13.3c2.9.4 4.7 2.3 5.2 5.4"/></svg>' },
  { id: "feed", title: "Feed", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h12.5v12A1.5 1.5 0 0 0 18 19H5.5A1.5 1.5 0 0 1 4 17.5z"/><path d="M16.5 9H20v8.5a1.5 1.5 0 0 1-3 0"/><path d="M7 9h6.5M7 12h6.5M7 15h4"/></svg>' },
  { id: "popular", title: "Popular", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c.6 3.2 5.5 5.2 5.5 10.2A5.6 5.6 0 0 1 12 19a5.6 5.6 0 0 1-5.5-5.8c0-2 1-3.4 2.2-4.4.1 1.6.9 2.4 1.8 2.6C9.900 8.300 10.600 5.200 12 3Z"/></svg>' },
];
// The title is the way to the other feeds (K db9dc228 feedPickerTitle, owner 2026-12-02; a cycle button
// before): click it and pick; the tab beside it says which one you're in.
registerTitlePicker("kaposts-feed", { title: "Posts", options: FEED_CHOICES, value: () => activeFeedTab, onPick: (id) => selectFeedTab(id) });
function paintFeedTitle() { paintTitlePickers("kaposts-feed"); }

/** Following, Feed or Popular on screen, from the title's menu: the posts fade to the next feed. */
function selectFeedTab(tab) {
  // Re-selecting the tab on screen changes nothing (iOS onChange(of: selectedFeed)).
  if (!tab || tab === activeFeedTab || !FEED_CHOICES.some((feed) => feed.id === tab)) return;
  activeFeedTab = tab;
  paintFeedTitle();
  restartFade(feedEl);
  // Feed <-> Popular share the global feed: keep every page already scrolled in (Popular is a
  // re-sort of the same set) and only deepen Popular's window. Only a real source change - to
  // or from Following - swaps the source, back to what it had when left (K 01f71184).
  const source = feedSourceFor(tab);
  if (source === loadedFeedSource && remotePosts.length > 0) {
    renderFeed({ resetScroll: true });
    if (tab === "popular" || tab === "feed") deepenPopularRanking();
    return;
  }
  const deepen = () => { if (activeFeedTab === "popular" || activeFeedTab === "feed") deepenPopularRanking(); };
  const restored = switchFeedSource(source);
  if (restored) {
    // Back to a source left a moment ago: its posts and place as they were, and only the newer
    // posts are looked for. First visit or gone stale: page one.
    const keepTop = restored.scrollTop;
    renderFeed();
    const scroller = kapostsScrollEl();
    if (scroller) scroller.scrollTop = keepTop;
    syncFeedToTopButton();
    if (restoredFeedIsFresh(restored, Date.now(), FEED_STALE_AFTER_MS)) {
      checkForNewPosts();
      deepen();
      return;
    }
  } else {
    renderFeed();
  }
  loadFeed().then(deepen);
}

/**
 * Puts the source on screen aside and makes `source` the loaded one (K switchFeedSource). Returns
 * what it held when it was left, or null on its first visit (its pager starts over; the outgoing
 * posts stay on screen until page one lands, as before).
 */
function switchFeedSource(source) {
  // Any page still out for the outgoing source is dropped by this generation, and its sentinel
  // must not fire a "load more" that would page the source just left.
  feedGeneration += 1;
  clearPagerSentinel("feed");
  const outgoing = loadedFeedSource;
  // Only a source whose page one landed: left before that, it loads again on the way back (its
  // list may still be the other source's posts).
  if (outgoing && outgoing !== source && lastFeedLoadAt) {
    stashedFeeds.set(outgoing, stashFeedSource({
      posts: remotePosts, pager: feedPager, pendingNewPosts, pendingNewPostsHaveGap,
      // page one still out (a refresh): kept with no time, so the way back loads it (audit 2026-11-29)
      loadedAt: feedStashLoadedAt({ loadedAt: lastFeedLoadAt, pageOneLoading: feedLoading, pager: feedPager }),
      scrollTop: kapostsScrollEl()?.scrollTop || 0,
    }));
  }
  const saved = stashedFeeds.get(source) || null;
  stashedFeeds.delete(source);
  pendingNewPosts = saved?.pendingNewPosts || [];
  pendingNewPostsHaveGap = Boolean(saved?.pendingNewPostsHaveGap);
  lastFeedLoadAt = saved?.loadedAt || 0;
  feedLoading = false;
  feedError = null;
  if (!saved) {
    feedPager = null;
    return null;
  }
  remotePosts = saved.posts;
  feedPager = saved.pager || makePager();
  loadedFeedSource = source;
  return saved;
}

/** One of KaPosts' sections, from the header's search or the action button. */
function openKaPostsSection(key) {
  threadStack = [];
  threadGeneration += 1; // drops any reply page still in flight for the thread we left
  // ...and every thread cursor with it, so a thread opened again starts from a fresh page one
  // rather than a pager its stale page left loading (audit 2026-11-27).
  threadPagers.clear();
  clearPagerSentinel("thread");
  // A section always leaves the thread, so nothing here is an over-thread panel.
  panelOverThread = false;
  while (activePanel && !isRootProfilePanel(activePanel)) activePanel = activePanel.beneath || null;
  pendingThreadScrollRemoteId = null;
  if (key === "feed") closePanel();
  else if (key === "search") openSearchPanel();
  else if (key === "notifications") openNotificationsPanel();
  else if (key === "profile") openPosterProfile(deps.engine.address, safeRequesterPubkey());
  else {
    rememberFeedScroll();
    panelGeneration += 1;
    clearPanelPagerSentinels();
    activePanel = beginPanel({ type: "list", kind: key });
    renderPanel();
  }
  renderThread();
  renderFeed();
  syncUnseenBadge();
}

/** Everything open over the feed closed at once (KaPosts-iPhone KaPostsView.closeAllCovers): threads,
 *  profiles and the action button's screens. A composer keeps what is being written. */
export function closeKaPostCovers() {
  if (!deps) return;
  closeActionMenu();
  if (threadStack.length || activePanel) openKaPostsSection("feed");
}

/** Posts clicked again on the dock: what's open over the feed closes, and the feed under it stays where it
 *  was; with nothing over it, it goes to its top (K 1de489f0). */
export function kaPostsFeedToTop() {
  if (!deps) return;
  if (threadStack.length > 0 || activePanel) { closeKaPostCovers(); return; }
  savedFeedScroll = 0;
  requestAnimationFrame(() => { kapostsScrollEl()?.scrollTo({ top: 0, behavior: "smooth" }); });
}

// --- The header and the action button (K db9dc228, owner 2026-12-02: Posts has no menu) --------------
// The title (the feed's filter), Refresh and Search sit above the feed, and the floating pencil raises New
// Post, Bookmarks, Drafts and Scheduled (ui/action-menu.js), at every width. Muted and Blocked are in
// Settings > Chats & Posts.

const GEAR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`;
// wallet.bifold, for the Wallet button beside Edit Profile (iOS 865c9ab).
const WALLET_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h11.5A1.5 1.5 0 0 1 19 6.5V8"/><path d="M3.5 7.5v10A2.5 2.5 0 0 0 6 20h12.5a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 18.5 8H6a2.5 2.5 0 0 1-2.5-2.5"/><path d="M16.5 14h.01"/></svg>`;
const REQUEST_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h7.5L19 8v12.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z"/><path d="M9 11.5h6.5M9 14.5h6.5M9 17.5h4"/></svg>';
const PLUS_PATH = "M12 5v14M5 12h14";
const actionIcon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
/** New Post: where the zero-balance gate lives (iOS createPostButton). With a confirmed-zero chatting
 *  balance it shows the funding card (QR + address + copy) instead of a composer that could never submit. */
function composeNewPost() {
  if (deps.isChattingBalanceZero?.()) { deps.showFundingGate?.(); return; }
  openComposer();
}
/** The action button's choices (K SavedPage): each opens its own screen. */
function postsActionItems() {
  const open = (key) => () => openKaPostsSection(key);
  return [
    { id: "post", title: "New Post", icon: actionIcon(PLUS_PATH), action: composeNewPost },
    { id: "bookmarks", title: "Bookmarks", icon: actionIcon(PANEL_ICONS.bookmark), action: open("bookmarks") },
    { id: "drafts", title: "Drafts", icon: actionIcon(PANEL_ICONS.compose), action: open("drafts") },
    { id: "scheduled", title: "Scheduled", icon: actionIcon(PANEL_ICONS.clock), action: open("scheduled") },
  ];
}
// Post Actions, a pill at the bottom center (K 5.6, owner 2026-12-17)
registerActionMenu("[data-kaposts-compose]", { label: "Post Actions", placement: "pill", items: postsActionItems });

/** The notification settings, behind the cog at the top left of Notifications (iOS d37f64d
 *  NotificationsHubPage): Settings > Notifications, Posts' switches with the rest. */
function openKaPostsNotificationSettings() { deps.openKaPostsNotificationSettings?.(); }

let panelCogEl = null;
function ensureNotificationSettingsButton() {
  if (panelCogEl || !panelEl) return panelCogEl;
  const header = panelEl.querySelector(".kaposts-thread-header");
  if (!header) return null;
  panelCogEl = document.createElement("button");
  panelCogEl.type = "button";
  panelCogEl.className = "kaposts-icon-button kaposts-panel-cog";
  panelCogEl.setAttribute("aria-label", "Notification Settings");
  panelCogEl.title = "Notification Settings";
  panelCogEl.hidden = true;
  panelCogEl.innerHTML = GEAR_SVG;
  panelCogEl.addEventListener("click", () => openKaPostsNotificationSettings());
  const back = header.querySelector("[data-kaposts-panel-back]");
  if (back) back.after(panelCogEl); else header.prepend(panelCogEl);
  return panelCogEl;
}

export function initKaPosts(dependencies) {
  deps = dependencies;
  // Passed the account each time: a page that lands after a switch stays with the one that asked.
  configureKaPostSavedPages({ scopedKey: (baseKey, account) => deps.accountScopedKey(baseKey, account) });
  if (!initKaPosts.outageWired) {
    initKaPosts.outageWired = true;
    onIndexerAvailabilityChange(handleKaPostIndexerAvailability);
    kapostLiveFeed.subscribe(mergeLivePosts);
    wireLiveFeedGates();
    // Chats share this indexer, so it can be confirmed down before KaPost starts.
    if (!kapostsUnavailableHere() && isIndexerDown(getEndpoint("kapostIndexer"))) kapostLiveFeed.setActive(deps.engine, true);
  }
  startKaPostsNotificationPolling();
  // .kachat names, avatars, banners and bios land on their own (iOS 3d6fb7c), on every network.
  if (!initKaPosts.identityWired) {
    initKaPosts.identityWired = true;
    watchActionRows();
    document.addEventListener("error", handlePosterImageError, true);
    if (kachatNamesUiEnabled()) onKachatIdentityChange(() => schedulePosterRepaint());
  }

  feedEl = document.querySelector("[data-kaposts-feed]");
  const contentScroller = kapostsScrollEl();
  if (contentScroller && !contentScroller.dataset.scrollTracked) {
    contentScroller.dataset.scrollTracked = "1";
    contentScroller.addEventListener("scroll", () => {
      if (contentScroller.clientHeight > 0) contentScrollTop = contentScroller.scrollTop;
      syncFeedToTopButton();
    }, { passive: true });
  }
  statusEl = document.querySelector("[data-kaposts-status]");
  feedHeadEl = document.querySelector("[data-kaposts-feed-head]");
  threadEl = document.querySelector("[data-kaposts-thread]");
  threadRootEl = document.querySelector("[data-kaposts-thread-root]");
  threadRepliesEl = document.querySelector("[data-kaposts-thread-replies]");
  toastsEl = document.querySelector("[data-kaposts-toasts]");
  composerEl = document.querySelector("[data-kaposts-composer]");
  composerInput = document.querySelector("[data-kaposts-composer-input]");
  composerMeter = document.querySelector("[data-kaposts-composer-meter]");
  composerSubmit = document.querySelector("[data-kaposts-composer-submit]");
  composerTitle = document.querySelector("[data-kaposts-composer-title]");
  composerQuote = document.querySelector("[data-kaposts-composer-quote]");
  replyInput = document.querySelector("[data-kaposts-reply-input]");
  replyMeter = document.querySelector("[data-kaposts-reply-meter]");
  replySend = document.querySelector("[data-kaposts-reply-send]");
  attachMentionAutocomplete(replyInput);
  attachMentionAutocomplete(composerInput);
  panelEl = document.querySelector("[data-kaposts-panel]");
  panelTitleEl = document.querySelector("[data-kaposts-panel-title]");
  panelBodyEl = document.querySelector("[data-kaposts-panel-body]");
  attachBellRowSwipes();
  attachScheduledRowSwipes();
  startScheduledMinuteRedraw();
  if (!initKaPosts.siteCardsWired) {
    initKaPosts.siteCardsWired = true;
    const siteCards = new MutationObserver((changes) => {
      for (const root of new Set(changes.map((change) => change.target))) fillSiteLinkCards(root);
    });
    for (const root of [feedEl, threadRootEl, threadRepliesEl, panelBodyEl]) {
      if (root) siteCards.observe(root, { childList: true, subtree: true });
    }
  }
  popoverEl = document.querySelector("[data-kaposts-popover]");
  // K opened on Posts: the button was hidden before the feed was known here, and nothing showed it again (owner, 2026-12-30)
  syncComposeButton();

  loadPrefs();
  loadDrafts();
  loadScheduled();
  // Due scheduled posts the indexer never took go out from here: at start and every minute.
  window.setTimeout(() => { sendDueScheduled().catch(() => {}); }, 15_000);
  window.setInterval(() => { if (!document.hidden) sendDueScheduled().catch(() => {}); }, 60_000);
  loadTranslationVerdicts();

  document.querySelector("[data-kaposts-refresh]")?.addEventListener("click", () => loadFeed());
  document.querySelector("[data-kaposts-search]")?.addEventListener("click", () => openKaPostsSection("search"));
  feedEl?.addEventListener("click", (event) => {
    if (!event.target.closest("[data-kaposts-load-older]")) return;
    if (feedPager) { feedPager.stalled = false; feedPager.unproductive = 0; feedPager.error = null; }
    loadMoreFeed();
  });
  paintFeedTitle();
  syncUnseenBadge();
  panelBodyEl?.addEventListener("input", (event) => {
    if (!event.target.matches("[data-kaposts-search-input]") || activePanel?.type !== "search") return;
    activePanel.query = event.target.value;
    renderSearchResults(activePanel);
  });
  panelBodyEl?.addEventListener("click", (event) => {
    const panel = activePanel;
    if (panel?.type !== "search") return;
    const scope = event.target.closest("[data-kaposts-search-scope]");
    if (scope) {
      panel.scope = scope.dataset.cycleNext === "people" ? "people" : "posts";
      renderSearchResults(panel);
      restartFade(panelBodyEl.querySelector("[data-kaposts-search-results]"));
      return;
    }
    if (event.target.closest("[data-kaposts-search-more]")) { loadMoreSearch(); return; }
    const postRow = event.target.closest("[data-kaposts-search-post]");
    if (postRow) {
      // A TXID rather than the post itself: resolved through the same path a shared link
      // takes, which knows how to find a post that is not in the loaded feed.
      resolveAndOpenPost(postRow.dataset.kapostsSearchPost);
      return;
    }
    const personRow = event.target.closest("[data-kaposts-search-person]");
    if (personRow) openProfileFromTap(personRow.dataset.kapostsSearchPerson, personRow.dataset.kapostsSearchPubkey || null);
  });
  document.querySelector("[data-kaposts-panel-back]")?.addEventListener("click", () => {
    // A follow list opened from a profile returns to that profile; everything else closes to the feed.
    if (activePanel?.type === "followList" && activePanel.parent?.address) {
      openPosterProfile(activePanel.parent.address, activePanel.parent.pubkey || null);
      return;
    }
    // A Post Activity kind's list returns to the count cards, its loaded rows kept.
    if (activePanel?.type === "engagement" && activePanel.tab) {
      activePanel.tab = null;
      if (panelBodyEl) panelBodyEl.scrollTop = 0;
      renderPanel();
      return;
    }
    closePanel();
    syncUnseenBadge();
  });
  document.addEventListener("click", (event) => {
    if (!popoverEl || popoverEl.hidden) return;
    if (!popoverEl.contains(event.target) && !event.target.closest("[data-kaposts-more], [data-kaposts-repost], [data-kaposts-link], [data-kaposts-notification], [data-kaposts-notif-clear]")) {
      closePopover();
    }
  });
  document.querySelector("[data-kaposts-composer-cancel]")?.addEventListener("click", () => { closeComposer(); });
  document.querySelector("[data-kaposts-thread-back]")?.addEventListener("click", () => {
    threadStack.pop();
    settlePanelsOverThread();
    // out of the thread: the box starts empty next time
    if (!threadStack.length) { unsentReplies.clear(); replyBoxPostId = null; }
    // Leaving the thread retires any unspent reply-landing scroll target.
    pendingThreadScrollRemoteId = null;
    threadHighlightRemoteId = null;
    if (threadStack.length === 0) {
      // Back at the feed: drop every thread cursor so a re-open starts from a fresh page one.
      threadGeneration += 1;
      threadPagers.clear();
      clearPagerSentinel("thread");
    }
    // Back to an outer level: it starts at its top too, as on K (P5: Back doesn't restore the
    // earlier offset). Back to the feed restores the feed's place below.
    if (threadStack.length > 0) { const levelScroller = kapostsScrollEl(); if (levelScroller) levelScroller.scrollTop = 0; }
    renderThread();
    // The post was opened from a profile, the bell or Bookmarks: back to that, where it was, not to what's under it.
    if (panelOnTop()) {
      const at = activePanel.leftAt;
      renderPanel();
      const page = kapostsScrollEl();
      if (page) page.scrollTop = at?.page || 0;
      if (panelBodyEl) panelBodyEl.scrollTop = at?.body || 0;
      return;
    }
    // Back to an outer thread: a page one the inner one made stale loads again (audit 2026-11-27).
    if (threadStack.length > 0) resumeRevealedThread();
    renderFeed();
    restoreFeedScroll();
  });

  composerInput?.addEventListener("input", () => {
    updateMeter(composerInput, composerMeter, composerSubmit);
    renderComposerHubCard();
    renderComposerRoomCard();
    renderComposerKCard();
    // Runs AFTER updateMeter: the meter disables Post on empty input, but with stacked
    // thread segments "Post All (n)" must stay enabled - the thread UI has the final say.
    renderComposerThreadUi();
  });
  // The formatting toolbar (iOS MarkdownFormattingToolbar). Every button toggles, and every one
  // writes the same markers a person could have typed by hand, so the two ways of formatting a
  // post produce identical text. mousedown is swallowed so the click never steals focus from the
  // textarea: the selection it acts on has to still be there when the click lands.
  const mdToolbar = document.querySelector("[data-kaposts-md-toolbar]");
  mdToolbar?.addEventListener("mousedown", (event) => { if (event.target.closest("button")) event.preventDefault(); });
  mdToolbar?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-kaposts-md]");
    if (!button || !composerInput) return;
    applyComposerFormatting(button.dataset.kapostsMd);
  });
  // The desktop shortcuts people already have in their fingers; iOS has no hardware keys here.
  composerInput?.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const action = { b: "bold", i: "italic", u: "underline" }[event.key.toLowerCase()];
    if (!action) return;
    event.preventDefault();
    applyComposerFormatting(action);
  });
  composerSubmit?.addEventListener("click", () => {
    if (composerKeptSource) return; // a draft whose source hasn't loaded (iOS ee5ec98)
    // The quick composer over a game posts at once (K 518fdc8c KaPostQuickComposer).
    if (quickCompose) { submitQuickComposer(); return; }
    // Edit Scheduled Post's Save (K 5d9bb760): the text and time go to saveScheduledEdit.
    if (composerScheduledEdit) {
      const edit = composerScheduledEdit;
      const editedText = composerInput.value.trim();
      if (!editedText) return;
      const at = composerScheduleAt ?? edit.notBefore;
      closeComposer({ keepDraft: false });
      saveScheduledEdit(edit, editedText, at).catch(() => {});
      return;
    }
    const text = composerInput.value.trim();
    const segments = allComposerSegments(text);
    if (!segments.length) return;
    const quoteTarget = composerQuoteTarget;
    const replyTarget = composerReplyTarget;
    const editTarget = composerEditTarget;
    // The post is on its way, so the draft it came from has served its purpose. Explicit
    // keepDraft: false, because closeComposer would otherwise ask whether to keep writing that
    // is already being sent.
    const extras = composerExtrasAllowed();
    const poll = extras ? composerPoll : null;
    const scheduleAt = extras ? composerScheduleAt : null;
    // A poll posts with its question and its valid options only - the empty ones are left out,
    // and the button stays off until there are two to four (iOS postAll / pollIsValid).
    if (poll && (!text || !pollEditorValid())) return;
    // A reply to a post not on the network yet has no parent to name: the composer stays open with
    // the words in it until the post lands (submitReply's guard would otherwise drop them).
    if (replyTarget && !editTarget && !kapostsCanReplyTo(findPost(replyTarget.id) || replyTarget)) {
      sayCannotReplyYet();
      return;
    }
    const pollOptions = poll ? validPollOptions() : null;
    const fromDraft = editingDraftId;
    const scheduling = scheduleAt != null && !poll && !editTarget && !replyTarget && !quoteTarget && segments.length === 1;
    if (fromDraft && !scheduling) deleteDraft(fromDraft);
    closeComposer({ keepDraft: false });
    if (poll && !editTarget && !replyTarget && !quoteTarget && segments.length === 1) { schedulePoll(segments[0], pollOptions, poll.lengthMs); return; }
    if (scheduling) { scheduleForLater(segments[0], scheduleAt, fromDraft); return; }
    if (editTarget) scheduleEdit(editTarget, segments[0]);
    else if (replyTarget) submitReply(replyTarget, segments[0]);
    else if (quoteTarget) scheduleQuote(quoteTarget, segments[0]);
    else if (segments.length > 1) scheduleThread(segments);
    else schedulePost(segments[0]);
  });

  // Poll and Schedule chips and their editors.
  // Poll toggles (iOS: pollEnabled.toggle(); turning it on clears a scheduled time).
  document.querySelector("[data-kaposts-poll-toggle]")?.addEventListener("click", () => {
    if (composerPoll) {
      composerPoll = null;
      renderComposerExtras();
      return;
    }
    composerPoll = { options: ["", ""], lengthMs: 86400000 };
    composerScheduleAt = null;
    renderComposerExtras();
    document.querySelector("[data-kaposts-poll-option='0']")?.focus();
  });
  document.querySelector("[data-kaposts-poll-add]")?.addEventListener("click", () => {
    if (!composerPoll || composerPoll.options.length >= KAPOSTS_POLL_MAX_OPTIONS) return;
    composerPoll.options.push("");
    renderComposerExtras();
    document.querySelector(`[data-kaposts-poll-option='${composerPoll.options.length - 1}']`)?.focus();
  });
  // XP-007 (iOS 7842c18): an option is cut to 40 Unicode scalars at a character boundary - the
  // indexer's unit. No `maxlength`: it counts UTF-16 units, which would stop an emoji option short
  // (and could split a pair). Not while an IME is composing; compositionend re-runs it.
  const syncPollOption = (event) => {
    const option = event.target.closest("[data-kaposts-poll-option]");
    if (!option || !composerPoll) return;
    if (!event.isComposing && pollOptionLength(option.value) > KAPOSTS_POLL_OPTION_MAX_LENGTH) {
      option.value = prefixPollOption(option.value, KAPOSTS_POLL_OPTION_MAX_LENGTH);
    }
    composerPoll.options[Number(option.dataset.kapostsPollOption)] = option.value;
    renderComposerThreadUi(); // Post Poll turns on once the options are valid
  };
  document.querySelector("[data-kaposts-poll-editor]")?.addEventListener("input", syncPollOption);
  document.querySelector("[data-kaposts-poll-editor]")?.addEventListener("compositionend", syncPollOption);
  document.querySelector("[data-kaposts-poll-editor]")?.addEventListener("change", (event) => {
    if (event.target.matches("[data-kaposts-poll-length]") && composerPoll) composerPoll.lengthMs = Number(event.target.value) || 86400000;
  });
  document.querySelector("[data-kaposts-poll-editor]")?.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-kaposts-poll-option-remove]");
    if (!remove || !composerPoll) return;
    composerPoll.options.splice(Number(remove.dataset.kapostsPollOptionRemove), 1);
    renderComposerExtras();
  });
  // Schedule / Reschedule opens the picker sheet; its button sets the time ("Schedule for
  // <date>"), and the row under the composer clears it (iOS extrasRow + scheduleRow).
  document.querySelector("[data-kaposts-schedule-toggle]")?.addEventListener("click", () => {
    if (composerPoll) return;
    openScheduleSheet();
  });
  const scheduleSheet = scheduleSheetEl();
  scheduleSheet?.querySelector("[data-kaposts-schedule-input]")?.addEventListener("input", syncScheduleSheetButton);
  scheduleSheet?.querySelector("[data-kaposts-schedule-input]")?.addEventListener("change", syncScheduleSheetButton);
  scheduleSheet?.querySelector("[data-kaposts-schedule-confirm]")?.addEventListener("click", () => {
    const pick = scheduleSheetPick();
    if (pick == null) return;
    composerScheduleAt = pick;
    composerPoll = null;
    closeScheduleSheet();
    renderComposerExtras();
    composerInput?.focus();
  });
  // Dismissed like a sheet: a click outside it, or Escape.
  scheduleSheet?.addEventListener("click", (event) => { if (event.target === scheduleSheet) closeScheduleSheet(); });
  scheduleSheet?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.stopPropagation(); closeScheduleSheet(); }
  });
  document.querySelector("[data-kaposts-schedule-remove]")?.addEventListener("click", () => {
    if (composerScheduledEdit) return; // an edited scheduled post keeps a time: Reschedule moves it
    composerScheduleAt = null;
    renderComposerExtras();
  });

  // X-style +: stack the current text as a thread segment and keep writing.
  composerThreadAddEl()?.addEventListener("click", () => {
    const text = composerInput.value.trim();
    if (!text || composerQuoteTarget) return;
    composerThreadSegments = allComposerSegments(text);
    composerEditorIndex = null;
    composerInput.value = "";
    updateMeter(composerInput, composerMeter, composerSubmit);
    // A thread has no Poll or Schedule (iOS extrasAvailable), so the chips go with the first segment.
    renderComposerExtras();
    composerInput.focus();
  });
  for (const el of [composerSegmentsEl(), composerSegmentsAfterEl()]) el?.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-kaposts-thread-remove]");
    if (remove) { removeThreadSegment(Number(remove.dataset.kapostsThreadRemove)); return; }
    const edit = event.target.closest("[data-kaposts-thread-edit]");
    if (edit) bringBackThreadSegment(Number(edit.dataset.kapostsThreadEdit));
  });

  // The reply box pinned under the open thread (iOS postDetailSheet). Replying to a specific
  // reply still opens the composer - see the data-kaposts-reply-to handler.
  replyInput?.addEventListener("input", () => {
    if (replyBoxPostId) { if (replyInput.value) unsentReplies.set(replyBoxPostId, replyInput.value); else unsentReplies.delete(replyBoxPostId); }
  });
  replyInput?.addEventListener("input", () => { updateMeter(replyInput, replyMeter); autoGrowReply(); });
  // The zero-balance gate: a reply costs KAS, so with a confirmed 0 balance the bar greys and
  // a click on it presents the funding card instead of the keyboard. Reading is untouched.
  const replyBar = replyInput?.closest(".kaposts-reply-bar");
  replyBar?.addEventListener("click", (event) => {
    if (!replyBar.classList.contains("gated")) return;
    event.preventDefault();
    replyInput.blur();
    deps.showFundingGate?.();
  }, true);
  replySend?.addEventListener("click", () => {
    if (deps.isChattingBalanceZero?.()) {
      deps.showFundingGate?.();
      return;
    }
    const text = replyInput.value.trim();
    const topId = threadStack[threadStack.length - 1];
    const target = topId ? findPost(topId) : null;
    if (!text || !target) return;
    // The words stay in the box until the post has landed (see submitReply).
    if (!kapostsCanReplyTo(target)) { sayCannotReplyYet(); return; }
    replyInput.value = "";
    unsentReplies.delete(target.id);
    updateMeter(replyInput, replyMeter);
    autoGrowReply(); // a sent reply leaves the box grown to its old size otherwise
    submitReply(target, text);
  });

  // Delegated feed/thread/toast interactions
  const screen = document.querySelector('[data-app-tab-screen="kaposts"]');
  // The challenge card's Copy Link (KaPost 9e22075 contextMenu): the card stands in for the link.
  screen?.addEventListener("contextmenu", (event) => {
    // A bell row's right-click: Delete, what a finger's left swipe shows (K a0271930). A mouse has
    // no swipe; a hold on Android raises contextmenu and is left to the swipe.
    const bellRow = activePanel?.type === "notifications" ? event.target.closest("[data-kaposts-notif-swipe]") : null;
    if (bellRow) {
      event.preventDefault();
      if (event.pointerType === "touch" || event.pointerType === "pen" || notifRowSwipes?.fingerIsDown()) return;
      // the row lifts with its panel (K 4b37172c; a popover before)
      const id = bellRow.dataset.kapostsNotifSwipe;
      liftCard(bellRow, [{ id: "delete", title: "Delete", hint: "Removes it from this list on this device.", icon: PANEL.trash, destructive: true, action: () => deleteBellRow(id) }], "Notification");
      return;
    }
    // A Kaspa Hub card's right-click: Copy Link and Open, as K's hold on it (K 961fc05a).
    const hubCard = event.target.closest("[data-kaposts-hub-card]");
    const hubUrl = hubCard ? hubLinkUrl(hubCard.dataset.kapostsHubCard) : null;
    if (hubUrl) {
      event.preventDefault();
      liftCard(hubCard, [
        { id: "copy", title: "Copy Link", hint: "A link that opens this card in K.", icon: PANEL.link, action: () => copyPostLink(hubUrl) },
        { id: "open", title: "Open", hint: "Opens this card.", icon: PANEL.openApp, action: () => openPostLink(hubUrl) },
      ], "Kaspa Hub card");
      return;
    }
    const roomCard = event.target.closest("[data-kaposts-room-card]");
    if (roomCard) {
      event.preventDefault();
      const url = roomLinkUrl(roomCard.dataset.kapostsRoomCard);
      liftCard(roomCard, [
        { id: "copy", title: "Copy Link", hint: "Copies the address to your clipboard.", icon: PANEL.link, action: () => copyPostLink(url) },
        { id: "open", title: "Open", hint: "Opens it right here in the app.", icon: PANEL.openApp, action: () => openPostLink(url) },
      ], "Room card");
      return;
    }
    const botCard = event.target.closest("[data-kaposts-bot-challenge]");
    const arcadeCard = botCard ? null : event.target.closest("[data-kaposts-arcade-challenge]");
    const post = botCard ? findPost(botCard.dataset.kapostsBotChallenge) : arcadeCard ? findPost(arcadeCard.dataset.kapostsArcadeChallenge) : null;
    const found = post ? (botCard ? botChallengeIn(postDisplayText(post)) : arcadeChallengeIn(postDisplayText(post))) : null;
    if (!found) return;
    event.preventDefault();
    liftCard(botCard || arcadeCard, [{ id: "copy", title: "Copy Link", hint: "Copies the address to your clipboard.", icon: PANEL.link, action: () => copyPostLink(found.challenge.url) }], "Challenge");
  });
  // The banner is an <img> with role="button" (a wrapper would change how it sizes itself): Enter or
  // Space opens it, as a click does (K 46bde0ad).
  screen?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const photo = event.target.closest?.("img[data-kaposts-profile-photo]");
    if (!photo || activePanel?.type !== "profile") return;
    event.preventDefault();
    openProfilePhoto(activePanel.address, photo.dataset.kapostsProfilePhoto);
  });
  screen?.addEventListener("click", (event) => {
    const vote = event.target.closest("[data-kaposts-poll-vote]");
    if (vote) {
      event.stopPropagation();
      const post = findPost(vote.dataset.kapostsPollVote);
      if (post) scheduleVote(post, Number(vote.dataset.index));
      return;
    }
    // A post's payment request card (iOS 0b9fd28): Desktop's own payment-request flow - Send
    // Kaspa filled in (a chat=1 request as an encrypted chat payment), or your own to copy.
    const payCard = event.target.closest("[data-kaposts-pay-card]");
    if (payCard) {
      event.stopPropagation();
      const post = findPost(payCard.dataset.kapostsPayCard);
      const link = post ? postPaymentRequestLink(post) : null;
      if (link) deps.openPaymentRequest?.(link.request);
      return;
    }
    // A post's Kaspa Hub card (K 961fc05a KaspaHubLinkCard): that card's screen, from the dock.
    const hubCard = event.target.closest("[data-kaposts-hub-card]");
    if (hubCard) {
      event.stopPropagation();
      const url = hubLinkUrl(hubCard.dataset.kapostsHubCard);
      if (url) deps.openKaChatLink?.(url);
      return;
    }
    // A post's public chat room card (K 709ab132): the room, or the question whether to join it.
    const roomCard = event.target.closest("[data-kaposts-room-card]");
    if (roomCard) {
      event.stopPropagation();
      deps.openKaChatLink?.(roomLinkUrl(roomCard.dataset.kapostsRoomCard));
      return;
    }
    // A post's KaPlay challenge card (KaPost 9e22075): KaPlay, on that bot. The post's signer goes
    // with it: the banner names the winner only when it is them (audit 2026-11-27, as arcade).
    const botCard = event.target.closest("[data-kaposts-bot-challenge]");
    if (botCard) {
      event.stopPropagation();
      const post = findPost(botCard.dataset.kapostsBotChallenge);
      const found = post ? botChallengeIn(postDisplayText(post)) : null;
      if (found) deps.openKaChatLink?.(found.challenge.url, { author: post.posterAddress || null });
      return;
    }
    // A post's arcade challenge card (K 518fdc8c): KaPlay, on that game. The post's signer goes
    // with it: the game names the challenger only when it is them (audit 2026-11-24 #21).
    const arcadeCard = event.target.closest("[data-kaposts-arcade-challenge]");
    if (arcadeCard) {
      event.stopPropagation();
      const post = findPost(arcadeCard.dataset.kapostsArcadeChallenge);
      const found = post ? arcadeChallengeIn(postDisplayText(post)) : null;
      if (found) deps.openKaChatLink?.(found.challenge.url, { author: post.posterAddress || null });
      return;
    }
    const bioLink = event.target.closest("[data-kaposts-bio-link]");
    if (bioLink) { openPostLink(bioLink.dataset.kapostsBioLink); return; }
    const link = event.target.closest("[data-kaposts-link]");
    if (link) {
      event.stopPropagation();
      // iOS LinkActionsSheet: the link itself gets room to be read, because deciding whether
      // to open a link IS reading it.
      // in the app's panel (K 4b37172c; a popover before)
      openLinkPanel(link.dataset.kapostsLink);
      return;
    }
    const replyTo = event.target.closest("[data-kaposts-reply-to]");
    if (replyTo) {
      // Replying opens the composer for THAT post - the root, or any comment in the thread -
      // with the post being answered rendered below the editor. This replaces the bar plus its
      // "Replying to" chip, where the thing you were answering was off screen while you typed.
      const target = findPost(replyTo.dataset.kapostsReplyTo);
      // asked before the composer opens: asked only at Post, the words were lost
      if (target && !kapostsCanReplyTo(target)) sayCannotReplyYet();
      else if (target) openComposer(null, { replyTarget: target });
      return;
    }

    const pagerRetry = event.target.closest("[data-kaposts-pager-retry]");
    if (pagerRetry) { retryPager(pagerRetry.dataset.kapostsPagerRetry); return; }

    const undo = event.target.closest("[data-kaposts-undo]");
    if (undo) { cancelUndoable(undo.dataset.kapostsUndo); return; }

    const countdown = event.target.closest("[data-kaposts-countdown]");
    if (countdown) { cancelUndoable(countdown.dataset.kapostsCountdown); return; }
    // The undo capsule a held like / dislike / repost shows in place of its button.
    const cancelPending = event.target.closest("[data-kaposts-cancel-pending]");
    if (cancelPending) { cancelUndoable(cancelPending.dataset.kapostsCancelPending); return; }

    const like = event.target.closest("[data-kaposts-like]");
    if (like) { const p = findPost(like.dataset.kapostsLike); if (p) toggleVote(p, "like"); return; }

    const dislike = event.target.closest("[data-kaposts-dislike]");
    if (dislike) { const p = findPost(dislike.dataset.kapostsDislike); if (p) toggleVote(p, "dislike"); return; }

    const repost = event.target.closest("[data-kaposts-repost]");
    if (repost) {
      const p = findPost(repost.dataset.kapostsRepost);
      if (!p || !p.remoteId || !p.posterPubkey) return;
      openRepostPopover(repost, p);
      return;
    }

    const pop = event.target.closest("[data-kaposts-pop]");
    if (pop) {
      handlePopoverAction(pop.dataset.kapostsPop, findPost(pop.dataset.kapostsPopId));
      return;
    }

    const more = event.target.closest("[data-kaposts-more]");
    if (more) {
      const p = findPost(more.dataset.kapostsMore);
      if (p) openMorePopover(more, p);
      return;
    }

    // "Alice reposted" opens Alice (K 1d15c7e6 onOpenReposter)
    const reposterTap = event.target.closest("[data-kaposts-reposter]");
    if (reposterTap) {
      const address = reposterTap.dataset.kapostsReposter;
      if (address && !(panelOnTop() && activePanel.type === "profile" && activePanel.address === address)) {
        openProfileFromTap(address, reposterTap.dataset.kapostsReposterPubkey || null);
      }
      return;
    }

    const profileTap = event.target.closest("[data-kaposts-profile]");
    if (profileTap) {
      const p = findPost(profileTap.dataset.kapostsProfile);
      // Already looking at this person's profile: re-opening it rebuilt the panel and threw the
      // reader back to the top of it, which is what tapping a row in your own profile did.
      if (p && !(panelOnTop() && activePanel.type === "profile" && activePanel.address === p.posterAddress)) {
        openProfileFromTap(p.posterAddress, p.posterPubkey);
      }
      return;
    }

    const profileTab = event.target.closest("[data-kaposts-profile-cycle]");
    if (profileTab && activePanel?.type === "profile") {
      showProfileTab(profileTab.dataset.cycleNext === "replies" ? "replies" : "posts");
      return;
    }

    const profileFollow = event.target.closest("[data-kaposts-profile-follow]");
    const profileChat = event.target.closest("[data-kaposts-profile-chat]");
    if (profileChat && activePanel?.type === "profile") {
      deps.startChat?.(activePanel.address, posterName(activePanel.address));
      return;
    }
    // A Posts profile's banner or picture, tapped: full screen (K 46bde0ad, owner 2026-12-01).
    const profilePhoto = event.target.closest("[data-kaposts-profile-photo]");
    if (profilePhoto && activePanel?.type === "profile") {
      openProfilePhoto(activePanel.address, profilePhoto.dataset.kapostsProfilePhoto);
      return;
    }
    // A Posts profile's Tip (K 46bde0ad, owner 2026-12-01): a tip to the person, from the sheet.
    if (event.target.closest("[data-kaposts-profile-tip]") && activePanel?.type === "profile") {
      const address = activePanel.address;
      if (address && !sameAddress(address, deps.engine.address)) deps.tipUser?.(address, posterName(address), null, null, { sheet: true });
      return;
    }
    if (event.target.closest("[data-kaposts-edit-profile]")) { deps.editProfile?.(); return; }
    if (event.target.closest("[data-kaposts-share-profile]")) { deps.shareProfile?.(); return; }
    if (event.target.closest("[data-kaposts-log-out]")) { deps.logOut?.(); return; }
    if (event.target.closest("[data-kaposts-wallet]")) { deps.openChattingWallet?.(); return; }
    if (event.target.closest("[data-kaposts-referral]")) { deps.openReferralLink?.(); return; }
    if (event.target.closest("[data-kaposts-request]")) { deps.openRequestPayment?.(); return; }
    if (profileFollow && activePanel?.type === "profile") {
      toggleFollow({ posterAddress: activePanel.address, posterPubkey: activePanel.pubkey });
      renderPanel();
      return;
    }

    const followListCount = event.target.closest("[data-kaposts-follow-list]");
    if (followListCount && activePanel?.type === "profile") {
      openFollowListPanel({
        address: activePanel.address,
        pubkey: activePanel.pubkey,
        mode: followListCount.dataset.kapostsFollowList,
        parent: { address: activePanel.address, pubkey: activePanel.pubkey },
      });
      return;
    }

    const followListFollow = event.target.closest("[data-kaposts-follow-list-follow]");
    if (followListFollow) {
      // Follow/unfollow straight from the row without opening the profile behind it.
      toggleFollow({ posterAddress: followListFollow.dataset.address, posterPubkey: followListFollow.dataset.pubkey || null });
      renderPanel();
      return;
    }

    if (event.target.closest("[data-kaposts-activity-retry]")) { retryActivity(); return; }
    const engagementTab = event.target.closest("[data-kaposts-engagement-tab]");
    if (engagementTab && activePanel?.type === "engagement") {
      activePanel.tab = engagementTab.dataset.kapostsEngagementTab;
      if (panelBodyEl) panelBodyEl.scrollTop = 0; // a fresh screen opens at its top
      renderPanel();
      return;
    }

    const follow = event.target.closest("[data-kaposts-follow]");
    if (follow) { const p = findPost(follow.dataset.kapostsFollow); if (p) toggleFollow(p); return; }
    const bell = event.target.closest("[data-kaposts-bell]");
    if (bell) { const p = findPost(bell.dataset.kapostsBell); if (p) toggleBell(p); return; }
    const tippers = event.target.closest("[data-kaposts-tippers]");
    if (tippers) { const p = findPost(tippers.dataset.kapostsTippers); if (p?.remoteId) openTippersPanel(p); return; }

    const mentionTap = event.target.closest("[data-kaposts-mention]");
    if (mentionTap) {
      // the post's signed mentions ride along, so the tap opens who the author meant (iOS e493c97)
      const cellId = mentionTap.closest("[data-kaposts-post]")?.dataset.kapostsPost;
      const tapped = cellId ? findPost(cellId) : null;
      const signed = tapped?.mentionedPubkeys || [];
      openMentionProfile(mentionTap.dataset.kapostsMention, signed, tapped ? keySignedForOnlyMention(tapped) : null);
      return;
    }

    const cancelScheduled = event.target.closest("[data-kaposts-cancel-scheduled]");
    if (cancelScheduled) {
      cancelScheduledPost(cancelScheduled.dataset.kapostsCancelScheduled);
      return;
    }
    const editScheduled = event.target.closest("[data-kaposts-edit-scheduled]");
    if (editScheduled) {
      openScheduledEdit(editScheduled.dataset.kapostsEditScheduled);
      return;
    }
    const openDraftBtn = event.target.closest("[data-kaposts-open-draft]");
    if (openDraftBtn) {
      openDraft(openDraftBtn.dataset.kapostsOpenDraft);
      return;
    }
    const deleteDraftBtn = event.target.closest("[data-kaposts-delete-draft]");
    if (deleteDraftBtn) {
      deleteDraft(deleteDraftBtn.dataset.kapostsDeleteDraft);
      renderAll();
      return;
    }

    if (event.target.closest("[data-kaposts-show-new]")) {
      showPendingNewPosts();
      return;
    }

    if (event.target.closest("[data-kaposts-to-top]")) {
      kapostsScrollEl()?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    const translate = event.target.closest("[data-kaposts-translate]");
    if (translate) {
      const p = findPost(translate.dataset.kapostsTranslate);
      if (p) translatePost(p);
      return;
    }
    const showOriginal = event.target.closest("[data-kaposts-show-original]");
    if (showOriginal) {
      const p = findPost(showOriginal.dataset.kapostsShowOriginal);
      if (p) { kapostShowingOriginal.add(translationKeyFor(p)); renderAll(); }
      return;
    }
    const showTranslation = event.target.closest("[data-kaposts-show-translation]");
    if (showTranslation) {
      const p = findPost(showTranslation.dataset.kapostsShowTranslation);
      if (p) { kapostShowingOriginal.delete(translationKeyFor(p)); renderAll(); }
      return;
    }

    const tip = event.target.closest("[data-kaposts-tip]");
    if (tip) {
      const p = findPost(tip.dataset.kapostsTip);
      if (p) void tipPost(p);
      return;
    }

    const bookmark = event.target.closest("[data-kaposts-bookmark]");
    if (bookmark) {
      const p = findPost(bookmark.dataset.kapostsBookmark);
      if (p) {
        // The filled bookmark is the whole confirmation (iOS toggleBookmark): no toast.
        mutatePost(p.id, (target) => { target.bookmarkedByMe = !target.bookmarkedByMe; });
        renderAll();
      }
      return;
    }

    const share = event.target.closest("[data-kaposts-share]");
    if (share) {
      const p = findPost(share.dataset.kapostsShare);
      if (p?.remoteId) {
        navigator.clipboard?.writeText(postShareLink(p.remoteId));
        deps.showToast?.("Link copied");
      }
      return;
    }

    const retry = event.target.closest("[data-kaposts-retry]");
    if (retry) { const p = findPost(retry.dataset.kapostsRetry); if (p) retryPost(p); return; }
    const retryReplies = event.target.closest("[data-kaposts-retry-replies]");
    if (retryReplies) {
      const comment = findPost(retryReplies.dataset.kapostsRetryReplies);
      if (comment) loadCommentReplies(comment);
      return;
    }

    const walletRow = event.target.closest("[data-kaposts-wallet-notification]");
    if (walletRow && activePanel?.type === "notifications") {
      event.stopPropagation();
      deps.openWalletNotification?.(walletRow.dataset.kapostsWalletNotification);
      return;
    }
    const notificationRow = event.target.closest("[data-kaposts-notification]");
    if (notificationRow && activePanel?.type === "notifications") {
      const item = (activePanel.items || []).find((row) => String(row.id) === notificationRow.dataset.kapostsNotification);
      if (!item) return;
      event.stopPropagation();
      // Straight to what it is about (iOS 4c0d5a8): the post (a reply or quote itself, or your
      // post for a like, repost or tip); a follow has no post, so the follower's User Info, over the
      // bell (K 709ab132, owner 2026-12-02; their Posts profile before). No explorer link and no
      // menu in between.
      if (item.targetTxId) resolveAndOpenPost(item.targetTxId, { parentRemoteIdHint: item.parentTxId || null });
      else if (item.actorAddress) deps.openUserInfo?.(item.actorAddress);
      return;
    }

    const openRemote = event.target.closest("[data-kaposts-open-remote]");
    if (openRemote) {
      if (event.target.closest("a")) return; // let the explorer link win its own clicks
      // Reply rows carry the conversation they belong to, so the parent's thread opens even
      // when the reply's own indexer mapping has no parent id.
      resolveAndOpenPost(openRemote.dataset.kapostsOpenRemote, {
        parentRemoteIdHint: openRemote.dataset.kapostsOpenRemoteParent || null,
      });
      return;
    }

    const expand = event.target.closest("[data-kaposts-expand]");
    if (expand) {
      const id = expand.dataset.kapostsExpand;
      if (expandedPostIds.has(id)) expandedPostIds.delete(id);
      else expandedPostIds.add(id);
      renderAll();
      return;
    }

    const expandReplies = event.target.closest("[data-kaposts-expand-replies]");
    if (expandReplies) {
      const id = expandReplies.dataset.kapostsExpandReplies;
      if (expandedCommentIds.has(id)) {
        expandedCommentIds.delete(id);
        renderThread();
      } else {
        expandedCommentIds.add(id);
        const comment = findPost(id);
        if (comment) loadCommentReplies(comment);
        else renderThread();
      }
      return;
    }

    const open = event.target.closest("[data-kaposts-open]");
    if (open) {
      const post = findPost(open.dataset.kapostsOpen);
      // An ancestor you already walked down through is a level of THIS stack: unwind to it
      // rather than pushing a copy, so Back afterwards goes where it went before (iOS
      // jumpToAncestor). A rung resolved from the loaded tree, never navigated to, starts a
      // fresh stack there.
      if (post && open.closest("[data-kaposts-ancestor]")) {
        pendingThreadScrollRemoteId = null;
        const index = threadStack.indexOf(post.id);
        threadStack = index >= 0 ? threadStack.slice(0, index) : [];
        settlePanelsOverThread();
        openThread(post);
        return;
      }
      if (post) {
        // the profile or list it's in waits under it, and Back returns there (K 180bcc63)
        openThread(post);
      } else {
        // The local id belongs to a list this lookup does not search (a profile's own rows once
        // its panel has closed). The txid on the cell always resolves.
        const remoteId = open.closest("[data-kaposts-remote-id]")?.dataset.kapostsRemoteId;
        if (remoteId) resolveAndOpenPost(remoteId);
      }
      return;
    }
  });
  // Posts was opened before this ran: load it now.
  if (feedRefreshWanted) refreshKaPostsFeed();
  if (pendingNotificationPost !== undefined) {
    const txId = pendingNotificationPost;
    pendingNotificationPost = undefined;
    openKaPostFromNotification(txId);
  }
}
