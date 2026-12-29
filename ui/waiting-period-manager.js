// This account's waiting periods (Wallet, Covenants; K 7d1617b9 WaitingPeriodManager): what each holds, and the sends on
// hold. Each is a chain of addresses, one for every spend, and its Kaspa moves along it (engine/waiting-period.js).
// Everything comes back from the words: the addresses are worked out from them, and a send's own transaction says who
// it's for. K lets a send through once its wait is over, when it's open; nothing else has a part in it.
import { WaitingRule, WAIT_CHOICES, WAIT_CHAIN_LENGTH, WAIT_MINIMUM_SOMPI, WAIT_SPECK_SOMPI, MAX_FEE_SOMPI, holdRecipientOf } from "../engine/waiting-period.js";
import { checkFeeAgainstReview, SEND_OUTCOME_UNKNOWN } from "../engine/transactions.js";

const DATA_KEY = "kachat-waiting-periods-v1", LOOKED_KEY = "kachat-waiting-looked-v1";
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const SIGNED_OUT = "Sign in again to do this.";
const lower = (value) => String(value || "").toLowerCase();
const big = (value) => (/^\d+$/.test(String(value ?? "")) ? BigInt(value) : 0n);
const coinName = (coin) => `${lower(coin.transactionId)}:${coin.index}`;
const sumOf = (coins) => coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
const groupBy = (items, key) => items.reduce((map, item) => map.set(key(item), [...(map.get(key(item)) || []), item]), new Map());
/** `rules`: every address Kaspa was ever put on, for histories (K 77cb89a5 OwnCovenants). */
const empty = () => ({ waits: [], holds: [], rules: [], seen: {}, current: {}, lookUp: {} });

/** A send, from the moment it's put on hold, and for good after that. `txId`: the transaction that put it there; the
 *  Kaspa is its first output. `index`: the rule it was started from. `address`: where it waits. `score`: when the network
 *  counts its wait from, once it's in a block. `isUnsure`: the network gave no answer. `pending`: cancelled or let through
 *  from here, until the chain says which one it was. `spent`: the rule's coins it used, given back if it never lands. */
function holdFrom(raw) {
  if (typeof raw?.txId !== "string" || typeof raw.address !== "string" || typeof raw.to !== "string" || !WAIT_CHOICES.includes(raw.wait)) return null;
  const end = (value) => (value === "sent" || value === "cancelled" ? value : null);
  return {
    txId: raw.txId, wait: raw.wait, index: Number(raw.index) || 0, address: raw.address, to: raw.to, name: typeof raw.name === "string" ? raw.name : null, sompi: big(raw.sompi),
    startedAt: Number(raw.startedAt) || 0, score: raw.score == null ? null : big(raw.score), end: end(raw.end), endTxId: raw.endTxId || null, endedAt: Number(raw.endedAt) || null,
    isUnsure: raw.isUnsure === true, pending: end(raw.pending), pendingAt: Number(raw.pendingAt) || null, spent: Array.isArray(raw.spent) ? raw.spent : null,
  };
}
/** What became of it, as far as is known. */
export const holdOutcome = (hold) => hold.end || hold.pending;
/** By the clock: what's shown. The network's own count decides. */
export const holdLeavesAt = (hold) => hold.startedAt + hold.wait * 1000;

/**
 * `deps`: account(); root(): the covenant root from the words, or null; scopedKey(key); readCoins(addresses):
 * `[{ transactionId, index, amountSompi, address, blockDaaScore, hasCovenant, spendable }]`; history(address, most):
 * `{ transactions, complete }`; lastActivity(addresses): a Map of the ones ever used, or null; score(): the network's DAA
 * score; submit(spend, label); makeChain({ root, wait }); markOwn(txId); tellSent(hold); warn(hold): a send nobody started
 * here; onActivity(); isNew(); log(text).
 */
export function createWaitingPeriodManager(deps, { storage = globalThis.localStorage, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let account = null, data = empty();
  /** What each wait holds, on hold left out; missing until read. */
  let balances = new Map(), busy = new Set();
  let chains = new Map(), chainTasks = new Map();
  /** Coins spent from here: one gone any other way was spent by someone else with the words. */
  let spentHere = new Set(), movedAt = new Map(), followedAt = new Map(), running = null;
  const listeners = new Set();
  const changed = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* a screen already gone */ } } };
  const readKey = (base) => { try { return JSON.parse(storage.getItem(deps.scopedKey(base)) || "null"); } catch { return null; } };
  const writeKey = (base, value) => { if (account && deps.account() === account) try { storage.setItem(deps.scopedKey(base), JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v))); return true; } catch (error) { deps.log?.(`Covenants couldn't be saved: ${error?.message || error}`); } return false; };
  function readData() {
    const raw = readKey(DATA_KEY) || {}, object = (value) => (value && typeof value === "object" ? value : {});
    data = { waits: (Array.isArray(raw.waits) ? raw.waits : []).filter((wait) => WAIT_CHOICES.includes(wait)).sort((a, b) => a - b), holds: (Array.isArray(raw.holds) ? raw.holds : []).map(holdFrom).filter(Boolean), rules: (Array.isArray(raw.rules) ? raw.rules : []).filter((address) => typeof address === "string"), seen: object(raw.seen), current: object(raw.current), lookUp: object(raw.lookUp) };
  }
  /** Another account is open, or none: nothing of the last one stays to be written back. */
  function load() {
    const current = deps.account() || null;
    if (current === account) return account;
    account = current;
    balances = new Map(); busy = new Set(); chains = new Map(); chainTasks = new Map(); spentHere = new Set(); movedAt = new Map(); followedAt = new Map();
    data = empty();
    if (account) readData();
    for (const hold of data.holds) if (!hold.end) for (const name of hold.spent || []) spentHere.add(name);
    changed();
    return account;
  }
  /** Every change starts from what's saved: another tab may have started a send since. False when it couldn't be saved. */
  function change(edit) {
    if (!account || deps.account() !== account) return false;
    readData();
    edit(data);
    const saved = writeKey(DATA_KEY, data);
    changed();
    return saved;
  }
  const update = (txId, fields) => change(({ holds }) => { const hold = holds.find((entry) => entry.txId === txId); if (hold) Object.assign(hold, typeof fields === "function" ? fields(hold) : fields); });
  const still = (owner) => owner === account && deps.account() === owner;

  // MARK: The rules

  /** One wait's rules; empty without the words. */
  async function chain(wait) {
    const owner = load();
    if (chains.has(wait)) return chains.get(wait);
    const root = owner && WAIT_CHOICES.includes(wait) ? deps.root() : null;
    if (!root) return [];
    if (!chainTasks.has(wait)) chainTasks.set(wait, deps.makeChain({ root, wait }));
    const made = await chainTasks.get(wait).catch(() => []);
    if (!still(owner)) return [];
    chainTasks.delete(wait);
    if (!chains.has(wait) && made.length) chains.set(wait, made.map((rule) => new WaitingRule(rule)));
    return chains.get(wait) || [];
  }
  /** The first rule of a wait whose key hasn't been shown: where Kaspa is added. */
  const currentIndex = (wait) => Math.min(Number(data.current[wait]) || 0, WAIT_CHAIN_LENGTH - 1);
  function advance(wait, index) { if (index > currentIndex(wait)) change((saved) => { saved.current[wait] = Math.max(index, Number(saved.current[wait]) || 0); }); }

  /** Where Kaspa goes under the rule now: an address whose key nobody has seen. How far along it is has to be known first:
   *  the words may just have been typed in, or another device may use it too. No address is better than a used one. */
  async function depositAddress(wait) {
    const owner = load();
    if (!owner) throw new Error(SIGNED_OUT);
    for (let i = 0; i < 60 && running?.owner === owner; i += 1) await sleep(250);
    followedAt.delete(wait);
    await run();
    const rules = await chain(wait);
    if (!still(owner) || !rules.length) throw new Error(SIGNED_OUT);
    if (!data.waits.includes(wait) && !(await discover(wait, false))) throw new Error("Couldn't reach the network. Try again in a moment.");
    if (!still(owner)) throw new Error(SIGNED_OUT);
    const { address } = rules[currentIndex(wait)];
    // known before anything goes there: its send is never just "Sent"
    keepRules([address]);
    return address;
  }
  const keepRules = (addresses) => { if (addresses.some((address) => !data.rules.includes(address))) change((saved) => { saved.rules = [...new Set([...saved.rules, ...addresses])]; }); };
  function add(wait) { load(); if (WAIT_CHOICES.includes(wait)) change((saved) => { if (!saved.waits.includes(wait)) saved.waits = [...saved.waits, wait].sort((a, b) => a - b); }); }
  /** Off the list; only with nothing under it. */
  const canRemove = (wait) => balances.get(wait) === 0n && !data.holds.some((hold) => hold.wait === wait && !hold.end) && !Object.keys(data.lookUp).some((key) => key.startsWith(`${wait}:`));
  function remove(wait) { if (canRemove(wait)) change((saved) => { saved.waits = saved.waits.filter((entry) => entry !== wait); }); }

  // MARK: Starting a send

  /** Spent from here, as far as is known. Moved on and still listed minutes later, it wasn't. */
  const isSpentHere = (name) => spentHere.has(name) && (!movedAt.has(name) || now() - movedAt.get(name) < 3 * MINUTE);
  const isReal = (coin) => !coin.hasCovenant && BigInt(coin.amountSompi) >= WAIT_SPECK_SOMPI && !isSpentHere(coinName(coin));
  /** The rule to spend from and its coins. Kaspa is under one rule at a time but for a moment after a spend; then the one
   *  holding the most. */
  async function source(wait) {
    const rules = await chain(wait);
    if (!rules.length) throw new Error(SIGNED_OUT);
    const byAddress = new Map(rules.slice(0, currentIndex(wait) + 2).map((rule) => [rule.address, rule]));
    const coins = (await deps.readCoins([...byAddress.keys()])).filter((coin) => isReal(coin) && coin.spendable);
    const most = [...groupBy(coins, (coin) => lower(coin.address))].sort((a, b) => (sumOf(b[1]) > sumOf(a[1]) ? 1 : -1))[0];
    if (!most || !byAddress.has(most[0])) throw new Error("This is more than this rule holds.");
    return { rule: byAddress.get(most[0]), coins: most[1] };
  }
  /** The transaction a send would be, and what it pays the network. `amount` null is everything one send can carry. */
  async function quote(wait, { amount, to }) {
    load();
    const root = deps.root();
    if (!root) throw new Error(SIGNED_OUT);
    const { rule, coins } = await source(wait), spend = rule.start({ amount, to, coins, root });
    return { amount: spend.model.outputs[0].amount, fee: spend.fee };
  }
  /** Puts it on hold. Saved before it goes: whatever happens next, K knows where the Kaspa is. */
  async function start(wait, { amount, to, name = null, expectedFee = null }) {
    const owner = load(), root = deps.root();
    if (!owner || !root) throw new Error(SIGNED_OUT);
    const { rule, coins } = await source(wait);
    if (!still(owner)) throw new Error(SIGNED_OUT);
    const spend = rule.start({ amount, to, coins, root });
    // what the Review showed, or the Review again
    checkFeeAgainstReview(spend.fee, expectedFee);
    const spent = spend.coins.map(coinName), hold = holdFrom({ txId: spend.txId, wait, index: rule.index, address: rule.holdAddress(to), to: lower(to), name, sompi: spend.model.outputs[0].amount, startedAt: now(), isUnsure: true, spent });
    // its key is about to be seen: nothing goes there any more, whatever becomes of this
    if (!change((saved) => {
      saved.holds = [...saved.holds.filter((entry) => entry.txId !== hold.txId), hold];
      saved.current[wait] = Math.max(Number(saved.current[wait]) || 0, rule.index + 1);
    })) throw new Error("This browser's storage is full, so the send couldn't be kept. Free some space first.");
    for (const coin of spent) spentHere.add(coin);
    deps.markOwn?.(hold.txId);
    try { await deps.submit(spend, "Put on hold"); } catch (error) {
      if (error?.code !== SEND_OUTCOME_UNKNOWN && still(owner)) drop(hold);
      throw error;
    }
    if (!still(owner)) return hold;
    update(hold.txId, { isUnsure: false });
    if (balances.has(wait)) { const left = balances.get(wait) - spend.fee - hold.sompi; balances.set(wait, left > 0n ? left : 0n); }
    changed();
    return { ...hold, isUnsure: false };
  }

  // MARK: Cancelling, and letting one through

  const coinOf = async (hold) => (await deps.readCoins([hold.address])).find((coin) => lower(coin.transactionId) === hold.txId && Number(coin.index) === 0) || null;
  const ruleOf = async (hold) => (await chain(hold.wait))[hold.index] || null;
  async function cancel(txId) {
    const owner = load(), root = deps.root(), hold = data.holds.find((entry) => entry.txId === txId), rule = hold && await ruleOf(hold);
    if (!owner || !root || !rule || !still(owner)) throw new Error(SIGNED_OUT);
    if (busy.has(txId)) return;
    busy.add(txId); changed();
    try {
      const coin = await coinOf(hold);
      if (!still(owner)) throw new Error(SIGNED_OUT);
      if (!coin) { await refresh(); throw new Error("It has already left, or come back."); }
      const spend = rule.cancel(coin, hold.to, root);
      deps.markOwn?.(spend.txId);
      await deps.submit(spend, "Send cancelled");
      if (!still(owner)) return;
      close(txId, "cancelled", spend.txId);
      if (balances.has(hold.wait)) balances.set(hold.wait, balances.get(hold.wait) + hold.sompi);
    } finally { busy.delete(txId); changed(); }
  }
  /** Taken by one node: over as far as this device knows. The chain has the last word: another device may have let it
   *  through at the same moment, or the node may drop it (K audit 2026-12-04 H5). */
  function close(txId, end, endTxId) { update(txId, { pending: end, pendingAt: now(), endTxId, isUnsure: false }); deps.onActivity?.(); }
  /** What its accepted spend says. */
  function finish(txId, end, endTxId, at) {
    update(txId, { end, endTxId, endedAt: at, pending: null, pendingAt: null, isUnsure: false, spent: null });
    const hold = data.holds.find((entry) => entry.txId === txId);
    if (hold && end === "sent" && now() - at < DAY) deps.tellSent?.(hold);
    deps.onActivity?.();
  }
  /** It never landed: its coins are under the rule again. */
  function drop(hold) { for (const name of hold.spent || []) spentHere.delete(name); change((saved) => { saved.holds = saved.holds.filter((entry) => entry.txId !== hold.txId); }); }

  const waiting = () => data.holds.filter((hold) => !holdOutcome(hold)).sort((a, b) => holdLeavesAt(a) - holdLeavesAt(b));
  const past = () => data.holds.filter(holdOutcome).sort((a, b) => (b.endedAt || b.pendingAt || b.startedAt) - (a.endedAt || a.pendingAt || a.startedAt));
  /** The ones whose wait is over by the network's count. */
  async function letThrough() {
    const owner = account, due = waiting().filter((hold) => holdLeavesAt(hold) - now() < MINUTE);
    if (!due.length) return;
    const score = await deps.score().catch(() => null);
    if (score == null) return;
    for (const hold of due) {
      const rule = await ruleOf(hold);
      if (!rule || !still(owner) || busy.has(hold.txId)) continue;
      const coin = await coinOf(hold).catch(() => null);
      if (!coin || !still(owner) || busy.has(hold.txId)) continue;
      const from = big(coin.blockDaaScore);
      if (from === 0n || BigInt(score) <= from + rule.waitScore + 5n) continue;
      busy.add(hold.txId); changed();
      try {
        const spend = rule.send(coin, hold.to);
        deps.markOwn?.(spend.txId);
        await deps.submit(spend, "Send let through");
        if (still(owner)) close(hold.txId, "sent", spend.txId);
      } catch (error) { deps.log?.(`Letting a send through: ${error?.message || error}`); } finally { busy.delete(hold.txId); changed(); }
    }
  }

  // MARK: Reading

  const note = (key) => { if (data.lookUp[key] == null) change((saved) => { saved.lookUp[key] ??= now(); }); };
  /** What the network says: what each rule holds, and what became of each send. */
  async function refresh() {
    const owner = load();
    if (!owner || (!data.waits.length && data.holds.every((hold) => hold.end))) return;
    // every rule up to the current one, and a few past it: another device may have gone on
    const ruleAt = new Map();
    for (const wait of data.waits) {
      const rules = await chain(wait);
      if (!still(owner) || !rules.length) return;
      for (const rule of rules.slice(0, currentIndex(wait) + 6)) ruleAt.set(rule.address, rule);
    }
    keepRules([...ruleAt.values()].filter((rule) => rule.index <= currentIndex(rule.wait)).map((rule) => rule.address));
    const open = data.holds.filter((hold) => !hold.end), asked = [...new Set([...ruleAt.keys(), ...open.map((hold) => hold.address)])];
    let all;
    try { all = await deps.readCoins(asked); } catch { return; }
    if (!still(owner)) return;
    const places = new Set([...ruleAt.values()].map((rule) => `${rule.wait}:${rule.index}`)), held = new Map(data.waits.map((wait) => [wait, 0n])), coins = {}, stale = [];
    for (const [address, found] of groupBy(all.filter((coin) => !coin.hasCovenant), (coin) => lower(coin.address))) {
      const rule = ruleAt.get(address);
      if (!rule) continue;
      for (const coin of found) coins[coinName(coin)] = `${rule.wait}:${rule.index}`;
      const real = found.filter(isReal);
      if (!real.length) continue;
      held.set(rule.wait, (held.get(rule.wait) || 0n) + sumOf(real));
      advance(rule.wait, rule.index);
      stale.push([rule, real]);
    }
    balances = held;
    // gone, and not by a spend from here: looked up until the spend is found. A thief's send must never go unseen because
    // one read was early or failed (K audit 2026-12-04 H4)
    for (const [name, place] of Object.entries(data.seen)) if (!(name in coins) && places.has(place) && !spentHere.has(name)) note(`${place}:${name}`);
    change((saved) => { saved.seen = { ...Object.fromEntries(Object.entries(saved.seen).filter(([, place]) => !places.has(place))), ...coins }; });
    for (const hold of open) {
      const coin = all.find((entry) => lower(entry.transactionId) === hold.txId && Number(entry.index) === 0);
      if (coin) {
        // still there two minutes after it was cancelled or let through: it wasn't
        update(hold.txId, (entry) => ({ score: big(coin.blockDaaScore), sompi: BigInt(coin.amountSompi), isUnsure: false, ...(entry.pendingAt && now() - entry.pendingAt > 2 * MINUTE ? { pending: null, pendingAt: null, endTxId: null } : {}) }));
      } else if (hold.pending || now() - hold.startedAt > MINUTE) {
        // ten minutes on, with every coin it used still under the rule: it never went
        if (hold.score == null && !hold.pending && hold.spent?.length && now() - hold.startedAt > 10 * MINUTE && hold.spent.every((name) => name in coins)) drop(hold);
        else await settle(hold);
      }
      if (!still(owner)) return;
    }
    // spent by another device, or by someone else who has the words: what it started shows here too, and whatever came after
    await lookUpSpent(coins);
    if (!still(owner)) return;
    // nothing where Kaspa should be: another device may be further along than the few rules looked at
    for (const wait of data.waits) {
      if (held.get(wait) !== 0n || now() - (followedAt.get(wait) || 0) <= 10 * MINUTE) continue;
      followedAt.set(wait, now());
      await follow(wait, currentIndex(wait), coins);
      if (!still(owner)) return;
    }
    for (const [rule, found] of stale) if (rule.index < currentIndex(rule.wait)) await moveOn(rule, found);
    changed();
  }
  async function lookUpSpent(coins) {
    const owner = account, at = new Map();
    for (const key of Object.keys(data.lookUp)) {
      const [wait, index, txId, n] = key.split(":"), name = txId ? `${txId}:${n}` : "";
      // back on the node: the one asked before was behind
      if (!WAIT_CHOICES.includes(Number(wait)) || (name && name in coins)) change((saved) => { delete saved.lookUp[key]; });
      else at.set(`${wait}:${index}`, [...(at.get(`${wait}:${index}`) || []), { key, name }]);
    }
    for (const [place, entries] of at) {
      const [wait, index] = place.split(":").map(Number), found = await read(wait, index, true);
      if (!still(owner)) return;
      if (!found) continue;
      const done = entries.filter(({ name }) => !name || found.spent.has(name));
      // read well for a day, and no spend: the coin was never really there
      const given = entries.filter((entry) => !done.includes(entry) && now() - (data.lookUp[entry.key] || now()) > DAY);
      if (done.length || given.length) change((saved) => { for (const { key } of [...done, ...given]) delete saved.lookUp[key]; });
      if (done.length && found.spent.size) await follow(wait, index + 1, coins);
      if (!still(owner)) return;
    }
  }
  /** Along the chain for as long as each rule has been spent from. Something received and not spent that the node doesn't
   *  have was spent a moment ago: looked up again. */
  async function follow(wait, from, coins) {
    const owner = account;
    for (let index = from; index < WAIT_CHAIN_LENGTH; index += 1) {
      const found = await read(wait, index, true);
      if (!still(owner)) return;
      if (!found) { if (index > from) note(`${wait}:${index}`); return; }
      for (const name of found.received) if (!found.spent.has(name) && !spentHere.has(name) && !(name in coins)) note(`${wait}:${index}:${name}`);
      if (!found.spent.size) return;
    }
  }
  /** Kaspa on an address whose key has been shown (more coins than one send could take, a cancelled send that came back
   *  after another had gone, something added late) goes along to the next, with no wait. */
  async function moveOn(rule, coins) {
    // never a coin another refresh or a send is already spending from here (K bf7867f7, audit 2026-12-07 L20)
    const owner = account, root = deps.root(), free = coins.filter((coin) => coin.spendable && !isSpentHere(coinName(coin)));
    // Down to the least a cancelled send comes back as (a hold is at least the minimum, its cancel leaves at most the
    // most fee to the miners): twice the minimum left cancelled holds under 0.4 KAS behind a shown key. `move` itself
    // refuses when the coins can't pay its fee (K bf7867f7 L21).
    if (!root || rule.isLast || sumOf(free) < WAIT_MINIMUM_SOMPI - MAX_FEE_SOMPI) return;
    // a failure takes back only the marks this call added: an overlapping move of the same coins failed as a double
    // spend and cleared the one that went out (L20)
    let names = [];
    try {
      const spend = rule.move(free, root);
      names = spend.coins.map(coinName).filter((name) => !spentHere.has(name));
      for (const name of spend.coins.map(coinName)) { spentHere.add(name); movedAt.set(name, now()); }
      deps.markOwn?.(spend.txId);
      await deps.submit(spend, "Moved to the next address");
    } catch (error) {
      if (still(owner) && error?.code !== SEND_OUTCOME_UNKNOWN) for (const name of names) spentHere.delete(name);
      deps.log?.(`Moving a covenant on: ${error?.message || error}`);
    }
  }
  /** Its Kaspa isn't there any more: where it went. */
  async function settle(hold) {
    const owner = account, history = await deps.history(hold.address, 1_000).catch(() => ({ complete: false, transactions: [] }));
    if (!still(owner) || !history.complete) return;
    const spend = history.transactions.find((tx) => tx.is_accepted !== false && (tx.inputs || []).some((input) => lower(input.previous_outpoint_hash) === hold.txId && Number(input.previous_outpoint_index) === 0));
    if (spend) finish(hold.txId, lower(spend.outputs?.[0]?.script_public_key_address) === hold.to ? "sent" : "cancelled", lower(spend.transaction_id), Number(spend.block_time) || now());
    // it never got there. One the network has shown did, however far behind the history is
    else if (hold.score == null && history.transactions.length < 1_000 && !history.transactions.some((tx) => lower(tx.transaction_id) === hold.txId) && now() - hold.startedAt > 30 * MINUTE) drop(hold);
  }
  /** One rule's history: the coins it received and the ones spent from it. The sends it started that this device didn't are
   *  put on the list. Null when it couldn't be read. */
  async function read(wait, index, isNews) {
    const owner = account, rule = (await chain(wait))[index];
    if (!rule || !still(owner)) return null;
    const { address } = rule, history = await deps.history(address, 2_000).catch(() => ({ complete: false, transactions: [] }));
    if (!still(owner) || !history.complete) return null;
    const received = new Set(), spent = new Set();
    for (const tx of history.transactions) {
      if (tx.is_accepted === false) continue;
      const txId = lower(tx.transaction_id);
      // one with no number can't be named (K 3404f8b7)
      for (const output of tx.outputs || []) if (output.index != null && lower(output.script_public_key_address) === address) received.add(`${txId}:${Number(output.index) || 0}`);
      const used = (tx.inputs || []).filter((input) => lower(input.previous_outpoint_address) === address);
      if (!used.length) continue;
      for (const input of used) if (input.previous_outpoint_hash != null) spent.add(`${lower(input.previous_outpoint_hash)}:${Number(input.previous_outpoint_index) || 0}`);
      const to = data.holds.some((hold) => hold.txId === txId) ? null : holdRecipientOf(tx.payload), output = (tx.outputs || []).find((entry) => (Number(entry.index) || 0) === 0);
      // the payload only says who; the script has to agree
      const holdAddress = to && output ? rule.holdAddress(to) : null;
      if (!holdAddress || lower(output.script_public_key_address) !== holdAddress) continue;
      const hold = holdFrom({ txId, wait, index, address: holdAddress, to, sompi: output.amount, startedAt: Number(tx.block_time) || now() });
      change((saved) => { if (!saved.holds.some((entry) => entry.txId === txId)) saved.holds.push(hold); });
      if (isNews && holdLeavesAt(hold) > now()) deps.warn?.(hold);
    }
    if (spent.size) advance(wait, index + 1);
    return { received, spent };
  }
  /** Which rules of a wait were ever used, how far along it is, and the sends they started. False when it couldn't be read
   *  to the end. */
  async function discover(wait, adds) {
    const owner = account, rules = await chain(wait);
    if (!still(owner) || !rules.length) return false;
    // a hundred at a time, on while the last of them still show something
    for (let from = 0; from < rules.length; from += 100) {
      const part = rules.slice(from, from + 100), active = await deps.lastActivity(part.map((rule) => rule.address)).catch(() => null);
      if (!active || !still(owner)) return false;
      const known = new Set([...active.keys()].map(lower)), used = part.filter((rule) => known.has(rule.address)).map((rule) => rule.index);
      for (const index of used) { if (!(await read(wait, index, false)) || !still(owner)) return false; advance(wait, index); }
      if (used.length && (adds || data.holds.some((hold) => hold.wait === wait && !hold.end))) add(wait);
      if (!used.length || used.at(-1) < from + part.length - 20) break;
    }
    return true;
  }

  async function runNow(owner) {
    if (!readKey(LOOKED_KEY)) {
      // once per account on this device; a new account can't have used any
      if (!deps.isNew?.()) for (const wait of WAIT_CHOICES) if (!(await discover(wait, true)) || !still(owner)) return;
      writeKey(LOOKED_KEY, true);
    }
    if (!still(owner) || (!data.waits.length && data.holds.every((hold) => hold.end))) return;
    await refresh();
    if (still(owner)) await letThrough();
  }
  /** On opening K, coming back to it, and while it's open. One tab at a time. */
  function run() {
    const owner = load();
    if (!owner || !deps.root()) return Promise.resolve();
    if (running?.owner === owner) return running.task;
    const locks = globalThis.navigator?.locks, work = () => runNow(owner).catch((error) => deps.log?.(`Covenants: ${error?.message || error}`));
    const task = (locks ? locks.request(`kachat-covenants-${owner}`, { ifAvailable: true }, (lock) => (lock ? work() : null)) : work()).finally(() => { if (running?.task === task) running = null; });
    running = { owner, task };
    return task;
  }
  /** Something is about to happen, or just did: asked every minute instead of every few. */
  const isSoon = () => { load(); return Object.keys(data.lookUp).length > 0 || data.holds.some((hold) => hold.pending && !hold.end) || waiting().some((hold) => holdLeavesAt(hold) - now() < 90_000 || now() - hold.startedAt < 3 * MINUTE); };

  return {
    load, run, refresh, quote, start, cancel, add, remove, canRemove, depositAddress, isSoon,
    waits: () => { load(); return data.waits; }, waiting: () => { load(); return waiting(); }, past: () => { load(); return past(); },
    balance: (wait) => balances.get(wait), ruleAddresses: () => data.rules, isBusy: (txId) => busy.has(txId), hasAny: () => { load(); return data.waits.length > 0 || data.holds.length > 0; },
    /** Everything under a rule, on hold or not. */
    total: () => { load(); return [...balances.values()].reduce((sum, sompi) => sum + sompi, 0n) + waiting().reduce((sum, hold) => sum + hold.sompi, 0n); },
    /** Saved in another tab. */
    reload(storageKey) { if (account && deps.scopedKey(DATA_KEY) === storageKey) { readData(); for (const hold of data.holds) if (!hold.end) for (const name of hold.spent || []) spentHere.add(name); changed(); } },
    reset() { account = null; load(); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
