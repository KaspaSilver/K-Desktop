// What one of K's covenants did in a transaction, for anyone to read (K 77cb89a5 CovenantReader, owner 2026-12-04):
// spending one shows its script, and nothing else makes the same one. A send to one is only the hash of a script until
// then, so it looks like any payment, but to whoever made it (`setOwnCovenants`). Nothing is put on chain to mark one.
import { hex, unhex } from "./kachat-names/codec.js";
import { keyOf } from "./kachat-names/registry-state.js";
import { KaspaGift, GIFT_TAGS } from "./kaspa-gift.js";
import { waitingMove } from "./waiting-period.js";

/** Ordinary signatures are never this long (hex), and nothing of K's is longer. */
export const isCovenantScript = (script) => { const length = String(script || "").length; return length >= 400 && length < 8_000; };

/** A signature script's last two pushes: how the contract is spent, and the contract. */
function lastPushes(script) {
  let bytes;
  try { bytes = unhex(String(script).toLowerCase()); } catch { return null; }
  let before = null, last = null;
  for (let at = 0; at < bytes.length;) {
    let count = bytes[at];
    if (count >= 1 && count <= 75) at += 1;
    else if (count === 0x4c && at + 1 < bytes.length) { count = bytes[at + 1]; at += 2; }
    else if (count === 0x4d && at + 2 < bytes.length) { count = bytes[at + 1] | (bytes[at + 2] << 8); at += 3; }
    else return null;
    if (at + count > bytes.length) return null;
    before = last; last = bytes.slice(at, at + count);
    at += count;
  }
  return before?.length === 4 ? { tag: hex(before), redeem: last } : null;
}
/** A TX_KINDS name, or null. `outputs`: addresses. */
export function covenantKind({ signatureScripts = [], outputs = [], payloadHex = "" } = {}) {
  for (const script of signatureScripts) {
    const pushes = isCovenantScript(script) ? lastPushes(script) : null;
    if (!pushes) continue;
    const gift = KaspaGift.fromRedeem(pushes.redeem), entry = gift && Object.keys(GIFT_TAGS).find((name) => GIFT_TAGS[name] === pushes.tag);
    // the giver opening their own link took it back
    if (entry) return entry === "takeBack" || outputs.some((address) => { try { return hex(keyOf(String(address).toLowerCase()) || []) === hex(gift.sender); } catch { return false; } }) ? "giftReturned" : "giftOpened";
    const move = waitingMove(pushes.redeem, pushes.tag, payloadHex);
    if (move) return move;
  }
  return null;
}
/** What a send to the address this script was spent from was. */
export function fundedCovenantKind(signatureScript) {
  const kind = covenantKind({ signatureScripts: [signatureScript] });
  return kind === "giftOpened" || kind === "giftReturned" ? "giftSent" : kind === "waitingAdded" || kind === "waitingHeld" ? "waitingAdded" : null;
}

/** The addresses of this account's own gifts and waiting periods: what goes to one is told by what it is, opened or not. */
const own = { gifts: new Set(), rules: new Set() };
export function setOwnCovenants(name, addresses) { own[name] = new Set([...addresses].map((address) => String(address).toLowerCase())); }
export function ownCovenantKind(outputs) {
  for (const output of outputs || []) {
    const address = String(output || "").toLowerCase();
    if (own.gifts.has(address)) return "giftSent";
    if (own.rules.has(address)) return "waitingAdded";
  }
  return null;
}
