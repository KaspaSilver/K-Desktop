// Gift Requests for the signed-in account (K b4ca4a7b GiftRequestAsker / GiftRequestManager / GiftRequestPhone):
// someone new asking through another's link, and the owner's own pot and the requests it paid for. Everything shown is
// what the network says: the pot's coins from a node, its history from the Kaspa REST API, each note opened with the
// owner's key. engine/gift-request.js has the contract and the note.
import {
  GiftRequestPot, GiftRequestError, takesGiftRequests, giftRequestEntry, makeGiftRequestNote, sealGiftRequestNote, openGiftRequestNote,
  GIFT_REQUEST_GAP,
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
/** A request waiting its turn, kept so it goes out even if K closes: one at a time. */
export const GIFT_REQUEST_PENDING_KEY = "kachat-gift-request-pending-v1";

const failure = {
  closed: () => new GiftRequestError("closed", "This link isn't accepting requests right now."),
  busy: () => new GiftRequestError("busy", "Lots of people are asking right now. Try again in a minute."),
  signedOut: () => new GiftRequestError("signedOut", "Sign in again to do this."),
  ownLink: () => new GiftRequestError("ownLink", "This is your own gift request link."),
  alreadyAsked: () => new GiftRequestError("alreadyAsked", "You've already asked for a gift with this link."),
  phoneRecords: () => new GiftRequestError("phoneRecords", "K couldn't read this browser's records. Try again."),
};
const idOf = (coin) => `${String(coin.transactionId).toLowerCase()}:${coin.index}`;
const sum = (coins) => coins.reduce((total, coin) => total + BigInt(coin.amountSompi), 0n);

/**
 * `deps`: account(): the Chatting Address; scopedKey(base): its own storage key; privateKey(): its key (Uint8Array) or null; utxos(addresses): `[{ transactionId,
 * index, amountSompi, blockDaaScore, covenantId }]`; virtualDaa(); history(address, { maxTransactions }): `{ transactions,
 * complete }` (REST); submit(spend, label): its txid; markOwn(txId); verifiedUsername(address); isBlocked(address);
 * onRequest(request): one that just came in (bell, banner); onPotUsed(): the pot held Kaspa (push registration);
 * acceptedTxId(error): the txid when an error says it was in already; log(text).
 */
export function createGiftRequestManager(deps, { storage = globalThis.localStorage, now = () => Date.now(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let account = null, requests = [], deleted = [], deletedSet = new Set(), potSompi = null, isTaking = false;
  let lastRefresh = 0, refreshingFor = null, isRefreshing = false, isTakingOut = false, isMerging = false, asking = false;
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
    if (!current) return;
    const saved = readJson(deps.scopedKey(GIFT_REQUESTS_KEY), null);
    if (saved && Array.isArray(saved.requests)) {
      requests = saved.requests.filter((r) => r && typeof r.id === "string" && typeof r.address === "string");
      deleted = Array.isArray(saved.deleted) ? saved.deleted.filter((id) => typeof id === "string") : [];
      deletedSet = new Set(deleted);
    }
  }
  function save() {
    if (!account || deps.account()?.toLowerCase() !== account) return;
    writeJson(deps.scopedKey(GIFT_REQUESTS_KEY), { requests, deleted: deleted.slice(-2_000) });
  }
  const pot = () => { const address = deps.account(); return address ? GiftRequestPot.forAddress(address) : null; };

  /** The pot's coins, then any request not read yet. `force` reads again within the half minute. */
  async function refresh({ force = false } = {}) {
    load();
    const owner = account, p = pot(), address = p?.address;
    if (!owner || !address || refreshingFor === owner) return;
    if (!force && lastRefresh && now() - lastRefresh < 30_000) return;
    refreshingFor = owner; isRefreshing = true; changed();
    try {
      let coins = null;
      try { coins = await deps.utxos([address]); } catch (error) { deps.log?.(`Gift request pot not read: ${error?.message || error}`); }
      if (coins && owner === account) {
        const ordinary = coins.filter((coin) => !coin.covenantId);
        potSompi = sum(ordinary);
        isTaking = coins.some(takesGiftRequests);
        if (potSompi > 0n && storage.getItem(deps.scopedKey(GIFT_REQUEST_POT_KEY)) !== address) {
          try { storage.setItem(deps.scopedKey(GIFT_REQUEST_POT_KEY), address); } catch { /* push only */ }
          deps.onPotUsed?.();
        }
        // one coin: each takes a request every ten minutes and can lose MAX_FEE to spam each time, so more coins would
        // multiply both (audit 2026-12-05-2 H1). Specks someone sends aren't worth their fee.
        const worth = ordinary.filter((coin) => BigInt(coin.amountSompi) >= 1_000_000n);
        if (worth.length >= 2) await merge(worth, owner, p, address);
        changed();
      }
      const history = await deps.history(address, { maxTransactions: requests.length ? 200 : 1_000 });
      const key = deps.privateKey();
      if (owner !== account || !key) return;
      lastRefresh = now();
      const known = new Set(requests.map((r) => r.id));
      const found = [];
      for (const tx of history?.transactions || []) {
        const id = String(tx.transaction_id || "").toLowerCase();
        if (!id || tx.is_accepted === false || known.has(id) || deletedSet.has(id)) continue;
        const input = (tx.inputs || []).find((i) => String(i.previous_outpoint_address || "").toLowerCase() === address);
        if (!input || giftRequestEntry(input.signature_script) !== "ask") continue;
        const note = openGiftRequestNote({ payloadHex: tx.payload, privateKey: key, pot: address });
        if (!note || note.a === owner) continue;
        found.push({ id, address: note.a, message: note.m, mark: note.d, at: Number(tx.block_time || tx.accepting_block_time) || now(), answer: { kind: "waiting" } });
        known.add(id);
      }
      await fillGiftAmounts(owner);
      // anything slow before rows are added re-checks the account (audit 2026-12-05-2 M8)
      if (owner !== account) return;
      if (found.length) {
        // oldest first, so "Asked Before" marks the later ones
        for (const request of found.sort((a, b) => a.at - b.at)) {
          request.askedBefore = requests.some((r) => r.at < request.at && (r.address === request.address || r.mark === request.mark));
          // someone you blocked: set aside, and nothing rings (audit 2026-12-05-2 L12)
          if (deps.isBlocked?.(request.address)) { request.answer = { kind: "ignored" }; requests.push(request); continue; }
          requests.push(request);
          if (now() - request.at < 86_400_000) deps.onRequest?.(request);
        }
        requests.sort((a, b) => b.at - a.at);
        save();
        changed();
      }
      await lookUpFacts(owner);
    } catch (error) {
      deps.log?.(`Gift requests not read: ${error?.message || error}`);
    } finally {
      if (refreshingFor === owner) { refreshingFor = null; isRefreshing = false; changed(); }
    }
  }

  /** The pot's coins into one, back to the pot, with the owner's key (`takeOut` to its own address). */
  async function merge(coins, owner, p, address) {
    const key = deps.privateKey();
    if (isMerging || !key) return;
    isMerging = true;
    try {
      const spend = p.takeOut({ coins: [...coins].sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1)).slice(0, 40), to: address, key });
      if (owner !== account) return;
      deps.markOwn?.(spend.txId);
      await deps.submit(spend, "Gift request pot merge");
    } catch (error) { deps.log?.(`Gift request pot not merged: ${error?.message || error}`); } finally { isMerging = false; }
  }

  /** Who asked: a username confirmed on chain, and whether the address had anything before asking. Once per request. */
  async function lookUpFacts(owner) {
    let any = false;
    for (const request of requests.filter((r) => r.answer?.kind === "waiting" && r.factsChecked !== true)) {
      let name = null, history = null;
      try { name = await deps.verifiedUsername?.(request.address); } catch { name = null; }
      try { history = await deps.history(request.address, { maxTransactions: 20 }); } catch { history = null; }
      const row = requests.find((r) => r.id === request.id);
      if (owner !== account || !row) return;
      row.username = name || null;
      const before = (history?.transactions || []).filter((tx) => (Number(tx.block_time) || Infinity) < request.at);
      if (before.length) row.isNewAccount = false; else if (history?.complete) row.isNewAccount = true;
      row.factsChecked = Boolean(history?.complete) || before.length > 0;
      any = true;
    }
    if (any) { save(); changed(); }
  }

  /** A gift sent through Send Kaspa is known by its transaction: how much it gave, once the network has it. */
  async function fillGiftAmounts(owner) {
    let any = false;
    for (const request of requests) {
      const answer = request.answer;
      if (answer?.kind !== "gifted" || answer.sompi !== "0" || !answer.txId) continue;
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
    const owner = account, p = pot(), address = p?.address, key = deps.privateKey();
    if (!owner || !address || !key) throw failure.signedOut();
    isTakingOut = true; changed();
    try {
      const spent = new Set();
      for (let round = 0; round < 5; round += 1) {
        const coins = (await deps.utxos([address])).filter((coin) => !coin.covenantId && !spent.has(idOf(coin)))
          .sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1)).slice(0, 40);
        if (!coins.length || owner !== account) break;
        const spend = p.takeOut({ coins, to: owner, key });
        deps.markOwn?.(spend.txId);
        try { await deps.submit(spend, "Gift request pot take out"); } catch (error) { if (!deps.acceptedTxId?.(error)) throw error; }
        for (const coin of coins) spent.add(idOf(coin));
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
    if (saved) return null; // there, but not readable: never a new secret over it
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
  const readPending = () => { const saved = readJson(GIFT_REQUEST_PENDING_KEY, null); return saved && typeof saved.account === "string" && typeof saved.owner === "string" ? saved : null; };

  /** When the first of these coins can be asked with: null for now, else a time in ms. */
  const readyAt = (coins, daa) => {
    const waits = coins.map((coin) => { const ready = BigInt(coin.blockDaaScore || 0) + GIFT_REQUEST_GAP + 1n; return ready > daa ? ready - daa : 0n; });
    const least = waits.length ? waits.reduce((a, b) => (b < a ? b : a)) : 0n;
    return least === 0n ? null : now() + Number(least) * 100;
  };

  /** Whether the pot behind a link can pay for a request, and when its next turn is if not now. */
  async function status(ownerAddress) {
    const p = GiftRequestPot.forAddress(ownerAddress), address = p?.address;
    if (!address) return { status: "unknown", readyAt: null };
    let coins;
    try { coins = await deps.utxos([address]); } catch { return { status: "unknown", readyAt: null }; }
    const usable = coins.filter(takesGiftRequests);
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
      const history = await deps.history(address, { maxTransactions: 5 });
      if (history?.transactions?.length) return false;
      if (history?.complete) return true;
    } catch { /* the node, below */ }
    try { return (await deps.utxos([address])).length === 0; } catch { return null; }
  }

  /** The request, from this account's Chatting Address, waiting for the pot's turn (`onWait` hears when it's expected)
   *  for up to about twelve minutes; past that it stays pending. The transaction id once sent. */
  async function ask(ownerAddress, message, { onWait = () => {} } = {}) {
    const p = GiftRequestPot.forAddress(ownerAddress), potAddress = p?.address;
    if (!potAddress) throw failure.closed();
    const me = deps.account()?.toLowerCase(), key = deps.privateKey();
    if (!me || !key) throw failure.signedOut();
    if (me === p.ownerAddress.toLowerCase()) throw failure.ownLink();
    if (hasAsked(potAddress)) throw failure.alreadyAsked();
    const mark = await markFor(potAddress);
    if (!mark) throw failure.phoneRecords();
    const note = makeGiftRequestNote({ pot: potAddress, address: me, message, mark, key });
    const payload = sealGiftRequestNote(note, { owner: p.owner, senderKey: key });
    if (asking) throw failure.busy();
    asking = true;
    try {
      writeJson(GIFT_REQUEST_PENDING_KEY, { account: me, owner: p.ownerAddress.toLowerCase(), message, since: now() });
      const lost = new Set();
      const deadline = now() + 12 * 60_000;
      while (now() < deadline) {
        const coins = (await deps.utxos([potAddress])).filter(takesGiftRequests);
        if (!coins.length) { writeJson(GIFT_REQUEST_PENDING_KEY, null); throw failure.closed(); }
        if (deps.account()?.toLowerCase() !== me) throw failure.signedOut();
        let daa = 0n;
        try { daa = BigInt(await deps.virtualDaa()); } catch { daa = 0n; }
        const fresh = coins.filter((coin) => !lost.has(idOf(coin)));
        // the largest coin old enough for the network: the contract asks GAP, the sequence lock the same
        const ready = fresh.filter((coin) => daa >= BigInt(coin.blockDaaScore || 0) + GIFT_REQUEST_GAP + 1n)
          .sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : -1));
        const coin = ready[0];
        if (!coin) {
          const next = readyAt(fresh.length ? fresh : coins, daa);
          onWait(next);
          const seconds = Math.min(Math.max(next ? (next - now()) / 1000 : 3, 2), 20);
          await wait(seconds * 1000);
          continue;
        }
        onWait(null);
        const spend = p.ask({ coin, payload });
        try {
          await deps.submit(spend, "Gift request");
        } catch (error) {
          if (!deps.acceptedTxId?.(error)) {
            // A lost answer isn't a lost race (audit 2026-12-05-2 M5): the pot says whether ours went in.
            await wait(2_000);
            const after = await deps.utxos([potAddress]).catch(() => []);
            if (!after.some((c) => String(c.transactionId).toLowerCase() === spend.txId)) {
              // the coin is still there: try it again; gone to someone else: the next one
              if (!after.some((c) => idOf(c) === idOf(coin))) lost.add(idOf(coin));
              await wait(3_000);
              continue;
            }
          }
        }
        noteAsked(potAddress);
        writeJson(GIFT_REQUEST_PENDING_KEY, null);
        return spend.txId;
      }
      throw failure.busy();
    } finally { asking = false; }
  }

  /** A request that was waiting its turn when K closed: on with it now (on opening K and coming back to it). Calls
   *  `onSent(txId)` once it went out. */
  function resumePending({ onSent } = {}) {
    const saved = readPending();
    if (!saved || asking) return;
    if (now() - Number(saved.since || 0) >= 86_400_000) { writeJson(GIFT_REQUEST_PENDING_KEY, null); return; }
    if (saved.account !== deps.account()?.toLowerCase()) return;
    ask(saved.owner, saved.message).then((txId) => onSent?.(txId)).catch((error) => {
      if (error?.code === "closed" || error?.code === "alreadyAsked" || error?.code === "ownLink") writeJson(GIFT_REQUEST_PENDING_KEY, null);
    });
  }

  return {
    load, refresh, answer, delete: remove, clearIgnored, takeOut, addedToPot,
    status, isUnused, ask, resumePending, hasAsked, potFor: (address) => GiftRequestPot.forAddress(address),
    pot, requests: () => { load(); return requests; },
    waiting: () => { load(); return requests.filter((r) => r.answer?.kind === "waiting"); },
    gifted: () => { load(); return requests.filter((r) => r.answer?.kind === "gifted"); },
    ignored: () => { load(); return requests.filter((r) => r.answer?.kind === "ignored"); },
    potSompi: () => potSompi, isTaking: () => isTaking, isRefreshing: () => isRefreshing, isTakingOut: () => isTakingOut,
    /** This account's pot for the push service, once it was used. */
    registeredPot: () => (deps.account() ? storage.getItem(deps.scopedKey(GIFT_REQUEST_POT_KEY)) : null),
    /** Signing out of an account: its pending request goes. */
    forgetAccount: (address) => { const saved = readPending(); if (saved && saved.account === String(address || "").toLowerCase()) writeJson(GIFT_REQUEST_PENDING_KEY, null); },
    reset: () => { account = null; requests = []; deleted = []; deletedSet = new Set(); potSompi = null; isTaking = false; refreshingFor = null; changed(); },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
