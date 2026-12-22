// The multisig wallets K watches and the spends waiting for signatures (K 345a03c3 MultisigManager, owner
// 2026-12-03): what they hold, their addresses, building a spend, and what became of one. Kept per account on
// this device, like the other Cold Storage accounts; a wallet's descriptor is what brings it back anywhere.
// Nothing here can sign (ui/multisig.js has the keys and the checks; ui/multisig-screens.js the screens).
//
// The audits' rules (2026-12-03 and 04), all of them K's: addresses are found by the chain's history, not only by
// coins held now; a wallet's own output in a request made elsewhere is refused past where everyone's K looks; a
// change number is used up by keeping a spend, not by a Review; "coins gone" on a send asks whether this very
// transaction went out; each branch has its own count of addresses handed out, whoever's key is this person's.

import { MultisigGroup, MultisigTransaction, multisigError, placeKey, ksptText, ksptFromText, RECEIVE_CHAIN, CHANGE_CHAIN } from "./multisig.js";
import { calculateMass, calculateFee, fitsStorageMass, storageMass, conflictingOutpointKey, utxoKey, broadcastGroup, hexToBytes, bytesToHex, KSPT_MAX_INPUTS_V6, MAX_FOLDED_CHANGE_SOMPI, SMALL_SEND_MASS_MESSAGE } from "./kspt.js";

const WALLETS_KEY = "kachat-multisig-wallets-v1";
const SPENDS_KEY = "kachat-multisig-spends-v1";
const BALANCES_KEY = "kachat-multisig-balances-v1";
const OWN_KEYS_KEY = "kachat-multisig-own-keys-v1";
const DRAFT_KEY = "kachat-multisig-draft-v1";
/** Past the last address seen used on a branch, how many more are watched: another cosigner may have handed
 *  one out. */
export const MULTISIG_GAP = 20;
const HISTORY_EVERY_MS = 10 * 60_000;
const newId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
const branchKey = (cosigner, chain) => cosigner * 2 + chain;
const sum = (items, amount) => items.reduce((total, item) => total + amount(item), 0n);

// MARK: - A wallet

/** One saved wallet made whole, or null when its group doesn't read: a changed key would be another wallet.
 *  `highest`: the highest address ever used on each branch (cosigner * 2 + chain). `allMine`: every key is this
 *  person's (usually several seeds on one KasSigner). `addressNames` and `hidden` go by placeKey. `otherBranches`:
 *  how far the branches that aren't this person's now were handed out, `[lastReceive, nextChange]` by branch. */
export function walletFromRecord(raw) {
  let group;
  try { group = new MultisigGroup(Number(raw?.required), raw?.kpubs); } catch { return null; }
  const byPosition = (source, keep) => Object.fromEntries(Object.entries(source || {}).filter(([p, v]) => Number(p) < group.total && keep(v)));
  const whole = (value) => (Number.isInteger(value) && value >= 0 && value < 0x80000000 ? value : 0);
  return {
    id: String(raw.id || newId()), label: String(raw.label || "").trim() || "Multisig", group,
    own: Number.isInteger(raw.own) && raw.own >= 0 && raw.own < group.total ? raw.own : null,
    names: byPosition(raw.names, (v) => typeof v === "string" && v),
    lastReceive: whole(raw.lastReceive), nextChange: whole(raw.nextChange),
    highest: Object.fromEntries(Object.entries(raw.highest || {}).filter(([b, v]) => Number(b) < group.total * 2 && Number.isInteger(v))),
    historyRead: Boolean(raw.historyRead), addedAt: Number(raw.addedAt) || Date.now(), notify: raw.notify !== false,
    allMine: raw.allMine === true,
    addressNames: Object.fromEntries(Object.entries(raw.addressNames || {}).filter(([, v]) => typeof v === "string" && v)),
    hidden: (Array.isArray(raw.hidden) ? raw.hidden : []).filter((key) => typeof key === "string"),
    otherBranches: byPosition(raw.otherBranches, (v) => Array.isArray(v) && v.length === 2 && v.every((n) => whole(n) === n)),
  };
}
export function recordFromWallet({ group, ...rest }) { return { ...rest, required: group.required, kpubs: [...group.kpubs] }; }

/** Whose branch K hands addresses out on. */
export const ownBranch = (wallet) => wallet.own ?? 0;
const firstUnused = (wallet, cosigner, chain) => { const last = wallet.highest[branchKey(cosigner, chain)]; return last == null ? 0 : last + 1; };
/** How many addresses of a branch are watched. */
export function watchedCount(wallet, cosigner, chain) {
  let last = wallet.highest[branchKey(cosigner, chain)] ?? 0;
  if (cosigner === ownBranch(wallet)) last = Math.max(last, chain === RECEIVE_CHAIN ? wallet.lastReceive : wallet.nextChange);
  return last + MULTISIG_GAP + 1;
}
/** Every address watched: every cosigner's branch, receive and change. */
export function watchedPlaces(wallet) {
  const places = [];
  for (let cosigner = 0; cosigner < wallet.group.total; cosigner += 1) {
    for (const chain of [RECEIVE_CHAIN, CHANGE_CHAIN]) {
      for (let index = 0; index < watchedCount(wallet, cosigner, chain); index += 1) places.push({ cosigner, chain, index });
    }
  }
  return places;
}
/** Receives that are announced: the addresses handed out here and, on every branch, up to five past the last
 *  one used (the push service watches each, so not the whole gap). Change never rings. */
export function notifiesAt(wallet, place) {
  if (!wallet.notify || place.chain !== RECEIVE_CHAIN) return false;
  const used = wallet.highest[branchKey(place.cosigner, place.chain)];
  const last = Math.max(used == null ? 4 : used + 5, place.cosigner === ownBranch(wallet) ? wallet.lastReceive : 0);
  return place.index <= last;
}
/** The next change address: past the last used, and past any in a spend made here, but never further than the
 *  other signers' K (and a restore) looks. */
export function changeIndex(wallet) {
  const first = firstUnused(wallet, ownBranch(wallet), CHANGE_CHAIN);
  return wallet.nextChange <= first + MULTISIG_GAP - 1 ? Math.max(first, wallet.nextChange) : first;
}
/** Whether every signer's K finds an address of this wallet: no further than the gap past the last used. */
export const isWithinReach = (wallet, place) => place.index <= firstUnused(wallet, place.cosigner, place.chain) + MULTISIG_GAP - 1;

/** The highest receive address of the own branch every signer's K finds. */
export const lastReachable = (wallet) => firstUnused(wallet, ownBranch(wallet), RECEIVE_CHAIN) + MULTISIG_GAP - 1;
const receivePlace = (wallet, index) => ({ cosigner: ownBranch(wallet), chain: RECEIVE_CHAIN, index });
export const isHidden = (wallet, place) => wallet.hidden.includes(placeKey(place));
export const withHidden = (wallet, place, on) => ({ ...wallet, hidden: on ? [...new Set([...wallet.hidden, placeKey(place)])] : wallet.hidden.filter((key) => key !== placeKey(place)) });
/** Puts a receive address of the own branch on the list, and only that one. */
export function withRevealed(wallet, index) {
  let next = wallet;
  for (let between = wallet.lastReceive + 1; between < index; between += 1) next = withHidden(next, receivePlace(wallet, between), true);
  return withHidden({ ...next, lastReceive: Math.max(wallet.lastReceive, index) }, receivePlace(wallet, index), false);
}
/** Whose key is this person's. Each branch has its own count: the old one's on a new branch listed addresses the
 *  other signers' K never looks at (K audit 2026-12-04 M15). */
export function withOwn(wallet, position) {
  if (position === wallet.own) return wallet;
  const before = ownBranch(wallet), next = { ...wallet, own: position };
  const now = ownBranch(next);
  if (before === now) return next;
  const { [now]: kept = [0, 0], ...others } = { ...wallet.otherBranches, [before]: [wallet.lastReceive, wallet.nextChange] };
  return { ...next, otherBranches: others, lastReceive: Math.min(kept[0], lastReachable(next)), nextChange: kept[1] };
}

// MARK: - The manager

/**
 * `deps`: engine; isMainnet(); accountScopedKey(key); account(): the Chatting Address; readCoins(addresses):
 * `[{ transactionId, index, amountSompi, spkScriptHex, address, spendable }]`; lastActivity(addresses): a Map of
 * the ones ever used, or null; usedState(address): true, false or null; isAccepted(txId); isAddress(text);
 * scriptFor(address): bytes; onWatchedChanged(); markOwn(txId); forgetCoinLabels(addresses), once no account here
 * watches them; log(text).
 */
export function createMultisigManager(deps) {
  let wallets = [], spends = [], balances = new Map(), gone = new Set();
  let coins = new Map(), refreshes = new Map(), historyReadAt = new Map(), fates = new Map(), fateTasks = new Map();
  let owner = null;
  const listeners = new Set();
  const changed = (what = {}) => { for (const listener of [...listeners]) { try { listener(what); } catch { /* a screen already gone */ } } };
  const stillOurs = (account) => account === owner && deps.account() === owner;
  const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(deps.accountScopedKey(key)) || "null") ?? fallback; } catch { return fallback; } };
  // written only while the account they were read for is the open one
  const save = (key, value) => {
    if (!owner || deps.account() !== owner) return;
    try { localStorage.setItem(deps.accountScopedKey(key), JSON.stringify(value)); } catch (error) { deps.log?.(`Multisig couldn't be saved: ${error?.message || error}`); }
  };
  const saveWallets = (watchChanged = true) => { save(WALLETS_KEY, wallets.map(recordFromWallet)); if (watchChanged) deps.onWatchedChanged?.(); };
  const saveSpends = () => save(SPENDS_KEY, spends);
  const saveBalances = () => save(BALANCES_KEY, Object.fromEntries([...balances].map(([id, sompi]) => [id, String(sompi)])));

  const available = () => Boolean(deps.isMainnet());
  const wallet = (id) => wallets.find((entry) => entry.id === id) || null;
  const walletOf = (group) => wallets.find((entry) => entry.group.equals(group)) || null;
  const read = (spend) => { const group = wallet(spend?.walletId)?.group; try { return group ? MultisigTransaction.read(hexToBytes(spend.kspt), group) : null; } catch { return null; } };
  const spendsOf = (id) => spends.filter((spend) => spend.walletId === id).sort((a, b) => b.createdAt - a.createdAt);

  /** Another account is open (or none): its wallets, and nothing left of the last one's. */
  function reset() {
    owner = deps.account() || null;
    coins = new Map(); refreshes = new Map(); historyReadAt = new Map(); fates = new Map(); fateTasks = new Map(); gone = new Set();
    wallets = owner ? load(WALLETS_KEY, []).map(walletFromRecord).filter(Boolean) : [];
    spends = owner ? load(SPENDS_KEY, []).filter((spend) => spend?.id && typeof spend.kspt === "string" && wallets.some((w) => w.id === spend.walletId)) : [];
    balances = new Map(Object.entries(owner ? load(BALANCES_KEY, {}) : {}).flatMap(([id, sompi]) => (/^\d+$/.test(String(sompi)) ? [[id, BigInt(sompi)]] : [])));
    changed({ wallets: true });
  }

  function update(id, change, { watchChanged = true } = {}) {
    const at = wallets.findIndex((entry) => entry.id === id);
    if (at < 0) return;
    const next = { ...wallets[at], ...change(wallets[at]) };
    if (JSON.stringify(recordFromWallet(next)) === JSON.stringify(recordFromWallet(wallets[at]))) return;
    wallets = wallets.map((entry, i) => (i === at ? next : entry));
    saveWallets(watchChanged);
    changed({ wallet: id });
  }
  /** The same keys and signatures needed are the same wallet: adding it again only names it. */
  function add(group, { label = "", own = null, allMine = false } = {}) {
    const name = String(label).trim();
    const held = walletOf(group);
    if (held) {
      update(held.id, (entry) => ({ ...(own != null ? { ...withOwn(entry, own), allMine: false } : {}), ...(allMine ? { ...withOwn(entry, null), allMine: true } : {}), ...(name ? { label: name } : {}) }));
      return wallet(held.id);
    }
    const made = walletFromRecord({ id: newId(), label: name || nextLabel(), required: group.required, kpubs: group.kpubs, own: allMine ? null : own, allMine, addedAt: Date.now() });
    wallets = [...wallets, made];
    saveWallets();
    changed({ wallets: true });
    return made;
  }
  const nextLabel = () => `Multisig ${wallets.length + 1}`;
  /** Stops watching it and drops its waiting spends. The Kaspa stays where it is, with its cosigners. */
  function remove(id) {
    const removed = wallet(id);
    wallets = wallets.filter((entry) => entry.id !== id);
    spends = spends.filter((spend) => spend.walletId !== id);
    for (const map of [balances, coins, historyReadAt]) map.delete(id);
    saveWallets(); saveSpends(); saveBalances();
    changed({ wallets: true });
    if (removed) forgetLabels(removed);
  }
  /** Coin labels are filed by address, for every account on this device: gone with the last one watching it (K audit
   *  2026-12-04 L12). */
  async function forgetLabels({ group, ...entry }) {
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key?.includes(WALLETS_KEY) && JSON.parse(localStorage.getItem(key) || "[]").some((other) => walletFromRecord(other)?.group.equals(group))) return;
      }
      deps.forgetCoinLabels?.([...(await addressesOf(watchedPlaces({ group, ...entry }), group)).keys()]);
    } catch { /* they stay, filed under addresses nobody lists */ }
  }

  // MARK: Who is who

  function cosignerName(entry, position) {
    if (entry.names[position]) return entry.names[position];
    // from 0, as a KasSigner numbers them
    return position === entry.own ? "Your KasSigner" : `Cosigner ${position}`;
  }
  /** Keys of this person's, copied for whoever is making a wallet: when that wallet comes back, K knows which of its
   *  keys is theirs. The last one is the newest. */
  const ownKeys = () => load(OWN_KEYS_KEY, []);
  const rememberOwnKey = (kpub) => save(OWN_KEYS_KEY, [...ownKeys().filter((held) => held !== kpub), kpub]);
  const isOwnKey = (kpub) => ownKeys().includes(kpub);
  const ownKeyIn = (group) => group.kpubs.find(isOwnKey) || null;
  /** A wallet waiting for other people's keys, which can take days: kept until it's made or started over.
   *  `{ required, total, mine, others }`. */
  function draft() {
    const raw = load(DRAFT_KEY, null);
    const total = Number(raw?.total), required = Number(raw?.required);
    if (!(total >= 2 && total <= 5 && required >= 1 && required <= total)) return null;
    const others = (Array.isArray(raw.others) ? raw.others : []).filter((key) => typeof key === "string").slice(0, total - 1);
    const mine = typeof raw.mine === "string" ? raw.mine : null;
    return mine || others.length ? { required, total, mine, others } : null;
  }
  function setDraft(next) {
    if (next) save(DRAFT_KEY, next);
    else if (owner && deps.account() === owner) { try { localStorage.removeItem(deps.accountScopedKey(DRAFT_KEY)); } catch { /* storage blocked */ } }
  }
  /** A key seen as a multisig one: in a wallet, in the one being put together, or copied for someone making one. The
   *  unit signs for it only in its multisig wallet (K audit 2026-12-04 M18). */
  const knows = (kpub) => { const waiting = draft(); return isOwnKey(kpub) || wallets.some((entry) => entry.group.kpubs.includes(kpub)) || Boolean(waiting && (waiting.mine === kpub || waiting.others.includes(kpub))); };

  function defaultPlaceName(entry, place) {
    const label = `${place.chain === RECEIVE_CHAIN ? "Address" : "Change"} #${place.index}`;
    return place.cosigner === ownBranch(entry) ? label : `${cosignerName(entry, place.cosigner)} · ${label}`;
  }
  const placeName = (entry, place) => entry.addressNames[placeKey(place)] || defaultPlaceName(entry, place);
  /** "Multisig 1 · Address #2" when one address pays it all, else just the wallet. */
  function sourceName(transaction, id) {
    const entry = wallet(id);
    const places = new Map(transaction.inputs.map(({ place }) => [placeKey(place), place]));
    return !entry ? "" : places.size === 1 ? `${entry.label} · ${placeName(entry, [...places.values()][0])}` : entry.label;
  }

  // MARK: What became of one

  /** "open": it still can be sent; "sent": it has been, by any cosigner; "spent": its coins went to another
   *  transaction. Open when nothing could be asked: it's checked again before anything is sent. One check at a time
   *  for each, however many cards ask. */
  async function fate(transaction) {
    const txId = transaction.txId;
    const known = fates.get(txId);
    if (known) {
      const age = Date.now() - known.at;
      // the REST API can be behind for a little while; after that it's settled enough to ask rarely
      if (known.fate === "sent" || (known.fate === "spent" && age < 600_000) || (known.fate === "open" && age < 20_000)) return known.fate;
    }
    if (fateTasks.has(txId)) return fateTasks.get(txId);
    const account = owner;
    const task = (async () => {
      try { await coinsAreThere(transaction); return "open"; } catch (error) {
        if (error?.code !== "coinsGone") return "open";
        // its coins go a few seconds before the REST API has it
        for (let attempt = 0; attempt < 6; attempt += 1) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, 2000));
          if (await deps.isAccepted(txId).catch(() => false)) return "sent";
        }
        return "spent";
      }
    })();
    fateTasks.set(txId, task);
    const answer = await task;
    if (account === owner) { fateTasks.delete(txId); fates.set(txId, { fate: answer, at: Date.now() }); }
    return answer;
  }
  /** Whether every coin of a transaction is still there, at the amount it says. Throws coinsGone or unreadable. */
  async function coinsAreThere(transaction) {
    let found;
    try { found = await deps.readCoins([...new Set(transaction.inputs.map((input) => input.address))]); } catch { throw multisigError("unreadable"); }
    const amounts = new Map(found.map((coin) => [utxoKey(coin), coin.amountSompi]));
    if (!transaction.inputs.every((input) => amounts.get(`${input.txId}:${input.index}`) === input.amount)) throw multisigError("coinsGone");
  }
  /** One a cosigner has sent: nothing more to wait for. */
  function drop(transaction, id) {
    const before = spends.length;
    spends = spends.filter((spend) => !(spend.walletId === id && read(spend)?.isSameAs(transaction)));
    if (spends.length !== before) { saveSpends(); changed({ spends: true }); }
  }

  // MARK: What it holds

  /** Addresses worked out a few at a time: a 5-key wallet watches over 200. */
  async function addressesOf(places, group) {
    const found = new Map();
    let from = performance.now();
    for (const place of places) {
      found.set(group.address(place), place);
      if (performance.now() - from > 12) { await new Promise((resolve) => setTimeout(resolve, 0)); from = performance.now(); }
    }
    return found;
  }
  /** Reads every watched address's coins. Every ten minutes, and whenever `deep`, each branch's history is read
   *  first until 20 in a row were never used, so what other signers used (and all a wallet brought back from its
   *  descriptor holds) is found. False when that couldn't be read. */
  async function refresh(id, { deep = false } = {}) {
    const running = refreshes.get(id);
    if (running) {
      const answered = await running;
      // a deep one may have been asked for while a quick one ran
      if (!deep || Date.now() - (historyReadAt.get(id) || 0) < 5000) return answered;
    }
    if (deep) historyReadAt.delete(id);
    if (refreshes.has(id)) return refreshes.get(id);
    const task = readCoinsOf(id).catch(() => false);
    refreshes.set(id, task);
    const answered = await task;
    if (refreshes.get(id) === task) refreshes.delete(id);
    return answered;
  }
  async function readCoinsOf(id) {
    const account = owner;
    if (Date.now() - (historyReadAt.get(id) || 0) > HISTORY_EVERY_MS) await readHistory(id);
    // Coins further ahead than the history knows of send it to be read again: what one node says never moves where
    // change goes by itself (it could push it past where other signers and a restore look; K 1756bbed).
    for (let pass = 0; pass < 2; pass += 1) {
      const entry = wallet(id);
      if (!entry || !stillOurs(account)) return false;
      const places = watchedPlaces(entry);
      const byAddress = await addressesOf(places, entry.group);
      const all = await deps.readCoins([...byAddress.keys()]);
      if (!stillOurs(account) || !wallet(id)) return false;
      const found = all.flatMap((coin) => (byAddress.has(coin.address) ? [{ ...coin, place: byAddress.get(coin.address) }] : []));
      // nothing found and its history never read: not known to be empty
      if (!found.length && !wallet(id).historyRead) return false;
      coins.set(id, found);
      balances.set(id, sum(found, (coin) => coin.amountSompi));
      saveBalances();
      const ahead = found.some((coin) => { const last = wallet(id).highest[branchKey(coin.place.cosigner, coin.place.chain)]; return last == null || coin.place.index > last; });
      if (ahead && pass === 0) {
        const before = JSON.stringify(wallet(id).highest);
        await readHistory(id);
        if (!stillOurs(account) || !wallet(id)) return false;
        if (JSON.stringify(wallet(id).highest) !== before) continue;
      }
      noteGone(id, new Set(places.map(placeKey)), new Set(found.map(utxoKey)));
      changed({ balances: true });
      return true;
    }
    changed({ balances: true });
    return true;
  }
  function widen(id, places) {
    update(id, (entry) => {
      const highest = { ...entry.highest };
      for (const place of places) { const key = branchKey(place.cosigner, place.chain); highest[key] = Math.max(highest[key] ?? 0, place.index); }
      return { highest };
    });
  }
  /** Widens every branch to 20 past the last address the chain has ever seen used. */
  async function readHistory(id) {
    const account = owner;
    const asked = new Set();
    for (let pass = 0; pass < 50; pass += 1) {
      const entry = wallet(id);
      if (!entry) return;
      // those at or below the last used say nothing new
      const places = watchedPlaces(entry).filter((place) => !asked.has(placeKey(place)) && place.index > (entry.highest[branchKey(place.cosigner, place.chain)] ?? -1));
      if (!places.length) break;
      const byAddress = await addressesOf(places, entry.group);
      const used = await deps.lastActivity([...byAddress.keys()]);
      if (!used || !stillOurs(account) || !wallet(id)) return;
      places.forEach((place) => asked.add(placeKey(place)));
      widen(id, [...used.keys()].flatMap((address) => (byAddress.has(address) ? [byAddress.get(address)] : [])));
    }
    historyReadAt.set(id, Date.now());
    update(id, () => ({ historyRead: true }), { watchChanged: false });
  }
  /** A request made somewhere else: refused when it sends this wallet's own Kaspa further ahead than every signer's
   *  K looks, once this device has read how far the wallet really is. */
  async function checkReach(transaction, id) {
    const own = transaction.outputs.flatMap((output) => (output.place ? [output.place] : []));
    const fine = () => { const entry = wallet(id); return !entry || own.every((place) => isWithinReach(entry, place)); };
    if (fine()) return;
    // only a history that was read says it's out of reach: a busy or unreachable API is no verdict (K 1756bbed)
    if (!(await refresh(id, { deep: true })) || !historyReadAt.has(id)) throw multisigError("unreadable");
    if (!fine()) throw multisigError("changeOutOfReach");
  }
  /** Waiting spends whose coins the last read didn't find: a cosigner has sent it. Never deleted by itself: a node
   *  that's behind can miss a coin, and the signatures would go with it. */
  function noteGone(id, watched, held) {
    for (const spend of spendsOf(id)) {
      const missing = (read(spend)?.inputs || []).some((input) => watched.has(placeKey(input.place)) && !held.has(`${input.txId}:${input.index}`));
      if (missing) gone.add(spend.id); else gone.delete(spend.id);
    }
  }
  const balanceAt = (id, place) => sum((coins.get(id) || []).filter((coin) => placeKey(coin.place) === placeKey(place)), (coin) => coin.amountSompi);

  /** Its history has been read since K opened: an address handed out before that could have been used already (K audit
   *  2026-12-04 M19). */
  async function isReadyToAdd(id) {
    if (!historyReadAt.has(id)) await refresh(id, { deep: true });
    return historyReadAt.has(id);
  }
  /** Puts the next receive address on the list: one taken off it and never used first. Null once there are as many
   *  unused ones in a row as the other signers' K (and a restore) looks at. */
  function addAddress(id) {
    const entry = wallet(id);
    if (!entry) return null;
    const first = firstUnused(entry, ownBranch(entry), RECEIVE_CHAIN);
    let index = Math.max(entry.lastReceive + 1, first);
    for (let at = first; at <= entry.lastReceive; at += 1) if (isHidden(entry, receivePlace(entry, at))) { index = at; break; }
    if (index > lastReachable(entry)) return null;
    update(id, () => withRevealed(entry, index));
    return receivePlace(entry, index);
  }
  /** Every address watched: what stays inside the wallet in an address's history. */
  const ownAddresses = async (id) => { const entry = wallet(id); return new Set(entry ? (await addressesOf(watchedPlaces(entry), entry.group)).keys() : []); };

  // MARK: Sending

  /** Coins a spend may use: none a send has just spent, no mining reward too young, none carrying a token. */
  async function spendable(id, from = null) {
    if (!(await refresh(id, { deep: !historyReadAt.has(id) })) || !coins.has(id)) throw multisigError("unreadable");
    return coins.get(id).filter((coin) => coin.spendable && (!from || placeKey(coin.place) === placeKey(from)));
  }
  /** The most coins one spend takes: KasSigner's own limit, and a request that fits 64 of K's codes (the most a
   *  unit reads) with every cosigner's signature in it. */
  const maxCoins = (group) => Math.min(KSPT_MAX_INPUTS_V6, Math.floor(7500 / (94 + 3 + 33 * group.total + 66 * group.total + 14)));
  /** `storage`: the spend's storage mass when known; the fee is for the larger of the two masses, as a node judges it (K audit
   *  2026-12-21 L-Cold: on compute mass alone a small send from a big coin waited hours). */
  const feeFor = (group, inputs, outputScripts, rate, storage = 0n) => {
    const compute = calculateMass(inputs, outputScripts, 0, group.total, group.signatureScriptLength);
    return calculateFee(compute > storage ? compute : storage, rate);
  };
  const coinsWaiting = (id) => new Set(spendsOf(id).filter((spend) => !gone.has(spend.id)).flatMap((spend) => (read(spend)?.inputs || []).map((input) => `${input.txId}:${input.index}`)));
  /** It uses a coin of a spend still waiting: once one of the two is sent, the other can't be. */
  const replacesWaiting = (transaction, id) => { const waiting = coinsWaiting(id); return transaction.inputs.some((input) => waiting.has(`${input.txId}:${input.index}`)); };
  /** Largest first, those of waiting spends last; before all, a coin of a send that may still land (so at most one
   *  of the two can). */
  function ordered(list, id) {
    const waiting = coinsWaiting(id);
    const largest = [...list].sort((a, b) => (a.amountSompi > b.amountSompi ? -1 : a.amountSompi < b.amountSompi ? 1 : 0));
    const sorted = [...largest.filter((coin) => !waiting.has(utxoKey(coin))), ...largest.filter((coin) => waiting.has(utxoKey(coin)))];
    const lead = conflictingOutpointKey(list);
    const at = lead ? sorted.findIndex((coin) => utxoKey(coin) === lead) : -1;
    if (at > 0) sorted.unshift(...sorted.splice(at, 1));
    return sorted;
  }
  /** The most one spend can send to `address`, from one of its addresses (`from`, a place) or from them all. */
  async function maxAmount(id, address, rate, from = null) {
    const entry = wallet(id);
    if (!entry) return 0n;
    const taken = ordered(await spendable(id, from), id).slice(0, maxCoins(entry.group));
    if (!taken.length) throw multisigError("noCoins");
    const total = sum(taken, (coin) => coin.amountSompi);
    const outputs = [deps.scriptFor(address)?.length ?? 35], computeFee = feeFor(entry.group, taken.length, outputs, rate);
    if (total <= computeFee) return 0n;
    const fee = feeFor(entry.group, taken.length, outputs, rate, storageMass(taken.map((coin) => coin.amountSompi), [total - computeFee]));
    return total > fee ? total - fee : 0n;
  }
  /** A spend to `address`, its change to a fresh address of the wallet. Nothing is signed or sent. */
  async function build(id, { address, amount, rate, from = null }) {
    if (!wallet(id) || !(amount > 0n)) throw multisigError("unreadable");
    const script = deps.isAddress(address) ? deps.scriptFor(address) : null;
    if (!script) throw multisigError("badAddress");
    const list = ordered(await spendable(id, from), id);
    if (!list.length) throw multisigError("noCoins");
    const entry = wallet(id); // after the read: it may have moved the addresses on
    if (!entry) throw multisigError("unreadable");
    const { group } = entry;
    const limit = maxCoins(group);
    const taken = [];
    let total = 0n, change = 0n, chosen = false;
    for (const coin of list.slice(0, limit)) {
      taken.push(coin);
      total += coin.amountSompi;
      if (total < amount) continue;
      const amounts = taken.map((held) => held.amountSompi);
      const bare = feeFor(group, taken.length, [script.length], rate, storageMass(amounts, [amount]));
      let withChange = feeFor(group, taken.length, [script.length, 35], rate);
      if (total - amount < bare) continue;
      const left = total - amount;
      // priced on storage mass too, the change being what's left after the fee (K audit 2026-12-21 L-Cold)
      const pricedWith = (fee) => feeFor(group, taken.length, [script.length, 35], rate, storageMass(amounts, [amount, left - fee]));
      for (let i = 0; i < 4 && left > withChange; i += 1) {
        const priced = pricedWith(withChange);
        if (priced <= withChange) break;
        withChange = priced;
      }
      // Change that can stand as an output of its own stays in the wallet; a remainder too small for one goes to
      // the fee, up to the amount other sends allow. In between, another coin is added. And the fee covers the change it
      // ends with, or the loop stopped short: then another coin
      const covers = left > withChange && pricedWith(withChange) <= withChange;
      if (covers && fitsStorageMass(amounts, [amount, left - withChange])) { change = left - withChange; chosen = true; break; }
      if (left - bare <= MAX_FOLDED_CHANGE_SOMPI && fitsStorageMass(amounts, [amount])) { chosen = true; break; }
    }
    if (!chosen) {
      if (total >= amount + feeFor(group, taken.length, [script.length], rate)) throw new Error(SMALL_SEND_MASS_MESSAGE);
      throw multisigError(list.length > limit && sum(list, (coin) => coin.amountSompi) > amount ? "tooManyCoins" : "notEnough");
    }
    // a recipient that is this wallet's own address (moving coins inside it) is marked for KasSigner as change is
    const own = bytesToHex(script).startsWith("aa20") ? (await addressesOf(watchedPlaces(entry), group)).get(address) || null : null;
    const outputs = [{ script, amount, place: own }];
    if (change > 0n) {
      // taken when the spend is kept: a Review opened and closed uses up nothing
      const place = { cosigner: ownBranch(entry), chain: CHANGE_CHAIN, index: changeIndex(entry) };
      outputs.push({ script: group.at(place).script, amount: change, place });
    }
    return MultisigTransaction.build(group, taken.map((coin) => ({ txId: coin.transactionId, index: coin.index, amount: coin.amountSompi, script: hexToBytes(coin.spkScriptHex), place: coin.place })), outputs);
  }

  // MARK: Waiting for signatures

  /** Keeps a spend, or adds to the one already here for the same transaction. */
  function keep(transaction, id, { recipientName = null } = {}) {
    const held = spends.find((spend) => spend.walletId === id && read(spend)?.isSameAs(transaction));
    if (held) {
      let merged = read(held);
      try { merged = merged.adding(transaction); } catch { /* nothing new in it */ }
      return replace(held.id, merged);
    }
    const spend = { id: newId(), walletId: id, createdAt: Date.now(), kspt: ksptText(transaction.kspt), recipientName: recipientName || null };
    spends = [...spends, spend];
    saveSpends();
    update(id, (entry) => {
      const used = transaction.outputs.flatMap(({ place }) => (place && place.cosigner === ownBranch(entry) && place.chain === CHANGE_CHAIN && isWithinReach(entry, place) ? [place.index + 1] : []));
      return { nextChange: Math.max(entry.nextChange, ...used) };
    });
    changed({ spends: true });
    return spend;
  }
  function replace(spendId, transaction) {
    let next = null;
    spends = spends.map((spend) => (spend.id === spendId ? (next = { ...spend, kspt: ksptText(transaction.kspt) }) : spend));
    if (next) { saveSpends(); changed({ spends: true }); }
    return next;
  }
  function deleteSpend(spendId) {
    spends = spends.filter((spend) => spend.id !== spendId);
    gone.delete(spendId);
    saveSpends();
    changed({ spends: true });
  }
  /** Sends a spend with all its signatures. It stays in the list unless the network took it. Resolves its id. */
  async function send(spendId) {
    const spend = spends.find((entry) => entry.id === spendId);
    const transaction = read(spend);
    if (!transaction) throw multisigError("unreadable");
    const scripts = transaction.finishedScripts();
    const account = owner;
    const finish = (txId) => {
      // an account switched to meanwhile has its own list
      if (account === owner) { deleteSpend(spendId); fates.set(txId, { fate: "sent", at: Date.now() }); }
      changed({ sent: txId });
      return txId;
    };
    try { await coinsAreThere(transaction); } catch (error) {
      if (error?.code !== "coinsGone") throw error;
      // another signer, or an earlier try that said it didn't know, may have sent this very transaction
      fates.delete(transaction.txId);
      if ((await fate(transaction)) !== "sent") throw error;
      return finish(transaction.txId);
    }
    deps.markOwn?.(transaction.txId);
    const txId = await broadcastGroup({ engine: deps.engine, transaction, scripts });
    return finish(String(txId || transaction.txId));
  }

  // Every address of every wallet, for Received notifications and what counts as ours. Asked for every few
  // seconds, and over a hundred keys a wallet to work out: made once per change, away from whoever asks, who has
  // the last one meanwhile.
  let watchedFor = null, watchedList = [], watchedTask = null;
  function watched() {
    if (!available()) return [];
    if (watchedFor !== wallets) {
      const made = wallets;
      if (!made.length) { watchedFor = made; watchedList = []; return watchedList; }
      watchedTask ||= (async () => {
        const list = [];
        for (const entry of made) for (const [address, place] of await addressesOf(watchedPlaces(entry), entry.group)) list.push({ address, label: entry.label, walletId: entry.id, notify: notifiesAt(entry, place), hidden: false, index: null });
        watchedTask = null;
        if (made !== wallets) { watched(); return; }
        watchedFor = made; watchedList = list;
        deps.onWatchedChanged?.();
      })();
      return watchedList.filter((item) => wallets.some((entry) => entry.id === item.walletId));
    }
    return watchedList;
  }

  reset();
  return {
    reset, available, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    get wallets() { return wallets; }, wallet, walletOf, nextLabel, add, update, remove,
    balance: (id) => balances.get(id), coinsOf: (id) => coins.get(id) || [], refresh,
    balanceAt, cosignerName, defaultPlaceName, placeName, sourceName, rememberOwnKey, isOwnKey, newestOwnKey: () => ownKeys().at(-1) || null, ownKeyIn, knows, draft, setDraft,
    fate, drop, checkReach, isReadyToAdd, addAddress, ownAddresses, coinsKnown: (id) => coins.has(id),
    maxAmount, build, replacesWaiting,
    spend: (id) => spends.find((entry) => entry.id === id) || null, spendsOf, readSpend: read, isGone: (id) => gone.has(id),
    keep, replace, deleteSpend, send, ksptFromText,
    watched, watchedReady: () => { watched(); return watchedTask || Promise.resolve(); },
  };
}
