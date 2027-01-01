// Gift Requests for the signed-in account (K b4ca4a7b GiftRequestAsker / GiftRequestManager / GiftRequestPhone):
// someone new asking through another's link, and the owner's own pot and the requests it paid for. Everything shown is
// what the network says: the pot's coins from a node, its history from the Kaspa REST API, each note opened with the
// owner's key. engine/gift-request.js has the contract and the note.
import {
  GiftRequestPot, GiftRequestError, takesGiftRequests, giftRequestEntry, makeGiftRequestNote, sealGiftRequestNote, openGiftRequestNote,
  GIFT_REQUEST_GAP, GIFT_REQUEST_LEAST, GIFT_REQUEST_MOST_COINS, giftRequestCoinCount,
} from "../engine/gift-request.js";
import { hex, unhex } from "../engine/kachat-names/codec.js";

export const GIFT_REQUESTS_THREAD = "gift-requests";
/** A bell row's target that opens Gift Requests. */
export const GIFT_REQUESTS_BELL_TARGET = "route:giftRequests";
/** Per account (deps.scopedKey): the requests read, and the pot once it has held Kaspa (what the push registration sends). */
export const GIFT_REQUESTS_KEY = "kachat-gift-requests-v1";
export const GIFT_REQUEST_POT_KEY = "kachat-gift-request-pot-v1";
/** This browser's secret for its mark, and the pots it asked (K keeps these in the phone's Keychain). */
const PHONE_KEY = "kachat-giftask-phone-v1";
/** A request waiting its turn, kept so it goes out even if K closes: one at a time, per account (K audit 2026-12-06 L8:
 *  one key for every account before, read once and moved to its account's own). */
export const GIFT_REQUEST_PENDING_KEY = "kachat-gift-request-pending-v1";
export const GIFT_REQUEST_PENDING_KEY_V2 = "kachat-gift-request-pending-v2";
const SEALS_KEPT = 5_000;
const sealEnd = (payload) => String(payload || "").toLowerCase().slice(-64);
const pendingKeyOf = (account) => `${GIFT_REQUEST_PENDING_KEY_V2}:${String(account || "").toLowerCase()}`;

const failure = {
  closed: () => new GiftRequestError("closed", "This link isn't accepting requests right now."),
  busy: () => new GiftRequestError("busy", "Lots of people are asking right now. Try again in a minute."),
  signedOut: () => new GiftRequestError("signedOut", "Sign in again to do this."),
  ownLink: () => new GiftRequestError("ownLink", "This is your own gift request link."),
  alreadyAsked: () => new GiftRequestError("alreadyAsked", "You've already asked for a gift with this link."),
  phoneRecords: () => new GiftRequestError("phoneRecords", "K couldn't read this browser's records. Try again."),
  anotherWaiting: () => new GiftRequestError("anotherWaiting", "Your other gift request is still waiting for its turn. Try again once it's sent."),
  unchecked: () => new GiftRequestError("unchecked", "K couldn't check this link just now. Try again in a moment."),
};
/** A pushed request is read again after these many seconds until it's in (K deca63f2); a tap waits up to 25 s for it. */
export const GIFT_REQUEST_FOLLOW_WAITS = [0, 3, 5, 8, 15, 30, 60, 120];
export const GIFT_REQUEST_TAP_WAIT_MS = 25_000;

/** The requests kept (K bf7867f7, M5). */
const MOST_KEPT = 500;
/** A pot is split into its coins at most this often: an older K merges it into one and this one splits it again, and
 *  each round costs two fees and resets every coin's clock (K bf7867f7, M3). */
const SPLIT_GAP_MS = 6 * 3_600_000;
const idOf = (coin) => `${String(coin.transactionId).toLowerCase()}:${coin.index}`;
const sum = (coins) => coins.reduce((total, coin) => total + BigInt(coin.amountSompi), 0n);

/**
 * `deps`: account(): the Chatting Address; scopedKey(base): its own storage key; privateKey(): its key (Uint8Array) or null; utxos(addresses): `[{ transactionId,
 * index, amountSompi, blockDaaScore, covenantId }]`; virtualDaa(); history(address, { maxTransactions }): `{ transactions,
 * complete }` (REST); submit(spend, label): its txid; markOwn(txId); verifiedUsername(address); isBlocked(address);
 * onRequest(request): one that just came in (bell, banner); onPotUsed(): the pot held Kaspa (push registration);
 * acceptedTxId(error): the txid when an error says it was in already; onAsked(owner, account, message): a request of
 * this account's went out (it's a message in the owner's chat); onWaiting(requests): those still waiting after a read
 * (each a message in its asker's chat, K cbf88b2d); ownAddresses(): this account's addresses, lowercased (a payment from
 * one to an asker after they asked is their gift, from any device); onGifted(request): one found Gifted that way;
 * onDropped(owner, message, account, why): a waiting request of this
 * account's that can't go any more (its row says why, K bf7867f7 M6); log(text).
 * Quantum-safe pots (K 9ca47639, version 2): quantumSafe(): the owner's { keys, store } (a version 2 note is a box to
 * its key) or null; ownKeyConfirmed(): whether this account's own key record is on chain and is its words' (only then
 * does its link turn to version 2); lookupKey(address, { refresh }): someone's published key, { status, record }, or null
 * when this account can't seal the quantum-safe way here.
 */
export function createGiftRequestManager(deps, { storage = globalThis.localStorage, now = () => Date.now(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let account = null, requests = [], deleted = [], deletedSet = new Set(), potSompi = null, isTaking = false;
  /** The sealed notes read so far, each "its end, a space, the request it came in", oldest first: each asker seals theirs afresh,
   *  so the same one a second time isn't them asking (K 2027-01-01). `sealsOwed` until the pots' history was read for the ones
   *  from before this was kept. */
  let seals = [], sealsOwed = true;
  let lastRefresh = 0, refreshingFor = null, isRefreshing = false, isTakingOut = false, isMerging = false, asking = false;
  /** Accounts whose own quantum-safe key a read found on chain (K quantumSafeConfirmed): only then does their link turn to
   *  version 2 and the old pot's Kaspa move over, so nobody asking meets an empty pot while the record is on its way. */
  const quantumSafeConfirmed = new Set();
  const quantumSafeConfirmTried = new Map();
  const listeners = new Set();
  const changed = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a screen gone */ } } };
  const readJson = (key, fallback) => { try { return JSON.parse(storage.getItem(key) || "null") ?? fallback; } catch { return fallback; } };
  const writeJson = (key, value) => { try { if (value == null) storage.removeItem(key); else storage.setItem(key, JSON.stringify(value)); } catch (error) { deps.log?.(`Gift requests couldn't be saved: ${error?.message || error}`); } };

  // MARK: The owner's list

  function load() {
    const current = deps.account()?.toLowerCase() || null;
    if (current === account) return;
    account = current;
    requests = []; deleted = []; deletedSet = new Set(); potSompi = null; isTaking = false; lastRefresh = 0;
    seals = []; sealsOwed = true;
    if (!current) return;
    const saved = readJson(deps.scopedKey(GIFT_REQUESTS_KEY), null);
    if (saved && Array.isArray(saved.requests)) {
      requests = saved.requests.filter((r) => r && typeof r.id === "string" && typeof r.address === "string");
      deleted = Array.isArray(saved.deleted) ? saved.deleted.filter((id) => typeof id === "string") : [];
      deletedSet = new Set(deleted);
      if (Array.isArray(saved.seals)) { seals = saved.seals.filter((seal) => typeof seal === "string"); sealsOwed = false; }
    }
  }
  function save() {
    if (!account || deps.account()?.toLowerCase() !== account) return;
    // the newest 500, the waiting ones first: spam can't grow the record without end (K bf7867f7, M5)
    if (requests.length > MOST_KEPT) {
      const waiting = requests.filter((r) => r.answer?.kind === "waiting"), rest = requests.filter((r) => r.answer?.kind !== "waiting");
      requests = [...waiting, ...rest].slice(0, MOST_KEPT).sort((a, b) => b.at - a.at);
    }
    writeJson(deps.scopedKey(GIFT_REQUESTS_KEY), { requests, deleted: deleted.slice(-2_000), ...(sealsOwed ? {} : { seals: seals.slice(-SEALS_KEPT) }) });
  }
  /** The pot this account's link takes requests in now: version 2 once its quantum-safe key is on chain, else version 1. */
  const pot = () => {
    const address = deps.account();
    return address ? GiftRequestPot.forAddress(address, quantumSafeConfirmed.has(String(address).toLowerCase()) ? 2 : 1) : null;
  };
  /** Whether this account's own key record is on chain, read fresh at most every five minutes until it's there. */
  async function confirmQuantumSafe(owner) {
    if (!owner || quantumSafeConfirmed.has(owner) || typeof deps.ownKeyConfirmed !== "function") return;
    const tried = quantumSafeConfirmTried.get(owner);
    if (tried && now() - tried < 300_000) return;
    quantumSafeConfirmTried.set(owner, now());
    let confirmed = false;
    try { confirmed = Boolean(await deps.ownKeyConfirmed()); } catch { confirmed = false; }
    if (confirmed && owner === account) quantumSafeConfirmed.add(owner);
  }

  /** The pot's coins, then any request not read yet. `force` reads again within the half minute. A read already out for
   *  this account is the one answered: awaiting it waits for its rows (K deca63f2 follow reads until a request is in). */
  let refreshRun = null;
  function refresh(options = {}) {
    load();
    if (refreshRun && account && refreshingFor === account) return refreshRun;
    const run = readPot(options);
    refreshRun = run;
    const done = () => { if (refreshRun === run) refreshRun = null; };
    run.then(done, done);
    return run;
  }
  async function readPot({ force = false } = {}) {
    load();
    if (!account || refreshingFor === account) return;
    if (!force && lastRefresh && now() - lastRefresh < 30_000) return;
    const owner = account;
    refreshingFor = owner; isRefreshing = true; changed();
    try {
      await confirmQuantumSafe(owner);
      const p = pot(), address = p?.address, otherAddress = p?.other.address;
      if (owner !== account || !address || !otherAddress) return;
      // both pots: the one the link uses now and the other (version 1's Kaspa moves to version 2, K 9ca47639)
      let coins = null, otherCoins = null;
      try { coins = await deps.utxos([address]); otherCoins = await deps.utxos([otherAddress]); } catch (error) { coins = null; deps.log?.(`Gift request pot not read: ${error?.message || error}`); }
      if (coins && otherCoins && owner === account) {
        const ordinary = coins.filter((coin) => !coin.covenantId);
        const otherOrdinary = otherCoins.filter((coin) => !coin.covenantId);
        potSompi = sum(ordinary) + sum(otherOrdinary);
        isTaking = coins.some((coin) => p.takesRequests(coin));
        if (potSompi > 0n && storage.getItem(deps.scopedKey(GIFT_REQUEST_POT_KEY)) !== address) {
          try { storage.setItem(deps.scopedKey(GIFT_REQUEST_POT_KEY), address); } catch { /* push only */ }
          deps.onPotUsed?.();
        }
        // Kept as up to five coins (GIFT_REQUEST_MOST_COINS): each takes a request every ten minutes and can lose MAX_FEE
        // to spam each time, so five cap spam at about 1.8 KAS a day (K cbf88b2d; one coin before, audit 2026-12-05-2
        // H1). Specks someone sends aren't worth their fee.
        const worth = ordinary.filter((coin) => BigInt(coin.amountSompi) >= 1_000_000n);
        // the old pot's Kaspa, once the link is version 2's (owner, 2026-12-19): moved over whole, with the owner's key
        const otherWorth = otherOrdinary.filter((coin) => BigInt(coin.amountSompi) >= 1_000_000n);
        if (p.version === 2 && otherWorth.length) await moveOver(otherWorth, p.other, address, owner);
        let daa = null;
        try { daa = BigInt(await deps.virtualDaa()); } catch { daa = null; }
        if (daa != null && owner === account) await keepCoins(worth, daa, owner, p);
        changed();
      }
      // both pots' histories: a request to either is one (version 1's from K before 5.6 and K Android)
      const readHistory = async (at) => {
        let history = await deps.history(at, { maxTransactions: requests.length && !sealsOwed ? 200 : 1_000 });
        // The newest 200 don't reach back to the newest request read: K was off a while on a busy link. Back to it, up to
        // 1,000, as K does, or the older ones are never read (audit 2026-12-07 M7).
        const newestKnown = requests.reduce((when, r) => Math.max(when, Number(r.at) || 0), 0);
        const oldestRead = (history?.transactions || []).reduce((when, tx) => Math.min(when, Number(tx.block_time) || Infinity), Infinity);
        if (requests.length && !sealsOwed && history?.truncated && oldestRead > newestKnown - 15 * 60_000) {
          history = await deps.history(at, { maxTransactions: 1_000 });
        }
        return history;
      };
      const current = await readHistory(address);
      const older = await readHistory(otherAddress);
      const history = { transactions: [...(current?.transactions || []), ...(older?.transactions || [])], complete: Boolean(current?.complete && older?.complete) };
      const potAddresses = new Set([address, otherAddress]);
      const key = deps.privateKey();
      if (owner !== account || !key) return;
      // a version 2 note is a box to the owner's quantum-safe key
      let quantumSafe = null;
      try { quantumSafe = deps.quantumSafe?.() || null; } catch { quantumSafe = null; }
      // a read cut short is asked again soon, not in 30 s (K audit 2026-12-06 M5)
      if (history?.complete) lastRefresh = now();
      const known = new Set(requests.map((r) => r.id));
      const found = [];
      const when = (tx) => Number(tx.block_time || tx.accepting_block_time) || Infinity;
      // oldest first: of two with the same note, the first is the one that was asked
      const transactions = [...(history?.transactions || [])].sort((a, b) => when(a) - when(b));
      const read = new Set(seals.map((seal) => seal.slice(0, 64)));
      const sealsBefore = seals.length;
      // the first time, the notes of the requests already here (or deleted here, or from before the newest of them) are only noted
      let listedFrom = 0;
      if (history.complete && sealsOwed) {
        if (requests.length) listedFrom = requests.reduce((newest, r) => Math.max(newest, Number(r.at) || 0), 0) - 15 * 60_000;
        for (const tx of transactions) {
          const id = String(tx.transaction_id || "").toLowerCase();
          if (tx.is_accepted === false || !(known.has(id) || deletedSet.has(id) || when(tx) < listedFrom)) continue;
          const seal = sealEnd(tx.payload);
          if (seal.length === 64 && !read.has(seal)) { read.add(seal); seals.push(`${seal} ${id}`); }
        }
        sealsOwed = false;
      }
      for (const tx of transactions) {
        const id = String(tx.transaction_id || "").toLowerCase();
        if (!id || tx.is_accepted === false || known.has(id) || deletedSet.has(id) || when(tx) < listedFrom) continue;
        const input = (tx.inputs || []).find((i) => potAddresses.has(String(i.previous_outpoint_address || "").toLowerCase()));
        if (!input || giftRequestEntry(input.signature_script) !== "ask") continue;
        // each note is signed for the pot it went to
        const note = openGiftRequestNote({ payloadHex: tx.payload, privateKey: key, pot: String(input.previous_outpoint_address).toLowerCase(), quantumSafe });
        if (!note || note.a === owner) continue;
        // a copy of one read already: not listed, and nothing rings
        const seal = sealEnd(tx.payload);
        if (read.has(seal)) continue;
        read.add(seal); seals.push(`${seal} ${id}`);
        found.push({ id, address: note.a, message: note.m, mark: note.d, at: Number(tx.block_time || tx.accepting_block_time) || now(), answer: { kind: "waiting" } });
        known.add(id);
      }
      await fillGiftAmounts(owner);
      // anything slow before rows are added re-checks the account (audit 2026-12-05-2 M8)
      if (owner !== account) return;
      if (!found.length && seals.length !== sealsBefore) save();
      if (found.length) {
        // oldest first, so "Asked Before" marks the later ones
        for (const request of found.sort((a, b) => a.at - b.at)) {
          request.askedBefore = requests.some((r) => r.at < request.at && (r.address === request.address || r.mark === request.mark));
          // someone you blocked: set aside, and nothing rings (audit 2026-12-05-2 L12)
          if (deps.isBlocked?.(request.address)) { request.answer = { kind: "ignored" }; requests.push(request); continue; }
          requests.push(request);
        }
        requests.sort((a, b) => b.at - a.at);
        save();
        changed();
      }
      // each one waiting is a message in its asker's chat, which rings like one; no bell row (K cbf88b2d)
      try { deps.onWaiting?.(requests.filter((r) => r.answer?.kind === "waiting")); } catch (error) { deps.log?.(`Gift requests not filed in chats: ${error?.message || error}`); }
      await lookUpFacts(owner);
      await findGifts(owner);
    } catch (error) {
      deps.log?.(`Gift requests not read: ${error?.message || error}`);
    } finally {
      if (refreshingFor === owner) { refreshingFor = null; isRefreshing = false; changed(); }
    }
  }

  // MARK: A request a push named (K deca63f2 GiftRequestManager.follow, owner 2026-12-09: the push came, tapping it did
  // nothing, and the request showed only after K was restarted). The push comes once the request is accepted, and the
  // Kaspa REST API often lists it seconds later, so a single read right then found nothing.

  const following = new Map();
  /** Whether the request `txId` is read (listed, or deleted here). */
  function knows(txId) {
    load();
    const id = String(txId || "").toLowerCase();
    return Boolean(id) && (deletedSet.has(id) || requests.some((r) => r.id === id));
  }
  /** Reads the pot until the request `txId` is in: now, then after 3, 5, 8, 15, 30, 60 and 120 seconds, stopping once it
   *  is, or once the account changed. One run per request at a time. No id: one forced read. */
  function follow(txId) {
    const id = String(txId || "").toLowerCase();
    if (!id) return Promise.resolve(refresh({ force: true })).then(() => false);
    if (knows(id)) return Promise.resolve(true);
    if (following.has(id)) return following.get(id);
    const owner = deps.account()?.toLowerCase() || null;
    const task = (async () => {
      for (const seconds of GIFT_REQUEST_FOLLOW_WAITS) {
        if (seconds) await wait(seconds * 1000);
        if ((deps.account()?.toLowerCase() || null) !== owner) return false;
        await refresh({ force: true });
        if (knows(id)) return true;
      }
      deps.log?.("Gift requests: a pushed request was never found in the pot's history");
      return false;
    })().catch(() => false).finally(() => following.delete(id));
    following.set(id, task);
    return task;
  }
  /** A tapped request's notification: waits for `follow` to find it, at most `ms`, so its chat can open; the reads go on
   *  past that. Whether it's in. */
  async function waitForRequest(txId, ms = GIFT_REQUEST_TAP_WAIT_MS) {
    const id = String(txId || "").toLowerCase();
    if (!id) { await refresh({ force: true }); return false; }
    void follow(id);
    const deadline = now() + ms;
    while (!knows(id) && now() < deadline) await wait(500);
    return knows(id);
  }

  /** The pot's coins into one, back to the pot, with the owner's key (`takeOut` to its own address). */
  /** The pot as giftRequestCoinCount coins, touching as few that are ready as it can: Kaspa just added (or anything too
   *  small to take a request) is folded in, so the coins already ready keep their clocks and the link doesn't stop to
   *  wait. A pot already that many coins is left alone, so a split never splits again (K cbf88b2d keepCoins). */
  async function keepCoins(coins, daa, owner, p) {
    // never during Take Out: both spend the same coins, and Take Out lost (audit 2026-12-07 L5)
    if (isMerging || isTakingOut || !coins.length) return;
    const total = sum(coins);
    const target = giftRequestCoinCount(total);
    const usable = coins.filter((coin) => p.takesRequests(coin));
    // left alone unless a coin can't take a request, there are too many, or clearly too few for its size: a split's own
    // fee can't set off another split
    if (!(usable.length < coins.length || coins.length > GIFT_REQUEST_MOST_COINS || coins.length < target - 1)) return;
    const isReady = (coin) => daa >= BigInt(coin.blockDaaScore || 0) + GIFT_REQUEST_GAP + 1n;
    const bigFirst = (a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : BigInt(b.amountSompi) < BigInt(a.amountSompi) ? -1 : 0);
    // kept as they are: ready coins that can take a request, the largest first
    let keep = usable.filter(isReady).sort(bigFirst);
    const kept = new Set(keep.map(idOf));
    let redo = coins.filter((coin) => !kept.has(idOf(coin)));
    if (!redo.length) {
      // every coin ready but too few of them (a pot from before, as one coin): split once, a 10-minute wait once
      if (keep.length >= target) return;
      redo = keep;
      keep = [];
    }
    // too many kept: the smallest join the ones being redone
    while (keep.length > target - 1 && keep.length) redo.push(keep.pop());
    let parts = 1;
    const plan = () => {
      parts = Math.max(1, target - keep.length);
      const redoTotal = sum(redo);
      while (parts > 1 && redoTotal / BigInt(parts) < GIFT_REQUEST_LEAST * 3n / 2n) parts -= 1;
    };
    plan();
    // One coin made into one coin changes nothing, and re-spent on every check it burned itself away and never let the
    // big coin split: a lone small coin joins the largest kept one, and they split together (K bf7867f7, M2).
    if (redo.length === 1 && parts === 1) {
      if (!keep.length) return;
      redo.push(keep.shift());
      plan();
    }
    // a split at most once in six hours per pot (M3); merging what's there still goes
    const splitKey = deps.scopedKey(`kachat-gift-request-pot-split-at`);
    if (parts > 1 && now() - (Number(storage.getItem(splitKey)) || 0) < SPLIT_GAP_MS) {
      if (redo.length <= 1) return;
      parts = 1;
    }
    const key = deps.privateKey();
    if (!key) return;
    isMerging = true;
    try {
      // fewer parts if the network's limit on small outputs won't take this many
      let spend = null;
      for (; !spend && parts >= 1; parts -= 1) {
        try { spend = p.rebuild({ coins: redo.slice(0, 40), count: parts, key }); } catch { spend = null; }
      }
      // and never a lone coin into one coin, whatever the steps down above left (M2)
      if (!spend || owner !== account || (redo.length === 1 && parts < 1)) return;
      deps.markOwn?.(spend.txId);
      await deps.submit(spend, "Gift request pot coins");
      if (spend.model?.outputs?.length > 1) { try { storage.setItem(splitKey, String(now())); } catch { /* the next check may split again */ } }
    } catch (error) { deps.log?.(`Gift request pot not rearranged: ${error?.message || error}`); } finally { isMerging = false; }
  }

  /** Version 1's Kaspa into version 2 (owner, 2026-12-19): taken out whole with the owner's key, to the new pot, where
   *  keepCoins splits it. Never beside a rebuild or Take Out; a try that fails is tried again on the next read. */
  async function moveOver(coins, old, to, owner) {
    const key = deps.privateKey();
    if (isMerging || isTakingOut || !coins.length || !key) return;
    isMerging = true;
    try {
      const spend = old.takeOut({ coins: coins.slice(0, 40), to, key });
      if (owner !== account) return;
      deps.markOwn?.(spend.txId);
      await deps.submit(spend, "Gift request pot moved to its quantum-safe version");
      deps.log?.(`Gift requests: the old pot's Kaspa moved to the quantum-safe one (${spend.txId.slice(0, 12)}…).`);
    } catch (error) { deps.log?.(`Gift request pot not moved over yet: ${error?.message || error}`); } finally { isMerging = false; }
  }

  /** When each request's history was last read for its facts or its gift's amount (in memory): at most every half hour. */
  const historyReadAt = new Map();
  const mayReadHistory = (key) => !historyReadAt.has(key) || now() - historyReadAt.get(key) > 30 * 60_000;

  /** Who asked: a username confirmed on chain, and whether the address had anything before asking. Once per request. */
  async function lookUpFacts(owner) {
    let any = false;
    // a week at most: one whose facts never settle isn't read again every few minutes for good (K bf7867f7, L8); at most 10
    // a pass, the newest first, each read at most every half hour (K audit 2026-12-21 L-Gifts)
    const unchecked = requests.filter((r) => r.answer?.kind === "waiting" && r.factsChecked !== true && now() - r.at < 7 * 86_400_000 && mayReadHistory(`facts:${r.id}`))
      .sort((a, b) => b.at - a.at).slice(0, 10);
    for (const request of unchecked) {
      historyReadAt.set(`facts:${request.id}`, now());
      let name = null, history = null;
      try { name = await deps.verifiedUsername?.(request.address); } catch { name = null; }
      try { history = await deps.history(request.address, { maxTransactions: 20 }); } catch { history = null; }
      const row = requests.find((r) => r.id === request.id);
      if (owner !== account || !row) return;
      row.username = name || null;
      const before = (history?.transactions || []).filter((tx) => (Number(tx.block_time) || Infinity) < request.at);
      // only a whole read says nothing came before: one cut short by the newest 20 can't (audit 2026-12-07 M13)
      if (before.length) row.isNewAccount = false; else if (history?.complete && !history.truncated) row.isNewAccount = true;
      row.factsChecked = Boolean(history?.complete) || before.length > 0;
      any = true;
    }
    if (any) { save(); changed(); }
  }

  /** A gift sent from any device: a payment from one of this account's addresses to the asker after they asked marks
   *  their newest request before it Gifted, here too (owner, 2026-12-07: "cross sync … whether or not you have given a
   *  gift"). Each payment answers one request. The asker's history is read, newest 20, for requests under 30 days old,
   *  at most 10 people a read. */
  async function findGifts(owner) {
    const own = deps.ownAddresses?.();
    if (!own?.size) return;
    const used = new Set(requests.map((r) => (r.answer?.kind === "gifted" ? String(r.answer.txId || "").toLowerCase() : "")).filter(Boolean));
    const people = [...new Set(requests.filter((r) => r.answer?.kind === "waiting" && now() - r.at < 30 * 86_400_000).map((r) => r.address))].slice(0, 10);
    const gifted = [];
    for (const asker of people) {
      const address = String(asker || "").toLowerCase();
      let history;
      try { history = await deps.history(address, { maxTransactions: 20 }); } catch { continue; }
      if (owner !== account) return;
      // oldest first, so each payment answers the request it came after
      const payments = (history?.transactions || []).filter((tx) => tx.is_accepted !== false
        && (tx.inputs || []).some((input) => own.has(String(input.previous_outpoint_address || "").toLowerCase())))
        .map((tx) => ({
          txId: String(tx.transaction_id || "").toLowerCase(),
          at: Number(tx.block_time) || 0,
          sompi: (tx.outputs || []).filter((o) => String(o.script_public_key_address || "").toLowerCase() === address)
            .reduce((total, o) => total + BigInt(o.amount || 0), 0n),
        }))
        .filter((p) => p.txId && p.at && p.sompi > 0n && !used.has(p.txId));
      gifted.push(...matchGifts(address, payments, used));
    }
    if (!gifted.length || owner !== account) return;
    save(); changed();
    for (const request of gifted) { try { deps.onGifted?.(request); } catch { /* marked anyway */ } }
  }
  /** Payments to `address` (`{ txId, sompi, at }`), oldest first, each answering the newest request of theirs still
   *  waiting from before it. The requests marked. */
  function matchGifts(address, payments, used) {
    const marked = [];
    for (const payment of [...payments].sort((a, b) => a.at - b.at)) {
      if (used.has(payment.txId)) continue;
      const request = requests.filter((r) => String(r.address).toLowerCase() === address && r.answer?.kind === "waiting" && r.at <= payment.at)
        .sort((a, b) => b.at - a.at)[0];
      if (!request) continue;
      request.answer = { kind: "gifted", sompi: String(payment.sompi), txId: payment.txId };
      used.add(payment.txId);
      marked.push(request);
    }
    return marked;
  }
  /** A payment of this account's to `address` the chat just filed (one sent from another device): its request Gifted at
   *  once, not at the next read of the requests. */
  function noteGifts(address, payments) {
    load();
    if (!account) return;
    const who = String(address || "").toLowerCase();
    const used = new Set(requests.map((r) => (r.answer?.kind === "gifted" ? String(r.answer.txId || "").toLowerCase() : "")).filter(Boolean));
    const clean = (payments || []).map((p) => ({ txId: String(p.txId || "").toLowerCase(), sompi: BigInt(p.sompi || 0), at: Number(p.at) || 0 }))
      .filter((p) => p.txId && p.at && p.sompi > 0n);
    const gifted = matchGifts(who, clean, used);
    if (!gifted.length) return;
    save(); changed();
    for (const request of gifted) { try { deps.onGifted?.(request); } catch { /* marked anyway */ } }
  }

  /** A gift sent through Send Kaspa is known by its transaction: how much it gave, once the network has it. */
  async function fillGiftAmounts(owner) {
    let any = false;
    // a week at most, and each at most every half hour, not on every pot read (K audit 2026-12-07 L8, 2026-12-21 L-Gifts)
    for (const request of requests.filter((r) => now() - r.at < 7 * 86_400_000)) {
      const answer = request.answer;
      if (answer?.kind !== "gifted" || answer.sompi !== "0" || !answer.txId || !mayReadHistory(`gift:${request.id}`)) continue;
      historyReadAt.set(`gift:${request.id}`, now());
      let history = null;
      try { history = await deps.history(request.address, { maxTransactions: 20 }); } catch { continue; }
      const tx = (history?.transactions || []).find((t) => String(t.transaction_id || "").toLowerCase() === answer.txId);
      const row = requests.find((r) => r.id === request.id);
      if (owner !== account || !tx || !row) continue;
      const given = (tx.outputs || []).filter((o) => String(o.script_public_key_address || "").toLowerCase() === request.address)
        .reduce((total, o) => total + BigInt(o.amount || 0), 0n);
      if (given > 0n) { row.answer = { kind: "gifted", sompi: String(given), txId: answer.txId }; any = true; }
    }
    if (any && owner === account) { save(); changed(); }
  }

  /** Raise the Fee replaced a gift's payment (ui/slow-sends.js follow): the request it answered names the try that
   *  counts, at its amount (K audit 2026-12-21 L-Gifts). */
  function sendReplaced(old, next, sompi) {
    load();
    const was = String(old || "").toLowerCase(), now = String(next || "").toLowerCase();
    if (!was || !now || was === now) return;
    let any = false;
    for (const row of requests) {
      if (row.answer?.kind !== "gifted" || String(row.answer.txId || "").toLowerCase() !== was) continue;
      row.answer = { kind: "gifted", sompi: String(sompi ?? row.answer.sompi ?? "0"), txId: now };
      any = true;
    }
    if (any) { save(); changed(); }
  }
  /** A gift's payment the network dropped: the request it answered waits again (K audit 2026-12-21). */
  function sendDropped(txIds) {
    load();
    const dropped = new Set((txIds || []).map((id) => String(id || "").toLowerCase()));
    let any = false;
    for (const row of requests) {
      if (row.answer?.kind !== "gifted" || !dropped.has(String(row.answer.txId || "").toLowerCase())) continue;
      row.answer = { kind: "waiting" };
      any = true;
    }
    if (any) { save(); changed(); }
  }

  function answer(id, value) {
    load();
    const row = requests.find((r) => r.id === id);
    if (!row) return;
    row.answer = value;
    save(); changed();
  }
  function remove(id) {
    load();
    requests = requests.filter((r) => r.id !== id);
    if (!deletedSet.has(id)) { deletedSet.add(id); deleted.push(id); }
    save(); changed();
  }
  function clearIgnored() {
    load();
    for (const r of requests.filter((x) => x.answer?.kind === "ignored")) if (!deletedSet.has(r.id)) { deletedSet.add(r.id); deleted.push(r.id); }
    requests = requests.filter((r) => r.answer?.kind !== "ignored");
    save(); changed();
  }

  /** Everything in the pot to the Chatting Address, 40 coins a transaction (audit 2026-12-05-2 L3): the link stops taking
   *  requests. What's left is read again after, never assumed. */
  async function takeOut() {
    load();
    const owner = account, current = pot(), key = deps.privateKey();
    if (!owner || !current?.address || !key) throw failure.signedOut();
    // one at a time: a second tap does nothing (K 65001a63)
    if (isTakingOut) return;
    isTakingOut = true; changed();
    try {
      // a rearrangement already on its way finishes first, up to 30 s (audit 2026-12-07 L5, K 65001a63)
      for (let i = 0; isMerging && i < 120; i += 1) await wait(250);
      if (isMerging || owner !== account) throw failure.busy();
      const spent = new Set();
      // both pots: what's left in version 1 comes out too (K 9ca47639)
      for (const p of [current, current.other]) {
        const address = p.address;
        for (let round = 0; address && round < 5; round += 1) {
          const coins = (await deps.utxos([address])).filter((coin) => !coin.covenantId && !spent.has(idOf(coin)))
            .sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1)).slice(0, 40);
          if (!coins.length || owner !== account) break;
          const spend = p.takeOut({ coins, to: owner, key });
          deps.markOwn?.(spend.txId);
          try { await deps.submit(spend, "Gift request pot take out"); } catch (error) { if (!deps.acceptedTxId?.(error)) throw error; }
          for (const coin of coins) spent.add(idOf(coin));
        }
      }
    } finally { isTakingOut = false; changed(); }
    if (owner !== account) return;
    lastRefresh = 0;
    await wait(2_000);
    await refresh({ force: true });
  }
  /** A send into the pot just went out: its balance again shortly (and its coins made one). */
  function addedToPot() { lastRefresh = 0; wait(3_000).then(() => refresh({ force: true })); }

  // MARK: Asking

  /** This browser, for this pot only: a secret that makes its mark for each pot (never the same one twice), and the pots
   *  it asked. Made only when there's none. */
  function phone() {
    const saved = readJson(PHONE_KEY, null);
    if (saved && /^[0-9a-f]{64}$/.test(saved.secret || "")) return { secret: saved.secret, asked: Array.isArray(saved.asked) ? saved.asked : [] };
    // there, but not readable (not even as JSON): never a new secret over it, or the links it asked through could be
    // asked again (audit 2026-12-07 L7)
    let raw = null;
    try { raw = storage.getItem(PHONE_KEY); } catch { return null; }
    if (saved || raw != null) return null;
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    const made = { secret: hex(bytes), asked: [] };
    writeJson(PHONE_KEY, made);
    return readJson(PHONE_KEY, null)?.secret === made.secret ? made : null;
  }
  async function markFor(potAddress) {
    const p = phone();
    if (!p) return null;
    const data = new Uint8Array([...unhex(p.secret), ...new TextEncoder().encode(potAddress.toLowerCase())]);
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
    return hex(digest.slice(0, 8));
  }
  const hasAsked = (potAddress) => Boolean(readJson(PHONE_KEY, null)?.asked?.includes?.(potAddress.toLowerCase()));
  function noteAsked(potAddress) {
    const p = phone();
    if (!p || p.asked.includes(potAddress.toLowerCase())) return;
    writeJson(PHONE_KEY, { secret: p.secret, asked: [...p.asked, potAddress.toLowerCase()].slice(-200) });
  }
  /** An account's waiting request (the old single key moved to its account's own once). */
  function pendingFor(account) {
    const me = String(account || "").toLowerCase();
    if (!me) return null;
    const old = readJson(GIFT_REQUEST_PENDING_KEY, null);
    if (old) {
      storage.removeItem(GIFT_REQUEST_PENDING_KEY);
      if (typeof old.account === "string" && !readJson(pendingKeyOf(old.account), null)) writeJson(pendingKeyOf(old.account), old);
    }
    const saved = readJson(pendingKeyOf(me), null);
    return saved && typeof saved.account === "string" && typeof saved.owner === "string" ? saved : null;
  }
  const setPending = (account, value) => writeJson(pendingKeyOf(account), value);

  /** When the first of these coins can be asked with: null for now, else a time in ms. */
  const readyAt = (coins, daa) => {
    const waits = coins.map((coin) => { const ready = BigInt(coin.blockDaaScore || 0) + GIFT_REQUEST_GAP + 1n; return ready > daa ? ready - daa : 0n; });
    const least = waits.length ? waits.reduce((a, b) => (b < a ? b : a)) : 0n;
    return least === 0n ? null : now() + Number(least) * 100;
  };

  /** The pot each link was found to use this run (potFor): what `prepare` seals for. */
  const chosen = new Map();
  /** Which of a link's two pots to ask (K 9ca47639 GiftRequestAsker.pot(for:), owner 2026-12-19): version 2, the note sealed
   *  to the owner's quantum-safe key, once they have published one; version 1 when a read says they haven't (they can't open
   *  a box). Null when that couldn't be read: nothing goes the old way by mistake. A request already started keeps to its
   *  pot (`keeping`). No quantum-safe keys here at all (no words): version 1, as before. */
  async function choosePot(ownerAddress, keeping = null) {
    const owner = String(ownerAddress || "").toLowerCase();
    let found = null;
    if (keeping === 1) found = GiftRequestPot.forAddress(owner, 1);
    else {
      let lookup = null;
      try { lookup = deps.lookupKey ? await deps.lookupKey(owner) : null; } catch { lookup = { status: "unknown" }; }
      if (lookup == null) found = keeping === 2 ? null : GiftRequestPot.forAddress(owner, 1);
      else if (lookup.status === "key") found = GiftRequestPot.forAddress(owner, 2);
      else if (lookup.status === "none") found = keeping === 2 ? null : GiftRequestPot.forAddress(owner, 1);
    }
    if (found) chosen.set(owner, found);
    return found;
  }

  /** The pot a resume keeps to: none while nothing was ever tried on version 1, so a request whose owner moved the pot to version 2
   *  mid-wait asks there, never reading as closed (K audit 2026-12-20 keptVersion). Once tried, kept. */
  const keptVersion = (saved) => (Number(saved.potVersion || 1) === 1 && !saved.sentTxId ? null : Number(saved.potVersion || 1));
  /** Whether the pot behind a link can pay for a request, and when its next turn is if not now. */
  async function status(ownerAddress) {
    const me = deps.account()?.toLowerCase();
    const waiting = me ? pendingFor(me) : null;
    const keeping = waiting && waiting.owner === String(ownerAddress || "").toLowerCase() ? keptVersion(waiting) : null;
    let p = await choosePot(ownerAddress, keeping), address = p?.address;
    if (!address) return { status: "unknown", readyAt: null };
    let coins;
    try { coins = await deps.utxos([address]); } catch { return { status: "unknown", readyAt: null }; }
    // version 2 closed while version 1 still takes requests: the owner's K hasn't moved its Kaspa over yet, so version 1 is
    // asked, sealed today's way (K audit 2026-12-21 M6)
    if (p.version === 2 && keeping == null && !coins.some((coin) => p.takesRequests(coin))) {
      const old = GiftRequestPot.forAddress(ownerAddress, 1);
      let oldCoins = null;
      try { oldCoins = old ? await deps.utxos([old.address]) : null; } catch { oldCoins = null; }
      if (oldCoins?.some((coin) => old.takesRequests(coin))) {
        chosen.set(String(ownerAddress).toLowerCase(), old);
        p = old; coins = oldCoins;
      }
    }
    // version 1 closed while no key was known: the owner may have published one since, and moved the pot to version 2
    // (K audit 2026-12-19)
    if (p.version === 1 && keeping == null && !coins.some((coin) => p.takesRequests(coin)) && deps.lookupKey) {
      try {
        const fresh = await deps.lookupKey(ownerAddress, { refresh: true });
        if (fresh?.status === "key") {
          const p2 = GiftRequestPot.forAddress(ownerAddress, 2);
          const coins2 = await deps.utxos([p2.address]);
          chosen.set(String(ownerAddress).toLowerCase(), p2);
          p = p2; coins = coins2;
        }
      } catch { /* version 1's answer stands */ }
    }
    const usable = coins.filter((coin) => p.takesRequests(coin));
    if (!usable.length) return { status: "closed", readyAt: null };
    let daa = null;
    try { daa = BigInt(await deps.virtualDaa()); } catch { daa = null; }
    return { status: "open", readyAt: daa == null ? null : readyAt(usable, daa) };
  }
  /** Whether an address has never received or sent anything: only those can ask (null: couldn't tell). Its history
   *  from the Kaspa REST API; when that can't be read (a slow or blocked connection), the node: an address holding
   *  nothing counts as new, as the owner's K still tags it by its history (K b5b43d9f). */
  async function isUnused(address) {
    try {
      const history = await deps.history(address, { maxTransactions: 5, waitsForLimit: false });
      if (history?.transactions?.length) return false;
      if (history?.complete) return true;
    } catch { /* the node, below */ }
    try { return (await deps.utxos([address])).length === 0; } catch { return null; }
  }

  /** Everything that can be told before anything waits: whose link, which account, asked before, another waiting, the
   *  note sealed. The Ask screen closes only once this is made, so what's wrong is said there (K audit 2026-12-06 M2). */
  async function prepare(ownerAddress, message, { resealing = false } = {}) {
    // the pot the screen's check (or a resume) found this run: not read yet, it says so
    const p = chosen.get(String(ownerAddress || "").toLowerCase()) || await choosePot(ownerAddress);
    if (!p) throw failure.unchecked();
    const potAddress = p.address, linkKey = p.linkKey;
    if (!potAddress || !linkKey) throw failure.closed();
    const me = deps.account()?.toLowerCase(), key = deps.privateKey();
    if (!me || !key) throw failure.signedOut();
    const owner = p.ownerAddress.toLowerCase();
    if (me === owner) throw failure.ownLink();
    // a link's device records go by version 1's address, whichever pot is asked
    if (hasAsked(linkKey)) throw failure.alreadyAsked();
    // one at a time: a second one while another waits was dropped, or took its place (K audit 2026-12-06 M3)
    if (asking && !resealing) throw failure.anotherWaiting();
    const waiting = pendingFor(me);
    if (waiting && waiting.owner !== owner && now() - Number(waiting.since || 0) < 86_400_000) throw failure.anotherWaiting();
    const mark = await markFor(linkKey);
    if (!mark) throw failure.phoneRecords();
    const note = makeGiftRequestNote({ pot: potAddress, address: me, message, mark, key });
    let ownerKey = null;
    if (p.version === 2) {
      let lookup = null;
      try { lookup = await deps.lookupKey?.(owner); } catch { lookup = null; }
      ownerKey = lookup?.status === "key" ? lookup.record : null;
      if (!ownerKey) throw failure.unchecked();
    }
    const payload = sealGiftRequestNote(note, { owner: p.owner, senderKey: key, version: p.version, ownerKey, ownerAddress: owner });
    return { pot: p, potAddress, linkKey, owner, account: me, message, payload };
  }

  /** The request goes out, waiting for the pot's turn (`onWait` hears when it's expected): a promise of its txid, or
   *  null when one is already going. Marked as going before this returns, so two can't both go (K audit 2026-12-06 L5). */
  function start(request, { onWait = () => {} } = {}) {
    if (asking) return null;
    asking = true;
    // one tab at a time for an account: two tabs both resumed its waiting request and both sent it (audit 2026-12-07 M6)
    const locks = globalThis.navigator?.locks;
    const going = locks?.request
      ? locks.request(`kachat-giftask-${request.account}`, { ifAvailable: true }, (lock) => (lock ? send(request, onWait) : Promise.reject(failure.anotherWaiting())))
      : send(request, onWait);
    return going.finally(() => { asking = false; });
  }

  /** From this account's Chatting Address, waiting for the pot's turn for up to about twelve minutes; past that it stays
   *  pending. The transaction id once sent. `fellBack`: already the other pot's try, so a closed one doesn't go back. */
  async function send(request, onWait, fellBack = false) {
    const { pot: p, potAddress, owner, account: me, message, payload } = request;
    const linkKey = request.linkKey || p.linkKey || potAddress;
    // the first time it was asked stays: a resume doesn't start its day over (K audit 2026-12-06 L10)
    const before = pendingFor(me);
    const earlier = before?.owner === owner ? before : null;
    const since = Number(earlier?.since) || now();
    // the pot it was asked of: a resume keeps to it, so one request never goes to both (K potVersion)
    const potVersion = p.version;
    setPending(me, { account: me, owner, message, since, potVersion, ...(earlier?.sentTxId ? { sentTxId: earlier.sentTxId } : {}) });
    // what a request that went out does, once
    const finish = (txId) => {
      noteAsked(linkKey);
      setPending(me, null);
      try { deps.onAsked?.(owner, me, message); } catch { /* the request went anyway */ }
      return txId;
    };
    // submitted before K closed: on the pot already, or in its history, it's done; unreadable, it waits for the next
    // time, never sent again (K 65001a63, Android's audit 2026-12-07 M5)
    const sent = String(earlier?.sentTxId || "").toLowerCase();
    if (sent) {
      let coinsNow;
      try { coinsNow = await deps.utxos([potAddress]); } catch { throw failure.busy(); }
      if (coinsNow.some((c) => String(c.transactionId).toLowerCase() === sent)) return finish(sent);
      let history;
      try { history = await deps.history(potAddress, { maxTransactions: 200 }); } catch { throw failure.busy(); }
      if ((history?.transactions || []).some((t) => String(t.transaction_id || "").toLowerCase() === sent && t.is_accepted !== false)) return finish(sent);
      if (!history?.complete) throw failure.busy();
    }
    const lost = new Set();
    // each transaction the node refused, how many times: three and it waits for the next time K opens, rather than every
    // few seconds for twelve minutes (K 65001a63, Android's L15)
    const refusals = new Map();
    // the coin tried last: tried again first, so a retry after a lost answer can't pick an equal coin and send a second
    // request (audit 2026-12-07 L5)
    let lastCoin = null;
    // anything ever sent at this pot, whatever became of it: from then on the request keeps to it, so it never goes to both
    let hasTried = Boolean(sent);
    const deadline = now() + 12 * 60_000;
    while (now() < deadline) {
      if (deps.account()?.toLowerCase() !== me) throw failure.signedOut();
      // a failed read waits and asks again: a network blip ended the wait with an error (K 1e8a5e22)
      let read;
      try { read = await deps.utxos([potAddress]); } catch { await wait(3_000); continue; }
      const coins = read.filter((coin) => p.takesRequests(coin));
      if (!coins.length) {
        // version 1 closed with nothing tried on it: the owner may have moved the pot to version 2 meanwhile, so it asks there,
        // sealed again for it (K audit 2026-12-20)
        if (p.version === 1 && !hasTried && !fellBack && deps.lookupKey) {
          let moved = null;
          try { if ((await deps.lookupKey(owner, { refresh: true }))?.status === "key") moved = GiftRequestPot.forAddress(owner, 2); } catch { moved = null; }
          if (deps.account()?.toLowerCase() !== me) throw failure.signedOut();
          if (moved) {
            chosen.set(owner, moved);
            const again = await prepare(owner, message, { resealing: true }).catch(() => null);
            if (again) return send(again, onWait, true);
          }
        }
        // version 2 closed with nothing tried on it while version 1 still takes requests (the owner's K hasn't moved it
        // over): asked there, sealed today's way (K audit 2026-12-21 M6)
        if (p.version === 2 && !hasTried && !fellBack) {
          const old = GiftRequestPot.forAddress(owner, 1);
          let oldCoins = null;
          try { oldCoins = old ? await deps.utxos([old.address]) : null; } catch { oldCoins = null; }
          if (deps.account()?.toLowerCase() !== me) throw failure.signedOut();
          if (oldCoins?.some((coin) => old.takesRequests(coin))) {
            chosen.set(owner, old);
            const again = await prepare(owner, message, { resealing: true }).catch(() => null);
            if (again) return send(again, onWait, true);
          }
        }
        setPending(me, null);
        throw failure.closed();
      }
      // no DAA score: no countdown worked out from 0, which read a huge number (K audit 2026-12-06 L9)
      let daa;
      try { daa = BigInt(await deps.virtualDaa()); } catch { daa = null; }
      if (daa == null) { onWait(null); await wait(3_000); continue; }
      const fresh = coins.filter((coin) => !lost.has(idOf(coin)));
      // the largest coin old enough for the network: the contract asks GAP, the sequence lock the same
      // the largest first, and of equal ones (the pot's coins are made equal) always the same, by outpoint: a retry after a
      // lost answer tries the coin it sent on, not another, which would be a second request (audit 2026-12-07 L5)
      const ready = fresh.filter((coin) => daa >= BigInt(coin.blockDaaScore || 0) + GIFT_REQUEST_GAP + 1n)
        .sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : BigInt(b.amountSompi) < BigInt(a.amountSompi) ? -1 : idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
      const coin = ready.find((c) => idOf(c) === lastCoin) || ready[0];
      if (!coin) {
        const next = readyAt(fresh.length ? fresh : coins, daa);
        onWait(next);
        const seconds = Math.min(Math.max(next ? (next - now()) / 1000 : 3, 2), 20);
        await wait(seconds * 1000);
        continue;
      }
      onWait(null);
      // asked meanwhile (another tab, or a resume that won): nothing more to send (audit 2026-12-07 M6)
      if (hasAsked(linkKey)) { setPending(me, null); throw failure.alreadyAsked(); }
      const spend = p.ask({ coin, payload });
      lastCoin = idOf(coin);
      hasTried = true;
      // saved before it goes: a resume after K closed looks for this on the pot before asking again
      setPending(me, { account: me, owner, message, since, potVersion, sentTxId: spend.txId });
      try {
        await deps.submit(spend, "Gift request");
      } catch (error) {
        if (!deps.acceptedTxId?.(error)) {
          // A lost answer isn't a lost race (audit 2026-12-05-2 M5): the pot says whether ours went in. Unreadable says
          // nothing: look again, and never count the coin as someone else's.
          await wait(2_000);
          let after;
          try { after = await deps.utxos([potAddress]); } catch { await wait(3_000); continue; }
          if (!after.some((c) => String(c.transactionId).toLowerCase() === spend.txId)) {
            // the coin is still there: try it again; gone to someone else: the next one
            if (!after.some((c) => idOf(c) === idOf(coin))) { lost.add(idOf(coin)); lastCoin = null; } else {
              const times = (refusals.get(spend.txId) || 0) + 1;
              refusals.set(spend.txId, times);
              if (times >= 3) throw failure.busy();
            }
            await wait(3_000);
            continue;
          }
        }
      }
      return finish(spend.txId);
    }
    throw failure.busy();
  }

  /** Prepared and sent in one go (`onWait` hears when it's expected). */
  async function ask(ownerAddress, message, { onWait = () => {} } = {}) {
    if (!chosen.has(String(ownerAddress || "").toLowerCase()) && !(await choosePot(ownerAddress))) throw failure.unchecked();
    const request = await prepare(ownerAddress, message);
    const sending = start(request, { onWait });
    if (!sending) throw failure.anotherWaiting();
    return sending;
  }

  /** A request of this account's that was waiting its turn when K closed: prepared again to go on now (on opening K and
   *  coming back to it), null when there's none or it waits for the next time. One that can't go any more is dropped. */
  async function resumePending() {
    const me = deps.account()?.toLowerCase();
    const saved = me ? pendingFor(me) : null;
    if (!saved || asking) return null;
    // the asker's row in the owner's chat says it didn't go, never "Sent" (K bf7867f7 M6)
    const drop = (why) => { setPending(me, null); try { deps.onDropped?.(saved.owner, saved.message, me, why); } catch { /* dropped anyway */ } };
    if (now() - Number(saved.since || 0) >= 86_400_000) { drop("This request couldn't go out. Ask again from the link."); return null; }
    // the pot it was asked of (a request from before two pots is version 1's); not readable now, the next time
    if (!(await choosePot(saved.owner, keptVersion(saved)))) return null;
    try { return await prepare(saved.owner, saved.message); } catch (error) {
      // signed out, another going, this browser's records unreadable or the owner's key not read: the next time; anything
      // else has nothing to send
      if (!["signedOut", "anotherWaiting", "phoneRecords", "unchecked"].includes(error?.code)) drop(error?.message || "This request couldn't go out. Ask again from the link.");
      return null;
    }
  }

  return {
    load, refresh, knows, follow, waitForRequest, answer, sendReplaced, sendDropped, noteGifts, delete: remove, clearIgnored, takeOut, addedToPot,
    status, isUnused, prepare, start, ask, resumePending, hasAsked,
    /** The pot a link was found to use (its `status` read it), else version 1's. */
    potFor: (address) => chosen.get(String(address || "").toLowerCase()) || GiftRequestPot.forAddress(address),
    /** A request is going out from this browser right now. */
    isRunning: () => asking,
    /** The signed-in account's waiting request, or `account`'s. */
    pending: (account = deps.account()) => pendingFor(account),
    pot, requests: () => { load(); return requests; },
    waiting: () => { load(); return requests.filter((r) => r.answer?.kind === "waiting"); },
    gifted: () => { load(); return requests.filter((r) => r.answer?.kind === "gifted"); },
    ignored: () => { load(); return requests.filter((r) => r.answer?.kind === "ignored"); },
    potSompi: () => potSompi, isTaking: () => isTaking, isRefreshing: () => isRefreshing, isTakingOut: () => isTakingOut,
    /** This account's pot for the push service, once it was used. */
    registeredPot: () => (deps.account() ? storage.getItem(deps.scopedKey(GIFT_REQUEST_POT_KEY)) : null),
    /** Both pots for the push service once one was used: requests can still come to version 1 from K before 5.6 and K
     *  Android (K registeredPots). */
    registeredPots: () => {
      const address = deps.account();
      if (!address || !storage.getItem(deps.scopedKey(GIFT_REQUEST_POT_KEY))) return [];
      return [1, 2].map((version) => GiftRequestPot.forAddress(address, version)?.address).filter(Boolean);
    },
    /** An account deleted from this browser: its waiting request goes (it's kept through Log Out, K audit 2026-12-06 L8). */
    forgetAccount: (address) => { if (address) setPending(address, null); },
    // isRefreshing too: the old account's read skips its own cleanup, and the spinner stayed (audit 2026-12-07 L14)
    reset: () => { account = null; requests = []; deleted = []; deletedSet = new Set(); seals = []; sealsOwed = true; potSompi = null; isTaking = false; refreshingFor = null; isRefreshing = false; isTakingOut = false; isMerging = false; changed(); },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
