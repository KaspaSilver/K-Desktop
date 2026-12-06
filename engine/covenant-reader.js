// What one of K's covenants did in a transaction, for anyone to read (K 77cb89a5 CovenantReader, owner 2026-12-04):
// spending one shows its script, and nothing else makes the same one. A send to one is only the hash of a script until
// then, so it looks like any payment, but to whoever made it (`setOwnCovenants`). Nothing is put on chain to mark one.
import { hex, unhex } from "./kachat-names/codec.js";
import { keyOf } from "./kachat-names/registry-state.js";
import { KaspaGift, GIFT_TAGS } from "./kaspa-gift.js";
import { waitingMove } from "./waiting-period.js";
import { inviteMove } from "./invites.js";
import { isGiftRequestRedeem, GIFT_REQUEST_TAGS } from "./gift-request.js";

/** Ordinary signatures are never this long (hex), and nothing of K's is longer. */
export const isCovenantScript = (script) => { const length = String(script || "").length; return length >= 300 && length < 8_000; };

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
    // small numbers (how many invites) are one byte, with nothing after it
    else if (count === 0x00 || (count >= 0x51 && count <= 0x60)) { count = 0; at += 1; }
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
    // a gift request (K b4ca4a7b) is its tag and its script alone, shorter than the rest
    const pushes = isCovenantScript(script) || String(script || "").length >= 240 ? lastPushes(script) : null;
    if (!pushes) continue;
    if (isGiftRequestRedeem(pushes.redeem)) {
      if (pushes.tag === GIFT_REQUEST_TAGS.ask) return "giftRequest";
      if (pushes.tag === GIFT_REQUEST_TAGS.takeOut) return "giftRequestTakenOut";
      continue;
    }
    const gift = KaspaGift.fromRedeem(pushes.redeem), entry = gift && Object.keys(GIFT_TAGS).find((name) => GIFT_TAGS[name] === pushes.tag);
    // the giver opening their own link took it back
    if (entry) return entry === "takeBack" || outputs.some((address) => { try { return hex(keyOf(String(address).toLowerCase()) || []) === hex(gift.sender); } catch { return false; } }) ? "giftReturned" : "giftOpened";
    const move = waitingMove(pushes.redeem, pushes.tag, payloadHex);
    if (move) return move;
    const invite = inviteMove(pushes.redeem, pushes.tag);
    if (invite) {
      if (invite.move === "made") return "inviteMade";
      if (invite.move === "returned") return "inviteReturned";
      if (invite.move === "merged") return "inviteAdded";
      // cancelled by whoever made it: opened to the pot
      const pot = invite.contracts.potAddress;
      return outputs.some((address) => String(address).toLowerCase() === pot) ? "inviteReturned" : "inviteOpened";
    }
  }
  return null;
}
/** What a send to the address this script was spent from was. */
export function fundedCovenantKind(signatureScript) {
  const kind = covenantKind({ signatureScripts: [signatureScript] });
  if (kind === "giftOpened" || kind === "giftReturned") return "giftSent";
  if (kind === "waitingAdded" || kind === "waitingHeld") return "waitingAdded";
  // a link is only ever made out of the saved ones; the pot is known by its address
  return kind === "inviteOpened" || kind === "inviteReturned" ? "inviteMade" : null;
}

/** The addresses of this account's own gifts and waiting periods, and the invite pot (`"pot"`): what goes to one is told by what it is, opened or not. */
const own = { gifts: new Set(), rules: new Set(), pot: new Set() };
export function setOwnCovenants(name, addresses) { own[name] = new Set([...addresses].map((address) => String(address).toLowerCase())); }
export function ownCovenantKind(outputs) {
  for (const output of outputs || []) {
    const address = String(output || "").toLowerCase();
    if (own.gifts.has(address)) return "giftSent";
    if (own.rules.has(address)) return "waitingAdded";
    // everyone's invite pot: the same for every account (K 7e0a520b)
    if (own.pot.has(address)) return "inviteAdded";
  }
  return null;
}
