// Payment-pool envelopes and the one that lives on: `payment_notice` (iOS 927322b,
// ChatService+PaymentPools / PaymentPoolCodec, MESSAGING.md "Chat Payments From a Spending
// Address").
//
// A 1:1 chat payment From a spending address is a plain transfer the payee can't place (they
// have never seen that address), so the payer's chatting address sends an encrypted
// `payment_notice` in the chat right after it, and both sides file the payment in their 1:1 chat:
//   {"type":"payment_notice","txId":"<64 hex>","amountSompi":<int>,"address":"<payee's chatting address>","memo":"<optional>"}
// After Raise the Fee the new try's notice also carries "replaces":"<the earlier try's txid>" (K audit 2026-12-20 M1, MESSAGING.md):
// only one of the tries can land, so both sides drop the earlier one's bubble. Clients that don't know it ignore it.
// `addr_pool` / `addr_pool_request` are retired (iOS 6333dd3): dropped silently, never bubbles.
// A notice naming any other address (an old app paying one of our former pool addresses) is
// dropped too (XP-023).
//
// `token_payment_notice` (KaChat iOS 5b7c772c, Send Dollars) is the same kind of invisible envelope
// for a kUSDT payment; its shape and checks live in engine/token-payment-notice.js.
//
// Pure helpers only - no DOM, no network - so tools/test-payment-notice.mjs can run them.

import { GIFT_NOTE_TYPE, parseGiftNote } from "./kaspa-gift.js";
import { parseTokenPaymentNoticeText, TOKEN_PAYMENT_NOTICE_TYPE } from "./token-payment-notice.js";
import { checkedSompiSum, MAX_SUPPLY_SOMPI } from "./amounts.js";
import { parseExactJson, jsonU64 } from "./kusdt.js";

/** The longest note a notice carries or shows (iOS PaymentNoticeContent.maxMemoLength). */
export const PAYMENT_NOTICE_MAX_MEMO_LENGTH = 500;

let graphemeSegmenter = null;
function graphemes(text) {
  const value = String(text ?? "");
  try {
    graphemeSegmenter = graphemeSegmenter || new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(graphemeSegmenter.segment(value), (part) => part.segment);
  } catch {
    return Array.from(value);
  }
}

/** A memo as a notice carries it: trimmed, at most PAYMENT_NOTICE_MAX_MEMO_LENGTH characters
 *  (Swift's `prefix` counts characters, so graphemes here). */
export function clampPaymentNoticeMemo(memo) {
  const chars = graphemes(String(memo ?? "").trim());
  return (chars.length > PAYMENT_NOTICE_MAX_MEMO_LENGTH ? chars.slice(0, PAYMENT_NOTICE_MAX_MEMO_LENGTH).join("") : chars.join("")).trim();
}

/**
 * One of the three payment-pool envelope shapes, or null for anything else (unknown `type`
 * values fall through to the normal message pipeline, per the wire contract). The same shape
 * checks as iOS PaymentPoolCodec.parse: `{`-prefix and size guard first, since this runs on every
 * intercepted message.
 *   { kind: "pool" } | { kind: "request" } | { kind: "notice", notice: { txId, amountSompi, address, memo } }
 *   | { kind: "tokenNotice", notice: { token, txId, index, amount, address } }
 *   | { kind: "giftNote", notice: { address, amountSompi, expiresAt, txId } | null }
 * `notice` here is only well-formed, not yet valid: see validPaymentNotice / validTokenPaymentNotice.
 * A token notice of the wrong shape is null, as iOS's Codable decode fails (older clients and a
 * malformed one show it as text).
 */
export function parsePaymentPoolEnvelope(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed.startsWith("{") || trimmed.length > 100_000) return null;
  let parsed;
  // every integer of 16+ digits kept exact (audit 2026-11-29 #7): a big amountSompi never rounds
  try { parsed = parseExactJson(trimmed); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (parsed.type === "addr_pool") return Array.isArray(parsed.addresses) ? { kind: "pool" } : null;
  if (parsed.type === "addr_pool_request") return { kind: "request" };
  // a Kaspa Gift's note to oneself: never a bubble, whoever it's from (K 7d1617b9 KaspaGiftNote)
  if (parsed.type === GIFT_NOTE_TYPE) return { kind: "giftNote", notice: parseGiftNote(trimmed) };
  if (parsed.type === TOKEN_PAYMENT_NOTICE_TYPE) {
    const notice = parseTokenPaymentNoticeText(trimmed);
    return notice ? { kind: "tokenNotice", notice } : null;
  }
  if (parsed.type === "payment_notice") {
    // Codable's shape: strings, a non-negative integer amount (a UInt64, read exactly: a JSON
    // number, or the digit string parseExactJson made of a 16+ digit one), an optional string memo.
    const amount = parsed.amountSompi;
    if (typeof parsed.txId !== "string" || typeof parsed.address !== "string") return null;
    if (typeof amount !== "number" && !(typeof amount === "string" && /^[0-9]{16,}$/.test(amount))) return null;
    const amountSompi = jsonU64(amount);
    if (amountSompi == null) return null;
    if (parsed.memo != null && typeof parsed.memo !== "string") return null;
    if (parsed.replaces != null && typeof parsed.replaces !== "string") return null;
    return {
      kind: "notice",
      notice: {
        txId: parsed.txId,
        amountSompi,
        address: parsed.address,
        memo: typeof parsed.memo === "string" ? parsed.memo : "",
        replaces: typeof parsed.replaces === "string" ? parsed.replaces : "",
      },
    };
  }
  return null;
}

/** The notice from an envelope's text, or null when it is not a payment_notice. */
export function parsePaymentNotice(text) {
  const envelope = parsePaymentPoolEnvelope(text);
  return envelope?.kind === "notice" ? envelope.notice : null;
}

/**
 * A notice the app may file (iOS handlePaymentNotice's guards), normalized - or null to drop it:
 * the txId is 64 hex characters, the amount above zero and within the supply, and the address it names is `paidAddress`
 * (the receiving side's chatting address: ours for a notice we received, the contact's for our own
 * notice read back). Returns { txId (lowercase), amountSompi (BigInt), address, memo (clamped), replaces (a txid, or null) }.
 */
export function validPaymentNotice(notice, paidAddress) {
  if (!notice) return null;
  const txId = String(notice.txId || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(txId)) return null;
  let amountSompi;
  try { amountSompi = BigInt(notice.amountSompi); } catch { return null; }
  // within the supply (K 3404f8b7)
  if (amountSompi <= 0n || amountSompi > MAX_SUPPLY_SOMPI) return null;
  const address = String(notice.address || "").trim();
  if (!address || !paidAddress || address.toLowerCase() !== String(paidAddress).trim().toLowerCase()) return null;
  const replaces = String(notice.replaces || "").trim().toLowerCase();
  return { txId, amountSompi, address, memo: clampPaymentNoticeMemo(notice.memo), replaces: /^[0-9a-f]{64}$/.test(replaces) && replaces !== txId ? replaces : null };
}

/** The envelope the chatting address sends after a payment From a spending address (iOS
 *  sendSpendingPaymentNotice): txId lowercased, memo trimmed and clamped, omitted when empty.
 *  The amount is written as an exact integer (BigInt sompi never goes through a float). */
export function encodePaymentNotice({ txId, amountSompi, address, memo = "", replaces = null }) {
  const id = String(txId || "").trim().toLowerCase();
  let amount;
  try { amount = BigInt(amountSompi); } catch { return ""; }
  if (!id || amount <= 0n || !address) return "";
  const note = clampPaymentNoticeMemo(memo), earlier = String(replaces || "").trim().toLowerCase();
  return `{"type":"payment_notice","txId":${JSON.stringify(id)},"amountSompi":${amount.toString()},"address":${JSON.stringify(String(address))}${note ? `,"memo":${JSON.stringify(note)}` : ""}${/^[0-9a-f]{64}$/.test(earlier) && earlier !== id ? `,"replaces":${JSON.stringify(earlier)}` : ""}}`;
}

// --- Tries that lost to a raised fee (K audit 2026-12-20 M1) ---
//
// A payment whose fee was raised has two ids; only one lands. The notice for the other one never stands for a payment: per account,
// the newest 500, `{ [entry]: when it was marked, ms }`. An entry is the bare txid when this account's own K said so (its own raise,
// or its own notice read back), else "<contact>|<txid>": a contact's notice speaks only for the notices that contact sends, so one
// naming someone else's payment can't hide it.
export const LOST_PAYMENT_TRIES_KEPT = 500;
const lostEntry = (txId, scope) => { const id = String(txId || "").toLowerCase(); return scope ? `${String(scope).toLowerCase()}|${id}` : id; };
/** `tries` with this one lost since `at`; the same object when a later word is already there. */
export function withLostPaymentTry(tries, txId, { scope = null, at = Date.now() } = {}) {
  const entry = lostEntry(txId, scope), now = tries && typeof tries === "object" && !Array.isArray(tries) ? tries : {};
  if (now[entry] != null && Number(now[entry]) >= at) return now;
  const all = Object.entries({ ...now, [entry]: at }).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, LOST_PAYMENT_TRIES_KEPT);
  return Object.fromEntries(all);
}
export function withoutLostPaymentTry(tries, txId, { scope = null } = {}) {
  const entry = lostEntry(txId, scope);
  if (!tries || !(entry in tries)) return tries || {};
  const next = { ...tries };
  delete next[entry];
  return next;
}
/** When it was last marked lost, by this account's own word or (with `scope`) by that contact's; null when it isn't. */
export function lostPaymentTryAt(tries, txId, { scope = null } = {}) {
  const marks = [tries?.[lostEntry(txId, null)], scope ? tries?.[lostEntry(txId, scope)] : null].filter((at) => at != null).map(Number);
  return marks.length ? Math.max(...marks) : null;
}
/** A notice read (`at`: its own time): the try it names is lost, and the one it's for counts again, even one an earlier notice had
 *  replaced (it landed after all). The newer word wins, whatever order notices are read in. Returns `{ tries, drop }`: `drop` when
 *  this notice's own try is one that lost. */
export function lostTriesAfterNotice(tries, { txId, replaces }, { scope = null, at = Date.now() } = {}) {
  let next = tries || {};
  if (replaces && (lostPaymentTryAt(next, txId, { scope }) ?? -Infinity) <= at) {
    next = withoutLostPaymentTry(next, txId, { scope });
    next = withLostPaymentTry(next, replaces, { scope, at });
  }
  return { tries: next, drop: lostPaymentTryAt(next, txId, { scope }) != null };
}

/** A notice-filed payment bubble's text, the template every payment bubble uses ("Received X KAS",
 *  "Sent X KAS — memo"), which parsePaymentCardParts reads back for the card. */
export function paymentNoticeText({ amountKas, unit = "KAS", memo = "", outgoing = false }) {
  const head = `${outgoing ? "Sent" : "Received"} ${amountKas} ${unit}`;
  return memo ? `${head} — ${memo}` : head;
}

/** A chat payment's notification body, under the payer's name as the title (iOS dcb329a
 *  NotificationService.handlePayment): "Sent you 1.5 KAS" - the amount without trailing zeros -
 *  or "Sent you a payment" when the amount is unknown or zero. `amountSompi` (integer sompi) wins
 *  over `amountKas` (KAS text); `unit` is the network's (TKAS on testnet, as iOS unitLabel). A
 *  notice-filed payment is not one of these: it reads "Received payment", never the amount it
 *  claims (iOS 927322b, IOS-080). */
export function chatPaymentNotificationBody({ amountSompi = null, amountKas = null, unit = "KAS" } = {}) {
  let sompi = null;
  try {
    if (amountSompi != null && String(amountSompi).trim() !== "") sompi = BigInt(amountSompi);
  } catch { sompi = null; }
  if (sompi == null && amountKas != null) {
    const m = /^\s*([0-9]+)(?:\.([0-9]*))?\s*$/.exec(String(amountKas));
    if (m) {
      const fraction = String(m[2] || "").slice(0, 8).padEnd(8, "0");
      sompi = BigInt(m[1]) * 100_000_000n + BigInt(fraction);
    }
  }
  if (sompi == null || sompi <= 0n) return "Sent you a payment";
  const whole = sompi / 100_000_000n;
  const fraction = (sompi % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `Sent you ${whole}${fraction ? `.${fraction}` : ""} ${unit}`;
}

/** What a REST transaction (`/transactions/{txid}`) paid `address`, in BigInt sompi. An amount or a
 *  sum past u64 (or negative) pays nothing, so it can't match a claim (K 01f71184 audit R6). */
export function sompiPaidToAddress(tx, address) {
  const target = String(address || "").trim().toLowerCase();
  if (!target) return 0n;
  const amounts = [];
  for (const output of Array.isArray(tx?.outputs) ? tx.outputs : []) {
    const outputAddress = String(output?.script_public_key_address || output?.scriptPublicKeyAddress || "").toLowerCase();
    if (outputAddress !== target) continue;
    amounts.push(output?.amount ?? 0);
  }
  return checkedSompiSum(amounts) ?? 0n;
}

/**
 * Where a notice may put the payment it names (IOS-083, iOS 3eaa0b6), given every stored row with
 * that txid - `{ chat: "this" | "self" | "other", direction, messageType, fromKnown }` (`fromKnown`:
 * its sender is a contact or ours) - and the notice's direction:
 *   "file" - shown nowhere yet: a new bubble in this chat;
 *   "move" - shown only in the self-chat, as received payments from an address that is no contact
 *            (a plain transfer, "From: <address>"), and the notice is one we received: it moves
 *            into this chat - the first notice to claim it wins;
 *   "drop" - anything else. A row in this chat is already placed (never refiled the other way
 *            round), and a row in any other chat - another contact's payment, or a message we sent
 *            someone - is never taken by a notice.
 */
export function paymentNoticePlacement(rows, direction) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return "file";
  if (list.some((row) => row?.chat !== "self")) return "drop";
  const plainReceived = list.every((row) => row.direction === "incoming" && row.messageType === "payment" && !row.fromKnown);
  return direction === "incoming" && plainReceived ? "move" : "drop";
}

/**
 * The chain's verdict on a notice we received (IOS-083), from the REST transaction read with its
 * inputs resolved (`resolve_previous_outpoints=light`): `{ ok: true }` only when it pays
 * `paidAddress` exactly `claimedSompi`, carries no payload (a chat payment From a spending address
 * is a plain transfer) and none of its inputs is one of `foreignAddresses` (ours, or another
 * contact's: that payment is not this contact's to claim). Else `{ ok: false, reason }`, with
 * `unknown: true` when any input's address isn't resolved (as good as no chain answer: an
 * unresolved input could be one of ours - IOS-083 run 11).
 */
export function checkPaymentNoticeTx(tx, { paidAddress, claimedSompi, foreignAddresses = [] } = {}) {
  let claimed;
  try { claimed = BigInt(claimedSompi); } catch { return { ok: false, reason: "has no amount" }; }
  const paid = sompiPaidToAddress(tx, paidAddress);
  if (paid === 0n) return { ok: false, reason: "pays nothing to the chatting address" };
  if (paid !== claimed) return { ok: false, reason: "pays a different amount than it says" };
  const payload = String(tx?.payload ?? "").trim();
  if (payload && !/^0*$/.test(payload)) return { ok: false, reason: "carries a payload, so it is not a plain transfer" };
  const foreign = new Set((foreignAddresses || []).map((address) => String(address || "").trim().toLowerCase()).filter(Boolean));
  const inputs = (Array.isArray(tx?.inputs) ? tx.inputs : [])
    .map((input) => String(input?.previous_outpoint_address || input?.previousOutpointAddress || "").trim().toLowerCase());
  if (!inputs.length || inputs.some((from) => !from)) return { ok: false, unknown: true, reason: "has inputs that aren't readable yet" };
  if (inputs.some((from) => foreign.has(from))) return { ok: false, reason: "was paid from an address that is yours or another contact's" };
  return { ok: true };
}
