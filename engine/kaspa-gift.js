// Kaspa Gifts (K 7d1617b9 KaspaGift.swift, owner 2026-12-04; MESSAGING.md "Kaspa Gifts"): Kaspa set aside behind a link,
// shown as a QR code too. The first to open it gets it, in K already or not yet; not opened by the day the giver picked,
// it goes back to them. The network holds both rules (K contracts/kaspa_gift.sil); no indexer or server has a part in it.
// Pure: no DOM, no network. ui/gift-manager.js keeps them, ui/gift-screens.js shows them.
import { concat, hex, unhex, p2shScript, bytesEqual } from "./kachat-names/codec.js";
import { addressOf, keyOf, p2shAddress, addressPrefix } from "./kachat-names/registry-state.js";
import { deriveKey, publicKeyOf, buildContractSweep } from "./contract-spend.js";

const MINUTE = 60_000, QUARTER = 15 * MINUTE, HOUR = 3_600_000, DAY = 24 * HOUR;
/** How long someone has to open one: what's offered, a week unless another is picked, and the most (K ecf192bc: 5, 15
 *  and 30 minutes too). */
export const GIFT_LIFETIMES = Object.freeze([5 * MINUTE, QUARTER, 30 * MINUTE, HOUR, DAY, 3 * DAY, 7 * DAY, 30 * DAY]);
export const GIFT_USUAL_LIFETIME = 7 * DAY;
export const GIFT_LONGEST = 365 * DAY;
export const GIFT_SHORTEST = 5 * MINUTE;
/** Enough to be worth opening after the network fee. */
export const GIFT_MINIMUM_SOMPI = 20_000_000n;
/** What Max leaves on the Chatting Address for the note that brings a gift back from the words, as one coin a
 *  transaction can carry. */
export const GIFT_NOTE_RESERVE_SOMPI = 20_000_000n;
/** A coin on a gift's address worth counting: anyone can send specks there to get in the way. */
export const GIFT_SPECK_SOMPI = 1_000_000n;

const le6 = (ms) => Uint8Array.from({ length: 6 }, (_, i) => Math.floor(ms / 256 ** i) % 256);
const readLe6 = (bytes) => bytes.reduce((sum, byte, i) => sum + byte * 256 ** i, 0);

// MARK: - The contract

/** silverc's dispatch tags: the first four bytes the script looks at. */
export const GIFT_TAGS = Object.freeze({ open: "2426ad45", takeBack: "5e85493e" });

/** What silverc makes of kaspa_gift.sil with these three values in it, byte for byte. */
export class KaspaGift {
  /** X-only keys: the link's one-time one, and the giver's Chatting Address. `expiresAt`: milliseconds since 1970, from
   *  when the giver can take it back. Throws for a time the script can't hold in six bytes. */
  constructor(recipient, sender, expiresAt) {
    if (recipient?.length !== 32 || sender?.length !== 32 || bytesEqual(recipient, sender) || !Number.isInteger(expiresAt) || expiresAt < 2 ** 40 || expiresAt >= 2 ** 47) throw new Error("That isn't a Kaspa gift.");
    this.recipient = recipient; this.sender = sender; this.expiresAt = expiresAt;
    this.redeem = concat(
      unhex("7604"), unhex(GIFT_TAGS.open), unhex("876375768201419d757620"), recipient,
      unhex("ac697551677604"), unhex(GIFT_TAGS.takeBack), unhex("876375768201419d7506"), le6(expiresAt),
      unhex("76050088526a74a269b07620"), sender, unhex("ac697551676a6868"),
    );
    this.lockingScript = p2shScript(this.redeem);
    this.address = p2shAddress(this.lockingScript).toLowerCase();
  }
  /** The gift a script is, or null: the three values read out of it must make the same script again. */
  static fromRedeem(redeem) {
    if (redeem?.length !== 128) return null;
    try { const gift = new KaspaGift(redeem.slice(17, 49), redeem.slice(88, 120), readLe6(redeem.slice(70, 76))); return bytesEqual(gift.redeem, redeem) ? gift : null; } catch { return null; }
  }
  /** The Chatting Address of whoever gave it. */
  get senderAddress() { return addressOf(this.sender); }
  /** Everything on the gift's address, to one of the spender's own. The script asks for a lock time of at least
   *  `expiresAt` to take it back; the network takes it once its own clock is past it. */
  spend(entry, { coins, to, key }) {
    return buildContractSweep({ coins, redeem: this.redeem, lockingScript: this.lockingScript, tag: unhex(GIFT_TAGS[entry]), sigOps: 2, lockTime: entry === "takeBack" ? BigInt(this.expiresAt) : 0n, to, key });
  }
}
/** Which way a transaction (the Kaspa REST API's) spent the gift at `address`: its signature script is the signature,
 *  then the tag. Null when it didn't. */
export function giftEntryOf(transaction, address) {
  for (const input of transaction?.inputs || []) {
    if (String(input?.previous_outpoint_address || "").toLowerCase() !== address) continue;
    const tag = String(input.signature_script || "").toLowerCase().slice(132);
    for (const entry of ["open", "takeBack"]) if (tag.startsWith(`04${GIFT_TAGS[entry]}`)) return entry;
  }
  return null;
}

// MARK: - The link

const VERSION = addressPrefix === "kaspa" ? 1 : 2;
export const GIFT_LINK_HOST = "share.kdigitalfreedom.app";

/**
 * What opens a gift: a one-time key made for the link stands in the contract where a person's would, and the link carries
 * what makes it. It's after the `#`, which a browser never sends, so the site can't see it. Whoever has the link can open
 * the gift, once.
 */
/** What a gift's secret is made from (K f5def5c8 M1): testnet's are its own, since nothing else in a gift's script names the
 *  network and a testnet link would open the mainnet gift that ended in the same slot. Mainnet's never change. */
export const giftSecretName = (expiresAt, testnet = addressPrefix !== "kaspa") => (testnet ? `gift-testnet:${expiresAt}` : `gift:${expiresAt}`);
export class KaspaGiftLink {
  constructor(secret, sender, expiresAt) {
    if (secret?.length !== 16) throw new Error("That isn't a Kaspa gift.");
    this.secret = secret; this.expiresAt = expiresAt; this.sender = sender;
    this.claimKey = deriveKey(secret, "kachat-gift-claim-v1");
    this.gift = new KaspaGift(publicKeyOf(this.claimKey), sender, expiresAt);
  }
  /** One's own: worked out from the words, so they bring every link back, and nothing on chain leads to it. */
  static own(root, sender, expiresAt, { testnet = addressPrefix !== "kaspa" } = {}) { return new KaspaGiftLink(deriveKey(root, giftSecretName(expiresAt, testnet), 16), sender, expiresAt); }
  /** What's after the `#`: the network, the secret, the giver's key and the expiry, in URL-safe base64. Null when it
   *  isn't one, or another network's. */
  static fromCode(code) {
    const text = String(code || "");
    if (text.length >= 100 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
    try {
      const bytes = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      if (bytes.length !== 55 || bytes[0] !== VERSION) return null;
      return new KaspaGiftLink(bytes.slice(1, 17), bytes.slice(17, 49), readLe6(bytes.slice(49)));
    } catch { return null; }
  }
  get code() { return btoa(String.fromCharCode(VERSION, ...this.secret, ...this.sender, ...le6(this.expiresAt))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  get url() { return `https://${GIFT_LINK_HOST}/gift/open#${this.code}`; }
}
/** A gift link's parse: `https://share.kdigitalfreedom.app/gift/open#<code>` or `kachat://gift/open#<code>`. */
export function parseGiftLink(text) {
  const match = /^(?:https?:\/\/(?:(?:www\.)?kachat\.app|share\.kdigitalfreedom\.app)|kachat:\/)\/gift\/open\/?#([A-Za-z0-9_-]+)$/i.exec(String(text || "").trim());
  return match ? KaspaGiftLink.fromCode(match[1]) : null;
}
/** Whether a text has one in it: its secret is never shown in a list, a quote or a notification. */
export const hasGiftLink = (text) => String(text || "").toLowerCase().includes("/gift/open#"); // in any case (K f5def5c8)
/** The line those show instead, or null. */
export function giftLinkPreview(text, { sentYou = false } = {}) {
  if (!hasGiftLink(text)) return null;
  // an invite has the same link, told apart by its code (K 7e0a520b; engine/invites.js hasInviteLink)
  if (isInviteCode(text)) return `💌 ${sentYou ? "Sent you an invite" : "Invite to K"}`;
  return `🎁 ${sentYou ? "Sent you a Kaspa gift" : "Kaspa gift"}`;
}
/** Whether a text's gift link is an invite: the first two characters of its code hold the version (3 or 4). */
export function isInviteCode(text) {
  const value = String(text || ""), at = value.toLowerCase().indexOf("/gift/open#"); // the code keeps its own case
  if (at < 0) return false;
  const code = value.slice(at + 11, at + 13);
  if (code.length !== 2) return false;
  return code[0] === "A" ? "wxyz0123456789-_".includes(code[1]) : code[0] === "B" && "ABCDEFGHIJKLMNOP".includes(code[1]);
}
/** The x-only key in a Chatting Address, as the script has it; null for any other address. */
export const giftSenderKey = (address) => { try { return keyOf(String(address || "").toLowerCase()) || null; } catch { return null; } };

// MARK: - The note to oneself

export const GIFT_NOTE_TYPE = "kaspa_gift_link";
/** The note that brings a gift back on another device, or after the words are typed in: sent to one's own address, never
 *  shown. From anyone else it's a forgery. Every message asks: most text is ruled out by its first character. */
export function parseGiftNote(text) {
  const source = String(text || "").trim();
  if (source[0] !== "{" || source.length >= 600 || !source.includes(`"${GIFT_NOTE_TYPE}"`)) return null;
  try {
    const note = JSON.parse(source);
    const whole = (value) => Number.isSafeInteger(value) && value >= 0;
    if (note?.type !== GIFT_NOTE_TYPE || typeof note.address !== "string" || typeof note.txId !== "string" || !whole(note.amountSompi) || !whole(note.expiresAt)) return null;
    return { address: note.address.toLowerCase(), amountSompi: BigInt(note.amountSompi), expiresAt: note.expiresAt, txId: note.txId.toLowerCase() };
  } catch { return null; }
}
export const giftNoteText = ({ address, amountSompi, expiresAt, txId }) => `{"type":"${GIFT_NOTE_TYPE}","address":${JSON.stringify(address)},"amountSompi":${BigInt(amountSompi)},"expiresAt":${Number(expiresAt)},"txId":${JSON.stringify(txId)}}`;

// MARK: - The moments a gift can end on

/** So the words alone find one (K audit 2026-12-04 M1, K ecf192bc): a quarter of an hour (owner, 2026-12-04: 12:15 is
 *  12:15; whole hours before), and one of a few milliseconds in it, so gifts for the same quarter have addresses of their
 *  own. One for a day at most can end on any minute: there are too many of those to look through for all time, so the
 *  words look at the ones around now. Add to them; never drop one. */
export const GIFT_SLOT_HOUR = HOUR;
export const GIFT_SLOT_QUARTER = QUARTER;
export const GIFT_SLOT_MINUTE = MINUTE;
/** A gift given for no longer than this ends on the minute. */
export const GIFT_SHORT = DAY + 5 * MINUTE;
/** How far back, and ahead, the words look at every minute. */
export const GIFT_MINUTES_BACK = 30 * DAY;
export const GIFT_MINUTES_AHEAD = 2 * DAY;
/** The first hour a gift could end in: 2026-12-04, 00:00 UTC. */
export const GIFT_FIRST_SLOT = 1_796_342_400_000;
/** Four on the hour, as it was when there was nothing else; two on the other quarters, so there's less to look through. */
export const giftSlotCount = (moment) => (moment % HOUR === 0 ? 4 : moment % QUARTER === 0 ? 2 : 1);
/** The first step at or after a moment. */
export const giftMoment = (from, step) => Math.ceil(Math.max(0, from) / step) * step;
/** The first quarter at or after a moment. */
export const giftQuarter = (from) => giftMoment(from, QUARTER);
/** The first free one at or after a moment: any of its milliseconds, since another device may be giving one for it too. */
export function freeGiftExpiry(from, taken, now = Date.now()) {
  const used = new Set(taken), step = from - now <= GIFT_SHORT ? MINUTE : QUARTER;
  for (let at = giftMoment(from, step), tries = 0; tries < 200; at += step, tries += 1) {
    const free = Array.from({ length: giftSlotCount(at) }, (_, slot) => at + slot).filter((moment) => !used.has(moment));
    if (free.length) return free[Math.floor(Math.random() * free.length)];
  }
  return null;
}
