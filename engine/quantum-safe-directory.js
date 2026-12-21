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

const PINS_KEY = "kachat-pq-key-pins-v1";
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
  /** `storage`: localStorage-like (the pins are public keys: nothing secret). `fetchRows(address)`: rows earliest first. */
  constructor({ storage = null, fetchRows = fetchKeyRecordRows, now = () => Date.now() } = {}) {
    this.storage = storage;
    this.fetchRows = fetchRows;
    this.now = now;
    this.pins = new Map();
    this.pinsLoaded = false;
    this.noneAt = new Map();
    this.inFlight = new Map();
  }
  loadPins() {
    if (this.pinsLoaded) return;
    this.pinsLoaded = true;
    let saved = null;
    try { saved = JSON.parse(this.storage?.getItem(PINS_KEY) || "null"); } catch { saved = null; }
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    for (const [address, hex] of Object.entries(saved)) { const record = parseKeyRecord(hex); if (record) this.pins.set(address, record); }
  }
  savePins() {
    // a saved value that isn't this shape is never written over (K's saved-lists rule)
    try {
      const existing = this.storage?.getItem(PINS_KEY);
      if (existing != null) { const parsed = JSON.parse(existing); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return; }
      this.storage?.setItem(PINS_KEY, JSON.stringify(Object.fromEntries([...this.pins].map(([a, r]) => [a, bytesToHex(encodeKeyRecord(r))]))));
    } catch { /* kept in memory */ }
  }
  pinned(address) { this.loadPins(); return this.pins.get(String(address || "").toLowerCase()) || null; }
  /** Someone's message came in: a "no key" answer is asked again then (they may have just updated). */
  forgetNone(address) { this.noneAt.delete(String(address || "").toLowerCase()); }
  /** `{ status: "key", record } | { status: "none" } | { status: "unknown" }` (couldn't be read: never taken as "no key"). */
  async lookup(address, { refresh = false } = {}) {
    const key = String(address || "").toLowerCase();
    this.loadPins();
    if (!key) return { status: "unknown" };
    if (!refresh && this.pins.has(key)) return { status: "key", record: this.pins.get(key) };
    if (!refresh && this.noneAt.has(key) && this.now() - this.noneAt.get(key) < RECHECK_NONE_MS) return { status: "none" };
    if (this.inFlight.has(key)) return this.inFlight.get(key);
    const task = this.read(key).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, task);
    return task;
  }
  async read(address) {
    let rows;
    try { rows = rowsInOrder(await this.fetchRows(address), address); } catch {
      const pin = this.pins.get(address);
      return pin ? { status: "key", record: pin } : { status: "unknown" };
    }
    const records = rows.map((row) => parseKeyRecord(String(row?.stashed_data || ""))).filter(Boolean);
    const chosen = chooseKeyRecord(records, this.pins.get(address) || null, address);
    if (!chosen) { this.noneAt.set(address, this.now()); return { status: "none" }; }
    if (!sameKeyRecord(this.pins.get(address), chosen)) { this.pins.set(address, chosen); this.savePins(); }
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
  load() { try { const list = JSON.parse(this.storage?.getItem(this.key) || "[]"); return Array.isArray(list) ? list : []; } catch { return []; } }
  save(list) { try { if (!list.length) this.storage?.removeItem(this.key); else this.storage?.setItem(this.key, JSON.stringify(list.slice(-200))); } catch { /* memory only */ } }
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
