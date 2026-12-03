// The multisig wallets K watches and the spends waiting for signatures (K 345a03c3 MultisigManager, owner
// 2026-12-03): what they hold, their addresses, building a spend, and what became of one. Kept per account on
// this device, like the other Cold Storage accounts; a wallet's descriptor is what brings it back anywhere.
// Nothing here can sign (ui/multisig.js has the keys and the checks; ui/multisig-screens.js the screens).
//
// The 2026-12-03 audit's rules, all of them K's: addresses are found by the chain's history, not only by coins
// held now; a wallet's own output in a request made elsewhere is refused past where everyone's K looks; a change
// number is used up by keeping a spend, not by a Review; "coins gone" on a send asks whether this very
// transaction went out; a wallet's chat changes only by hand, and nothing in a message says which key is this
// person's.

import { MultisigGroup, MultisigTransaction, multisigError, placeKey, readMultisigMessage, multisigMessageKind, peopleInMultisigMessage, ksptText, ksptFromText, RECEIVE_CHAIN, CHANGE_CHAIN } from "./multisig.js";
import { calculateMass, calculateFee, fitsStorageMass, conflictingOutpointKey, utxoKey, broadcastGroup, hexToBytes, bytesToHex, KSPT_MAX_INPUTS_V6, MAX_FOLDED_CHANGE_SOMPI, SMALL_SEND_MASS_MESSAGE } from "./kspt.js";

const WALLETS_KEY = "kachat-multisig-wallets-v1";
const SPENDS_KEY = "kachat-multisig-spends-v1";
const BALANCES_KEY = "kachat-multisig-balances-v1";
const OWN_KEYS_KEY = "kachat-multisig-own-keys-v1";
/** Past the last address seen used on a branch, how many more are watched: another cosigner may have handed
 *  one out. */
export const MULTISIG_GAP = 20;
const HISTORY_EVERY_MS = 10 * 60_000;
const newId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
const branchKey = (cosigner, chain) => cosigner * 2 + chain;
const sum = (items, amount) => items.reduce((total, item) => total + amount(item), 0n);

// MARK: - A wallet

/** One saved wallet made whole, or null when its group doesn't read: a changed key would be another wallet.
 *  `people` are K addresses by key position; `picked` the positions nobody but a hand changes; `highest` the
 *  highest address ever used on each branch (cosigner * 2 + chain); `chat` `{ kind: "person" | "group", id }`. */
export function walletFromRecord(raw) {
  let group;
  try { group = new MultisigGroup(Number(raw?.required), raw?.kpubs); } catch { return null; }
  const byPosition = (source, keep) => Object.fromEntries(Object.entries(source || {}).filter(([p, v]) => Number(p) < group.total && keep(v)));
  const whole = (value) => (Number.isInteger(value) && value >= 0 && value < 0x80000000 ? value : 0);
  return {
    id: String(raw.id || newId()), label: String(raw.label || "").trim() || "Multisig", group,
    own: Number.isInteger(raw.own) && raw.own >= 0 && raw.own < group.total ? raw.own : null,
    names: byPosition(raw.names, (v) => typeof v === "string" && v),
    people: byPosition(raw.people, (v) => typeof v === "string" && v),
    picked: (Array.isArray(raw.picked) ? raw.picked : []).filter((p) => Number.isInteger(p) && p < group.total),
    lastReceive: whole(raw.lastReceive), nextChange: whole(raw.nextChange),
    highest: Object.fromEntries(Object.entries(raw.highest || {}).filter(([b, v]) => Number(b) < group.total * 2 && Number.isInteger(v))),
    historyRead: Boolean(raw.historyRead), addedAt: Number(raw.addedAt) || Date.now(), notify: raw.notify !== false,
    chat: (raw.chat?.kind === "person" || raw.chat?.kind === "group") && raw.chat.id ? { kind: raw.chat.kind, id: String(raw.chat.id) } : null,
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

/** Says who holds a key. `byHand`: picked; `firm`: that person posted the key: only a hand changes it after. */
export function setWalletPerson(wallet, address, position, { byHand = false, firm = false } = {}) {
  if (position < 0 || position >= wallet.group.total || (!byHand && wallet.picked.includes(position))) return wallet;
  const people = { ...wallet.people };
  if (address) {
    const others = Object.keys(people).map(Number).filter((p) => p !== position && people[p] === address);
    // one person, one key: a message can't take someone from the key they're firmly on
    if (!byHand && others.some((p) => wallet.picked.includes(p))) return wallet;
    for (const other of others) delete people[other];
    people[position] = address;
  } else delete people[position];
  return { ...wallet, people, picked: byHand || firm ? [...new Set([...wallet.picked, position])] : wallet.picked };
}

// MARK: - The manager

/**
 * `deps`: engine; isMainnet(); accountScopedKey(key); account(): the Chatting Address; readCoins(addresses):
 * `[{ transactionId, index, amountSompi, spkScriptHex, address, spendable }]`; lastActivity(addresses): a Map of
 * the ones ever used, or null; usedState(address): true, false or null; isAccepted(txId); conversation between
 * signers: chatName(chat), postedIn(chat): `[{ text, sender, outgoing, id }]` oldest first; displayName(address);
 * isAddress(text); scriptFor(address): bytes; onWatchedChanged(); markOwn(txId); log(text).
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
    const named = JSON.stringify([next.people, next.names, next.own]) !== JSON.stringify([wallets[at].people, wallets[at].names, wallets[at].own]);
    wallets = wallets.map((entry, i) => (i === at ? next : entry));
    saveWallets(watchChanged);
    changed({ people: named });
  }
  /** The same keys and signatures needed are the same wallet: adding it again only names it. */
  function add(group, { label = "", own = null, names = {} } = {}) {
    const name = String(label).trim();
    const held = walletOf(group);
    if (held) {
      update(held.id, () => ({ ...(name ? { label: name } : {}), ...(own != null ? { own } : {}) }));
      return wallet(held.id);
    }
    const made = walletFromRecord({ id: newId(), label: name || nextLabel(), required: group.required, kpubs: group.kpubs, own, names, addedAt: Date.now() });
    wallets = [...wallets, made];
    saveWallets();
    changed({ wallets: true });
    return made;
  }
  const nextLabel = () => `Multisig ${wallets.length + 1}`;
  /** Stops watching it and drops its waiting spends. The Kaspa stays where it is, with its cosigners. */
  function remove(id) {
    wallets = wallets.filter((entry) => entry.id !== id);
    spends = spends.filter((spend) => spend.walletId !== id);
    for (const map of [balances, coins, historyReadAt]) map.delete(id);
    saveWallets(); saveSpends(); saveBalances();
    changed({ wallets: true });
  }

  // MARK: Who is who

  function cosignerName(entry, position) {
    if (entry.names[position]) return entry.names[position];
    if (position !== entry.own && entry.people[position]) return deps.displayName(entry.people[position]);
    // from 0, as a KasSigner numbers them
    return position === entry.own ? "Your KasSigner" : `Cosigner ${position}`;
  }
  /** Keys of this person's sent to whoever is making a wallet: when that wallet comes back, K knows which of its
   *  keys is theirs. */
  const ownKeys = () => load(OWN_KEYS_KEY, []);
  const rememberOwnKey = (kpub) => { const keys = ownKeys(); if (!keys.includes(kpub)) save(OWN_KEYS_KEY, [...keys, kpub]); };
  const isOwnKey = (kpub) => ownKeys().includes(kpub);
  const ownKeyIn = (group) => group.kpubs.find(isOwnKey) || null;
  const setPerson = (address, position, id) => update(id, (entry) => {
    const next = setWalletPerson(entry, address ? address.toLowerCase() : null, position, { byHand: true });
    const names = { ...next.names };
    delete names[position]; // the name picked replaces one typed before
    return { ...next, names, own: address && next.own === position ? null : next.own };
  }, { watchChanged: false });

  const sameChat = (a, b) => Boolean(a && b) && a.kind === b.kind && a.id === b.id;
  /** A chat's multisig messages of some kinds, oldest first: the newest few. */
  const posted = (chat, kinds) => deps.postedIn(chat).filter((message) => kinds.includes(multisigMessageKind(message.text))).slice(-40);
  /** The keys posted in a chat, each with who posted it first. Only a name for a cosigner: nothing rests on it. */
  function keysIn(chat) {
    const seen = new Set();
    return posted(chat, ["key"]).flatMap((message) => {
      const found = readMultisigMessage(message.text);
      if (!found || seen.has(found.kpub)) return [];
      seen.add(found.kpub);
      return [{ kpub: found.kpub, message }];
    });
  }
  /** Ties a wallet to the chat its signers use, and names its cosigners after who posted each key there. Once it
   *  has one, only picking another by hand changes it: a card forwarded somewhere else doesn't. */
  function link(id, chat, { chosen = false } = {}) {
    update(id, (entry) => (chosen || !entry.chat || !deps.chatName(entry.chat) ? { chat } : {}), { watchChanged: false });
    learnPeople(id, chat);
  }
  /** Who holds which key, as the chat says: who posted each key, for good; for keys nobody posted, the newest
   *  wallet or transaction of another signer that names them. Nobody picked by hand changes, only the wallet's own
   *  chat counts, and it never says which key is this person's. */
  function learnPeople(id, chat) {
    const entry = wallet(id);
    if (!entry || !sameChat(entry.chat, chat)) return;
    const me = String(deps.account() || "").toLowerCase();
    const posters = {};
    for (const { kpub, message } of keysIn(chat)) {
      const position = entry.group.position(kpub);
      const sender = message.outgoing ? me : String(message.sender || "").toLowerCase();
      if (position >= 0 && sender) posters[position] = sender;
    }
    const signers = new Set([...Object.values(posters), ...Object.values(entry.people)]);
    const named = {};
    // a chat can be about several wallets: only messages about this one
    for (const message of posted(chat, ["request", "wallet"])) {
      const sender = String(message.sender || "").toLowerCase();
      if (message.outgoing || !sender || (signers.size && !signers.has(sender))) continue;
      const people = peopleInMultisigMessage(message.text, deps.isAddress);
      if (Object.keys(people).length && isAbout(message.text, entry)) Object.assign(named, people);
    }
    update(id, (current) => {
      let next = current;
      for (let position = 0; position < current.group.total; position += 1) {
        if (position === current.own) continue;
        const poster = posters[position];
        if (poster) { if (poster !== me) next = setWalletPerson(next, poster, position, { firm: true }); }
        else if (named[position] && named[position] !== me) next = setWalletPerson(next, named[position], position);
      }
      return next;
    }, { watchChanged: false });
  }
  /** What goes with a wallet or a transaction sent in a chat, this person's own key included. */
  function peopleToShare(id) {
    const entry = wallet(id);
    if (!entry) return {};
    return entry.own == null || !deps.account() ? { ...entry.people } : { ...entry.people, [entry.own]: deps.account().toLowerCase() };
  }

  // MARK: Requests in messages, each worked through once

  const readRequests = new Map(); // "walletId|text" -> MultisigTransaction, the newest 100
  function requestIn(text, entry) {
    const key = `${entry.id}|${text}`;
    const known = readRequests.get(key);
    if (known) return known;
    const message = readMultisigMessage(text);
    if (message?.kind !== "request") return null;
    let made;
    try { made = MultisigTransaction.read(message.kspt, entry.group); } catch { return null; }
    readRequests.set(key, made);
    if (readRequests.size > 100) readRequests.delete(readRequests.keys().next().value);
    return made;
  }
  function isAbout(text, entry) {
    const kind = multisigMessageKind(text);
    if (kind === "request") return Boolean(requestIn(text, entry));
    return kind === "wallet" && Boolean(readMultisigMessage(text)?.group?.equals(entry.group));
  }
  /** Which wallet a message's request spends from, and the request: `{ wallet, transaction }` or null. */
  function findRequest(text) {
    for (const entry of wallets) { const transaction = requestIn(text, entry); if (transaction) return { wallet: entry, transaction }; }
    return null;
  }
  /** As findRequest, from bytes. Throws: noWallet, or what is wrong with it. */
  function readRequest(kspt) {
    for (const entry of wallets) {
      try { return { wallet: entry, transaction: MultisigTransaction.read(kspt, entry.group) }; }
      catch (error) { if (error?.code !== "otherWallet") throw error; }
    }
    throw multisigError("noWallet");
  }
  /** The same transaction with every signature posted in a chat; null when it isn't there at all. */
  function gathered(transaction, entry, chat) {
    let total = null;
    for (const message of posted(chat, ["request"])) {
      const found = requestIn(message.text, entry);
      if (!found?.isSameAs(transaction)) continue;
      if (!total) { total = found; continue; }
      try { total = total.adding(found); } catch { /* nothing new in it */ }
    }
    return total;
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
    // each pass can only widen a branch
    for (let pass = 0; pass < 10; pass += 1) {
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
      const before = JSON.stringify(wallet(id).highest);
      widen(id, found.map((coin) => coin.place));
      if (JSON.stringify(wallet(id).highest) === before) {
        noteGone(id, new Set(places.map(placeKey)), new Set(found.map(utxoKey)));
        changed({ balances: true });
        return true;
      }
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
    if (!(await refresh(id, { deep: true }))) throw multisigError("unreadable");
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

  /** The next receive address never used, on the person's own branch; the shown ones first. */
  async function freshReceivePlace(id) {
    const account = owner;
    await refresh(id);
    const entry = wallet(id);
    if (!entry || !stillOurs(account)) return null;
    for (let index = firstUnused(entry, ownBranch(entry), RECEIVE_CHAIN); index <= entry.lastReceive; index += 1) {
      const place = { cosigner: ownBranch(entry), chain: RECEIVE_CHAIN, index };
      if (balanceAt(id, place) === 0n && (await deps.usedState(entry.group.address(place))) === false) return place;
      if (!stillOurs(account)) return null;
    }
    return addReceiveAddress(id);
  }
  /** Shows one more receive address, never further ahead than the other signers' K looks. */
  function addReceiveAddress(id) {
    const entry = wallet(id);
    if (!entry) return null;
    const first = firstUnused(entry, ownBranch(entry), RECEIVE_CHAIN);
    let next = Math.max(entry.lastReceive + 1, first); // the first one shown is #0
    if (next > first + MULTISIG_GAP - 1) next = first;
    update(id, () => ({ lastReceive: Math.max(entry.lastReceive, next) }));
    return { cosigner: ownBranch(entry), chain: RECEIVE_CHAIN, index: next };
  }

  // MARK: Sending

  /** Coins a spend may use: none a send has just spent, no mining reward too young, none carrying a token. */
  async function spendable(id) {
    if (!(await refresh(id, { deep: !historyReadAt.has(id) })) || !coins.has(id)) throw multisigError("unreadable");
    return coins.get(id).filter((coin) => coin.spendable);
  }
  /** The most coins one spend takes: KasSigner's own limit, and a request that fits 64 of K's codes (the most a
   *  unit reads) with every cosigner's signature in it. */
  const maxCoins = (group) => Math.min(KSPT_MAX_INPUTS_V6, Math.floor(7500 / (94 + 3 + 33 * group.total + 66 * group.total + 14)));
  const feeFor = (group, inputs, outputScripts, rate) => calculateFee(calculateMass(inputs, outputScripts, 0, group.total, group.signatureScriptLength), rate);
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
  /** The most one spend can send to `address`. */
  async function maxAmount(id, address, rate) {
    const entry = wallet(id);
    if (!entry) return 0n;
    const taken = ordered(await spendable(id), id).slice(0, maxCoins(entry.group));
    if (!taken.length) throw multisigError("noCoins");
    const total = sum(taken, (coin) => coin.amountSompi);
    const fee = feeFor(entry.group, taken.length, [deps.scriptFor(address)?.length ?? 35], rate);
    return total > fee ? total - fee : 0n;
  }
  /** A spend to `address`, its change to a fresh address of the wallet. Nothing is signed or sent. */
  async function build(id, { address, amount, rate }) {
    if (!wallet(id) || !(amount > 0n)) throw multisigError("unreadable");
    const script = deps.isAddress(address) ? deps.scriptFor(address) : null;
    if (!script) throw multisigError("badAddress");
    const list = ordered(await spendable(id), id);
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
      const amounts = taken.map((held) => held.amountSompi);
      const bare = feeFor(group, taken.length, [script.length], rate);
      const withChange = feeFor(group, taken.length, [script.length, 35], rate);
      if (total < amount || total - amount < bare) continue;
      const left = total - amount;
      // Change that can stand as an output of its own stays in the wallet; a remainder too small for one goes to
      // the fee, up to the amount other sends allow. In between, another coin is added.
      if (left > withChange && fitsStorageMass(amounts, [amount, left - withChange])) { change = left - withChange; chosen = true; break; }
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
    cosignerName, setPerson, peopleToShare, rememberOwnKey, isOwnKey, ownKeyIn,
    link, learnPeople, keysIn, gathered, findRequest, readRequest, fate, drop, checkReach,
    freshReceivePlace, maxAmount, build, replacesWaiting,
    spend: (id) => spends.find((entry) => entry.id === id) || null, spendsOf, readSpend: read, isGone: (id) => gone.has(id),
    keep, replace, deleteSpend, send, ksptFromText,
    watched, watchedReady: () => { watched(); return watchedTask || Promise.resolve(); },
  };
}
