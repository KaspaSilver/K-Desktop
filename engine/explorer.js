// The Explorer's data and rules (K 961fc05a, Views/Explorer/ExplorerAPI.swift, ExplorerModels.swift,
// ExplorerChartView.swift): K's own block explorer. Pure: no DOM, no storage, no fetch. The screen
// (ui/explorer.js) asks kaspa.stream's REST API (api.kaspa.stream; api-tn10.kaspa.stream on
// testnet-10), K's indexer (/stats) and Kaspalytics, and hands the answers to these functions.
//
// Transactions are labelled by what they are in K from their payload's first bytes and the
// covenants they touch (`classifyTransaction`, K's ExplorerAPI.classify). Amounts are sompi as
// Numbers: kaspa.stream's JSON numbers are doubles already, and nothing here is spent.

import { KUSDT_DEPLOYMENTS, KUSDT_DECIMALS, formatKusdt } from "./kusdt.js";
import { ARENA_CHANNEL } from "./chess-tournament.js";
import { CHESS_BOTS_CHANNEL } from "./chess-bot.js";
import { isValidKaspaAddress } from "./network.js";
import { covenantKind, fundedCovenantKind, isCovenantScript, ownCovenantKind } from "./covenant-reader.js";

/** K's ArcadeStamp.channel: KaPlay's arcade scores (engine/broadcasts.js SERVICE_BROADCAST_CHANNELS). */
export const ARCADE_CHANNEL = "kplay-arcade";

/** kaspa.stream for the network (K ExplorerAPI.baseURL). */
export function explorerApiBase(networkId) {
  return networkId === "mainnet" ? "https://api.kaspa.stream" : "https://api-tn10.kaspa.stream";
}

// MARK: - Kinds (K ExplorerTxKind)

/** Every kind, with K's title, plural (K Activity), explanation and glyph. Order is K's. */
export const TX_KINDS = Object.freeze({
  payment: { title: "Payment", plural: "Payments", icon: "arrows", explanation: "Kaspa sent from one address to another." },
  kachatMessage: { title: "K Message", plural: "K Messages", icon: "lock", explanation: "An end-to-end encrypted K message. Only the two people in the chat can read it." },
  handshake: { title: "Handshake", plural: "Handshakes", icon: "wave", explanation: "Opens an encrypted K chat between two addresses." },
  paymentNotice: { title: "Payment Notice", plural: "Payment Notices", icon: "bell", explanation: "Tells a chat about a payment made from another address." },
  kapost: { title: "Post", plural: "Posts", icon: "post", explanation: "A public post on K, signed by its author." },
  publicChat: { title: "Public Chat", plural: "Public Chat Messages", icon: "hash", explanation: "A message in a public chat room, readable by anyone." },
  kachatName: { title: "Username", plural: "Username Actions", icon: "at", explanation: "A .kachat username registered, renewed or traded on the registry." },
  kusdtTransfer: { title: "kUSDT Transfer", plural: "kUSDT Transfers", icon: "dollar", explanation: "kUSDT, a dollar token on Kaspa, moved between addresses." },
  kusdtSwap: { title: "Swap", plural: "Swaps", icon: "swap", explanation: "KAS and kUSDT swapped through Trestly's pool." },
  chessMove: { title: "Chess Move", plural: "Chess Moves", icon: "board", explanation: "A move in an online chess game, played in KaPlay." },
  arcadeStamp: { title: "Arcade Score", plural: "Arcade Scores", icon: "controller", explanation: "A KaPlay arcade score, stamped on chain so anyone can replay it." },
  giftSent: { title: "Kaspa Gift Sent", plural: "Kaspa Gifts Sent", icon: "gift", explanation: "Kaspa put behind a gift link, held by a covenant. The first to open the link gets it; if nobody does in time, it goes back to whoever gave it." },
  giftOpened: { title: "Kaspa Gift Opened", plural: "Kaspa Gifts Opened", icon: "gift", explanation: "Someone opened a gift link, and the Kaspa in it went to them." },
  // Gift Requests (K b4ca4a7b): someone new asking through a request pot, and its owner taking it out
  giftRequest: { title: "Gift Request", plural: "Gift Requests", icon: "gift", explanation: "Someone new asked for a gift through a request pot, which paid the network fee. The note is sealed to the pot's owner; the rest of the pot stays in it." },
  giftRequestTakenOut: { title: "Taken Out of a Request Pot", plural: "Taken Out of Request Pots", icon: "undo", explanation: "A request pot's owner took its Kaspa out. Only they can." },
  giftReturned: { title: "Kaspa Gift Returned", plural: "Kaspa Gifts Returned", icon: "undo", explanation: "A gift nobody opened went back to whoever gave it." },
  waitingAdded: { title: "Added to a Waiting Period", plural: "Added to Waiting Periods", icon: "hourglass", explanation: "Kaspa kept under a waiting period, a covenant that makes every send from it wait first." },
  waitingHeld: { title: "Put on Hold", plural: "Put on Hold", icon: "hourglass", explanation: "A send from a waiting period. It's on hold until its wait is over, and can be cancelled until it leaves." },
  waitingSent: { title: "Sent After Its Wait", plural: "Sent After Their Wait", icon: "hourglass", explanation: "A send from a waiting period whose wait was over, on its way to the person it was for." },
  waitingCancelled: { title: "Waiting Send Cancelled", plural: "Waiting Sends Cancelled", icon: "cross", explanation: "A send from a waiting period, cancelled before it left. The Kaspa stays under the waiting period." },
  // K 5.6's Timed Vaults and Inheritance Vaults (engine/timed-vault.js, engine/inheritance-vault.js; K ExplorerModels)
  waitingEscaped: { title: "Sent to Trusted Address", plural: "Sent to Trusted Addresses", icon: "undo", explanation: "Kaspa taken out of a Timed Vault to the Trusted Address picked when it was made, the only place this can send it." },
  waitingBack: { title: "Put Back in Vault", plural: "Put Back in Vaults", icon: "undo", explanation: "A withdrawal from a Timed Vault, put back into it before it left." },
  inheritanceCheckedIn: { title: "Inheritance Vault Check-In", plural: "Inheritance Vault Check-Ins", icon: "hourglass", explanation: "The owner of an inheritance vault checked in: its end date moved on, and the Kaspa stays in it." },
  inheritanceClaimed: { title: "Inheritance Vault Claimed", plural: "Inheritance Vaults Claimed", icon: "gift", explanation: "An inheritance vault whose end date passed, sent to the Trusted Address its owner chose." },
  inheritanceEnded: { title: "Inheritance Vault Ended Early", plural: "Inheritance Vaults Ended Early", icon: "undo", explanation: "An inheritance vault its owner ended early, sent to the Reset Address they chose." },
  // K's invites (engine/invites.js, K 7e0a520b): added to the shared pot, taken out of it for someone or put behind a link,
  // opened by someone new, and back in the pot
  inviteAdded: { title: "Added to the Invite Pot", plural: "Added to the Invite Pot", icon: "plus", explanation: "Kaspa in the shared pot K's invites come out of. Anyone can add to it; it can only ever become invites." },
  inviteMade: { title: "Invite Made", plural: "Invites Made", icon: "envelope", explanation: "A username's owner took invites out of the shared pot, or put one behind a link for someone new." },
  inviteOpened: { title: "Invite Opened", plural: "Invites Opened", icon: "envelope", explanation: "Someone new opened an invite, and has their first Kaspa." },
  inviteReturned: { title: "Invite Returned", plural: "Invites Returned", icon: "undo", explanation: "An invite nobody used went back into the shared pot." },
  coinbase: { title: "Mining Reward", plural: "Mining Rewards", icon: "hammer", explanation: "New KAS paid to miners for the blocks they found." },
  other: { title: "Transaction", plural: "Transactions", icon: "cube", explanation: "A Kaspa transaction." },
});

/** One of K's own protocols (the K Activity list shows only these). */
export function isKKind(kind) {
  return kind !== "payment" && kind !== "coinbase" && kind !== "other" && Boolean(TX_KINDS[kind]);
}

/**
 * What a row of one of your own addresses' histories is (K e36493c5 AddressHistoryKind, owner 2026-12-03: by what
 * it was, as the Explorer names them; everything that only paid its fee read "Transaction" before). A payment is
 * Sent, Received or Moved; a message, a post, a swap and the rest go by their kind, with its icon. `isOutgoing`:
 * null when nothing left the address but the fee. `icon`: a TX_KINDS glyph, or null for the plain arrows.
 */
const HISTORY_TITLES = { kachatMessage: "K Message", paymentNotice: "K Message", handshake: "Handshake", kapost: "Post", publicChat: "Public Chat", kachatName: "Username", kusdtTransfer: "kUSDT Transfer", kusdtSwap: "Swap", chessMove: "Chess Move", arcadeStamp: "Arcade Score", coinbase: "Mining Reward", giftSent: "Kaspa Gift Sent", giftOpened: "Kaspa Gift Opened", giftReturned: "Kaspa Gift Returned", giftRequest: "Gift Request", giftRequestTakenOut: "Taken Out of a Request Pot", waitingAdded: "Timed Vault", waitingHeld: "Timed Vault", waitingCancelled: "Timed Vault", waitingEscaped: "Timed Vault", waitingBack: "Timed Vault", inheritanceCheckedIn: "Inheritance Vault", inheritanceClaimed: "Inheritance Vault", inheritanceEnded: "Inheritance Vault", inviteAdded: "Added to the Invite Pot", inviteMade: "Invites", inviteReturned: "Invites", inviteOpened: "Invite Opened" };
/** What classifyTransaction needs of a transaction as the REST servers tell it, to know K's own covenants. */
const covenantPieces = (tx) => ({ signatureScripts: (tx?.inputs || []).map((input) => input?.signature_script).filter(Boolean), outputs: (tx?.outputs || []).filter((output) => output?.script_public_key_address).map((output) => ({ address: output.script_public_key_address, amount: output.amount ?? null })) });
export function historyKind(tx, { isOutgoing = null, moved = false, network = "mainnet" } = {}) {
  const covenants = [...(tx?.inputs || []), ...(tx?.outputs || [])].map((piece) => piece?.covenant_id).filter(Boolean);
  const { kind } = classifyTransaction({ payloadHex: tx?.payload, subnetwork: tx?.subnetwork_id, covenants, ...covenantPieces(tx), network });
  if (HISTORY_TITLES[kind]) return { kind, title: HISTORY_TITLES[kind], icon: TX_KINDS[kind].icon, tone: isOutgoing == null ? "accent" : moved ? "moved" : isOutgoing ? "outgoing" : "incoming" };
  // a send that waited reaches whoever it was for as any payment does
  const isMove = moved || (isOutgoing == null && (kind === "payment" || kind === "waitingSent"));
  if (isMove) return { kind, title: "Moved", icon: null, tone: "moved" };
  return { kind, title: isOutgoing == null ? "Transaction" : isOutgoing ? "Sent" : "Received", icon: null, tone: isOutgoing == null ? "moved" : isOutgoing ? "outgoing" : "incoming" };
}

/** How much of a payload a list reads for its kind: K's prefixes, an action and a room's name all
 *  fit in the first 128 bytes, so a 100 KB photo isn't decoded to label a row. */
export const KIND_PREFIX_HEX_LENGTH = 256;

const LOOSE_UTF8 = new TextDecoder("utf-8");
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

function hexBytes(hex) {
  const clean = String(hex || "").trim().toLowerCase();
  if (!clean || clean.length % 2 || !/^[0-9a-f]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** A payload's text as a one-paragraph preview (K String.trimmedPreview). */
export function trimmedPreview(text) {
  const flat = String(text ?? "").trim();
  if (!flat) return null;
  const chars = [...flat];
  return chars.length > 280 ? `${chars.slice(0, 280).join("")}…` : flat;
}

/** The covenant ids of kUSDT and its pool on `network`. */
function kusdtIds(network) {
  const d = KUSDT_DEPLOYMENTS[network === "mainnet" ? "mainnet" : "testnet-10"];
  return { pool: d.poolId, token: d.covenantId };
}

/**
 * A transaction's kind and what K can show of it (K ExplorerAPI.classify): K's own protocols
 * (`kchat:1:`, the older `ciph_msg:`, KaPost's legacy `k:1:`), kUSDT and its pool, and mining
 * rewards. Lists read only the payload's first bytes and leave `decoded` null; `full` (a
 * transaction's own page) decodes it all. `parsePost(text)` is KaPost's chain payload parser
 * (engine/kaposts.js parseChainPayload), used only with `full`. `signatureScripts` and `outputs` (addresses) tell K's own
 * covenants: gifts and waiting periods (K 77cb89a5).
 * @returns {{ kind: string, decoded: string|null }}
 */
export function classifyTransaction({ payloadHex, subnetwork = null, covenants = [], signatureScripts = [], outputs = [], network = "mainnet", full = false, parsePost = null } = {}) {
  if (typeof subnetwork === "string" && subnetwork.startsWith("01")) return { kind: "coinbase", decoded: null };
  const covenant = covenantKind({ signatureScripts, outputs, payloadHex });
  if (covenant) return { kind: covenant, decoded: null };
  const ids = kusdtIds(network);
  const lowered = (covenants || []).map((c) => String(c || "").toLowerCase());
  if (lowered.includes(ids.pool)) return { kind: "kusdtSwap", decoded: null };
  if (lowered.includes(ids.token)) return { kind: "kusdtTransfer", decoded: null };
  const hex = String(payloadHex || "");
  if (!hex) return { kind: ownCovenantKind(outputs) || "payment", decoded: null };
  let text;
  if (full) {
    const bytes = hexBytes(hex);
    if (!bytes) return { kind: "payment", decoded: null };
    // K's payloads start with plain text; anything else is some other app's
    try { text = STRICT_UTF8.decode(bytes); } catch { return { kind: "other", decoded: null }; }
  } else {
    const bytes = hexBytes(hex.slice(0, KIND_PREFIX_HEX_LENGTH - (KIND_PREFIX_HEX_LENGTH % 2)));
    if (!bytes) return { kind: "payment", decoded: null };
    // cut mid-character at worst: only the prefixes below are compared
    text = LOOSE_UTF8.decode(bytes);
  }
  const postText = () => (full && typeof parsePost === "function" ? trimmedPreview(parsePost(text)?.message) : null);
  let rest;
  if (text.startsWith("kchat:1:")) rest = text.slice("kchat:1:".length);
  else if (text.startsWith("ciph_msg:1:")) rest = text.slice("ciph_msg:1:".length);
  else if (text.startsWith("ciph_msg:")) rest = text.slice("ciph_msg:".length);
  else if (text.startsWith("k:1:")) return { kind: "kapost", decoded: postText() };
  else return { kind: "other", decoded: null };
  const colon = rest.indexOf(":");
  const action = colon < 0 ? rest : rest.slice(0, colon);
  rest = colon < 0 ? "" : rest.slice(colon + 1);
  switch (action) {
    case "handshake": case "self_stash": return { kind: "handshake", decoded: null };
    case "comm": case "gcomm": case "gctl": case "dm": return { kind: "kachatMessage", decoded: null };
    case "pay": case "tip": return { kind: "payment", decoded: null };
    case "name": case "offer": case "profile": return { kind: "kachatName", decoded: null };
    case "bcast": {
      const at = rest.indexOf(":");
      const channel = at < 0 ? rest : rest.slice(0, at);
      const content = at < 0 ? "" : rest.slice(at + 1);
      if (channel === ARENA_CHANNEL || channel === CHESS_BOTS_CHANNEL) return { kind: "chessMove", decoded: null };
      if (channel === ARCADE_CHANNEL) return { kind: "arcadeStamp", decoded: null };
      return { kind: "publicChat", decoded: full ? trimmedPreview(`#${channel}: ${content}`) : null };
    }
    // post, reply, quote, vote, follow...: KaPost shares the root
    default: return { kind: "kapost", decoded: postText() };
  }
}

/** A transaction a list built, with its payload read in full for its own page (K readFully). */
export function readFully(tx, { network = "mainnet", parsePost = null } = {}) {
  if (!tx || tx.decoded != null || (tx.kind !== "kapost" && tx.kind !== "publicChat")) return tx;
  const { decoded } = classifyTransaction({ payloadHex: tx.payloadHex, network, full: true, parsePost });
  return { ...tx, decoded };
}

// MARK: - Numbers as the APIs send them

/** A u64 as the node's JSON writes it: a string, a number or a BigInt; 0 when missing or bad. */
export function flexNumber(value) {
  if (typeof value === "bigint") return Number(value);
  if (value == null || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** KAS from an API as sompi, never NaN or negative (K ExplorerAPI.sompi(fromKAS:)). */
export function sompiFromKas(kas) {
  const n = Number(kas);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1e8) : 0;
}

// MARK: - Mapping (K ExplorerAPI.transaction / block)

/** A transaction as the indexer keeps it (`/transactions/{id}`, an address's history). */
export function transactionFromIndexed(tx, { virtualBlueScore = null, network = "mainnet", full = false, parsePost = null, now = Date.now() } = {}) {
  const rawInputs = Array.isArray(tx?.inputs) ? tx.inputs : [];
  const rawOutputs = Array.isArray(tx?.outputs) ? tx.outputs : [];
  const inputs = rawInputs.map((input, offset) => ({
    index: Number.isInteger(input?.index) ? input.index : offset,
    address: String(input?.previous_outpoint_address || ""),
    amount: flexNumber(input?.previous_outpoint_amount),
    // A script-hash input's signature script shows its contract: whether it has a key at all (K a8f412e1, keyExposure).
    ...(input?.signature_script && addressKeyKind(input?.previous_outpoint_address) === "scriptHash"
      ? { signatureScript: String(input.signature_script) } : {}),
  }));
  const outputs = rawOutputs.map((output, offset) => ({
    index: Number.isInteger(output?.index) ? output.index : offset,
    address: String(output?.script_public_key_address || ""),
    amount: flexNumber(output?.amount),
  }));
  const covenants = [...rawInputs, ...rawOutputs].map((io) => io?.covenant_id).filter(Boolean);
  const { kind, decoded } = classifyTransaction({ payloadHex: tx?.payload, subnetwork: tx?.subnetwork_id, covenants, ...covenantPieces(tx), network, full, parsePost });
  // the fee is only known when every input's amount came back
  const resolved = rawInputs.length > 0 && rawInputs.every((input) => input?.previous_outpoint_amount != null);
  const inSum = inputs.reduce((s, io) => s + io.amount, 0);
  const outSum = outputs.reduce((s, io) => s + io.amount, 0);
  const fee = kind === "coinbase" ? 0 : (resolved && inSum >= outSum ? inSum - outSum : null);
  let confirmations = 0;
  const accepted = flexNumber(tx?.accepting_block_blue_score);
  if (tx?.is_accepted === true && accepted && virtualBlueScore) {
    confirmations = Math.max(0, virtualBlueScore - accepted) + 1;
  }
  return {
    id: String(tx?.transaction_id || ""),
    kind,
    time: Number(tx?.block_time) || now,
    blockHash: Array.isArray(tx?.block_hash) && tx.block_hash.length ? String(tx.block_hash[0]) : null,
    confirmations,
    fee,
    mass: flexNumber(tx?.mass),
    inputs,
    outputs,
    payloadHex: String(tx?.payload || ""),
    tokenUnits: null,
    decoded,
    isAccepted: tx?.is_accepted === true ? true : tx?.is_accepted === false ? false : null,
  };
}

/** A page of an address's history, as the indexer tells it. What went into a gift or a waiting period is known by the spend
 *  that shows its script (K 77cb89a5 addressPage). */
export function transactionsFromIndexedPage(rows, options) {
  const funded = new Map();
  for (const input of rows.flatMap((tx) => tx?.inputs || [])) {
    const from = String(input?.previous_outpoint_address || "");
    if (from && !funded.get(from) && isCovenantScript(input.signature_script)) funded.set(from, fundedCovenantKind(input.signature_script));
  }
  return rows.map((raw) => {
    const tx = transactionFromIndexed(raw, options), kind = tx.kind === "payment" ? tx.outputs.map((output) => funded.get(output.address)).find(Boolean) : null;
    return kind ? { ...tx, kind } : tx;
  });
}

/** An output's address from a node block: its verbose data, else `addressOf(output)`. */
function nodeOutputAddress(output, addressOf) {
  const verbose = output?.verboseData || output?.verbose_data || null;
  const direct = String(verbose?.scriptPublicKeyAddress || verbose?.script_public_key_address || "");
  if (direct) return direct;
  if (typeof addressOf === "function") { try { return String(addressOf(output) || ""); } catch { return ""; } }
  return "";
}

/**
 * A block as the node shows it, for both kaspa.stream's `/blocks/{hash}` (the node's JSON) and a
 * block-added notification from K's own node (the WASM SDK's objects: `value` for an output's
 * amount, BigInt u64s, `parentsByLevel`). Its transactions carry outputs only: an input is just
 * the coin it spends, so its address and amount aren't known (shown as "–").
 */
export function blockFromNode(block, { network = "mainnet", addressOf = null } = {}) {
  const header = block?.header || {};
  const verbose = block?.verboseData || block?.verbose_data || {};
  const hash = String(verbose.hash || header.hash || "");
  const time = flexNumber(header.timestamp);
  const parents = Array.isArray(header.parents) ? (header.parents[0]?.parentHashes || header.parents[0]?.parent_hashes || [])
    : Array.isArray(header.parentsByLevel) ? (header.parentsByLevel[0] || []) : [];
  const ids = Array.isArray(verbose.transactionIds) ? verbose.transactionIds : [];
  const transactions = (Array.isArray(block?.transactions) ? block.transactions : []).map((tx, offset) => {
    const txVerbose = tx?.verboseData || tx?.verbose_data || null;
    const outputs = (Array.isArray(tx?.outputs) ? tx.outputs : []).map((output, index) => ({
      index,
      address: nodeOutputAddress(output, addressOf),
      amount: flexNumber(output?.amount ?? output?.value),
    }));
    const covenants = (Array.isArray(tx?.outputs) ? tx.outputs : []).map((o) => o?.covenantId || o?.covenant_id).filter(Boolean);
    const signatureScripts = (Array.isArray(tx?.inputs) ? tx.inputs : []).map((input) => payloadHexOf(input?.signatureScript ?? input?.signature_script)).filter(Boolean);
    const { kind, decoded } = classifyTransaction({ payloadHex: payloadHexOf(tx?.payload), subnetwork: String(tx?.subnetworkId ?? tx?.subnetwork_id ?? ""), covenants, signatureScripts, outputs: outputs.filter((output) => output.address).map((output) => ({ address: output.address, amount: output.amount ?? null })), network });
    return {
      id: String(txVerbose?.transactionId || txVerbose?.transaction_id || ids[offset] || ""),
      kind,
      time,
      blockHash: hash,
      confirmations: 0,
      fee: kind === "coinbase" ? 0 : null,
      mass: flexNumber(tx?.mass),
      inputs: (Array.isArray(tx?.inputs) ? tx.inputs : []).map((_, index) => ({ index, address: "", amount: 0 })),
      outputs,
      payloadHex: payloadHexOf(tx?.payload),
      tokenUnits: null,
      decoded,
      isAccepted: null,
    };
  }).filter((tx) => tx.id);
  return {
    id: hash,
    blueScore: flexNumber(header.blueScore ?? verbose.blueScore),
    daaScore: flexNumber(header.daaScore),
    time,
    isChainBlock: verbose.isChainBlock === true,
    difficulty: Number(verbose.difficulty) || 0,
    parents: parents.map(String),
    children: (Array.isArray(verbose.childrenHashes) ? verbose.childrenHashes : []).map(String),
    mergeSetBlues: Array.isArray(verbose.mergeSetBluesHashes) ? verbose.mergeSetBluesHashes.length : 0,
    mergeSetReds: Array.isArray(verbose.mergeSetRedsHashes) ? verbose.mergeSetRedsHashes.length : 0,
    transactionIds: ids.map(String),
    transactions,
  };
}

/** A payload as hex, whatever the SDK handed over (string, bytes). */
export function payloadHexOf(payload) {
  if (payload == null) return "";
  if (typeof payload === "string") return payload.trim().toLowerCase();
  let bytes = null;
  if (payload instanceof Uint8Array) bytes = payload;
  else if (Array.isArray(payload)) bytes = Uint8Array.from(payload);
  else if (ArrayBuffer.isView(payload)) bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (!bytes) return "";
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

// MARK: - What a transaction did (K ExplorerTransaction)

export function isNotAccepted(tx) { return tx?.isAccepted === false; }
export function isInMempool(tx) { return !tx?.blockHash; }

/** What it moved, change excluded: the outputs that don't go back to the first input's address.
 *  Null when that can't be told: a transaction read off the node has no input addresses, so its
 *  change can't be picked out (a 1 KAS payment from a 10,000 KAS coin would read 10,000). One
 *  output has no change. */
export function movedAmount(tx) {
  const inputs = tx?.inputs || [];
  const outputs = tx?.outputs || [];
  const addressesKnown = inputs.length === 0 || inputs.some((io) => io.address);
  if (!addressesKnown) return outputs.length === 1 ? outputs[0].amount : null;
  const from = inputs[0]?.address;
  const away = outputs.filter((io) => io.address !== from);
  // a self-send (a message, a post) moves its first output's amount
  if (!away.length) return outputs[0]?.amount ?? 0;
  return away.reduce((s, io) => s + io.amount, 0);
}

/** What it did to `address`: what came to it less what it spent, as a direction and an amount. */
export function netFor(tx, address) {
  const into = (tx?.outputs || []).filter((io) => io.address === address).reduce((s, io) => s + io.amount, 0);
  const out = (tx?.inputs || []).filter((io) => io.address === address).reduce((s, io) => s + io.amount, 0);
  return into >= out ? { isIncoming: true, amount: into - out } : { isIncoming: false, amount: out - into };
}

/** An address page's history: unaccepted mining rewards left out entirely (owner, 2026-11-25),
 *  since every block merging a found block carries one and only one counts. Other unaccepted
 *  transactions stay, marked Not Accepted. */
export function addressHistory(transactions) {
  return (transactions || []).filter((tx) => !(tx.kind === "coinbase" && isNotAccepted(tx)));
}

/** Received and sent over the last 30 days from the first page of history (what the network
 *  accepted only), and whether that page reaches back far enough to be complete. */
export function addressSummary(transactions, address, { nextPageBefore = null, now = Date.now() } = {}) {
  const monthAgo = now - 30 * 86_400_000;
  let received = 0;
  let sent = 0;
  for (const tx of transactions || []) {
    if (tx.time < monthAgo || isNotAccepted(tx)) continue;
    const net = netFor(tx, address);
    if (net.isIncoming) received += net.amount; else sent += net.amount;
  }
  const last = (transactions || [])[transactions.length - 1];
  const coversMonth = nextPageBefore == null || (last ? last.time < monthAgo : true);
  return { received30d: received, sent30d: sent, summaryCoversMonth: coversMonth };
}

/** Address pages load 20, then 40 per Load More (K ExplorerAPI.firstAddressPage / laterAddressPage). */
export const FIRST_ADDRESS_PAGE = 20;
export const LATER_ADDRESS_PAGE = 40;

/** Where the next page starts: kaspa.stream's `x-next-page-before`, none once a page came back short. */
export function nextPageCursor(count, limit, header) {
  if (count < limit) return null;
  const n = Number(header);
  return header != null && header !== "" && Number.isFinite(n) ? n : null;
}

// MARK: - Key exposure (K ad71d70b ExplorerKeyExposureTag)
//
// Whether an address shows its public key or is quantum resistant (owner, 2026-11-30): a small tag
// under the address on its page, no explanation (owner: "just something simple").
// - a regular (P2PK) address IS its public key: Public Key Exposed from the start;
// - a script-hash one (P2SH, e.g. K's KIP-22 quantum addresses) hides its script and key behind a
//   hash until it SENDS something out: an input spending from it puts them on chain for good.
//   Receiving, however often, reveals nothing.
// The P2SH answer walks the history for a spend (25 more pages at most, then "Couldn't Check"
// rather than a guess). English only, as the rest of the Explorer for now.

/** How many more pages of history the check reads before it gives up (K maxPages). */
export const KEY_EXPOSURE_MAX_PAGES = 25;

/** "regular" for a public-key address (Schnorr or ECDSA, versions 0 and 1), "scriptHash" for a
 *  pay-to-script-hash one (version 8), null for anything that isn't a well-formed address. The
 *  version byte's top five bits are the first character after the prefix: "q" for 0 and 1, "p" for 8. */
export function addressKeyKind(address) {
  const lower = String(address || "").trim().toLowerCase();
  if (!isValidKaspaAddress(lower)) return null;
  const first = lower.slice(lower.indexOf(":") + 1)[0];
  if (first === "q") return "regular";
  if (first === "p") return "scriptHash";
  return null;
}

/** Whether any of these transactions spends from `address` (an input of it), accepted or not: a
 *  transaction in a block shows its scripts either way. */
export function spendsFrom(transactions, address) {
  const lowered = String(address || "").toLowerCase();
  return (transactions || []).some((tx) => (tx?.inputs || []).some((io) => String(io?.address || "").toLowerCase() === lowered));
}

/** What the first spend from `address` in these transactions shows (K a8f412e1): "keyless" when its contract
 *  checks no signature (the invite pot: no key exists, so nothing breakable is shown), else "exposedBySpend";
 *  null when none of them spends from it. */
export function spendFrom(transactions, address) {
  const lowered = String(address || "").toLowerCase();
  for (const tx of transactions || []) {
    const input = (tx?.inputs || []).find((io) => String(io?.address || "").toLowerCase() === lowered);
    if (!input) continue;
    if (input.signatureScript && revealsKey(input.signatureScript) === false) return "keyless";
    return "exposedBySpend";
  }
  return null;
}

/** Whether a script-hash spend's contract (its signature script's last push) checks a signature, so has a key in
 *  play (K a8f412e1 `revealsKey`). Null when the script can't be read. Pushes are stepped over, so key or hash
 *  bytes never read as opcodes. */
export function revealsKey(signatureScriptHex) {
  const hex = String(signatureScriptHex || "");
  if (!hex || hex.length % 2 || /[^0-9a-f]/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const redeem = scriptPushes(bytes)?.at(-1);
  if (!redeem?.length) return null;
  const opcodes = scriptOpcodes(redeem);
  if (!opcodes) return null;
  // OpCheckMultiSigECDSA, OpCheckSigECDSA, OpCheckSig, OpCheckSigVerify, OpCheckMultiSig, OpCheckMultiSigVerify
  const signatureChecks = new Set([0xa9, 0xab, 0xac, 0xad, 0xae, 0xaf]);
  return opcodes.some((op) => signatureChecks.has(op));
}

/** A data push at `at`: [how many bytes it pushes, how long its header is], or null. */
function scriptPushLength(bytes, at) {
  const op = bytes[at];
  if (op >= 0x01 && op <= 0x4b) return [op, 1];
  if (op === 0x4c && at + 1 < bytes.length) return [bytes[at + 1], 2];
  if (op === 0x4d && at + 2 < bytes.length) return [bytes[at + 1] | (bytes[at + 2] << 8), 3];
  if (op === 0x4e && at + 4 < bytes.length) return [(bytes[at + 1] | (bytes[at + 2] << 8) | (bytes[at + 3] << 16) | (bytes[at + 4] << 24)) >>> 0, 5];
  return null;
}

/** The data a script pushes, in order; null if it does anything but push. */
function scriptPushes(bytes) {
  const out = [];
  let at = 0;
  while (at < bytes.length) {
    const push = scriptPushLength(bytes, at);
    if (!push) {
      // OP_0 and small numbers push no bytes we need
      if (bytes[at] === 0x00 || (bytes[at] >= 0x51 && bytes[at] <= 0x60) || bytes[at] === 0x4f) { at += 1; continue; }
      return null;
    }
    const [count, header] = push;
    if (at + header + count > bytes.length) return null;
    out.push(bytes.subarray(at + header, at + header + count));
    at += header + count;
  }
  return out;
}

/** A script's opcodes, with what they push skipped; null if a push runs past the end. */
function scriptOpcodes(bytes) {
  const out = [];
  let at = 0;
  while (at < bytes.length) {
    const push = scriptPushLength(bytes, at);
    if (push) {
      const [count, header] = push;
      if (at + header + count > bytes.length) return null;
      at += header + count;
    } else {
      out.push(bytes[at]);
      at += 1;
    }
  }
  return out;
}

/** Whether any of these transactions has an input kaspa.stream left unresolved (no address): it
 *  could be this address's spend, so "never spent" can't be said (K 5d9bb760, audit 2026-12-01 L14). */
export function hasUnresolvedInput(transactions) {
  return (transactions || []).some((tx) => (tx?.inputs || []).some((io) => !String(io?.address || "")));
}

/** What the walk found per address while K runs, so coming back to an address page doesn't walk
 *  its history again (K 5d9bb760, audit 2026-12-01 L15): `lowered address -> { exposure, at }`. A
 *  spend is for good; "never spent" is kept 10 minutes (and the newest page is still checked);
 *  Couldn't Check isn't kept. */
export const keyExposureMemory = new Map();
export const KEY_EXPOSURE_HIDDEN_KEPT_MS = 600_000;

/**
 * What an address's page says about its key: "regular" | "hidden" | "exposedBySpend" | "keyless" | "unknown".
 * "keyless" (K a8f412e1): spent, but its contract checks no signature, so it stays Quantum Resistant.
 * `loaded` is the page's first page of history and `nextPageBefore` where the next one starts;
 * `fetchPage(before)` -> { transactions, next } reads one more (throws when it can't);
 * `cancelled()` stops the walk (the page went away), answering "unknown". An unresolved input
 * anywhere answers "unknown" rather than "hidden" (K 5d9bb760 L14); answers are remembered per
 * address in `memory` (K 5d9bb760 L15).
 */
export async function keyExposure({
  address, loaded = [], nextPageBefore = null, fetchPage, maxPages = KEY_EXPOSURE_MAX_PAGES, cancelled = () => false,
  memory = keyExposureMemory, now = () => Date.now(),
}) {
  const kind = addressKeyKind(address);
  if (kind === null) return "unknown";
  if (kind === "regular") return "regular";
  const lowered = String(address).trim().toLowerCase();
  const spentHere = spendFrom(loaded, address);
  if (spentHere) {
    memory?.set(lowered, { exposure: spentHere, at: now() });
    return spentHere;
  }
  const kept = memory?.get(lowered);
  if (kept && (kept.exposure === "exposedBySpend" || kept.exposure === "keyless" || now() - kept.at < KEY_EXPOSURE_HIDDEN_KEPT_MS)) return kept.exposure;
  let sawUnresolved = hasUnresolvedInput(loaded);
  let cursor = nextPageBefore;
  let pages = 0;
  while (cursor != null) {
    if (pages >= maxPages || cancelled()) return "unknown";
    let page;
    try { page = await fetchPage(cursor); } catch { return "unknown"; }
    if (!page || cancelled()) return "unknown";
    const spent = spendFrom(page.transactions, address);
    if (spent) {
      memory?.set(lowered, { exposure: spent, at: now() });
      return spent;
    }
    if (hasUnresolvedInput(page.transactions)) sawUnresolved = true;
    cursor = page.next ?? null;
    pages += 1;
  }
  if (cancelled() || sawUnresolved) return "unknown";
  memory?.set(lowered, { exposure: "hidden", at: now() });
  return "hidden";
}

/** The tag's words and tone for an answer (null while it's being checked): red for a regular
 *  address, orange for a quantum one that has spent, green while it hasn't, gray otherwise. */
export function keyExposureTag(exposure) {
  switch (exposure) {
    case "regular": return { title: "Public Key Exposed", tone: "red", icon: "lockOpen" };
    case "exposedBySpend": return { title: "Public Key Exposed", tone: "orange", icon: "lockOpen" };
    case "hidden":
    case "keyless": return { title: "Quantum Resistant", tone: "green", icon: "lockShield" };
    case "unknown": return { title: "Couldn't Check", tone: "gray", icon: "questionCircle" };
    default: return { title: "Checking…", tone: "gray", icon: "shield" };
  }
}

// MARK: - Search (K ExplorerView.lookUpTyped / ExplorerAPI.search)

/** A Kaspa address anywhere in pasted text ("send to kaspa:qq…, thanks"). */
export function addressIn(text) {
  const match = /kaspa(test)?:[a-z0-9]{50,70}/.exec(String(text || "").toLowerCase());
  return match ? match[0] : null;
}

/** What typed text is: "address" (starts with kaspa:/kaspatest:), "id" (64 hex), "name", or "". */
export function queryKind(text) {
  let lower = String(text || "").trim().toLowerCase();
  const found = addressIn(lower);
  if (found) lower = found;
  if (!lower) return { kind: "", value: "" };
  if (lower.startsWith("kaspa:") || lower.startsWith("kaspatest:")) return { kind: "address", value: lower };
  if (lower.length === 64 && /^[0-9a-f]+$/.test(lower)) return { kind: "id", value: lower };
  return { kind: "name", value: String(text || "").trim() };
}

// MARK: - Formatting (K ExplorerFormat)

const enGrouped = new Intl.NumberFormat("en-US");

export function grouped(value) {
  const n = Number(value);
  return Number.isFinite(n) ? enGrouped.format(Math.max(0, Math.floor(n))) : "0";
}

/** An address split into two even lines. */
export function twoLines(text) {
  const s = String(text || "");
  if (s.length <= 30) return s;
  const half = Math.ceil(s.length / 2);
  return `${s.slice(0, half)}\n${s.slice(half)}`;
}

/** "kaspa:qzkw...q6w9" (owner, 2026-11-25), "a805f2…9eb9ae". */
export function shortId(text) {
  const s = String(text || "");
  if (s.length <= 18) return s;
  const colon = s.indexOf(":");
  const prefix = colon >= 0 ? s.slice(0, colon + 1) : "";
  const body = colon >= 0 ? s.slice(colon + 1) : s;
  if (body.length <= 14) return s;
  if (prefix) return `${prefix}${body.slice(0, 4)}...${body.slice(-4)}`;
  return `${body.slice(0, 6)}…${body.slice(-6)}`;
}

const relative = new Intl.RelativeTimeFormat("en", { style: "short", numeric: "always" });
/** "12/01/2026 1:00PM": the full date and time, 12-hour, in local time (K 5.6 ExplorerFormat.fullDate). */
export function fullDate(time) {
  const date = new Date(Number(time));
  if (!Number.isFinite(date.getTime())) return "";
  const two = (n) => String(n).padStart(2, "0");
  const hours = date.getHours();
  return `${two(date.getMonth() + 1)}/${two(date.getDate())}/${date.getFullYear()} ${hours % 12 || 12}:${two(date.getMinutes())}${hours < 12 ? "AM" : "PM"}`;
}

/** "just now", "12 sec. ago", "3 min. ago"; past an hour the full date and time (K 5.6, owner 2026-12-14: "1 day ago"
 *  said too little). */
export function ago(time, now = Date.now()) {
  const seconds = Math.max(0, (now - Number(time)) / 1000);
  if (seconds < 5) return "just now";
  if (seconds < 60) return relative.format(-Math.floor(seconds), "second");
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), "minute");
  return fullDate(time);
}

/** A payload's bytes as text, when they're UTF-8 and at least 90% readable; null otherwise (K 5.6 payloadText, Decode). */
export function payloadText(hex) {
  const clean = String(hex || "");
  if (!clean || clean.length % 2 || clean.length > 200_000 || /[^0-9a-f]/i.test(clean)) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  if (!text) return null;
  const scalars = Array.from(text);
  const readable = scalars.filter((ch) => ch === "\n" || ch === "\t" || ch === "\r" || !/[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}]/u.test(ch)).length;
  return readable / scalars.length >= 0.9 ? text : null;
}

/** kaspa.stream's `/addresses/top` answer as K reads it (K 5.6 ExplorerAPI.topAddresses): the first 1,000 well-formed
 *  rows on this network, ranked from 1, in whole KAS. `{ rows: [{ rank, address, kas }], updated }`, or null. */
export function topAddressesFrom(answers, { isValid = () => true } = {}) {
  const answer = Array.isArray(answers) ? answers[0] : null;
  if (!answer || !Array.isArray(answer.ranking)) return null;
  const seen = new Set();
  const rows = answer.ranking
    .filter((entry) => entry && Number.isFinite(Number(entry.rank)) && typeof entry.address === "string")
    .sort((a, b) => Number(a.rank) - Number(b.rank))
    .filter((entry) => {
      const amount = Number(entry.amount);
      if (!isValid(entry.address) || !Number.isFinite(amount) || amount < 0 || seen.has(entry.address)) return false;
      seen.add(entry.address);
      return true;
    })
    .slice(0, 1000)
    .map((entry, i) => ({ rank: i + 1, address: entry.address, kas: Math.floor(Math.min(Number(entry.amount), 30_000_000_000)) }));
  if (!rows.length) return null;
  const stamp = Number(answer.timestamp);
  const updated = Number.isFinite(stamp) && stamp > 0 ? (stamp > 100_000_000_000 ? stamp : stamp * 1000) : null;
  return { rows, updated };
}

/** H/s with its unit, two decimals: "323.28 PH/s". */
export function hashrateText(hashesPerSecond) {
  const units = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s", "ZH/s"];
  let value = Number(hashesPerSecond) || 0;
  let index = 0;
  while (value >= 1000 && index < units.length - 1) { value /= 1000; index += 1; }
  return `${value.toFixed(2)} ${units[index]}`;
}

export function difficultyText(value) {
  return (Number(value) || 0).toExponential(3);
}

const fraction = (min, max) => new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max });
const compact = (max) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: max });

/** A block reward, up to four decimals: "1.9446 KAS". */
export function rewardText(sompi, unit = "KAS") {
  return `${fraction(2, 4).format((Number(sompi) || 0) / 1e8)} ${unit}`;
}

/** "$2.34B". */
export function compactUsd(dollars) {
  return `$${compact(2).format(Number(dollars) || 0)}`;
}

/** "26.18B KAS". */
export function compactKas(sompi, unit = "KAS") {
  return `${compact(2).format((Number(sompi) || 0) / 1e8)} ${unit}`;
}

/** A row's amount: "1.25 KAS", "12.3K KAS". Under 0.01 KAS by its first digits ("0.0001 KAS",
 *  K 01f71184 ExplorerFormat.shortKAS): a post's or handshake's net is only its fee, which read
 *  "−0 KAS". */
const significant = new Intl.NumberFormat("en-US", { minimumSignificantDigits: 1, maximumSignificantDigits: 3 });
export function shortKas(sompi, unit = "KAS") {
  const kas = (Number(sompi) || 0) / 1e8;
  const text = kas >= 1000 ? compact(1).format(kas) : kas > 0 && kas < 0.01 ? significant.format(kas) : fraction(0, 2).format(kas);
  return `${text} ${unit}`;
}

/** kUSDT to the cent ("2.66 kUSDT"), as the app's dollar amounts read; an amount under a cent keeps
 *  its digits rather than reading 0 (K 01f71184 ExplorerFormat.kusdt: "2.659812" before). Half a
 *  cent rounds up. */
export function explorerKusdt(units) {
  let u;
  try { u = BigInt(units ?? 0); } catch { return formatKusdt(0n); }
  if (KUSDT_DECIMALS <= 2) return formatKusdt(u);
  const step = 10n ** BigInt(KUSDT_DECIMALS - 2);
  const cents = u / step + (u % step >= step / 2n ? 1n : 0n);
  return cents > 0n ? formatKusdt(cents * step) : formatKusdt(u);
}

/** Sompi in full, up to eight decimals: "1,234.5 KAS" (K KaspaUnit.amount). */
export function kasAmount(sompi, unit = "KAS") {
  return `${fraction(0, 8).format((Number(sompi) || 0) / 1e8)} ${unit}`;
}

export function usdText(dollars) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(dollars) || 0);
}

/** How old the app's saved USD price may be and still stand in for the Explorer's own (K 46bde0ad
 *  ExplorerFormat.savedPriceMaxAge, audit 2026-12-01-3 R6): older, a page shows "–". */
export const EXPLORER_SAVED_PRICE_MAX_AGE_MS = 24 * 3600 * 1000;

/** The USD price the Explorer's worth lines use (K 46bde0ad ExplorerFormat.usd): its own once its
 *  network numbers have loaded, else the app's saved USD price (`saved`: { price, fetchedAt }) when
 *  it's under a day old, else 0 - unknown. An address or transaction opened straight from a link,
 *  before the Explorer's numbers came, read "$0.00" for a funded address. */
export function explorerUsdPrice(explorerPrice, saved, now = Date.now()) {
  const own = Number(explorerPrice) || 0;
  if (own > 0) return own;
  const price = Number(saved?.price) || 0;
  const at = Number(saved?.fetchedAt) || 0;
  return price > 0 && at > 0 && now - at < EXPLORER_SAVED_PRICE_MAX_AGE_MS ? price : 0;
}

/** What `sompi` is worth at `priceUsd` ("$12.34"), or "–" when no price is known: an unknown value
 *  is never shown as 0 (K 46bde0ad). */
export function usdWorth(sompi, priceUsd) {
  const price = Number(priceUsd) || 0;
  return price > 0 ? usdText((Number(sompi) || 0) / 1e8 * price) : "–";
}

/** "6 days", "1 day" or "hours" until `date`. */
export function daysUntil(date, now = Date.now()) {
  const days = Math.floor(Math.min(Math.max(0, Number(date) - now) / 86_400_000, 36_500));
  if (days === 0) return "hours";
  if (days === 1) return "1 day";
  return `${days} days`;
}

/** "4.2%", "15.1%", "27,743%": big changes lose their decimals. */
export function percentText(change) {
  const size = Math.abs(Number(change) || 0);
  return `${size >= 100 ? fraction(0, 0).format(size) : fraction(1, 1).format(size)}%`;
}

/** What a transaction moved for its row or hero: kUSDT for a token transaction, else KAS; "–" when
 *  it can't be told (read off the node, its change unknown). `formatKusdt(units)` for tokens. */
export function amountLine(tx, { short = false, unit = "KAS", formatKusdt = null } = {}) {
  if (tx?.tokenUnits != null && typeof formatKusdt === "function") return formatKusdt(tx.tokenUnits);
  const moved = movedAmount(tx);
  if (moved == null) return "–";
  return short ? shortKas(moved, unit) : kasAmount(moved, unit);
}

/** An address page's row amount: what the transaction did to that address, "+" or "−". */
export function perspectiveAmount(tx, address, unit = "KAS") {
  const net = netFor(tx, address);
  return `${net.isIncoming ? "+" : "−"}${shortKas(net.amount, unit)}`;
}

// MARK: - Charts (K ExplorerChartView, ExplorerKPeriod)

export const PERIODS = Object.freeze([
  { id: "day", title: "24 Hours" },
  { id: "week", title: "7 Days" },
  { id: "month", title: "30 Days" },
  { id: "allTime", title: "All Time" },
]);
export const periodTitle = (id) => PERIODS.find((p) => p.id === id)?.title || "";

/** Kaspa's mainnet launch (All Time starts here), Crescendo (ten blocks a second) and the chromatic
 *  emission phase. Unix ms. */
export const MAINNET_LAUNCH = 1_636_329_600_000; // 2021-11-08
export const CRESCENDO = 1_746_403_200_000; // 2025-05-05
export const CHROMATIC_START = 1_651_536_000_000; // 2022-05-03
const MONTH_MS = 30.44 * 86_400_000;

/** KAS a block pays: 500 a second before the chromatic phase, then 440 falling by 2^(1/12) every
 *  month; one block a second before Crescendo, ten after. */
export function rewardPerBlock(date) {
  const t = Number(date);
  const perSecond = t < CHROMATIC_START ? 500 : 440 * Math.pow(0.5, Math.floor((t - CHROMATIC_START) / MONTH_MS) / 12);
  return t < CRESCENDO ? perSecond : perSecond / 10;
}

/** The block reward over `period` from the emission schedule, oldest first (K series(.blockReward)). */
export function blockRewardSeries(period, now = Date.now()) {
  const [start, count] = period === "day" ? [now - 86_400_000, 96]
    : period === "week" ? [now - 7 * 86_400_000, 168]
    : period === "month" ? [now - 30 * 86_400_000, 120]
    : [MAINNET_LAUNCH, 200];
  const step = (now - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => { const date = start + i * step; return { date, value: rewardPerBlock(date) }; });
}

/** Market cap from a price history: each price times the supply as it stood then, worked back from
 *  today's supply (KAS) along the emission schedule (K ExplorerDemo.marketCap). */
export function marketCapSeries(prices, supplyNowKas, now = Date.now()) {
  if (!(supplyNowKas > 0) || !prices?.length) return [];
  let supply = supplyNowKas;
  let later = now;
  const out = [];
  for (let i = prices.length - 1; i >= 0; i -= 1) {
    const point = prices[i];
    const mid = point.date + (later - point.date) / 2;
    const perSecond = rewardPerBlock(mid) * (mid < CRESCENDO ? 1 : 10);
    supply -= perSecond * Math.max(0, later - point.date) / 1000;
    out.push({ date: point.date, value: point.value * Math.max(supply, 0) });
    later = point.date;
  }
  return out.reverse();
}

/** At most `limit` points, evenly picked (K ExplorerAPI.downsample). */
export function downsample(points, limit = 240) {
  if (!Array.isArray(points) || points.length <= limit) return points || [];
  const step = (points.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, i) => points[Math.round(i * step)]);
}

const pad2 = (n) => String(n).padStart(2, "0");
const utcDay = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; };
const utcMonth = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`; };

/** Which kaspa.stream hashrate histories `period` needs, and where it starts (K hashrateHistory):
 *  24 Hours the two UTC days it spans, 7 / 30 Days the months, All Time the weekly series. */
export function hashrateRequests(period, now = Date.now()) {
  if (period === "day") {
    const since = now - 86_400_000;
    return { since, paths: [...new Set([utcDay(since), utcDay(now)])].map((d) => `/info/hashrate/history/${d}`) };
  }
  if (period === "week" || period === "month") {
    const since = now - (period === "week" ? 7 : 30) * 86_400_000;
    return { since, paths: [...new Set([utcMonth(since), utcMonth(now)])].map((m) => `/info/hashrate/history/${m}`) };
  }
  return { since: 0, paths: ["/info/hashrate/history?resolution=7d"] };
}

/** A server's number the chart can't draw to scale isn't a point (K 2027-01-01). */
const isChartPoint = (p) => Number.isFinite(p.value) && p.value >= 0 && p.value < 1e30 && Math.abs(p.date) < 1e14;
/** kaspa.stream's hashrate samples as points in H/s (`hashrate_kh` x 1000), from `since`, oldest
 *  first, at most 240. */
export function hashratePoints(samples, since = 0) {
  const points = (Array.isArray(samples) ? samples : [])
    .map((s) => ({ date: Number(s?.timestamp), value: Number(s?.hashrate_kh) * 1000 }))
    .filter((p) => isChartPoint(p) && p.date >= since)
    .sort((a, b) => a.date - b.date);
  return downsample(points, 240);
}

/** A price feed's [[ms, price]] as points, oldest first, at most 240. */
export function pricePoints(pairs) {
  const points = (Array.isArray(pairs) ? pairs : [])
    .map((p) => ({ date: Number(p?.[0]), value: Number(p?.[1]) }))
    .filter(isChartPoint)
    .sort((a, b) => a.date - b.date);
  return downsample(points, 240);
}

/** Days CoinGecko is asked for (0: all time; K priceHistory). */
export function priceDays(period) {
  return period === "day" ? 1 : period === "week" ? 7 : period === "month" ? 30 : 0;
}

/** Each chart's name, glyph, explanation and number format (K ExplorerChartMetric). */
export const METRICS = Object.freeze({
  hashrate: { title: "Hashrate", icon: "bolt", explanation: "How many hashes a second miners point at Kaspa. More hashrate makes the network harder to attack." },
  price: { title: "KAS Price", icon: "kaspa", explanation: "The price of one KAS in US dollars." },
  blockReward: { title: "Block Reward", icon: "hammer", stepped: true, explanation: "New KAS a block pays its miner. It drops a little every month and halves every year. In May 2025 blocks went from one to ten a second, so each block's reward became a tenth." },
  marketCap: { title: "Market Cap", icon: "chart", explanation: "The price of KAS times every KAS mined so far." },
  networkFees: { title: "Network Fees", icon: "gauge", bars: true, explanation: "Everything paid to get transactions into blocks, added up per day or month. The home screen shows the average fee one transaction paid yesterday." },
});

/** Network Fees has no 24 Hours: Kaspalytics' totals are daily. */
export function metricPeriods(metric) {
  return metric === "networkFees" ? PERIODS.filter((p) => p.id !== "day") : [...PERIODS];
}

export function metricFormat(metric, value, unit = "KAS") {
  const v = Number(value) || 0;
  switch (metric) {
    case "hashrate": return hashrateText(v);
    case "price": return v < 0.01 ? `$${v.toFixed(5)}` : `$${v.toFixed(4)}`;
    case "blockReward": return `${fraction(2, 4).format(v)} ${unit}`;
    case "marketCap": return compactUsd(v);
    // a single fee is tiny, a month's total is thousands
    case "networkFees": return `${v >= 1 ? fraction(1, 1).format(v) : fraction(2, 6).format(v)} ${unit}`;
    default: return String(v);
  }
}

/** Shorter, for the chart's axis. */
export function metricAxisLabel(metric, value) {
  const v = Number(value) || 0;
  if (v === 0) return metric === "price" || metric === "marketCap" ? "$0" : "0";
  switch (metric) {
    case "hashrate": return hashrateText(v);
    case "price": return v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(3)}`;
    case "blockReward": return fraction(0, 2).format(v);
    case "marketCap": return compactUsd(v);
    case "networkFees": return compact(1).format(v);
    default: return String(v);
  }
}

/** High, low and average; for bars the one still filling is left out (it would pull Low down). */
export function chartSummary(points, { bars = false } = {}) {
  const values = (bars ? (points || []).slice(0, -1) : (points || [])).map((p) => p.value);
  if (!values.length) return { high: 0, low: 0, average: 0 };
  return { high: Math.max(...values), low: Math.min(...values), average: values.reduce((s, v) => s + v, 0) / values.length };
}

/** Percent from the first point to `value`. */
export function chartChange(points, value) {
  const first = points?.[0]?.value || 0;
  return first > 0 ? ((value ?? first) - first) / first * 100 : 0;
}

/** The point nearest `date`; for bars, the bar whose span holds it. */
export function nearestPoint(points, date, { bars = false } = {}) {
  if (!points?.length) return null;
  if (bars) return [...points].reverse().find((p) => p.date <= date) || points[0];
  let best = points[0];
  for (const p of points) if (Math.abs(p.date - date) < Math.abs(best.date - date)) best = p;
  return best;
}

// MARK: - Network fees (Kaspalytics; K ExplorerKStats.loadKaspalytics)

/** Kaspalytics' undocumented chart API: daily since 2023-10, all of Kaspa, mainnet only. */
export const KASPALYTICS_FEES = "https://www.kaspalytics.com/api/charts/transactions/accepted/fees";

/** Its transactions per full day: "Standard" leaves out block rewards ("Coinbase"). */
export const KASPALYTICS_COUNTS = "https://www.kaspalytics.com/api/charts/transactions/accepted/count";

/** One dataset of a Kaspalytics chart answer as points, oldest first. */
export function kaspalyticsPoints(answer, label) {
  const labels = Array.isArray(answer?.labels) ? answer.labels : [];
  const data = (Array.isArray(answer?.datasets) ? answer.datasets : []).find((d) => d?.label === label)?.data;
  if (!Array.isArray(data)) return [];
  const out = [];
  labels.forEach((text, i) => {
    const value = data[i];
    const date = Date.parse(String(text));
    if (value == null || !Number.isFinite(Number(value)) || !Number.isFinite(date)) return;
    out.push({ date, value: Number(value) });
  });
  return out.sort((a, b) => a.date - b.date);
}

/** Daily totals summed into calendar months (UTC), for All Time. */
export function monthlySums(daily) {
  const sums = new Map();
  for (const p of daily || []) {
    const d = new Date(p.date);
    const month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    sums.set(month, (sums.get(month) || 0) + p.value);
  }
  return [...sums].map(([date, value]) => ({ date, value })).sort((a, b) => a.date - b.date);
}

/** The fees chart's points for `period`: 7 Days, 30 Days (daily) and All Time (monthly). */
export function feeSeries(daily, period) {
  if (!daily?.length) return null;
  if (period === "week") return daily.slice(-7);
  if (period === "month") return daily.slice(-30);
  if (period === "allTime") return monthlySums(daily);
  return null;
}

// MARK: - K Activity (K's indexer; K ExplorerKStats)

/** K Activity's periods: 24 Hours, 7 Days and All Time (owner, 2026-11-25: no 30 Days). */
export const K_ACTIVITY_PERIODS = Object.freeze(["day", "week", "allTime"]);

/** `/stats` keys -> what the card calls them. `selfStash` and `groupUpdates` are machinery (a
 *  handshake's saved copy, group control), not left out by accident. */
export const K_CATEGORIES = Object.freeze([
  ["messages", "kachatMessage"], ["groupMessages", "kachatMessage"], ["handshakes", "handshake"],
  ["payments", "payment"], ["paymentNotices", "paymentNotice"], ["kaposts", "kapost"],
  ["kapostActions", "kapost"], ["publicChats", "publicChat"], ["chessMoves", "chessMove"],
  ["kachatNames", "kachatName"], ["kusdtTransfers", "kusdtTransfer"], ["kusdtSwaps", "kusdtSwap"],
  ["arcadeScores", "arcadeStamp"],
]);

/** Counts by `/stats` key -> counts by kind ({ kind: count }), only the keys K shows. */
export function kindCounts(values) {
  const counts = {};
  for (const [key, kind] of K_CATEGORIES) {
    const v = values?.[key];
    if (v == null || !Number.isFinite(Number(v))) continue;
    counts[kind] = (counts[kind] || 0) + Number(v);
  }
  return counts;
}

/** A window's numbers: `{ period, counts, bars|null, previousTotal|null, total, change|null, ranked }`. */
export function kActivity(period, counts, { bars = null, previousTotal = null } = {}) {
  const total = Object.values(counts).reduce((s, v) => s + v, 0);
  const change = previousTotal > 0 && period !== "allTime" ? (total - previousTotal) / previousTotal * 100 : null;
  const ranked = Object.entries(counts).map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
  return { period, counts, bars, previousTotal, total, change, ranked };
}

/** `/stats` (24 Hours, 7 Days, All Time by category) -> `{ activity: { day, week, allTime }, periods }`,
 *  each period left off where nothing is served for it. Null when nothing is. */
export function activityFromStats(stats) {
  const categories = stats?.categories && typeof stats.categories === "object" ? stats.categories : null;
  if (!categories) return null;
  const pick = (field) => {
    const values = {};
    for (const [key, counts] of Object.entries(categories)) if (counts?.[field] != null) values[key] = counts[field];
    const out = kindCounts(values);
    return Object.keys(values).length && Object.keys(out).length ? out : null;
  };
  const activity = {};
  const day = pick("last24h"); if (day) activity.day = kActivity("day", day);
  const week = pick("last7d"); if (week) activity.week = kActivity("week", week);
  const all = pick("total"); if (all) activity.allTime = kActivity("allTime", all);
  const periods = K_ACTIVITY_PERIODS.filter((p) => activity[p]);
  return periods.length ? { activity, periods } : null;
}

/** `/stats/activity?period=` names. */
export const RICH_PERIOD_NAMES = Object.freeze({ day: "day", week: "week", allTime: "all" });

/** One `/stats/activity?period=` answer (categories, the window before, the bars) as a window. */
export function activityFromRich(period, answer) {
  if (!answer?.categories || typeof answer.categories !== "object") return null;
  const bars = Array.isArray(answer.series)
    ? [...answer.series].filter((b) => Number.isFinite(Number(b?.t))).sort((a, b) => a.t - b.t).map((b) => Number(b.count) || 0)
    : null;
  const previous = answer.previous && typeof answer.previous === "object"
    ? Object.values(kindCounts(answer.previous)).reduce((s, v) => s + v, 0) : null;
  return kActivity(period, kindCounts(answer.categories), { bars, previousTotal: period === "allTime" ? null : previous });
}

/** What the change compares with, and the bars' two ends (K ExplorerKPeriod). */
export const K_PERIOD_TEXT = Object.freeze({
  day: { comparison: "vs the day before", start: "24h ago", end: "now", meaning: "Transactions per hour" },
  week: { comparison: "vs the week before", start: "7 days ago", end: "today", meaning: "Transactions per day" },
  month: { comparison: "vs the 30 days before", start: "30 days ago", end: "today", meaning: "Transactions per day" },
  allTime: { comparison: null, start: "Launch", end: "today", meaning: "Transactions per month" },
});

// MARK: - Network Activity (K 3404f8b7 ExplorerNetworkActivity, owner 2026-12-29): everything put on chain by anyone, not only K.
// Each transaction counted once, block rewards left out. 24 Hours and All Time are kaspa.stream's, 7 Days is Kaspalytics' (full
// days), kaspa.stream's when it doesn't answer and on testnet.

const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS;
/** Two weeks of hours: a week, and the one before it. */
export const NETWORK_HOURS = 14 * 24;
const countOf = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e15 ? Math.floor(value) : null);

/** `/transactions/count/`: every transaction since Kaspa's launch, or null. */
export function transactionsEver(answer) { return countOf(answer?.regular); }

/** The months ("2026-12", UTC) `/transactions/count/<month>` is asked for to have two weeks of hours. */
export function networkMonths(now = Date.now()) {
  // a few hours more than needed: the newest hour served may be a couple behind
  const month = (at) => new Date(at).toISOString().slice(0, 7);
  return [...new Set([month(now - (NETWORK_HOURS + 6) * HOUR_MS), month(now)])];
}

/** The network's transactions per hour, oldest first, up to the newest hour served. Null unless every hour is there, so a missing
 *  month never reads as a quiet one. */
export function hourlyTransactions(months, now = Date.now()) {
  const byHour = new Map();
  for (const month of months || []) {
    for (const hour of Array.isArray(month) ? month : []) {
      const count = countOf(hour?.regular), at = Number(hour?.timestamp);
      if (count != null && Number.isFinite(at)) byHour.set(at, count);
    }
  }
  let newest = -Infinity;
  for (const at of byHour.keys()) if (at > newest) newest = at;
  if (!(now - newest < 6 * HOUR_MS)) return null;
  const out = [];
  for (let back = NETWORK_HOURS - 1; back >= 0; back -= 1) {
    const count = byHour.get(newest - back * HOUR_MS);
    if (count == null) return null;
    out.push(count);
  }
  return out;
}

/** The last two weeks' transactions per full day (UTC) from Kaspalytics, oldest first; null unless every day is there. */
export function kaspalyticsDays(answer, now = Date.now()) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const days = kaspalyticsPoints(answer, "Standard").filter((p) => countOf(p.value) != null && p.date < today).slice(-14);
  if (days.length !== 14 || days[13].date - days[0].date !== 13 * DAY_MS || today - days[13].date > 2 * DAY_MS) return null;
  return days.map((p) => countOf(p.value));
}

/** The last `length` of `counts` (an hour or a day each, oldest first) against the `length` before them, in `bars` bars.
 *  `{ period, total, change|null, bars, source }`; null when there aren't that many. */
export function networkWindow(period, counts, { length, bars, source }) {
  if (!Array.isArray(counts) || counts.length < length) return null;
  const sum = (some) => some.reduce((a, b) => a + b, 0);
  const last = counts.slice(-length), before = counts.slice(0, -length).slice(-length), step = length / bars, total = sum(last);
  const previous = before.length === length ? sum(before) : 0;
  return {
    period, total, source, change: previous > 0 ? (total - previous) / previous * 100 : null,
    bars: Array.from({ length: bars }, (_, i) => sum(last.slice(i * step, (i + 1) * step))),
  };
}

// MARK: - Mining Estimate (K ExplorerMiningEstimate, moved from Portfolio)

/** Miners talk in TH/s (one KS5 Pro is about 21), so that is the default. */
export const HASHRATE_UNITS = Object.freeze([
  { key: "gh", label: "GH/s", scale: 1e9 },
  { key: "th", label: "TH/s", scale: 1e12 },
  { key: "ph", label: "PH/s", scale: 1e15 },
]);

/** Daily KAS for `yourHs` of `networkHs` at `rewardKas` a block, ten blocks a second. Straight
 *  proportional share: no pool fee, power cost or luck. Null when any figure is missing. */
export function dailyKasEstimate({ yourHs, networkHs, rewardKas }) {
  const yours = Number(yourHs);
  const network = Number(networkHs);
  const reward = Number(rewardKas);
  if (!(yours > 0) || !(network > 0) || !(reward > 0)) return null;
  return reward * 10 * 86_400 * yours / network;
}

/** Typed hashrate ("1,200.5") as a number, or null. */
export function typedNumber(text) {
  const bare = String(text ?? "").replace(/,/g, "").trim();
  if (!bare || !/^\d*\.?\d*$/.test(bare)) return null;
  const n = Number(bare);
  return Number.isFinite(n) ? n : null;
}

/** Typed digits grouped as you type ("1200000" -> "1,200,000"), the fraction left as typed. */
export function groupTyped(text) {
  const raw = String(text ?? "").replace(/[^\d.]/g, "");
  const dot = raw.indexOf(".");
  const whole = (dot < 0 ? raw : raw.slice(0, dot)).replace(/^0+(?=\d)/, "");
  const frac = dot < 0 ? null : raw.slice(dot + 1).replace(/\./g, "");
  const groupedWhole = whole ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : (frac != null ? "0" : "");
  return frac == null ? groupedWhole : `${groupedWhole}.${frac}`;
}
