// Chess Online (CHESS_TOURNAMENTS.md; iOS 334cdd1 … 01af8bc): KaPlay > Chess Online.
// The `#chess-arena` room is read through the broadcast indexer and the live block scan,
// reduced by engine/chess-tournament.js into the rooms every device agrees on, and every
// action a player takes - join, leave, move, resign, claim - is one broadcast
// transaction. Screens: Chess's home (a Play card and the leaderboard, K 518fdc8c ChessHomeView), one
// screen per kind with three pages on a cycle button (play, Active games to watch, Finished games),
// the waiting room, the tournament bracket, the game (board and clocks) and the result screen.

import * as T from "../engine/chess-tournament.js";
import * as Chess from "../engine/chess.js";
import { fetchBroadcastHistory, hasBroadcastIndexer, sendBroadcastMessage, broadcastPayloadBytes, parseBroadcastPayload, restBroadcastSenderShape, judgeBroadcastSender, BROADCAST_SENDER } from "../engine/broadcasts.js";
import { confirmDialog, promptDialog, chooseDialog } from "./dialogs.js";
import { setServiceScanWanted } from "./broadcasts.js";
import { KAS_UNIT } from "../engine/network.js";
import { getEndpoint } from "../engine/endpoints.js";
import { isIndexerDown, onIndexerAvailabilityChange } from "../engine/indexer-health.js";
import { chainHistory } from "../engine/chain-history.js";
import {
  initChessBots, openChessBots, renderChessBots, afterChessBotsRender, chessBotsClick, chessBotsMayLeave,
  resetChessBotsForAccount, openChessBotChallengeScreen, chessBotBoardUp,
  chessBotBoardRows, refreshChessBotBoards, chessBotBoardsUnreachable,
} from "./chess-bots.js";
import { chessBoardChoices, chessBot } from "../engine/chess-bot.js";
import { cycleButtonHtml, cycleBarHtml, cycleChanged } from "./cycle-button.js";
import {
  initArcade, openArcadeGame, renderArcade, afterArcadeRender, arcadeClick, arcadeRoundOpen, pauseArcade, resetArcadeForAccount,
} from "./arcade.js";
import { arcadeIconHtml, CHESS_ICON_HTML } from "./arcade-icon.js";
import { ARCADE_GAMES } from "../engine/arcade.js";
import { keepBoardFocus, wireBoardKeys } from "./chess-board-keys.js";
import { arcadeChallengeMayOpen } from "../engine/arcade-services.js";

const ARENA_CACHE_KEY = "kachat-chess-arena-v1";   // device-wide: the arena is the same for every wallet
const ARENA_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const ARENA_MAX_UNVERIFIED = 2_000;
const POLL_MS = 8_000;
/** While this player holds a seat or has a game on, the arena is pulled from the indexer every
 *  two seconds on top of the 8 s poll and the block scan (iOS 593620e). */
const FAST_POLL_MS = 2_000;
const TICK_MS = 200;
const SEND_ATTEMPTS = 5;
const SEND_RETRY_MS = 1_200;
const HISTORY_WAIT_MS = 8_000;
const END_OVERLAY_MS = 2_400;

let deps = null;
let screenEl = null;
let rows = new Map();          // txId -> { txId, senderAddress, content, blockTime, local?, verified? }
/** Cached rows from a build before sender verification (DSK-045): held back until verified. */
let unverifiedCachedRows = [];
let tournaments = {};
/** All time (since T.LEADERBOARD_FRESH_FROM_MS) and this UTC month: the indexer's boards (all
 *  history) merged with what this device has read (the newest rows) - iOS 77d6038. The result
 *  screen's record reads the all-time one. */
let leaderboardRows = [];
let monthlyLeaderboardRows = [];
const boardFor = (period) => (period === "month" ? monthlyLeaderboardRows : leaderboardRows);
/** This device's own replay per period, and the indexer's last matching answer per period. */
let localBoards = { month: [], all: [] };
let indexerBoards = {};
let boardsMonthStart = 0;
let lastIndexerLeaderboardFetch = 0;
let indexerLeaderboardSerial = 0;
const INDEXER_LEADERBOARD_MIN_MS = 20_000;
/** The leaderboard's stop on Chess's screen (K ChessHomeView `board`): "<kind>:<period>". */
let boardId = "duel:month"; // a board not offered (online chess off) reads as the first one there is
let active = false;            // the Chess screen is on
let pollTimer = null;
let fastPollTimer = null;
let tickTimer = null;
let unsubscribeHits = null;
let backfilled = false;
/** True once the arena's history has come back from the indexer (or there is none, or a few
 *  seconds passed). A join before that would pick a room from an empty view (iOS d2ab780). */
let historyReady = false;
let historyDeadline = 0;
let now = Date.now();
let lastError = "";
// The arena's error line clears itself after a few seconds (KaPlay 077d777); a token keeps an
// older timer from wiping a newer error.
const LAST_ERROR_SHOWN_MS = 3_000;
let lastErrorToken = 0;
const CLOCK_RAN_OUT_MESSAGE = "Your clock ran out before the move could be sent.";
function setLastError(message) {
  lastError = String(message || "");
  const token = ++lastErrorToken;
  if (!lastError) return;
  setTimeout(() => {
    if (token !== lastErrorToken || !lastError) return;
    lastError = "";
    if (active) render();
  }, LAST_ERROR_SHOWN_MS);
}
const pendingMoveGames = new Set();   // "<tournament>|<game>" sent and not yet seen back
/** When each pending move went out (wall ms): one the reducer still has not applied after
 *  T.PENDING_MOVE_TIMEOUT_MS stops showing as sending (iOS 4922804). */
const pendingMoveSentAt = new Map();
/** Our own arena rows (a move, join, claim, anything) applied at once with this device's clock and
 *  not yet seen on chain: txId -> when this device started waiting for it (wall ms). One the chain
 *  has not shown T.UNCONFIRMED_ROW_MS later is looked up and dropped if it never landed (iOS
 *  4922804 checkUnconfirmedServiceRows). Device-wide, like the rows; a reload restarts the wait,
 *  as the chain's answer may have come while the app was closed. */
const sentRows = new Map();
/** When a due row may next be looked up (wall ms): one still in a mempool, or one the REST API
 *  could not answer for, is asked about again later, not on every tick. */
const sentRowNextCheck = new Map();
let checkingSentRows = false;
/** When a claim was last posted for a game (wall ms). One is enough when it takes; one the chain
 *  voided or that failed to send goes again after T.CLAIM_RETRY_MS while the game is still
 *  undecided on chain (iOS 8d5f925). */
const claimedGames = new Map();
/** Games whose claim is being sent right now: a second Claim win tap (or the tick) sends nothing
 *  more until it is done. */
const claimsInFlight = new Set();
let queuedPublicRoomId = null;
// When the queued join was asked for (KaPlay 077d777): its seat's clock, for a seat that ran out.
let queuedAt = 0;
// How many more full rooms this tap may move past on its own (KaPlay da59726).
let autoRejoinsLeft = 0;
const MAX_AUTO_REJOINS = 2;
const MAX_ROOM_NUMBER = 1_000_000_000;
const MAX_ROOM_GAP = 1_000;
const ROOMS_UNCONFIRMED_MESSAGE = "The chess server is unreachable, so open rooms can't be confirmed. Try again when it's back.";
const FLAG_UNCONFIRMED_MESSAGE = "The chess server is unreachable and the network hasn't confirmed this yet. Try again in a moment.";
const CHAIN_READ_INTERVAL_MS = 10_000;
const RECENT_ANSWER_MS = 15_000;
/** How much of a margin past the flag a chain read needs before it can confirm the flag. */
const CHAIN_FLAG_MARGIN_MS = 5_000;
// When the newest indexer answer for the arena was asked for (wall ms).
let arenaIndexerAnsweredAt = 0;
// When the newest poll the indexer answered was asked for (wall ms): rows older than this that a
// newest-rows poll can't reach are paged in again (iOS da59726 indexerCoveredUntil).
let arenaCoveredUntil = 0;
// How far back the next poll has to page, or null when no repeat is owed.
let repageFloor = null;
// Moves on each time a repage is asked for: a crawl already running doesn't settle it.
let repageSerial = 0;
let lastGapRepageAt = 0;
// The start of the earliest game of this player's with a move missing here, from the last replay.
let gapSince = null;
/** Per game, the automatic claims of its flag: T.nextAutoClaim. */
const autoClaims = new Map();
// While the indexer is down, when each of this player's games last had its players read from the
// REST API (wall ms).
const chainReadAt = new Map();
let nextChainReadAt = 0;
const arenaServerDown = () => hasBroadcastIndexer() && isIndexerDown(getEndpoint("broadcastIndexer"));
const ROOM_FILLED_MESSAGE = "That room filled first. Tap Join to try the next one.";
/** A bot challenge link that came while this player was busy online (isBusyOnline): it waits
 *  until that is over and Chess's home is showing (iOS 4922804 ChessHomeView.takeChallenge). */
let heldBotChallenge = null;
/** An arcade challenge link held while a game is on (audit 2026-11-24 #11, K GamesView
 *  .takeArcadeChallenge): it opens once the round, the bot game or the online game is over. */
let heldArcadeChallenge = null;
/** The waiting room on screen (iOS 8d5f925 ChessWaitingRoomView): the reducer has shown this
 *  player seated there; their Leave went out; when it opened. */
let waitingWasSeated = false;
// The seat's expiry while it was shown (KaPlay 077d777): out before it, the join never landed.
let waitingSeatExpiry = null;
let waitingLeftByChoice = false;
let waitingAppearedAt = 0;
/** A join that never shows up (ignored, or never mined) does not hold the waiting room forever. */
const SEAT_WAIT_MS = 30_000;
/** What the game screen was last painted for: a flag decided on the clock re-paints it. */
let paintedGameState = "";
let joinFeeText = null;               // "0.0017 KAS" once estimated this session

// Navigation. mode: "duel" | "tournament". tab: play | active | finished.
// name "games": a card per game, where KaPlay opens (KaPlay 45f28d9). name "home": Chess.
// name "home" is Chess's screen with its leaderboard (K 518fdc8c: the separate leaderboard screens are gone).
// name "bots": Play > Bots (ui/chess-bots.js paints and drives its own screens).
// name "arcade": Snake, 2048 or Blocks (K 518fdc8c; ui/arcade.js paints and drives its own screens).
let view = { name: "games", mode: "duel", tab: "play", tournamentId: null, gameId: null };
let autoOpenedGameId = null;
let spectatorSwitchedFor = null;  // the player's game the board-watching spectator was sent to the bracket for
let selectedSquare = null;
let pendingPromotion = null;   // { from, to }
let busy = false;              // a join/create/leave in flight
// End-of-game flow: the burst over the board, then the result screen for the two players.
let endOverlayFor = null;      // "<tournament>|<game>" showing the overlay
let endHandledFor = null;
let recordBeforeEnd = null;    // the player's row as it stood while the game was on
let resultRevealed = false;
let resultRevealTimer = null;

const me = () => deps?.engine?.address || "";
const esc = (v) => deps.escapeHtml(String(v ?? ""));
/** Contact name, then .kachat name, then the shortened address - the app's rule, and the same
 *  for the player themselves (never "You"; iOS 30d0cca). */
const nameFor = (address) => (address ? deps.displayNameFor(address) : "unknown");
const avatarFor = (address, cls = "chess-t-avatar") => deps.avatarHtmlFor?.(address, cls) || "";
const keyOf = (tid, gid) => `${tid}|${gid}`;

// ---------------------------------------------------------------------------------------------
// Arena rows: cache, backfill, live scan
// ---------------------------------------------------------------------------------------------

/** Starts timing a row of ours applied with this device's clock (see sentRows). */
function trackSentRow(txId, sentAt) {
  sentRows.set(txId, sentAt);
}
/** The chain (a scanned block, the indexer or the REST API) showed the row. */
function confirmSentRow(txId) {
  sentRows.delete(txId);
  sentRowNextCheck.delete(txId);
}

function loadCache() {
  rows = new Map();
  sentRows.clear();
  sentRowNextCheck.clear();
  unverifiedCachedRows = [];
  try {
    const list = JSON.parse(localStorage.getItem(ARENA_CACHE_KEY) || "[]");
    const cutoff = Date.now() - ARENA_RETENTION_MS;
    for (const r of Array.isArray(list) ? list : []) {
      if (!r?.txId || Number(r.blockTime || 0) < cutoff) continue;
      const row = { txId: r.txId, senderAddress: r.senderAddress || "", content: r.content || "", blockTime: Number(r.blockTime) || 0, local: Boolean(r.local), verified: Boolean(r.verified) };
      // A row cached before DSK-045 may carry an impersonated sender: verify it before the
      // reducer sees it. This device's own sends are trusted - it signed them.
      if (row.verified || row.local) rows.set(r.txId, row);
      else unverifiedCachedRows.push(row);
      // A row of ours the chain had not shown yet: timed again from now (iOS 4922804
      // loadLocalStamps), so the indexer gets its chance to return it before it is looked up.
      if (row.local) trackSentRow(row.txId, Date.now());
    }
  } catch { rows = new Map(); unverifiedCachedRows = []; }
}
let saveTimer = null;
// Capped by size, whole rooms newest first, rooms with this device's unconfirmed rows always kept
// (T.arenaCacheRows; audit 2026-11-25 #10: 40k rows overran the browser's storage, and the failed
// write lost this device's own unconfirmed joins and moves with the rest). A write the storage
// refuses is tried again at half and a quarter of the size, then with only the rooms holding our
// own rows. The rows in memory are never touched, and the indexer refills older rooms.
function saveCache() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const all = [...rows.values()];
    for (const budget of [1, 0.5, 0.25, 0]) {
      try {
        const list = T.arenaCacheRows(all, {
          maxRows: Math.floor(T.ARENA_CACHE_MAX_ROWS * budget),
          maxChars: Math.floor(T.ARENA_CACHE_MAX_CHARS * budget),
          decode: rowMessage,
        });
        localStorage.setItem(ARENA_CACHE_KEY, JSON.stringify(list));
        return;
      } catch { /* quota: try smaller */ }
    }
  }, 500);
}

/** Merges VERIFIED indexer or scan rows (DSK-045: only `verifiedArenaRows` output and live
 *  block hits, which the engine verified, come here). A row this device sent was stamped with
 *  its own clock; the chain's block time replaces it when the scan or the indexer sees it
 *  (iOS 64aca7c). */
function mergeRows(list) {
  let changed = 0;
  for (const r of list || []) {
    if (!r?.txId || !r.senderAddress || !T.decodeMessage(r.content)) continue;
    const existing = rows.get(r.txId);
    const blockTime = Number(r.blockTime) || 0;
    if (existing && existing.blockTime === blockTime && !existing.local) continue;
    rows.set(r.txId, { txId: r.txId, senderAddress: r.senderAddress, content: r.content || "", blockTime, verified: true });
    confirmSentRow(r.txId); // the chain has it
    changed += 1;
  }
  if (changed) { saveCache(); reduceArena(); }
  return changed;
}

/**
 * Chess moves must not be impersonable (DSK-045). A `#chess-arena` post is unsigned, and an
 * indexer row names only the indexer's guess of its sender, so every indexer row is checked
 * against the chain before the reducer sees it: input 0's address (Kaspa REST API) must equal
 * output 0's, and that address becomes the sender; the text and block time are the chain's too
 * (audit 2026-11-25 #9). Rows already verified skip the lookup. Resolves `{ accepted, unknown }`; forged rows are dropped and logged
 * by the engine, unknown ones (REST had no answer yet) wait for a later poll.
 */
async function verifiedArenaRows(list) {
  const accepted = [];
  const ask = [];
  for (const r of list || []) {
    if (!r?.txId || !T.decodeMessage(r.content)) continue;
    const existing = rows.get(r.txId);
    // A row already verified keeps its own (chain) text and time: the indexer's copy of the
    // same txid is not believed over it. This device's own unconfirmed send (local, its own
    // clock) goes to the engine, which checks the indexer's text against what was sent and
    // takes the chain's block time (audit 2026-11-25 #9).
    if (existing?.verified) { accepted.push({ ...existing }); continue; }
    ask.push(r);
  }
  if (!ask.length) return { accepted, unknown: [] };
  if (typeof deps?.engine?.verifyBroadcastRows !== "function") return { accepted, unknown: ask };
  const result = await deps.engine.verifyBroadcastRows(ask, { channel: T.ARENA_CHANNEL });
  return { accepted: accepted.concat(result.accepted || []), unknown: result.unknown || [] };
}

/** Rows cached by an older build, verified once before they count (see loadCache). */
async function verifyCachedArenaRows() {
  if (!unverifiedCachedRows.length) return;
  const list = unverifiedCachedRows;
  unverifiedCachedRows = [];
  try {
    const { accepted, unknown } = await verifiedArenaRows(list);
    unverifiedCachedRows = unknown;
    mergeRows(accepted);
  } catch { unverifiedCachedRows = list; }
}

/** Rows a crawl couldn't verify, asked about again on each poll (verifyCachedArenaRows). */
function holdUnverifiedRows(list) {
  const held = new Set(unverifiedCachedRows.map((r) => r.txId));
  for (const r of list || []) {
    if (unverifiedCachedRows.length >= ARENA_MAX_UNVERIFIED) return;
    if (!held.has(r.txId)) { held.add(r.txId); unverifiedCachedRows.push(r); }
  }
}

let backfillInFlight = null;
function backfill(opts = {}) {
  // One crawl at a time: the 8 s and 2 s polls must not each start a 20-page walk.
  if (backfillInFlight) return backfillInFlight;
  backfillInFlight = backfillNow(opts).finally(() => { backfillInFlight = null; });
  return backfillInFlight;
}
/** The next poll pages the arena back to `since`: rows may be missing (iOS da59726 requestRepage).
 *  A crawl already going over the whole window, or to an older point, is left to go there. Until
 *  it's done no answer counts as fresh. */
function requestRepage(since) {
  if (backfilled && repageFloor === null) { repageFloor = since; repageSerial += 1; }
  else if (repageFloor !== null && since < repageFloor) { repageFloor = since; repageSerial += 1; }
  arenaIndexerAnsweredAt = 0;
}
/** A game of this player's has a later move than its board reached: a row before it is missing. */
function repageForGapIfDue() {
  const at = Date.now();
  if (gapSince === null || at - lastGapRepageAt < T.GAP_REPAGE_GAP_MS) return;
  lastGapRepageAt = at;
  requestRepage(gapSince - T.REPAGE_MARGIN_MS);
}
async function backfillNow({ full = false } = {}) {
  await verifyCachedArenaRows();
  if (!hasBroadcastIndexer()) { historyReady = true; return; }
  const askedAt = Date.now();
  // The polls stopped for a while: the rows since then may be past what the newest page holds.
  if (backfilled && arenaCoveredUntil > 0 && askedAt - arenaCoveredUntil > T.POLL_LAPSE_MS) requestRepage(arenaCoveredUntil - T.REPAGE_MARGIN_MS);
  repageForGapIfDue();
  const serial = repageSerial;
  const wholeWindow = full || !backfilled;
  // A whole-window crawl that failed part way resumes from where it got to (KaPlay 077d777).
  let before = wholeWindow ? backfillResumeBefore : null;
  let pagedAny = false;
  try {
    const cutoff = Math.max(askedAt - ARENA_RETENTION_MS, wholeWindow ? 0 : repageFloor ?? 0);
    const pages = wholeWindow || repageFloor !== null ? 20 : 1;
    for (let page = 0; page < pages; page += 1) {
      // An incremental poll needs only the newest rows; the full walk pages 500 at a time.
      const result = await fetchBroadcastHistory({ channel: T.ARENA_CHANNEL, limit: pages === 1 ? 100 : 500, before });
      // Not trusted as served: the sender is verified against the chain first (DSK-045).
      const { accepted, unknown } = await verifiedArenaRows(result.messages);
      mergeRows(accepted);
      // The REST API had no answer yet: past the newest page no poll would serve these again.
      if (pages > 1) holdUnverifiedRows(unknown);
      if (page === 0 && before == null) arenaCoveredUntil = askedAt;
      pagedAny = true;
      if (!result.hasMore || !result.messages?.length) break;
      const oldest = result.messages.reduce((min, m) => Math.min(min, Number(m.blockTime) || Infinity), Infinity);
      if (!Number.isFinite(oldest) || oldest < cutoff) break;
      before = oldest;
    }
    backfilled = true;
    backfillResumeBefore = null;
    backfillEmptyFailures = 0;
    // Asked for again while this ran (a merge above can find a gap): the next poll does that one.
    if (repageSerial === serial) {
      repageFloor = null;
      // Rows up to the moment it was asked are in, once any paging due has finished (iOS da59726).
      arenaIndexerAnsweredAt = askedAt;
    }
    if (!historyReady) { historyReady = true; render(); }
  } catch (error) {
    // The indexer may not track the arena yet (CHESS_TOURNAMENTS.md §6): the lobby then shows
    // what this device scanned itself.
    deps.appendEngineLog?.(`Chess arena backfill failed: ${error.message}`);
    // The pages already merged stay, and the crawl picks up from its cursor (KaPlay 077d777). A
    // failing deep page mustn't hold the lobby on "Loading rooms" or flap: after three attempts
    // that paged nothing the history counts as done, with a gap at its old end.
    if (wholeWindow) {
      if (pagedAny) { backfillResumeBefore = before; backfillEmptyFailures = 0; }
      else backfillEmptyFailures += 1;
      if (backfillEmptyFailures >= 3) {
        deps.appendEngineLog?.("Chess arena: older history couldn't be read; the rooms show what's in");
        backfilled = true;
        backfillResumeBefore = null;
        backfillEmptyFailures = 0;
        if (!historyReady) { historyReady = true; render(); }
      }
    }
  }
}
let backfillResumeBefore = null;
let backfillEmptyFailures = 0;

function handleHits(hits) {
  // Live hits arrive with the sender already verified by the engine (DSK-045).
  // Only a row still on this device's clock takes the stream's time: a transaction can sit in
  // several parallel blocks, and the indexer's time is the one every device ends up with (KaPlay
  // da59726). A new row, or one of ours, comes through.
  const mine = (hits || []).filter((h) => h?.channel === T.ARENA_CHANNEL && (!rows.has(h.txId) || rows.get(h.txId).local));
  if (mine.length) mergeRows(mine);
}

function reduceArena() {
  try { reduceArenaNow(); }
  catch (error) { deps?.appendEngineLog?.(`Chess arena skipped a bad state: ${error?.message || error}`); }
}
// Room by room, replaying only the rooms whose rows changed (audit 2026-11-25 #16); the result is
// the same as T.reduce(T.orderingLocalStamps(...)) over every row (tools/test-chess-audit-2026-11-25.mjs).
const reduceArenaRooms = T.createIncrementalReducer();
// Each row's decoded message, kept per row object (a changed row is a new object), so an unchanged
// row hands the reducer the same message and its room is not replayed.
const decodedRowMessages = new WeakMap();
function rowMessage(r) {
  if (decodedRowMessages.has(r)) return decodedRowMessages.get(r);
  const message = T.decodeMessage(r.content);
  decodedRowMessages.set(r, message);
  return message;
}
function reduceArenaNow() {
  const events = [];
  const localStamps = new Set();
  for (const r of rows.values()) {
    const message = rowMessage(r);
    if (!message) continue;
    events.push({ txId: r.txId, sender: r.senderAddress, blockTime: r.blockTime, message });
    if (r.local) localStamps.add(r.txId);
  }
  // Our own moves still on this device's clock sit between their game's moves by ply (iOS
  // 8d5f925): this view only, the chain's times replace them when they land.
  tournaments = reduceArenaRooms(events, localStamps);
  recomputeLocalBoards();
  const my = me();
  gapSince = my ? T.earliestArenaGap(events, tournaments, my, Date.now()) : null;
  repageForGapIfDue();
  // Asked to join a public room that filled first: queue into the next one, once.
  if (queuedPublicRoomId && my) {
    const room = tournaments[queuedPublicRoomId];
    if (room && T.isFull(room) && !room.players.includes(my)) {
      const wasDuel = T.duelNumber(queuedPublicRoomId) !== null;
      queuedPublicRoomId = null;
      // Bounded per tap (KaPlay da59726): a join can never turn into spending nobody asked for.
      if (autoRejoinsLeft > 0) {
        autoRejoinsLeft -= 1;
        joinPublicRoom(wasDuel, { automatic: true }).catch(() => {});
      } else deps.showToast?.(ROOM_FILLED_MESSAGE);
    } else if (room?.players.includes(my)) {
      // Kept until the room is under way and the join is the chain's own row (KaPlay 077d777): a
      // join still on this device's clock can still be dropped, and the queue then moves on.
      const joinStillLocal = [...rows.values()].some((r) => r.local && r.senderAddress === my
        && (() => { const m = T.decodeMessage(r.content); return m?.a === "join" && m.t === queuedPublicRoomId; })());
      if (T.tournamentStatus(room) === "open") {
        // waiting: a seat that ran out before anyone came ends the queue
        const expiry = T.seatExpiry(room, my);
        const ranOut = expiry != null && expiry - T.SEAT_TTL_MS >= queuedAt - 60_000
          ? expiry <= Date.now()
          : Date.now() - queuedAt > T.SEAT_TTL_MS;
        if (ranOut) { queuedPublicRoomId = null; queuedAt = 0; autoRejoinsLeft = 0; }
      } else if (!joinStillLocal) {
        queuedPublicRoomId = null;
        queuedAt = 0;
      }
    }
  }
  // A move of ours that the chain now shows is no longer pending.
  for (const key of [...pendingMoveGames]) {
    const [tid, gid] = key.split("|");
    const game = tournaments[tid]?.games[gid];
    if (!game) continue;
    if (!(T.playerToMove(game) === my && !game.winner)) pendingMoveGames.delete(key);
  }
  for (const key of [...pendingMoveSentAt.keys()]) if (!pendingMoveGames.has(key)) pendingMoveSentAt.delete(key);
  if (active) {
    rememberRecord();
    render();
    // A seat or a started game that lands from the chain while the kind screen is up.
    showWaitingRoomIfSeated();
    autoOpenMyGameIfNeeded();
    gameEndedIfNeeded();
  }
}

// ---------------------------------------------------------------------------------------------
// Leaderboards: this month and all time (iOS 77d6038, ONLINE_CHESS.md §6)
// ---------------------------------------------------------------------------------------------

function recomputeLocalBoards() {
  const nowMs = Date.now();
  boardsMonthStart = T.utcMonthStartMs(nowMs);
  const all = Object.values(tournaments);
  for (const period of T.LEADERBOARD_PERIODS) localBoards[period] = T.leaderboard(all, T.periodSinceMs(period, nowMs));
  return publishBoards();
}

/** Both periods' boards from this device's replay and the indexer's (T.mergedLeaderboard: per
 *  player the larger figure, an indexer board for another window ignored). True if either
 *  changed. */
function publishBoards() {
  const nowMs = Date.now();
  const all = T.mergedLeaderboard(localBoards.all, indexerBoards.all, "all", nowMs);
  const month = T.mergedLeaderboard(localBoards.month, indexerBoards.month, "month", nowMs);
  const changed = JSON.stringify(all) !== JSON.stringify(leaderboardRows) || JSON.stringify(month) !== JSON.stringify(monthlyLeaderboardRows);
  leaderboardRows = all;
  monthlyLeaderboardRows = month;
  return changed;
}

/** GET /chess/leaderboard?period=month|all on the arena's indexer (ONLINE_CHESS.md §6). At most
 *  every 20 s unless forced; any failure leaves this device's own boards in place. A newer call
 *  supersedes one still in flight. */
function refreshIndexerLeaderboards({ force = false } = {}) {
  if (!force && lastIndexerLeaderboardFetch && Date.now() - lastIndexerLeaderboardFetch < INDEXER_LEADERBOARD_MIN_MS) return;
  const base = String(getEndpoint("broadcastIndexer") || "").trim().replace(/\/+$/, "");
  if (!base) return;
  lastIndexerLeaderboardFetch = Date.now();
  const serial = ++indexerLeaderboardSerial;
  (async () => {
    for (const period of T.LEADERBOARD_PERIODS) {
      let board = null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const url = new URL(`${base}/chess/leaderboard`);
        url.searchParams.set("period", period);
        url.searchParams.set("limit", "1000");
        const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
        if (response.ok) board = T.indexerLeaderboardBoard(await response.json(), period);
      } catch { board = null; }
      finally { clearTimeout(timer); }
      if (serial !== indexerLeaderboardSerial) return;
      if (!board) continue;
      indexerBoards[period] = board;
      if (publishBoards() && active) { rememberRecord(); render(); }
    }
  })().catch(() => {});
}

/** The 1st of the month (UTC) came while Chess was up: a new month board. */
function checkMonthRollover() {
  if (!T.monthRolledOver(boardsMonthStart, Date.now())) return;
  recomputeLocalBoards();
  refreshIndexerLeaderboards({ force: true });
  if (active) render();
}

// ---------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------

/** The room to queue into: the lowest-numbered public room of that kind still waiting for
 *  players; when none is, one past the highest room this device knows (iOS d2ab780). */
function currentRoomNumber(numberOf, idOf) {
  // Anyone can write any room id, so only a room's canonical id counts (duel-01 is not room 1),
  // nothing past 1,000,000,000, and of the runs of numbers near each other only the longest, the
  // real queue: a stray duel-900000 can't move it (KaPlay da59726).
  const rooms = [];
  for (const room of Object.values(tournaments)) {
    const number = numberOf(room.id);
    if (number === null || number > MAX_ROOM_NUMBER || idOf(number) !== room.id) continue;
    rooms.push({ number, open: T.tournamentStatus(room) === "open" && !T.isFull(room) });
  }
  rooms.sort((a, b) => a.number - b.number);
  let best = [];
  let start = 0;
  rooms.forEach((room, index) => {
    if (index + 1 === rooms.length || rooms[index + 1].number - room.number > MAX_ROOM_GAP) {
      if (index + 1 - start > best.length) best = rooms.slice(start, index + 1);
      start = index + 1;
    }
  });
  return best.find((room) => room.open)?.number ?? ((best.at(-1)?.number ?? 0) + 1);
}
const currentPublicRoomId = () => T.publicId(currentRoomNumber(T.publicNumber, T.publicId));
const currentDuelRoomId = () => T.duelId(currentRoomNumber(T.duelNumber, T.duelId));

function myPrivate(duel) {
  const my = me();
  if (!my) return [];
  return Object.values(tournaments)
    .filter((t) => !T.isPublicId(t.id) && T.isDuel(t) === duel && (T.tournamentStatus(t) === "open" || T.isInPlay(t, now)) && t.players.includes(my))
    .sort((a, b) => b.createdAt - a.createdAt);
}
/** Rooms with a game still being played. A live room whose clocks have all run out with no
 *  claim posted is not one of them (T.flaggedSide). */
function liveTournaments() {
  return Object.values(tournaments).filter((t) => T.isInPlay(t, now)).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}
/** Finished on the chain, or finished on the clock with the claim still to come. */
function finishedTournaments() {
  return Object.values(tournaments)
    .filter((t) => T.tournamentStatus(t) === "finished" || (T.tournamentStatus(t) === "live" && !T.isInPlay(t, now)))
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}
/** The tournament this player is in that is not over. A waiting seat that has expired does
 *  not count: the player is free to join elsewhere. */
function myActiveTournament() {
  const my = me();
  if (!my) return null;
  return Object.values(tournaments)
    .filter((t) => T.isStillPlaying(t, my, now) || (T.tournamentStatus(t) === "open" && T.isSeated(t, my, now)))
    .sort((a, b) => b.createdAt - a.createdAt)[0] || null;
}

// ---------------------------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------------------------

/** An arena join is a fixed-size payload, so one estimate serves the whole session:
 *  "Join (Fee: 0.0017 KAS)" (iOS 3076f66 / 8e98503). */
async function estimateJoinFee() {
  if (joinFeeText || !deps.estimateFeeKas) return;
  try {
    const bytes = broadcastPayloadBytes(T.ARENA_CHANNEL, T.encodeMessage(T.messages.join("abcdefgh")));
    const fee = await deps.estimateFeeKas(bytes, { singleInput: true });
    if (fee == null) return;
    joinFeeText = `${Number(fee).toFixed(4)} ${KAS_UNIT}`;
    render();
  } catch { /* the label falls back to "Join" */ }
}
const joinLabel = () => (joinFeeText ? `Join (Fee: ${joinFeeText})` : "Join");

// ---------------------------------------------------------------------------------------------
// Actions (each one a broadcast transaction)
// ---------------------------------------------------------------------------------------------

/** One broadcast transaction, with the retries a fast sequence of sends needs: the change of the
 *  previous transaction is not spendable until it is mined, so a move sent within a second of
 *  the last one can hit "no spendable UTXO" - the same retry KaPosts threads use. Only that kind
 *  of error is retried (T.isRetryableSendError): no KAS on the chatting address fails at once with
 *  its message (iOS 8d5f925). A send whose outcome is unknown (SEND_OUTCOME_UNKNOWN) is never
 *  retried: it counts as sent until the chain settles it (iOS 4922804). */
/** `stillWanted()`: asked before every attempt, retries too - a move whose player's clock ran out
 *  meanwhile isn't sent (KaPlay 077d777). */
async function send(message, { stillWanted = null } = {}) {
  if (deps.isChattingBalanceZero?.()) { deps.showFundingGate?.(); return false; }
  const content = T.encodeMessage(message);
  const sender = me();
  let attempt = 0;
  // Applied at once with this device's clock; the chain's row replaces the time when it lands,
  // and one it never shows is looked up after T.UNCONFIRMED_ROW_MS (dropUnconfirmedRowsIfDue).
  const keep = (txid) => {
    rows.set(txid, { txId: txid, senderAddress: sender, content, blockTime: Date.now(), local: true });
    trackSentRow(txid, Date.now());
    saveCache();
    lastError = "";
    reduceArena();
    // Sent, but another account came on meanwhile: nothing that follows a send (a waiting room
    // to open, a queue, leaving the board) is for that one.
    return me() === sender;
  };
  for (;;) {
    if (stillWanted && !stillWanted()) {
      setLastError(CLOCK_RAN_OUT_MESSAGE);
      render();
      return false;
    }
    try {
      // One input, like every arena send on the phones: the fee is the one the Join button showed.
      return keep(await sendBroadcastMessage({ engine: deps.engine, channel: T.ARENA_CHANNEL, content, feeKas: "0", singleInput: true, expectedSender: sender }));
    } catch (error) {
      // A node may hold it (SEND_OUTCOME_UNKNOWN): kept as sent - a move's ply stays taken - and
      // the unconfirmed-row check settles it: the chain shows it, or it is dropped (iOS 4922804).
      // Never sent again blind. Its coins are held by the engine meanwhile.
      const unknownTxid = T.sendOutcomeUnknownTxid(error);
      if (unknownTxid) {
        deps.appendEngineLog?.(`Chess send ${unknownTxid} outcome unknown: kept until the chain settles it`);
        return keep(unknownTxid);
      }
      attempt += 1;
      // A switched account: nothing more goes out for the old one.
      if (me() !== sender) return false;
      if (attempt > SEND_ATTEMPTS || !T.isRetryableSendError(error)) {
        setLastError(T.friendlySendErrorMessage(error));
        deps.appendEngineLog?.(`Chess send failed: ${error?.message || String(error)}`);
        deps.showToast?.(lastError);
        render();
        return false;
      }
      await new Promise((resolve) => window.setTimeout(resolve, SEND_RETRY_MS));
      if (me() !== sender) return false;
    }
  }
}

/** Joins the public room taking players now. The freshest shared view first - whatever the
 *  indexer holds this second is what every other device is choosing from - then the room. A
 *  seat that ran out is still in the player list until the next join drops it, so "already
 *  in" means seated NOW (iOS b552d7d). */
/** Whether the rooms here are the indexer's as of just now. One failed request isn't an outage: it's
 *  tried again, and an answer from the last few seconds stands (iOS da59726). */
async function arenaViewIsConfirmed() {
  if (!hasBroadcastIndexer()) return true;
  const askedAt = Date.now();
  await backfill({ full: !backfilled });
  if (arenaIndexerAnsweredAt >= askedAt) return true;
  if (!arenaServerDown()) {
    await new Promise((resolve) => setTimeout(resolve, 800));
    const retriedAt = Date.now();
    await backfill({ full: !backfilled });
    if (arenaIndexerAnsweredAt >= retriedAt) return true;
  }
  return Date.now() - arenaIndexerAnsweredAt < RECENT_ANSWER_MS;
}

/** Whether the chain has been read since this flag: the moves here can be behind (just opened, or
 *  the indexer down), and a clock judged from those says nothing (iOS da59726). */
function flagIsConfirmed(t, game, flag) {
  if (!hasBroadcastIndexer()) return true;
  if (arenaIndexerAnsweredAt >= flag + 1_500) return true;
  return (chainReadAt.get(keyOf(t.id, game.id)) || 0) >= flag + CHAIN_FLAG_MARGIN_MS;
}

/** One player's arena rows for a tournament from the Kaspa REST API, the sender verified as for
 *  indexer rows (DSK-045). True when REST answered. */
async function readArenaFromChain(tournamentId, player, since) {
  let transactions;
  try { transactions = await chainHistory.chainTransactions(player, since); } catch { return false; }
  const accepted = [];
  for (const tx of transactions) {
    let text = "";
    try { text = new TextDecoder().decode(Uint8Array.from(tx.payloadHex.match(/../g) || [], (pair) => parseInt(pair, 16))); } catch { continue; }
    const parsed = parseBroadcastPayload(text);
    if (parsed?.channel !== T.ARENA_CHANNEL || T.decodeMessage(parsed.content)?.t !== tournamentId) continue;
    const shape = restBroadcastSenderShape(tx.raw);
    const judged = judgeBroadcastSender(shape.inputAddress, shape.outputAddress);
    if (judged.verdict !== BROADCAST_SENDER.VERIFIED) continue;
    accepted.push({ txId: tx.txId, senderAddress: judged.senderAddress, content: parsed.content, blockTime: tx.blockTime });
  }
  if (accepted.length) mergeRows(accepted);
  return true;
}

/** The indexer is down: this player's flagged games from the two players' addresses. It fills in
 *  what the block stream missed, and is what lets a timeout claim go out (iOS da59726). */
async function readMyGamesFromChainIfDue() {
  const my = me();
  if (!my || !arenaServerDown() || Date.now() < nextChainReadAt) return;
  nextChainReadAt = Date.now() + CHAIN_READ_INTERVAL_MS;
  for (const t of Object.values(tournaments)) {
    if (T.tournamentStatus(t) !== "live") continue;
    for (const game of Object.values(t.games)) {
      const mine = T.colorOf(game, my);
      const flag = T.flagAt(game);
      if (!mine || flag == null || !T.autoClaimDue(flag, Date.now())) continue;
      const askedAt = Date.now();
      const answered = await readArenaFromChain(t.id, T.addressOf(game, Chess.opposite(mine)), game.startedAt);
      await readArenaFromChain(t.id, my, game.startedAt);
      if (me() !== my) return; // switched meanwhile: nothing more is this account's
      if (answered) chainReadAt.set(keyOf(t.id, game.id), askedAt);
    }
  }
}

async function joinPublicRoom(duel, { automatic = false } = {}) {
  const my = me();
  if (!my) return false;
  if (!historyReady) { deps.showToast?.("Still loading the rooms - try again in a moment."); return false; }
  if (!automatic) autoRejoinsLeft = MAX_AUTO_REJOINS;
  // Picks a room from the shared view, as of just now: never from what this device last saw.
  if (!(await arenaViewIsConfirmed())) { deps.showToast?.(ROOMS_UNCONFIRMED_MESSAGE); return false; }
  // The account may have changed while the rooms loaded (iOS 8d5f925).
  if (me() !== my) return false;
  const id = duel ? currentDuelRoomId() : currentPublicRoomId();
  const busyIn = myActiveTournament();
  if (busyIn) {
    deps.showToast?.(T.tournamentStatus(busyIn) === "open" ? `You're already waiting in ${busyIn.name}.` : `You're still playing in ${busyIn.name}.`);
    return false;
  }
  const room = tournaments[id];
  if (room && T.isSeated(room, my, now)) { deps.showToast?.("You're already in this room."); return false; }
  queuedPublicRoomId = id;
  queuedAt = Date.now();
  // A join that did not go out queues nothing: the next room must not be joined for it (iOS
  // 8d5f925) - unless the queue has already moved on to another room while it was being sent
  // (iOS 4922804).
  const ok = await send(T.messages.join(id));
  if (!ok && queuedPublicRoomId === id) { queuedPublicRoomId = null; queuedAt = 0; }
  return ok;
}

/** The create alert (iOS ChessTournamentsView): for a tournament the Creator code, Cancel or
 *  Create; Create reads "Creating…" while the transaction goes out. Rooms get automatic names
 *  (KaPlay 45f28d9). `onCreate(code)` runs the send; the dialog closes when it is done. */
function createPrivateDialog(duel, onCreate) {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "modal-backdrop app-dialog-backdrop";
    host.innerHTML = `
      <form class="contact-modal app-dialog" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div><h2>${esc(duel ? "Create a private 1v1" : "Create a private tournament")}</h2></div>
          <button class="modal-close" type="button" data-chess-t-dialog-cancel aria-label="Close">×</button>
        </div>
        <p class="field-hint">${esc(duel
          ? "You get a code to share with the person you want to play. The game starts when they join. Creating it is one transaction."
          : "You take the first seat and get a code to share. It starts when eight players have joined. Creating it is one transaction.")}</p>
        <div class="portfolio-editor-body">
          ${duel ? "" : `<label class="portfolio-editor-field"><input type="text" name="code" placeholder="Creator code" aria-label="Creator code" maxlength="64" autocomplete="off" /></label>`}
        </div>
        <div class="modal-actions">
          <button class="secondary-button" type="button" data-chess-t-dialog-cancel>Cancel</button>
          <button class="primary-button" type="submit">Create</button>
        </div>
      </form>`;
    document.body.appendChild(host);
    const form = host.querySelector("form");
    let creating = false;
    const close = () => { host.remove(); resolve(); };
    host.addEventListener("mousedown", (event) => { if (event.target === host && !creating) close(); });
    host.addEventListener("click", (event) => { if (event.target.closest("[data-chess-t-dialog-cancel]") && !creating) close(); });
    host.addEventListener("keydown", (event) => { if (event.key === "Escape" && !creating) close(); });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (creating) return;
      creating = true;
      const button = form.querySelector('button[type="submit"]');
      button.textContent = "Creating…";
      button.disabled = true;
      Promise.resolve(onCreate(String(form.elements.code?.value || "")))
        .catch(() => {})
        .finally(close);
    });
    (form.elements.code || form.querySelector('button[type="submit"]'))?.focus();
  });
}

async function createPrivate(duel) {
  let createdId = null;
  await createPrivateDialog(duel, async (code) => {
    const id = T.newPrivateId();
    let message;
    if (duel) message = T.messages.createDuel(id, T.PRIVATE_DUEL_NAME);
    else {
      // Checked before anything is sent (iOS createPrivateTournament).
      if (T.createKey(code, "check") !== T.createKey(T.PRIVATE_CREATE_CODE, "check")) { deps.showToast?.("That creator code is not right."); return; }
      message = T.messages.create(id, T.PRIVATE_TOURNAMENT_NAME, code);
    }
    busy = true; render();
    const ok = await send(message);
    busy = false;
    if (ok) createdId = id;
  });
  // The creator holds the first seat: straight into the waiting room.
  if (createdId) openWaitingRoom(createdId); else render();
}

async function joinPrivate() {
  const raw = await promptDialog({ title: "Join with a code", message: `The eight-character code the creator shared. Joining is one transaction (fee: ${joinFeeText || "--"}).`, label: "Code", initial: "", confirmLabel: "Join", maxLength: 64 });
  if (!raw) return;
  const id = String(raw).trim().toLowerCase();
  const t = tournaments[id];
  if (!t || T.isPublicId(id)) {
    deps.showToast?.("No open tournament with that code. Codes are eight characters; the tournament must exist and still have seats.");
    return;
  }
  if (T.tournamentStatus(t) !== "open") { deps.showToast?.("That tournament has already started."); return; }
  busy = true; render();
  const ok = await joinTournament(t);
  busy = false;
  if (ok) openWaitingRoom(id); else render();
}

/** True when the player is seated or the join went out; false (with a toast) when nothing was
 *  sent. Already seated opens the room quietly (iOS 8d5f925 join). */
async function joinTournament(t) {
  const my = me();
  if (!my || T.tournamentStatus(t) !== "open") return false;
  if (T.isSeated(t, my, now)) return true;
  const busyIn = myActiveTournament();
  if (busyIn && busyIn.id !== t.id) {
    deps.showToast?.(T.tournamentStatus(busyIn) === "open" ? `You're already waiting in ${busyIn.name}.` : `You're still playing in ${busyIn.name}.`);
    return false;
  }
  if (T.isPublicId(t.id) && arenaServerDown()) { deps.showToast?.(ROOMS_UNCONFIRMED_MESSAGE); return false; }
  return send(T.messages.join(t.id));
}

/** Gives the seat back while the room is still waiting (one transaction). Asks first. */
async function leaveTournament(t) {
  const my = me();
  if (!my || T.tournamentStatus(t) !== "open" || !T.isSeated(t, my, now)) return false;
  const ok = await confirmDialog({
    title: "Leave the queue?",
    message: "Leaving means you will no longer be searching for another player. Leaving is one transaction; you can join again any time.",
    confirmLabel: "Leave", cancelLabel: "Keep waiting", destructive: true,
  });
  if (!ok) return false;
  // leaving ends the queue and its automatic rejoins (KaPlay 077d777)
  queuedPublicRoomId = null;
  queuedAt = 0;
  autoRejoinsLeft = 0;
  busy = true; render();
  const sent = await send(T.messages.leave(t.id));
  busy = false;
  // The waiting room reads "Leaving…" until the chain shows the seat given back (iOS 8d5f925).
  if (sent && view.name === "waiting" && view.tournamentId === t.id) waitingLeftByChoice = true;
  render();
  checkWaitingRoom();
  return sent;
}

/** A draw's reason as the result line says it (KaPlay 077d777): "the fifty-move rule", the others as
 *  they are; "" for none. */
function drawReasonText(reason) {
  const text = String(reason || "").trim();
  return text === "fifty-move rule" ? "the fifty-move rule" : text;
}

async function cancelTournament(t) {
  if (t.creator !== me() || T.tournamentStatus(t) !== "open") return;
  const ok = await confirmDialog({ title: "Cancel this tournament?", message: "Everyone who joined is released. This is one transaction.", confirmLabel: "Cancel tournament", cancelLabel: "Keep it", destructive: true });
  if (ok) await send(T.messages.cancel(t.id));
}

/** Plays a move if it is ours to make and legal; the board shows it as pending until the chain
 *  returns it. */
async function play(t, game, mv) {
  const my = me();
  const key = keyOf(t.id, game.id);
  // Not once the clock has decided it: a move after the flag is void on chain (iOS 4922804). Nor once
  // this player's own clock reads zero: isDecided allows the chain's 3 s of slack, and a move in
  // that slack went out and was void (KaPlay 077d777).
  const clockLeft = (g) => T.remainingMs(g, T.colorOf(g, my), Date.now()) > 0;
  if (!my || T.playerToMove(game) !== my || T.isDecided(game, Date.now()) || !clockLeft(game) || pendingMoveGames.has(key)) return;
  if (!Chess.isLegalMove(game.board, mv)) return;
  const normalized = Chess.normalizingPromotion(game.board, mv);
  pendingMoveGames.add(key);
  render();
  const stillWanted = () => {
    const current = tournaments[t.id]?.games?.[game.id];
    return Boolean(current) && !T.isDecided(current, Date.now()) && clockLeft(current);
  };
  const sent = await send(T.messages.move(t.id, game.id, game.moves.length + 1, Chess.algebraic(normalized.from), Chess.algebraic(normalized.to), normalized.promotion ? Chess.promotionLetter(normalized.promotion) : null), { stillWanted });
  // Another account now: its state was reset, nothing of this one's is kept (iOS 8d5f925).
  if (me() !== my) return;
  if (sent) {
    // Timed from the moment it went out, if the chain has not shown it already (iOS 8d5f925).
    if (pendingMoveGames.has(key)) pendingMoveSentAt.set(key, Date.now());
  } else {
    pendingMoveGames.delete(key);
    pendingMoveSentAt.delete(key);
    render();
  }
}

/** A move the reducer never applied (it came too late for the clock, say): the board stops saying
 *  "Sending your move…" (iOS 4922804 expirePendingMoves). One the network dropped is
 *  dropUnconfirmedRowsIfDue's. */
function expirePendingMoves() {
  let expired = false;
  for (const [key, sentAt] of [...pendingMoveSentAt]) {
    if (now - sentAt <= T.PENDING_MOVE_TIMEOUT_MS) continue;
    pendingMoveSentAt.delete(key);
    pendingMoveGames.delete(key);
    setLastError(T.PENDING_MOVE_EXPIRED_MESSAGE);
    expired = true;
  }
  if (expired && active) render();
}

/** The REST API's view of one of our arena transactions (8 s at most): see
 *  T.transactionLookupFromRest. */
async function lookUpArenaTransaction(txId) {
  const base = String(getEndpoint("kaspaApi") || "").trim().replace(/\/+$/, "");
  if (!base || typeof fetch !== "function") return { status: "unanswered" };
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), 8_000);
  try {
    const response = await fetch(`${base}/transactions/${encodeURIComponent(txId)}?inputs=false&outputs=false&resolve_previous_outpoints=no`, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller?.signal });
    const json = response.status === 200 ? await response.json().catch(() => null) : null;
    return T.transactionLookupFromRest(response.status, json);
  } catch {
    return { status: "unanswered" };
  } finally {
    clearTimeout(timer);
  }
}
async function isInMempool(txId) {
  try { return (await deps.engine?.getMempoolEntry?.(txId)) != null; } catch { return false; }
}
/** Whether this account's coins include one of `txId`'s outputs (it landed), or null when no node
 *  could be asked (KaPlay 077d777). */
async function ownsOutputOf(txId, address) {
  if (!address || typeof deps.engine?.getUtxosWithCovenants !== "function") return null;
  try {
    const entries = await deps.engine.getUtxosWithCovenants([address]);
    return (entries || []).some((entry) => String(entry?.outpoint?.transactionId || "").toLowerCase() === String(txId).toLowerCase());
  } catch { return null; }
}

/**
 * Our own arena rows the network never took (T.UNCONFIRMED_ROW_MS) stop counting on this device:
 * the row goes and the board is the chain's again - a dropped move is the player's to play again,
 * and a timeout claim the board was waiting on goes out after all (iOS 4922804
 * dropUnconfirmedRowsIfDue / checkUnconfirmedServiceRows). Only once the arena's history is in,
 * so a row the chain showed while the app was closed is found there first. One at a time; a row
 * the chain shows later comes back with its block time and counts again (mergeRows).
 */
async function dropUnconfirmedRowsIfDue() {
  if (!historyReady || checkingSentRows || !sentRows.size) return;
  const started = Date.now();
  const due = T.unconfirmedRowsDue(sentRows, sentRowNextCheck, started);
  if (!due.length) return;
  checkingSentRows = true;
  const dropped = [];
  let changed = false;
  try {
    for (const txId of due) {
      const sentAt = sentRows.get(txId);
      const lookup = await lookUpArenaTransaction(txId);
      // The chain showed it while the look-up ran.
      if (!sentRows.has(txId)) continue;
      const inMempool = lookup.status === "notAccepted" ? await isInMempool(txId) : false;
      if (!sentRows.has(txId)) continue;
      const owned = lookup.status === "notAccepted" && !inMempool ? await ownsOutputOf(txId, rows.get(txId)?.senderAddress || me()) : false;
      if (!sentRows.has(txId)) continue;
      const verdict = T.unconfirmedRowVerdict({ lookup, inMempool, owned, sentAt, now: started });
      if (verdict === "later") { sentRowNextCheck.set(txId, Date.now() + T.UNCONFIRMED_RECHECK_MS); continue; }
      if (verdict === "laterAtGrace") {
        // asked again just after the REST grace ends, so the drop lands at it, not up to 15 s late
        const atGrace = sentAt + T.unconfirmedRestLagGrace() + 1_000;
        sentRowNextCheck.set(txId, Math.max(Date.now() + 1_000, Math.min(Date.now() + T.UNCONFIRMED_RECHECK_MS, atGrace)));
        continue;
      }
      confirmSentRow(txId);
      const row = rows.get(txId);
      if (!row?.local) continue; // the chain's copy landed meanwhile
      if (verdict === "confirm") {
        // Accepted: it carries the block's time now, like a row the scan or the indexer returned.
        rows.set(txId, { ...row, blockTime: lookup.blockTime || row.blockTime, local: false, verified: true });
        changed = true;
        continue;
      }
      dropped.push(row);
      deps.appendEngineLog?.(`Chess arena tx ${txId} never reached the chain: dropped`);
    }
  } finally {
    checkingSentRows = false;
  }
  if (!changed && !dropped.length) return;
  const my = me();
  // A move the board had applied, or anything else (a join, a claim) - said before the rows go.
  const appliedMoves = new Set(Object.values(tournaments).flatMap((t) => Object.values(t.games).flatMap((g) => g.moves.map((m) => m.txId))));
  let mineDropped = null;
  for (const row of dropped) {
    rows.delete(row.txId);
    const message = T.decodeMessage(row.content);
    if (message?.a === "move" && message.t != null && message.g != null) {
      pendingMoveGames.delete(keyOf(message.t, message.g));
      pendingMoveSentAt.delete(keyOf(message.t, message.g));
    }
    // The queued join never landed: the queue ends with it (KaPlay 077d777).
    if ((message?.a === "join" || message?.a === "create") && message.t === queuedPublicRoomId && row.senderAddress === my) {
      queuedPublicRoomId = null;
      queuedAt = 0;
      autoRejoinsLeft = 0;
    }
    // This device's rows are device-wide: only the account on now hears about its own.
    if (my && row.senderAddress === my && mineDropped !== "move") {
      mineDropped = appliedMoves.has(row.txId) ? "move" : (message?.a === "join" || message?.a === "create") ? "join" : (mineDropped || "other");
    }
  }
  if (mineDropped) setLastError(mineDropped === "move" ? T.MOVE_DROPPED_MESSAGE : mineDropped === "join" ? T.JOIN_DROPPED_MESSAGE : T.ROW_DROPPED_MESSAGE);
  saveCache();
  reduceArena();
}

/** Resign asks on a sheet that says what resigning means (iOS 30d0cca); behind the back button
 *  while the game is on, leaving means resigning (iOS 4152bf0). */
async function resign(t, game, { leaving = false } = {}) {
  const my = me();
  const myColor = T.colorOf(game, my);
  if (!myColor || game.winner) return false;
  const opponent = nameFor(T.addressOf(game, Chess.opposite(myColor)));
  const consequence = T.isDuel(t)
    ? `${opponent} wins, and it counts as a loss on the leaderboard. Resigning is one transaction.`
    : `${opponent} goes through and you are out of the tournament. It counts as a loss on the leaderboard. Resigning is one transaction.`;
  const ok = await confirmDialog({
    title: leaving ? "Leave the game?" : "Resign this game?",
    message: leaving ? `If you leave, you resign the game. ${consequence}` : consequence,
    confirmLabel: leaving ? "Resign and leave" : "Resign", cancelLabel: leaving ? "Stay" : "Keep playing", destructive: true,
  });
  if (!ok) return false;
  // A resign that didn't go out leaves the game on: the caller stays (send already showed why).
  return send(T.messages.resign(t.id, game.id));
}

/** The opponent flagged in one of our games, lately: post the claim. Runs on every tick; a claim
 *  that has not taken after T.CLAIM_RETRY_MS (voided, or not sent) goes again (iOS 8d5f925). */
function claimTimeoutsIfDue() {
  const my = me();
  if (!my) return;
  for (const t of Object.values(tournaments)) {
    if (T.tournamentStatus(t) !== "live") continue;
    for (const game of Object.values(t.games)) {
      if (game.winner) continue;
      const mine = T.colorOf(game, my);
      if (!mine || game.board.sideToMove === mine) continue;
      // A second and a half past the flag, so the claim's block time is safely after; and only
      // a recent flag - an old abandoned game is left to the board's Claim win.
      if (!T.autoClaimDue(T.flagAt(game), now)) continue;
      if (!flagIsConfirmed(t, game, T.flagAt(game))) continue;
      // Our own last move still carries this device's clock: the opponent's clock started at
      // an instant the chain has not confirmed yet - wait for it.
      const last = game.moves.at(-1);
      if (last && rows.get(last.txId)?.local) continue;
      // Nothing to pay with: no funding sheet every 30 s from a tick; Claim win still asks.
      if (deps.isChattingBalanceZero?.()) continue;
      postClaim(t, game);
    }
  }
}

/** Won on time, the claim not on chain yet: the app posts it by itself, and this is the board's
 *  button for when it has not taken (iOS 8d5f925 canClaimWin). */
function canClaimWin(game) {
  const my = me();
  return Boolean(game && my && !game.winner && T.decidedWinner(game, now) === my);
}
/** The board's Claim win - the way off the board for its winner that is not Resign. Repeated taps
 *  are one claim: nothing while one is being sent or within T.CLAIM_TAP_GAP_MS of the last
 *  (iOS 4922804). */
function claimWin(t, game) {
  if (!canClaimWin(game)) return;
  if (!T.claimTapAllowed(claimedGames.get(keyOf(t.id, game.id)), Date.now())) return;
  if (arenaServerDown() && !flagIsConfirmed(t, game, T.flagAt(game) ?? now)) { deps.showToast?.(FLAG_UNCONFIRMED_MESSAGE); return; }
  postClaim(t, game, { force: true });
}
function postClaim(t, game, { force = false } = {}) {
  const key = keyOf(t.id, game.id);
  const at = Date.now();
  if (claimsInFlight.has(key) || !T.claimMayPost(claimedGames.get(key), at, force)) return;
  if (!force) {
    const step = T.nextAutoClaim(autoClaims.get(key), T.flagAt(game) ?? 0);
    autoClaims.set(key, step.record);
    if (step.action === "stop") return;
    // It didn't take: read the arena again before paying for another. The tick waits on
    // flagIsConfirmed until that's done (iOS da59726).
    if (step.action === "repage") { requestRepage(game.startedAt - T.REPAGE_MARGIN_MS); return; }
  }
  claimedGames.set(key, at);
  claimsInFlight.add(key);
  // The board's button reads "Claiming…" while it goes out.
  if (active && view.name === "game") render();
  send(T.messages.claim(t.id, game.id)).catch(() => {}).finally(() => {
    claimsInFlight.delete(key);
    if (active && view.name === "game") render();
  });
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

function clockText(ms, { tenths = false } = {}) {
  const total = Math.max(0, Number(ms) || 0);
  const seconds = Math.floor(total / 1000);
  if (tenths && seconds < 10) return `0:${String(seconds).padStart(2, "0")}.${Math.floor((total % 1000) / 100)}`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function roundName(game, t) {
  if (T.isDuel(t)) return "1v1";
  return game.round === 3 ? "Final" : game.round === 2 ? "Semifinal" : "Round 1";
}
/** The round inside a sentence (iOS ChessTournamentView.roundName): "You won the semifinal." */
function roundPhrase(game, t) {
  if (T.isDuel(t)) return "the game";
  return game.round === 3 ? "the final" : game.round === 2 ? "the semifinal" : "round 1";
}
function outcomeText(game, { short = false } = {}) {
  if (!game.winner || !game.outcome) {
    // Out of clock, claim not posted: the same result, said the same way.
    const winner = T.decidedWinner(game, now);
    if (winner) return short ? `${nameFor(winner)} won on time` : `Time ran out. ${nameFor(winner)} won on time.`;
    return short ? "finished" : "";
  }
  const who = nameFor(game.winner);
  switch (game.outcome.kind) {
    case "checkmate": return short ? `${who} won by checkmate` : `Checkmate. ${who} won.`;
    case "resignation": return short ? `${who} won by resignation` : `${who} won by resignation.`;
    case "timeout": return short ? `${who} won on time` : `${who} won on time.`;
    default: {
      // KaPlay 077d777 ChessText: "after a draw by stalemate", and "the" before the fifty-move rule
      const by = drawReasonText(game.outcome.reason);
      if (short) return by ? `${who} won on clock after a draw by ${by}` : `${who} won on clock after a draw`;
      return by ? `Draw by ${by}. ${who} won on clock.` : `Draw. ${who} won on clock.`;
    }
  }
}
const modeIsDuel = () => view.mode === "duel";
const modeTitle = () => (modeIsDuel() ? "1v1" : "Tournaments");

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

const ICON_PEOPLE = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.5 3-5.5 6-5.5s5.4 2 6 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 13.6c2.6.2 4.6 2 5.2 5.4"/></svg>`;
const ICON_TWO = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3.2"/><path d="M2.5 19c.6-3.5 2.7-5.5 5.5-5.5s4.9 2 5.5 5.5"/><circle cx="16.5" cy="9" r="2.6"/><path d="M14.8 13.7c2.8.1 4.9 2 5.5 5.3"/></svg>`;
const ICON_LOCK = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>`;
const ICON_TROPHY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v3M8 20h8M9 17h6"/></svg>`;
// person.2.fill / trophy.fill: the home screen's game cards draw their symbols filled (iOS gameCard).
const ICON_TWO_FILLED = `<svg viewBox="0 0 24 24" aria-hidden="true" class="filled"><circle cx="8.5" cy="7.6" r="3.6"/><path d="M1.8 19.2c.5-4 3.2-6.3 6.7-6.3s6.2 2.3 6.7 6.3c.1.5-.3.8-.8.8H2.6c-.5 0-.9-.3-.8-.8Z"/><circle cx="17" cy="8.4" r="3"/><path d="M16.2 13.3c3.7-.3 5.7 2 6.1 5.4.1.6-.3 1.3-1 1.3h-4.5c.2-.5.2-1 .1-1.6-.2-1.9-.4-3.5-.7-5.1Z"/></svg>`;
const ICON_BACK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/></svg>`;
const ICON_REFRESH = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.4 12.6A7.5 7.5 0 1 1 17 6.6"/><path d="M19.6 3.8v4.6H15"/></svg>`;
const ICON_CHEVRON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`;
const ICON_EYE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const ICON_KEY = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.25" r="4.5"/><circle cx="12" cy="5.6" r="1"/><path d="M12 11.75v9l1.9-1.6-1.9-1.6 1.9-1.6-1.9-1.6"/></svg>`;
const ICON_PLUS = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>`;
const ICON_FLAG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h11l-2 4 2 4H5"/></svg>`;
// iOS SF Symbols hourglass / play.fill on the resume card.
const ICON_HOURGLASS = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3h11M6.5 21h11M7.5 3v3.5a4.5 4.5 0 0 0 2 3.7L12 12l-2.5 1.8a4.5 4.5 0 0 0-2 3.7V21M16.5 3v3.5a4.5 4.5 0 0 1-2 3.7L12 12l2.5 1.8a4.5 4.5 0 0 1 2 3.7V21"/></svg>`;
const ICON_PLAY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor"/></svg>`;
// The iOS Chess Online mark (ChessTabIcon.swift): the text glyphs, tinted (U+FE0E keeps them text, not emoji).
const ICON_CHESS = CHESS_ICON_HTML;

function render() {
  if (!screenEl || !active) return;
  const y = screenEl.querySelector(".chess-t-body")?.scrollTop || 0;
  let html;
  switch (view.name) {
    case "waiting": html = renderWaitingRoom(); break;
    case "result": html = renderResult(); break;
    case "game": html = renderGame(); break;
    case "tournament": html = renderTournament(); break;
    case "kind": html = renderKind(); break;
    case "bots": html = renderChessBots(); break;
    case "arcade": html = renderArcade(); break;
    case "home": html = renderHome(); break;
    default: html = renderGames();
  }
  keepBoardFocus(screenEl, () => { screenEl.innerHTML = html; });
  const body = screenEl.querySelector(".chess-t-body");
  if (body) body.scrollTop = y;
  if (view.name === "bots") afterChessBotsRender(screenEl);
  if (view.name === "arcade") afterArcadeRender(screenEl);
}

function headerHtml(title, { back = null, trailing = "", home = false } = {}) {
  return `
    <div class="kaposts-header chess-t-header${home ? " chess-t-header-home" : ""}${back ? " chess-t-header-pushed" : ""}">
      ${back ? `<button class="kaposts-icon-button" type="button" data-chess-t-back aria-label="Back">${ICON_BACK}</button>` : ""}
      <h1 class="kaposts-title">${esc(title)}</h1>
      ${trailing}
    </div>`;
}

function rowHtml({ icon, title, subtitle, action = "", attrs = "", trailing = "", cls = "" }) {
  return `
    <button class="chess-t-row${cls ? ` ${cls}` : ""}" type="button" ${attrs}>
      ${icon ? `<span class="chess-t-row-icon">${icon}</span>` : ""}
      <span class="chess-t-row-main"><strong>${title}</strong>${subtitle ? `<small>${subtitle}</small>` : ""}</span>
      ${trailing}
      ${action ? `<span class="chess-t-row-action">${esc(action)}</span>` : ""}
      <span class="chess-t-row-chevron">${ICON_CHEVRON}</span>
    </button>`;
}
const errorHtml = () => (lastError ? `<p class="field-hint chess-t-error">${esc(lastError)}</p>` : "");

// --- Games: a card per game, where KaPlay opens (KaPlay 45f28d9 GamesView). A new game is one more
// card here. ---

/** A game's card (K 5.7 HubCard, owner 2026-12-30): Kaspa Hub's own, so the two screens stay matched. */
function gameCardHtml(attrs, iconHtml, title, blurb) {
  return `<button class="wallet-square hub-square arcade-square" type="button" ${attrs}>
    <span class="wallet-square-top">
      <span class="wallet-square-icon" aria-hidden="true">${iconHtml}</span>
      <span class="hub-square-name">${esc(title)}</span>
      <span class="wallet-square-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8.5 7H17v8.5"/></svg></span>
    </span>
    <span class="hub-square-blurb">${esc(blurb)}</span>
    <span class="wallet-square-ghost" aria-hidden="true">${iconHtml}</span>
  </button>`;
}
function renderGames() {
  return `
    ${headerHtml("Arcade", { home: true })}
    <div class="chess-t-body chess-t-home arcade-games">
      ${gameCardHtml("data-chess-t-chess", ICON_CHESS, "Chess", CHESS_ONLINE_ON ? "1v1, tournaments and five bots. Online moves and bot results go on Kaspa." : "Beat five bots, level 1 to 5.")}
      ${/* The arcade (K 518fdc8c GamesView, ARCADE.md): Snake, 2048 and Blocks beside Chess. */ ""}
      ${ARCADE_GAMES.map((game) => gameCardHtml(`data-chess-t-arcade="${esc(game.id)}"`, arcadeIconHtml(game.id), game.title, game.blurb)).join("")}
    </div>`;
}

// --- Chess, laid out as the arcade games' homes (K 518fdc8c ChessHomeView): the Play card, then the
// leaderboard, whose cycle button steps through every board. Play opens a half sheet to pick 1v1,
// a tournament or the bots. If the player is already waiting or playing somewhere, that comes first.

/** Your games won and lost online, all time (1v1s and tournament games alike); null before any. */
function myRecord() {
  const my = me();
  const row = my ? leaderboardRows.find((r) => r.address === my) : null;
  return row && row.wins + row.losses > 0 ? { wins: row.wins, losses: row.losses } : null;
}

function renderHome() {
  const mine = CHESS_ONLINE_ON ? myActiveTournament() : null;
  const waiting = mine && T.tournamentStatus(mine) === "open";
  const record = CHESS_ONLINE_ON ? myRecord() : null;
  return `
    ${headerHtml("Chess", { back: true })}
    <div class="chess-t-body chess-t-home arcade-home">
      ${mine ? `
        <button class="chess-t-resume" type="button" data-chess-t-resume="${esc(mine.id)}">
          <span class="chess-t-row-icon">${waiting ? ICON_HOURGLASS : ICON_PLAY}</span>
          <span class="chess-t-row-main"><strong>${waiting ? "You're waiting in" : "You're playing in"} ${esc(mine.name)}</strong><small>Tap to go back to it</small></span>
          <span class="chess-t-row-chevron">${ICON_CHEVRON}</span>
        </button>` : ""}
      <div class="arcade-hero chess-t-play-card">
        <span class="arcade-hero-icon chess-t-play-icon">${ICON_CHESS}</span>
        <p>${CHESS_ONLINE_ON ? "1v1, tournaments and five bots. Online moves and bot results go on Kaspa." : "Five bots, level 1 to 5. Beat one to unlock the next. Each game's result is stamped on Kaspa when it ends."}</p>
        ${record ? `<strong class="arcade-best">Your record: ${record.wins.toLocaleString()} won, ${record.losses.toLocaleString()} lost</strong>` : ""}
        <button class="primary-button arcade-play-button" type="button" data-chess-t-play>Play</button>
        ${CHESS_ONLINE_ON ? "<small>Online, five minutes a side and every move is a Kaspa transaction. Bot games stamp their result on Kaspa when they end.</small>" : ""}
      </div>
      ${boardHtml()}
      ${errorHtml()}
    </div>`;
}

const PLAY_ICONS = {
  people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="16.5" cy="9" r="2.6"/><path d="M15.5 14.1a4.6 4.6 0 0 1 5 4.9"/></svg>',
  trophy: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 4h9v5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 6H4.5a3 3 0 0 0 3 4M16.5 6h3a3 3 0 0 1-3 4"/><path d="M12 13.5V17M8.5 20h7M9.5 17h5"/></svg>',
  cpu: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx=".5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></svg>',
};
/** Play's question (K playSheet, the panel since K 4b37172c): which kind of game. */
async function openPlaySheet() {
  const choice = await chooseDialog({
    title: "Choose your game",
    options: [
      { id: "duel", title: "1v1", icon: PLAY_ICONS.people, subtitle: "Play the next person who joins, or a friend by code." },
      { id: "tournament", title: "Tournament", icon: PLAY_ICONS.trophy, subtitle: "Eight players, single elimination." },
      { id: "bots", title: "Bots", icon: PLAY_ICONS.cpu, subtitle: "Five bots, level 1 to 5. Beat one to unlock the next." },
    ],
  }).catch(() => null);
  if (!active || view.name !== "home") return;
  playChess(choice);
}

/** What the Play sheet picked (K openPicked): 1v1's or Tournaments' screen, or the bots' ladder. */
export function playChess(choice) {
  if (choice === "duel" || choice === "tournament") openKind(choice);
  else if (choice === "bots") openBots();
}

function openBots() {
  view = { ...view, name: "bots", tournamentId: null, gameId: null };
  selectedSquare = null;
  pendingPromotion = null;
  openChessBots();
  render();
}

/** The chess screen came up: fresh boards asked for (at most every 20 s each). */
function openChessHome() {
  view = { ...view, name: "home", tournamentId: null, gameId: null };
  if (CHESS_ONLINE_ON) refreshIndexerLeaderboards();
  refreshChessBotBoards();
  render();
}

// The leaderboard's stops (K boardChoices): 1v1, Tournaments, then each bot; each this month and
// all time. Fourteen, so the button shows "3/14".
// Online chess is off (K 5.6 ChessOnline.isOn, owner 2026-12-17: people only play the bots), its code kept: Play opens
// the bots, the boards are the bots' alone, and the arena isn't joined or polled. A bot challenge never waits on
// isBusyOnline while it's off. A 1:1 chat's Play Chess is unchanged.
// The tests of the online code (and a debug run) turn it on with globalThis.KACHAT_CHESS_ONLINE before this loads.
export const CHESS_ONLINE_ON = globalThis.KACHAT_CHESS_ONLINE === true;
const BOARD_CHOICES = CHESS_ONLINE_ON ? chessBoardChoices() : chessBoardChoices().filter((c) => c.kind === "bot");
const boardChoice = () => BOARD_CHOICES.find((c) => c.id === boardId) || BOARD_CHOICES[0];

/** "Counted from October 22, 2026." - the fresh-start cutoff in the long month format. */
function leaderboardPeriodNote(period) {
  if (period === "month") return "Resets on the 1st of every month (UTC).";
  const day = new Date(T.LEADERBOARD_FRESH_FROM_MS).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  return `Counted from ${day}.`;
}

function boardEmptyText(choice) {
  const month = choice.period === "month";
  if (choice.kind === "duel") return month ? "No finished 1v1 games this month yet." : "No finished 1v1 games yet.";
  if (choice.kind === "tournament") return month ? "No finished tournaments this month yet." : "No finished tournaments yet.";
  const name = chessBot(choice.level)?.name || "";
  return month ? `Nobody has beaten ${name} this month yet.` : `Nobody has beaten ${name} yet.`;
}

/** The board on screen, top ten (K prefix(10)): the indexer's boards merged with what this device
 *  has read; a bot's, the fewest moves to beat it. A row opens the player's User Info. */
function boardHtml() {
  const choice = boardChoice();
  const my = me();
  let rows;
  if (choice.kind === "bot") {
    rows = chessBotBoardRows(choice.level, choice.period).map((r) => ({ address: r.address, trailing: `<span class="chess-bot-board-moves">${r.moves} moves</span>` }));
  } else {
    const rowsOfPeriod = boardFor(choice.period);
    rows = choice.kind === "duel"
      ? T.duelLeaderboard(rowsOfPeriod).map((r) => ({ address: r.address, trailing: `<span class="chess-t-wl"><b class="w">${r.wins} W</b><b class="l">${r.losses} L</b></span>` }))
      : T.tournamentLeaderboard(rowsOfPeriod).map((r) => ({ address: r.address, trailing: `<span class="chess-t-wl"><span class="chess-t-titles">${ICON_TROPHY}${r.tournamentsWon}</span><b class="l">${r.tournamentsLost} L</b></span>` }));
  }
  const down = choice.kind === "bot" ? chessBotBoardsUnreachable() : arenaServerDown();
  const body = rows.length
    ? `<div class="chess-t-list">${rows.slice(0, 10).map((r, i) => `
        <button class="chess-t-row${r.address === my ? " me" : ""}" type="button" data-chess-t-user="${esc(r.address)}">
          <span class="chess-t-rank${i < 3 ? " top" : ""}">${i + 1}</span>
          ${avatarFor(r.address)}
          <span class="chess-t-row-main"><strong>${esc(nameFor(r.address))}</strong></span>
          ${r.trailing}
        </button>`).join("")}</div>`
    : `<p class="field-hint arcade-board-empty">${esc(down ? "Chess server unreachable. Showing what this device has." : boardEmptyText(choice))}</p>`;
  return `
    <div class="arcade-board-head">
      <h2>Leaderboard</h2>
      <button class="kaposts-icon-button" type="button" data-chess-t-board-refresh aria-label="Refresh" title="Refresh">${ICON_REFRESH}</button>
    </div>
    <div class="chess-t-board-switch">${cycleButtonHtml({ name: "chess-board", options: BOARD_CHOICES, value: choice.id, hint: "Switches to the next leaderboard", attrs: "data-chess-t-board-cycle" })}</div>
    <p class="field-hint chess-t-period-note">${esc(leaderboardPeriodNote(choice.period))}</p>
    <div class="chess-t-board-rows${cycleChanged("page:chess-board", choice.id) ? " cycle-fade" : ""}">${body}</div>`;
}

// --- One kind: play / Active / Finished (iOS 3e366a4, 8afa81a, 01f1c12) ---

/** One kind's three pages, in the cycle button's order (K ChessTournamentsView tabs). */
const kindPages = (duel) => [["play", duel ? "1v1" : "Tournaments"], ["active", "Active"], ["finished", "Finished"]];

function renderKind() {
  const duel = modeIsDuel();
  let body;
  if (view.tab === "active") body = renderActiveTab();
  else if (view.tab === "finished") body = renderFinishedTab();
  else body = renderPlayTab();
  // One cycle button for the three pages (K 518fdc8c): each click fades to the next. No tabs.
  const fade = cycleChanged(`page:chess-kind-${view.mode}`, view.tab) ? " cycle-fade" : "";
  return `
    ${headerHtml(modeTitle(), { back: true })}
    ${cycleBarHtml({ name: `chess-kind-${view.mode}`, options: kindPages(duel), value: view.tab, attrs: "data-chess-t-tab" })}
    <div class="chess-t-body${fade}">
      ${body}
      ${errorHtml()}
    </div>`;
}

/** The one public room taking players: its live seats, and Join - or where you already are. */
function publicRoomCardHtml() {
  const duel = modeIsDuel();
  const my = me();
  const id = duel ? currentDuelRoomId() : currentPublicRoomId();
  const room = tournaments[id] || null;
  const number = (duel ? T.duelNumber(id) : T.publicNumber(id)) || 1;
  const capacity = duel ? 2 : T.PLAYER_COUNT;
  const seated = room ? T.seatedPlayers(room, now) : [];
  const count = seated.length;
  const inThisRoom = Boolean(my && seated.includes(my));
  const mine = myActiveTournament();
  const busyElsewhere = Boolean(mine) && !inThisRoom;
  let cta;
  if (inThisRoom) cta = `<button class="secondary-button chess-t-cta" type="button" data-chess-t-waiting="${esc(id)}">You're in. Waiting for ${Math.max(0, capacity - count)} more…</button>`;
  else if (busyElsewhere) cta = `<button class="secondary-button chess-t-cta" type="button" data-chess-t-resume="${esc(mine.id)}">${T.tournamentStatus(mine) === "open" ? "You're waiting in" : "You're playing in"} ${esc(mine.name)}</button>`;
  else cta = `<button class="${historyReady ? "primary-button" : "secondary-button"} chess-t-cta" type="button" data-chess-t-join-public ${busy || !historyReady ? "disabled" : ""}>${busy ? "Joining…" : historyReady ? joinLabel() : "Loading rooms…"}</button>`;
  const seats = Array.from({ length: capacity }, (_, i) => `<span class="chess-t-seat${i < count ? " taken" : ""}"></span>`).join("");
  const kind = duel ? "Public 1v1" : "Public tournament";
  const roomTitleHtml = `<strong>${kind} #${number}</strong><small>${count} of ${capacity} players waiting</small>`;
  return `
    <div class="chess-t-card">
      <div class="chess-t-card-top">
        <span class="chess-t-row-icon">${duel ? ICON_TWO_FILLED : ICON_PEOPLE}</span>
        <span class="chess-t-row-main">${roomTitleHtml}</span>
      </div>
      <div class="chess-t-seats">${seats}</div>
      ${cta}
    </div>`;
}

function tournamentRowHtml(t, action) {
  const icon = T.tournamentStatus(t) === "finished" ? ICON_TROPHY : T.isPublicId(t.id) ? (T.isDuel(t) ? ICON_TWO : ICON_PEOPLE) : ICON_LOCK;
  return rowHtml({ icon, title: esc(t.name), subtitle: esc(`${t.players.length} of ${t.capacity} players${T.isPublicId(t.id) ? "" : ` · code ${t.id}`}`), action, attrs: `data-chess-t-open="${esc(t.id)}"` });
}

function renderPlayTab() {
  const duel = modeIsDuel();
  const privates = myPrivate(duel);
  return `
    <p class="screen-kicker">Public</p>
    ${publicRoomCardHtml()}
    <p class="field-hint">${duel
      ? `Join and you are paired with the next person who joins. When a room fills, the game starts and the next room opens. Five minutes a side; every move is a Kaspa transaction (about 0.0017 ${KAS_UNIT} each). Games here count on the leaderboard.`
      : `There is always a public room waiting for players. When it fills, it starts and the next one opens. Eight players, single elimination, five minutes a side. Every move is a Kaspa transaction (about 0.0017 ${KAS_UNIT} each).`}</p>
    <p class="screen-kicker">Private</p>
    <div class="chess-t-list">
      ${privates.map((t) => tournamentRowHtml(t, T.tournamentStatus(t) === "open" ? (duel ? "Waiting" : `${T.seatsLeft(t)} seat${T.seatsLeft(t) === 1 ? "" : "s"} left`) : "In play")).join("")}
      ${rowHtml({ icon: ICON_KEY, title: "Join with a code", attrs: "data-chess-t-join-private", cls: "chess-t-action-row" })}
      ${rowHtml({ icon: ICON_PLUS, title: duel ? "Create a private 1v1" : "Create a private tournament", attrs: "data-chess-t-create", cls: "chess-t-action-row" })}
    </div>
    <p class="field-hint">${duel
      ? "Play a friend: create a 1v1, share its code. Private 1v1s count on the leaderboard too."
      : "A private tournament is for friends: the creator shares its eight-character code. Creating one needs the creator code."}</p>`;
}

function gameNamesHtml(game, { bold = true, chainWinner = false } = {}) {
  // The bracket's Game rows bold the chain's winner only (iOS gameRow); the lists bold the
  // decided one, a flag with the claim still to come included.
  const winner = chainWinner ? game.winner : T.decidedWinner(game, now);
  const w = `<span class="${bold && winner === game.white ? "won" : ""}">${esc(nameFor(game.white))}</span>`;
  const b = `<span class="${bold && winner === game.black ? "won" : ""}">${esc(nameFor(game.black))}</span>`;
  return `${w} <em>vs</em> ${b}`;
}

function liveGameRowHtml(game, t) {
  return rowHtml({
    icon: ICON_EYE,
    title: gameNamesHtml(game, { bold: false }),
    subtitle: esc(`${T.isDuel(t) ? t.name : roundName(game, t)} · move ${Math.floor(game.moves.length / 2) + 1} · ${game.board.sideToMove} to move`),
    trailing: `<span class="chess-t-row-action mono" data-chess-t-clock-for="${esc(keyOf(t.id, game.id))}">${clockText(T.remainingMs(game, game.board.sideToMove, now))}</span>`,
    action: "Watch",
    attrs: `data-chess-t-watch="${esc(keyOf(t.id, game.id))}"`,
  });
}

/** Every public game of this kind being played right now, for anyone to watch. */
function renderActiveTab() {
  const duel = modeIsDuel();
  const live = liveTournaments().filter((t) => T.isDuel(t) === duel && T.isPublicId(t.id));
  if (!live.length) {
    return `<p class="screen-kicker">Live now</p><p class="field-hint">${duel
      ? "No 1v1 games are being played right now. When one starts, it shows up here to watch."
      : "No tournament is being played right now. When one starts, its games show up here to watch."}</p>`;
  }
  if (duel) {
    return `<p class="screen-kicker">Live now</p><div class="chess-t-list">${live.map((t) => { const g = Object.values(t.games)[0]; return g ? liveGameRowHtml(g, t) : ""; }).join("")}</div>
      <p class="field-hint">Watching is free - nothing is sent. Only the two players can move.</p>`;
  }
  return live.map((t) => {
    const games = Object.values(t.games).filter((g) => !T.isDecided(g, now)).sort((a, b) => a.round - b.round || a.index - b.index);
    return `<p class="screen-kicker">${esc(t.name)}</p><div class="chess-t-list">${games.map((g) => liveGameRowHtml(g, t)).join("")}${tournamentRowHtml(t, "Bracket")}</div>`;
  }).join("");
}

function finishedGameRowHtml(game, t) {
  return rowHtml({
    icon: ICON_TROPHY,
    title: gameNamesHtml(game),
    subtitle: esc(`${T.isDuel(t) ? t.name : roundName(game, t)} · ${outcomeText(game, { short: true })}`),
    attrs: `data-chess-t-watch="${esc(keyOf(t.id, game.id))}"`,
  });
}

/** Every public game of this kind that has ended, newest first - straight to the board as it
 *  ended (iOS 01af8bc). */
function renderFinishedTab() {
  const duel = modeIsDuel();
  const done = finishedTournaments().filter((t) => T.isDuel(t) === duel && T.isPublicId(t.id)).slice(0, 100);
  if (!done.length) return `<p class="screen-kicker">${duel ? "Finished 1v1 games" : "Finished tournaments"}</p><p class="field-hint">${duel ? "No finished 1v1 games yet." : "No finished tournaments yet."}</p>`;
  if (duel) return `<p class="screen-kicker">Finished 1v1 games</p><div class="chess-t-list">${done.map((t) => { const g = Object.values(t.games)[0]; return g ? finishedGameRowHtml(g, t) : ""; }).join("")}</div>`;
  // Finished tournaments as a list; each opens its bracket - the champion at the end of it,
  // every game a click away to see the board as it was left.
  return `<p class="screen-kicker">Finished tournaments</p><div class="chess-t-list">${done.map((t) => tournamentRowHtml(t, T.champion(t) ? `Won by ${nameFor(T.champion(t))}` : "Finished")).join("")}</div>`;
}

// --- Waiting room (iOS 64aca7c) ---

/** The room has filled and the match-found countdown is still running: everyone sees it for
 *  the same ten seconds of chain time, then every device opens the board together. Only for a
 *  room this player is in: one that filled without them is no match (iOS 4922804). */
function matchFound(t) {
  const my = me();
  return Boolean(t && my) && T.tournamentStatus(t) === "live" && t.players.includes(my) && now < (t.startedAt || 0) + T.MATCH_FOUND_DELAY_MS;
}
function matchFoundSecondsLeft(t) {
  return Math.max(0, Math.ceil(((t.startedAt || 0) + T.MATCH_FOUND_DELAY_MS - now) / 1000));
}

function renderWaitingRoom() {
  const t = tournaments[view.tournamentId];
  const my = me();
  if (!t) return `${headerHtml("Waiting", { back: true })}<div class="chess-t-body"><p class="field-hint">Loading the room from the arena…</p></div>`;
  const duel = T.isDuel(t);
  if (matchFound(t)) {
    const seated = my ? [my, ...t.players.filter((p) => p !== my)] : t.players;
    return `
      ${headerHtml(duel ? "Match found!" : "Tournament full!")}
      <div class="chess-t-body chess-t-waiting">
        <div class="chess-t-seat-grid${duel ? " two" : ""}">
          ${seated.map((address) => `<div class="chess-t-seat-card">${avatarFor(address, "chess-t-avatar big")}<span>${esc(nameFor(address))}</span></div>`).join("")}
        </div>
        <div class="chess-t-countdown" data-chess-t-matchfound>${matchFoundSecondsLeft(t)}</div>
        <p class="field-hint center">${duel ? "Taking both of you to the board" : "Taking everyone to their boards"}</p>
      </div>`;
  }
  let shown = T.seatedPlayers(t, now);
  if (my) shown = [my, ...shown.filter((p) => p !== my)];
  const empties = Math.max(0, t.capacity - shown.length);
  const expiry = my ? T.seatExpiry(t, my) : null;
  const left = Math.max(0, Math.floor(((expiry ?? now) - now) / 1000));
  return `
    ${headerHtml(duel ? "Looking for an opponent" : "Waiting for players")}
    <div class="chess-t-body chess-t-waiting">
      <div class="chess-t-seat-grid${duel ? " two" : ""}">
        ${shown.map((address) => `<div class="chess-t-seat-card">${avatarFor(address, "chess-t-avatar big")}<span>${esc(nameFor(address))}</span></div>`).join("")}
        ${Array.from({ length: empties }, () => `<div class="chess-t-seat-card empty"><span class="chess-t-seat-empty">?</span><span>Waiting</span></div>`).join("")}
      </div>
      <div class="chess-t-countdown${left < 30 ? " low" : ""}" data-chess-t-countdown>${clockText(left * 1000)}</div>
      <p class="field-hint center">Your seat is held this long. If no one joins in time, you leave the queue.</p>
      ${T.isPublicId(t.id) ? "" : `
        <div class="chess-t-share">
          <small>Share this code</small>
          <div><b>${esc(t.id)}</b><button class="secondary-button" type="button" data-chess-t-copy="${esc(t.id)}">Copy</button><button class="secondary-button" type="button" data-chess-t-share="${esc(t.id)}" data-kind="${duel ? "1v1" : "Tournaments"}"${duel ? "" : ' data-invite="tournament"'}>Share</button></div>
        </div>`}
      <p class="field-hint center">${duel ? "You're paired with the next person who joins. The game starts by itself." : "The tournament starts by itself when all eight seats are taken."}</p>
      <button class="secondary-button chess-t-cta danger" type="button" data-chess-t-leave="${esc(t.id)}" ${busy || waitingLeftByChoice ? "disabled" : ""}>${busy || waitingLeftByChoice ? "Leaving…" : "Leave"}</button>
      ${errorHtml()}
    </div>`;
}

/** Filled, or the seat ran out: hand the screen over. Runs on every tick while waiting. */
function checkWaitingRoom() {
  if (view.name !== "waiting") return;
  const t = tournaments[view.tournamentId];
  const my = me();
  if (!my) return;
  if (!t) {
    // The room is gone - a dropped create or first join (KaPlay 077d777): a seat that was shown
    // closes with the join-not-landed note; one never shown closes quietly after 30 s.
    if (waitingWasSeated) {
      deps.showToast?.(T.JOIN_DROPPED_MESSAGE);
      view = { ...view, name: "kind", tournamentId: null, gameId: null };
      render();
    } else if (now - (waitingAppearedAt || now) > 30_000) {
      view = { ...view, name: "kind", tournamentId: null, gameId: null };
      render();
    }
    return;
  }
  const status = T.tournamentStatus(t);
  if (status === "live" || status === "finished") {
    // The room filled without us (our join lost the race and was requeued): back to the kind
    // screen, where the seat we actually hold opens its own waiting room.
    if (!t.players.includes(my)) {
      view = { ...view, name: "kind", tournamentId: null, gameId: null };
      render();
      showWaitingRoomIfSeated();
      return;
    }
    // Filled: hold for the match-found countdown (chain time, the same on every device), then
    // straight onto the board (the bracket is a tap away from it).
    if (matchFound(t)) {
      const el = screenEl.querySelector("[data-chess-t-matchfound]");
      if (el) el.textContent = String(matchFoundSecondsLeft(t));
      else render(); // the room filled since the last paint: show the countdown
      return;
    }
    const game = T.currentGameFor(t, my);
    if (game && !game.winner) { autoOpenedGameId = game.id; openGame(t.id, game.id); }
    else openTournament(t.id);
  } else if (status === "cancelled") {
    view = { ...view, name: "kind", tournamentId: null, gameId: null };
    render();
  } else if (T.isSeated(t, my, now)) {
    waitingWasSeated = true;
    waitingSeatExpiry = T.seatExpiry(t, my);
  } else if (waitingWasSeated || now - (waitingAppearedAt || now) > SEAT_WAIT_MS) {
    // Not seated: only after the reducer showed the seat does that mean it ran out or was given
    // back, not "the join has not landed yet" - and a Leave that went out closes the room here,
    // by what the chain says, never by itself (iOS 8d5f925). The toast is for a seat that ran
    // out (iOS: on the 1v1 / Tournaments screen) - out before it could have run out, the join
    // never landed (KaPlay 077d777).
    if (waitingWasSeated && !waitingLeftByChoice) {
      const ranOut = waitingSeatExpiry == null || now >= waitingSeatExpiry;
      deps.showToast?.(ranOut ? "No one joined in time. You're out of the queue - join again whenever you like." : T.JOIN_DROPPED_MESSAGE);
    }
    view = { ...view, name: "kind", tournamentId: null, gameId: null };
    render();
  }
}

// --- Tournament: seats or bracket (no lobby chat; iOS cd6aed5) ---

// Which of a tournament's games are decided, as last drawn: the tick redraws when one runs out.
let paintedTournamentDecided = "";
function tournamentDecidedKey(t) {
  if (!t?.games) return "";
  return Object.values(t.games).map((game) => `${game.id}:${T.isDecided(game, now) ? T.decidedWinner(game, now) || "-" : ""}`).join("|");
}
function renderTournament() {
  const t = tournaments[view.tournamentId];
  paintedTournamentDecided = tournamentDecidedKey(t);
  if (!t) return `${headerHtml("Tournament", { back: true })}<div class="chess-t-body"><p class="field-hint">Loading the tournament from the arena…</p></div>`;
  const my = me();
  const status = T.tournamentStatus(t);
  const duel = T.isDuel(t);
  let statusHtml = "";
  if (status === "open") {
    const left = T.seatsLeft(t);
    statusHtml += `<p class="chess-t-status">${duel ? "Waiting for your opponent. The game starts by itself when they join." : `Waiting for ${left} more player${left === 1 ? "" : "s"}. It starts by itself when the eighth joins.`}</p>`;
    // A seated player leaves from the waiting room only (iOS: no Leave here).
    if (my && !T.isSeated(t, my, now)) statusHtml += `<button class="primary-button chess-t-cta" type="button" data-chess-t-join="${esc(t.id)}" ${busy ? "disabled" : ""}>${busy ? "Joining…" : joinLabel()}</button>`;
    if (t.creator === my && !T.isPublicId(t.id)) statusHtml += `<button class="secondary-button chess-t-cta danger" type="button" data-chess-t-cancel="${esc(t.id)}">Cancel tournament</button>`;
    if (!T.isPublicId(t.id)) statusHtml += `<div class="chess-t-code"><span>Code: <b>${esc(t.id)}</b></span><span><button class="secondary-button" type="button" data-chess-t-copy="${esc(t.id)}">Copy</button> <button class="secondary-button" type="button" data-chess-t-share="${esc(t.id)}" data-kind="${duel ? "1v1" : "Tournaments"}" data-invite="tournament">Share</button></span></div>`;
  } else if (status === "live") {
    const game = my ? T.currentGameFor(t, my) : null;
    if (game) {
      // Over on the chain (iOS isOver), not merely flagged.
      if (game.winner) statusHtml += `<p class="chess-t-status">${game.winner === my ? `You won ${roundPhrase(game, t)}. Waiting for your next opponent - watch the other game meanwhile.` : "You are out of this tournament. Watch the rest of the bracket."}</p>`;
      else if (nextGameCountdownMs(t) != null) {
        const myColor = T.colorOf(game, my);
        statusHtml += `<div class="chess-t-next"><span><strong>Next: ${esc(roundPhrase(game, t))} vs ${esc(nameFor(T.addressOf(game, Chess.opposite(myColor))))}</strong><small>Your game starts in</small></span><b data-chess-t-next-countdown>${Math.ceil(nextGameCountdownMs(t) / 1000)}</b></div>`;
      } else statusHtml += `<button class="primary-button chess-t-cta" type="button" data-chess-t-game="${esc(game.id)}">Go to your game</button>`;
    } else statusHtml += `<p class="chess-t-status">In play. Tap any game to watch it live.</p>`;
  } else if (status === "finished") {
    const champ = T.champion(t);
    if (champ) statusHtml += `<p class="chess-t-status chess-t-champion">${ICON_TROPHY} ${esc(nameFor(champ))} won${duel ? "" : " the tournament"}</p>`;
  } else statusHtml += `<p class="chess-t-status">Cancelled by the creator.</p>`;

  let bracketHtml = "";
  if (!duel && status !== "open" && status !== "cancelled") {
    bracketHtml = `<p class="screen-kicker">Bracket · tap a game to watch</p>${bracketHtml_(t)}`;
  } else if (status === "open") {
    const seated = T.seatedPlayers(t, now);
    bracketHtml = `<p class="screen-kicker">Players (${seated.length} of ${t.capacity})</p><div class="chess-t-list">
      ${seated.map((address, i) => `<div class="chess-t-row static">${avatarFor(address)}<span class="chess-t-row-main"><strong>${esc(nameFor(address))}</strong></span><span class="chess-t-row-action muted">Seed ${i + 1}</span></div>`).join("")}
      ${Array.from({ length: Math.max(0, t.capacity - seated.length) }, () => `<div class="chess-t-row static"><span class="chess-t-open-seat"></span><span class="chess-t-row-main muted">Open seat</span></div>`).join("")}
    </div>`;
  } else if (status !== "cancelled" && duel) {
    for (let round = 1; round <= T.roundsOf(t); round += 1) {
      const games = T.gamesInRound(t, round);
      if (!games.length) continue;
      // iOS gameRow: no icon; the chain's result, else the move and who is to move, and the clock.
      bracketHtml += `<p class="screen-kicker">${duel ? "Game" : round === 3 ? "Final" : round === 2 ? "Semifinals" : "Round 1"}</p><div class="chess-t-list">${games.map((game) => rowHtml({
        icon: null,
        title: gameNamesHtml(game, { chainWinner: true }),
        subtitle: esc(game.winner && game.outcome ? outcomeText(game, { short: true }) : `Move ${Math.floor(game.moves.length / 2) + 1} · ${game.board.sideToMove} to move`),
        trailing: T.isDecided(game, now) ? "" : `<span class="chess-t-row-action mono" data-chess-t-clock-for="${esc(keyOf(t.id, game.id))}">${clockText(T.remainingMs(game, game.board.sideToMove, now))}</span>`,
        attrs: `data-chess-t-game="${esc(game.id)}"`,
      })).join("")}</div>`;
    }
  }
  return `
    ${headerHtml(t.name, { back: true })}
    <div class="chess-t-body">
      <div class="chess-t-card">${statusHtml}</div>
      ${bracketHtml}
      ${errorHtml()}
    </div>`;
}

// --- Bracket (iOS 7049e70): quarterfinals, semifinals, final, champion, the pairs joined by
// lines; live games carry a LIVE pill and the running clock, finished ones mark the winner,
// undecided pairs name who they wait on. Your own games get the accent border. ---
const BR = { cardW: 164, cardH: 66, rowGap: 14, colGap: 40, labelH: 26 };
function bracketHtml_(t) {
  const my = me();
  const colX = [0, 1, 2, 3].map((i) => i * (BR.cardW + BR.colGap));
  const r1Y = [0, 1, 2, 3].map((i) => i * (BR.cardH + BR.rowGap));
  const mid = (a, b) => (a + b) / 2;
  const semiY = [mid(r1Y[0], r1Y[1]), mid(r1Y[2], r1Y[3])];
  const finalY = mid(semiY[0], semiY[1]);
  const width = colX[3] + BR.cardW;
  const height = r1Y[3] + BR.cardH;
  const h = BR.cardH / 2, gap = BR.colGap / 2, w = BR.cardW;
  let path = "";
  const join = (fromX, fromYs, toX, toY) => {
    for (const y of fromYs) path += `M${fromX + w} ${y + h} H${fromX + w + gap} V${toY + h} `;
    path += `M${fromX + w + gap} ${toY + h} H${toX} `;
  };
  join(colX[0], [r1Y[0], r1Y[1]], colX[1], semiY[0]);
  join(colX[0], [r1Y[2], r1Y[3]], colX[1], semiY[1]);
  join(colX[1], [semiY[0], semiY[1]], colX[2], finalY);
  join(colX[2], [finalY], colX[3], finalY);
  // Decided by the clock too (KaPlay iOS 32e6392 decidedWinner(at:)): a game lost on time with no
  // claim yet shows its winner, not "LIVE 0:00" forever.
  const playerRow = (address, game) => {
    const winner = T.decidedWinner(game, now);
    const isWinner = winner === address;
    const isLoser = Boolean(winner) && !isWinner;
    const toMove = !T.isDecided(game, now) && T.addressOf(game, game.board.sideToMove) === address;
    return `<span class="chess-t-br-player${isLoser ? " lost" : ""}">${avatarFor(address, "chess-t-avatar tiny")}<b>${esc(nameFor(address))}</b>${isWinner ? `<i class="win">✓</i>` : toMove ? `<i class="dot"></i>` : ""}</span>`;
  };
  const placeholderRow = (text) => `<span class="chess-t-br-player placeholder"><span class="chess-t-avatar tiny empty"></span><b>${esc(text)}</b></span>`;
  const card = (gameId, ph, x, y) => {
    const game = t.games[gameId];
    const mine = Boolean(game && my && (game.white === my || game.black === my));
    const live = game && !T.isDecided(game, now);
    return `
      <button class="chess-t-br-card${mine ? " mine" : ""}${game ? "" : " empty"}" type="button" style="left:${x}px;top:${y}px" ${game ? `data-chess-t-game="${esc(game.id)}"` : "disabled"}>
        ${game ? playerRow(game.white, game) : placeholderRow(ph[0])}
        <span class="chess-t-br-divider"></span>
        ${game ? playerRow(game.black, game) : placeholderRow(ph[1])}
        ${live ? `<span class="chess-t-br-live"><i></i>LIVE <span data-chess-t-clock-for="${esc(keyOf(t.id, game.id))}">${clockText(T.remainingMs(game, game.board.sideToMove, now))}</span></span>` : ""}
      </button>`;
  };
  const champ = T.champion(t);
  const championCard = `
    <div class="chess-t-br-champion" style="left:${colX[3]}px;top:${finalY}px">
      ${champ ? `${avatarFor(champ, "chess-t-avatar small")}<span><small>${ICON_TROPHY} Champion</small><b>${esc(nameFor(champ))}</b></span>` : `<span class="chess-t-br-tbd">${ICON_TROPHY} To be decided</span>`}
    </div>`;
  return `
    <div class="chess-t-bracket-scroll">
      <div class="chess-t-bracket" style="width:${width}px">
        <div class="chess-t-br-labels">${["Quarterfinals", "Semifinals", "Final", "Champion"].map((l, i) => `<span style="left:${colX[i]}px;width:${BR.cardW}px">${l}</span>`).join("")}</div>
        <div class="chess-t-br-canvas" style="width:${width}px;height:${height}px">
          <svg class="chess-t-br-lines" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><path d="${path.trim()}"/></svg>
          ${[0, 1, 2, 3].map((i) => card(`1-${i}`, [`Seed ${i + 1}`, `Seed ${8 - i}`], colX[0], r1Y[i])).join("")}
          ${[0, 1].map((i) => card(`2-${i}`, [`Winner of QF${i * 2 + 1}`, `Winner of QF${i * 2 + 2}`], colX[1], semiY[i])).join("")}
          ${card("3-0", ["Winner of SF1", "Winner of SF2"], colX[2], finalY)}
          ${championCard}
        </div>
      </div>
    </div>`;
}

// --- Game: board and clocks (iOS b27b4c8, 759a2d3, 4152bf0, 01af8bc; no chat since KaPlay 45f28d9) ---

/** A player in a game that is still on: no wandering off. A spectator, or a game that is over, is
 *  free - and so is a game decided on the clock with the claim still to come: its winner must not
 *  have only Resign, which would hand the opponent the win (iOS 8d5f925). */
function isLockedIn() {
  const t = tournaments[view.tournamentId];
  const game = t?.games[view.gameId];
  return Boolean(game && T.colorOf(game, me()) && !T.isDecided(game, now));
}
/** What the game screen's lock, Claim win and waiting overlay were painted for. */
function gameScreenState(game) {
  return game ? `${T.isDecided(game, now)}|${canClaimWin(game)}` : "";
}

function renderGame() {
  const t = tournaments[view.tournamentId];
  const game = t?.games[view.gameId];
  paintedGameState = gameScreenState(game);
  if (!t || !game) return `${headerHtml("Game", { back: true })}<div class="chess-t-body"><p class="field-hint">Loading…</p></div>`;
  const my = me();
  const myColor = my ? T.colorOf(game, my) : null;
  const pendingKey = keyOf(t.id, game.id);
  // Not once the clock has decided the game: a move after the flag is void on chain (iOS 4922804).
  const isMyTurn = Boolean(myColor) && !T.isDecided(game, now) && game.board.sideToMove === myColor && !pendingMoveGames.has(pendingKey);
  const flipped = myColor === Chess.BLACK;
  const locked = Boolean(myColor) && !T.isDecided(game, now);
  const claimable = canClaimWin(game);

  const clockChip = (color) => {
    const address = T.addressOf(game, color);
    const remaining = T.remainingMs(game, color, now);
    const running = !game.winner && game.board.sideToMove === color;
    const label = !myColor ? (color === Chess.WHITE ? "White" : "Black") : (color === myColor ? "You" : "Them");
    return `
      <div class="chess-t-chip${running ? " running" : ""}${remaining < 20_000 ? " low" : ""}" data-chess-t-chip="${color}">
        ${avatarFor(address, "chess-t-avatar small")}
        <strong>${esc(nameFor(address))}</strong>
        <span class="chess-t-chip-clock"><small>${label}</small><b data-chess-t-clock="${color}">${clockText(remaining, { tenths: true })}</b></span>
      </div>`;
  };

  const legal = isMyTurn && selectedSquare ? Chess.legalMovesFrom(game.board, selectedSquare).map((m) => m.to) : [];
  const legalKeys = new Set(legal.map((s) => `${s.file},${s.rank}`));
  const last = game.moves.at(-1);
  const ranks = flipped ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const files = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  let board = "";
  for (const rank of ranks) {
    for (const file of files) {
      const classes = ["chess-sq", (file + rank) % 2 !== 0 ? "light" : "dark"];
      if (selectedSquare && selectedSquare.file === file && selectedSquare.rank === rank) classes.push("selected");
      if (last && ((last.from.file === file && last.from.rank === rank) || (last.to.file === file && last.to.rank === rank))) classes.push("last");
      const piece = game.board.squares[rank][file];
      board += `<div class="${classes.join(" ")}" data-chess-t-sq="${file},${rank}">${piece ? `<span class="chess-piece ${piece.color}">${Chess.PIECE_GLYPHS[piece.type]}</span>` : ""}${legalKeys.has(`${file},${rank}`) ? `<span class="chess-dot${piece ? " capture" : ""}"></span>` : ""}</div>`;
    }
  }
  // Not over a game decided on the clock, its claim still to come (iOS 8d5f925).
  const waitingOverlay = myColor && !T.isDecided(game, now) && game.board.sideToMove !== myColor
    ? `<div class="chess-waiting"><span data-chess-t-waiting-dots>${waitingOnOpponentText()}</span></div>` : "";
  let endOverlay = "";
  if (endOverlayFor === pendingKey && game.winner) {
    const iWon = myColor ? game.winner === my : null;
    const headline = iWon === true ? "You won!" : iWon === false ? "You lost" : `${nameFor(game.winner)} won`;
    const detail = game.outcome?.kind === "checkmate" ? "Checkmate" : game.outcome?.kind === "resignation" ? "By resignation" : game.outcome?.kind === "timeout" ? "On time" : `Draw by ${drawReasonText(game.outcome?.reason) || "agreement"} - won on clock`;
    endOverlay = `
      <div class="chess-t-end${iWon === true ? " won" : iWon === false ? " lost" : ""}">
        ${iWon === true ? Array.from({ length: 18 }, (_, i) => `<span class="chess-t-spark" style="--a:${(i / 18) * 360}deg">${["✨", "🎉", "⭐", "🎊", "💫"][i % 5]}</span>`).join("") : ""}
        <div class="chess-t-end-card"><span class="chess-t-end-icon">${iWon === true ? ICON_TROPHY : iWon === false ? ICON_FLAG : "✓"}</span><strong>${esc(headline)}</strong><small>${esc(detail)}</small></div>
      </div>`;
  }
  const promo = pendingPromotion ? `
    <div class="chess-promo">
      <div class="chess-promo-card"><p>Promote to</p><div class="chess-promo-options">
        ${["queen", "rook", "bishop", "knight"].map((type) => `<button type="button" class="${myColor || "white"}" data-chess-t-promo="${type}" aria-label="${Chess.pieceName(type)}">${Chess.PIECE_GLYPHS[type]}</button>`).join("")}
      </div></div>
    </div>` : "";

  return `
    ${headerHtml(roundName(game, t), {
      back: true,
      // Won on time with the claim not on chain yet: Claim win, past the 30 s throttle (iOS 8d5f925).
      trailing: locked ? `<button class="chess-t-resign" type="button" data-chess-t-resign>Resign</button>`
        : claimable ? (claimsInFlight.has(pendingKey)
          ? `<button class="chess-t-resign" style="color: var(--accent)" type="button" data-chess-t-claim disabled>Claiming…</button>`
          : `<button class="chess-t-resign" style="color: var(--accent)" type="button" data-chess-t-claim>Claim win</button>`) : "",
    })}
    <div class="chess-t-body chess-t-game">
      <div class="chess-t-game-head">
        <strong>${myColor ? esc(nameFor(T.addressOf(game, Chess.opposite(myColor)))) : `${esc(nameFor(game.white))} vs ${esc(nameFor(game.black))}`}</strong>
        <span class="chess-t-status center${T.isDecided(game, now) ? " muted" : ""}" data-chess-t-status>${esc(gameStatusText(t, game))}</span>
      </div>
      ${clockChip(flipped ? Chess.WHITE : Chess.BLACK)}
      <div class="chess-board-wrap"><div class="chess-board chess-t-board">${board}</div>${waitingOverlay}${endOverlay}${promo}</div>
      ${clockChip(flipped ? Chess.BLACK : Chess.WHITE)}
      ${errorHtml()}
    </div>`;
}

/** iOS WaitingOnOpponentOverlay: one to three dots, a step every half second. */
function waitingOnOpponentText() {
  return `Waiting on opponent${".".repeat((Math.floor(Date.now() / 500) % 3) + 1)}`;
}

function gameStatusText(t, game) {
  const my = me();
  const myColor = my ? T.colorOf(game, my) : null;
  if (T.isDecided(game, now)) return outcomeText(game);
  if (pendingMoveGames.has(keyOf(t.id, game.id))) return "Sending your move…";
  // The clock runs from the moment the board opens (the match-found countdown covers the
  // start): nothing to count down here (iOS statusLine).
  if (myColor) {
    if (game.board.sideToMove === myColor && Chess.isKingInCheck(game.board, myColor)) return "Check. Your move.";
    return game.board.sideToMove === myColor ? "Your move" : "Their move";
  }
  return game.board.sideToMove === Chess.WHITE ? "White to move" : "Black to move";
}

// --- Result screen (iOS 759a2d3, af865b4) ---

function rememberRecord() {
  if (view.name !== "game" && view.name !== "result") return;
  const t = tournaments[view.tournamentId];
  const game = t?.games[view.gameId];
  const my = me();
  if (!t || !game || !my || game.winner) return;
  recordBeforeEnd = leaderboardRows.find((r) => r.address === my) || { address: my, wins: 0, losses: 0, tournamentsWon: 0, tournamentsLost: 0 };
}

/** The game just ended: the burst over the board for a couple of seconds, then - for the two
 *  players, not for someone watching - the result screen with the record. */
function gameEndedIfNeeded() {
  if (view.name !== "game") return;
  const t = tournaments[view.tournamentId];
  const game = t?.games[view.gameId];
  if (!t || !game || !game.winner) return;
  const key = keyOf(t.id, game.id);
  if (endHandledFor === key) return;
  endHandledFor = key;
  // Opened on a game that was already over (watching a finished board): nothing to show.
  if ((game.endedAt || 0) <= now - 60_000) return;
  endOverlayFor = key;
  render();
  window.setTimeout(() => {
    if (endOverlayFor !== key) return;
    endOverlayFor = null;
    if (view.name === "game" && view.tournamentId === t.id && view.gameId === game.id && T.colorOf(game, me())) {
      if (!T.isDuel(t) && game.winner === me() && T.tournamentStatus(t) !== "finished") {
        // Advanced: nothing to score yet (only the whole tournament counts) - to the bracket,
        // where the other games can be watched and the next one opens by itself.
        openTournament(t.id);
        return;
      }
      view = { ...view, name: "result" };
      resultRevealed = false;
      window.clearTimeout(resultRevealTimer);
      resultRevealTimer = window.setTimeout(() => { resultRevealed = true; render(); }, 500);
    }
    render();
  }, END_OVERLAY_MS);
}

function renderResult() {
  const t = tournaments[view.tournamentId];
  const game = t?.games[view.gameId];
  const my = me();
  if (!t || !game) return `${headerHtml("Result")}<div class="chess-t-body"><button class="primary-button chess-t-cta" type="button" data-chess-t-done>Done</button></div>`;
  const duel = T.isDuel(t);
  const board = duel ? T.duelLeaderboard(leaderboardRows) : T.tournamentLeaderboard(leaderboardRows);
  const mine = board.find((r) => r.address === my) || null;
  const rank = board.findIndex((r) => r.address === my);
  const iWon = game.winner === my;
  // 1v1: games won and lost. Tournaments: whole tournaments won (champion) and lost (knocked out).
  const wins = (r) => (duel ? r?.wins || 0 : r?.tournamentsWon || 0);
  const losses = (r) => (duel ? r?.losses || 0 : r?.tournamentsLost || 0);
  const shownRow = resultRevealed ? mine : recordBeforeEnd;
  const w = wins(shownRow), l = losses(shownRow);
  const rate = w + l === 0 ? "-" : `${Math.round((w / (w + l)) * 100)}%`;
  // The "+1" comes in with the new count (iOS stat: shown once revealed).
  const stat = (label, value, delta, cls) => `<div class="chess-t-stat"><b class="${cls}">${value}</b><small>${label}</small><i class="${cls}">${resultRevealed && delta > 0 ? `+${delta}` : ""}</i></div>`;
  const note = duel ? "" : `<p class="chess-t-status center">${iWon
    ? (T.tournamentStatus(t) === "finished" ? "You won the tournament." : "You go through to the next round. Your next game opens by itself when your opponent is decided.")
    : "You are out of this tournament. You can watch the rest of the bracket."}</p>`;
  return `
    ${headerHtml(duel ? "1v1" : "Tournament", { trailing: `<button class="secondary-button" type="button" data-chess-t-done>Done</button>` })}
    <div class="chess-t-body chess-t-result">
      <div class="chess-t-hero">
        <span class="chess-t-hero-icon ${iWon ? "won" : "lost"}">${iWon ? ICON_TROPHY : ICON_FLAG}</span>
        <h2>${iWon ? "Victory" : "Defeat"}</h2>
        <p>${esc(outcomeText(game))}</p>
      </div>
      <div class="chess-t-card">
        <p class="screen-kicker">${duel ? "Your 1v1 record" : "Your tournament record"}</p>
        <div class="chess-t-stats">
          ${stat("Wins", w, iWon ? 1 : 0, "w")}
          <div class="chess-t-stat"><b>${rate}</b><small>Win rate</small><i></i></div>
          ${stat("Losses", l, iWon ? 0 : 1, "l")}
        </div>
        ${rank >= 0 ? `<p class="field-hint center">#${rank + 1} on the ${duel ? "1v1" : "tournament"} board</p>` : ""}
      </div>
      ${note}
      <p class="screen-kicker">${duel ? "1v1 leaderboard" : "Tournament leaderboard"}</p>
      <div class="chess-t-list">
        ${board.slice(0, 5).map((r, i) => `
          <button class="chess-t-row${r.address === my ? " me" : ""}" type="button" data-chess-t-user="${esc(r.address)}">
            <span class="chess-t-rank">${i + 1}</span>
            ${avatarFor(r.address)}
            <span class="chess-t-row-main"><strong>${esc(nameFor(r.address))}</strong></span>
            ${duel
              ? `<span class="chess-t-wl plain">${r.wins} W&nbsp;&nbsp;${r.losses} L</span>`
              : `<span class="chess-t-wl"><span class="chess-t-titles">${ICON_TROPHY}${r.tournamentsWon}</span><small class="chess-t-wl-lost">${r.tournamentsLost} L</small></span>`}
          </button>`).join("")}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------------------------
// Navigation and events
// ---------------------------------------------------------------------------------------------

function openKind(mode) {
  view = { name: "kind", mode, tab: "play", tournamentId: null, gameId: null };
  render();
  showWaitingRoomIfSeated();
}
function openWaitingRoom(id) {
  if (view.name !== "waiting" || view.tournamentId !== id) {
    waitingWasSeated = false;
    waitingSeatExpiry = null;
    waitingLeftByChoice = false;
    waitingAppearedAt = now;
  }
  view = { ...view, name: "waiting", tournamentId: id, gameId: null };
  render();
  checkWaitingRoom();
}
/** Wherever the player's room stands, the screen that goes with it (iOS 36bb3de): waiting for
 *  players -> the waiting room; just filled -> the waiting room's match-found countdown (a join
 *  that filled the room lands here directly); in play -> the board. */
function showWaitingRoomIfSeated() {
  if (view.name !== "kind") return;
  const mine = myActiveTournament();
  const my = me();
  if (!mine || !my) return;
  const status = T.tournamentStatus(mine);
  if (status === "open") {
    if (T.isSeated(mine, my, now)) openWaitingRoom(mine.id);
  } else if (status === "live") {
    if (matchFound(mine)) { openWaitingRoom(mine.id); return; }
    const game = T.currentGameFor(mine, my);
    if (game && !game.winner) { autoOpenedGameId = game.id; openGame(mine.id, game.id); }
  }
}
function openTournament(id) {
  const t = tournaments[id];
  view = { ...view, name: "tournament", mode: t ? (T.isDuel(t) ? "duel" : "tournament") : view.mode, tournamentId: id, gameId: null };
  autoOpenedGameId = null;
  render();
  autoOpenMyGameIfNeeded();
}
function openGame(tid, gameId) {
  // Back returns to where the board was opened from, as iOS's navigation stack does: the
  // bracket, or the 1v1 / Tournaments screen (its tabs, the waiting room's hand-over).
  const from = view.name === "tournament" ? "tournament" : view.name === "game" ? (view.from || "kind") : "kind";
  view = { ...view, name: "game", tournamentId: tid, gameId, from };
  selectedSquare = null;
  pendingPromotion = null;
  endHandledFor = null;
  recordBeforeEnd = null;
  rememberRecord();
  render();
  // Opened on a finished board: mark it handled so no burst plays.
  gameEndedIfNeeded();
}
function resumeTournament(id) {
  const t = tournaments[id];
  if (!t) return;
  if (T.tournamentStatus(t) === "open") openWaitingRoom(id); else openTournament(id);
}
function goBack() {
  if (view.name === "game") {
    view = view.from === "tournament"
      ? { ...view, name: "tournament", gameId: null }
      : { ...view, name: "kind", tournamentId: null, gameId: null };
  } else if (view.name === "tournament" || view.name === "result") view = { ...view, name: "kind", tournamentId: null, gameId: null };
  else if (view.name === "home") view = { ...view, name: "games" };
  else {
    view = { ...view, name: "home", tournamentId: null, gameId: null };
    // back on Chess's screen: its boards asked for again (each at most every 20 s)
    if (CHESS_ONLINE_ON) refreshIndexerLeaderboards();
    refreshChessBotBoards();
  }
  selectedSquare = null;
  pendingPromotion = null;
  render();
}

/** The player's game came into being: open it (once per game). */
/** The player's next game, waiting on its cool-down (iOS 8e113c4): it opens at its start block
 *  time plus MATCH_FOUND_DELAY_MS - ten seconds on the bracket, the same instant for both
 *  players - and at once for a player who arrives after that. */
function nextGameCountdownMs(t) {
  const my = me();
  const game = t && my ? T.currentGameFor(t, my) : null;
  if (!game || game.winner) return null;
  const left = game.startedAt + T.MATCH_FOUND_DELAY_MS - now;
  return left > 0 ? left : null;
}

function autoOpenMyGameIfNeeded() {
  // The waiting room hands over itself, after the match-found countdown (checkWaitingRoom).
  if (!active || !["tournament", "game"].includes(view.name)) return;
  const t = tournaments[view.tournamentId];
  const my = me();
  if (!t || !my) return;
  // A room that just filled shows the countdown first, on every device together (players only).
  if (matchFound(t)) { if (view.name !== "waiting") openWaitingRoom(t.id); return; }
  const game = T.currentGameFor(t, my);
  if (!game || game.winner || autoOpenedGameId === game.id) return;
  // Already on this board (opened by hand): nothing to do, and re-opening would drop the
  // selected square or a promotion picker.
  if (view.name === "game" && view.gameId === game.id) { autoOpenedGameId = game.id; return; }
  // Cool-down on the bracket before the next round: the bracket says who is next and counts down.
  if (nextGameCountdownMs(t) != null) {
    // Watching someone else's game when the player's own next one comes into being: the
    // bracket takes over, once per game (iOS switchToMyGameIfNeeded).
    const viewed = view.name === "game" ? t.games[view.gameId] : null;
    if (viewed && !T.isDuel(t) && !T.colorOf(viewed, my) && spectatorSwitchedFor !== game.id) {
      spectatorSwitchedFor = game.id;
      openTournament(t.id);
      return;
    }
    if (view.name === "tournament") { const el = screenEl.querySelector("[data-chess-t-next-countdown]"); if (el) el.textContent = String(Math.ceil(nextGameCountdownMs(t) / 1000)); else render(); }
    return;
  }
  autoOpenedGameId = game.id;
  openGame(t.id, game.id);
}

function tapSquare(file, rank) {
  const t = tournaments[view.tournamentId];
  const game = t?.games[view.gameId];
  if (!t || !game) return;
  const my = me();
  const myColor = T.colorOf(game, my);
  const isMyTurn = Boolean(myColor) && !T.isDecided(game, Date.now()) && game.board.sideToMove === myColor && !pendingMoveGames.has(keyOf(t.id, game.id));
  if (!isMyTurn) return;
  const square = { file, rank };
  const piece = Chess.pieceAt(game.board, square);
  if (selectedSquare) {
    const legal = Chess.legalMovesFrom(game.board, selectedSquare).some((m) => Chess.squareEquals(m.to, square));
    if (legal) {
      const from = selectedSquare;
      const moving = Chess.pieceAt(game.board, from);
      selectedSquare = null;
      if (moving?.type === "pawn" && rank === (myColor === Chess.WHITE ? 7 : 0)) {
        pendingPromotion = { from, to: square };
        render();
      } else {
        play(t, game, { from, to: square, promotion: null }).catch(() => {});
      }
      return;
    }
    selectedSquare = piece?.color === myColor ? square : null;
    render();
    return;
  }
  if (piece?.color === myColor) { selectedSquare = square; render(); }
}

function onClick(event) {
  // The bots' screens are their own (ui/chess-bots.js), Back included.
  if (view.name === "bots") { chessBotsClick(event); return; }
  // So are the arcade's (ui/arcade.js).
  if (view.name === "arcade") { arcadeClick(event); return; }
  const arcade = event.target.closest("[data-chess-t-arcade]");
  if (arcade) {
    view = { ...view, name: "arcade", tournamentId: null, gameId: null };
    openArcadeGame(arcade.dataset.chessTArcade);
    render();
    return;
  }
  if (event.target.closest("[data-chess-t-chess]")) { openChessHome(); return; }
  if (event.target.closest("[data-chess-t-play]")) { if (CHESS_ONLINE_ON) openPlaySheet().catch(() => {}); else openBots(); return; }
  const boardCycle = event.target.closest("[data-chess-t-board-cycle]");
  if (boardCycle) {
    // The next board, with its boards asked for again (K onChange(of: board); 20 s apart at most).
    boardId = BOARD_CHOICES.some((c) => c.id === boardCycle.dataset.cycleNext) ? boardCycle.dataset.cycleNext : BOARD_CHOICES[0].id;
    if (CHESS_ONLINE_ON) refreshIndexerLeaderboards();
    refreshChessBotBoards();
    render();
    return;
  }
  if (event.target.closest("[data-chess-t-board-refresh]")) {
    refreshIndexerLeaderboards({ force: true });
    refreshChessBotBoards(true);
    return;
  }
  const withBusy = (task) => { if (busy) return; busy = true; render(); task().catch(() => {}).finally(() => { busy = false; render(); }); };
  if (event.target.closest("[data-chess-t-back]")) {
    // While a player's game is on, leaving means resigning - and it asks.
    if (view.name === "game" && isLockedIn()) {
      const t = tournaments[view.tournamentId];
      const g = t?.games[view.gameId];
      resign(t, g, { leaving: true }).then((ok) => { if (ok) goBack(); }).catch(() => {});
      return;
    }
    goBack();
    return;
  }
  if (event.target.closest("[data-chess-t-done]")) { view = { ...view, name: "kind", tournamentId: null, gameId: null }; render(); return; }
  const tab = event.target.closest("[data-chess-t-tab]");
  if (tab) {
    const next = tab.dataset.cycleNext;
    view = { ...view, tab: next === "active" || next === "finished" ? next : "play" };
    render();
    return;
  }
  // A leaderboard row: the same User Info sheet a public chat opens from View Profile.
  const user = event.target.closest("[data-chess-t-user]");
  if (user) { deps.openUserInfo?.(user.dataset.chessTUser); return; }
  const resume = event.target.closest("[data-chess-t-resume]");
  if (resume) { const t = tournaments[resume.dataset.chessTResume]; if (t) { view.mode = T.isDuel(t) ? "duel" : "tournament"; resumeTournament(t.id); } return; }
  const waiting = event.target.closest("[data-chess-t-waiting]");
  if (waiting) { openWaitingRoom(waiting.dataset.chessTWaiting); return; }
  const open = event.target.closest("[data-chess-t-open]");
  if (open) { openTournament(open.dataset.chessTOpen); return; }
  const watch = event.target.closest("[data-chess-t-watch]");
  if (watch) { const [tid, gid] = watch.dataset.chessTWatch.split("|"); openGame(tid, gid); return; }
  const game = event.target.closest("[data-chess-t-game]");
  if (game) { openGame(view.tournamentId, game.dataset.chessTGame); return; }
  if (event.target.closest("[data-chess-t-join-public]")) {
    withBusy(async () => { await joinPublicRoom(modeIsDuel()); showWaitingRoomIfSeated(); });
    return;
  }
  if (event.target.closest("[data-chess-t-join-private]")) { joinPrivate().catch(() => {}); return; }
  if (event.target.closest("[data-chess-t-create]")) { createPrivate(modeIsDuel()).catch(() => {}); return; }
  const join = event.target.closest("[data-chess-t-join]");
  if (join) {
    const t = tournaments[join.dataset.chessTJoin];
    if (t) withBusy(async () => { if (await joinTournament(t)) openWaitingRoom(t.id); });
    return;
  }
  const leave = event.target.closest("[data-chess-t-leave]");
  if (leave) {
    const t = tournaments[leave.dataset.chessTLeave];
    // Not closed here: a leave that failed (the error shows) keeps the player waiting, and one
    // beaten by the last join is a game - checkWaitingRoom closes the room, or opens the board,
    // by what the chain says (iOS 8d5f925).
    if (t) leaveTournament(t).catch(() => {});
    else if (view.name === "waiting") {
      // no room to leave (KaPlay 077d777): just close the screen
      view = { ...view, name: "kind", tournamentId: null, gameId: null };
      render();
    }
    return;
  }
  if (event.target.closest("[data-chess-t-claim]")) {
    const t = tournaments[view.tournamentId];
    const g = t?.games[view.gameId];
    if (t && g) claimWin(t, g);
    return;
  }
  const cancel = event.target.closest("[data-chess-t-cancel]");
  if (cancel) { const t = tournaments[cancel.dataset.chessTCancel]; if (t) cancelTournament(t).catch(() => {}); return; }
  const share = event.target.closest("[data-chess-t-share]");
  if (share) {
    // The tournament screen and the waiting room word the invite differently (iOS ShareLink), in
    // K's words (K 47631a48 ChessText.invite): "open Arcade > Chess", Arcade being the dock item on
    // Desktop and the Hub tile on iPhone.
    const text = share.dataset.invite === "tournament"
      ? `Join my chess tournament in K: open Arcade > Chess > ${share.dataset.kind} > Join with a code, and enter ${share.dataset.chessTShare}.`
      : `Play me at chess in K: open Arcade > Chess > ${share.dataset.kind} > Join with a code, and enter ${share.dataset.chessTShare}.`;
    if (navigator.share) navigator.share({ text }).catch(() => {});
    else navigator.clipboard?.writeText(text).then(() => deps.showToast?.("Invite copied"), () => {});
    return;
  }
  const copy = event.target.closest("[data-chess-t-copy]");
  if (copy) {
    navigator.clipboard?.writeText(copy.dataset.chessTCopy).then(() => deps.showToast?.("Code copied"), () => {});
    return;
  }
  if (event.target.closest("[data-chess-t-resign]")) {
    const t = tournaments[view.tournamentId];
    const g = t?.games[view.gameId];
    if (t && g) resign(t, g).catch(() => {});
    return;
  }
  const promo = event.target.closest("[data-chess-t-promo]");
  if (promo) {
    const t = tournaments[view.tournamentId];
    const g = t?.games[view.gameId];
    const mv = pendingPromotion;
    pendingPromotion = null;
    if (t && g && mv) play(t, g, { from: mv.from, to: mv.to, promotion: promo.dataset.chessTPromo }).catch(() => {});
    else render();
    return;
  }
  const sq = event.target.closest("[data-chess-t-sq]");
  if (sq) {
    const [file, rank] = sq.dataset.chessTSq.split(",").map(Number);
    tapSquare(file, rank);
  }
}

// ---------------------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------------------

export function initChessTournaments(dependencies) {
  // Back from an outage: the arena is paged again, and the indexer has the last word.
  onIndexerAvailabilityChange(({ down, downSinceMs }) => {
    if (down || !(arenaIndexerAnsweredAt > 0 || repageFloor !== null)) return;
    // History complete before the outage: only the outage is paged again, not the whole 30 days
    // (KaPlay 077d777).
    if (backfilled && Number(downSinceMs) > 0) {
      requestRepage(Number(downSinceMs) - T.REPAGE_MARGIN_MS);
      backfill().catch(() => {});
    } else backfill({ full: true }).catch(() => {});
  });
  deps = dependencies;
  screenEl = document.querySelector("[data-chess-tournaments]");
  if (!screenEl) return;
  initChessBots({
    deps,
    lookUpTransaction: lookUpArenaTransaction,
    render: () => { if (view.name === "bots") render(); },
    exit: (to = "home") => { view = { ...view, name: to, tournamentId: null, gameId: null }; if (to === "home") refreshChessBotBoards(); render(); },
    // The bots' boards landed: the chess screen's leaderboard repaints.
    boardsChanged: () => { if (active && view.name === "home") render(); },
  });
  initArcade({
    deps,
    render: () => { if (view.name === "arcade") render(); },
    exit: () => { view = { ...view, name: "games", tournamentId: null, gameId: null }; render(); },
    isShown: () => active && view.name === "arcade",
  });
  loadCache();
  reduceArena();
  screenEl.addEventListener("click", onClick);
  wireBoardKeys(screenEl);
}

/** The Chess screen came on: keep the arena scanned and polled while it is up. */
export function showChessTournaments() {
  if (!deps) return;
  if (active) { render(); return; }
  active = true;
  now = Date.now();
  // Our rows still unseen are looked up on the chain once the history is in (iOS 4922804): a row
  // that landed while Chess was off is found there, never dropped blind.
  historyReady = !CHESS_ONLINE_ON || !hasBroadcastIndexer();
  historyDeadline = Date.now() + HISTORY_WAIT_MS;
  render();
  // online chess off: the arena isn't joined, scanned or polled (K 5.6)
  if (CHESS_ONLINE_ON) {
    setServiceScanWanted([T.ARENA_CHANNEL]);
    unsubscribeHits = deps.engine.onBroadcastBlockHits?.(handleHits) || null;
    backfill({ full: true }).catch(() => {});
    refreshIndexerLeaderboards();
    estimateJoinFee().catch(() => {});
    pollTimer = window.setInterval(() => { if (!document.hidden) backfill().catch(() => {}); }, POLL_MS);
    // Only while it matters: a seat held or a game on. Idle in the lobby, the poll is plenty.
    fastPollTimer = window.setInterval(() => { if (!document.hidden && myActiveTournament()) backfill().catch(() => {}); }, FAST_POLL_MS);
  }
  tickTimer = window.setInterval(() => {
    now = Date.now();
    if (!historyReady && Date.now() > historyDeadline) { historyReady = true; render(); }
    expirePendingMoves();
    dropUnconfirmedRowsIfDue().catch(() => {});
    readMyGamesFromChainIfDue().catch(() => {});
    claimTimeoutsIfDue();
    checkMonthRollover();
    if (document.hidden || !screenEl) return;
    checkWaitingRoom();
    if (view.name === "tournament" || view.name === "game") autoOpenMyGameIfNeeded();
    takeHeldBotChallengeIfReady();
    takeHeldArcadeChallengeIfReady();
    // A flag on the clock frees the board, shows Claim win and lifts the waiting overlay.
    if (view.name === "game" && gameScreenState(tournaments[view.tournamentId]?.games[view.gameId]) !== paintedGameState) render();
    // A bracket or game list whose game just ran out of time: drawn again with its winner.
    if (view.name === "tournament" && tournamentDecidedKey(tournaments[view.tournamentId]) !== paintedTournamentDecided) render();
    renderClocks();
  }, TICK_MS);
  showWaitingRoomIfSeated();
}

/**
 * May the dock take the player away from Chess Online? (iOS: the waiting room is a full-screen
 * cover nothing else is reachable from, and a player's live game hides the tab bar, its back
 * button asking first because leaving means resigning.) Resolves false in the waiting room -
 * Leave is the way out - and, on a live board of theirs, asks the leave-means-resign question:
 * true once they chose "Resign and leave", false for "Stay". Free everywhere else.
 * For a bot challenge link (`challenge`): while this player is seated or playing online the link
 * is held instead - false, and nothing is asked (iOS 8d5f925; see holdBotChallengeIfBusy).
 */
export async function chessTournamentsMayLeave({ challenge = null } = {}) {
  if (challenge && holdBotChallengeIfBusy(challenge)) return false;
  if (!active) return true;
  // A bot game on: leaving means resigning, and it asks (ui/chess-bots.js).
  if (view.name === "bots") return chessBotsMayLeave();
  if (view.name === "waiting") return false;
  if (view.name === "game" && isLockedIn()) {
    const t = tournaments[view.tournamentId];
    const game = t?.games[view.gameId];
    const ok = await resign(t, game, { leaving: true }).catch(() => false);
    if (ok) goBack();
    return ok;
  }
  return true;
}

/**
 * A bot challenge link never pops a board or a waiting room (iOS 8d5f925 ChessHomeView
 * .takeChallenge): while this player is seated or playing online it waits here until that is
 * over and Chess's home is showing, then opens. True when it was held. Play's top screen goes on
 * to Chess's home, as iOS's GamesView does for a challenge.
 */
function holdBotChallengeIfBusy(link) {
  if (!deps || !link) return false;
  now = Date.now();
  // An arcade round on screen holds it too, untouched (audit 2026-11-24 #11).
  if (arcadeRoundOpen()) { heldBotChallenge = link; return true; }
  if (!isBusyOnline()) return false;
  heldBotChallenge = link;
  if (view.name === "games" || view.name === "arcade") { view = { ...view, name: "home", tournamentId: null, gameId: null }; render(); }
  return true;
}
function takeHeldBotChallengeIfReady() {
  if (!heldBotChallenge || arcadeRoundOpen()) return;
  if (view.name === "games" || view.name === "arcade") { view = { ...view, name: "home", tournamentId: null, gameId: null }; render(); }
  if (view.name !== "home" || isBusyOnline()) return;
  openChessBotChallenge(heldBotChallenge);
}
/** Too busy online for a challenge link to open a bot screen (iOS 4922804 isBusyOnline): the
 *  rooms are still loading (a game in play may not be known yet), the player is seated or
 *  playing, or a game of theirs was decided on the clock lately with the claim not on chain yet -
 *  its winner is still on the board to claim it. */
function isBusyOnline() {
  if (!CHESS_ONLINE_ON) return false;
  if (!historyReady) return true;
  if (myActiveTournament()) return true;
  return T.hasRecentUnclaimedFlag(tournaments, me(), now);
}

/** A bot challenge link (KaPlay ddec987): the caller has the dock on KaPlay, and has asked
 *  chessTournamentsMayLeave({ challenge }) first. */
export function openChessBotChallenge(link) {
  if (!deps) return;
  heldBotChallenge = null;
  view = { ...view, name: "bots", tournamentId: null, gameId: null };
  selectedSquare = null;
  pendingPromotion = null;
  openChessBotChallengeScreen(link);
  render();
}

/**
 * An arcade challenge link (K 518fdc8c ArcadeLinkRouter.open): the game's home in KaPlay with the
 * score to beat. The caller has the dock on KaPlay. It never pops a game (audit 2026-11-24 #11):
 * while an arcade round is up, a bot game's board is up, or - Chess open - this player is seated or
 * playing online, it waits here and opens when that is over. `link.author` is the post's signer.
 */
export function openArcadeChallenge(link) {
  if (!deps || !link) return;
  now = Date.now();
  const chessOpen = !["games", "arcade"].includes(view.name);
  const mayOpen = arcadeChallengeMayOpen({
    arcadeRoundOpen: arcadeRoundOpen(),
    botGameOn: view.name === "bots" && chessBotBoardUp(),
    chessOpen,
    busyOnline: chessOpen && isBusyOnline(),
  });
  if (!mayOpen) { heldArcadeChallenge = link; return; }
  heldArcadeChallenge = null;
  view = { ...view, name: "arcade", tournamentId: null, gameId: null };
  selectedSquare = null;
  pendingPromotion = null;
  openArcadeGame(link.game, link);
  render();
}
function takeHeldArcadeChallengeIfReady() {
  if (heldArcadeChallenge) openArcadeChallenge(heldArcadeChallenge);
}

export function hideChessTournaments() {
  pauseArcade();
  if (!active) return;
  active = false;
  setServiceScanWanted([]);
  if (unsubscribeHits) { try { unsubscribeHits(); } catch { /* fine */ } unsubscribeHits = null; }
  window.clearInterval(pollTimer); pollTimer = null;
  window.clearInterval(fastPollTimer); fastPollTimer = null;
  window.clearInterval(tickTimer); tickTimer = null;
}

export function resetChessTournamentsForAccount() {
  resetChessBotsForAccount();
  resetArcadeForAccount();
  heldArcadeChallenge = null;
  chainReadAt.clear();
  nextChainReadAt = 0;
  pendingMoveGames.clear();
  pendingMoveSentAt.clear();
  claimedGames.clear();
  autoClaims.clear();
  lastGapRepageAt = 0;
  spectatorSwitchedFor = null;
  queuedPublicRoomId = null;
  queuedAt = 0;
  joinFeeText = null;
  // The old account's error is not the next one's (iOS 8d5f925 accountChanged).
  lastError = "";
  waitingWasSeated = false;
  waitingSeatExpiry = null;
  waitingLeftByChoice = false;
  paintedGameState = "";
  view = { name: "games", mode: "duel", tab: "play", tournamentId: null, gameId: null };
  boardId = "duel:month";
  selectedSquare = null;
  pendingPromotion = null;
  endOverlayFor = null;
  endHandledFor = null;
  reduceArena();
}

/** Clocks tick five times a second; the rest of the screen only re-renders on arena changes. */
function renderClocks() {
  const t = tournaments[view.tournamentId];
  if (view.name === "waiting") {
    const el = screenEl.querySelector("[data-chess-t-countdown]");
    const expiry = t ? T.seatExpiry(t, me()) : null;
    if (el) {
      const left = Math.max(0, (expiry ?? now) - now);
      el.textContent = clockText(left);
      el.classList.toggle("low", left < 30_000);
    }
    return;
  }
  if (view.name === "game") {
    const game = t?.games[view.gameId];
    if (!game) return;
    for (const color of [Chess.WHITE, Chess.BLACK]) {
      const el = screenEl.querySelector(`[data-chess-t-clock="${color}"]`);
      const chip = screenEl.querySelector(`[data-chess-t-chip="${color}"]`);
      if (!el) continue;
      const remaining = T.remainingMs(game, color, now);
      el.textContent = clockText(remaining, { tenths: true });
      // Red under twenty seconds, running or not (iOS clockChip).
      chip?.classList.toggle("low", remaining < 20_000);
    }
    const status = screenEl.querySelector("[data-chess-t-status]");
    if (status && !game.winner) {
      const text = gameStatusText(t, game);
      if (status.textContent !== text) status.textContent = text;
      // Grey once decided, a flag with the claim still to come included (iOS statusLine).
      status.classList.toggle("muted", T.isDecided(game, now));
    }
    const dots = screenEl.querySelector("[data-chess-t-waiting-dots]");
    if (dots) { const text = waitingOnOpponentText(); if (dots.textContent !== text) dots.textContent = text; }
    return;
  }
  // Rows with a running clock (bracket cards, Active games).
  for (const el of screenEl.querySelectorAll("[data-chess-t-clock-for]")) {
    const [tid, gid] = el.dataset.chessTClockFor.split("|");
    const game = tournaments[tid]?.games[gid];
    if (!game || game.winner) continue;
    el.textContent = clockText(T.remainingMs(game, game.board.sideToMove, now));
  }
}

void chooseDialog;
