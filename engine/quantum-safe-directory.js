// Others' published quantum-safe keys (K QuantumSafeKeyDirectory, QUANTUM_SAFE_CHATS.md sections 5.2 and 5.3), this
// account's own record going out once (K publishQuantumSafeKeyIfNeeded), and the setups this device sent followed until
// they're on chain (K QuantumSafeSetupWatch).
//
// A record is read from the indexer's self-stash list for the address (scope `pq_key`), or the chain's history when
// there's no indexer (testnet) or it's down. Only a record both of whose signatures check for that address counts. The
// first one found is pinned for good; a later one replaces it only as a key change signed by the pinned key's ML-DSA key.
import { getEndpoint } from "./endpoints.js";
import { fromIndexerOrChain, shouldSkipIndexer } from "./indexer-health.js";
import { chainHistory } from "./chain-history.js";
import { parseKeyRecord, chooseKeyRecord, encodeKeyRecord, sameKeyRecord, bytesToHex, kemPublicKey, KEY_RECORD_SCOPE } from "./quantum-safe.js";

/** Before 2026-12-21: one setting for every account (see followAccount). */
const OLD_PINS_KEY = "kachat-pq-key-pins-v1";
/** An account's pins, under its scope; at most MAX_PINS (about 10 KB each), the least recently used going first. */
export const PINS_KEY = "kachat-pq-key-pins-v2";
export const MAX_PINS = 100;
/** A "no key" answer is asked again after an hour (K 9ca47639: a day kept an open K from upgrading a group). */
export const RECHECK_NONE_MS = 3_600_000;
const scopeHex = Array.from(new TextEncoder().encode(KEY_RECORD_SCOPE), (b) => b.toString(16).padStart(2, "0")).join("");

/** Self-stash rows `{ tx_id, owner, block_time, stashed_data }` of `address`'s `pq_key` scope, earliest first. */
export async function fetchKeyRecordRows(address, { fetchImpl = fetch } = {}) {
  const base = String(getEndpoint("kasiaIndexer") || "").replace(/\/$/, "");
  const chain = () => chainHistory.selfStashRows({ owner: address, scope: KEY_RECORD_SCOPE, since: 0 });
  // a network with no indexer (testnet) reads key records from the chain (K c1ce6667)
  if (!/^https?:\/\//i.test(base)) return chain();
  return fromIndexerOrChain(base, async () => {
    const rows = [];
    let blockTime = 0;
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({ owner: address, scope: scopeHex, limit: "50", block_time: String(blockTime) });
      const response = await fetchImpl(`${base}/self-stash/by-owner?${query}`, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!response.ok) throw new Error(`Key record read failed (${response.status}).`);
      const list = await response.json();
      if (!Array.isArray(list)) throw new Error("The indexer returned an unexpected key record response.");
      let newest = blockTime;
      for (const row of list) { rows.push(row); newest = Math.max(newest, Number(row?.block_time || 0)); }
      if (list.length < 50 || newest <= blockTime) break;
      blockTime = newest;
    }
    return rows;
  }, chain);
}

function rowsInOrder(rows, address) {
  const me = String(address).toLowerCase();
  return (rows || []).filter((row) => String(row?.owner || me).toLowerCase() === me)
    .sort((a, b) => (Number(a.block_time || Infinity) - Number(b.block_time || Infinity)) || String(a.tx_id).localeCompare(String(b.tx_id)));
}

export class QuantumSafeDirectory {
  /** `storage`: localStorage-like (the pins are public keys: nothing secret). `fetchRows(address)`: rows earliest first.
   *  `account()`: the signed-in account, whose pins are read and saved (`scopedKey(PINS_KEY, account)`). */
  constructor({ storage = null, fetchRows = fetchKeyRecordRows, now = () => Date.now(), account = () => "", scopedKey = (base, address) => `${base}:${address}`, maxPins = MAX_PINS } = {}) {
    this.storage = storage;
    this.fetchRows = fetchRows;
    this.now = now;
    this.account = account;
    this.scopedKey = scopedKey;
    this.maxPins = maxPins;
    // the account `pins` are for; oldest used first, so the least recently used go past `maxPins`
    this.pinsAccount = null;
    this.pins = new Map();
    this.noneAt = new Map();
    this.inFlight = new Map();
  }
  /** The pins follow the signed-in account. Before 2026-12-21 every account's were in one setting, never capped or removed
   *  (K audit 2026-12-21 M10): the first account to read pins takes it, and it goes. A pin that goes is found again on
   *  chain, the same first record. */
  followAccount() {
    const account = String(this.account?.() || "").toLowerCase();
    if (account === this.pinsAccount) return account;
    this.pinsAccount = account;
    this.pins = new Map();
    if (!account) return account;
    const readMap = (key) => {
      try { const saved = JSON.parse(this.storage?.getItem(key) || "null"); return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : null; } catch { return null; }
    };
    let saved = readMap(this.scopedKey(PINS_KEY, account));
    const old = saved || this.storage?.getItem(OLD_PINS_KEY) == null ? null : readMap(OLD_PINS_KEY);
    if (old) saved = old;
    for (const [address, hex] of Object.entries(saved || {})) { const record = parseKeyRecord(hex); if (record) this.pins.set(String(address).toLowerCase(), record); }
    if (old) { this.savePins(); try { this.storage?.removeItem(OLD_PINS_KEY); } catch { /* read again next time */ } }
    return account;
  }
  savePins() {
    const account = this.pinsAccount;
    if (!account) return;
    while (this.pins.size > this.maxPins) this.pins.delete(this.pins.keys().next().value);
    const key = this.scopedKey(PINS_KEY, account);
    // a saved value that isn't this shape is never written over (K's saved-lists rule)
    try {
      const existing = this.storage?.getItem(key);
      if (existing != null) { const parsed = JSON.parse(existing); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return; }
      this.storage?.setItem(key, JSON.stringify(Object.fromEntries([...this.pins].map(([a, r]) => [a, bytesToHex(encodeKeyRecord(r))]))));
    } catch { /* kept in memory */ }
  }
  /** The pin for `address` (lowercase), marked used: saved in that order with the next new pin. */
  pinFor(address) {
    const record = this.pins.get(address);
    if (record) { this.pins.delete(address); this.pins.set(address, record); }
    return record || null;
  }
  pinned(address) { this.followAccount(); return this.pinFor(String(address || "").toLowerCase()); }
  /** Delete Account: everyone it looked up goes with it, and the old shared setting if no account took it. */
  forget(address) {
    const account = String(address || "").toLowerCase();
    if (!account) return;
    try { this.storage?.removeItem(this.scopedKey(PINS_KEY, account)); this.storage?.removeItem(OLD_PINS_KEY); } catch { /* not stored */ }
    if (this.pinsAccount === account) { this.pinsAccount = null; this.pins = new Map(); }
  }
  /** Someone's message came in: a "no key" answer is asked again then (they may have just updated). */
  forgetNone(address) { this.noneAt.delete(String(address || "").toLowerCase()); }
  /** `{ status: "key", record } | { status: "none" } | { status: "unknown" }` (couldn't be read: never taken as "no key"). */
  async lookup(address, { refresh = false } = {}) {
    const key = String(address || "").toLowerCase();
    const owner = this.followAccount();
    if (!key) return { status: "unknown" };
    if (!refresh && this.pins.has(key)) return { status: "key", record: this.pinFor(key) };
    if (!refresh && this.noneAt.has(key) && this.now() - this.noneAt.get(key) < RECHECK_NONE_MS) return { status: "none" };
    const flight = `${owner}|${key}`;
    if (this.inFlight.has(flight)) return this.inFlight.get(flight);
    const task = this.read(key, owner).finally(() => this.inFlight.delete(flight));
    this.inFlight.set(flight, task);
    return task;
  }
  async read(address, owner = this.followAccount()) {
    let rows;
    try { rows = rowsInOrder(await this.fetchRows(address), address); } catch {
      if (this.followAccount() !== owner) return { status: "unknown" };
      const pin = this.pins.get(address);
      return pin ? { status: "key", record: pin } : { status: "unknown" };
    }
    // pinned in the account that asked, never the one signed in since
    if (this.followAccount() !== owner) return { status: "unknown" };
    const records = rows.map((row) => parseKeyRecord(String(row?.stashed_data || ""))).filter(Boolean);
    const chosen = chooseKeyRecord(records, this.pins.get(address) || null, address);
    if (!chosen) { this.noneAt.set(address, this.now()); return { status: "none" }; }
    if (!sameKeyRecord(this.pins.get(address), chosen)) { this.pins.delete(address); this.pins.set(address, chosen); this.savePins(); }
    return { status: "key", record: chosen };
  }
}

/** Whether a record on chain is the one these words make (ours, from another device or before a restore). */
export const recordIsOurs = (record, keys) => {
  try { const pk = kemPublicKey(keys.kemSeed(record.kid)); return pk.length === record.kemPublicKey.length && pk.every((b, i) => b === record.kemPublicKey[i]); } catch { return false; }
};

/** Setups this device sent, followed until their transaction is on chain (K QuantumSafeSetupWatch, audit 2026-12-19). A
 *  miss is proof it didn't land: the REST API and the node don't know it AND a node still lists a coin it spent as
 *  unspent. Three misses, at least half an hour after it went, and its chat key goes. Anything unreadable says nothing. */
export class QuantumSafeSetupWatch {
  constructor({ storage = null, account, now = () => Date.now() } = {}) {
    this.storage = storage;
    this.key = `kachat-pq-setups-sent-v1:${String(account || "").toLowerCase()}`;
    this.now = now;
    this.checking = false;
  }
  /** The list, or null when what's saved isn't one: never saved over then (K audit 2026-12-21: a failed read became [] and
   *  was written over the list). */
  read() {
    const raw = this.storage?.getItem(this.key);
    if (raw == null || raw === "") return [];
    try { const list = JSON.parse(raw); return Array.isArray(list) ? list : null; } catch { return null; }
  }
  load() { return this.read() || []; }
  save(list) {
    if (this.read() === null) return;
    try { if (!list.length) this.storage?.removeItem(this.key); else this.storage?.setItem(this.key, JSON.stringify(list.slice(-200))); } catch { /* memory only */ }
  }
  sent({ convId, txid, inputs = [] }) {
    const id = String(txid || "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id)) return;
    const list = this.load().filter((item) => item.txid !== id);
    list.push({ convId: bytesToHex(convId), txid: id, at: this.now(), misses: 0, inputs: inputs.map((o) => String(o).toLowerCase()) });
    this.save(list);
  }
  /** `ask`: { landed(txid) -> true|false|null, unspentOutpoints() -> Set|null }. `drop(convIdHex)` takes a key away. */
  async check({ landed, unspentOutpoints, drop }) {
    if (this.checking) return;
    const list = this.load();
    if (!list.length) return;
    this.checking = true;
    try {
      const kept = [];
      let unspent;
      for (const item of list) {
        if (this.now() - item.at < 600_000) { kept.push(item); continue; }
        let onChain = null;
        try { onChain = await landed(item.txid); } catch { onChain = null; }
        if (onChain === true) continue;
        if (onChain == null) { kept.push(item); continue; }
        // nothing to prove a miss with: followed a week, then let go, its key kept (K audit 2026-12-20)
        if (!item.inputs?.length) { if (this.now() - item.at < 7 * 86_400_000) kept.push(item); continue; }
        if (unspent === undefined) { try { unspent = await unspentOutpoints(); } catch { unspent = null; } }
        if (!unspent || !item.inputs.some((o) => unspent.has(o))) { kept.push(item); continue; }
        item.misses = Number(item.misses || 0) + 1;
        if (item.misses >= 3 && this.now() - item.at >= 1_800_000) { drop(item.convId, item.txid); continue; }
        kept.push(item);
      }
      // read again: a setup sent while this looked stays followed (K audit 2026-12-20)
      const looked = new Set(list.map((item) => item.txid));
      this.save([...kept, ...this.load().filter((item) => !looked.has(item.txid))]);
    } finally { this.checking = false; }
  }
}
