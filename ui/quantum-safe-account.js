// The signed-in account's quantum-safe chats (K 4e2f96c6 QuantumSafeAccount, ChatService+QuantumSafe, 9ca47639): its keys
// from its words, worked out once per account and kept in this page's memory only; its chat keys, saved sealed with a key
// from its words (so nothing at rest opens them without the words); which txids were quantum-safe (the ledger); others'
// pinned key records; its own record going out once, silently; the setup a text may carry.
//
// deps:
//   storage            localStorage-like
//   scopedKey(base, account)
//   account()          the active chatting address, or ""
//   seed()             the active account's 64-byte BIP39 seed (Uint8Array), or null: no words here, locked, key-only,
//                      wallet-only. The caller's copy is wiped after use.
//   log(line)
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  quantumSafeKeys, QuantumSafeChatKeyStore, QuantumSafeLedger, QuantumSafeSetupOffer, sealSelf, openSelf, makeKeyRecord,
  keyRecordPayload, bytesToHex, hexToBytes, xOnlyKeyOfAddress,
} from "../engine/quantum-safe.js";
import { QuantumSafeDirectory, QuantumSafeSetupWatch, recordIsOurs } from "../engine/quantum-safe-directory.js";

export const QS_CHAT_KEYS_KEY = "kachat-pq-chat-keys-v1";
/** A list of them that couldn't be read, kept beside the account's own. */
const QS_CHAT_KEYS_ASIDE_KEY = "kachat-pq-chat-keys-unreadable-v1";
export const QS_LEDGER_KEY = "kachat-pq-ledger-v1";
export const QS_PUBLISHED_KEY = "kachat-pq-key-published-v1";
/** "1" once this account's history has been read again from QS_BEGAN_MS by a build that can open quantum-safe messages. */
export const QS_CAUGHT_UP_KEY = "kachat-pq-caught-up-v1";
/** { "<peer>": { at, noted } }: a chat's earliest message read before its chat key, and when that was first noted here (a
 *  bare number before 2026-12-21: its message's time). */
export const QS_WAITING_KEY = "kachat-pq-waiting-v1";
/** Anyone can write a message that names a key nobody has: no more than this are remembered, the oldest going first, and
 *  none longer than WAITING_LIFE_MS (K audit 2026-12-21). */
export const QS_WAITING_MAX = 500;
export const QS_WAITING_LIFE_MS = 14 * 86_400_000;
/** "1" once this account's places were moved back to QS_BEGAN_MS and saved: a later launch doesn't move them back again,
 *  so what it read since isn't read again (K audit 2026-12-21 B5). Goes with the caught-up mark. */
export const QS_REWOUND_KEY = "kachat-pq-catch-up-rewound-v1";
/** A day before the first quantum-safe message could be sent (K ce9eb8a4, 2026-12-19). */
export const QS_BEGAN_MS = Date.UTC(2026, 11, 18);
/** What the record's coins should hold: its fee (about 0.014 KAS at the least) with room for change worth keeping (K
 *  quantumSafeKeyRecordBudget). */
export const KEY_RECORD_BUDGET_SOMPI = 10_000_000n;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** How long a key record that didn't go out waits before it's tried again (K QuantumSafeKeyPublishing.rest). */
const PUBLISH_REST_MS = 10 * 60_000;
export function createQuantumSafeAccounts({ storage, scopedKey, account, seed, log = () => {} }) {
  let cached = null; // { account, session }
  const directory = new QuantumSafeDirectory({ storage, account, scopedKey });
  let publishing = false;
  const learnedListeners = new Set();
  const ledgerListeners = new Set();

  function build(address) {
    const words = seed();
    if (!words) return null;
    let keys;
    try { keys = quantumSafeKeys(words, address); } catch { return null; } finally { try { words.fill(0); } catch { /* a copy */ } }
    const storeKey = hkdf(sha256, keys.selfKey, enc.encode("kachat-pq-chat-key-store-v1"), new Uint8Array(0), 32);
    const keysKey = scopedKey(QS_CHAT_KEYS_KEY, address);
    // None saved here, yet this account's chats count as read for their keys: read again, once. The empty list saved says so
    // (K 2027-01-01; a chat longer than one read had been marked read before its end).
    if (storage.getItem(keysKey) == null && storage.getItem(scopedKey(QS_CAUGHT_UP_KEY, address)) === "1") {
      try {
        storage.setItem(keysKey, bytesToHex(sealSelf(enc.encode("[]"), storeKey)));
        for (const base of [QS_CAUGHT_UP_KEY, QS_REWOUND_KEY]) storage.removeItem(scopedKey(base, address));
      } catch { /* storage full: tried again the next time */ }
    }
    const store = new QuantumSafeChatKeyStore({
      account: address,
      storage: {
        read: () => {
          const raw = storage.getItem(keysKey);
          if (raw == null) return null;
          // sealed with the key from the words; one that doesn't open is damaged, and set aside as it is
          try { return dec.decode(openSelf(hexToBytes(raw), storeKey)); } catch { return ""; }
        },
        write: (text) => storage.setItem(keysKey, bytesToHex(sealSelf(enc.encode(text), storeKey))),
        setAside: () => {
          storage.setItem(scopedKey(QS_CHAT_KEYS_ASIDE_KEY, address), storage.getItem(keysKey) || "");
          for (const base of [QS_CAUGHT_UP_KEY, QS_REWOUND_KEY]) storage.removeItem(scopedKey(base, address));
          log("Quantum-safe: the saved chat keys aren't a list: set aside, reading the chats again for theirs.");
          return true;
        },
      },
    });
    store.onLearned((info) => { for (const listener of learnedListeners) { try { listener(info); } catch { /* its own */ } } });
    const ledgerKey = scopedKey(QS_LEDGER_KEY, address);
    const ledger = new QuantumSafeLedger({ storage: { read: () => storage.getItem(ledgerKey), write: (text) => storage.setItem(ledgerKey, text) } });
    ledger.onChange((txid) => { for (const listener of ledgerListeners) { try { listener(txid); } catch { /* its own */ } } });
    const watch = new QuantumSafeSetupWatch({ storage, account: address });
    return { account: keys.account, keys, store, ledger, watch, directory, cannotReadNow: false };
  }

  /** The active account's session, or null (no words here: only today's encryption is read and sent). */
  function session() {
    const address = String(account() || "").toLowerCase();
    if (!address || !xOnlyKeyOfAddress(address)) return null;
    if (cached?.account === address) return cached.session;
    const made = build(address);
    // only a working one is kept: the words can come later (an unlock)
    if (made) cached = { account: address, session: made };
    return made;
  }

  /** Log Out, a switch, a lock: the keys leave memory. */
  function reset() { cached = null; }

  const publishedKey = (address) => scopedKey(QS_PUBLISHED_KEY, address);
  const isPublished = (address = account()) => storage.getItem(publishedKey(address)) === "1";

  /** Puts this account's key record on chain, once, silently (owner, 2026-12-18): never when one is already there (another
   *  device, a restore), never on a read that failed. `send(payloadBytes)` -> { txid } pays from the chatting address.
   *  `hasFunds()`: whether the chatting address has a confirmed coin. Retried on the next sweep until it goes. */
  const publishNotBefore = new Map();
  async function publishIfNeeded({ send, hasFunds, privateKeyHex }) {
    const s = session();
    if (!s || publishing || isPublished(s.account) || Date.now() < (publishNotBefore.get(s.account) || 0)) return null;
    publishing = true;
    try {
      const found = await directory.lookup(s.account, { refresh: true });
      if (found.status === "unknown") return null;
      if (found.status === "key") {
        if (recordIsOurs(found.record, s.keys)) storage.setItem(publishedKey(s.account), "1");
        else log("Quantum-safe: the key record on chain isn't this account's words: not publishing.");
        return null;
      }
      if (!(await hasFunds())) return null;
      const key = hexToBytes(privateKeyHex());
      if (!key || String(account() || "").toLowerCase() !== s.account) return null;
      const record = makeKeyRecord(s.keys, { kid: 0, createdMs: Date.now(), chattingPrivateKey: key });
      const { txid } = await send(keyRecordPayload(record));
      if (String(account() || "").toLowerCase() !== s.account) return null;
      // the "no key" this publish's own read left behind goes (K 9ca47639)
      directory.forgetNone(s.account);
      storage.setItem(publishedKey(s.account), "1");
      log(`Quantum-safe: key record published (${String(txid || "").slice(0, 12)}…).`);
      return txid;
    } catch (error) {
      log(`Quantum-safe: key record not published yet: ${error?.message || error}`);
      return null;
    } finally {
      publishing = false;
      // not done (nothing to pay with, a read that failed): rests a while, or every sync read the directory and the coins again for
      // an account with no Kaspa (K audit 2026-12-20)
      if (isPublished(s.account)) publishNotBefore.delete(s.account); else publishNotBefore.set(s.account, Date.now() + PUBLISH_REST_MS);
    }
  }

  /** The setup a text to `peer` carries (K quantumSafeSetupOffer): when the chat has no key yet and `peer`'s key is pinned
   *  here. Never waits on a read: an unpinned key is looked up for the next text. */
  function setupOffer(peer) {
    const s = session();
    const to = String(peer || "").toLowerCase();
    if (!s || !to || to === s.account || s.store.keysWith(to).length) return null;
    const record = directory.pinned(to);
    if (!record) { prefetch(to); return null; }
    return new QuantumSafeSetupOffer({ account: s.account, peer: to, record, selfKey: s.keys.selfKey });
  }
  function prefetch(peer) {
    const s = session();
    const to = String(peer || "").toLowerCase();
    if (!s || !to || to === s.account || s.store.keysWith(to).length || directory.pinned(to)) return;
    directory.lookup(to).catch(() => {});
  }

  /** A text that carried `offer`'s setup went out as `txid`: only that setup's key is kept, and followed until it lands. */
  function keepSetup(offer, sealedHexOrPayload, txid, inputs = []) {
    const s = session();
    if (!s || !offer || offer.account !== s.account) return null;
    const bytes = hexToBytes(sealedHexOrPayload);
    const chatKey = offer.chatKeyIn(bytes || sealedHexOrPayload);
    if (!chatKey) return null;
    s.store.add(chatKey);
    if (txid) { s.ledger.note(txid); s.watch.sent({ convId: chatKey.convId, txid, inputs }); }
    return chatKey;
  }

  /** Whether the chat with `peer` is quantum-safe (it has a key). */
  const isQuantumSafeWith = (peer) => Boolean(session()?.store.keysWith(peer).length);

  // --- What was read without being able to open it. A build before 5.6, or this account without its words here, took a
  // quantum-safe message for one that isn't ours: dropped, and the sync cursors moved past it for good. ---

  /** Whether this account's history has to be read again from QS_BEGAN_MS: once per account, by a build and a session that
   *  can open it. Without its words the account reads blind, so the mark goes and it's read again once they're here. */
  function needsCatchUp() {
    const address = String(account() || "").toLowerCase();
    if (!address) return false;
    const key = scopedKey(QS_CAUGHT_UP_KEY, address);
    const done = storage.getItem(key) === "1";
    if (session()) return !done;
    if (done) storage.removeItem(key);
    // read blind: its places move past them again, so they're moved back again once the words are here
    storage.removeItem(scopedKey(QS_REWOUND_KEY, address));
    return false;
  }
  function noteCaughtUp(address = account()) {
    const clean = String(address || "").toLowerCase();
    storage.setItem(scopedKey(QS_CAUGHT_UP_KEY, clean), "1");
    storage.removeItem(scopedKey(QS_REWOUND_KEY, clean));
  }
  const catchUpRewound = (address = account()) => storage.getItem(scopedKey(QS_REWOUND_KEY, String(address || "").toLowerCase())) === "1";
  function noteCatchUpRewound(address = account()) { storage.setItem(scopedKey(QS_REWOUND_KEY, String(address || "").toLowerCase()), "1"); }

  /** { peer: { at, noted } }, the expired gone; null when what's saved isn't a map (never saved over then: K's saved-lists
   *  rule). */
  function waitingMap(address) {
    const raw = storage.getItem(scopedKey(QS_WAITING_KEY, address));
    if (raw == null || raw === "") return {};
    let map;
    try { map = JSON.parse(raw); } catch { return null; }
    if (!map || typeof map !== "object" || Array.isArray(map)) return null;
    const now = Date.now(), out = {};
    for (const [peer, value] of Object.entries(map)) {
      // a build before 2026-12-21 kept the message's time only: noted now
      const entry = Number.isFinite(value) ? { at: value, noted: now } : value;
      if (!Number.isFinite(entry?.at) || !Number.isFinite(entry?.noted) || now - entry.noted >= QS_WAITING_LIFE_MS) continue;
      out[peer] = { at: entry.at, noted: entry.noted };
    }
    return out;
  }
  function saveWaiting(address, map) {
    const key = scopedKey(QS_WAITING_KEY, address);
    try { if (Object.keys(map).length) storage.setItem(key, JSON.stringify(map)); else storage.removeItem(key); } catch { /* the next read notes it again */ }
  }
  /** A message from `at` (ms) in the chat with `peer` waits for its chat key: the earliest is kept, a reload too. A full list
   *  lets its oldest noted go (K audit 2026-12-21: a full list refused every new one, for good). */
  function noteWaiting(peer, at) {
    const address = String(account() || "").toLowerCase(), to = String(peer || "").toLowerCase(), time = Number(at);
    if (!address || !to || at == null || !Number.isFinite(time)) return;
    const map = waitingMap(address);
    if (!map) return;
    if (map[to] && map[to].at <= time) return;
    map[to] = { at: time, noted: map[to]?.noted ?? Date.now() };
    const peers = Object.keys(map);
    if (peers.length > QS_WAITING_MAX) {
      for (const old of peers.sort((a, b) => map[a].noted - map[b].noted).slice(0, peers.length - QS_WAITING_MAX)) delete map[old];
    }
    saveWaiting(address, map);
  }
  /** From when the chat with `peer` waits, or null. */
  function waitingSince(peer) {
    const at = waitingMap(String(account() || "").toLowerCase())?.[String(peer || "").toLowerCase()]?.at;
    return Number.isFinite(at) ? at : null;
  }
  function clearWaiting(peer) {
    const address = String(account() || "").toLowerCase(), map = waitingMap(address), to = String(peer || "").toLowerCase();
    if (!map || !(to in map)) return;
    delete map[to];
    saveWaiting(address, map);
  }

  /** Settings > Account > Quantum-Safe Chats. */
  function status() {
    const s = session();
    if (!s) return { available: false };
    return { available: true, published: isPublished(s.account), chats: s.store.peers().size };
  }

  /** Delete Account: this account's chat keys, ledger, flags, followed setups and others' keys it pinned go. */
  function forget(address) {
    for (const base of [QS_CHAT_KEYS_KEY, QS_CHAT_KEYS_ASIDE_KEY, QS_LEDGER_KEY, QS_PUBLISHED_KEY, QS_CAUGHT_UP_KEY, QS_WAITING_KEY, QS_REWOUND_KEY]) storage.removeItem(scopedKey(base, address));
    storage.removeItem(`kachat-pq-setups-sent-v1:${String(address || "").toLowerCase()}`);
    directory.forget(address);
    if (cached?.account === String(address || "").toLowerCase()) cached = null;
  }

  return {
    session, reset, directory, publishIfNeeded, setupOffer, prefetch, keepSetup, isQuantumSafeWith, isPublished, status, forget,
    needsCatchUp, noteCaughtUp, catchUpRewound, noteCatchUpRewound, noteWaiting, waitingSince, clearWaiting,
    onLearned: (listener) => { learnedListeners.add(listener); return () => learnedListeners.delete(listener); },
    onLedgerChange: (listener) => { ledgerListeners.add(listener); return () => ledgerListeners.delete(listener); },
  };
}
