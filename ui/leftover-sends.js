// Sends left pending by a run that ended (iOS fdb32549, MESSAGING.md "When a send's outcome isn't
// known"). A closed tab takes the send's work with it, so its bubble would stay on Sending for good.
// After the account's first look at that chat this run, a delivered copy replaces the row and
// anything left is marked failed so Retry appears (room rows: "Not confirmed", iOS 33095ac; group
// rows too, K e0ecf6ec). A copy delivered later still replaces it. No DOM,
// so tools/test-leftover-sends.mjs runs it under node.

import { sniffPartTag } from "../engine/voice-parts.js";

let runStartedAt = Date.now();
/** Another account opened: what the one before it was still sending is cut off as by a closed tab, so its rows settle when
 *  it's opened again. They stayed on Sending until a reload. */
export function startAccountRun(at = Date.now()) { runStartedAt = Math.max(runStartedAt, Number(at) || 0); }
const currentRun = () => runStartedAt;

// A delivered copy's time comes from the chain and a row's from this device's clock.
const CLOCK_SLACK_MS = 10 * 60 * 1000;
const FAILED = "failed";
const SENT_STATUSES = new Set(["confirmed", "broadcast"]);

/** A row that was still being sent when its run ended: nothing is working on it now. */
export function isLeftoverSend(message, { idOf = (m) => m.txid, runStartedAt = currentRun() } = {}) {
  if (!message || idOf(message) || message.status === FAILED || SENT_STATUSES.has(message.status)) return false;
  return Number(message.createdAt || 0) < runStartedAt;
}

/** How far apart a Failed row's send and a copy read back may be for the copy to be that send (K
 *  e0ecf6ec ChatService.failedRowTakeoverWindowMs, audit 2026-11-29 C3): an old identical message
 *  read back from history, or sent from another device, turned an unrelated Failed one into Sent. */
export const FAILED_ROW_TAKEOVER_WINDOW_MS = 5 * 60 * 1000;

/** The oldest row a delivered copy stands for: unsent or failed, with the same text, not newer.
 *  `failedWindowMs` (1:1): a Failed row only for a copy sent within that long of it; a copy with no
 *  time yet (the mempool) counts as now. */
export function undeliveredRowFor(messages, delivered, { idOf = (m) => m.txid, mine = (m) => m.direction === "outgoing", runStartedAt = currentRun(), failedWindowMs = null, now = Date.now() } = {}) {
  const text = String(delivered?.text ?? "");
  if (!text) return null;
  const deliveredAt = Number(delivered.createdAt || 0);
  const copyAt = deliveredAt > 0 ? deliveredAt : Number(now) || Date.now();
  let found = null;
  for (const row of messages || []) {
    if (row === delivered || !mine(row) || idOf(row) || String(row.text ?? "") !== text) continue;
    if (row.status !== FAILED && !isLeftoverSend(row, { idOf, runStartedAt })) continue;
    if (deliveredAt && Number(row.createdAt || 0) > deliveredAt + CLOCK_SLACK_MS) continue;
    if (failedWindowMs != null && row.status === FAILED && Math.abs(copyAt - Number(row.createdAt || 0)) > failedWindowMs) continue;
    if (!found || Number(row.createdAt || 0) < Number(found.createdAt || 0)) found = row;
  }
  return found;
}

/** How long after a Failed message the same text going out settles it. */
export const FAILED_TWIN_WINDOW_MS = 60 * 60 * 1000;

/** Without the Failed messages that went out after all (K f4e704f4 withoutFailedTwins, owner 2026-12-25): the same content to
 *  the same person, Sent, at the Failed one's time or up to an hour after its last try (`triedAt`, by message id). Whether K
 *  was told a send failed that had landed, or the text was typed again, the Failed bubble beside the delivered one was only
 *  a duplicate. One sent before it settles nothing: that's another message. Never a payment (`isText` says no): two of one
 *  amount are two payments. The same array when nothing goes. */
export function withoutFailedTwins(messages, { isText = () => true, triedAt = new Map() } = {}) {
  const mine = (m) => m?.direction === "outgoing" && isText(m);
  const failed = (messages || []).filter((m) => mine(m) && m.status === FAILED && !m.txid);
  if (!failed.length) return messages;
  const settled = new Set(failed.filter((row) => {
    const from = Number(row.createdAt || 0);
    const until = Math.max(from, Number(triedAt.get(row.id) || 0)) + FAILED_TWIN_WINDOW_MS;
    return messages.some((m) => m.txid && SENT_STATUSES.has(m.status) && mine(m) && m.messageType === row.messageType
      && Number(m.createdAt || 0) >= from && Number(m.createdAt || 0) <= until && String(m.text ?? "") === String(row.text ?? ""));
  }));
  return settled.size ? messages.filter((m) => !settled.has(m)) : messages;
}

/** A group send left by an ended run (K e0ecf6ec GroupStore.settlePendingMessages, audit 2026-11-29
 *  G4): it may have gone out, so it shows "Not confirmed" (no Retry, which could send it twice),
 *  not Failed. A delivered copy arriving later still takes its place. */
export const GROUP_UNCONFIRMED = "unconfirmed";

/** Group rows: those with a delivered copy go, and the rest are marked Not confirmed. Changes
 *  `messages` in place and returns how many rows changed. */
export function settleLeftoverGroupRows(messages, { mine, runStartedAt = currentRun() } = {}) {
  const idOf = (m) => m.txId;
  let changed = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index];
    if (!mine(row) || !isLeftoverSend(row, { idOf, runStartedAt })) continue;
    const delivered = messages.some((other) => other !== row && mine(other) && other.txId && String(other.text ?? "") === String(row.text ?? "")
      && Number(other.createdAt || 0) + CLOCK_SLACK_MS >= Number(row.createdAt || 0));
    if (delivered) messages.splice(index, 1);
    else if (row.status !== GROUP_UNCONFIRMED) row.status = GROUP_UNCONFIRMED;
    else continue; // settled on an earlier run already
    changed += 1;
  }
  return changed;
}

// A room's delivered copy may carry a block time a little before the pending row's clock time.
const ROOM_COPY_SLACK_MS = 300_000;

/** A room send whose outcome is unknown (iOS 33095ac): it may have landed, so it shows "Not
 *  confirmed" with no Retry, which could post and pay twice. */
export const ROOM_UNCONFIRMED = "unconfirmed";
const ROOM_PENDING_ID = /^pending-/;

/** Room rows still "pending" that no send of this run is working on (`keeping` holds the pending
 *  ids this run started), and "Not confirmed" rows from earlier runs whose id never became a
 *  transaction's: one whose delivered copy is here (same sender and content, sent, block time at
 *  most five minutes before the row's) goes. The rest may have landed while the app was closed, so
 *  they show "Not confirmed" rather than a Retry that could pay twice (iOS 33095ac
 *  PublicChatStore.settlePendingMessages). Changes `messages` in place and returns how many rows
 *  changed. */
export function settleLeftoverRoomRows(messages, { keeping = new Set() } = {}) {
  let changed = 0;
  // A voice note's parts go one after another, so of a note's parts still pending only the first
  // can have been submitted when the run ended: the later ones never went out and are Failed, for
  // Retry (KaPost 369794e), not "Not confirmed".
  const firstPending = new Map(); // note key -> lowest pending part index
  const partOf = (row) => {
    const tag = sniffPartTag(String(row?.content ?? ""));
    return tag ? { key: `${String(row.senderAddress || "").toLowerCase()}|${tag.id}|${tag.count}`, index: tag.index } : null;
  };
  for (const row of messages) {
    if (row?.status !== "pending" || keeping.has(row.txId)) continue;
    const part = partOf(row);
    if (part && !(firstPending.get(part.key) <= part.index)) firstPending.set(part.key, part.index);
  }
  for (const row of messages) {
    if (row?.status !== "pending" || keeping.has(row.txId)) continue;
    const part = partOf(row);
    if (part && part.index > firstPending.get(part.key)) { row.status = FAILED; changed += 1; }
  }
  // One delivered copy settles one leftover row (KaPost b78fdb0): two sends of the same text with
  // one copy on chain leave the other Not confirmed, not both gone.
  const usedCopies = new Set();
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index];
    const leftover = row?.status === "pending"
      || (row?.status === ROOM_UNCONFIRMED && ROOM_PENDING_ID.test(String(row.txId || "")));
    if (!leftover || keeping.has(row.txId)) continue;
    const delivered = messages.find((other) => other !== row && !other.status && !usedCopies.has(other)
      && other.senderAddress === row.senderAddress
      && String(other.content ?? "") === String(row.content ?? "")
      && Number(other.blockTime || 0) >= Number(row.blockTime || 0) - ROOM_COPY_SLACK_MS);
    if (delivered) {
      usedCopies.add(delivered);
      messages.splice(index, 1);
      changed += 1;
    } else if (row.status !== ROOM_UNCONFIRMED) {
      row.status = ROOM_UNCONFIRMED;
      changed += 1;
    }
  }
  return changed;
}

/** A room send that ended in an unknown outcome (iOS 33095ac PublicChatStore.markMessageUnconfirmed):
 *  the row takes the transaction's id, so its delivered copy settles it (settleRoomCopy), and is
 *  "Not confirmed". A copy already here means it landed: the row goes. Without a txid the row keeps
 *  its pending id (settleLeftoverRoomRows matches it by content). Returns the list to store. */
export function markRoomRowUnconfirmed(messages, pendingId, txid) {
  const list = Array.isArray(messages) ? messages : [];
  const id = String(txid || "").trim().toLowerCase();
  const real = /^[0-9a-f]{64}$/.test(id) ? id : null;
  if (real && list.some((m) => m.txId === real && m.txId !== pendingId)) return list.filter((m) => m.txId !== pendingId);
  return list.map((m) => (m.txId === pendingId ? { ...m, txId: real || m.txId, status: ROOM_UNCONFIRMED } : m));
}

/** A delivered room row whose id is already stored: a "Not confirmed" row with that id did go out,
 *  so it turns sent with the chain's time (iOS 33095ac PublicChatStore.insertMessages). A sent row
 *  still on this device's clock (`localTime`, set when the send answered) takes the copy's time
 *  too, once (audit 2026-11-25 #25): a skewed clock no longer misplaces it, nor makes it look
 *  missing from the indexer's span. Returns whether a row changed. */
export function settleRoomCopy(messages, txId, blockTime) {
  const row = (messages || []).find((m) => m.txId === txId && (m.status === ROOM_UNCONFIRMED || (m.localTime && !m.status)));
  if (!row) return false;
  delete row.status;
  delete row.localTime;
  if (Number(blockTime) > 0) row.blockTime = Number(blockTime);
  return true;
}
