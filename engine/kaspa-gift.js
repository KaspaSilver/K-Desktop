// Kaspa Gifts (K 7d1617b9 KaspaGift.swift, owner 2026-12-04; MESSAGING.md "Kaspa Gifts"): Kaspa set aside behind a link,
// shown as a QR code too. The first to open it gets it, in K already or not yet; not opened by the day the giver picked,
// it goes back to them. The network holds both rules (K contracts/kaspa_gift.sil); no indexer or server has a part in it.
// Pure: no DOM, no network. ui/gift-manager.js keeps them, ui/gift-screens.js shows them.
import { concat, hex, unhex, p2shScript, bytesEqual } from "./kachat-names/codec.js";
import { addressOf, keyOf, p2shAddress, addressPrefix } from "./kachat-names/registry-state.js";
import { deriveKey, publicKeyOf, buildContractSweep } from "./contract-spend.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** How long someone has to open one: what's offered, a week unless another is picked, and the most. */
export const GIFT_LIFETIMES = Object.freeze([HOUR, DAY, 3 * DAY, 7 * DAY, 30 * DAY]);
export const GIFT_USUAL_LIFETIME = 7 * DAY;
export const GIFT_LONGEST = 365 * DAY;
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
export class KaspaGiftLink {
  constructor(secret, sender, expiresAt) {
    if (secret?.length !== 16) throw new Error("That isn't a Kaspa gift.");
    this.secret = secret; this.expiresAt = expiresAt; this.sender = sender;
    this.claimKey = deriveKey(secret, "kachat-gift-claim-v1");
    this.gift = new KaspaGift(publicKeyOf(this.claimKey), sender, expiresAt);
  }
  /** One's own: worked out from the words, so they bring every link back, and nothing on chain leads to it. */
  static own(root, sender, expiresAt) { return new KaspaGiftLink(deriveKey(root, `gift:${expiresAt}`, 16), sender, expiresAt); }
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
export const hasGiftLink = (text) => String(text || "").includes("/gift/open#");
/** The line those show instead, or null. */
export const giftLinkPreview = (text, { sentYou = false } = {}) => (hasGiftLink(text) ? `🎁 ${sentYou ? "Sent you a Kaspa gift" : "Kaspa gift"}` : null);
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

// MARK: - The days a gift can end on

/** So the words alone find one (K audit 2026-12-04 M1): a whole hour, and one of four milliseconds in it, so gifts for
 *  the same hour have addresses of their own. Never changed. */
export const GIFT_SLOT_HOUR = HOUR;
export const GIFT_SLOTS_PER_HOUR = 4;
/** The first hour a gift could end in: 2026-12-04, 00:00 UTC. */
export const GIFT_FIRST_SLOT = 1_796_342_400_000;
/** The first free one at or after a moment: any of the hour's, since another device may be giving one for it too. */
export function freeGiftExpiry(from, taken) {
  const used = new Set(taken);
  for (let hour = Math.ceil(Math.max(0, from) / HOUR), tries = 0; tries < 200; hour += 1, tries += 1) {
    const free = [0, 1, 2, 3].map((slot) => hour * HOUR + slot).filter((at) => !used.has(at));
    if (free.length) return free[Math.floor(Math.random() * free.length)];
  }
  return null;
}
