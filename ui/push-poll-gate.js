// Fewer polls while Web Push is proven to work (K 01f71184, release audit 2026-11-27 B4/B5).
//
// With push registered and reliable, K sweeps the rooms the push covers and (when every group is
// pushed) its group pass every 5 minutes instead of every beat, and reads the inbox (first messages
// with no handshake) every second beat: each of those pushes, and a push fetches its own message at
// once. Desktop does the same where its Web Push covers that traffic:
//   - rooms: ui/broadcasts.js sweepClosedRooms skips a push-covered room (bell on, read from the
//     app-wide indexer) between safety-net sweeps; a room push fetches it (fetchRoomBeforePushBanner).
//   - groups: the sweep's one group pass (Desktop has no separate catch-up) runs at least every
//     3 minutes, K's group catch-up cadence, which is push-blind and reads invites; every sweep while
//     a group is open, or when any group or member isn't pushed (muted, hidden, past the cap).
//   - inbox: every second beat instead of every 5 s sweep.
// A push opens a 20 s window in which its kind is read on every sweep (the indexer may push a
// moment before it serves the row) - a room push its own room (audit 2026-11-29 #3), on every beat
// until its message is in or about 30 s pass (K e0ecf6ec, roomPushWindowMs) - and coming
// back to the page reads everything again. A turn whose read failed is due again at once (#5).
// Anything else, and everything while push isn't registered or not yet proven, is unchanged.
//
// "Reliable" is K's PushReliabilityState, kept in memory per account and per kind (audit
// 2026-11-29 #2): an incoming 1:1 message from a chat the push watches, a room message in a room it
// covers, a group message from a stream it watches, is looked for in public/sw.js's arrivals ledger
// a minute later (pushArrivedRecently), or among the pushes the open page heard (a group push in
// front skips the ledger). Found: that kind is reliable. Three misses in a row:
// unreliable. The inbox goes by the 1:1 kind, the group pass by the group kind, the rooms by the
// room kind, so a server that sends chat pushes but no room pushes never slows the rooms. A
// browser that subscribes but never delivers (Brave without push messaging, a blocked push
// service) is never trusted, and a page load starts over as unknown.
//
// No DOM at import beyond an optional visibilitychange listener: tools/test-ios-01f71184-chats.mjs
// runs it in node.
import { beatIntervalMs } from "./foreground-beat.js";

export const PUSH_OBSERVATION_GRACE_MS = 60_000;
export const PUSH_MISSES_UNRELIABLE = 3;
/** K's room and group safety net with push working. */
export const PUSH_SAFETY_NET_MS = 5 * 60_000;
/** Desktop's group pass is also K's push-blind catch-up (invites, control): K runs that every 3 min. */
export const GROUP_PASS_PUSH_MS = 3 * 60_000;
/** After a push, its kind is read on every sweep for this long. */
export const PUSH_FORCE_WINDOW_MS = 20_000;
/** A pushed room's window (K e0ecf6ec PublicChatService.pushedRoomWindowLength): at least one beat
 *  falls inside it - 30 s, or the beat when longer (60 s on an expensive connection) - plus 5 s.
 *  It ends early once every pushed message it waits for is in the room (`roomArrived`). */
export const ROOM_PUSH_WINDOW_MIN_MS = 30_000;
export function roomPushWindowMs(beatMs = 30_000) {
  return Math.max(ROOM_PUSH_WINDOW_MIN_MS, Number(beatMs) || 0) + 5_000;
}
const TXID_SHAPED = /^[0-9a-f]{64}$/i;
/** A message older than this when it's found isn't checked: its push may be off the arrivals
 *  ledger (30 min) by the time the grace is over. Wider than the 3-minute banner rule, so a room or
 *  group found by the slowed safety net still counts as a miss. */
export const PUSH_OBSERVE_MAX_AGE_MS = 20 * 60_000;
/** How long the open page remembers a push it heard (the ledger's half hour). */
const HEARD_MS = 30 * 60_000;
/** Slack: a beat-aligned timer lands a moment either side of an interval. */
const SLACK_MS = 5_000;

const GROUP_PUSH_TYPES = new Set(["group_message", "group_control"]);
/** Push kinds that aren't 1:1 or inbox traffic. */
const OTHER_PUSH_TYPES = new Set(["broadcast", "kaposts", "name_event", "address_activity"]);
/** The kinds whose pushes are proven apart: 1:1 (and the inbox), group, room. */
export const PUSH_RELIABILITY_KINDS = Object.freeze(["chat", "group", "room"]);
const reliabilityKind = (kind) => (PUSH_RELIABILITY_KINDS.includes(kind) ? kind : "chat");
const roomKey = (name) => String(name || "").trim().replace(/^#/, "").toLowerCase();

/** K's PushReliabilityState for one account: "unknown" | "reliable" | "unreliable". */
export function createPushReliability({
  arrived,
  graceMs = PUSH_OBSERVATION_GRACE_MS,
  missLimit = PUSH_MISSES_UNRELIABLE,
  setTimer = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  let state = "unknown";
  let misses = 0;
  let account = "";
  let generation = 0;
  const pending = new Set();
  function outcome(got) {
    if (got) { misses = 0; state = "reliable"; return; }
    misses += 1;
    if (misses >= missLimit) state = "unreliable";
  }
  return {
    state: () => state,
    account: () => account,
    misses: () => misses,
    reset(nextAccount = "") {
      state = "unknown";
      misses = 0;
      pending.clear();
      generation += 1;
      account = nextAccount;
    },
    /** An incoming message the push should have announced: checked once the grace is over. */
    observe(txId) {
      const key = String(txId || "").trim().toLowerCase();
      if (!key || pending.has(key) || typeof arrived !== "function") return false;
      pending.add(key);
      const started = generation;
      const timer = setTimer(async () => {
        if (started !== generation) return;
        pending.delete(key);
        let got;
        try { got = Boolean(await arrived(key)); } catch { return; }
        if (started === generation) outcome(got);
      }, graceMs);
      timer?.unref?.();
      return true;
    },
    outcome,
  };
}

/** Whether a safety-net interval has passed since `lastAt` (0 = never). */
export function intervalDue(lastAt, intervalMs, nowMs) {
  return !lastAt || nowMs - lastAt >= intervalMs - SLACK_MS;
}

/**
 * The gate the sweeps ask. `configure()` it from the app; until then (and whenever push isn't
 * operational) every turn is due, as before.
 *   operational(): Web Push is on and registered for this account
 *   account(): the signed-in address
 *   arrived(txId): a push for this message reached this browser (web-push.js pushArrivedRecently)
 *   pushCoversGroups(): every group and member is in the push registration
 */
export function createPushPollGate({
  now = () => Date.now(),
  beatMs = () => beatIntervalMs(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  listen = true,
} = {}) {
  let deps = { operational: () => false, account: () => "", arrived: null, pushCoversGroups: () => false };
  // Pushes the open page heard (public/sw.js "kachat:push"), by txid: a group push while the app
  // is in front is held back from the worker's arrivals ledger (the app banners it), so the ledger
  // alone would count it as a miss.
  const heard = new Map();
  const heardRecently = (key) => { const at = heard.get(key); return Boolean(at) && now() - at < HEARD_MS; };
  const arrived = async (key) => heardRecently(key) || Boolean(await deps.arrived?.(key));
  const reliabilities = Object.fromEntries(PUSH_RELIABILITY_KINDS.map((kind) => [kind, createPushReliability({ arrived, setTimer })]));
  let inboxAt = 0;
  let groupsAt = 0;
  let roomsAt = 0;
  let inboxForcedUntil = 0;
  let groupsForcedUntil = 0;
  /** room -> { until, txIds }: until when a push for it has it read on every sweep, and the pushed
   *  messages it still waits for (K e0ecf6ec pushedRoomWindows) */
  const roomsForcedUntil = new Map();
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

  /** The account push is working for, or "" (each kind's proof then starts over). */
  function pushAccount() {
    const account = String(safe(() => deps.account(), "") || "").toLowerCase();
    const all = Object.values(reliabilities);
    if (!account || !safe(() => deps.operational(), false)) {
      for (const r of all) if (r.account() || r.state() !== "unknown") r.reset("");
      return "";
    }
    for (const r of all) if (r.account() !== account) r.reset(account);
    return account;
  }
  /** Web Push is on, registered and proven for this kind ("chat" | "group" | "room"). */
  function pushIsReliable(kind = "chat") {
    if (!pushAccount()) return false;
    return reliabilities[reliabilityKind(kind)].state() === "reliable";
  }

  /** The page is back in front: the next turn of each kind reads everything (K resets its sweeps
   *  on coming to the foreground). */
  function backInFront() { inboxAt = 0; groupsAt = 0; roomsAt = 0; }

  const gate = {
    configure(next = {}) { deps = { ...deps, ...next }; },
    pushIsReliable,
    reliabilityState: (kind = "chat") => { pushIsReliable(kind); return reliabilities[reliabilityKind(kind)].state(); },
    backInFront,
    /** A live incoming message the push should have announced (its txid): a 1:1 message from a
     *  chat the push watches ("chat"), a group message from a watched stream ("group"), a room
     *  message in a room the push covers ("room"). */
    observeIncoming(txId, kind = "chat", at = 0) {
      if (!pushAccount()) return false;
      // found too late for its push to be on record (`at`: its block time)
      if (Number(at) > 0 && now() - Number(at) > PUSH_OBSERVE_MAX_AGE_MS) return false;
      return reliabilities[reliabilityKind(kind)].observe(txId);
    },
    /** The open page heard a push (any kind) for this txid. */
    heard(txId) {
      const key = String(txId || "").trim().toLowerCase();
      if (!key) return;
      const t = now();
      heard.set(key, t);
      if (heard.size > 500) for (const [k, at] of heard) if (t - at >= HEARD_MS || heard.size > 500) heard.delete(k);
    },
    /** A push reached the open page (public/sw.js "kachat:push"): its kind is read at once - a
     *  room push its room (`channel`), on every beat until its message (`txId`) is in or about
     *  30 s pass (K e0ecf6ec); another push for the room extends the window. */
    pushed(type, channel = "", txId = "") {
      const kind = String(type || "");
      const until = now() + PUSH_FORCE_WINDOW_MS;
      if (GROUP_PUSH_TYPES.has(kind)) groupsForcedUntil = until;
      else if (kind === "broadcast") {
        const name = roomKey(channel);
        if (!name) return;
        const entry = roomsForcedUntil.get(name) || { until: 0, txIds: new Set() };
        entry.until = Math.max(entry.until, now() + roomPushWindowMs(safe(() => beatMs(), 30_000)));
        const id = String(txId || "").trim().toLowerCase();
        if (TXID_SHAPED.test(id)) entry.txIds.add(id);
        roomsForcedUntil.set(name, entry);
      }
      else if (!OTHER_PUSH_TYPES.has(kind)) inboxForcedUntil = until;
    },
    /** A push for this room is still waiting for its message: the sweep reads it, whatever its
     *  pace (and with its bell off: a mention's push). */
    roomForced(name) {
      const key = roomKey(name);
      const until = roomsForcedUntil.get(key)?.until || 0;
      if (!until) return false;
      if (now() < until) return true;
      roomsForcedUntil.delete(key);
      return false;
    },
    /** After a read of the room: its window ends once every pushed message it waited for is in
     *  (`has(txId)`). A push with no txid keeps the window for its time. */
    roomArrived(name, has) {
      const key = roomKey(name);
      const entry = roomsForcedUntil.get(key);
      if (!entry || !entry.txIds.size || typeof has !== "function") return;
      for (const id of [...entry.txIds]) if (safe(() => has(id), false)) entry.txIds.delete(id);
      if (!entry.txIds.size) roomsForcedUntil.delete(key);
    },
    /** The sweep's inbox read: every sweep, or every second beat while push is reliable. */
    takeInboxTurn({ catchUp = false } = {}) {
      const t = now();
      const due = catchUp || !pushIsReliable("chat") || t < inboxForcedUntil || intervalDue(inboxAt, 2 * beatMs(), t);
      if (due) inboxAt = t;
      return due;
    },
    /** The sweep's group pass: every sweep, or at least every GROUP_PASS_PUSH_MS while group
     *  pushes are reliable, push covers every group and none is open. */
    takeGroupTurn({ catchUp = false, groupOpen = false } = {}) {
      const t = now();
      const due = catchUp || groupOpen || t < groupsForcedUntil || !pushIsReliable("group")
        || !safe(() => deps.pushCoversGroups(), false) || intervalDue(groupsAt, GROUP_PASS_PUSH_MS, t);
      if (due) groupsAt = t;
      return due;
    },
    /** The read a turn was taken for failed ("inbox" | "groups" | "rooms"): the next sweep reads
     *  it again instead of waiting out the slot. */
    turnFailed(kind) {
      if (kind === "inbox") inboxAt = 0;
      else if (kind === "groups") groupsAt = 0;
      else if (kind === "rooms") roomsAt = 0;
    },
    /** The closed-room sweep: true when the push-covered rooms are due too (always, unless room
     *  pushes are reliable and a covered sweep ran in the last 5 minutes). */
    takeCoveredRoomsTurn() {
      const t = now();
      const due = !pushIsReliable("room") || intervalDue(roomsAt, PUSH_SAFETY_NET_MS, t);
      if (due) roomsAt = t;
      return due;
    },
    // for tests
    _reliability: reliabilities.chat,
    _reliabilities: reliabilities,
  };
  if (listen && typeof document !== "undefined" && document?.addEventListener) {
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") backInFront(); });
  }
  return gate;
}

/** The app's one gate (ui/app.js configures it; ui/broadcasts.js asks it). */
export const pushPollGate = createPushPollGate();
