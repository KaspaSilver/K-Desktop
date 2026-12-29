// Invites for the signed-in account (K 7e0a520b / fb6829bf InviteManager): how many are free, making one, opening one,
// and sending back the ones nobody opened. Everything shown is what the network says; what's saved here only remembers
// which links were made. engine/invites.js has the contracts.
import {
  INVITES, InviteLink, INVITE_MOST, INVITE_AMOUNT, INVITE_LINK_AMOUNT, INVITE_GIVEN_SOMPI, INVITE_LEAST_POT_COIN, INVITE_MAX_FEE,
  INVITE_MERGEABLE, INVITE_MAX_POT_COINS, INVITE_MERGE_FEE_PER_COIN, INVITE_SPECK_SOMPI,
} from "../engine/invites.js";
import { deriveKey, publicKeyOf } from "../engine/contract-spend.js";
import { hex } from "../engine/kachat-names/codec.js";

import { withoutOldOthers } from "./gift-manager.js";
const MADE_KEY = "kachat-invites-made-v1", OVER_KEY = "kachat-invites-over-v1", OPENED_KEY = "kachat-invites-opened-v1", LOOKED_KEY = "kachat-invites-looked-v1";
// opened, or tried, in this browser by this account (K f5def5c8 tried)
const TRIED_KEY = "kachat-invites-tried-v1";
// the saved invites' coins as last read: one gone that this browser didn't spend was made into a link elsewhere (K 7d3fc478)
const BOOK_SEEN_KEY = "kachat-invites-book-seen-v1";
export const INVITE_KEYS = [MADE_KEY, OVER_KEY, OPENED_KEY, LOOKED_KEY, TRIED_KEY, BOOK_SEEN_KEY];
const big = (value) => (/^\d+$/.test(String(value ?? "")) ? BigInt(value) : 0n);
const sum = (coins) => coins.reduce((total, coin) => total + BigInt(coin.amountSompi), 0n);
const idOf = (coin) => `${String(coin.transactionId).toLowerCase()}:${coin.index}`;
const UNKNOWN = Object.freeze({ kind: "unknown", sompi: null });
export const isInviteOver = (state) => state.kind === "opened" || state.kind === "returned";

export class InviteError extends Error {
  constructor(code, message) { super(message); this.code = code; this.userFacing = true; }
}
const failure = {
  signedOut: () => new InviteError("signedOut", "Sign in again to do this."),
  noneReady: () => new InviteError("noneReady", "No invite is ready yet."),
  potLow: () => new InviteError("potLow", "The shared pot is too low right now. Your invites stay saved."),
  slow: () => new InviteError("slow", "The network is busy. Your invites are safe. Try again in a moment."),
  gone: () => new InviteError("gone", "This invite isn't there any more. It may have been opened or gone back."),
  own: () => new InviteError("own", "This is your own invite. Send it to someone new."),
  notNew: () => new InviteError("notNew", "Invites are for people who are new. You already have a username."),
  openedOne: () => new InviteError("openedOne", "An invite was already opened in this browser. They're for people who are new."),
};
/** The smallest pot coin that many can come out of. */
const need = (count) => BigInt(count) * INVITE_AMOUNT + INVITE_LEAST_POT_COIN + INVITE_MAX_FEE;
const countOf = (coins) => coins.reduce((total, coin) => { const n = BigInt(coin.amountSompi) / INVITE_AMOUNT; return total + Number(n < 100n ? n : 100n); }, 0);

/**
 * `deps`: account(): the Chatting Address; ownKey(): its x-only key; root(): the covenant root from the words, or null;
 * scopedKey(key); utxos(addresses): `[{ transactionId, index, amountSompi, scriptHex, blockDaaScore, covenantId }]` from a
 * node; virtualDaa(); history(address): `{ transactions, complete }` (REST); submit(spend): its txid; markOwn(txId);
 * ownNames(): the account's held usernames, `[{ name, fields }]`; nameScript(fields); registryCovenantId(): hex;
 * takeInvites({ name, coin, pot, count, keeper }): the username's invite transaction, sent, -> txid; ownsAny(): a username
 * on any of the account's addresses, as last known; isOwnerAnywhere(): asked now, true / false / null; mark / setMark: the
 * invite this browser opened, `{ link, opener, at, isSure }`; onOpened({ kind, txId, opener, sompi, at }) for one someone else opened;
 * onOpenedHere({ kind: "invite", link, inviter }) for one this browser opened; noteTakenBack(txId): one sent back to the pot
 * here (cancelled, or gone back), whose push says nothing; onGone(): one whose Kaspa left before the history showed how
 * (K 68c27b0d: read again over the next minutes); onActivity(); log(text).
 */
export function createInviteManager(deps, { storage = globalThis.localStorage, now = () => Date.now(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const c = INVITES;
  let account = null, made = [], over = {}, openedHere = new Set(), tried = new Set(), states = new Map(), spent = new Map(), justSent = new Map();
  // a forced look's time and the account a look runs for: another account's never holds this one up (K 7612c310 L25)
  let forcedLookAt = 0, discoveringFor = null;
  /** Links whose Kaspa was seen gone before the history showed the spend, followed once (K 68c27b0d). */
  const followedGone = new Set();
  let potSompi = null, earners = [], savedCount = 0, isLoaded = false, isMaking = false, working = new Set();
  /** When everything was last read in full, for this account (reset clears it). */
  let refreshedAt = 0;
  let running = null, loading = null, names = null, savedLookedAt = 0, expectedSaved = null, ownsUsername = false, isOwner = null, ownerCheck = null;
  const listeners = new Set();
  const changed = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a screen gone */ } } };
  const key = (base) => deps.scopedKey(base);
  const readJson = (base, fallback) => { try { return JSON.parse(storage.getItem(key(base)) || "null") ?? fallback; } catch { return fallback; } };
  const write = (base, value) => { if (account && deps.account() === account) { try { storage.setItem(key(base), JSON.stringify(value)); } catch (error) { deps.log?.(`Invites couldn't be saved: ${error?.message || error}`); } } };
  /** Another tab may have made or settled one since: what's saved is merged in first, never written over (audit
   *  2026-12-05). A link this tab dropped stays dropped. */
  let dropped = new Set();
  const merged = () => {
    const mine = new Set(made.map((item) => item.address));
    const theirs = readJson(MADE_KEY, []).filter((item) => typeof item?.address === "string" && typeof item?.coin === "string" && !mine.has(item.address) && !dropped.has(item.address));
    made = [...made, ...theirs];
    over = { ...readJson(OVER_KEY, {}), ...over };
  };
  const save = () => { if (!account || deps.account() !== account) return; merged(); write(MADE_KEY, made); write(OVER_KEY, over); };
  const drop = (address) => { dropped.add(address); made = made.filter((item) => item.address !== address); };

  function reset() {
    account = null; made = []; over = {}; dropped = new Set(); openedHere = new Set(); tried = new Set(); states = new Map(); spent = new Map(); justSent = new Map();
    potSompi = null; earners = []; savedCount = 0; isLoaded = false; isMaking = false; working = new Set(); refreshedAt = 0;
    names = null; savedLookedAt = 0; expectedSaved = null; ownsUsername = false; isOwner = null; ownerCheck = null;
    forcedLookAt = 0;
  }
  /** Another account is open, or none. */
  function load() {
    const current = deps.account() || null;
    if (current === account) return account;
    reset();
    account = current;
    if (account) {
      made = readJson(MADE_KEY, []).filter((item) => typeof item?.address === "string" && typeof item?.coin === "string");
      over = readJson(OVER_KEY, {});
      openedHere = new Set(readJson(OPENED_KEY, []));
      tried = new Set([...readJson(TRIED_KEY, []), ...openedHere]);
    }
    changed();
    return account;
  }

  /** The key the saved invites are for. From the words, and used for nothing else. */
  function keeper() {
    const root = deps.root();
    if (!root) return null;
    const secret = deriveKey(root, "invite:keeper", 32);
    return { key: secret, xonly: publicKeyOf(secret) };
  }
  function link(item) {
    const root = deps.root(), own = deps.ownKey();
    if (!root || !own) return null;
    const found = InviteLink.own(root, item.coin, own);
    return found.address === item.address ? found : null;
  }
  /** A script's coins, without those just spent: nodes list them a few seconds longer. */
  async function coinsAt(address) {
    const found = await deps.utxos([address]);
    for (const [id, at] of spent) if (now() - at > 120_000) spent.delete(id);
    return found.filter((coin) => !coin.covenantId && !spent.has(idOf(coin)));
  }
  const savedCoins = async (xonly) => (await coinsAt(c.bookAddress(xonly))).filter((coin) => BigInt(coin.amountSompi) >= INVITE_AMOUNT);

  // MARK: How many there are

  async function refresh() {
    const owner = load();
    if (!owner || loading === owner) return;
    const keep = keeper();
    if (!keep) return;
    loading = owner;
    try {
      const [pot, book, found] = await Promise.all([
        coinsAt(c.potAddress).catch(() => null), savedCoins(keep.xonly).catch(() => null), readEarners().catch(() => null),
      ]);
      if (owner !== account) return;
      if (pot) potSompi = sum(pot);
      if (book) {
        noteBook(book, owner);
        const count = countOf(book);
        if (expectedSaved && count < expectedSaved.count && expectedSaved.until > now()) savedCount = expectedSaved.count;
        else { expectedSaved = null; savedCount = count; }
      }
      if (found) earners = found;
      if (pot && book && found) { isLoaded = true; refreshedAt = now(); }
      changed();
    } finally { if (loading === owner) loading = null; }
  }
  /** Read ahead, from Chats' Invite button: the usernames and their ages take a while, so Invites opens ready instead of
   *  on "…" (K cbf88b2d). At most every two minutes; the screen itself still reads on opening. */
  async function refreshIfStale() {
    load();
    if (refreshedAt && now() - refreshedAt < 120_000) return;
    await refresh();
  }
  /** This account's usernames, and how old each one's coin is, from a node: looked up by the username's own script. */
  async function readEarners({ isFresh = false } = {}) {
    if (String((await deps.registryCovenantId()) || "").toLowerCase() !== c.registryCovenantId) return [];
    const owner = account;
    let fields;
    if (!isFresh && names && now() - names.at < 300_000) fields = names.fields;
    else {
      fields = (await deps.ownNames()).map((entry) => entry.fields).filter(Boolean);
      if (owner !== account) throw failure.signedOut();
      names = { at: now(), fields };
      ownsUsername = fields.length > 0;
    }
    if (!fields.length) return [];
    const daa = await deps.virtualDaa();
    if (daa == null) throw failure.slow();
    const scripts = fields.map((entry) => hex(deps.nameScript(entry)));
    const found = await deps.utxos(fields.map((entry) => deps.nameAddress(entry)));
    if (owner !== account) throw failure.signedOut();
    // one that was renewed or listed since has another script: asked for again next time
    if (!scripts.every((script) => found.some((coin) => coin.scriptHex === script))) names = null;
    return fields.flatMap((entry, i) => {
      const coin = found.find((candidate) => candidate.scriptHex === scripts[i] && String(candidate.covenantId || "").toLowerCase() === c.registryCovenantId);
      if (!coin) return [];
      // nodes list the coin it was a few seconds longer
      const count = spent.has(idOf(coin)) ? 0 : c.earned({ coinDaa: coin.blockDaaScore, nowDaa: daa, price: entry.price, expiresAt: entry.expiresAt });
      let next = null;
      if (count < INVITE_MOST && BigInt(entry.price) === 0n && c.isPaid({ coinDaa: coin.blockDaaScore, expiresAt: entry.expiresAt })) {
        const at = BigInt(coin.blockDaaScore) + BigInt(count + 1) * c.week;
        next = now() + (at > BigInt(daa) ? Number(at - BigInt(daa)) * 100 : 0);
      }
      return [{ name: deps.nameOf(entry), fields: entry, coin, count, next }];
    });
  }

  // MARK: Making one

  /** A link to give away: one of the saved ones, or taken out of the pot first. */
  async function make() {
    const owner = load(), keep = keeper(), root = deps.root(), own = deps.ownKey();
    if (!owner || !keep || !root || !own) throw failure.signedOut();
    if (isMaking) throw failure.slow();
    isMaking = true; changed();
    try {
      let coin = smallest(await savedCoins(keep.xonly));
      if (owner !== account) throw failure.signedOut();
      // the rest of the last one is still on its way into a block
      if (!coin && savedCount > 0) coin = await waitForSaved(keep.xonly, owner);
      if (!coin) { await take(keep.xonly, owner); coin = await waitForSaved(keep.xonly, owner); }
      if (owner !== account) throw failure.signedOut();
      if (!coin) throw failure.slow();
      const name = idOf(coin), found = InviteLink.own(root, name, own), address = found.address;
      const spend = c.make({ coin, link: found.key, keeperKey: keep.key });
      // known before it leaves: whatever happens next, K can find it
      made = [...made.filter((item) => item.address !== address), { coin: name, address, createdAt: now(), txId: null, checks: 0 }];
      save();
      try { await deps.submit(spend, "Making an invite"); } catch (error) {
        if (error?.code === "SEND_OUTCOME_UNKNOWN") lookAgain(address);
        else if (owner === account) { drop(address); save(); }
        throw error;
      }
      if (owner !== account) throw failure.signedOut();
      spent.set(name, now());
      savedCount = Math.max(0, savedCount - 1);
      expectedSaved = { count: savedCount, until: now() + 60_000 };
      made = made.map((item) => (item.address === address ? { ...item, txId: spend.txId } : item));
      const waiting = { kind: "waiting", sompi: INVITE_LINK_AMOUNT };
      states.set(address, waiting);
      justSent.set(address, { state: waiting, at: now() });
      save();
      return made.find((item) => item.address === address);
    } finally { if (owner === account) { isMaking = false; changed(); } }
  }
  const smallest = (coins) => coins.reduce((least, coin) => (!least || BigInt(coin.amountSompi) < BigInt(least.amountSompi) ? coin : least), null);
  /** A send with no answer: its address says, once nodes agree. */
  async function lookAgain(address) {
    for (const seconds of [5, 15, 40]) {
      await wait(seconds * 1000);
      const item = made.find((entry) => entry.address === address);
      const found = item && !item.txId ? link(item) : null;
      if (!found) return;
      await refreshLink(found);
    }
  }
  async function waitForSaved(xonly, owner) {
    for (let tries = 0; tries < 40; tries += 1) {
      const coin = smallest(await savedCoins(xonly).catch(() => []));
      if (coin) return coin;
      await wait(1_000);
      if (owner !== account) throw failure.signedOut();
    }
    return null;
  }
  /** Everything the username that has saved the most has earned, out of the pot and into the book. Taking starts its count
   *  over, so never less than that. */
  async function take(xonly, owner, fromName = null) {
    earners = await readEarners({ isFresh: true });
    if (owner !== account) throw failure.signedOut();
    const earner = earners.filter((entry) => !fromName || entry.name === fromName).reduce((best, entry) => (!best || entry.count > best.count ? entry : best), null);
    if (!earner || earner.count <= 0) throw failure.noneReady();
    const least = need(earner.count);
    const tried = new Set();
    let last = failure.slow();
    // what was saved before: only one that wasn't there says this worked
    const before = new Set((await savedCoins(xonly)).map(idOf));
    if (owner !== account) throw failure.signedOut();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const pot = (await coinsAt(c.potAddress)).sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1));
      if (owner !== account) throw failure.signedOut();
      potSompi = sum(pot); changed();
      const enough = pot.filter((coin) => BigInt(coin.amountSompi) >= least);
      if (!enough.length) {
        await mergePot(pot, least);
        await wait(3_000);
        if (owner !== account) throw failure.signedOut();
        continue;
      }
      // not the one everybody would pick: two people inviting at once should miss each other
      const fresh = enough.slice(0, 12).filter((coin) => !tried.has(idOf(coin)));
      const pool = fresh.length ? fresh : enough;
      const coin = pool[Math.floor(Math.random() * pool.length)];
      tried.add(idOf(coin));
      try {
        await deps.takeInvites({ earner, pot: coin, count: earner.count, keeper: xonly, contracts: c });
        if (owner !== account) throw failure.signedOut();
        spent.set(idOf(coin), now());
        spent.set(idOf(earner.coin), now());
        savedCount += earner.count;
        expectedSaved = { count: savedCount, until: now() + 60_000 };
        earners = earners.map((entry) => (entry.name === earner.name ? { ...entry, count: 0, next: now() + Number(c.week) * 100 } : entry));
        changed();
        return;
      } catch (error) {
        if (error?.code === "signedOut") throw error;
        last = error;
        deps.log?.(`Invites: taking ${earner.count}, try ${attempt + 1}: ${error?.message || error}`);
        // someone else was faster to that coin, or this one did go: the book says
        await wait(1_500);
        if (owner !== account) throw failure.signedOut();
        const saved = await savedCoins(xonly).catch(() => null);
        if (saved?.some((entry) => !before.has(idOf(entry)))) {
          savedCount = countOf(saved);
          expectedSaved = { count: savedCount, until: now() + 60_000 };
          names = null;
          return;
        }
      }
    }
    throw last instanceof InviteError ? last : failure.slow();
  }
  /** None of the pot's coins is big enough alone: the biggest of them into one. Very small ones take more than one go. */
  async function mergePot(pot, least) {
    const small = pot.filter((coin) => BigInt(coin.amountSompi) >= INVITE_MERGEABLE.least && BigInt(coin.amountSompi) < INVITE_MERGEABLE.below);
    const some = small.slice(0, INVITE_MAX_POT_COINS);
    if (some.length < 2 || sum(small) < least + BigInt(small.length) * INVITE_MERGE_FEE_PER_COIN) throw failure.potLow();
    try {
      await deps.submit(c.merge({ coins: some }), "Putting pot coins together");
      for (const coin of some) spent.set(idOf(coin), now());
    } catch (error) {
      // someone else is at it: the next look finds what they made
      deps.log?.(`Invites: putting pot coins together: ${error?.message || error}`);
    }
  }
  /** What a username has earned, into the book before something starts its count over (renewing, listing, moving it). */
  async function keep(fromName) {
    const owner = load(), keepKey = keeper();
    if (!owner || !keepKey) throw failure.signedOut();
    if (isMaking) throw failure.slow();
    isMaking = true; changed();
    try { await take(keepKey.xonly, owner, fromName); } finally { if (owner === account) { isMaking = false; changed(); } }
  }

  // MARK: What became of one

  function state(address) {
    const known = over[address];
    if (known) { const [kind, sompi] = String(known).split(":"); return { kind: kind === "opened" ? "opened" : "returned", sompi: big(sompi) || null }; }
    return states.get(address) || UNKNOWN;
  }
  function settle(address, next) {
    states.set(address, next);
    if (!isInviteOver(next)) return;
    // no more than a few hundred of other people's, as gifts' (K audit 2026-12-20)
    over = withoutOldOthers({ ...over, [address]: `${next.kind}:${next.sompi ?? 0n}` }, new Set([...made.map((item) => item.address), address]));
    save();
  }
  function setOpened(address, on) {
    if (!account) return;
    if (on) openedHere.add(address); else openedHere.delete(address);
    write(OPENED_KEY, [...openedHere].slice(-200));
  }
  /** What took the Kaspa off a link's address: the one that took the most, since specks can be sent there after it. */
  async function spendOf(address) {
    const history = await deps.history(address).catch(() => null);
    // read as far as the reader goes (1,000): a cut-off history can't say nothing took it (K f5def5c8 linkSpend)
    if (!history?.complete || (history.transactions || []).length >= 1000) return undefined;
    const taken = (tx) => (tx.inputs || []).filter((input) => String(input.previous_outpoint_address || "").toLowerCase() === address).reduce((total, input) => total + big(input.previous_outpoint_amount), 0n);
    return history.transactions.filter((tx) => tx.is_accepted !== false && taken(tx) > 0n).sort((a, b) => (taken(b) > taken(a) ? 1 : -1))[0] || null;
  }
  const outputsTo = (tx, address) => (tx.outputs || []).some((output) => String(output.script_public_key_address || "").toLowerCase() === address);
  async function refreshLink(found) {
    const owner = load(), address = found.address;
    if (!owner || !address) return UNKNOWN;
    const known = state(address);
    if (over[address]) return known;
    let coins;
    try { coins = await coinsAt(address); } catch { return known; }
    if (owner !== account) return known;
    const recent = justSent.get(address);
    if (recent && now() - recent.at < 90_000 && (coins.length || isInviteOver(recent.state))) return recent.state;
    // only the invite itself says it's waiting: anyone can send a speck to its address after it's opened (audit 2026-12-05)
    const held = coins.filter((coin) => BigInt(coin.amountSompi) >= INVITE_SPECK_SOMPI);
    // Kaspa sent to one this browser opened, after it was opened, isn't the invite back: only a link with no spend reads
    // as waiting then (K f5def5c8); unreadable says nothing, so what was opened here stays opened
    let earlier;
    if (openedHere.has(address) || tried.has(address)) {
      earlier = await spendOf(address);
      if (owner !== account || earlier === undefined) return known;
    }
    if (!earlier && sum(held) >= INVITE_GIVEN_SOMPI) {
      const next = { kind: "waiting", sompi: sum(held) };
      states.set(address, next);
      // opened here, and the network dropped it
      if (openedHere.has(address)) setOpened(address, false);
      const item = made.find((entry) => entry.address === address);
      if (item && !item.txId) { made = made.map((entry) => (entry.address === address ? { ...entry, txId: String(held[0].transactionId).toLowerCase() } : entry)); save(); }
      changed();
      return next;
    }
    const spend = earlier !== undefined ? earlier : await spendOf(address);
    if (owner !== account || spend === undefined) return known;
    if (!spend) {
      // its Kaspa left, and the history doesn't say how yet: read again over the next minutes, once per link (K 68c27b0d;
      // a funded one: `known` is nothing yet right after K opens)
      if (!held.length && made.some((entry) => entry.address === address && entry.txId) && !followedGone.has(address)) { followedGone.add(address); deps.onGone?.(); }
      if (!justSent.has(address) && known.kind === "unknown") { states.set(address, { kind: "empty", sompi: null }); changed(); }
      return state(address);
    }
    const wentBack = outputsTo(spend, c.potAddress);
    // two people can open one at the same moment: whose it is, the chain says
    const isOurs = !wentBack && outputsTo(spend, owner.toLowerCase());
    if (isOurs !== openedHere.has(address)) setOpened(address, isOurs);
    // one whose answer was lost counts too, when this browser opened it: not one opened elsewhere and looked at here (K f5def5c8 L3)
    if (isOurs && tried.has(address) && !deps.mark()) deps.setMark({ link: address, opener: owner.toLowerCase(), at: now(), isSure: true });
    const landed = (spend.outputs || []).reduce((total, output) => total + big(output.amount), 0n);
    const item = made.find((entry) => entry.address === address);
    if (!wentBack && !isOurs && item) {
      // no time yet is now, but not for an old one found already opened (signed in again), which rang as news (K 3404f8b7,
      // audit 2026-12-29)
      const createdAt = Number(item.createdAt) || 0, isOld = known.kind === "unknown" && createdAt > 0 && createdAt < now() - 3 * 86_400_000;
      const at = Number(spend.block_time) || (isOld ? createdAt : now());
      // who joined with it (K d866f750 GiftLinkWatch.announceOpened): the largest output not going back to the link
      const opener = (spend.outputs || []).filter((output) => String(output.script_public_key_address || "").toLowerCase() !== address)
        .sort((a, b) => (big(b.amount) > big(a.amount) ? 1 : -1))[0];
      deps.onOpened?.({ kind: "invite", txId: String(spend.transaction_id || "").toLowerCase(), opener: String(opener?.script_public_key_address || "").toLowerCase() || null, sompi: landed, at });
    }
    settle(address, { kind: wentBack ? "returned" : "opened", sompi: landed });
    changed();
    return state(address);
  }

  // MARK: Opening one

  const isNotNew = () => isOwner ?? Boolean(deps.ownsAny());
  /** Asked as an invite's screen opens, so Open needn't wait for it. */
  function checkIsNew() {
    const owner = load();
    if (!owner || ownerCheck) return;
    isOwner = null;
    ownerCheck = (async () => {
      let answer = null;
      try { answer = await deps.isOwnerAnywhere(); } catch { answer = null; }
      if (owner !== account) return;
      isOwner = answer;
      ownerCheck = null;
      changed();
    })();
  }
  const isOwn = (found) => found.inviterAddress === String(deps.account() || "").toLowerCase();
  /** Its Kaspa to the Chatting Address. The network's fee comes out of it, so an empty wallet can. */
  async function open(found) {
    const owner = load();
    if (!owner) throw failure.signedOut();
    if (isOwn(found) || made.some((item) => item.address === found.address)) throw failure.own();
    await settleMark();
    const address = found.address;
    if (owner !== account || !address) throw failure.signedOut();
    // the same one again: the network dropped it the first time
    const mark = deps.mark();
    if (mark && mark.link !== address) throw failure.openedOne();
    // usernames that can't be looked up never keep someone new waiting, or out
    if (isOwner == null) checkIsNew();
    const limit = now() + 8_000;
    while (owner === account && ownerCheck && now() < limit) await wait(100);
    if (owner !== account) throw failure.signedOut();
    if (isNotNew()) throw failure.notNew();
    // One at a time across tabs, and the mark is down before the open goes out: two tabs can't each open a different
    // one (audit 2026-12-05). A refused open takes it back.
    const locks = globalThis.navigator?.locks;
    const opened = await (locks ? locks.request("kachat-invite-open", () => openNow(found, owner, address)) : openNow(found, owner, address));
    if (!opened) return;
    if (owner === account) {
      setOpened(address, true);
      // whoever invited them joins Chats, with the invite in it (K 0e2946a6)
      try { deps.onOpenedHere?.({ kind: "invite", link: address, inviter: found.inviterAddress }); } catch { /* opened anyway */ }
    }
    deps.onActivity?.();
    changed();
  }
  async function openNow(found, owner, address) {
    const before = deps.mark();
    if (before && before.link !== address) throw failure.openedOne();
    if (owner === account) { tried.add(address); write(TRIED_KEY, [...tried].slice(-50)); }
    deps.setMark({ link: address, opener: owner.toLowerCase(), at: now(), isSure: false });
    let sent = false;
    try { sent = await spendLink(found, owner, "opened"); } catch (error) {
      if (error?.code !== "SEND_OUTCOME_UNKNOWN") deps.setMark(before);
      throw error;
    }
    if (!sent) deps.setMark(before);
    return sent;
  }
  /** Whether the invite this browser opened really came to it, once the chain can say. */
  async function settleMark() {
    const mark = deps.mark();
    if (!mark || mark.isSure || now() - mark.at < 90_000) return;
    // the history first: a speck sent to the address after it was opened doesn't say it was dropped (audit 2026-12-05)
    const spend = await spendOf(mark.link);
    if (spend === undefined) return;
    if (spend) {
      const isSure = outputsTo(spend, mark.opener);
      // someone else was faster
      deps.setMark(isSure ? { ...mark, isSure } : null);
      return;
    }
    // nothing spent it: the network dropped the open, if the invite itself is still there
    let coins;
    try { coins = await deps.utxos([mark.link]); } catch { return; }
    if (coins.some((coin) => BigInt(coin.amountSompi) >= INVITE_GIVEN_SOMPI && !coin.covenantId)) deps.setMark(null);
  }
  /** One's own link, not to be opened any more: back to the pot, for everyone. */
  async function cancel(found) {
    const owner = load();
    if (!owner || !isOwn(found)) throw failure.signedOut();
    await spendLink(found, owner, "returned");
  }
  /** False when it's already on its way. */
  async function spendLink(found, owner, kind) {
    const address = found.address;
    if (working.has(address)) return false;
    working.add(address); changed();
    try {
      const held = (await coinsAt(address)).filter((coin) => BigInt(coin.amountSompi) >= INVITE_SPECK_SOMPI).sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1));
      if (owner !== account) throw failure.signedOut();
      if (!held.some((coin) => BigInt(coin.amountSompi) >= INVITE_GIVEN_SOMPI)) { await refreshLink(found); throw failure.gone(); }
      const spend = c.open({ coins: held.slice(0, 10), linkKey: found.claimKey, to: kind === "returned" ? c.potAddress : owner });
      // known before the network says so: never "Received Kaspa" of its own
      deps.markOwn?.(spend.txId);
      // cancelled back to the shared pot here: its push (gift_opened) is no news, never "opened" (K cf8b57dd, owner
      // 2026-12-07)
      if (kind === "returned") deps.noteTakenBack?.(spend.txId);
      try { await deps.submit(spend, kind === "returned" ? "Cancelling an invite" : "Opening an invite"); } catch (error) {
        if (error?.code === "SEND_OUTCOME_UNKNOWN") throw error;
        // someone was faster to it, or the network won't have it: what's there says which
        const left = await coinsAt(address).catch(() => null);
        if (left && !left.length) { await refreshLink(found); throw failure.gone(); }
        throw error;
      }
      if (owner !== account) return true;
      const landed = spend.model.outputs.reduce((total, output) => total + output.amount, 0n);
      const next = { kind, sompi: landed };
      justSent.set(address, { state: next, at: now() });
      states.set(address, next);
      changed();
      // what the chain says of it, once it's there
      wait(95_000).then(async () => { await settleMark(); if (owner === account) await refreshLink(found); });
      return true;
    } finally { working.delete(address); changed(); }
  }

  // MARK: On opening K, and coming back to it

  /** What became of the links out there; the ones nobody opened in time go back to the pot, and so do saved ones left for
   *  half a year. One tab at a time. */
  function run() {
    const owner = load();
    if (!owner) return Promise.resolve();
    if (running?.owner === owner) return running.task;
    const locks = globalThis.navigator?.locks;
    const work = () => runNow(owner).catch((error) => deps.log?.(`Invites: ${error?.message || error}`));
    const task = (locks ? locks.request(`kachat-invites-${owner}`, { ifAvailable: true }, (lock) => (lock ? work() : null)) : work()).finally(() => { if (running?.task === task) running = null; });
    running = { owner, task };
    return task;
  }
  async function runNow(owner) {
    await settleMark();
    await discover();
    const isDue = now() - savedLookedAt > 43_200_000;
    if (owner !== account || !(isDue || made.some((item) => !over[item.address]))) return;
    const daa = await deps.virtualDaa();
    if (owner !== account || daa == null) return;
    for (const item of [...made]) {
      if (over[item.address]) continue;
      if (owner !== account) return;
      const found = link(item);
      if (!found) continue;
      const now_ = await refreshLink(found);
      if (owner !== account) return;
      if (now_.kind === "waiting") await sendBack(found, BigInt(daa));
      else if (now_.kind === "empty" && !item.txId && now() - item.createdAt > 3_600_000) {
        // it never left. Two looks: one lagging node isn't the last word
        const checks = (item.checks || 0) + 1;
        if (checks > 2) drop(item.address); else made = made.map((entry) => (entry.address === item.address ? { ...entry, checks } : entry));
        if (checks > 2) states.delete(item.address);
        save();
      }
    }
    if (!isDue || owner !== account) return;
    savedLookedAt = now();
    await sendSavedBack(BigInt(daa));
  }
  async function sendBack(found, daa) {
    const coins = await coinsAt(found.address).catch(() => []);
    const old = coins.find((coin) => BigInt(coin.amountSompi) >= INVITE_GIVEN_SOMPI && BigInt(coin.blockDaaScore) + c.linkBack < daa);
    if (!old) return;
    try {
      const back = c.linkGoesBack({ coin: old, key: found.key });
      // gone back to the pot on its own: no "opened" for it (K cf8b57dd)
      deps.noteTakenBack?.(back.txId);
      await deps.submit(back, "An invite going back");
      spent.set(idOf(old), now());
      const next = { kind: "returned", sompi: BigInt(old.amountSompi) };
      justSent.set(found.address, { state: next, at: now() });
      states.set(found.address, next);
      changed();
    } catch (error) { deps.log?.(`Invites: sending one back: ${error?.message || error}`); }
  }
  async function sendSavedBack(daa) {
    const keepKey = keeper();
    const saved = keepKey ? await savedCoins(keepKey.xonly).catch(() => null) : null;
    for (const coin of saved || []) {
      if (BigInt(coin.blockDaaScore) + c.bookBack >= daa) continue;
      try { await deps.submit(c.bookGoesBack({ coin, keeper: keepKey.xonly }), "Saved invites going back"); spent.set(idOf(coin), now()); } catch { /* the next look */ }
    }
  }
  /** A saved invite this browser didn't spend was made into a link on another device (the phone): the book's history is
   *  read now, not only once a day, so the link shows here too (K 7d3fc478, owner 2026-12-08: one made on Desktop didn't
   *  show on the iPhone). Also the first time this browser reads the book. */
  function noteBook(coins, owner) {
    const seen = new Set(coins.map(idOf));
    const before = readJson(BOOK_SEEN_KEY, null);
    const mine = new Set(made.map((item) => String(item.coin).toLowerCase()));
    const vanished = Array.isArray(before) ? before.filter((id) => !seen.has(id) && !mine.has(id)) : null;
    if (vanished && !vanished.length) {
      if (before.length !== seen.size || before.some((id) => !seen.has(id))) write(BOOK_SEEN_KEY, [...seen]);
      return;
    }
    // saved as seen only once the history shows each vanished coin spent: a node that dropped the coin before the REST
    // history had its spend left the link missing for a day (K 7612c310 M6)
    void discover({ force: true, expecting: vanished || [] }).then((complete) => { if (complete && owner === account) write(BOOK_SEEN_KEY, [...seen]); });
  }
  /** The links made from this account's saved invites on any device, from what was spent out of the book and the words.
   *  Once a day by itself; `force` when the book shows a spend this browser doesn't know of (at most once a minute).
   *  Whether the history was read in full. */
  async function discover({ force = false, expecting = [] } = {}) {
    const owner = account, keepKey = keeper(), root = deps.root(), own = deps.ownKey();
    if (!owner || !keepKey || !root || !own || discoveringFor === owner) return false;
    if (force) {
      if (now() - forcedLookAt < 60_000) return false;
      forcedLookAt = now();
    } else if (now() - Number(readJson(LOOKED_KEY, 0)) < 86_400_000) return false;
    discoveringFor = owner;
    try { return await discoverNow(owner, keepKey, root, own, { force, expecting }); } finally { if (discoveringFor === owner) discoveringFor = null; }
  }
  /** `expecting`: book coins ("txid:index") gone that this browser didn't spend; true only once the history shows each
   *  spent. A forced look leaves the daily one's time alone. */
  async function discoverNow(owner, keepKey, root, own, { force = false, expecting = [] } = {}) {
    const book = c.bookAddress(keepKey.xonly);
    const history = await deps.history(book).catch(() => null);
    if (owner !== account || !history?.complete) return false;
    const newlyFound = [], spentSeen = new Set();
    for (const tx of history.transactions) {
      if (tx.is_accepted === false) continue;
      for (const input of tx.inputs || []) {
        if (String(input.previous_outpoint_address || "").toLowerCase() !== book || !input.previous_outpoint_hash) continue;
        const coin = `${String(input.previous_outpoint_hash).toLowerCase()}:${input.previous_outpoint_index}`;
        spentSeen.add(coin);
        const found = InviteLink.own(root, coin, own);
        if (!outputsTo(tx, found.address) || made.some((item) => item.address === found.address)) continue;
        const item = { coin, address: found.address, createdAt: Number(tx.block_time) || now(), txId: tx.transaction_id, checks: 0 };
        made = [...made, item];
        newlyFound.push(item);
      }
    }
    save();
    if (!force) write(LOOKED_KEY, now());
    changed();
    // what became of each one found, so its row says so at once
    for (const item of newlyFound) {
      if (owner !== account) break;
      const own_ = over[item.address] ? null : link(item);
      if (own_) await refreshLink(own_).catch(() => {});
    }
    return expecting.every((id) => spentSeen.has(String(id).toLowerCase()));
  }

  return {
    refreshIfStale,
    load, refresh, make, keep, run, open, cancel, checkIsNew, isOwn, link, state, refreshLink,
    reset() { reset(); changed(); },
    /** Saved in another tab. */
    reload(storageKey) {
      if (!account || ![MADE_KEY, OVER_KEY, OPENED_KEY].some((base) => key(base) === storageKey)) return;
      merged();
      openedHere = new Set(readJson(OPENED_KEY, []));
      changed();
    },
    /** Ready to give: the ones saved, and what usernames have earned since. */
    get readyCount() { return savedCount + earners.reduce((total, entry) => total + entry.count, 0); },
    get nextDate() { const dates = earners.map((entry) => entry.next).filter((at) => at != null); return dates.length ? Math.min(...dates) : null; },
    get hasUsername() { return ownsUsername || earners.length > 0; },
    get potSompi() { return potSompi; }, get savedCount() { return savedCount; }, get isLoaded() { return isLoaded; }, get isMaking() { return isMaking; },
    get earners() { return earners; }, get made() { load(); return made; },
    /** The links that still exist, the newest first. */
    get sent() { load(); return made.filter((item) => item.txId).sort((a, b) => b.createdAt - a.createdAt); },
    /** Made and not over yet: what the push service watches for its opening (K d866f750 waitingAddresses). */
    waitingAddresses: () => { load(); return made.filter((item) => !over[item.address]).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)).map((item) => item.address.toLowerCase()); },
    /** When each link goes back to the pot by itself (address -> ms), for the push worker's words. A little early, as it's
     *  counted in blocks: canceled before then, "Nobody opened your invite" after (K 03fbc59c linkEnds). */
    get linkEnds() {
      load();
      const life = Number(c.linkBack) * 100 * 0.98;
      return Object.fromEntries(made.filter((item) => Number(item.createdAt) > 0).map((item) => [item.address.toLowerCase(), Math.round(Number(item.createdAt) + life)]));
    },
    isWorking: (address) => working.has(address), wasOpenedHere: (address) => openedHere.has(address), get isNotNew() { return isNotNew(); },
    /** The pot couldn't cover what the next invite would take out of it. */
    get potIsLow() { return savedCount === 0 && potSompi != null && potSompi < need(Math.max(1, ...earners.map((entry) => entry.count))); },
    get potAddress() { return c.potAddress; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
