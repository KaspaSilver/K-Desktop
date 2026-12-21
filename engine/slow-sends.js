// Payments that went out and aren't in a block yet (K 5.6 SlowSends / RaiseFeeView, owner 2026-12-17): the least fee is
// what a send starts with; one that doesn't go through fast says so, and its fee can be raised. A node swaps a waiting
// payment for another that spends the same coins at a higher rate (submitTransactionReplacement), so only one of the two
// can ever land: raising a fee never pays twice.
//
// Pure helpers on a saved "item" (JSON-safe: sompi as decimal strings). The app keeps the list and asks the network
// (ui/slow-sends.js); the engine signs and submits (engine/index.js raiseSlowSend).

import { NETWORK_ID } from "./utils.js";
import { floorFeeSompiFor, fitsStorageMassOf, signCoinsTransaction } from "./transactions.js";

/** The fee rate a node needs on a replacement: above the waiting one's by this much (K replaces(at:) 1.01). */
const REPLACE_MARGIN = 1.01;
/** Past this a fee is asked about first (K MessageFeeLimit.maxSompi, 1 KAS). */
export const SLOW_SEND_HIGH_FEE_SOMPI = 100_000_000n;
/** The most kept per account (K: 20). */
export const SLOW_SENDS_KEPT = 20;

const big = (value) => { try { return BigInt(value ?? 0); } catch { return 0n; } };
const lower = (value) => String(value || "").trim().toLowerCase();

/**
 * A waiting payment to watch, from the transaction as it went out (engine/transactions.js snapshotSdkTransaction).
 * `sources`: each address it may spend from, lowercased, with its spending index (null: the Chatting Address).
 * Null when it isn't a plain one this can rebuild: version 0, the native subnetwork, one or two outputs (the payment,
 * then what's left over), every coin on an address of the account's.
 */
export function slowSendItem(snapshot, { owner, recipient, sources = {}, chat = null, keepsAmount = false, now = Date.now() } = {}) {
  if (!snapshot?.id || !owner || !recipient) return null;
  if (Number(snapshot.version) !== 0 || !/^0*$/.test(String(snapshot.subnetworkId || ""))) return null;
  const outputs = snapshot.outputs || [];
  if (!outputs.length || outputs.length > 2) return null;
  const known = new Map(Object.entries(sources).map(([address, index]) => [lower(address), index ?? null]));
  const coins = [];
  for (const input of snapshot.inputs || []) {
    if (!known.has(lower(input.address))) return null;
    coins.push({ ...input, spendingIndex: known.get(lower(input.address)) });
  }
  if (!coins.length) return null;
  const id = lower(snapshot.id);
  return {
    id, txIds: [id], amounts: [String(outputs[0].sompi)], owner: String(owner), recipient: String(recipient),
    coins, outputs: outputs.map((output) => ({ sompi: String(output.sompi), script: lower(output.script), scriptVersion: Number(output.scriptVersion || 0) })),
    payload: lower(snapshot.payload), startedAt: now, chat: chat || null,
    isTold: false, isSpentOn: false, follows: null, keepsAmount: Boolean(keepsAmount),
  };
}

/** The try the chat's row and the notice name: the newest, or the one before while a raise's answer is unknown. */
export function slowSendShownId(item) { return item?.follows || item?.txIds?.at(-1) || item?.id || ""; }
/** What it pays its recipient. */
export function slowSendSompi(item) { return big(item?.outputs?.[0]?.sompi); }
/** Everything its coins hold less what its outputs pay. */
export function slowSendFee(item, outputs = item?.outputs) {
  const spent = (item?.coins || []).reduce((all, coin) => all + big(coin.sompi), 0n);
  const paid = (outputs || []).reduce((all, output) => all + big(output.sompi), 0n);
  return spent > paid ? spent - paid : 0n;
}

/**
 * The same payment at another fee: out of what's left over, or out of the amount when nothing is (never a swap's
 * deposit, `keepsAmount`, nor under a payload, which seals the amount: a chat payment's note or a tip, K audit 2026-12-20). Null
 * when there isn't enough, or the outputs would break the storage-mass rule.
 */
export function slowSendOutputsAtFee(item, wanted) {
  const fee = slowSendFee(item);
  const want = big(wanted);
  if (want <= fee) return null;
  const extra = want - fee;
  const made = item.outputs.map((output) => ({ ...output }));
  const from = made.length > 1 ? 1 : 0;
  if (from === 0 && (item.keepsAmount || item.payload)) return null;
  if (big(made[from].sompi) <= extra) return null;
  made[from].sompi = String(big(made[from].sompi) - extra);
  return fitsStorageMassOf(item.coins.map((coin) => big(coin.sompi)), made.map((output) => big(output.sompi))) ? made : null;
}

/** Nothing left over, and the amount can't pay the extra: a Max chat payment or tip, its note seals the amount (K amountIsFixed). */
export const slowSendAmountIsFixed = (item) => (item?.outputs || []).length < 2 && Boolean(item?.keepsAmount || item?.payload);

/** Its coins as the SDK's createTransaction takes them. */
export function slowSendEntries(item) {
  return item.coins.map((coin) => ({
    address: coin.address,
    outpoint: { transactionId: coin.txId, index: Number(coin.index) },
    amount: big(coin.sompi),
    scriptPublicKey: { version: Number(coin.scriptVersion || 0), script: coin.script },
    blockDaaScore: big(coin.blockDaaScore),
    isCoinbase: Boolean(coin.isCoinbase),
  }));
}
/** The address an output pays, from its script. */
export function slowSendOutputAddress(kaspa, output) {
  try {
    const address = kaspa.addressFromScriptPublicKey(new kaspa.ScriptPublicKey(Number(output.scriptVersion || 0), output.script), NETWORK_ID);
    return address ? String(address.toString ? address.toString() : address) : null;
  } catch { return null; }
}
function sdkOutputs(kaspa, outputs) {
  return outputs.map((output) => {
    const address = slowSendOutputAddress(kaspa, output);
    if (!address) throw new Error("This payment can't be rebuilt here.");
    return { address, amount: big(output.sompi) };
  });
}

/** The larger of its two masses, which is what a node divides its fee by (K SlowSends.mass: max(least / 100, storage mass)). */
export function slowSendMass(kaspa, item, outputs = item.outputs) {
  try {
    const tx = kaspa.createTransaction(slowSendEntries(item), sdkOutputs(kaspa, outputs), 0n, item.payload || undefined);
    const floor = floorFeeSompiFor(kaspa, tx);
    if (floor == null) return null;
    // the SDK's own mass counts storage mass; the floor (K's least) doesn't
    let overall = 0n;
    try { overall = BigInt(kaspa.calculateTransactionMass(NETWORK_ID, tx, 1)); } catch { overall = 0n; }
    const mass = floor / 100n > overall ? floor / 100n : overall;
    return mass > 0n ? mass : 1n;
  } catch { return null; }
}
/** The least fee a node takes for it at all, as K prices a send (KasiaTransactionBuilder.leastFee: 100 sompi a gram of fee mass). */
export function slowSendLeast(kaspa, item, outputs = item.outputs) {
  try {
    const tx = kaspa.createTransaction(slowSendEntries(item), sdkOutputs(kaspa, outputs), 0n, item.payload || undefined);
    return floorFeeSompiFor(kaspa, tx);
  } catch { return null; }
}
function rateOf(kaspa, item, outputs, fee) {
  const mass = slowSendMass(kaspa, item, outputs);
  return mass == null ? null : Number(fee) / Number(mass);
}

/** Whether a node would take it at `wanted` in the waiting one's place: its rate has to be higher. */
export function slowSendReplaces(kaspa, item, wanted) {
  const made = slowSendOutputsAtFee(item, wanted);
  if (!made) return false;
  const now = rateOf(kaspa, item, item.outputs, slowSendFee(item));
  const next = rateOf(kaspa, item, made, big(wanted));
  return now != null && next != null && next > now * REPLACE_MARGIN;
}

/** How long a transaction paying `rate` (sompi a gram) may wait, from the node's estimate; null when nobody can say. */
export function slowSendWaitSeconds(rate, estimate) {
  if (!estimate || !Number.isFinite(rate)) return null;
  if (estimate.priority && rate >= estimate.priority.feerate) return estimate.priority.seconds || null;
  if (estimate.normal && rate >= estimate.normal.feerate) return estimate.normal.seconds || null;
  return null;
}

/**
 * The fees on offer to raise it: `least` (the smallest a node takes in its place), `suggested` (what gets it in within
 * seconds at what the network asks now, and at least twice what it pays), `most` (what's left over, or the amount, has
 * to cover it) and `seconds` (how long what it pays now may take). Null when no higher fee fits at all.
 */
export function slowSendQuote(kaspa, item, estimate = null) {
  const fee = slowSendFee(item);
  let least = fee + fee / 5n + 1n;
  for (let tries = 0; !slowSendReplaces(kaspa, item, least) && tries < 30; tries += 1) least += least / 5n + 1n;
  if (!slowSendReplaces(kaspa, item, least)) return null;
  let most = least;
  const left = item.outputs.length > 1 ? big(item.outputs[1].sompi) : slowSendSompi(item);
  let step = left;
  // the largest that still fits, halving towards it
  while (step > 1_000n) {
    if (slowSendReplaces(kaspa, item, most + step)) most += step; else step /= 2n;
  }
  const mass = slowSendMass(kaspa, item) ?? 1n;
  const feerate = Number(estimate?.priority?.feerate || 0);
  const market = feerate > 0 ? BigInt(Math.ceil(feerate * Number(mass))) : 0n;
  let suggested = least;
  if (market > suggested) suggested = market;
  if (fee * 2n > suggested) suggested = fee * 2n;
  if (suggested > most) suggested = most;
  const rateNow = Number(fee) / Number(mass);
  return { suggested, least, most, seconds: slowSendWaitSeconds(rateNow, estimate) };
}

/** The same payment, same coins, at `outputs`, signed (`signers[address]`: `{ privateKey, redeemScript? }`). */
export function buildRaisedSlowSend(kaspa, item, outputs, signers) {
  const entries = slowSendEntries(item);
  const coins = item.coins.map((coin, i) => ({ address: coin.address, entry: entries[i] }));
  return signCoinsTransaction(kaspa, coins, sdkOutputs(kaspa, outputs), item.payload || undefined, signers);
}

/** Why it's waiting, with about how long when the network says (K SlowSends.waitingText). */
export function slowSendWaitingText(seconds) {
  const busy = "The network is busy, so this payment is still waiting to get into a block.";
  if (!Number.isFinite(seconds) || seconds < 60 || seconds >= 7 * 86_400) return busy;
  const unit = seconds >= 86_400 ? ["day", 86_400] : seconds >= 3_600 ? ["hour", 3_600] : ["minute", 60];
  const count = Math.max(1, Math.round(seconds / unit[1]));
  return `${busy} At its fee that could take about ${count} ${unit[0]}${count === 1 ? "" : "s"}.`;
}
/** Raise the Fee's extra line on the sending screen (K SwipeUpToSend waiting.text). */
export const SLOW_SEND_RAISE_TEXT = "Raise its fee to send it sooner, or leave it and it goes through once the network is quieter. It can only be paid once.";

/** Why a raise didn't happen (K SlowSends.Failure). */
export const SLOW_SEND_FAILURES = {
  landed: "It just went through, so its fee stays as it was.",
  tooLow: "The network needs a higher fee than that to take it instead.",
  dependedOn: "Something you sent after it uses what's left over from it, so its fee can't be raised any more.",
  notEnough: "There isn't enough left on this address to raise the fee that much.",
  amountFixed: "This payment carries a note, so its amount can't change, and nothing is left over to raise the fee from.",
  gone: "This payment isn't waiting any more.",
};
export function slowSendFailure(kind) {
  const error = new Error(SLOW_SEND_FAILURES[kind] || SLOW_SEND_FAILURES.gone);
  error.code = `SLOW_SEND_${kind.toUpperCase()}`;
  error.slowSend = kind;
  return error;
}
