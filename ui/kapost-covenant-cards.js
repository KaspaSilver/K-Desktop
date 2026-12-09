// Gift, invite and referral links in a post (K 217f59ed KaPostCovenantCard, owner 2026-12-09): K's own cards, as an
// arcade challenge has, never the link's bare text. The kind's icon with the person's picture on it, what it is, a line
// or two and one button; a click anywhere does what the button says. A gift and an invite read their state from the
// node each time the card is drawn (as their screens do); a gift's amount shows only to its giver. A profile or post
// link in a post is the card chats draw for it (app.js buildInternalLinkCard). Plain logic first, so
// tools/test-ios-217f59ed.mjs runs what ships.
import { isGiftOver } from "./gift-manager.js";

const CHECKING = "Checking…";
const isOver = (state) => isGiftOver(state || {});

/** A gift's card: `{ title, detail, button, live }`. `name` is who gave it, if known; `kasText` writes an amount. */
export function giftCardText(state, { isOwn, name, openedHere, kasText }) {
  const kind = state?.kind || "unknown";
  const over = isOver(state);
  const stateLine = kind === "opened" ? (openedHere ? "It's yours. It's on your Chatting Address." : "This gift has already been opened.")
    : kind === "returned" ? "This gift wasn't opened in time, so it went back."
      : kind === "unknown" ? CHECKING
        : kind === "empty" ? "This gift is still on its way. Give it a moment."
          : isOwn ? "This is your own gift link. Nobody has opened it yet." : null;
  const fromLine = name ? `From ${name}` : null;
  const firstOpens = "The first to open it gets it.";
  let title, detail;
  if (kind === "waiting" && isOwn && state.sompi != null) { title = kasText(state.sompi); detail = stateLine; }
  else if (fromLine) { title = fromLine; detail = stateLine ?? firstOpens; }
  else { title = over ? stateLine || "" : firstOpens; detail = over ? null : stateLine; }
  return { title, detail, button: over ? (kind === "returned" ? "Expired" : "Opened") : isOwn ? "View" : "Open", live: !over };
}

/** An invite's card. Its 0.2 KAS is the same for everyone, so nothing is hidden. */
export function inviteCardText(state, { isOwn, name, openedHere }) {
  const kind = state?.kind || "unknown";
  const over = isOver(state);
  const stateLine = kind === "opened" ? (openedHere ? "It's yours. It's on your Chatting Address." : "This invite has already been opened.")
    : kind === "returned" ? "This invite wasn't opened in time, so it went back."
      : kind === "unknown" ? CHECKING
        : kind === "empty" ? "This invite is still on its way. Give it a moment."
          : null;
  const fromLine = name ? `From ${name}` : null;
  const forSomeoneNew = "For someone new. The first to open it gets it.";
  let title, detail;
  if (isOwn && !over) { title = "This is your own invite. Send it to someone new."; detail = null; }
  else if (fromLine) { title = fromLine; detail = stateLine ?? forSomeoneNew; }
  else { title = over ? stateLine || "" : forSomeoneNew; detail = over ? null : stateLine; }
  return { title, detail, button: over ? (kind === "returned" ? "Expired" : "Opened") : isOwn ? "View" : "Open", live: !over };
}

/** A gift request (referral) link's card: whose it is and Ask for a Gift. Nothing is read: the link never runs out. */
export function giftAskCardText({ isOwn, name }) {
  return { title: name, detail: "New to K? Ask them for a gift.", button: isOwn ? "View" : "Ask for a Gift", live: true };
}

/** Who a card names: the post's own name for its author when it's them, else what `savedName` / `cachedName` know
 *  (your name for them, then their username as this device already has it; nothing looked up). */
export function covenantPersonName(address, { author, authorName, savedName, cachedName }) {
  const lower = String(address || "").toLowerCase();
  if (author && lower === String(author).toLowerCase() && authorName) return authorName;
  return savedName?.(lower) || cachedName?.(lower) || null;
}

// MARK: - The card itself

let deps = null;
// A feed redraws often: each link is read from the node once per 30 s at most, and every card on screen repaints from
// one listener per manager.
const READ_EVERY_MS = 30_000;
const lastRead = new Map();
const shown = new Set();
const giverNames = new Map();
let listening = false;
function readDue(key) {
  const at = lastRead.get(key) || 0;
  if (Date.now() - at < READ_EVERY_MS) return false;
  if (lastRead.size > 500) lastRead.clear();
  lastRead.set(key, Date.now());
  return true;
}
function repaintShown() {
  for (const entry of [...shown]) { if (entry.card.isConnected) entry.paint(); else shown.delete(entry); }
}
function listen() {
  if (listening) return;
  listening = true;
  for (const manager of [deps.giftManager, deps.inviteManager]) manager?.subscribe?.(repaintShown);
}
/**
 * `deps`: escapeHtml, account(), giftManager, inviteManager, kasText(sompi), savedName(address), cachedName(address),
 * giverName(address) (async, a gift's giver confirmed on chain), shortName(address), avatarHtml(address),
 * open(link), icons: { gift, invite, ask }.
 */
export function initKaPostCovenantCards(options) { deps = options; }

/** The card for a parsed gift, invite or gift request link (`{ kind, gift | invite | address }`), or null.
 *  `interactive: false` draws it inert (the composer's preview). */
export function kaPostCovenantCard(link, { author = null, authorName = null, interactive = true } = {}) {
  if (!deps || !link || !["gift", "invite", "giftAsk"].includes(link.kind)) return null;
  const esc = deps.escapeHtml;
  const card = document.createElement(interactive ? "button" : "div");
  if (interactive) card.type = "button"; else card.inert = true;
  card.className = "kaposts-bot-card kaposts-arcade-card kaposts-covenant-card";
  const account = String(deps.account() || "").toLowerCase();
  const naming = { author, authorName, savedName: deps.savedName, cachedName: deps.cachedName };
  let person = null, icon = "", eyebrow = "", text = () => null, follow = null;

  if (link.kind === "gift") {
    // the parsed link (KaspaGiftLink) holds the gift itself, whose address and giver its screen reads
    const gift = link.gift?.gift, address = gift?.address, giver = String(gift?.senderAddress || "").toLowerCase();
    if (!gift || !address) return null;
    const isOwn = Boolean(account) && giver === account;
    let name = isOwn ? null : covenantPersonName(giver, naming);
    if (!name && !isOwn && giverNames.has(giver)) giverNames.get(giver).then((found) => { if (found && !name) { name = found; paint(); } });
    person = isOwn ? null : giver; icon = deps.icons.gift; eyebrow = "Kaspa Gift";
    text = () => giftCardText(deps.giftManager?.state(address), { isOwn, name, openedHere: Boolean(deps.giftManager?.wasOpenedHere(address)), kasText: deps.kasText });
    follow = async (paint) => {
      // a giver's username confirmed on chain, asked once per giver
      if (!isOwn && !name && deps.giverName) {
        if (!giverNames.has(giver)) giverNames.set(giver, Promise.resolve(deps.giverName(giver)).catch(() => null));
        name = await giverNames.get(giver);
        if (name) paint();
      }
      if (!deps.giftManager || isOver(deps.giftManager.state(address)) || !readDue(`gift:${address}`)) return;
      await deps.giftManager.refresh(gift).catch(() => null);
      paint();
    };
  } else if (link.kind === "invite") {
    const { invite } = link, address = invite.address;
    const isOwn = Boolean(deps.inviteManager?.isOwn(invite));
    const inviter = String(invite.inviterAddress || "").toLowerCase();
    const name = isOwn || !inviter ? null : covenantPersonName(inviter, naming);
    person = isOwn || !inviter ? null : inviter; icon = deps.icons.invite; eyebrow = "Invite to K";
    text = () => inviteCardText(deps.inviteManager?.state(address), { isOwn, name, openedHere: Boolean(deps.inviteManager?.wasOpenedHere(address)) });
    follow = async (paint) => {
      if (!deps.inviteManager || isOver(deps.inviteManager.state(address)) || !readDue(`invite:${address}`)) return;
      await deps.inviteManager.refreshLink(invite).catch(() => null);
      paint();
    };
  } else {
    const address = String(link.address || "").toLowerCase();
    const isOwn = Boolean(account) && address === account;
    const name = covenantPersonName(address, naming) || deps.shortName(address);
    person = isOwn ? null : address; icon = deps.icons.ask; eyebrow = "Gift Request Link";
    text = () => giftAskCardText({ isOwn, name });
  }

  const avatar = person ? deps.avatarHtml?.(person) || "" : "";
  const paint = () => {
    if (!card.isConnected && card.dataset.painted) return;
    const { title, detail, button, live } = text();
    card.dataset.painted = "1";
    card.innerHTML = `
      <span class="kaposts-bot-card-top">
        <span class="kaposts-bot-card-icon kaposts-covenant-card-icon">${icon}${avatar ? `<span class="kaposts-covenant-card-person">${avatar}</span>` : ""}</span>
        <span class="kaposts-bot-card-copy">
          <span class="kaposts-bot-card-eyebrow">${esc(eyebrow)}</span>
          <span class="kaposts-bot-card-title">${esc(title)}</span>
          ${detail ? `<span class="kaposts-covenant-card-detail">${esc(detail)}</span>` : ""}
        </span>
      </span>
      <span class="kaposts-bot-card-pill${live ? "" : " kaposts-covenant-card-pill-over"}">${esc(button)}</span>`;
  };
  paint();
  if (interactive) card.addEventListener("click", (event) => { event.stopPropagation(); deps.open(link); });
  if (follow) {
    // the managers' own changes (opened here, another tab) repaint it while it's on screen
    listen();
    if (shown.size > 200) repaintShown();
    shown.add({ card, paint });
    queueMicrotask(() => { void follow(paint).catch(() => {}); });
  }
  return card;
}
