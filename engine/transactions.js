import { NETWORK_ID, validateMainnetAddress, sompiToKaspaDisplay } from "./utils.js";
import { kasToSompi, utxoAmountSompi, MAX_U64, checkedUtxoAnswer } from "./amounts.js";
import { getEndpoint, ENDPOINT_DEFAULTS } from "./endpoints.js";
import { KAS_UNIT } from "./network.js";
import { hex } from "./kachat-names/codec.js";
import { isRpcConnectionError } from "./rpc.js";
import { isP2shScript, quantumScriptPublicKey, quantumAddressForRedeem, kip22SignatureScript, sdkTransactionKip22ExtraMass, signedSdkTransactionComputeMass, verifyKip22Spend, QUANTUM_CHANGE_UNAVAILABLE, txComputeMass, estimatedTxSize, signedShapeOfSdkTransaction } from "./quantum.js";

// Every real send (messages, handshakes, self-stash, KAS payments, KNS
// commits) funnels through sendKaspa()'s UTXO-fetch-then-spend window below.
// Firing several of these concurrently — e.g. a user sending multiple chat
// messages in quick succession — lets two calls fetch the same unspent UTXOs
// before either has broadcast, so both try to spend them and one fails.
// Keyed per source address (not global) so unrelated addresses never wait on
// each other; queued per address since they share one UTXO pool.
const sendQueues = new Map();

// --- A send's leftover (K 63daa3ed OwnChangeLedger) ------------------------------------------------
// A send whose leftover goes to a fresh quantum-protected address of this account is told to the app
// before it goes out (`onOwnChange`), so the push for that address reads "Leftover Kaspa Moved", not
// "Received" (owner, 2026-12-10). The app keeps the notes (ui/app.js noteOwnChange).
let ownChangeListener = null;
export function onOwnChange(listener) { ownChangeListener = typeof listener === "function" ? listener : null; }
export function tellOwnChange(txid, address) {
  const id = String(txid || "").toLowerCase();
  const to = String(address || "").toLowerCase();
  if (!ownChangeListener || !/^[0-9a-f]{64}$/.test(id) || !to) return;
  try { ownChangeListener({ txid: id, address: to }); } catch { /* a note only */ }
}

/** Runs a task in the per-address send queue: anything that picks and spends coins from one
 *  address goes through here so two builds never choose the same coin. */
// How long a RUNNING send may hold the queue. A send that never settles (a node that stops
// answering mid-submit, an SDK task that died) used to hold every later send from that address at
// "Sending" for good. After this the next send may start - one, not every send queued meanwhile:
// the clock starts when a send reaches the head of the queue, never when it is queued (DSK-048).
// If the stuck one does land later, the node refuses whichever spends the same coins second, so
// nothing is paid twice.
const SEND_QUEUE_WAIT_MS = 90_000;

export function enqueueSend(sourceAddress, task) {
  // The queue is a chain of "slots": each resolves (never rejects) once its send settled or its
  // 90 s of running time ran out, and the next send starts only then.
  const ahead = sendQueues.get(sourceAddress) || Promise.resolve();
  let release = () => {};
  const slot = new Promise((resolve) => { release = resolve; });
  const result = ahead.then(() => {
    const timer = setTimeout(release, SEND_QUEUE_WAIT_MS);
    const run = Promise.resolve().then(task);
    run.then(() => { clearTimeout(timer); release(); }, () => { clearTimeout(timer); release(); });
    return run;
  });
  sendQueues.set(sourceAddress, slot);
  slot.then(() => { if (sendQueues.get(sourceAddress) === slot) sendQueues.delete(sourceAddress); });
  return result;
}

export async function getBalance(kaspa, rpc, address) {
  const response = checkedUtxoAnswer(await rpc.getUtxosByAddresses([address]));
  const entries = sanitizeUtxoEntries(response.entries);
  const totalSompi = totalUtxoSompi(entries);
  return {
    entries,
    totalSompi,
    totalKas: sompiToKaspaDisplay(kaspa, totalSompi),
    utxoCount: entries.length,
  };
}

// Node-supplied UTXO values (iOS IOS-020): the pool connects to public peers, and a broken or
// malicious node can report an amount that is not a whole number, or one past u64. BigInt never
// overflows, but such a value thrown into a sort, a sum or the WASM SDK (which panics on it) took
// the whole send down with an opaque error. An entry without a usable amount is dropped; a set
// whose total no longer fits a u64 is refused outright.
/** The entries with a whole, positive, u64-sized amount; anything else is left out. */
export function sanitizeUtxoEntries(entries) {
  return (Array.isArray(entries) ? entries : []).filter((entry) => utxoAmountSompi(entry) != null);
}
/** A coin bound to a covenant (a .kachat registry record, an offer): only its contract can spend it,
 *  so a plain send, message, Max or fee estimate never picks it (iOS 5.3, KaPay 5848fb0). The id is
 *  read as engine/index.js reads it, from the entry or its inner `entry`. */
export function isCovenantUtxo(entry) {
  const cov = entry?.covenantId ?? entry?.entry?.covenantId ?? entry?.utxoEntry?.covenantId ?? null;
  return cov != null && String(cov) !== "";
}
/** The entries without covenant coins. */
export function excludeCovenantUtxos(entries) {
  return (entries || []).filter((entry) => !isCovenantUtxo(entry));
}
/** The total of sanitized entries in sompi; throws when it does not fit a u64. */
export function totalUtxoSompi(entries) {
  let total = 0n;
  for (const entry of entries || []) total += utxoAmountSompi(entry) ?? 0n;
  if (total > MAX_U64) throw new Error("Invalid UTXO data: amount overflow");
  return total;
}
const bySompiAsc = (a, b) => { const x = utxoAmountSompi(a) ?? 0n; const y = utxoAmountSompi(b) ?? 0n; return x > y ? 1 : (x < y ? -1 : 0); };
const bySompiDesc = (a, b) => bySompiAsc(b, a);
/** The address's UTXOs, sanitized, through `withRpc` when given (a node failover) else `rpc`.
 *  Coins a send from here has just spent are left out (see noteSpentOutpoints). */
async function fetchUtxoEntries(args) {
  return (await fetchUtxoListing(args)).entries;
}
/** fetchUtxoEntries plus `listed`: every coin the node lists there that no send from here holds,
 *  covenant (kUSDT, .kachat) coins included - what tells whether a send empties its source
 *  (sendEmptiesSource). */
async function fetchUtxoListing({ rpc, withRpc, sourceAddress, label }) {
  const fetchUtxos = async (activeRpc) => checkedUtxoAnswer(await activeRpc.getUtxosByAddresses([sourceAddress]));
  const response = withRpc ? await withRpc(fetchUtxos, { retries: 1, label }) : await fetchUtxos(rpc);
  const listed = excludeJustSpentUtxos(sanitizeUtxoEntries(response?.entries));
  const entries = excludeCovenantUtxos(listed);
  totalUtxoSompi(entries);
  return { entries, listed };
}

/**
 * Whether a send spending `spent` ("txid:index" keys) leaves its source with nothing (K 46bde0ad
 * ChatService.sendEmptiesSource, owner 2026-12-01: a regular address's change goes to a new address
 * only when the send empties it, and an emptied address is replaced by the one its change went to):
 * every coin the node lists there (`listed`, unfiltered: a kUSDT coin, an unconfirmed one or one a
 * scheduled KaPost holds keeps the source from being empty) is one of its inputs or one a send from
 * here already spent. An empty listing knows nothing.
 */
export function sendEmptiesSource(listed, spent, now = Date.now()) {
  const list = Array.isArray(listed) ? listed : [];
  if (!list.length) return false;
  const spentKeys = new Set([...(spent || [])].map((key) => String(key).toLowerCase()));
  const held = heldOutpointKeys(now);
  return list.every((entry) => {
    const key = outpointKeyOf(entry).toLowerCase();
    return spentKeys.has(key) || held.has(key);
  });
}

// Coins a transaction from this app has just spent (iOS 3942a5b7 reservedMessageOutpoints): the
// node goes on listing them until that spend is in a block, so the next send, Max or fee estimate
// would pick a coin already spent - refused, or a Max bigger than the address holds. Held back for
// JUST_SPENT_HOLD_MS (10 minutes, iOS 5.3: a busy network can take that long to mine it) from the
// moment the send is submitted - so a second send queued right behind it can't pick the same coins
// - and released again if the send is refused or never sent. A hold is never shortened.
export const JUST_SPENT_HOLD_MS = 600_000;
const justSpent = new Map(); // "txid:index" -> held until (ms)
const heldKey = (key) => key && !String(key).startsWith("undefined:");
/** Holds back these outpoints ("txid:index" keys) from the next builds. */
export function noteSpentOutpoints(keys, now = Date.now()) {
  for (const key of keys || []) {
    if (!heldKey(key)) continue;
    const until = now + JUST_SPENT_HOLD_MS;
    if ((justSpent.get(String(key)) ?? 0) < until) justSpent.set(String(key), until);
  }
}
/** Holds `keys` for a submit about to go out; returns the keys this call newly held, the ones to
 *  release if it fails (a coin another send already holds stays held). */
function holdForSubmit(keys, now = Date.now()) {
  const held = [];
  for (const key of keys || []) {
    if (!heldKey(key)) continue;
    const k = String(key);
    if ((justSpent.get(k) ?? 0) > now) continue;
    justSpent.set(k, now + JUST_SPENT_HOLD_MS);
    held.push(k);
  }
  return held;
}
function releaseHeld(keys) {
  for (const key of keys || []) justSpent.delete(key);
}
/** Frees coins a send held back (a slow send the network dropped, K audit 2026-12-17-2 H1): the next pick may lead with
 *  them again, so a resend spends the same coins and both can't land. */
export function releaseSpentOutpoints(keys) {
  for (const key of keys || []) { justSpent.delete(String(key)); justSpent.delete(String(key).toLowerCase()); }
}
/** "txid:index" keys of the outpoints a node's message names: a 64-hex id then its index, as
 *  "(txid, 1)", "(txid: 1)" or "txid:1" (KaPay iOS 3d126db outpointsNamed). */
export function outpointsNamedIn(message) {
  const keys = new Set();
  for (const match of String(message || "").toLowerCase().matchAll(/([0-9a-f]{64})\s*[:,]\s*([0-9]+)/g)) keys.add(`${match[1]}:${match[2]}`);
  return keys;
}
/** After a refusal (KaPay iOS 3d126db releaseUnlessSpent): every coin is free again, unless the node
 *  said "spent" - then only the coins it named stay held (another send of ours may have spent
 *  them), or all of them when it named none of this transaction's. */
export function releaseUnlessSpent(held, error) {
  const message = String(error?.message || error || "").toLowerCase();
  if (!(message.includes("spent") || message.includes("double spend"))) { releaseHeld(held); return; }
  const named = outpointsNamedIn(message);
  const spent = (held || []).filter((key) => named.has(String(key).toLowerCase()));
  if (!spent.length) return;
  releaseHeld((held || []).filter((key) => !spent.includes(key)));
}
export function excludeJustSpentUtxos(entries, now = Date.now()) {
  if (!justSpent.size) return entries;
  for (const [key, until] of justSpent) if (until <= now) justSpent.delete(key);
  return (entries || []).filter((entry) => !justSpent.has(`${entry?.outpoint?.transactionId}:${entry?.outpoint?.index}`));
}
/** Test hook: forgets every held-back coin. */
export function clearJustSpentOutpoints() { justSpent.clear(); }

// Coins a send spent whose outcome is unknown (K 5d9bb760 KasiaTransactionBuilder.UnknownOutcomeCoins,
// audit 2026-12-01 M1): the node took the transaction and never answered. They are not held (a
// resend should build on them), and every automatic pick here leads with one of them that is still
// listed, so a resend conflicts with the earlier send and at most one of the two lands. Without the
// lead, a coin that arrived meanwhile (largest first) let both pay. Remembered as long as a send
// holds its coins. Cold Storage keeps its own (ui/kspt.js markColdUnknownOutcome).
const unknownOutcome = new Map(); // "txid:index" (lower case) -> remembered until (ms)
// Saved for a day, so a reload doesn't forget them (K 1c54aa68 kachat_unknown_outcome_coins, audit 2026-12-10-6): a
// resend after a reload could otherwise pick other coins and pay twice. Outpoints name coins, not accounts.
const UNKNOWN_OUTCOME_KEY = "kachat-unknown-outcome-coins-v1";
const UNKNOWN_OUTCOME_HOLD_MS = 24 * 60 * 60 * 1000;
let unknownOutcomeLoaded = false;
function unknownOutcomeStorage() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch { return null; }
}
function loadUnknownOutcome(now = Date.now()) {
  if (unknownOutcomeLoaded) return;
  unknownOutcomeLoaded = true;
  const storage = unknownOutcomeStorage();
  if (!storage) return;
  try {
    const saved = JSON.parse(storage.getItem(UNKNOWN_OUTCOME_KEY) || "{}") || {};
    for (const [key, until] of Object.entries(saved)) if (Number(until) > now && !unknownOutcome.has(key)) unknownOutcome.set(key, Number(until));
  } catch { /* nothing saved */ }
}
function saveUnknownOutcome() {
  const storage = unknownOutcomeStorage();
  if (!storage) return;
  try {
    if (unknownOutcome.size) storage.setItem(UNKNOWN_OUTCOME_KEY, JSON.stringify(Object.fromEntries([...unknownOutcome].slice(-500))));
    else storage.removeItem(UNKNOWN_OUTCOME_KEY);
  } catch { /* best-effort */ }
}
/** Remembers the coins ("txid:index" keys) of a send whose outcome is unknown. */
export function markUnknownOutcome(keys, now = Date.now()) {
  loadUnknownOutcome(now);
  let changed = false;
  for (const key of keys || []) {
    if (!heldKey(key)) continue;
    unknownOutcome.set(String(key).toLowerCase(), now + UNKNOWN_OUTCOME_HOLD_MS);
    changed = true;
  }
  if (changed) saveUnknownOutcome();
}
/** The largest of `entries` an unknown-outcome send spent, as its "txid:index" key; null when none
 *  (K 5d9bb760 UnknownOutcomeCoins.leading). */
export function unknownOutcomeLead(entries, now = Date.now()) {
  loadUnknownOutcome(now);
  let expired = false;
  for (const [key, until] of unknownOutcome) if (until <= now) { unknownOutcome.delete(key); expired = true; }
  if (expired) saveUnknownOutcome();
  if (!unknownOutcome.size) return null;
  let best = null;
  for (const entry of entries || []) {
    if (!unknownOutcome.has(outpointKeyOf(entry).toLowerCase())) continue;
    if (!best || (utxoAmountSompi(entry) ?? 0n) > (utxoAmountSompi(best) ?? 0n)) best = entry;
  }
  return best ? outpointKeyOf(best) : null;
}
/** `entries` with the coin `leadKey` names moved to the front, order otherwise kept (K 5d9bb760
 *  leadingWith). A new array; `entries` is left as it is. */
export function leadingWith(leadKey, entries) {
  const list = [...(entries || [])];
  if (!leadKey) return list;
  const at = list.findIndex((entry) => outpointKeyOf(entry).toLowerCase() === String(leadKey).toLowerCase());
  if (at > 0) list.unshift(...list.splice(at, 1));
  return list;
}
/** `entries` led by the coin of an unknown-outcome send, if one is among them. */
function ledByUnknownOutcome(entries) {
  return leadingWith(unknownOutcomeLead(entries), entries);
}
/** Test hook: forgets every unknown-outcome coin. */
export function clearUnknownOutcomeCoins() { unknownOutcome.clear(); unknownOutcomeLoaded = true; saveUnknownOutcome(); }
/** The "txid:index" keys (lower case) still held back now (K 01f71184 heldOutpointKeys): what this
 *  page's own sends and trades reserved. Empty after a reload. */
export function heldOutpointKeys(now = Date.now()) {
  const keys = new Set();
  for (const [key, until] of justSpent) if (until > now) keys.add(String(key).toLowerCase());
  return keys;
}

// A failed submit is not always a failed send (iOS IOS-014): a node can accept the transaction
// while its answer is lost, and the retry on the standby (or the transient-UTXO retry below) then
// hears "already in the mempool" / "already spent" for that very transaction. Reporting that as a
// failure invites a resend that pays twice. So before an error is thrown, the transaction's own
// id (known before the submit) is looked up: in the node's mempool, else accepted per the REST
// API, twice a moment apart. Found means the send went out.
const ACCEPTANCE_RECHECK_MS = 1500;
/** The REST API base a look-up may ask: the one in Settings, or after a node's rejection only the
 *  built-in one (iOS d23e6f7a / KaPay 1652437 isAcceptedViaREST(builtInServerOnly:)) - a server
 *  typed into Settings could otherwise turn a refused send into Sent. "" when none may be asked. */
export function restBaseForLookup(afterRejection = false) {
  const trim = (url) => String(url || "").trim().replace(/\/+$/, "");
  const base = trim(getEndpoint("kaspaApi"));
  if (afterRejection && base.toLowerCase() !== trim(ENDPOINT_DEFAULTS.kaspaApi).toLowerCase()) return "";
  return base;
}
/** Whether a node's mempool answer really holds `id` (iOS 5.3, KaPay 5848fb0 verified mempool
 *  answers): never an orphan (it may never be mined), and when the answer names its transaction's
 *  id, that id must be the one asked about. */
export function mempoolAnswerHolds(answer, id) {
  const entry = answer?.mempoolEntry ?? answer?.entry ?? null;
  if (!entry) return false;
  if (entry.isOrphan === true) return false;
  const tx = entry.transaction ?? null;
  const named = tx?.verboseData?.transactionId ?? tx?.id ?? tx?.transactionId ?? null;
  if (named != null && String(named).toLowerCase() !== String(id).toLowerCase()) return false;
  return true;
}
/** One look for `id`: in a mempool, or accepted (REST API). `trustNode` false: the node's mempool
 *  isn't asked - after its rejection, or when it answered with another transaction's id, a mempool
 *  hit from that node proves nothing (iOS 5.3: the node that answered doesn't count). Desktop talks
 *  to one node, so only the REST API is left then. */
async function lookUpTransaction({ rpc, withRpc, id, afterRejection = false, trustNode = !afterRejection }) {
  if (trustNode) try {
    const lookup = async (activeRpc) => {
      if (typeof activeRpc?.getMempoolEntry !== "function") return null;
      return activeRpc.getMempoolEntry({ transactionId: id, includeOrphanPool: false, filterTransactionPool: false });
    };
    const entry = withRpc ? await withRpc(lookup, { retries: 0, label: "Mempool lookup" }) : await lookup(rpc);
    if (mempoolAnswerHolds(entry, id)) return true;
  } catch { /* not in this node's mempool (or no answer): ask the REST API */ }
  try {
    const base = restBaseForLookup(afterRejection);
    if (base && typeof fetch === "function") {
      // 8 s at most: this runs in a send's error path, and a hung server left the swipe on "Sending" (audit 2026-12-07 M17)
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(8_000) : undefined;
      const response = await fetch(`${base}/transactions/${id}?inputs=false&outputs=false&resolve_previous_outpoints=no`, { headers: { Accept: "application/json" }, cache: "no-store", signal });
      if (response.ok && (await response.json())?.is_accepted === true) return true;
    }
  } catch { /* unknown: treated as not found */ }
  return false;
}
/** Whether the network already has `txid`: in a mempool, or accepted (REST API). `afterRejection`:
 *  a node turned it down, so only a mempool or the built-in REST server counts (restBaseForLookup). */
export async function isTransactionKnown({ rpc = null, withRpc = null, txid, afterRejection = false, trustNode = !afterRejection } = {}) {
  const id = String(txid || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(ACCEPTANCE_RECHECK_MS);
    if (await lookUpTransaction({ rpc, withRpc, id, afterRejection, trustNode })) return true;
  }
  return false;
}

// A send a node may have received without ever answering, which the network doesn't have yet (iOS
// fdb32549, MESSAGING.md "When a send's outcome isn't known"). It may still land, so nothing should
// offer to send it again: the swipe-up screen shows "Not confirmed" with this message and only Done.
export const SEND_OUTCOME_UNKNOWN = "SEND_OUTCOME_UNKNOWN";
export const SEND_OUTCOME_UNKNOWN_MESSAGE = "This may have gone through, but the network didn't confirm it. Check your balance before sending again.";
export function sendOutcomeUnknownError(txid) {
  const error = new Error(SEND_OUTCOME_UNKNOWN_MESSAGE);
  error.code = SEND_OUTCOME_UNKNOWN;
  error.txid = txid;
  return error;
}
// A send is built again at the swipe, from the coins of that moment (iOS d23e6f7a / KaPay 1652437
// checkFeeAgainstReview). If they changed since the Review - another send spent one, a coin
// arrived - it can pick other coins and pay more: then nothing is sent, and the Review works its
// fee out again. Within REVIEW_FEE_MARGIN_SOMPI of the Review's fee it still goes out.
export const SEND_FEE_CHANGED = "SEND_FEE_CHANGED";
export const REVIEW_FEE_MARGIN_SOMPI = 1_000n;
export function sendFeeChangedError(feeSompi) {
  const kas = sompiToKasText(BigInt(feeSompi));
  const error = new Error(`The network fee is now ${kas} ${KAS_UNIT}, more than the Review showed. Nothing was sent: check the new fee and swipe again.`);
  error.code = SEND_FEE_CHANGED;
  error.feeSompi = BigInt(feeSompi);
  return error;
}
/** Throws SEND_FEE_CHANGED when `paidSompi` is over the Review's `expectedFeeSompi` by more than the
 *  margin; no expectation (null) never throws. */
export function checkFeeAgainstReview(paidSompi, expectedFeeSompi) {
  if (expectedFeeSompi == null || paidSompi == null) return;
  let expected;
  try { expected = BigInt(expectedFeeSompi); } catch { return; }
  if (BigInt(paidSompi) > expected + REVIEW_FEE_MARGIN_SOMPI) throw sendFeeChangedError(paidSompi);
}
function sompiToKasText(sompi) {
  const whole = sompi / 100_000_000n;
  const frac = String(sompi % 100_000_000n).padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
/** A submit that reached a node and got no answer: a timeout or a dropped stream. A connection that
 *  was never open means no node saw it, and an error the node sent is its answer. */
export function isLostSubmitAnswer(error) {
  return isRpcConnectionError(error) && !/not connected/i.test(String(error?.message || error || ""));
}
const LOST_ANSWER_LOOKUPS = 6;
export const LOST_ANSWER_WAIT_MS = 3000;
/** Asks the network for longer than isTransactionKnown does, for one that's still on its way. */
async function confirmAfterLostAnswer({ rpc, withRpc, txid, log, waitMs = LOST_ANSWER_WAIT_MS, trustNode = true }) {
  const id = String(txid).trim().toLowerCase();
  for (let attempt = 0; attempt < LOST_ANSWER_LOOKUPS; attempt++) {
    await sleep(waitMs);
    if (await lookUpTransaction({ rpc, withRpc, id, trustNode })) return String(txid);
  }
  log(`Submit of ${txid} got no answer and the network doesn't have it yet: outcome unknown.`);
  throw sendOutcomeUnknownError(String(txid));
}
// Nodes are unauthenticated, so a "sent" answer is only a claim (KaPay 953b255). A transaction the
// network can't see a moment later goes out again in the background, in case the node that answered
// kept it to itself. It's the same transaction, so sending it again can't pay twice.
export const SUBMIT_RECHECK_MS = 5000;
const SUBMIT_RECHECKS = 2;
function resendIfUnseen({ rpc, withRpc, txid, resend, log, waitMs }) {
  let round = 0;
  const check = async () => {
    round += 1;
    try {
      // Desktop has one node, so a resend would go to the node that said "sent" anyway: its
      // mempool still decides here (iOS asks other nodes)
      if (await isTransactionKnown({ rpc, withRpc, txid })) return;
      log(`The network can't see ${txid} yet: sending it again.`);
      await resend();
    } catch { /* the first answer stands */ }
    if (round < SUBMIT_RECHECKS) schedule();
  };
  const schedule = () => { setTimeout(check, waitMs)?.unref?.(); };
  schedule();
}
// "Orphan where orphan is disallowed" (iOS 4eb492f, NodePoolService.submitTransaction): the
// inputs came from a node that already has their parent transaction (the UTXO query), but the
// node this submit reached hasn't caught up yet - a reaction or message sent right after the
// previous one, or a chained send's next transaction. The parent is given a moment to propagate
// and the SAME signed transaction is submitted once more; then the node is asked to hold it as an
// orphan until the parent arrives. Nothing is rebuilt here, so nothing can be paid twice.
export const ORPHAN_WAIT_MS = 1500;
/** Whether a submit error is the node's orphan rejection. */
export function isOrphanRejection(error) {
  return String(error?.message || error || "").toLowerCase().includes("orphan");
}
/** A rejection that decides the transaction itself (bad signature, low fee, too much mass): not one a
 *  node also gives when another node - the one whose answer was lost - already took and relayed this
 *  very transaction (in a mempool, accepted, its inputs spent by it, its parents not seen yet). Only
 *  a verdict cancels the lost-answer path (iOS d23e6f7a rejectionMayMeanAlreadyKnown, KaPay 1652437
 *  isVerdict, KaPlay 4922804). */
const NOT_A_VERDICT = ["already", "orphan", "double spend", "double-spend", "spent", "missing outpoint", "mempool", "memory pool"];
export function isVerdictRejection(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return !NOT_A_VERDICT.some((word) => message.includes(word));
}
/**
 * Submits through `submit(activeRpc, { allowOrphan })` (via `withRpc` when given) and returns the
 * transaction id. `submit` should pass `allowOrphan` on to `submitTransaction` (default false).
 * An orphan rejection waits `orphanWaitMs`, resubmits once, then submits allowing an orphan (see
 * above). On any other error, a transaction the network already has (`txid`, computed locally)
 * counts as sent, one a node may have received without answering ends in SEND_OUTCOME_UNKNOWN unless
 * a longer look finds it, and anything else is rethrown. A node's answer only counts if its id is
 * `txid`. Every submit in this file goes through here. `spends`: the "txid:index" keys of the coins
 * it spends, held back from the next builds once it went out. Not after an unknown outcome (iOS
 * 4f8e14bb, KaPay 2da5f4b, KaPost ee5ec98): a resend then builds on the same coins, so the network
 * can only take one of the two, where other coins would let both pay.
 */
// `marksUnknownOutcome` (K 46bde0ad, audit 2026-12-01-2 L3): only a send that moves money out remembers
// its coins after an unknown outcome. A message, a KaPost action or a Compound (a self-send) moves
// nothing out, so its coins never steer the next payment's pick (that refused payments as double spends).
export async function submitConfirmingAcceptance({ rpc = null, withRpc = null, submit, txid, spends = null, label = "Transaction broadcast", log = () => {}, escalateOrphan = true, orphanWaitMs = ORPHAN_WAIT_MS, lostAnswerWaitMs = LOST_ANSWER_WAIT_MS, recheckMs = SUBMIT_RECHECK_MS, marksUnknownOutcome = true }) {
  // held before the submit (iOS 5.3, KaPay 5848fb0): a send queued behind this one can't build on
  // these coins while the node is still answering
  const held = holdForSubmit(spends);
  let sent;
  try {
    sent = await submitConfirmingAcceptanceNow({ rpc, withRpc, submit, txid, label, log, escalateOrphan, orphanWaitMs, lostAnswerWaitMs, recheckMs });
  } catch (error) {
    // Not after an unknown outcome: a resend then builds on the same coins, so the network can only
    // take one of the two. After a refusal the coins are free again - unless the node said they
    // are already spent, which another send of ours may have done.
    // An unknown outcome also remembers them, so the next automatic pick leads with one (K
    // 5d9bb760 markUnknownOutcome, audit 2026-12-01 M1).
    if (error?.code === SEND_OUTCOME_UNKNOWN) { releaseHeld(held); if (marksUnknownOutcome) markUnknownOutcome(spends); }
    else releaseUnlessSpent(held, error);
    throw error;
  }
  noteSpentOutpoints(spends);
  return sent;
}
async function submitConfirmingAcceptanceNow({ rpc, withRpc, submit, txid, label, log, escalateOrphan = true, orphanWaitMs, lostAnswerWaitMs, recheckMs }) {
  let answerLost = false;
  // A node that rejected the transaction gave its verdict on it: the answer isn't lost even if
  // another node timed out, and "may have gone through" would be wrong (iOS 3942a5b7). Only a
  // verdict counts: "already in the mempool", orphan or spent-input answers say nothing about the
  // node that took it and timed out (iOS d23e6f7a, isVerdictRejection).
  let rejected = false;
  const submitOnce = async (allowOrphan) => {
    const run = async (activeRpc) => {
      try { return await submit(activeRpc, { allowOrphan }); }
      catch (error) {
        if (isLostSubmitAnswer(error)) answerLost = true;
        else if (!isRpcConnectionError(error) && isVerdictRejection(error)) rejected = true;
        throw error;
      }
    };
    const response = withRpc ? await withRpc(run, { retries: 1, label }) : await run(rpc);
    const returned = typeof response === "string" ? response : response?.transactionId;
    // an answer counts only with this transaction's id (K f5def5c8): an empty one is checked like a lost one
    return String(returned || "");
  };
  const checked = async (sent) => {
    if (!txid) return sent;
    if (sent.toLowerCase() !== String(txid).toLowerCase()) {
      log(`${label}: a node answered with ${sent} instead of ${txid}.`);
      // that node's mempool proves nothing now (iOS 5.3): only the REST API counts
      if (await isTransactionKnown({ rpc, withRpc, txid, trustNode: false })) return String(txid);
      return confirmAfterLostAnswer({ rpc, withRpc, txid, log, waitMs: lostAnswerWaitMs, trustNode: false });
    }
    resendIfUnseen({ rpc, withRpc, txid, resend: () => submitOnce(false), log, waitMs: recheckMs });
    return sent;
  };
  let sent;
  try {
    sent = await submitOnce(false);
  } catch (error) {
    if (isOrphanRejection(error)) {
      log(`${label}: the node called ${txid || "the transaction"} an orphan (its parent hasn't reached it yet); waiting ${orphanWaitMs}ms and submitting the same transaction again.`);
      await sleep(orphanWaitMs);
      try { return await checked(await submitOnce(false)); } catch (retryError) { if (retryError?.code === SEND_OUTCOME_UNKNOWN) throw retryError; /* still not there: let the node hold it */ }
      // A send that moves money never sits in a node's orphan pool (iOS 4f8e14bb escalateOrphan).
      if (escalateOrphan) try {
        const orphaned = await submitOnce(true);
        log(`${label}: ${String(orphaned).slice(0, 12)} submitted as an orphan: its parent hadn't reached that node yet.`);
        return await checked(orphaned);
      } catch (retryError) { if (retryError?.code === SEND_OUTCOME_UNKNOWN) throw retryError; /* fall through to the acceptance check with the original error */ }
    }
    // After a node's rejection (no answer lost), a REST "accepted" counts only from the built-in
    // server (iOS d23e6f7a isTransactionKnown(afterRejection:)).
    // After a node's verdict on it (not "already in the mempool" or a spent input), that node's
    // mempool proves nothing (iOS 5.3: two other sources; Desktop has one node, so REST only).
    if (txid && await isTransactionKnown({ rpc, withRpc, txid, afterRejection: !answerLost, trustNode: !rejected })) {
      log(`${label}: the submit reported "${error?.message || error}" but the network has ${txid}; treated as sent.`);
      return String(txid);
    }
    if (txid && answerLost && !rejected) return confirmAfterLostAnswer({ rpc, withRpc, txid, log, waitMs: lostAnswerWaitMs });
    throw error;
  }
  return checked(sent);
}

// --- What a send from here put on the network, kept a little while (K 5.6 SlowSends) -----------------------------
//
// A payment that isn't in a block after a while can have its fee raised: the same coins, the same outputs, a higher fee
// (submitTransactionReplacement). That needs the transaction as it went out, so each money-moving submit notes it here,
// as plain data, by its id. The newest 40 are kept, in memory only.
const submittedSnapshots = new Map();
const SUBMITTED_KEPT = 40;
const bigText = (value) => { try { return BigInt(value ?? 0).toString(); } catch { return "0"; } };
const scriptHexOf = (spk) => String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
/** An SDK transaction whose inputs carry their UTXO entries, as plain JSON-safe data; null when anything is missing. */
export function snapshotSdkTransaction(tx) {
  try {
    const inputs = [...(tx?.inputs || [])].map((input) => {
      const utxo = input?.utxo;
      const outpoint = input?.previousOutpoint;
      const address = utxo?.address ? String(utxo.address.toString ? utxo.address.toString() : utxo.address) : "";
      if (!utxo || !outpoint || !address) return null;
      return {
        txId: String(outpoint.transactionId).toLowerCase(), index: Number(outpoint.index),
        sompi: bigText(utxo.amount), address,
        script: scriptHexOf(utxo.scriptPublicKey), scriptVersion: Number(utxo.scriptPublicKey?.version ?? 0),
        blockDaaScore: bigText(utxo.blockDaaScore), isCoinbase: Boolean(utxo.isCoinbase),
      };
    });
    if (!inputs.length || inputs.some((input) => !input)) return null;
    const outputs = [...(tx?.outputs || [])].map((output) => ({ sompi: bigText(output?.value), script: scriptHexOf(output?.scriptPublicKey), scriptVersion: Number(output?.scriptPublicKey?.version ?? 0) }));
    const payload = tx?.payload;
    return {
      id: String(tx.id).toLowerCase(), version: Number(tx.version ?? 0),
      subnetworkId: String(tx.subnetworkId ?? "").toLowerCase(),
      payload: typeof payload === "string" ? payload.toLowerCase() : (payload ? hex(payload) : ""),
      inputs, outputs,
    };
  } catch { return null; }
}
/** Notes a transaction a send from here is submitting (before the submit: its answer may be lost). */
export function noteSubmittedTransaction(tx) {
  const snapshot = snapshotSdkTransaction(tx);
  if (!snapshot?.id) return;
  submittedSnapshots.delete(snapshot.id);
  submittedSnapshots.set(snapshot.id, snapshot);
  while (submittedSnapshots.size > SUBMITTED_KEPT) submittedSnapshots.delete(submittedSnapshots.keys().next().value);
  for (const listener of submittedListeners) { try { listener(snapshot); } catch { /* the listener's own problem */ } }
}
const submittedListeners = new Set();
/** Told of each noted transaction (the slow sends see one spending what a waiting one left over). */
export function onSubmittedTransaction(listener) { submittedListeners.add(listener); return () => submittedListeners.delete(listener); }
/** The noted transaction with this id, or null. */
export function submittedTransactionSnapshot(txid) {
  return submittedSnapshots.get(String(txid || "").toLowerCase()) || null;
}

// Coins reserved by scheduled KaPosts (KAPOSTS_INDEXER.md §5.10): a signed transaction waiting
// for its time depends on them, so every builder here leaves them alone. "txid:index" strings.
let reservedOutpoints = new Set();
export function setReservedOutpoints(list) {
  reservedOutpoints = new Set(Array.isArray(list) ? list.map(String) : []);
}
/** Whether any scheduled KaPost holds coins right now (K 5d9bb760 M3: a trade that can't read its
 *  address's coins is refused then, since K can't tell which address they're on). */
export function hasReservedOutpoints() { return reservedOutpoints.size > 0; }
export function excludeReservedUtxos(entries) {
  if (!reservedOutpoints.size) return entries;
  return (entries || []).filter((entry) => !reservedOutpoints.has(`${entry?.outpoint?.transactionId}:${entry?.outpoint?.index}`));
}
/** Why some of these coins ("txid:index" keys, as the node lists them at an address) can't be spent
 *  by code that picks its own coins (Trestly's swap, audit 2026-11-25 #31): "reserved" when a
 *  scheduled KaPost's signed transaction spends one, "held" when a send from here has just spent one
 *  and it isn't in a block yet; null when every coin is free. */
export function coinsInUseReason(keys, now = Date.now()) {
  const listed = new Set((keys || []).map((key) => String(key).toLowerCase()));
  for (const key of reservedOutpoints) if (listed.has(key.toLowerCase())) return "reserved";
  for (const [key, until] of justSpent) if (until > now && listed.has(String(key).toLowerCase())) return "held";
  return null;
}

/** The one coin an arena message spends (iOS builds every chess send with a single input): the
 *  largest coin that covers the amount plus a fee margin. Null when no single coin can. */
export function singleInputFor(entries, amountSompi, marginSompi = 300_000n) {
  const sorted = excludeCovenantUtxos(sanitizeUtxoEntries(entries)).sort(bySompiDesc);
  const pick = sorted.find((e) => utxoAmountSompi(e) >= amountSompi + marginSompi) || null;
  return pick ? [pick] : null;
}

/** The "txid:index" coins a transaction spends, from its inputs' previous outpoints (a WASM SDK
 *  Transaction, or its plain form). Unreadable inputs are left out; [] when there are none. */
export function transactionSpends(transaction) {
  let inputs = [];
  try { inputs = Array.from(transaction?.inputs || []); } catch { return []; }
  const keys = [];
  for (const input of inputs) {
    try {
      const outpoint = input?.previousOutpoint ?? input?.outpoint ?? null;
      const txid = outpoint?.transactionId;
      const index = outpoint?.index;
      if (txid != null && txid !== "" && index != null) keys.push(`${String(txid).toLowerCase()}:${Number(index)}`);
    } catch { /* an input the SDK can't read back: not held */ }
  }
  return keys;
}

/** "txid:index" keys from a coin-control list: "txid:index" strings, { transactionId, index }
 *  outpoints, or UTXO entries carrying an `outpoint`. Anything unreadable is dropped. */
export function outpointKeysFrom(list) {
  if (!Array.isArray(list)) return [];
  const keys = [];
  for (const item of list) {
    if (typeof item === "string") { if (item.includes(":")) keys.push(item); continue; }
    const outpoint = item?.outpoint || item;
    const txid = outpoint?.transactionId ?? outpoint?.transaction_id;
    const index = outpoint?.index;
    if (txid != null && index != null && txid !== "") keys.push(`${txid}:${index}`);
  }
  return keys;
}

/** A non-negative whole number of sompi as BigInt; anything else (missing, negative, NaN) is 0. */
export function extraFeeSompiFrom(value) {
  if (value == null || value === "") return 0n;
  try {
    const sompi = typeof value === "bigint" ? value : BigInt(Math.round(Number(value)));
    return sompi > 0n ? sompi : 0n;
  } catch {
    return 0n;
  }
}

// `manualUtxos` (iOS manualUtxos): coin control - an outpoint list ("txid:index" strings, outpoints
// or UTXO entries) the build may pick from; used when `selectedOutpoints` is not given. Null or
// empty = automatic selection, as before.
// `extraFeeSompi` (iOS extraFeeSompi): a priority fee in sompi paid on top of the minimum fee (the
// Fast / Priority / custom extra), added to `feeKas`. 0 = unchanged behaviour.
// `redeemScript` (iOS senderRedeemScript): a quantum-safe (KIP-22) source's redeem script, pushed
// after each signature and priced into the fee (see "Quantum-safe sources" below). Null = a plain
// Schnorr source, as before.
// `expectedFeeSompi` (iOS d23e6f7a expectedFeeSompi): the fee the Review showed. A send rebuilt here
// that would pay more (checkFeeAgainstReview) throws SEND_FEE_CHANGED before anything is signed.
// `changeIfEmptied` (K 46bde0ad, owner 2026-12-01: Manage Addresses only grows when you add an
// address): with no `changeAddress`, a regular source's change stays on it unless this send empties
// it (sendEmptiesSource); then `changeIfEmptied()` is asked for the fresh slot ({ address }, or null)
// and the send is built again with its change there. Called at most once per build, and only for a
// send that has change. The result (and an error after the build) says `sourceEmptied`, and
// `changeAddress` when the change went somewhere other than the source.
export async function sendKaspa({ kaspa, rpc, withRpc = null, privateKey, sourceAddress, destinationAddress, amountKas, feeKas = "0", payload = null, selectedOutpoints = null, manualUtxos = null, extraFeeSompi = 0, changeAddress = null, changeIfEmptied = null, singleInput = false, exactAmount = false, redeemScript = null, expectedFeeSompi = null, escalateOrphan = true, log = () => {} }) {
  const outpoints = selectedOutpoints && selectedOutpoints.length ? selectedOutpoints : outpointKeysFrom(manualUtxos);
  // Coin control never falls back to coins the person didn't pick (iOS IOS-012): a non-empty pick
  // that names no readable coin is refused, not sent as an automatic selection.
  if (!outpoints.length && Array.isArray(manualUtxos) && manualUtxos.length) {
    throw new Error("Selected UTXOs are no longer available - please reselect.");
  }
  const extraFee = extraFeeSompiFrom(extraFeeSompi);
  return enqueueSend(sourceAddress, () => sendKaspaWithUtxoRetry({ kaspa, rpc, withRpc, privateKey, sourceAddress, destinationAddress, amountKas, feeKas, extraFeeSompi: extraFee, payload, selectedOutpoints: outpoints.length ? outpoints : null, changeAddress, changeIfEmptied, singleInput, exactAmount, redeemScript, expectedFeeSompi, escalateOrphan, log }));
}

// Consolidate ("compound") every UTXO at `sourceAddress` into a single self-output with NO change,
// matching iOS's Compound UTXOs. A plain self-send that leaves a tiny change output gets rejected
// by Kaspa's KIP-9 storage-mass rule, so the transaction is assembled by hand with exactly one
// output of (total - fee); more than 80 coins are compounded in chunks of 80.
// `feeMultiplier`: the speed picked (Fast 2, Priority 5), which a chunked compound applies to each
// chunk's own floor, so it is priced on its own coins (KaPost 071e901 maxConsolidatableChunk).
// `destinationAddress` (K 5d9bb760, audit 2026-12-01 M2): where the coins go, the source itself by
// default. A quantum-safe source's compound puts its key on chain, so the app sends them to a fresh
// quantum-safe slot instead; that output script is a P2SH like the source's, so the fee holds.
export async function sweepAllToSelf({ kaspa, rpc, withRpc = null, privateKey, sourceAddress, destinationAddress = null, totalFeeSompi = null, feeMultiplier = 1, selectedOutpoints = null, redeemScript = null, log = () => {} }) {
  return enqueueSend(sourceAddress, () => sweepAllToSelfNow({ kaspa, rpc, withRpc, privateKey, sourceAddress, destinationAddress, totalFeeSompi, feeMultiplier, selectedOutpoints, redeemScript, log }));
}
// One all-schnorr-input transaction tops out near the standard mass ceiling around ~85 inputs.
const MAX_INPUTS_PER_SWEEP = 80;
async function sweepAllToSelfNow({ kaspa, rpc, withRpc, privateKey, sourceAddress, destinationAddress = null, totalFeeSompi, feeMultiplier = 1, selectedOutpoints = null, redeemScript, log }) {
  const to = destinationAddress ? validateMainnetAddress(destinationAddress) : sourceAddress;
  let entries = await fetchUtxoEntries({ rpc, withRpc, sourceAddress, label: "Compound UTXO fetch" });
  if (!entries || entries.length === 0) throw new Error("No UTXOs to compound.");
  requireSigningScriptFor(entries, redeemScript);
  entries = excludeReservedUtxos(entries);
  if (entries.length === 0) throw new Error("Every coin is reserved by a scheduled post.");
  // Coin Control: only the coins picked are combined (KaPay 2da5f4b). Not on a quantum-safe source:
  // every coin goes, since a coin left there would sit behind the key this spend reveals (K
  // 5d9bb760 M2).
  if (selectedOutpoints?.length && !redeemScript) {
    const wanted = new Set(selectedOutpoints);
    entries = entries.filter((entry) => wanted.has(`${entry.outpoint?.transactionId}:${entry.outpoint?.index}`));
    if (entries.length === 0) throw new Error("Selected UTXOs are no longer available - please reselect.");
  }
  entries.sort(bySompiAsc);

  // Built by hand, never through the generator: asking it for (total - fee) left it a few
  // hundred sompi of change, which it dutifully emitted as a second output - and an output that
  // small has a KIP-9 storage mass far past the maximum, so every compound of a healthy balance
  // died with "Storage mass exceeds maximum". Exactly one output of (total - fee) per
  // transaction means no change can exist. Same approach as sendMaxKaspaNow below.
  const chunks = [];
  for (let i = 0; i < entries.length; i += MAX_INPUTS_PER_SWEEP) chunks.push(entries.slice(i, i + MAX_INPUTS_PER_SWEEP));
  const txids = [];
  for (const [index, chunk] of chunks.entries()) {
    const total = totalUtxoSompi(chunk);
    const draft = kaspa.createTransaction(chunk, [{ address: to, amount: total - (total / 20n) }], 0n);
    const floorFeeSompi = floorFeeSompiFor(kaspa, draft) ?? 0n;
    // The displayed policy fee is what the whole compound pays when it fits one transaction; a chunked compound pays its
    // share of it by coins, never under the chunk's own network floor at the speed picked. A custom fee was dropped for
    // the floor before (audit 2026-12-07 L13).
    const multiplier = BigInt(Math.max(1, Math.trunc(Number(feeMultiplier) || 1)));
    const share = totalFeeSompi != null ? BigInt(totalFeeSompi) * BigInt(chunk.length) / BigInt(entries.length) : 0n;
    let fee = chunks.length === 1 && totalFeeSompi != null ? BigInt(totalFeeSompi) : (share > floorFeeSompi * multiplier ? share : floorFeeSompi * multiplier);
    if (fee < floorFeeSompi) fee = floorFeeSompi;
    const amount = total - fee;
    if (amount <= 0n) throw new Error("Balance too low to compound after network fees.");
    const tx = kaspa.createTransaction(chunk, [{ address: to, amount }], 0n);
    const signed = signSdkTransaction(kaspa, tx, privateKey, redeemScript);
    const submit = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: signed, allowOrphan });
    let txid;
    try {
      // a self-send moves nothing out: its coins don't steer the next pick (K 46bde0ad L3)
      txid = await submitConfirmingAcceptance({ rpc, withRpc, submit, txid: signed.id, spends: chunk.map(outpointKeyOf), label: "Compound broadcast", log, marksUnknownOutcome: false });
    } catch (error) {
      // Earlier chunks already went out: say so, and never let a retry compound them again.
      if (txids.length) { error.submittedTxids = [...txids]; error.message = `${error.message} (${txids.length} of ${chunks.length} compound transactions were sent)`; }
      throw error;
    }
    txids.push(txid);
    log(`Compound txid (${index + 1}/${chunks.length}):`, txid);
  }
  return { txids };
}

// True "Max" send to a recipient: probe the exact fee for spending every input, then send
// exactly (total - totalFee) with the difference over the base fee paid as priority — so the
// generator emits a SINGLE output and folds any sub-dust remainder into the fee. A near-max
// amount sent through the normal path can't work: whatever tiny remainder is left becomes a
// dust change output, and Kaspa's KIP-9 storage-mass rule rejects the transaction (the same
// reason sweepAllToSelf above is a two-pass exact sweep). `totalFeeSompi` is the UI's
// displayed policy fee; it is clamped up to the generator's own base fee if too low.
//
// Options shared by sendMaxKaspa, sendMaxWithPayload and estimateMaxSend (audits DSK-042, DSK-043):
// - `selectedOutpoints` / `manualUtxos`: coin control (as sendKaspa); otherwise every coin the
//   address holds that no scheduled KaPost reserves.
// - fee: `totalFeeSompi` (a displayed total, raised to the network floor when below it), else the
//   network floor for this exact shape (all inputs, one output, the payload) + `extraFeeSompi`.
// - `payload`: carried by the one output's transaction (a chat payment's kchat:1:pay:). A payload
//   that states the amount must be built for `expectedAmountSompi`.
// - pin ("send exactly what's shown"): `expectedOutpoints` is the exact coin set Max was computed
//   from, and `expectedAmountSompi` the amount the person saw. A different coin set, or a fee that
//   no longer fits (total - expected below the fee, or above it by more than
//   MAX_PIN_FEE_SLACK_SOMPI), throws a MAX_AMOUNT_CHANGED error carrying the new plan and nothing
//   is sent. Within the slack the shown amount is sent and those few sompi go to the fee.
export const MAX_SEND_INPUT_LIMIT = 80;
// A few bytes of payload or address script at the 100 sompi/gram floor (a payload byte is ~200
// sompi, an address-script byte ~1100): far below any fee-tier step.
export const MAX_PIN_FEE_SLACK_SOMPI = 5000n;
export const MAX_AMOUNT_CHANGED = "maxAmountChanged";
export const MAX_AMOUNT_CHANGED_MESSAGE = "The available amount changed. Check the new amount and slide again.";
const TOO_MANY_COINS_FOR_MAX = "Too many coins for one transaction. Run Compound UTXOs first, then send Max.";
const outpointKeyOf = (entry) => `${entry?.outpoint?.transactionId}:${entry?.outpoint?.index}`;

/** The coins a Max send spends from the address's sanitized entries: reserved coins dropped, then
 *  narrowed to the coin-control pick when there is one. Without a pick, an address holding more
 *  coins than one transaction can spend sends its largest MAX_SEND_INPUT_LIMIT (iOS 3942a5b7
 *  oneTransactionChunk): Max is what one transaction can carry, not the whole balance. Throws when
 *  nothing is left. */
export function maxSendEntries(entries, selectedOutpoints = null) {
  let list = Array.isArray(entries) ? [...entries] : [];
  if (list.length === 0) throw new Error("No UTXOs to send.");
  list = excludeReservedUtxos(list);
  if (list.length === 0) throw new Error("Every coin is reserved by a scheduled post.");
  // A quantum-safe source spends every coin, up to the input cap, whatever coin control picked
  // (K 5d9bb760 quantumSourceCoins, audit 2026-12-01 M2).
  if (isQuantumSourceEntries(list)) return quantumSourceEntries(list).sort(bySompiAsc);
  if (selectedOutpoints && selectedOutpoints.length) {
    const wanted = new Set(selectedOutpoints);
    list = list.filter((entry) => wanted.has(outpointKeyOf(entry)));
    if (list.length === 0) throw new Error("The selected coins are no longer available.");
  } else if (list.length > MAX_SEND_INPUT_LIMIT) {
    // the largest, led by an unknown-outcome send's coin so it is among them (K 5d9bb760, M1)
    list = ledByUnknownOutcome(list.sort(bySompiDesc)).slice(0, MAX_SEND_INPUT_LIMIT);
  }
  return list.sort(bySompiAsc);
}

/** Whether these coins are a quantum-safe (KIP-22, P2SH) source's. */
export function isQuantumSourceEntries(entries) {
  return (entries || []).some((entry) => isP2shScript(entry?.scriptPublicKey));
}
/** The coins a hot-wallet quantum-safe source's transaction spends (K 5d9bb760
 *  KasiaTransactionBuilder.quantumSourceCoins, audit 2026-12-01 M2; Cold Storage's ui/kspt.js
 *  quantumSourceCoins): every one of them, up to one transaction's input cap - the spend puts the
 *  address's key on chain, and a coin left there would sit behind a public key. Largest first, a
 *  coin an unknown-outcome send spent leading. Coins past the cap stay; the Review says so
 *  (quantumCoinsLeftBehind). */
export function quantumSourceEntries(entries) {
  return ledByUnknownOutcome([...(entries || [])].sort(bySompiDesc)).slice(0, MAX_SEND_INPUT_LIMIT);
}
/** How many of a quantum-safe source's coins one transaction can't carry (K 5d9bb760
 *  SendFeeEstimate.coinsLeftBehind). */
export function quantumCoinsLeftBehind(entries) {
  return Math.max(0, (entries || []).length - MAX_SEND_INPUT_LIMIT);
}

/** The "txid:index" coins a Max send from `entries` (a balance read) would spend right now, by
 *  the send's own rules: just-spent coins left out, then maxSendEntries (reserved coins dropped,
 *  the coin-control pick or the largest MAX_SEND_INPUT_LIMIT). The app compares a pinned Max with
 *  it before a bubble is written. Empty when nothing is left. */
export function maxSendOutpointKeys(entries, selectedOutpoints = null, now = Date.now()) {
  const picked = selectedOutpoints && selectedOutpoints.length ? selectedOutpoints.map(String) : null;
  try { return maxSendEntries(excludeCovenantUtxos(excludeJustSpentUtxos(sanitizeUtxoEntries(entries), now)), picked).map(outpointKeyOf); }
  catch { return []; }
}

/**
 * The exact single-output Max for `entries` (already chosen): no change can exist, so nothing is
 * left for KIP-9 to reject. Pure and synchronous: the same numbers the send uses.
 * Returns { entries, outpoints, totalSompi, floorFeeSompi, feeSompi, amountSompi }.
 */
export function planMaxSend({ kaspa, entries, destinationAddress, payload = null, totalFeeSompi = null, extraFeeSompi = 0 }) {
  const chosen = [...(entries || [])].sort(bySompiAsc);
  if (chosen.length === 0) throw new Error("No UTXOs to send.");
  // One all-schnorr-input transaction tops out near the standard mass ceiling around ~85
  // inputs; the generator would split into a chain, but a max send must be a single tx.
  if (chosen.length > MAX_SEND_INPUT_LIMIT) throw new Error(TOO_MANY_COINS_FOR_MAX);
  const total = totalUtxoSompi(chosen);
  const payloadArg = payload && payload.length ? payload : undefined;
  // The exact network-floor fee for this shape (all inputs, ONE output, the payload), measured on
  // a draft. Undefined means the mass is over the standard limit.
  const draft = kaspa.createTransaction(chosen, [{ address: destinationAddress, amount: total - (total / 20n) }], 0n, payloadArg);
  // Quantum-safe (KIP-22) coins are priced with their bigger signature script (iOS
  // signatureScriptSize: kip22SignatureScriptSize).
  const floorFeeSompi = floorFeeSompiFor(kaspa, draft);
  if (floorFeeSompi == null) throw new Error(TOO_MANY_COINS_FOR_MAX);
  let feeSompi;
  if (totalFeeSompi != null) {
    feeSompi = BigInt(totalFeeSompi);
    if (feeSompi < floorFeeSompi) feeSompi = floorFeeSompi;
  } else {
    feeSompi = floorFeeSompi + extraFeeSompiFrom(extraFeeSompi);
  }
  const amountSompi = total - feeSompi;
  if (amountSompi <= 0n) throw new Error("Balance too low after network fees.");
  return { entries: chosen, outpoints: chosen.map(outpointKeyOf), totalSompi: total, floorFeeSompi, feeSompi, amountSompi };
}

/** The error a pinned Max throws when what it would send is no longer what was shown. */
function maxAmountChangedError(plan) {
  const error = new Error(MAX_AMOUNT_CHANGED_MESSAGE);
  error.code = MAX_AMOUNT_CHANGED;
  error.amountSompi = plan.amountSompi;
  error.feeSompi = plan.feeSompi;
  error.outpoints = plan.outpoints;
  return error;
}

/** Checks a plan against the pin; returns { amountSompi, feeSompi } to send, or throws. */
export function applyMaxPin(plan, { expectedAmountSompi = null, expectedOutpoints = null } = {}) {
  if (expectedOutpoints != null) {
    const expected = new Set(outpointKeysFrom(expectedOutpoints));
    const same = expected.size === plan.outpoints.length && plan.outpoints.every((key) => expected.has(key));
    if (!same) throw maxAmountChangedError(plan);
  }
  if (expectedAmountSompi == null) return { amountSompi: plan.amountSompi, feeSompi: plan.feeSompi };
  const expected = BigInt(expectedAmountSompi);
  const fee = plan.totalSompi - expected;
  if (expected <= 0n || fee < plan.feeSompi || fee > plan.feeSompi + MAX_PIN_FEE_SLACK_SOMPI) throw maxAmountChangedError(plan);
  return { amountSompi: expected, feeSompi: fee };
}

function maxPickFrom(selectedOutpoints, manualUtxos) {
  const picked = selectedOutpoints && selectedOutpoints.length ? selectedOutpoints : outpointKeysFrom(manualUtxos);
  // Coin control never falls back to coins the person didn't pick (iOS IOS-012).
  if (!picked.length && Array.isArray(manualUtxos) && manualUtxos.length) {
    throw new Error("Selected UTXOs are no longer available - please reselect.");
  }
  return picked.length ? picked : null;
}

/**
 * Max without sending (the Max buttons): the address's coins fetched now, the same choice and fee
 * as the send. `payloadBytes` (a length) or `payloadFor(totalSompi)` stands in for a payload not
 * built yet. Returns the plan (without its entries) plus `availableSompi`, every unreserved coin
 * at the address.
 */
export async function estimateMaxSend({ kaspa, rpc, withRpc = null, sourceAddress, destinationAddress = null, selectedOutpoints = null, manualUtxos = null, payload = null, payloadBytes = 0, payloadFor = null, totalFeeSompi = null, extraFeeSompi = 0 }) {
  const picked = maxPickFrom(selectedOutpoints, manualUtxos);
  const fetched = await fetchUtxoEntries({ rpc, withRpc, sourceAddress, label: "Max estimate UTXO fetch" });
  const unreserved = excludeReservedUtxos(fetched);
  const availableSompi = totalUtxoSompi(unreserved);
  const entries = maxSendEntries(fetched, picked);
  // more coins than one transaction spends: the Max shown is its largest coins' (say so). A
  // quantum-safe source's pick doesn't count (it spends every coin, K 5d9bb760 M2), and the coins
  // past the cap stay behind its revealed key (coinsLeftBehind).
  const quantum = isQuantumSourceEntries(unreserved);
  const cappedAtInputLimit = (!picked || quantum) && unreserved.length > MAX_SEND_INPUT_LIMIT;
  const coinsLeftBehind = quantum ? quantumCoinsLeftBehind(unreserved) : 0;
  const length = Math.max(0, Number(payloadBytes) || 0);
  // `payloadFor(totalSompi)`: the payload built for the chosen coins' total (iOS prices a payment
  // payload with the whole balance as its amount: never shorter than the real one).
  let priced = payload || (length ? new Uint8Array(length) : null);
  if (!priced && typeof payloadFor === "function") priced = (await payloadFor(totalUtxoSompi(entries))) || null;
  const plan = planMaxSend({
    kaspa, entries,
    destinationAddress: validateMainnetAddress(destinationAddress || sourceAddress),
    payload: priced,
    totalFeeSompi, extraFeeSompi,
  });
  return {
    outpoints: plan.outpoints, totalSompi: plan.totalSompi, floorFeeSompi: plan.floorFeeSompi,
    feeSompi: plan.feeSompi, amountSompi: plan.amountSompi, inputCount: plan.outpoints.length, availableSompi,
    cappedAtInputLimit, coinsLeftBehind,
  };
}

export async function sendMaxKaspa(args) {
  return enqueueSend(args.sourceAddress, () => sendMaxKaspaNow(args));
}
/** sendMaxKaspa with a payload (a chat payment at Max): one output, no change, the payload on it. */
export async function sendMaxWithPayload(args) {
  if (!args?.payload) throw new Error("Payload is required for a pay-max-with-payload send.");
  return sendMaxKaspa(args);
}
async function sendMaxKaspaNow({ kaspa, rpc, withRpc = null, privateKey, sourceAddress, destinationAddress: rawDestination, totalFeeSompi = null, extraFeeSompi = 0, selectedOutpoints = null, manualUtxos = null, payload = null, expectedAmountSompi = null, expectedOutpoints = null, redeemScript = null, log = () => {} }) {
  // Like sendKaspaNow: only an address of the running network (IOS-003) - the script is built
  // from the payload alone, so the other network's address would pay this chain's script.
  const destinationAddress = validateMainnetAddress(rawDestination);
  const picked = maxPickFrom(selectedOutpoints, manualUtxos);
  // never back onto the key a quantum-safe source's spend reveals (K 5d9bb760 M2)
  if (redeemScript && destinationAddress === sourceAddress) throw new Error(QUANTUM_SELF_SEND_MESSAGE);
  const fetched = await fetchUtxoEntries({ rpc, withRpc, sourceAddress, label: "Max send UTXO fetch" });
  const entries = maxSendEntries(fetched, picked);
  requireSigningScriptFor(entries, redeemScript);

  // Built by hand, never through the generator: the output is exactly (total - fee), so no change
  // output can ever exist (the generator's own change/dust handling is what kept tripping KIP-9 on
  // near-max amounts). Mirrors the KNS reveal's manual-build approach.
  const plan = planMaxSend({ kaspa, entries, destinationAddress, payload, totalFeeSompi, extraFeeSompi });
  const { amountSompi: amount, feeSompi } = applyMaxPin(plan, { expectedAmountSompi, expectedOutpoints });
  const payloadArg = payload && payload.length ? payload : undefined;
  const tx = kaspa.createTransaction(plan.entries, [{ address: destinationAddress, amount }], 0n, payloadArg);
  const finalFloor = floorFeeSompiFor(kaspa, tx);
  if (finalFloor == null) throw new Error(TOO_MANY_COINS_FOR_MAX);
  if (finalFloor > feeSompi) throw new Error("Balance too low after network fees.");
  const signed = signSdkTransaction(kaspa, tx, privateKey, redeemScript);
  noteSubmittedTransaction(signed);
  const submit = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: signed, allowOrphan });
  // Max to its own address (a Compound) moves nothing out: an unknown outcome never marks its coins (K 46bde0ad L3;
  // K Extension audit 2026-12-05)
  const txid = await submitConfirmingAcceptance({ rpc, withRpc, submit, txid: signed.id, spends: plan.outpoints, label: "Max send broadcast", log, marksUnknownOutcome: destinationAddress !== sourceAddress });
  log("Max send txid:", txid, `(${plan.entries.length} input${plan.entries.length === 1 ? "" : "s"}, one output, fee ${feeSompi} sompi)`);
  return { txids: [txid], amountSompi: amount, feeSompi, outpoints: plan.outpoints };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Back-to-back self-sends (spamming chat/group messages) each spend the wallet's UTXO and
// create a change UTXO that the node's confirmed UTXO set doesn't reflect for a moment. The
// next queued send then finds no spendable UTXO (or tries to spend the just-spent one and the
// mempool rejects it as already-spent/orphan) until the change lands. These are TRANSIENT: a
// short wait + refetch succeeds. We retry ONLY on those UTXO-availability symptoms - never on a
// generic network error (withRpc already handles node failover) or a real "insufficient funds",
// and never after a tx was actually accepted (a returned result never reaches the retry). This
// makes rapid message sending reliable without needing full UTXO-chaining.
function isTransientUtxoError(error) {
  // Part of the send already went out (a chained send's earlier transaction): a retry would
  // rebuild and pay again.
  if (Array.isArray(error?.submittedTxids) && error.submittedTxids.length) return false;
  const m = String(error?.message || error || "").toLowerCase();
  return m.includes("no utxos") ||
    m.includes("insufficient") ||
    m.includes("already spent") ||
    m.includes("orphan") ||
    m.includes("outpoint") ||
    (m.includes("utxo") && m.includes("not found"));
}

async function sendKaspaWithUtxoRetry(params) {
  return retryOnTransientUtxo(() => sendKaspaNow(params), params.log);
}

async function retryOnTransientUtxo(run, log) {
  const maxAttempts = 5;
  const retryDelayMs = 1200;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientUtxoError(error)) throw error;
      // "insufficient" is asked again once (a change not landed yet); a real lack of funds said so after 5 tries and
      // about 5 seconds (audit 2026-12-07 L13)
      if (attempt >= 2 && String(error?.message || error || "").toLowerCase().includes("insufficient")) throw error;
      log?.(`Send attempt ${attempt} hit a transient UTXO state (${error.message}); retrying in ${retryDelayMs}ms.`);
      await sleep(retryDelayMs);
    }
  }
  throw lastError;
}

// A payload-carrying transaction back to the source address with exactly ONE output of
// (chosen inputs - fee) and no change: iOS KaChatTransactionBuilder.buildSavedHandshakeStashTx.
// Used for the self-stash recovery notes, which carry no amount of their own. Built by hand like
// sweepAllToSelf / sendMaxKaspa: the generator path (a 0.0001 KAS output plus change) leaves a
// tiny output whose KIP-9 storage mass is far over the limit (audit DSK-020). With a single output
// the storage mass is C/out - sum(C/in), which is nil when out is the inputs less a fee.
// Coins are taken largest first (iOS), one at a time until the fee is covered and the mass fits.
export async function sendPayloadToSelf({ kaspa, rpc, withRpc = null, privateKey, sourceAddress, payload, log = () => {} }) {
  if (!payload) throw new Error("Payload is required for a self-stash transaction.");
  return enqueueSend(sourceAddress, () => retryOnTransientUtxo(
    () => sendPayloadToSelfNow({ kaspa, rpc, withRpc, privateKey, sourceAddress, payload, log }),
    log,
  ));
}
async function sendPayloadToSelfNow({ kaspa, rpc, withRpc, privateKey, sourceAddress, payload, log }) {
  let entries = await fetchUtxoEntries({ rpc, withRpc, sourceAddress, label: "Self-stash UTXO refresh" });
  if (!entries || entries.length === 0) throw new Error("No UTXOs found. Fund the receive address first.");
  entries = excludeReservedUtxos(entries);
  if (entries.length === 0) throw new Error("Every coin is reserved by a scheduled post. Wait for it to go out, or cancel it in Posts > Scheduled.");
  return sendSelfPayloadFromEntries({ kaspa, rpc, withRpc, privateKey, sourceAddress, payload, entries, label: "Self-stash", log });
}

/**
 * A payload carried back to the sender's own address as ONE output of (chosen inputs - fee), no
 * change (iOS KaChatTransactionBuilder.buildContextualMessageTx / selectUtxosForContextualMessage,
 * and its group, public-chat and KaPosts self-spends). Coins are taken largest first, one at a
 * time, until the fee (plus any priority fee the person chose) is covered and the KIP-9 storage
 * mass fits: with a single output that mass is C/out - sum(C/in), nil when out is the inputs less
 * a fee. The old shape - a nominal 0.2 KAS output plus change, smallest coins first - left a tiny
 * change output whenever the wallet held small coins, and the node refused the whole message with
 * "Storage mass exceeds maximum". `useAll` spends exactly the given coins (coin control).
 */
async function sendSelfPayloadFromEntries({ kaspa, rpc, withRpc, privateKey, sourceAddress, payload, entries, prioritySompi = 0n, useAll = false, label = "Message", log = () => {} }) {
  const priority = BigInt(prioritySompi || 0n);
  // a coin of an unknown-outcome send goes in first (K 5d9bb760, M1)
  const sorted = ledByUnknownOutcome([...entries].sort(bySompiDesc));
  const chosen = [];
  let total = 0n;
  // the coins ran out of room (80 inputs, or the standard mass) before the fee was covered: the
  // balance may be plenty, just spread too thin for one transaction (iOS 5.3)
  let capped = false;
  for (let i = 0; i < sorted.length; i += 1) {
    if (chosen.length >= MAX_INPUTS_PER_SWEEP) { capped = true; break; }
    chosen.push(sorted[i]);
    total += utxoAmountSompi(sorted[i]) ?? 0n;
    if (useAll && i < sorted.length - 1) continue;
    // Fee for this exact shape (these inputs, one output, the payload). Undefined means the mass
    // is over the standard limit: take another coin.
    const draft = kaspa.createTransaction(chosen, [{ address: sourceAddress, amount: total - (total / 20n) }], 0n, payload);
    const draftFee = kaspa.calculateTransactionFee(NETWORK_ID, draft, 1);
    if (draftFee == null) { if (i === sorted.length - 1) capped = true; continue; }
    const fee = BigInt(draftFee) + priority;
    const amount = total - fee;
    if (amount <= 0n) continue;
    const tx = kaspa.createTransaction(chosen, [{ address: sourceAddress, amount }], 0n, payload);
    const finalFee = kaspa.calculateTransactionFee(NETWORK_ID, tx, 1);
    if (finalFee == null || BigInt(finalFee) > BigInt(draftFee)) continue;
    const signed = kaspa.signTransaction(tx, [signingKeyArg(privateKey)], true);
    const submit = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: signed, allowOrphan });
    // a message, not money: an unknown outcome doesn't steer the next payment (K 46bde0ad L3)
    const txid = await submitConfirmingAcceptance({ rpc, withRpc, submit, txid: signed.id, spends: chosen.map(outpointKeyOf), label: `${label} broadcast`, log, marksUnknownOutcome: false });
    log(`${label} txid:`, txid, `(${chosen.length} input${chosen.length === 1 ? "" : "s"}, one output, fee ${fee} sompi)`);
    return { txids: [txid], amountSompi: amount, feeSompi: fee };
  }
  if (!useAll && capped) throw new Error("This message needs too many coins for one transaction. Use Compound UTXOs on your chatting address, then try again.");
  throw new Error(useAll ? "The selected coins can't cover the network fee for this message." : "Balance too low to pay the network fee.");
}

// The SDK takes a private key as "a string or an instance of PrivateKey". The string form can
// never go stale, so a live key object is handed over as its hex; a dead one (freed, or minted
// by another module instance) cannot produce hex and goes through as-is for the SDK to judge.
function signingKeyArg(privateKey) {
  if (typeof privateKey === "string") return privateKey;
  try {
    const hex = privateKey?.__wbg_ptr ? String(privateKey.toString()) : "";
    return /^[0-9a-f]{64}$/i.test(hex) ? hex : privateKey;
  } catch {
    return privateKey;
  }
}

function describeKey(privateKey) {
  if (typeof privateKey === "string") return "key: hex string";
  if (!privateKey) return "key: missing";
  return `key: ${privateKey.constructor?.name || typeof privateKey} ptr=${privateKey.__wbg_ptr ?? "n/a"}`;
}

// --- Quantum-safe sources (KIP-22, iOS bba1b1e) ---------------------------------------------------
//
// A quantum-safe spending address is the P2SH of `<x-only key> OP_CHECKSIG` (engine/quantum.js).
// Spending one signs exactly as a plain Schnorr input does - the sighash covers the spent UTXO's
// (P2SH) scriptPublicKey, never the redeem script - and then pushes the redeem script after the
// signature: `<push 65: sig + SIGHASH_ALL> <push 34: redeem>`, 101 bytes (iOS signTransaction(
// redeemScript:), the KNS reveal's P2SH pattern). The SDK's own signer cannot do this (it finds keys
// by P2PK address and leaves a P2SH input unsigned, refusing as "partially signed"), so these inputs
// are signed one by one here, and every signed spend is checked offline before it may be submitted.
//
// Fees: the SDK prices every input with a 66-byte signature script. A KIP-22 input costs 35 bytes
// more, so every floor and estimate here adds that mass (iOS kip22SignatureScriptSize = 66 + 35) at
// the SDK's own rate.

/** K's fee rate (KaspaFeePolicy.minimumRelayFeePerGramSompi): 100 sompi a gram of fee mass, and the SDK generator's. */
const SDK_FEE_SOMPI_PER_GRAM = 100n;
const STANDARD_MASS_LIMIT = 100_000n;

/** The fee mass of an unsigned SDK transaction as K prices it (KaspaFeePolicy.minimumStandardFee): the heavier of compute
 *  mass and transient mass, never storage mass. Storage mass only has to fit under the standard limit; the SDK's
 *  calculateTransactionFee / calculateTransactionMass count it, so a 0.27 KAS output priced ~37,000 grams there against
 *  ~2,000 here, about 17 times K's fee (audit 2026-12-18). KIP-22 inputs at their bigger signature script. */
export function feeMassOfSdkTransaction(tx) {
  const { shape } = signedShapeOfSdkTransaction(tx);
  // the SDK's compute mass weighs each payload byte once more than its size does (measured: 1,624 grams with no payload,
  // +2 a byte), and the network takes that; the transient mass is twice the size
  const compute = txComputeMass(shape) + BigInt(shape.payloadLength || 0);
  const transient = estimatedTxSize(shape) * 2n;
  return (compute > transient ? compute : transient) + sdkTransactionKip22ExtraMass(tx);
}

/** The floor fee of an unsigned SDK transaction, as K iPhone pays it: 100 sompi a gram of its fee mass, never under the
 *  network's own floor (a sompi a gram of everything it weighs); null when its mass is over the standard limit. */
export function floorFeeSompiFor(kaspa, tx) {
  const raw = kaspa.calculateTransactionFee(NETWORK_ID, tx, 1);
  if (raw == null) return null;
  const extra = sdkTransactionKip22ExtraMass(tx);
  let mass = null;
  try { mass = BigInt(kaspa.calculateTransactionMass(NETWORK_ID, tx, 1)); } catch { mass = null; }
  if (mass == null) return BigInt(raw) + extra * SDK_FEE_SOMPI_PER_GRAM; // can't weigh it: as the SDK prices it
  if (mass + extra > STANDARD_MASS_LIMIT) return null;
  let feeMass = null;
  try { feeMass = feeMassOfSdkTransaction(tx); } catch { feeMass = null; }
  if (feeMass == null) return BigInt(raw) + extra * SDK_FEE_SOMPI_PER_GRAM;
  const fee = feeMass * SDK_FEE_SOMPI_PER_GRAM, networkFloor = mass + extra;
  return fee > networkFloor ? fee : networkFloor;
}

/** Coins at a P2SH address can only be spent with its redeem script, and a redeem script only
 *  spends its own P2SH: refused up front, before anything is built. */
function requireSigningScriptFor(entries, redeemScript) {
  const p2sh = (entries || []).some((entry) => isP2shScript(entry?.scriptPublicKey));
  if (!redeemScript) {
    if (p2sh) throw new Error("These coins are on a quantum-safe address and need its redeem script to be spent.");
    return;
  }
  const expected = hex(quantumScriptPublicKey(redeemScript));
  for (const entry of entries || []) {
    const spk = entry?.scriptPublicKey;
    const script = String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
    if (script !== expected) throw new Error("A coin at this address does not belong to its quantum-safe script.");
  }
}

function sdkPrivateKey(kaspa, privateKey) {
  if (privateKey instanceof kaspa.PrivateKey) return privateKey;
  return new kaspa.PrivateKey(String(signingKeyArg(privateKey)));
}

/** inputs - outputs of an SDK transaction whose inputs carry their UTXO entries. */
function sdkTransactionFeeSompi(tx) {
  let fee = 0n;
  for (const input of tx.inputs) fee += BigInt(input.utxo.amount);
  for (const output of tx.outputs) fee -= BigInt(output.value);
  return fee;
}

/** A signed KIP-22 spend must pay at least the SDK rate on its real compute mass: a fee left short
 *  by the 66-byte estimate is refused here rather than by the node. */
function assertKip22FeeCovers(tx) {
  const mass = signedSdkTransactionComputeMass(tx);
  if (sdkTransactionFeeSompi(tx) < mass * SDK_FEE_SOMPI_PER_GRAM) throw new Error("The network fee does not cover this quantum-safe transaction.");
}

/** Signs a hand-built SDK transaction: through the SDK for a plain source; for a quantum-safe one
 *  (`redeemScript`) every input gets the SDK's Schnorr signature with the redeem script pushed
 *  after it, then the whole spend is verified offline (engine/quantum.js verifyKip22Spend). */
export function signSdkTransaction(kaspa, tx, privateKey, redeemScript = null) {
  if (!redeemScript) return kaspa.signTransaction(tx, [signingKeyArg(privateKey)], true);
  const key = sdkPrivateKey(kaspa, privateKey);
  const inputs = [...tx.inputs];
  const scripts = inputs.map((_, i) => hex(kip22SignatureScript(kaspa.createInputSignature(tx, i, key, kaspa.SighashType.All), redeemScript)));
  tx.inputs = inputs.map((input, i) => { input.signatureScript = scripts[i]; return input; });
  if (typeof tx.finalize === "function") tx.finalize();
  verifyKip22Spend(tx, redeemScript);
  assertKip22FeeCovers(tx);
  return tx;
}

/** The generator's PendingTransaction, signed the same way: each input's SDK signature with the
 *  redeem script pushed after it (fillInput), then verified offline. */
export function signPendingKip22(kaspa, pending, privateKey, redeemScript) {
  const key = sdkPrivateKey(kaspa, privateKey);
  const count = [...pending.transaction.inputs].length;
  for (let i = 0; i < count; i += 1) {
    const signatureScript = kip22SignatureScript(pending.createInputSignature(i, key, kaspa.SighashType.All), redeemScript);
    pending.fillInput(i, hex(signatureScript));
  }
  const tx = pending.transaction;
  verifyKip22Spend(tx, redeemScript);
  assertKip22FeeCovers(tx);
  return tx;
}

/** The generator run for a quantum-safe source: the priority fee is raised by the KIP-22 inputs'
 *  extra mass (the generator priced them as plain Schnorr inputs) until it covers the coins it
 *  picks, at most a few passes. One transaction only: a chained send's earlier transactions would
 *  be priced short and their change returned to the revealed address. */
async function createKip22Transactions(kaspa, settings, prioritySompi) {
  let extra = 0n;
  for (let pass = 0; pass < 4; pass += 1) {
    const result = await kaspa.createTransactions({ ...settings, priorityFee: prioritySompi + extra });
    if (result.transactions.length !== 1) throw new Error("Too many coins for one transaction. Run Compound UTXOs first, then send.");
    const needed = sdkTransactionKip22ExtraMass(result.transactions[0].transaction) * SDK_FEE_SOMPI_PER_GRAM;
    if (needed <= extra) return result;
    extra = needed;
  }
  throw new Error("Could not price this quantum-safe transaction. Try again.");
}

async function sendKaspaNow({ kaspa, rpc, withRpc = null, privateKey, sourceAddress, destinationAddress, amountKas, feeKas = "0", extraFeeSompi = 0n, payload = null, selectedOutpoints = null, changeAddress = null, changeIfEmptied = null, singleInput = false, exactAmount = false, redeemScript = null, expectedFeeSompi = null, escalateOrphan = true, log = () => {} }) {
  const to = validateMainnetAddress(destinationAddress);
  const amount = String(amountKas ?? "").trim();
  // Exact sompi (engine/amounts.js, iOS IOS-010): "1,5" is 1.5 KAS, never NaN, and an absurd
  // amount is refused here rather than reaching the SDK, whose kaspaToSompi panics on it.
  const amountSompi = kasToSompi(amountKas);
  if (amountSompi == null || amountSompi <= 0n) throw new Error("Amount must be greater than 0.");
  const feeSompi = kasToSompi(feeKas || "0");
  if (feeSompi == null) throw new Error("The network fee is not a valid amount.");
  // The priority fee on top of the generator's own minimum: feeKas plus any extra in sompi.
  const prioritySompi = feeSompi + extraFeeSompiFrom(extraFeeSompi);

  // `listed`: every coin there, kUSDT and reserved ones too, for whether this send empties it
  const listing = await fetchUtxoListing({ rpc, withRpc, sourceAddress, label: "UTXO refresh" });
  const listed = listing.listed;
  let entries = listing.entries;
  if (!entries || entries.length === 0) throw new Error("No UTXOs found. Fund the receive address first.");
  entries = excludeReservedUtxos(entries);
  if (entries.length === 0) throw new Error("Every coin is reserved by a scheduled post. Wait for it to go out, or cancel it in Posts > Scheduled.");
  requireSigningScriptFor(entries, redeemScript);
  // Only money moving out remembers its coins after an unknown outcome (K 46bde0ad L3): a payload
  // that isn't a chat payment's (a handshake) is a message.
  const movesMoneyOut = to !== sourceAddress && (exactAmount || !payload);
  // A quantum-safe source spends every coin, up to one transaction's input cap: the spend puts its
  // key on chain, and a coin left there would sit behind it (K 5d9bb760 quantumSourceCoins, audit
  // 2026-12-01 M2). Coin control has no say, as in Cold Storage; built by hand below.
  if (redeemScript) {
    const quantumEntries = quantumSourceEntries(entries);
    const sent = await sendQuantumSourceNow({
      kaspa, rpc, withRpc, privateKey, sourceAddress, to, amountSompi, prioritySompi, payload,
      entries: quantumEntries, changeAddress, redeemScript, expectedFeeSompi, escalateOrphan, log,
    });
    // every coin it could take went, so the source is empty unless coins were left past the cap
    const spentOutpoints = quantumEntries.map(outpointKeyOf);
    return { ...sent, sourceEmptied: sendEmptiesSource(listed, spentOutpoints), spentOutpoints };
  }

  // Coin control: if the caller picked specific UTXOs, spend only those (mirrors
  // iOS's manualUtxos). An outpoint is keyed as "transactionId:index".
  if (selectedOutpoints && selectedOutpoints.length) {
    const wanted = new Set(selectedOutpoints);
    entries = entries.filter((entry) => {
      const outpoint = entry.outpoint || {};
      return wanted.has(`${outpoint.transactionId}:${outpoint.index}`);
    });
    if (entries.length === 0) throw new Error("None of the selected UTXOs are still available. Refresh and try again.");
  }
  // An arena message spends one coin when one can carry it, so the fee is the one-input fee
  // the label promised (mobile parity); a wallet of only small coins falls back to the usual pick.
  if (singleInput && !selectedOutpoints?.length) {
    const one = singleInputFor(entries, amountSompi);
    if (one) entries = one;
  }
  // A payload sent back to the sender's own address (a chat message, a group or public-chat
  // message, a KaPosts action): one output of (inputs - fee), largest coins first, as iOS builds
  // them - never the nominal amount plus a change output, which KIP-9 storage mass refuses when
  // the change comes out small. A chat payment (exactAmount), a quantum source and a send whose
  // change goes elsewhere keep the generator path.
  if (payload && to === sourceAddress && !exactAmount && !redeemScript && (!changeAddress || validateMainnetAddress(changeAddress) === sourceAddress)) {
    return sendSelfPayloadFromEntries({
      kaspa, rpc, withRpc, privateKey, sourceAddress, payload, entries,
      prioritySompi, useAll: Boolean(selectedOutpoints?.length), log,
    });
  }
  // The generator takes the coins in this order: largest first, as K's selectUtxosForPayment, so a send
  // spends as few coins as it can (audit 2026-12-18: a 1 TKAS gift took two small coins, ~1,100 grams more
  // than K); a coin of an earlier send whose outcome is unknown goes in first, so this send and that one
  // conflict and at most one lands (K 5d9bb760, M1).
  entries = ledByUnknownOutcome(entries.sort(bySompiDesc));

  if (payload) {
    const payloadKind = payload instanceof Uint8Array ? "Uint8Array" : typeof payload;
    const payloadLength = payload instanceof Uint8Array ? payload.length : String(payload).length;
    log("Payload:", payloadKind, payloadLength, "bytes/chars");
  }
  // iOS KaChatTransactionBuilder, after KIP-9: a wallet that holds a message's or handshake's
  // nominal amount but not a fee on top spends everything it has into ONE output of (total - fee).
  // A message is a self-spend and a handshake is recognised by payload, not by amount, so a
  // little under the nominal figure serves just as well - and it is the only way an account
  // funded by a 0.2 KAS handshake can ever answer it. Protocol sends only (self-spends and
  // payload-carrying sends); a plain payment keeps the strict path and its "insufficient funds".
  // A chat payment carries its (encrypted) payment payload too, but it must pay exactly what was
  // asked for, so `exactAmount` keeps it on the strict path.
  const protocolSend = !exactAmount && (to === sourceAddress || Boolean(payload));
  if (protocolSend && entries.length <= 80) {
    const totalSompi = totalUtxoSompi(entries);
    if (totalSompi >= amountSompi / 2n) {
      const draft = kaspa.createTransaction(entries, [{ address: to, amount: totalSompi - (totalSompi / 20n) }], 0n, payload || undefined);
      const floorFee = floorFeeSompiFor(kaspa, draft) ?? 0n;
      const totalFee = floorFee + prioritySompi;
      if (totalSompi < amountSompi + totalFee && totalSompi > totalFee) {
        const reduced = totalSompi - totalFee;
        checkFeeAgainstReview(totalFee, expectedFeeSompi);
        log(`Balance holds the amount but not the fee; sending ${reduced} sompi as one output (total minus fee).`);
        const tx = kaspa.createTransaction(entries, [{ address: to, amount: reduced }], 0n, payload || undefined);
        const signed = signSdkTransaction(kaspa, tx, privateKey, redeemScript);
        noteSubmittedTransaction(signed);
        const submitReduced = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: signed, allowOrphan });
        const txid = await submitConfirmingAcceptance({ rpc, withRpc, submit: submitReduced, txid: signed.id, spends: entries.map(outpointKeyOf), label: "Transaction broadcast", log, escalateOrphan, marksUnknownOutcome: movesMoneyOut });
        log("Broadcast txid:", txid);
        return { result: { summary: { reduced: true, amountSompi: reduced, feeSompi: totalFee } }, txids: [txid] };
      }
    }
  }

  // Change goes where the caller says (a fresh spending address when the primary spends, see
  // ui/app.js freshChangeForSpendingIndex) and otherwise back to the source. A quantum-safe source
  // never gets here without one when its rule asked for a fresh slot: the app throws
  // QUANTUM_CHANGE_UNAVAILABLE first (iOS da2c8e2, IOS-104).
  let changeTo = changeAddress ? validateMainnetAddress(changeAddress) : sourceAddress;
  log("Creating transaction from", sourceAddress, "to", to, "amount", amount, "KAS", changeTo !== sourceAddress ? `(change to ${changeTo})` : "");
  const buildWith = (list, change) => {
    const settings = {
      entries: list,
      outputs: [{ address: to, amount: amountSompi }],
      changeAddress: change,
      networkId: NETWORK_ID,
      ...(payload ? { payload } : {}),
    };
    return redeemScript
      ? createKip22Transactions(kaspa, settings, prioritySompi)
      : kaspa.createTransactions({ ...settings, priorityFee: prioritySompi });
  };
  // the fewest coins that pay it, largest first (K selectUtxosForPayment, withFewestCoins); coin control and a
  // quantum-safe source spend every coin given
  const build = (change) => (redeemScript || selectedOutpoints?.length
    ? buildWith(entries, change)
    : withFewestCoins(entries, amountSompi + prioritySompi, (list) => buildWith(list, change)).then((picked) => picked.result));
  let result;
  try {
    result = await build(changeTo);
  } catch (error) {
    // The generator takes the coins in order and stops once they cover the send; when the change
    // left is too small for KIP-9 storage mass it refuses, never trying another coin (0.2 KAS from a
    // 0.3 KAS coin with 9 KAS beside it). The coins are then picked as K iPhone picks them.
    if (redeemScript || !isStorageMassRefusal(error)) throw error;
    log("The generator refused this send's change (storage mass); picking the coins as K iPhone does.");
    return sendStorageSafeNow({
      kaspa, rpc, withRpc, privateKey, sourceAddress, to, amountSompi, prioritySompi, payload, entries, listed,
      changeTo, changeIfEmptied, expectedFeeSompi, escalateOrphan, movesMoneyOut, log,
    });
  }
  // A regular source keeps its change unless this send empties it (owner, 2026-12-01, K 46bde0ad):
  // then the change goes to a fresh slot that takes the source's place (the caller's). The Review
  // priced the same choice (estimateOnchainFeeDetail quantumChange "ifEmptied"). One transaction
  // with change only: a Max has nothing to move, and a chain can't put change elsewhere (below).
  const spentBy = (built) => (built.transactions || []).flatMap(pendingSpends);
  if (typeof changeIfEmptied === "function" && changeTo === sourceAddress && result.transactions.length === 1
    && transactionsPayAddress(kaspa, result.transactions.map((pending) => pending?.transaction), sourceAddress) === true
    && sendEmptiesSource(listed, spentBy(result))) {
    const fresh = await changeIfEmptied();
    const freshAddress = fresh?.address ? validateMainnetAddress(fresh.address) : null;
    if (freshAddress && freshAddress !== sourceAddress) {
      try {
        const rebuilt = await build(freshAddress);
        if (rebuilt.transactions.length === 1) { result = rebuilt; changeTo = freshAddress; }
      } catch (error) {
        log("Change to the fresh address couldn't be built; it stays on the source:", String(error?.message || error));
      }
    }
  }
  log("Transaction summary:", result.summary);
  const sourceEmptied = sendEmptiesSource(listed, spentBy(result));
  const changeElsewhere = changeTo !== sourceAddress ? changeTo : null;
  // A send too big for one transaction comes back as a chain: the earlier "gathering" transactions
  // pay `changeAddress`, and the last one spends those coins. With change going anywhere but the
  // source (a fresh quantum-safe slot), the last one can't be signed with the source key - after the
  // earlier ones already went out, leaving the money on a slot nobody revealed (audit 2026-11-25
  // #1). Refused here, before anything is signed, as iOS refuses a send past its input cap.
  if (result.transactions.length > 1 && changeTo !== sourceAddress) throw chainNeedsCompoundError();
  // What this build pays (the generator's fees: network fee plus the priority fee, every chained
  // transaction included), against what the Review showed - before anything is signed.
  if (expectedFeeSompi != null) checkFeeAgainstReview(generatorFeesSompi(result), expectedFeeSompi);
  // Whether the send leaves change on a change address other than the source (K 9e6d97bf
  // changeLanded, KaspaRpcTransaction.pays(to:)): a send with no change (all of it, a Max) leaves
  // the fresh slot unrevealed, so no empty quantum address appears (owner, 2026-11-30). Set once the
  // transaction is built, on the result and on any error from here on; null when it can't be read
  // (the caller reveals then, as before).
  const changeLanded = changeTo !== sourceAddress
    ? transactionsPayAddress(kaspa, result.transactions.map((pending) => pending?.transaction), changeTo)
    : null;

  const txids = [];
  const signer = signingKeyArg(privateKey);
  for (const pending of result.transactions) {
    try {
      if (redeemScript) signPendingKip22(kaspa, pending, privateKey, redeemScript);
      else await pending.sign([signer]);
    } catch (error) {
      log("Signing failed:", describeKey(privateKey), String(error));
      // Earlier transactions of a chain already went out: say so, as a failed submit does (audit 2026-11-25 #1).
      if (txids.length) error.submittedTxids = [...txids];
      if (error && typeof error === "object" && error.changeLanded === undefined) error.changeLanded = changeLanded;
      if (error && typeof error === "object") { error.sourceEmptied ??= sourceEmptied; error.changeAddress ??= changeElsewhere; }
      throw error;
    }
    // pending.submit() never allows an orphan; the orphan-allowed resubmit sends the same signed
    // transaction through submitTransaction itself.
    const submitSignedTransaction = (activeRpc, { allowOrphan = false } = {}) => (allowOrphan
      ? activeRpc.submitTransaction({ transaction: pending.transaction, allowOrphan: true })
      : pending.submit(activeRpc));
    let localId = null;
    try { localId = pending.id ? String(pending.id) : null; } catch { localId = null; }
    noteSubmittedTransaction(pending.transaction);
    // its leftover going to a fresh address, noted before it goes out (K 63daa3ed)
    if (changeElsewhere && changeLanded !== false) tellOwnChange(localId, changeElsewhere);
    let txid;
    try {
      // Messages chain on their own change; of a money send only the later transactions of a chain may.
      txid = await submitConfirmingAcceptance({ rpc, withRpc, submit: submitSignedTransaction, txid: localId, spends: pendingSpends(pending), label: "Transaction broadcast", log, escalateOrphan: escalateOrphan || txids.length > 0, marksUnknownOutcome: movesMoneyOut });
    } catch (error) {
      // A chained send whose earlier transactions went out: never retried (that would pay again).
      if (txids.length) error.submittedTxids = [...txids];
      // one whose outcome isn't known may have landed, its change with it (K 9e6d97bf)
      if (error && typeof error === "object" && error.changeLanded === undefined) error.changeLanded = changeLanded;
      if (error && typeof error === "object") { error.sourceEmptied ??= sourceEmptied; error.changeAddress ??= changeElsewhere; }
      throw error;
    }
    txids.push(txid);
    log("Broadcast txid:", txid);
  }
  // `spentOutpoints`: this send's coins, so the app can read the source once more (K 46bde0ad S3)
  return { result, txids, changeLanded, sourceEmptied, changeAddress: changeElsewhere, spentOutpoints: spentBy(result) };
}

// --- A send the generator refuses for its change (KIP-9 storage mass) -----------------------------
//
// K iPhone KaChatTransactionBuilder.selectUtxosForPayment: coins largest first (a coin of an
// unknown-outcome send leading), one at a time, keeping the change whenever the transaction's storage
// mass allows it; change too small to stand (at most 0.1 KAS) folds into the fee only when no further
// coin keeps it; a bigger leftover that never fits is refused rather than given away.

const STORAGE_MASS_C = 1_000_000_000_000n;
/** 1,000,000 KAS: an output this big adds no storage mass, so a draft of them weighs its compute mass alone. */
const PRICING_OUTPUT_SOMPI = 100_000_000_000_000n;
/** KIP-9 storage mass within the standard limit (ui/kspt.js fitsStorageMass, without its imports). */
export function fitsStorageMassOf(inputs, outputs) {
  if (!outputs.length || !outputs.every((value) => value > 0n)) return false;
  const harmonic = (values) => values.reduce((sum, value) => sum + STORAGE_MASS_C / (value > 0n ? value : 1n), 0n);
  const relaxed = outputs.length === 1 || inputs.length === 1 || (outputs.length === 2 && inputs.length === 2);
  const sum = inputs.reduce((all, value) => all + value, 0n);
  const mean = inputs.length ? sum / BigInt(inputs.length) : 0n;
  const spent = relaxed ? harmonic(inputs) : BigInt(inputs.length) * (STORAGE_MASS_C / (mean > 0n ? mean : 1n));
  return harmonic(outputs) - spent <= STANDARD_MASS_LIMIT;
}
/** The generator's (and a node's) refusal of a transaction over the storage-mass limit. */
export function isStorageMassRefusal(error) {
  return /storage mass/i.test(String(error?.message || error || ""));
}
export const SMALL_SEND_MASS_MESSAGE = "This amount can't be sent from these coins without giving most of the change away as a network fee. Try a slightly larger amount, or compound this address first.";

/**
 * The coins and outputs of a send, picked as K iPhone picks them. `feeSompi` is everything the
 * transaction pays beyond its outputs (network fee, priority fee and any folded change); `foldedSompi`
 * the part of it that is folded change.
 */
export function planStorageSafeSend({ kaspa, entries, to, amountSompi, changeAddress, payload = null, prioritySompi = 0n }) {
  const amount = BigInt(amountSompi);
  const priority = BigInt(prioritySompi || 0n);
  const body = payload && payload.length ? payload : undefined;
  const sorted = ledByUnknownOutcome([...(entries || [])].sort(bySompiDesc));
  const chosen = [];
  let total = 0n;
  let folded = null;
  let blocked = false;
  let capped = false;
  // The generator's fee: 100 sompi a gram of compute mass. The SDK's calculateTransactionFee prices the heavier of
  // compute and storage mass, and a 0.2 KAS output's storage mass alone is ~50,000 grams (0.05 KAS); compute mass
  // doesn't depend on the amounts, so it is read off a draft whose outputs are big enough to have none.
  const feeFor = (outputs) => {
    const draft = kaspa.createTransaction(chosen, outputs.map((output) => ({ address: output.address, amount: PRICING_OUTPUT_SOMPI })), 0n, body);
    const floor = floorFeeSompiFor(kaspa, draft);
    return floor == null ? null : floor + priority;
  };
  for (const entry of sorted) {
    if (chosen.length >= MAX_INPUTS_PER_SWEEP) { capped = true; break; }
    chosen.push(entry);
    total += utxoAmountSompi(entry) ?? 0n;
    if (total <= amount) continue;
    const amounts = chosen.map((coin) => utxoAmountSompi(coin) ?? 0n);
    const withChange = feeFor([{ address: to, amount }, { address: changeAddress, amount: total - amount }]);
    // over the compute-mass limit: another coin only makes it heavier
    if (withChange == null) { capped = true; break; }
    if (total - amount >= withChange) {
      const change = total - amount - withChange;
      if (fitsStorageMassOf(amounts, [amount, change])) {
        // a coin added just to keep a few sompi of change must not cost more than them
        if (folded && folded.feeSompi <= withChange) return folded;
        return { entries: [...chosen], outputs: [{ address: to, amount }, { address: changeAddress, amount: change }], feeSompi: withChange, changeSompi: change, foldedSompi: 0n };
      }
    }
    const noChange = feeFor([{ address: to, amount }]);
    if (noChange != null && total - amount >= noChange) {
      const leftover = total - amount - noChange;
      if (leftover <= QUANTUM_MAX_FOLDED_CHANGE_SOMPI && fitsStorageMassOf(amounts, [amount])) {
        // not yet: another coin may keep it as change
        folded ??= { entries: [...chosen], outputs: [{ address: to, amount }], feeSompi: total - amount, changeSompi: 0n, foldedSompi: leftover };
      } else {
        blocked = true;
      }
    }
  }
  if (folded) return folded;
  if (blocked) throw new Error(SMALL_SEND_MASS_MESSAGE);
  if (capped && total > amount) throw chainNeedsCompoundError();
  throw new Error("Insufficient funds for payment");
}

/** A send built by hand from planStorageSafeSend: signed, checked against the Review's fee, submitted. */
async function sendStorageSafeNow({ kaspa, rpc, withRpc, privateKey, sourceAddress, to, amountSompi, prioritySompi, payload, entries, listed, changeTo, changeIfEmptied, expectedFeeSompi, escalateOrphan, movesMoneyOut, log }) {
  let plan = planStorageSafeSend({ kaspa, entries, to, amountSompi, changeAddress: changeTo, payload, prioritySompi });
  // the source's change goes to a fresh slot when this send empties it, as the generator path does
  if (typeof changeIfEmptied === "function" && changeTo === sourceAddress && plan.changeSompi > 0n
    && sendEmptiesSource(listed, plan.entries.map(outpointKeyOf))) {
    const fresh = await changeIfEmptied();
    const freshAddress = fresh?.address ? validateMainnetAddress(fresh.address) : null;
    if (freshAddress && freshAddress !== sourceAddress) {
      try {
        plan = planStorageSafeSend({ kaspa, entries, to, amountSompi, changeAddress: freshAddress, payload, prioritySompi });
        changeTo = freshAddress;
      } catch (error) {
        log("Change to the fresh address couldn't be built; it stays on the source:", String(error?.message || error));
      }
    }
  }
  checkFeeAgainstReview(plan.feeSompi, expectedFeeSompi);
  const spentOutpoints = plan.entries.map(outpointKeyOf);
  const sourceEmptied = sendEmptiesSource(listed, spentOutpoints);
  const changeElsewhere = changeTo !== sourceAddress ? changeTo : null;
  log("Creating transaction from", sourceAddress, "to", to, `(${plan.entries.length} input${plan.entries.length === 1 ? "" : "s"}, largest first)`,
    plan.foldedSompi > 0n ? `(change of ${plan.foldedSompi} sompi folded into the fee)` : "", changeElsewhere ? `(change to ${changeElsewhere})` : "");
  const tx = kaspa.createTransaction(plan.entries, plan.outputs, 0n, payload && payload.length ? payload : undefined);
  const changeLanded = changeElsewhere ? transactionsPayAddress(kaspa, [tx], changeElsewhere) : null;
  const tag = (error) => {
    if (error && typeof error === "object") {
      if (error.changeLanded === undefined) error.changeLanded = changeLanded;
      error.sourceEmptied ??= sourceEmptied;
      error.changeAddress ??= changeElsewhere;
    }
    return error;
  };
  let signed;
  try {
    signed = signSdkTransaction(kaspa, tx, privateKey, null);
  } catch (error) {
    log("Signing failed:", describeKey(privateKey), String(error));
    throw tag(error);
  }
  noteSubmittedTransaction(signed);
  const submit = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: signed, allowOrphan });
  // its leftover going to a fresh address, noted before it goes out (K 63daa3ed)
  if (changeElsewhere && changeLanded !== false) tellOwnChange(signed.id, changeElsewhere);
  let txid;
  try {
    txid = await submitConfirmingAcceptance({ rpc, withRpc, submit, txid: signed.id, spends: spentOutpoints, label: "Transaction broadcast", log, escalateOrphan, marksUnknownOutcome: movesMoneyOut });
  } catch (error) {
    throw tag(error);
  }
  log("Broadcast txid:", txid);
  return {
    result: { summary: { fees: plan.feeSompi, foldedChangeSompi: plan.foldedSompi, inputs: plan.entries.length } },
    txids: [txid], changeLanded, sourceEmptied, changeAddress: changeElsewhere, spentOutpoints,
  };
}

// --- A quantum-safe source's send (K 5d9bb760 M2) ----------------------------------------------
//
// Every coin goes in (quantumSourceEntries), so the generator - which stops at the coins it needs -
// can't build it: the transaction is assembled by hand, as Max and Compound are. The recipient gets
// the amount and the rest, less the fee, goes to the change address (a fresh quantum-safe slot).
// Change too small to stand as an output (KIP-9 storage mass) is added to the fee when it is at most
// QUANTUM_MAX_FOLDED_CHANGE_SOMPI (Cold Storage's ui/kspt.js MAX_FOLDED_CHANGE_SOMPI); a bigger one
// is refused rather than given away. The fee paid (inputs - outputs) is what the Review shows:
// estimateOnchainFeeDetail prices the same plan.
export const QUANTUM_MAX_FOLDED_CHANGE_SOMPI = 10_000_000n; // 0.1 KAS
export const QUANTUM_SMALL_CHANGE_MESSAGE = "This amount can't be sent from these coins without giving most of the change away as a network fee. Try a slightly larger amount, or compound this address first.";
const QUANTUM_TOO_MANY_COINS = "Too many coins for one transaction. Run Compound UTXOs first, then send.";
// A quantum-safe source sending to itself would put its coins back behind the key the spend reveals
// (the app sends those to a fresh slot, and Compound moves them there).
export const QUANTUM_SELF_SEND_MESSAGE = "This would put the coins back behind the key this send puts on chain. Use Compound UTXOs, which moves them to a new quantum-safe address.";

/**
 * The plan for a quantum-safe source's send over exactly `entries` (every one of them): returns
 * { entries, outputs, floorFeeSompi, feeSompi (inputs - outputs), changeSompi, foldedChangeSompi,
 * massGrams }. Pure and synchronous: the send and its estimate use the same numbers.
 */
export function planQuantumSourceSend({ kaspa, entries, destinationAddress, amountSompi, changeAddress, payload = null, prioritySompi = 0n }) {
  const coins = [...(entries || [])];
  if (!coins.length) throw new Error("No UTXOs found. Fund the receive address first.");
  if (coins.length > MAX_SEND_INPUT_LIMIT) throw new Error(QUANTUM_TOO_MANY_COINS);
  const amount = BigInt(amountSompi);
  if (amount <= 0n) throw new Error("Amount must be greater than 0.");
  const priority = BigInt(prioritySompi || 0n);
  const total = totalUtxoSompi(coins);
  if (total < amount) throw new Error("Insufficient funds");
  const payloadArg = payload && payload.length ? payload : undefined;
  // the fee mass K prices (compute or transient, never storage: feeMassOfSdkTransaction)
  const massOf = (tx) => {
    try { return feeMassOfSdkTransaction(tx); } catch { return 0n; }
  };
  // With change: its fee depends on the change itself (a smaller output weighs more in storage
  // mass), so it settles over a few passes.
  let fee = priority;
  for (let pass = 0; pass < 4; pass += 1) {
    const change = total - amount - fee;
    if (change <= 0n) break;
    const outputs = [{ address: destinationAddress, amount }, { address: changeAddress, amount: change }];
    const tx = kaspa.createTransaction(coins, outputs, 0n, payloadArg);
    const floor = floorFeeSompiFor(kaspa, tx);
    if (floor == null) break; // the change can't stand as an output (or the coins don't fit)
    if (floor + priority <= fee) {
      return { entries: coins, outputs, floorFeeSompi: floor, feeSompi: fee, changeSompi: change, foldedChangeSompi: 0n, massGrams: massOf(tx) };
    }
    fee = floor + priority;
  }
  // One output: exactly the amount, the rest to the fee.
  const outputs = [{ address: destinationAddress, amount }];
  const tx = kaspa.createTransaction(coins, outputs, 0n, payloadArg);
  const floor = floorFeeSompiFor(kaspa, tx);
  if (floor == null) throw new Error(QUANTUM_TOO_MANY_COINS);
  const rest = total - amount;
  if (rest < floor + priority) throw new Error("Insufficient funds");
  const folded = rest - floor - priority;
  if (folded > QUANTUM_MAX_FOLDED_CHANGE_SOMPI) throw new Error(QUANTUM_SMALL_CHANGE_MESSAGE);
  return { entries: coins, outputs, floorFeeSompi: floor, feeSompi: rest, changeSompi: 0n, foldedChangeSompi: folded, massGrams: massOf(tx) };
}

async function sendQuantumSourceNow({ kaspa, rpc, withRpc, privateKey, sourceAddress, to, amountSompi, prioritySompi, payload, entries, changeAddress, redeemScript, expectedFeeSompi, escalateOrphan, log }) {
  const changeTo = changeAddress ? validateMainnetAddress(changeAddress) : sourceAddress;
  // Never anything back onto the key this spend reveals (IOS-104): the app sends a quantum-safe
  // source's change, and a send to itself, to a fresh quantum-safe slot (K 5d9bb760).
  if (to === sourceAddress) throw new Error(QUANTUM_SELF_SEND_MESSAGE);
  const plan = planQuantumSourceSend({ kaspa, entries, destinationAddress: to, amountSompi, changeAddress: changeTo, payload, prioritySompi });
  if (plan.changeSompi > 0n && changeTo === sourceAddress) throw new Error(QUANTUM_CHANGE_UNAVAILABLE);
  // what this build pays (folded change included) against what the Review showed
  checkFeeAgainstReview(plan.feeSompi, expectedFeeSompi);
  log("Creating quantum-safe transaction from", sourceAddress, "to", to, `(${plan.entries.length} input${plan.entries.length === 1 ? "" : "s"}, every coin)`, changeTo !== sourceAddress ? `(change to ${changeTo})` : "");
  const tx = kaspa.createTransaction(plan.entries, plan.outputs, 0n, payload && payload.length ? payload : undefined);
  const changeLanded = changeTo !== sourceAddress ? transactionsPayAddress(kaspa, [tx], changeTo) : null;
  let signed;
  try {
    signed = signSdkTransaction(kaspa, tx, privateKey, redeemScript);
  } catch (error) {
    log("Signing failed:", describeKey(privateKey), String(error));
    if (error && typeof error === "object" && error.changeLanded === undefined) error.changeLanded = changeLanded;
    throw error;
  }
  noteSubmittedTransaction(signed);
  const submit = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: signed, allowOrphan });
  // its leftover going to a fresh address, noted before it goes out (K 63daa3ed)
  if (changeTo !== sourceAddress && changeLanded !== false) tellOwnChange(signed.id, changeTo);
  let txid;
  try {
    txid = await submitConfirmingAcceptance({ rpc, withRpc, submit, txid: signed.id, spends: plan.entries.map(outpointKeyOf), label: "Transaction broadcast", log, escalateOrphan });
  } catch (error) {
    // one whose outcome isn't known may have landed, its change with it (K 9e6d97bf)
    if (error && typeof error === "object" && error.changeLanded === undefined) error.changeLanded = changeLanded;
    throw error;
  }
  log("Broadcast txid:", txid);
  return {
    result: { summary: { fees: plan.feeSompi, foldedChangeSompi: plan.foldedChangeSompi, inputs: plan.entries.length } },
    txids: [txid],
    changeLanded,
  };
}

/** Whether any output of these SDK transactions pays `address`, by script (K 9e6d97bf
 *  KaspaRpcTransaction.pays(to:): e.g. whether a send left change on its change address at all).
 *  True / false; null when the address or an output can't be read, so a caller never takes an
 *  unreadable answer for "no change". */
export function transactionsPayAddress(kaspa, transactions, address) {
  let target;
  try {
    const spk = kaspa.payToAddressScript(String(address || "").trim());
    target = String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
  } catch { return null; }
  if (!target) return null;
  try {
    let read = false;
    for (const tx of transactions || []) {
      for (const output of tx?.outputs || []) {
        const spk = output?.scriptPublicKey;
        const script = String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
        if (!script) return null;
        read = true;
        if (script === target) return true;
      }
    }
    return read ? false : null;
  } catch { return null; }
}


// A send that needs more coins than one transaction holds while its change goes to another address
// (audit 2026-11-25 #1): nothing was signed or sent; compounding the address first lets it go out
// as one transaction. noRetry: trying again can't help until the coins are compounded.
export const SEND_NEEDS_COMPOUND = "SEND_NEEDS_COMPOUND";
export const SEND_NEEDS_COMPOUND_MESSAGE = "This send needs more coins than one transaction can hold. Nothing was sent. Use Compound UTXOs on this address (Manage Addresses), then send again.";
function chainNeedsCompoundError() {
  const error = new Error(SEND_NEEDS_COMPOUND_MESSAGE);
  error.code = SEND_NEEDS_COMPOUND;
  error.noRetry = true;
  return error;
}

/** What a generator result pays in all (summary.fees, else each pending transaction's feeAmount);
 *  null when it can't be read. */
function generatorFeesSompi(result) {
  try {
    const fees = result?.summary?.fees;
    if (fees != null) return BigInt(fees);
    let total = 0n;
    for (const pending of result?.transactions || []) total += BigInt(pending.feeAmount);
    return total;
  } catch { return null; }
}

/** The "txid:index" keys of the coins a generator's pending transaction spends; none if unreadable. */
function pendingSpends(pending) {
  try { return (pending.getUtxoEntries() || []).map(outpointKeyOf); } catch { return []; }
}

// Builds (but never signs or submits) a representative transaction to read
// its real, SDK-calculated network fee back out of the generator summary —
// used for the composer's "Show Fee Estimate" preference. payloadBytes is an
// estimate of the real Kasia COMM payload's byte length for the draft text,
// since mass (and therefore fee) scales with payload size.
// Builds the representative tx and returns { feeSompi, massGrams } from the generator summary.
// `destinationAddress` (optional): the recipient, so its output script is priced as the send's will
// be (the fee shown is the fee paid, iOS 4922804); without one, or an unreadable one, the source.
// A stand-in quantum-safe (P2SH) address: every P2SH output script is the same 35 bytes, so the
// change output of a send whose change goes to a fresh quantum-safe slot is priced right without
// knowing (or reserving) that slot yet.
let quantumChangeStandIn = null;
function quantumChangeStandInAddress() {
  if (!quantumChangeStandIn) {
    try { quantumChangeStandIn = String(quantumAddressForRedeem(new Uint8Array([0x51]))); } catch { quantumChangeStandIn = null; }
  }
  return quantumChangeStandIn;
}

// `quantumChange`: the send puts its change on a fresh quantum-safe address. That output is longer
// than the source's own, and pricing it as the source's left the estimate 1,100 sompi short, so the
// send refused itself with SEND_FEE_CHANGED every time (audit 2026-11-13).
// `quantumChange: "ifEmptied"` (K 46bde0ad, owner 2026-12-01): a regular source's change stays on it
// unless the send empties it, then it goes to a fresh quantum-safe slot - the same choice the send
// makes (sendKaspa changeIfEmptied), so the fee shown is the fee paid. Priced with the change on the
// source first; when that spends every coin listed there, priced again with the stand-in.
/**
 * K's selectUtxosForPayment: the fewest coins that pay a send, largest first (`entries` already in that order, an
 * unknown-outcome send's coin leading). The SDK's generator takes a second coin even when the first covers the send
 * (a 0.2 KAS payment from a 5,000 KAS coin spent two, ~1,100 grams more than K; audit 2026-12-18), so it is handed only
 * as many as it needs: from the least that add up to `needSompi`, one more each time it answers "Insufficient funds".
 * Returns `{ result, entries }`: what `build(list)` built, and the coins it was given.
 */
export async function withFewestCoins(entries, needSompi, build) {
  let count = 1, sum = 0n;
  for (const entry of entries) { sum += BigInt(entry?.amount ?? 0n); if (sum >= needSompi || count >= entries.length) break; count += 1; }
  for (; count < entries.length; count += 1) {
    const list = entries.slice(0, count);
    try { return { result: await build(list), entries: list }; } catch (error) {
      if (!/insufficient funds/i.test(String(error?.message || error))) throw error;
    }
  }
  return { result: await build(entries), entries };
}

export async function estimateOnchainFeeDetail({ kaspa, rpc, withRpc = null, sourceAddress, destinationAddress = null, amountKas = "0.2", payloadBytes = 0, selectedOutpoints = null, singleInput = false, quantumChange = false, extraFeeSompi = 0n }) {
  // An amount that isn't one (or is past the supply) has no estimate, rather than a WASM panic.
  const amountSompi = kasToSompi(amountKas);
  if (amountSompi == null) return null;
  const listing = await fetchUtxoListing({ rpc, withRpc, sourceAddress, label: "Fee estimate UTXO refresh" });
  let entries = listing.entries;
  if (!entries || entries.length === 0) return null;
  // Coins a scheduled post already spends are off the table for the estimate, as for the send.
  entries = excludeReservedUtxos(entries);
  if (entries.length === 0) return null;
  // A quantum-safe source spends every coin, up to the input cap, whatever coin control picked (K
  // 5d9bb760 M2): priced on the send's own plan, any change too small to stand folded into the fee,
  // and the coins past the cap counted for the Review (coinsLeftBehind).
  if (isQuantumSourceEntries(entries)) {
    let to = sourceAddress;
    if (destinationAddress) {
      try { to = validateMainnetAddress(destinationAddress); } catch { to = sourceAddress; }
    }
    const plan = planQuantumSourceSend({
      kaspa, entries: quantumSourceEntries(entries), destinationAddress: to, amountSompi,
      // every P2SH output script is the same 35 bytes: the stand-in prices a fresh slot's change
      changeAddress: quantumChangeStandInAddress() || sourceAddress,
      payload: payloadBytes > 0 ? new Uint8Array(payloadBytes) : null,
    });
    // the network's fee and the folded change apart: a faster speed multiplies the fee, never the change (K Extension
    // audit 2026-12-05: the Review asked for amount + 2 x the rest)
    return { feeSompi: plan.feeSompi - plan.foldedChangeSompi, massGrams: plan.massGrams, coinsLeftBehind: quantumCoinsLeftBehind(entries), foldedChangeSompi: plan.foldedChangeSompi };
  }
  // Coin control: estimate against exactly the chosen UTXOs (matches iOS passing manualUtxos to
  // its fee estimate) so the fee reflects those inputs' mass, not an automatic selection.
  if (selectedOutpoints && selectedOutpoints.length) {
    const wanted = new Set(selectedOutpoints);
    entries = entries.filter((entry) => {
      const outpoint = entry.outpoint || {};
      return wanted.has(`${outpoint.transactionId}:${outpoint.index}`);
    });
    // Every picked coin is gone: the send's own error, never an automatic estimate for a send that
    // would then refuse to go (iOS d23e6f7a resolveReviewSelection).
    if (entries.length === 0) throw new Error("Selected UTXOs are no longer available - please reselect.");
  }
  if (singleInput && !selectedOutpoints?.length) {
    const one = singleInputFor(entries, amountSompi);
    if (one) entries = one;
  }
  // largest first, as the send takes them (K selectUtxosForPayment)
  entries = ledByUnknownOutcome(entries.sort(bySompiDesc));

  let to = sourceAddress;
  if (destinationAddress) {
    try { to = validateMainnetAddress(destinationAddress); } catch { to = sourceAddress; }
  }
  // What's added for speed needs coins too, as in the send: without it the Review named a fee the send then refused, over and
  // over, when the extra took one more coin. More than there is: priced without it.
  let extra = 0n;
  try { extra = BigInt(extraFeeSompi || 0n); } catch { extra = 0n; }
  if (extra < 0n || totalUtxoSompi(entries) < amountSompi + extra) extra = 0n;
  const pricedWith = (list, changeAddress) => kaspa.createTransactions({
    entries: list,
    outputs: [{ address: to, amount: amountSompi }],
    priorityFee: extra,
    changeAddress,
    networkId: NETWORK_ID,
    payload: new Uint8Array(Math.max(0, payloadBytes)),
  });
  // the fewest coins, as the send takes them (withFewestCoins); coin control prices exactly what was picked
  const priced = (changeAddress) => (selectedOutpoints?.length
    ? pricedWith(entries, changeAddress)
    : withFewestCoins(entries, amountSompi + extra, (list) => pricedWith(list, changeAddress)).then((picked) => picked.result));
  const ifEmptied = quantumChange === "ifEmptied";
  let result;
  const firstChange = (quantumChange && !ifEmptied && quantumChangeStandInAddress()) || sourceAddress;
  try {
    result = await priced(firstChange);
  } catch (error) {
    // the send then picks its coins as K iPhone does (sendStorageSafeNow): priced on that plan, its
    // folded change apart, as a quantum-safe source's is
    let plan = null;
    try {
      if (!isStorageMassRefusal(error)) throw error;
      plan = planStorageSafeSend({
        kaspa, entries, to, amountSompi, changeAddress: firstChange, prioritySompi: extra,
        payload: payloadBytes > 0 ? new Uint8Array(payloadBytes) : null,
      });
    } catch (refused) {
      // the extra is what it can't carry: the fee without it, so a slower speed can still be picked
      if (extra === 0n) throw refused;
      return estimateOnchainFeeDetail({ kaspa, rpc, withRpc, sourceAddress, destinationAddress, amountKas, payloadBytes, selectedOutpoints, singleInput, quantumChange });
    }
    let massGrams = 0n;
    try { massGrams = BigInt(kaspa.calculateTransactionMass(NETWORK_ID, kaspa.createTransaction(plan.entries, plan.outputs.map((output) => ({ address: output.address, amount: PRICING_OUTPUT_SOMPI })), 0n, payloadBytes > 0 ? new Uint8Array(payloadBytes) : undefined), 1)); } catch { massGrams = 0n; }
    return { feeSompi: plan.feeSompi - plan.foldedSompi - extra, massGrams, foldedChangeSompi: plan.foldedSompi };
  }
  if (ifEmptied && quantumChangeStandInAddress() && result.transactions?.length === 1
    && transactionsPayAddress(kaspa, result.transactions.map((pending) => pending?.transaction), sourceAddress) === true
    && sendEmptiesSource(listing.listed, result.transactions.flatMap(pendingSpends))) {
    try { result = await priced(quantumChangeStandInAddress()); } catch { /* the send keeps it on the source then too */ }
  }
  const feesSompi = result.summary?.fees;
  if (feesSompi == null) return null;
  // A quantum-safe (KIP-22) source's inputs carry 35 more signature-script bytes each than the
  // generator priced (iOS estimatePaymentFee(signatureScriptSize:)); the send pays that on top
  // (engine createKip22Transactions), so the estimate shows it too.
  let extraMass = 0n;
  if (entries.some((entry) => isP2shScript(entry?.scriptPublicKey))) {
    for (const pending of result.transactions || []) extraMass += sdkTransactionKip22ExtraMass(pending.transaction);
  }
  // The fee mass K prices, not the generator's summary.mass, which counts storage mass: a small output priced from it
  // paid up to ~17 times K's fee (audit 2026-12-18). The generator's own fee is already this.
  let massGrams = 0n;
  try { for (const pending of result.transactions || []) massGrams += feeMassOfSdkTransaction(pending.transaction); }
  catch { massGrams = result.summary?.mass != null ? BigInt(result.summary.mass) + extraMass : 0n; }
  return {
    feeSompi: BigInt(feesSompi) - extra + extraMass * SDK_FEE_SOMPI_PER_GRAM,
    massGrams,
  };
}

export async function estimateOnchainFee(opts) {
  const detail = await estimateOnchainFeeDetail(opts);
  return detail ? sompiToKaspaDisplay(opts.kaspa, detail.feeSompi) : null;
}

// Fee-rate policy matching iOS's KaspaFeePolicy.minimumRelayFeePerGramSompi (100 sompi a gram of fee mass: compute or
// transient, never storage). `massGrams` is that fee mass (estimateOnchainFeeDetail), so this is K's fee.
const POLICY_SOMPI_PER_GRAM = 100n;

// Estimate for the Send screen: returns the SDK's own base fee AND the policy fee (mass * 100),
// both as KAS strings. The UI shows the policy fee (like iOS) and pays the difference as a
// priority tip on top of the SDK's automatic base.
export async function estimateSendFeeDetail(opts) {
  const detail = await estimateOnchainFeeDetail(opts);
  if (!detail) return null;
  const policySompi = detail.massGrams * POLICY_SOMPI_PER_GRAM;
  const effectiveSompi = policySompi > detail.feeSompi ? policySompi : detail.feeSompi;
  return {
    sdkFeeKas: sompiToKaspaDisplay(opts.kaspa, detail.feeSompi),
    policyFeeKas: sompiToKaspaDisplay(opts.kaspa, effectiveSompi),
    // The same two figures as BigInt sompi, for screens that do fee arithmetic (the chat Send
    // KAS sheet's Fast / Priority / custom extra).
    sdkFeeSompi: detail.feeSompi,
    policyFeeSompi: effectiveSompi,
    // a quantum-safe source's coins one transaction can't carry (K 5d9bb760 M2): the Review names them
    coinsLeftBehind: detail.coinsLeftBehind || 0,
    // change too small to stand, which goes to the fee whatever the speed (a quantum-safe source)
    foldedChangeKas: sompiToKaspaDisplay(opts.kaspa, BigInt(detail.foldedChangeSompi || 0n)),
    foldedChangeSompi: BigInt(detail.foldedChangeSompi || 0n),
  };
}

export async function sendPayloadTransaction({
  kaspa,
  rpc,
  withRpc = null,
  privateKey,
  sourceAddress,
  destinationAddress,
  amountKas = "0.0001",
  feeKas = "0",
  payload,
  changeAddress = null,
  singleInput = false,
  log = () => {},
}) {
  if (!payload) throw new Error("Payload is required for a message transaction.");
  return sendKaspa({
    kaspa,
    rpc,
    withRpc,
    privateKey,
    sourceAddress,
    destinationAddress,
    amountKas,
    feeKas,
    payload,
    changeAddress,
    singleInput,
    log,
  });
}

// --- Multi Send (K 5.6 01fb2214 / 47463893 ChatService+MultiSend, KasiaTransactionBuilder.planMultiSend) -------------
// Kaspa from several of your own addresses to one place, in one transaction. Only as many of the picked addresses as the
// amount needs: quantum-protected ones first, each whole (its first spend puts its key on chain), then regular ones coin
// by coin, the Chatting Address last so it stays funded. The change is what's left of the last address, and goes back
// to it; a quantum one's goes to a fresh quantum slot (`changeGoesToFresh`). A coin of an earlier send whose outcome is
// unknown goes in first, so at most one of the two lands. The Review prices this plan and the swipe builds it again from
// the coins of that moment, refused when it would pay more.

/**
 * `sources`: `[{ address, isQuantum, isChatting, entries, unspendable }]` (each address's spendable coins now).
 * `amountSompi` null is Max. Returns `{ amount, coins: [{ entry, address }], change, changeOwner, changeGoesToFresh,
 * feeSompi (inputs - outputs), foldedSompi, isCapped, coinsLeftBehind, spentOutpoints }`.
 * `freshChangeAddress`: an address shaped as the fresh quantum slot, for pricing before one is claimed.
 */
export function planMultiSend({ kaspa, sources, amountSompi = null, recipientAddress, extraFeeSompi = 0n, freshChangeAddress }) {
  const sum = (entries) => entries.reduce((all, entry) => all + (utxoAmountSompi(entry) ?? 0n), 0n);
  const funded = (sources || []).filter((source) => source.entries?.length);
  if (!funded.length) throw new Error("No spendable UTXOs available");
  const extra = BigInt(extraFeeSompi || 0n);
  const amount = amountSompi == null ? null : BigInt(amountSompi);
  if (amount != null && amount <= 0n) throw new Error("Amount must be greater than 0.");
  const quantum = funded.filter((s) => s.isQuantum).sort((a, b) => (sum(b.entries) > sum(a.entries) ? 1 : sum(b.entries) < sum(a.entries) ? -1 : 0));
  const regular = funded.filter((s) => !s.isQuantum).sort((a, b) => (a.isChatting ? 1 : 0) - (b.isChatting ? 1 : 0) || (sum(b.entries) > sum(a.entries) ? 1 : sum(b.entries) < sum(a.entries) ? -1 : 0));
  let units = quantum.map((source) => ({ source, entries: quantumSourceEntries(source.entries) }));
  for (const source of regular) units.push(...[...source.entries].sort(bySompiDesc).map((entry) => ({ source, entries: [entry] })));
  const lead = unknownOutcomeLead(funded.flatMap((s) => s.entries));
  if (lead) {
    const at = units.findIndex((unit) => unit.entries.some((entry) => outpointKeyOf(entry).toLowerCase() === lead.toLowerCase()));
    if (at > 0) units.unshift(...units.splice(at, 1));
  }

  const used = [];
  let coinCount = 0;
  let total = 0n;
  let leftOut = false;
  const allEntries = () => used.flatMap((unit) => unit.entries);
  const feeFor = (amountOut, changeAddress) => {
    const outputs = [{ address: recipientAddress, amount: PRICING_OUTPUT_SOMPI }];
    if (changeAddress) outputs.push({ address: changeAddress, amount: PRICING_OUTPUT_SOMPI });
    const draft = kaspa.createTransaction(allEntries(), outputs, 0n, undefined);
    const floor = floorFeeSompiFor(kaspa, draft);
    return floor == null ? null : floor + extra;
  };
  // Whose the change is: the last address spent from, or, when the change is more than that one put in, one that put in
  // enough.
  const ownerOf = (change) => {
    const spent = new Map();
    for (const unit of used) spent.set(unit.source.address, (spent.get(unit.source.address) ?? 0n) + sum(unit.entries));
    const covers = (source) => (spent.get(source.address) ?? 0n) >= change;
    const last = used.at(-1)?.source;
    if (last && covers(last)) return last;
    const sourcesUsed = used.map((unit) => unit.source);
    return [...sourcesUsed].reverse().find((s) => !s.isQuantum && covers(s)) || [...sourcesUsed].reverse().find(covers) || null;
  };
  const changeAddressOf = (owner) => (owner && !owner.isQuantum ? owner.address : freshChangeAddress);
  const plan = (amountOut, change, owner, fee, folded) => {
    const quantumUsed = new Map(used.filter((u) => u.source.isQuantum).map((u) => [u.source.address, u.source]));
    const quantumSpent = used.filter((u) => u.source.isQuantum).reduce((n, u) => n + u.entries.length, 0);
    const behind = [...quantumUsed.values()].reduce((n, s) => n + s.entries.length + (s.unspendable || 0), 0) - quantumSpent;
    const coins = used.flatMap((unit) => unit.entries.map((entry) => ({ entry, address: unit.source.address })));
    return {
      amount: amountOut, coins, change,
      changeOwner: change > 0n ? owner?.address ?? null : null,
      changeGoesToFresh: change > 0n && owner?.isQuantum !== false,
      feeSompi: fee + folded, foldedSompi: folded, isCapped: leftOut,
      coinsLeftBehind: Math.max(0, behind),
      spentOutpoints: coins.map((coin) => outpointKeyOf(coin.entry)),
    };
  };

  let folded = null;
  let blockedByMass = false;
  for (const unit of units) {
    // enough already but for a little dust: never another quantum key on chain just to keep that
    if (folded && unit.source.isQuantum) continue;
    if (coinCount + unit.entries.length > MAX_SEND_INPUT_LIMIT) { leftOut = true; continue; }
    used.push(unit);
    coinCount += unit.entries.length;
    total += sum(unit.entries);
    if (amount == null || total <= amount) continue;
    const inputs = allEntries().map((entry) => utxoAmountSompi(entry) ?? 0n);
    // the change kept, whenever the network allows it
    const payer = ownerOf(total - amount) || used.at(-1)?.source;
    const withChange = feeFor(amount, changeAddressOf(payer));
    if (withChange != null && total - amount >= withChange) {
      const change = total - amount - withChange;
      if (change > 0n && fitsStorageMassOf(inputs, [amount, change])) {
        if (folded && folded.feeSompi <= withChange) return folded;
        return plan(amount, change, payer, withChange, 0n);
      }
    }
    // else only dust goes to the fee: another coin is tried first
    const noChange = feeFor(amount, null);
    if (noChange != null && total - amount >= noChange) {
      const rest = total - amount - noChange;
      if (rest <= QUANTUM_MAX_FOLDED_CHANGE_SOMPI && fitsStorageMassOf(inputs, [amount])) folded ??= plan(amount, 0n, null, noChange, rest);
      else blockedByMass = true;
    }
  }
  if (amount == null) {
    const fee = feeFor(0n, null);
    if (fee == null || total <= fee) throw new Error("Balance too low to cover fee");
    return plan(total - fee, 0n, null, fee, 0n);
  }
  if (folded) return folded;
  if (blockedByMass) throw new Error(SMALL_SEND_MASS_MESSAGE);
  if (leftOut) throw new Error(`One transaction can carry ${MAX_SEND_INPUT_LIMIT} coins, and this needs more. Send a smaller amount, then send again for the rest.`);
  if (total > amount) throw new Error("The addresses you picked don't hold enough for this and its network fee.");
  throw new Error("This is more than the addresses you picked hold.");
}

/** What leaves each address, fee included, in the order they're spent: adds up to the amount plus the fee. */
export function multiSendLeaving(plan) {
  const order = [];
  const sums = new Map();
  for (const coin of plan.coins) {
    if (!sums.has(coin.address)) order.push(coin.address);
    sums.set(coin.address, (sums.get(coin.address) ?? 0n) + (utxoAmountSompi(coin.entry) ?? 0n));
  }
  return order.map((address) => {
    const spent = sums.get(address) ?? 0n;
    return { address, sompi: address === plan.changeOwner ? spent - (plan.change < spent ? plan.change : spent) : spent };
  });
}

/**
 * The signed transaction of a plan. `signers`: `{ [address]: { privateKey, redeemScript } }`, a quantum address's redeem
 * script with it. A coin is only ever signed as the address it sits on.
 */
export function buildMultiSendTx(kaspa, plan, { recipientAddress, changeAddress = null, signers }) {
  const outputs = [{ address: recipientAddress, amount: plan.amount }];
  if (plan.change > 0n) {
    if (!changeAddress) throw new Error("Couldn't prepare the next address. Try again.");
    outputs.push({ address: changeAddress, amount: plan.change });
  }
  return signCoinsTransaction(kaspa, plan.coins, outputs, undefined, signers);
}

/** A transaction spending `coins` (`[{ address, entry }]`, in this order) into `outputs` (`[{ address, amount }]`), each
 *  coin signed by its address's signer (`signers[address]`: `{ privateKey, redeemScript? }`). A quantum-safe address's
 *  inputs are checked offline against its own script. Multi Send's build, and a slow send's raised fee (engine/slow-sends.js). */
export function signCoinsTransaction(kaspa, coins, outputs, payload, signers) {
  const entries = coins.map((coin) => coin.entry);
  const tx = kaspa.createTransaction(entries, outputs, 0n, payload && payload.length ? payload : undefined);
  const scripts = coins.map((coin, i) => {
    const signer = signers?.[coin.address];
    if (!signer) throw new Error("Could not derive this spending address");
    const spk = coin.entry?.scriptPublicKey;
    const script = String(typeof spk === "string" ? spk : spk?.script ?? "").toLowerCase();
    const key = sdkPrivateKey(kaspa, signer.privateKey);
    if (signer.redeemScript) {
      if (script !== hex(quantumScriptPublicKey(signer.redeemScript))) throw new Error("A coin at this address does not belong to its quantum-safe script.");
      return hex(kip22SignatureScript(kaspa.createInputSignature(tx, i, key, kaspa.SighashType.All), signer.redeemScript));
    }
    let own = "";
    try { const p = kaspa.payToAddressScript(coin.address); own = String(typeof p === "string" ? p : p?.script ?? "").toLowerCase(); } catch { own = ""; }
    if (!own || script !== own) throw new Error("A coin isn't on the address it was picked from.");
    return String(kaspa.createInputSignature(tx, i, key, kaspa.SighashType.All));
  });
  tx.inputs = [...tx.inputs].map((input, i) => { input.signatureScript = scripts[i]; return input; });
  if (typeof tx.finalize === "function") tx.finalize();
  // the quantum inputs checked offline, each against its own address's script, as a single quantum source's are
  for (const [address, signer] of Object.entries(signers || {})) {
    if (!signer.redeemScript) continue;
    const only = coins.map((coin, i) => (coin.address === address ? i : -1)).filter((i) => i >= 0);
    if (only.length) verifyKip22Spend(tx, signer.redeemScript, { only });
  }
  if (coins.some((coin) => signers?.[coin.address]?.redeemScript)) assertKip22FeeCovers(tx);
  return tx;
}
