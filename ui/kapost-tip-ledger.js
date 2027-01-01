// Which chat payments are KaPost tips, and the post each one tipped (K b0f0a4e6 KaPostTipLedger).
// A tip (`kchat:1:tip:`) is a payment: its card says "Received tip" / "Sent tip" and a click opens its
// pop-up, View Post among its choices (K 12f86a71), and its notification reads "Received a tip".
//
// The answer lives on the payment message itself (`tipPostId`, or `tipChecked` for a payment
// that isn't one), so the chat redraws that card when it lands and it is kept with the message.
// A tip this app sends is marked at once; any other payment's transaction is read once, a few at
// a time, and a read that fails is asked again next session, never in a loop (one that just arrived: a few times in its
// first minute).

import { KAPOSTS_TIP_PREFIX, kaPostTipParts } from "../engine/kasia-protocol.js";
import { KAPOSTS_PROTOCOL } from "../engine/kaposts.js";
import { kaPostSignatureIsValid } from "../engine/kaposts-chain-fallback.js";

const MAX_CONCURRENT = 2;

/** What a KaPost tip's payload (REST hex) says, `kchat:1:tip:<pubkey>:<signature>:<post_id>:<author_pubkey>:<sealed_hex>`,
 *  as `{ pubkey, signature, postId, authorPubkey, sealedHex }`; null for anything else. */
function tipParts(payloadHex) {
  const hex = String(payloadHex || "").trim().toLowerCase();
  if (!hex || hex.length % 2 || !/^[0-9a-f]+$/.test(hex)) return null;
  const prefixHex = Array.from(new TextEncoder().encode(KAPOSTS_TIP_PREFIX), (b) => b.toString(16).padStart(2, "0")).join("");
  if (!hex.startsWith(prefixHex)) return null;
  try {
    const bytes = Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
    const tip = kaPostTipParts(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return tip && /^[0-9a-f]{64}$/i.test(tip.postId) ? tip : null;
  } catch { return null; }
}
/** The tipped post's txid when a transaction's payload is a KaPost tip; else null. */
export function tipPostIdFromPayloadHex(payloadHex) { return tipParts(payloadHex)?.postId.toLowerCase() ?? null; }
/** The key that signed a tip (K 12f86a71 tipperAddress): the payment itself may come from another address of the tipper's,
 *  which no chat belongs to. null when it isn't a tip, or isn't signed by the key it names. */
export function tipperPubkeyFromPayloadHex(payloadHex) {
  const tip = tipParts(payloadHex);
  if (!tip) return null;
  return kaPostSignatureIsValid(tip.signature, KAPOSTS_PROTOCOL.tipSigningString(tip.postId, tip.authorPubkey, tip.sealedHex), tip.pubkey) ? tip.pubkey.toLowerCase() : null;
}

/** Whether a payment message could be a tip still to be asked about. */
export function tipNeedsLookup(message) {
  if (!message || message.tipPostId || message.tipChecked) return false;
  return /^[0-9a-f]{64}$/i.test(String(message.txid || ""));
}

/**
 * fetchTx(txid) -> the REST transaction or null; onAnswer(message, { tipPostId } | { tipChecked })
 * patches and saves it. Returns { resolve(message), resolveNow(message), again(message) }: `resolve` queues the
 * lookup, `resolveNow` waits for it (the incoming notification asks before it words itself), `again` reads one
 * that couldn't be read before (a payment K was told is a tip: followReceivedTip), `resolveArrived` does so by itself.
 */
export function createTipResolver({ fetchTx, onAnswer, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const asked = new Set(); // this session: a failed read isn't retried until the next one
  const waiting = new Map(); // txid -> promise
  const queue = [];
  let running = 0;

  function pump() {
    while (running < MAX_CONCURRENT && queue.length) {
      const job = queue.shift();
      running += 1;
      job().finally(() => { running -= 1; pump(); });
    }
  }

  function lookup(message) {
    const txid = String(message?.txid || "").toLowerCase();
    if (!tipNeedsLookup(message)) return Promise.resolve(message?.tipPostId || null);
    if (waiting.has(txid)) return waiting.get(txid);
    if (asked.has(txid)) return Promise.resolve(null);
    asked.add(txid);
    const promise = new Promise((resolve) => {
      queue.push(async () => {
        let tx = null;
        try { tx = await fetchTx(txid); } catch { tx = null; }
        // not readable now (not listed yet, offline): asked again next session
        if (!tx) { resolve(null); return; }
        const postId = tipPostIdFromPayloadHex(tx.payload);
        try { onAnswer(message, postId ? { tipPostId: postId } : { tipChecked: true }); } catch { /* the chat moved on */ }
        resolve(postId);
      });
      pump();
    }).finally(() => waiting.delete(txid));
    waiting.set(txid, promise);
    return promise;
  }

  const again = (message) => { asked.delete(String(message?.txid || "").toLowerCase()); return lookup(message); };

  return {
    resolve(message) { lookup(message).catch(() => {}); },
    again,
    /** A payment that just arrived: read now, and three times more over the next minute while it can't be. */
    async resolveArrived(message) {
      await lookup(message);
      for (const ms of [5_000, 15_000, 40_000]) {
        if (!tipNeedsLookup(message)) return;
        await wait(ms);
        await again(message);
      }
    },
    resolveNow(message, timeoutMs = 4000) {
      return Promise.race([lookup(message), new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))]);
    },
  };
}
