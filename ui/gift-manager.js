// The Kaspa Gifts this account gave, and what became of any gift (K 7d1617b9 KaspaGiftManager). A gift is saved before
// its Kaspa moves and kept for good. What's shown is only what the network says. engine/kaspa-gift.js has the contract.
import { KaspaGiftLink, giftEntryOf, giftNoteText, freeGiftExpiry, giftMoment, GIFT_SPECK_SOMPI, GIFT_FIRST_SLOT, GIFT_LONGEST, GIFT_SLOT_QUARTER } from "../engine/kaspa-gift.js";
import { addressPrefix } from "../engine/kachat-names/registry-state.js";

/** How long until this device looks again for gifts given on another one (K rediscoverEvery): well under the 30 days of
 *  minutes a look covers, and a look again reaches back to the last one anyway (K audit 2026-12-21 L-Gifts). */
const GIFT_LOOK_AGAIN_MS = 14 * 86_400_000;
/** How many other people's gifts' or invites' outcomes are kept, the newest (K othersKept). */
export const OTHERS_KEPT = 300;
/** `over` with every one of `mine`, and at most `OTHERS_KEPT` of the rest: the ones noted last. */
export function withoutOldOthers(over, mine) {
  const others = Object.keys(over).filter((address) => !mine.has(address));
  if (others.length <= OTHERS_KEPT) return over;
  const gone = new Set(others.slice(0, others.length - OTHERS_KEPT));
  return Object.fromEntries(Object.entries(over).filter(([address]) => !gone.has(address)));
}
const GIVEN_KEY = "kachat-gifts-given-v1", OPENED_KEY = "kachat-gifts-opened-v1", OVER_KEY = "kachat-gifts-over-v1", LOOKED_KEY = "kachat-gifts-looked-v1";
const DAY = 86_400_000;
/** As many coins as one transaction carries easily. */
const MAX_COINS = 20;
const sumOf = (coins) => coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
const big = (value) => (/^\d+$/.test(String(value ?? "")) ? BigInt(value) : 0n);
const UNKNOWN = Object.freeze({ kind: "unknown", sompi: null });
export const isGiftOver = (state) => state.kind === "opened" || state.kind === "returned";

function givenFrom(raw) {
  if (typeof raw?.address !== "string" || !Number.isSafeInteger(raw.expiresAt)) return null;
  return {
    address: raw.address, expiresAt: raw.expiresAt, amountSompi: big(raw.amountSompi), txId: typeof raw.txId === "string" && raw.txId ? raw.txId : null,
    createdAt: Number(raw.createdAt) || 0, isNoted: raw.isNoted === true, isUnsure: raw.isUnsure === true, checks: Number(raw.checks) || 0,
  };
}

/**
 * `deps`: account(): the Chatting Address; ownKey(): its key as the scripts have it; root(): the covenant root from the
 * words, or null; privateKey(): the chatting key, or null; scopedKey(key); readCoins(addresses): `[{ transactionId, index,
 * amountSompi, address, hasCovenant }]`; history(address): `{ transactions, complete }`; submit(spend, label);
 * sendNote(text); recordBack({ id, sompi, at, txId }); markOwn(txId); onActivity(); findAddresses(input); isNew(): an account
 * made here, which can't have given any; log(text).
 */
export function createGiftManager(deps, { storage = globalThis.localStorage, now = () => Date.now(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let account = null, given = [], over = {}, openedHere = new Set();
  let states = new Map(), busy = new Set(), justSent = new Map(), links = new Map(), running = null, wake = null;
  const listeners = new Set();
  const changed = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a screen already gone */ } } };
  const key = (base) => deps.scopedKey(base);
  const readJson = (base, fallback) => { try { return JSON.parse(storage.getItem(key(base)) || "null") ?? fallback; } catch { return fallback; } };
  const write = (base, value) => { if (account && deps.account() === account) { try { storage.setItem(key(base), JSON.stringify(value)); } catch (error) { deps.log?.(`Gifts couldn't be saved: ${error?.message || error}`); } } };
  const readSaved = () => {
    given = readJson(GIVEN_KEY, []).map(givenFrom).filter(Boolean);
    over = readJson(OVER_KEY, {});
    openedHere = new Set(readJson(OPENED_KEY, []));
  };
  /** Another account is open, or none: nothing of the last one stays to be written back. */
  function load() {
    const current = deps.account() || null;
    if (current === account) return account;
    account = current;
    clearTimeout(wake); wake = null;
    states = new Map(); busy = new Set(); justSent = new Map(); links = new Map();
    given = []; over = {}; openedHere = new Set();
    if (account) readSaved();
    changed();
    return account;
  }
  /** Every change starts from what's saved: another tab may have given one since. */
  function change(edit) {
    if (!account || deps.account() !== account) return;
    readSaved();
    given = edit(given) || given;
    write(GIVEN_KEY, given.map((item) => ({ ...item, amountSompi: String(item.amountSompi) })));
    changed();
  }
  const update = (address, fields) => change((list) => list.map((item) => (item.address === address ? { ...item, ...fields } : item)));
  const find = (address) => given.find((item) => item.address === address) || null;

  // MARK: Links

  function ownLink(expiresAt) {
    load();
    if (links.has(expiresAt)) return links.get(expiresAt);
    const root = deps.root(), sender = deps.ownKey();
    if (!root || !sender) return null;
    let link = null;
    try { link = KaspaGiftLink.own(root, sender, expiresAt); } catch { return null; }
    // a testnet one given before testnet's links had their own (K f5def5c8 M1)
    const item = given.find((entry) => entry.expiresAt === expiresAt);
    if (item && item.address !== link.gift.address) {
      try { const older = KaspaGiftLink.own(root, sender, expiresAt, { testnet: false }); if (older.gift.address === item.address) link = older; } catch { /* the new one */ }
    }
    links.set(expiresAt, link);
    return link;
  }
  /** A gift on its way to a send: its link and the address it goes to. Null without the words. */
  function draft(until, { excluding = [] } = {}) {
    load();
    const expiresAt = freeGiftExpiry(until, [...given.map((item) => item.expiresAt), ...excluding], now());
    const link = expiresAt == null ? null : ownLink(expiresAt);
    return link ? { link, address: link.gift.address, expiresAt } : null;
  }

  // MARK: What became of one

  function state(address) {
    load();
    const known = over[address];
    if (known) { const [kind, sompi] = String(known).split(":"); return { kind: kind === "opened" ? "opened" : "returned", sompi: big(sompi) || null }; }
    return states.get(address) || UNKNOWN;
  }
  /** Gifts whose Kaspa was seen gone before the history showed the spend, followed once (K 68c27b0d). */
  const followedGone = new Set();
  const recentlySent = (address) => { const sent = justSent.get(address); return sent && now() - sent.at < 90_000 ? sent.state : null; };
  function settle(address, next) {
    states.set(address, next);
    // other people's gifts (cards in chats) are kept too, so a read one isn't asked again, but no more than a few hundred of them;
    // one's own always stay (K audit 2026-12-20: never trimmed)
    over = withoutOldOthers({ ...readJson(OVER_KEY, {}), [address]: `${next.kind}:${next.sompi ?? 0n}` }, new Set([...given.map((item) => item.address), address]));
    write(OVER_KEY, over);
    changed();
  }
  function setOpenedHere(address, on) {
    openedHere = new Set(readJson(OPENED_KEY, []));
    if (on) openedHere.add(address); else openedHere.delete(address);
    write(OPENED_KEY, [...openedHere].slice(-200));
  }
  const setState = (address, next) => { const before = states.get(address); states.set(address, next); if (before?.kind !== next.kind || before?.sompi !== next.sompi) changed(); return next; };
  /** What's on a gift's address, without specks, the largest first. */
  const coinsAt = async (address) => (await deps.readCoins([address]))
    .filter((coin) => !coin.hasCovenant && BigInt(coin.amountSompi) >= GIFT_SPECK_SOMPI)
    .sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1)).slice(0, MAX_COINS);

  /** Asks the network. */
  async function refresh(gift) {
    const owner = load(), { address } = gift;
    if (!owner) return UNKNOWN;
    const known = state(address);
    if (over[address]) return known;
    let coins;
    try { coins = await coinsAt(address); } catch { return known; }
    if (owner !== account) return known;
    const sent = recentlySent(address);
    if (sent && coins.length) return sent;
    // a speck sent to a gift that was opened isn't the gift waiting again (K f5def5c8 L2): less than half what was given, or
    // than a gift's least, the history says
    const least = (() => { const item = find(address); return item ? big(item.amountSompi) / 2n : 10_000_000n; })();
    if (coins.length && sumOf(coins) >= least) return setState(address, { kind: "waiting", sompi: sumOf(coins) });
    // nothing there: not landed yet, or already spent, by one of the two
    const history = await deps.history(address).catch(() => ({ transactions: [], complete: false }));
    // a read cut short at its limit can't say what took it (audit 2026-12-07 M13)
    if (owner !== account || !history.complete || history.truncated) return known;
    const from = (tx) => (tx.inputs || []).filter((input) => String(input.previous_outpoint_address || "").toLowerCase() === address);
    const taken = (tx) => from(tx).reduce((sum, input) => sum + big(input.previous_outpoint_amount), 0n);
    // the one that took the most: specks can be sent to its address, and opened, after it
    const spend = history.transactions.filter((tx) => tx.is_accepted !== false && from(tx).length).sort((a, b) => (taken(b) > taken(a) ? 1 : -1))[0];
    const entry = spend && giftEntryOf(spend, address);
    if (entry) {
      const sompi = taken(spend), paid = (to) => (spend.outputs || []).some((output) => String(output.script_public_key_address || "").toLowerCase() === to.toLowerCase());
      // one's own link opened by oneself is a gift taken back early: the most of it back to the giver, not just a speck the
      // opener chose to send there (audit 2026-12-07 L8)
      const largest = [...(spend.outputs || [])].sort((a, b) => (big(b.amount) > big(a.amount) ? 1 : big(b.amount) < big(a.amount) ? -1 : 0))[0];
      // or taken back by hand here: its spend's txid was noted before it went out, so a REST answer that doesn't name the
      // outputs yet never makes it "opened" (K 7aea37ee, found testing on mainnet 2026-12-10)
      const wentHome = entry === "takeBack"
        || Boolean(deps.wasTakenBackHere?.(String(spend.transaction_id || "").toLowerCase()))
        || String(largest?.script_public_key_address || "").toLowerCase() === String(gift.senderAddress || "").toLowerCase();
      // two people can open one at the same moment: whose it is, the chain says (K audit 2026-12-04 M7)
      const isOurs = !wentHome && paid(owner);
      if (isOurs !== openedHere.has(address)) setOpenedHere(address, isOurs);
      // when the chain took it; a spend not in a block yet reads 0
      const known = [spend.block_time, spend.accepting_block_time].map(Number).find((time) => time > 1_262_304_000_000);
      // accepted, but the server left its time out: not now, or one of weeks ago was a new message in Chats and a new row in the
      // bell (K 9eb1c52b, owner 2026-12-28; a gift come home too, K 38e3570e); a gift whose time is up was opened by then. One just
      // sent from here is now.
      const at = known ?? (spend.is_accepted === true && !recentlySent(address) ? Math.min(now(), Number(gift.expiresAt)) : now());
      // home again: by itself once its time ran out, or taken back by hand before (K 5f571d4d)
      if (wentHome && find(address) && now() - at < DAY) deps.recordBack?.({ id: `gift-back-${address}`, sompi, at, txId: String(spend.transaction_id || "").toLowerCase(), byHand: entry !== "takeBack" });
      // someone else opened one of ours: who, and how much (K d866f750 GiftLinkWatch.announceOpened)
      if (!wentHome && !isOurs && find(address)) {
        const opener = (spend.outputs || []).filter((output) => String(output.script_public_key_address || "").toLowerCase() !== address)
          .sort((a, b) => (big(b.amount) > big(a.amount) ? 1 : -1))[0];
        deps.onOpened?.({ kind: "gift", txId: String(spend.transaction_id || "").toLowerCase(), opener: String(opener?.script_public_key_address || "").toLowerCase() || null, sompi, at });
      }
      settle(address, { kind: wentHome ? "returned" : "opened", sompi });
    } else {
      // its Kaspa left, and the history doesn't say how yet: read again over the next minutes, once per gift (K 68c27b0d;
      // a funded one: `known` is nothing yet right after K opens)
      if (!coins.length && find(address)?.txId && !followedGone.has(address)) { followedGone.add(address); deps.onGone?.(); }
      if (!recentlySent(address) && known.kind === "unknown") setState(address, { kind: "empty", sompi: null });
    }
    return state(address);
  }

  // MARK: Opening, and taking back

  async function spend(gift, entry, key) {
    const owner = load(), { address } = gift;
    if (!owner || !key) throw new Error("Sign in again to do this.");
    if (busy.has(address)) return;
    busy.add(address);
    changed();
    try {
      const coins = await coinsAt(address);
      if (owner !== account) throw new Error("Sign in again to do this.");
      if (!coins.length) { await refresh(gift); throw new Error("This gift isn't there any more. It may have been opened or gone back."); }
      const transaction = gift.spend(entry, { coins, to: owner, key });
      // known before the network says so: never "Received Kaspa" of its own
      deps.markOwn?.(transaction.txId);
      // one's own gift taken back by hand: its push isn't news, nor "Nobody opened your gift link" (K audit 2026-12-06 M11)
      if (entry === "open" && gift.senderAddress === owner) deps.noteTakenBack?.(transaction.txId);
      await deps.submit(transaction, entry === "open" ? "Gift opened" : "Gift taken back");
      if (owner !== account) return;
      const mine = entry === "open" && gift.senderAddress !== owner;
      const next = { kind: mine ? "opened" : "returned", sompi: sumOf(coins) };
      justSent.set(address, { state: next, at: now() });
      if (mine) setOpenedHere(address, true);
      states.set(address, next);
      // whoever gave it joins Chats, with the gift in it, so a thank-you is one tap away (K 0e2946a6); the giver is in the
      // gift's own script
      if (mine) { try { deps.onOpenedHere?.({ kind: "gift", txId: transaction.txId, giver: gift.senderAddress, sompi: next.sompi }); } catch { /* opened anyway */ } }
      deps.onActivity?.();
      // what the chain says of it, once it's there
      wait(95_000).then(() => { if (owner === account) refresh(gift); });
    } finally { busy.delete(address); changed(); }
  }
  /** Its Kaspa to the Chatting Address, with the link's key. The network fee comes out of it, so an empty wallet can open
   *  one. For the one who made it, that's taking it back before its day. */
  const open = (link) => spend(link.gift, "open", link.claimKey);

  // MARK: Giving

  /** Right before the Kaspa leaves: whatever happens next, K knows where it went. Throws when it can't be saved. */
  function willSend({ address, expiresAt }, amountSompi) {
    load();
    change((list) => [...list.filter((item) => item.address !== address), givenFrom({ address, expiresAt, amountSompi: String(amountSompi), createdAt: now() })]);
    readSaved();
    if (!find(address)) throw new Error("This browser's storage is full, so the gift couldn't be kept. Free some space first.");
  }
  function didSend({ address }, txId) { update(address, { txId: String(txId).toLowerCase() }); lookSoon(); }
  /** A send whose answer was lost: its address says whether it went. */
  function didLose({ address }) { update(address, { isUnsure: true }); lookSoon(); }
  /** One of ours read back on another device, or after typing the words in: it can come back from here too. */
  function noteOwn(note, at) {
    if (!load() || find(note.address) || ownLink(note.expiresAt)?.gift.address !== note.address) return;
    change((list) => [...list, givenFrom({ ...note, amountSompi: String(note.amountSompi), createdAt: at || now(), isNoted: true })]);
  }
  /** Once, to one's own address. It waits for Kaspa on the Chatting Address: the gift doesn't need it to be opened. */
  async function sendNote(address) {
    const owner = account, item = find(address);
    if (!item || item.isNoted || !item.txId) return;
    try { await deps.sendNote(giftNoteText(item)); if (owner === account) update(address, { isNoted: true }); } catch (error) { deps.log?.(`A gift's note didn't go: ${error?.message || error}`); }
  }

  // MARK: Looking after them

  /** Every two weeks per account on this device: gifts still waiting that only the words know of (K audit M1; once ever missed a
   *  gift given on another device after it, K audit 2026-12-20 M8). The key holds when the last look finished; `true`, from older
   *  builds, is a look at an unknown time: one full look, never "looked just now", which left the gap before the update unlooked
   *  at (K audit 2026-12-21 L-Gifts). An account made here is marked looked now. */
  async function discover() {
    const owner = account;
    if (!owner) return;
    const looked = readJson(LOOKED_KEY, false), lookedAt = typeof looked === "number" ? looked : 0;
    if (!looked && deps.isNew?.()) { write(LOOKED_KEY, now()); return; }
    if (lookedAt && now() - lookedAt < GIFT_LOOK_AGAIN_MS) return;
    // a look again starts a day before the last one finished: a gift given since ends after it
    const from = lookedAt ? Math.max(GIFT_FIRST_SLOT, giftMoment(lookedAt - DAY, GIFT_SLOT_QUARTER)) : GIFT_FIRST_SLOT;
    // and covers every minute since then too (90 days at most), not only the last 30 days: a short gift given after a look
    // ends on a minute the next look could miss
    const minutesFrom = lookedAt ? Math.max(lookedAt - DAY, now() - 90 * DAY) : undefined;
    const root = deps.root(), sender = deps.ownKey();
    if (!root || !sender) return;
    const rows = await deps.findAddresses({ root, sender, from, to: now() + GIFT_LONGEST + 2 * DAY, now: now(), minutesFrom, testnet: addressPrefix !== "kaspa" });
    const all = new Map(rows), addresses = [...all.keys()];
    for (let start = 0; start < addresses.length; start += 1_000) {
      if (owner !== account) return;
      let coins;
      try { coins = await deps.readCoins(addresses.slice(start, start + 1_000)); } catch { return; }
      if (owner !== account) return;
      const held = Map.groupBy ? Map.groupBy(coins, (coin) => coin.address.toLowerCase()) : coins.reduce((map, coin) => map.set(coin.address.toLowerCase(), [...(map.get(coin.address.toLowerCase()) || []), coin]), new Map());
      for (const [address, found] of held) {
        const real = found.filter((coin) => !coin.hasCovenant && BigInt(coin.amountSompi) >= GIFT_SPECK_SOMPI).sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1));
        if (!real.length || !all.has(address) || find(address)) continue;
        change((list) => [...list, givenFrom({ address, expiresAt: all.get(address), amountSompi: String(sumOf(real)), txId: real[0].transactionId.toLowerCase(), createdAt: now() })]);
      }
    }
    write(LOOKED_KEY, now());
  }
  /** A send with no answer, or K closed in the middle of it: kept if the Kaspa is there, dropped a day later if not. */
  async function findLost(item) {
    let coins;
    try { coins = await coinsAt(item.address); } catch { return; }
    if (coins.length) update(item.address, { txId: coins[0].transactionId.toLowerCase(), amountSompi: sumOf(coins) });
    else if (now() - item.createdAt > DAY) {
      // two looks: one lagging node isn't the last word on someone's Kaspa
      if (item.checks >= 1) change((list) => list.filter((entry) => entry.address !== item.address || entry.txId)); else update(item.address, { checks: item.checks + 1 });
    }
  }
  /** The network's own clock runs a little behind. */
  const isExpired = (expiresAt) => now() > expiresAt + 180_000;
  async function runNow(owner) {
    await discover();
    for (const { address } of [...given]) {
      if (owner !== account) return;
      let item = find(address);
      const gift = item && !over[address] ? ownLink(item.expiresAt)?.gift : null;
      if (!gift || gift.address !== address) continue;
      if (!item.txId) await findLost(item);
      if (owner !== account) return;
      await sendNote(address);
      item = find(address);
      if (owner !== account || !item) continue;
      const now_ = await refresh(gift);
      if (isExpired(item.expiresAt) && now_.kind === "waiting" && !recentlySent(address)) {
        try { await spend(gift, "takeBack", deps.privateKey()); } catch (error) { deps.log?.(`Taking a gift back: ${error?.message || error}`); }
      }
    }
    if (owner === account) wakeForNext();
  }
  /** One given for a few minutes ends with K still open: it comes back then, not on the next opening (K ecf192bc). One
   *  the network wouldn't give back yet (its clock runs behind) is tried again each minute for half an hour. */
  function wakeForNext() {
    clearTimeout(wake);
    wake = null;
    const at = now();
    const waits = given.flatMap((item) => {
      if (over[item.address] || !(item.txId || item.isUnsure)) return [];
      const left = item.expiresAt + 185_000 - at;
      if (left > 0) return left < 43_200_000 ? [left] : [];
      return left > -1_800_000 ? [60_000] : [];
    });
    if (!waits.length) return;
    wake = setTimeout(() => { wake = null; run(); }, Math.min(...waits));
  }
  /** On opening K and coming back to it: notes still owed, sends whose outcome was lost, what became of the ones out
   *  there, and gifts nobody opened, which come home by themselves. One tab at a time. */
  function run() {
    const owner = load();
    if (!owner) return Promise.resolve();
    if (running?.owner === owner) return running.task;
    const locks = globalThis.navigator?.locks;
    const work = () => runNow(owner).catch((error) => deps.log?.(`Gifts: ${error?.message || error}`));
    const task = (locks ? locks.request(`kachat-gifts-${owner}`, { ifAvailable: true }, (lock) => (lock ? work() : null)) : work()).finally(() => { if (running?.task === task) running = null; });
    running = { owner, task };
    return task;
  }
  /** The moments after a send: the payment's own change can pay for the note only once it's in a block. */
  async function lookSoon() {
    const owner = account;
    for (const seconds of [3, 12, 30, 60, 120]) { await wait(seconds * 1000); if (owner !== account) return; await run(); }
  }

  // MARK: What's shown

  /** What Wallet's Kaspa Gifts lists, the newest first: not one whose Kaspa never left. */
  const sent = () => { load(); return given.filter((item) => item.txId || item.isUnsure || state(item.address).kind === "waiting").sort((a, b) => b.createdAt - a.createdAt); };
  /** Still on their addresses, waiting to be opened or to come back. */
  const lockedSompi = () => sent().reduce((sum, item) => { const now_ = state(item.address); return isGiftOver(now_) ? sum : sum + (now_.kind === "waiting" ? now_.sompi : item.amountSompi); }, 0n);

  /** One of them hasn't been read yet, so what's still waiting in all isn't known (K 9eb1c52b). */
  const isChecking = () => sent().some((item) => state(item.address).kind === "unknown");

  return {
    load, run, refresh, open, state, sent, lockedSompi, isChecking, ownLink, draft,
    /** When one given for a moment would end: the first free one at or after it. */
    freeExpiry: (from, { excluding = [] } = {}) => { load(); return freeGiftExpiry(from, [...given.map((item) => item.expiresAt), ...excluding], now()); },
    willSend, didSend, didLose, noteOwn, isExpired, given: (address) => { load(); return find(address); },
    addresses: () => given.map((item) => item.address),
    /** Sent and not over yet: what the push service watches for its opening (K d866f750 waitingAddresses). */
    waitingAddresses: () => { load(); return given.filter((item) => (item.txId || item.isUnsure) && !over[item.address]).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)).map((item) => item.address.toLowerCase()); }, isBusy: (address) => busy.has(address), wasOpenedHere: (address) => openedHere.has(address), hasAny: () => { load(); return given.length > 0; },
    /** Saved in another tab. */
    reload(storageKey) { if (account && [GIVEN_KEY, OVER_KEY, OPENED_KEY].some((base) => key(base) === storageKey)) { readSaved(); changed(); } },
    reset() { clearTimeout(wake); wake = null; account = null; load(); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
