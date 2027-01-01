// The payments of this account that went out and aren't in a block yet (K 5.6 SlowSends, owner 2026-12-17). Watched
// from here until they land: one that waits says so (a row in the bell, a notice), its fee can be raised with the same
// coins (Raise the Fee, ui/raise-fee.js), and one the network dropped after a day says that, its Kaspa still there.
// Saved per account, so a reload goes on watching. The math and the build are engine/slow-sends.js.

import {
  slowSendItem, slowSendShownId, slowSendSompi, slowSendFee, slowSendOutputsAtFee, slowSendAmountIsFixed, slowSendReplaces, slowSendQuote,
  slowSendFailure, SLOW_SENDS_KEPT,
} from "../engine/slow-sends.js";
import { noteSpentOutpoints, markUnknownOutcome, onSubmittedTransaction, releaseSpentOutpoints } from "../engine/transactions.js";
import { beatIntervalMs, delayToNextBeat } from "./foreground-beat.js";

const KEY_PREFIX = "kachat-slow-sends-v1-";
const lower = (value) => String(value || "").trim().toLowerCase();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `engine`: the wallet engine (slowSendSnapshot, slowSendLook, slowSendCoinsThere, raiseSlowSend, getFeeEstimate).
 * `hooks`: `tell(item, { rings })` (it's waiting: a row in the bell, a notice when `rings`), `through(item)` (it went
 * through after they were told), `dropped(item)` (the network dropped it, nothing was paid), `follow(item, old, new)`
 * (another try is the one that counts: whatever names the payment by its id moves to it), `raising(item, txid)` (a raised
 * fee's transaction, about to go out), `changed()` (the list changed).
 */
export function createSlowSends({ engine, storage = globalThis.localStorage, now = () => Date.now(), hooks = {}, wait = sleep } = {}) {
  let account = null;
  let waiting = [];
  let loop = null;
  let loopToken = 0;
  /** The ones a screen is showing right now: no notice for those. */
  const onScreen = new Set();
  /** When each was first found nowhere, and how many looks in a row since: one bad read is never "dropped". */
  const unknownSince = new Map();
  const call = (name, ...args) => { try { return hooks[name]?.(...args); } catch { return undefined; } };

  const key = (owner) => `${KEY_PREFIX}${lower(owner)}`;
  function load() {
    const current = engine?.address || null;
    if (current === account) return;
    loopToken += 1;
    loop = null;
    onScreen.clear();
    unknownSince.clear();
    account = current;
    waiting = [];
    if (!current) return;
    try {
      const saved = JSON.parse(storage?.getItem(key(current)) || "[]");
      waiting = Array.isArray(saved) ? saved.filter((item) => item && item.id && Array.isArray(item.txIds)) : [];
    } catch { waiting = []; }
  }
  function save() {
    if (!account) return;
    try {
      if (waiting.length) storage?.setItem(key(account), JSON.stringify(waiting));
      else storage?.removeItem(key(account));
    } catch { /* best-effort */ }
    call("changed");
  }
  const find = (txid) => waiting.find((item) => item.txIds.includes(lower(txid)) || item.id === lower(txid)) || null;
  function update(id, change) {
    const item = waiting.find((entry) => entry.id === id);
    if (!item) return;
    change(item);
    save();
  }

  // Something sent since spends what's left over from a waiting one: that would go with it, so its fee stays.
  onSubmittedTransaction?.((snapshot) => {
    if (!waiting.length) return;
    const parents = new Set((snapshot.inputs || []).map((input) => lower(input.txId)));
    let changed = false;
    for (const item of waiting) {
      if (item.isSpentOn || snapshot.id === item.id || item.txIds.includes(snapshot.id)) continue;
      if (item.txIds.some((id) => parents.has(id))) { item.isSpentOn = true; changed = true; }
    }
    if (changed) save();
  });

  /** Right after a send went out. `sources`: each address it may spend from with its spending index (null: the
   *  Chatting Address). Returns the item, or null when it isn't one this can rebuild (it then isn't watched). */
  function watch({ txid, owner, recipient, sources, chat = null, keepsAmount = false }) {
    load();
    const id = lower(txid);
    if (!id || owner !== account || find(id)) return find(id);
    const snapshot = engine?.slowSendSnapshot?.(id);
    const item = slowSendItem(snapshot, { owner, recipient, sources, chat, keepsAmount, now: now() });
    if (!item) return null;
    waiting.push(item);
    if (waiting.length > SLOW_SENDS_KEPT) waiting.splice(0, waiting.length - SLOW_SENDS_KEPT);
    save();
    start();
    return item;
  }
  /** What it pays can't change (a swap's deposit: the exchange was made for that amount). */
  function keepAmount(txid) {
    load();
    const item = find(txid);
    if (item) update(item.id, (entry) => { entry.keepsAmount = true; });
  }
  /** Its id went to somebody else (a website): a replacement's they would never hear of. */
  function forget(txid) {
    load();
    const before = waiting.length;
    waiting = waiting.filter((item) => !item.txIds.includes(lower(txid)));
    if (waiting.length !== before) save();
  }
  function pending(txid) { load(); return find(txid); }
  /** What a screen may read without loading. */
  function peek(txid) { return account && account === engine?.address ? find(txid) : null; }
  function list() { load(); return [...waiting]; }

  async function look(item) {
    try { return await engine.slowSendLook(item, { now: now() }); } catch { return "unknown"; }
  }

  /** The try that landed and what it paid, by the payment's id, while K runs: Sent says that one's (K 38e3570e). */
  const landedNow = new Map();
  const landedTry = (id) => landedNow.get(lower(id)) || null;
  const landedSompi = (txid) => [...landedNow.values()].find((one) => one.txid === lower(txid))?.sompi ?? null;
  function done(id, landed) {
    const item = waiting.find((entry) => entry.id === id);
    if (!item) return;
    landedNow.set(id, { txid: lower(landed), sompi: slowSendAmountOf(item, landed) });
    const shown = slowSendShownId(item);
    if (shown !== landed) call("follow", item, shown, landed);
    unknownSince.delete(id);
    waiting = waiting.filter((entry) => entry.id !== id);
    save();
    call("settled", item);
    if (item.isTold && !onScreen.has(id)) call("through", item);
    onScreen.delete(id);
  }

  /** Until it's in a block, `ms` at most: "waiting" only when a node still holds it at the end. Landed: `{ landed }`. */
  async function landing(txid, ms = 10_000) {
    const found = pending(txid);
    if (!found) return "unknown";
    onScreen.add(found.id);
    const end = now() + ms;
    let last = "unknown";
    while (now() < end) {
      const current = pending(txid);
      if (!current) break;
      last = await look(current);
      if (last?.landed) { done(current.id, last.landed); return last; }
      await wait(700);
    }
    // nothing is shown about it: it's watched from here
    if (last !== "waiting") onScreen.delete(found.id);
    return last;
  }
  /**
   * A Still Waiting screen's looks, after its first ten seconds (K audit 2026-12-21 B3): four five seconds apart (a payment
   * just landing turns to Sent soon), then one on the shared beat, only while the page shows. `{ landed }` once it's in a
   * block; null once `open()` is false (the screen went, or a newer look took over) or it's no longer waiting.
   */
  async function stillWaiting(txid, open, { hidden = () => typeof document !== "undefined" && document.hidden } = {}) {
    for (let quick = 4; ; quick -= 1) {
      await wait(quick > 0 ? 5_000 : delayToNextBeat(beatIntervalMs(), 4_000, now()));
      while (open() && hidden()) await wait(1_000);
      const current = open() ? pending(txid) : null;
      if (!current) return null;
      onScreen.add(current.id);
      const result = await look(current);
      if (result?.landed) { done(current.id, result.landed); return open() ? result : null; }
      if (!open()) return null;
    }
  }
  /** A screen about it is up: no notice over that. */
  function hold(id) { onScreen.add(id); }
  /** The screen that showed it is gone: it's watched here again, and a quiet row in the bell says it waits. */
  function leave(id) {
    if (!onScreen.delete(id)) return;
    const item = waiting.find((entry) => entry.id === id);
    if (item && !item.isTold) tell(item, false);
  }
  function tell(item, rings) {
    update(item.id, (entry) => { entry.isTold = true; });
    call("tell", item, { rings });
  }

  /** On opening the app and on each account: what was left waiting. */
  function run() { load(); start(); }
  function reset() { loopToken += 1; loop = null; account = null; waiting = []; onScreen.clear(); unknownSince.clear(); }

  function start() {
    if (loop || !waiting.length) return;
    const token = ++loopToken;
    loop = (async () => {
      for (let round = 0; token === loopToken; round += 1) {
        // quick at first, then now and then
        await wait(round < 6 ? 5_000 : 30_000);
        if (token !== loopToken) return;
        if (typeof document !== "undefined" && document.hidden && round >= 6) continue;
        await lookAll();
        if (!waiting.length) break;
      }
      if (token === loopToken) loop = null;
    })();
  }

  async function lookAll() {
    const owner = account;
    for (const item of [...waiting]) {
      if (onScreen.has(item.id)) continue;
      const result = await look(item);
      if (owner !== account || !owner) return;
      const kept = waiting.find((entry) => entry.id === item.id);
      if (!kept) continue;
      if (result?.landed) { done(item.id, result.landed); continue; }
      const age = now() - Number(item.startedAt || now());
      if (result === "waiting") {
        // its coins stay out of every pick for as long as it waits
        noteSpentOutpoints(item.coins.map((coin) => `${lower(coin.txId)}:${coin.index}`), now());
        unknownSince.delete(item.id);
      } else {
        const seen = unknownSince.get(item.id) || { since: now(), looks: 0 };
        unknownSince.set(item.id, { since: seen.since, looks: seen.looks + 1 });
        // longer than its coins stay held back, and over several looks: one node's bad answer isn't "dropped"
        if (age > 3_600_000 && now() - seen.since > 900_000 && seen.looks + 1 >= 4) { await dropped(item); continue; }
      }
      if (result !== "waiting" || kept.isTold || age <= 25_000 || onScreen.has(item.id)) continue;
      tell(kept, true);
    }
  }

  /** No node holds it any more: they drop one that waited a day. Its coins still there, nothing was paid, and that's said. */
  async function dropped(item) {
    const owner = account;
    const there = await engine.slowSendCoinsThere(item).catch(() => null);
    if (there == null || owner !== account) return;
    waiting = waiting.filter((entry) => entry.id !== item.id);
    unknownSince.delete(item.id);
    save();
    call("settled", item);
    if (!there) return;
    // sent again, it spends these same coins first, so both can't land: no longer held back, and marked to lead the
    // next pick (K audit 2026-12-17-2 H1: held, the next send picked the address's other coins)
    const keys = item.coins.map((coin) => `${lower(coin.txId)}:${coin.index}`);
    releaseSpentOutpoints(keys);
    markUnknownOutcome(keys, now());
    call("dropped", item);
  }

  /** The fees on offer to raise it (engine/slow-sends.js slowSendQuote), with the network's own estimate. */
  async function quote(item) {
    let estimate = null;
    try { estimate = await engine.getFeeEstimate(); } catch { estimate = null; }
    try { return slowSendQuote(engine.kaspa, item, estimate); } catch { return null; }
  }

  /**
   * The same payment, same coins, at `fee`. Returns its new id. `signer`: the spending addresses' words (`mnemonic`,
   * `passphrase`, `passphraseForm`) when any of its coins is on one.
   */
  async function raise(id, fee, signer = {}) {
    const before = pending(id);
    const owner = account;
    if (!before || !owner || owner !== before.owner) throw slowSendFailure("gone");
    const seen = await look(before);
    if (seen?.landed) { done(before.id, seen.landed); throw slowSendFailure("landed"); }
    // as it is now: something sent meanwhile may spend what's left over from it
    const item = pending(id);
    if (!item || owner !== account) throw slowSendFailure("gone");
    if (item.isSpentOn) throw slowSendFailure("dependedOn");
    const wanted = BigInt(fee);
    if (wanted <= slowSendFee(item)) throw slowSendFailure("tooLow");
    const outputs = slowSendOutputsAtFee(item, wanted);
    if (!outputs) throw slowSendFailure(slowSendAmountIsFixed(item) ? "amountFixed" : "notEnough");
    if (!slowSendReplaces(engine.kaspa, item, wanted)) throw slowSendFailure("tooLow");
    const old = slowSendShownId(item);
    const was = { outputs: item.outputs, follows: item.follows };
    /** This try is known from here, as the newest; the row stays on the one before until `follows` is let go. */
    const keep = (txid) => update(item.id, (entry) => {
      const at = entry.txIds.indexOf(txid);
      if (at >= 0) { entry.txIds.splice(at, 1); entry.amounts.splice(at, 1); }
      entry.txIds.push(txid);
      entry.amounts.push(String(outputs[0].sompi));
      entry.outputs = outputs;
      entry.follows = old;
    });
    let txid;
    try {
      // kept before it goes (K SlowSends.raise): the tab may close before the node answers, and whichever lands is known
      txid = await engine.raiseSlowSend({ item, outputs, owner, ...signer, onSigned: (signed) => { call("raising", item, lower(signed)); if (owner === account) keep(lower(signed)); } });
    } catch (error) {
      if (error?.answerLost && error.txid) {
        // nobody can say which try counts yet: it's known, and the row stays where it is until one lands
        if (owner === account) keep(lower(error.txid));
        return error.txid;
      }
      // refused: as it was, but its id stays known (it spends the same coins, so only one of them can ever land)
      if (owner === account) update(item.id, (entry) => { entry.outputs = was.outputs; entry.follows = was.follows ?? (entry.txIds.at(-1) === old ? null : old); });
      const again = await look(pending(id) || item);
      if (again?.landed) { done(item.id, again.landed); throw slowSendFailure("landed"); }
      const text = String(error?.message || error || "").toLowerCase();
      if (text.includes("in the mempool") || text.includes("fee")) throw slowSendFailure("tooLow");
      throw error;
    }
    if (owner !== account) return txid;
    keep(txid);
    update(item.id, (entry) => { entry.follows = null; });
    const now_ = pending(txid);
    if (now_) call("follow", now_, old, txid);
    return txid;
  }

  return { watch, keepAmount, forget, pending, peek, list, landing, stillWaiting, hold, leave, run, reset, quote, raise, look, landedTry, landedSompi };
}

/** The amount a try paid (less when the fee came out of it). */
export function slowSendAmountOf(item, txid) {
  const at = (item?.txIds || []).indexOf(lower(txid));
  if (at >= 0 && item.amounts?.[at] != null) { try { return BigInt(item.amounts[at]); } catch { /* below */ } }
  return slowSendSompi(item);
}
export { slowSendFee, slowSendSompi, slowSendShownId };
