// The Kaspa another wallet left on these words' other addresses (K 79dc29e8 OtherWalletFunds, KASPIUM_IMPORT_GAP.md). K opens
// one address of m/44'/111111'/0'/0; Kaspium and others spread one seed over many of them and put every send's change on
// m/44'/111111'/0'/1, which K never looked at, so an import showed part of the balance or none of it. K finds that Kaspa and
// offers to move it in. It's never part of the account: nothing watches those addresses, and none is offered as the Chatting
// Address. No DOM and no network here: the caller hands in how to ask.
import { NETWORK_ID } from "./utils.js";
import { masterFromPhrase, sourceFamilyImportSearchDepth } from "./wallet.js";
import { buildMultiSendTx, planMultiSend, MAX_SEND_INPUT_LIMIT } from "./transactions.js";
import { vaultPriced } from "./timed-vault.js";

/** receive, change: the standard paths. The legacy two: KDX's older m/44'/972/0'/<chain>'/<i>'. The ECDSA two: Kaspium's
 *  ECDSA wallets, the standard paths with the other kind of address, which K can't sign for, only say so. */
export const OTHER_WALLET_CHAINS = Object.freeze(["receive", "change", "legacyReceive", "legacyChange", "ecdsaReceive", "ecdsaChange"]);
export const isEcdsaChain = (chain) => chain === "ecdsaReceive" || chain === "ecdsaChange";
export const isChangeChain = (chain) => chain === "change" || chain === "legacyChange" || chain === "ecdsaChange";
const isLegacyChain = (chain) => chain === "legacyReceive" || chain === "legacyChange";
// 972 isn't hardened, its chains and indexes are (as identityDerivationPath)
const PARENTS = { receive: "m/44'/111111'/0'/0", change: "m/44'/111111'/0'/1", legacyReceive: "m/44'/972/0'/0'", legacyChange: "m/44'/972/0'/1'" };
const parentOf = (chain) => (chain === "ecdsaReceive" ? "receive" : chain === "ecdsaChange" ? "change" : chain);

/** Kaspium stops after 30 unused addresses in a row, so nothing of its can sit past that. */
export const OTHER_WALLET_GAP = 30;
/** However a server answers, a chain ends here. */
export const OTHER_WALLET_LIMIT = 1_000;
/** Less than this isn't worth asking about: anyone can send a speck to an old address. */
export const OTHER_WALLET_LEAST_SOMPI = 5_000_000n;

const lower = (value) => String(value || "").toLowerCase();
export const sumPlaces = (places) => (places || []).reduce((total, place) => total + BigInt(place.sompi), 0n);
/** What K can move in; empty when it isn't worth it. */
export function movablePlaces(funds) {
  const found = (funds?.places || []).filter((place) => !isEcdsaChain(place.chain));
  return sumPlaces(found) > OTHER_WALLET_LEAST_SOMPI ? found : [];
}
/** What only the other wallet can move; empty when it isn't worth saying. */
export function ecdsaPlaces(funds) {
  const found = (funds?.places || []).filter((place) => isEcdsaChain(place.chain));
  return sumPlaces(found) > OTHER_WALLET_LEAST_SOMPI ? found : [];
}
export const fundsWithout = (funds, address) => (funds && address ? { places: funds.places.filter((place) => lower(place.address) !== lower(address)) } : funds);

/** Each chain's parent key, for one search or one move: `free()` when it's over. */
export function otherWalletKeys(kaspa, { mnemonic, passphrase = "", passphraseForm = "nfkd" }) {
  const master = masterFromPhrase(kaspa, mnemonic, passphrase, passphraseForm);
  let nodes = {};
  try { for (const [name, path] of Object.entries(PARENTS)) nodes[name] = master.derivePath(path); } finally { master.free?.(); }
  const keyAt = (chain, index) => {
    const node = nodes[parentOf(chain)];
    if (!node || !Number.isInteger(index) || index < 0 || index >= OTHER_WALLET_LIMIT) throw new Error("No such address.");
    const child = node.deriveChild(index, isLegacyChain(chain));
    try { return child.toPrivateKey(); } finally { child.free?.(); }
  };
  return {
    addressAt(chain, index) {
      const key = keyAt(chain, index);
      try { return String((isEcdsaChain(chain) ? key.toAddressECDSA(NETWORK_ID) : key.toAddress(NETWORK_ID)).toString()); } finally { key.free?.(); }
    },
    privateKeyHexAt(chain, index) {
      const key = keyAt(chain, index);
      try { return key.toString(); } finally { key.free?.(); }
    },
    free() { for (const node of Object.values(nodes)) node.free?.(); nodes = {}; },
  };
}

/**
 * Looks along every chain another wallet could have used, each until 30 addresses in a row were never used. "Used" is what the
 * REST history or a node says: the history alone missed coins.
 *   activity(addresses) -> `{ used: Set, isFromMemory }` (ui/addresses-ever-used.js), a Map of the used ones, or null when it
 *   couldn't be asked. `isFromMemory`: some "never used" are from an earlier look, so a node has to say what landed since
 *   coins(addresses) -> [{ address, sompi, isCovenant }], throwing when no node answers
 *   isKnown(address): an account on this device, whose Kaspa is its own
 *   still(): false stops it (another account, a newer search)
 * `{ places: [{ chain, index, address, sompi }], isPartial, missedECDSA }`, or null when it couldn't be checked, which is never
 * "nothing". `isPartial`: the server that knows which were used didn't answer, only a node, which can't see one that's empty
 * now, so there may be more than this. `missedECDSA`: nobody could say about those (K 38e3570e, audit 2026-12-28 M9).
 */
export async function findOtherWalletFunds(keys, { activity, coins, isKnown = () => false, still = () => true, pause = () => new Promise((resolve) => setTimeout(resolve, 0)) }) {
  const usedOf = async (window) => {
    const addresses = window.map((one) => one.address);
    if (!addresses.length) return { used: new Set(), isWhole: true };
    const [history, held] = await Promise.all([
      Promise.resolve(activity(addresses)).catch(() => null),
      Promise.resolve(coins(addresses)).catch(() => null),
    ]);
    if (!held && (!history || history.isFromMemory)) return null;
    return { used: new Set([...(history ? (history.used ?? history).keys() : []), ...(held || []).map((coin) => coin.address)].map(lower)), isWhole: Boolean(history) };
  };
  const walks = Object.fromEntries(OTHER_WALLET_CHAINS.map((chain) => [chain, { next: 0, lastUsed: -1, isOver: false }]));
  const used = [];
  let isPartial = false, missedECDSA = false;
  for (;;) {
    const window = [];
    for (const chain of OTHER_WALLET_CHAINS) {
      const walk = walks[chain];
      if (walk.isOver) continue;
      // K's own import looks this deep on the receive chain, whatever the gaps
      const first = chain === "receive" ? sourceFamilyImportSearchDepth("kaspaStandard") : OTHER_WALLET_GAP;
      const end = Math.min(OTHER_WALLET_LIMIT, Math.max(first, walk.lastUsed + 1 + OTHER_WALLET_GAP));
      if (walk.next >= end) { walk.isOver = true; continue; }
      for (let index = walk.next; index < end; index += 1) window.push({ chain, index, address: keys.addressAt(chain, index) });
      walk.next = end;
      await pause();
      if (!still()) return null;
    }
    if (!window.length) break;
    // apart: a server that doesn't know ECDSA addresses mustn't lose the rest
    const [plain, ecdsa] = await Promise.all([usedOf(window.filter((one) => !isEcdsaChain(one.chain))), usedOf(window.filter((one) => isEcdsaChain(one.chain)))]);
    if (!plain || !still()) return null;
    if (!plain.isWhole || ecdsa?.isWhole === false) isPartial = true;
    if (!ecdsa) missedECDSA = true;
    if (!ecdsa) for (const chain of OTHER_WALLET_CHAINS) if (isEcdsaChain(chain)) walks[chain].isOver = true;
    for (const one of window) {
      if (!(isEcdsaChain(one.chain) ? ecdsa : plain)?.used.has(lower(one.address))) continue;
      used.push(one);
      // each chain's window is in order: the last one seen is the highest
      walks[one.chain].lastUsed = one.index;
    }
  }
  const others = used.filter((one) => !isKnown(one.address));
  if (!others.length) return isPartial ? null : { places: [], isPartial, missedECDSA };
  let held;
  try { held = await coins(others.map((one) => one.address)); } catch { return null; }
  if (!still()) return null;
  const sums = new Map();
  // a coin a covenant holds (kUSDT, a username) isn't Kaspa to move
  for (const coin of held) if (!coin.isCovenant) sums.set(lower(coin.address), (sums.get(lower(coin.address)) ?? 0n) + BigInt(coin.sompi));
  const places = others.map((one) => ({ ...one, sompi: sums.get(lower(one.address)) ?? 0n })).filter((place) => place.sompi > 0n);
  return isPartial && !places.length ? null : { places, isPartial, missedECDSA };
}

/**
 * Everything those addresses can spend to `to`, signed, in as many transactions as it takes, the largest coins first.
 * `coins`: `[{ address, sompi, entry }]`, free to spend; `signers`: `{ [address]: { privateKey } }`; `feeRate`: sompi a gram,
 * 0 for the least. A coin that costs more to spend than it holds stays, and so does a last batch that can't pay its own way.
 * `[{ transaction, txId, amount, feeSompi, coins }]`.
 */
export function buildOtherWalletMoves(kaspa, { coins, to, signers, feeRate = 0 }) {
  // an input weighs about 1,118 grams
  const coinCost = BigInt(Math.trunc(1_200 * Math.max(Number(feeRate) || 0, 100)));
  const nameOf = (coin) => `${coin.entry?.outpoint?.transactionId}:${coin.entry?.outpoint?.index}`;
  const sorted = coins.filter((coin) => coin.sompi > coinCost)
    .sort((a, b) => (a.sompi === b.sompi ? (nameOf(a) < nameOf(b) ? 1 : -1) : a.sompi < b.sompi ? 1 : -1));
  const moves = [];
  for (let start = 0; start < sorted.length; start += MAX_SEND_INPUT_LIMIT) {
    const batch = new Map();
    for (const coin of sorted.slice(start, start + MAX_SEND_INPUT_LIMIT)) batch.set(coin.address, [...(batch.get(coin.address) || []), coin.entry]);
    const sources = [...batch].map(([address, entries]) => ({ address, isQuantum: false, isChatting: false, entries }));
    const send = (extraFeeSompi) => planMultiSend({ kaspa, sources, amountSompi: null, recipientAddress: to, extraFeeSompi });
    let plan;
    // too little to pay its own way: it stays, and so does all that's smaller
    try { plan = send(0n); } catch { break; }
    const paid = plan.feeSompi, priced = vaultPriced(paid, feeRate, { moving: plan.amount + paid });
    if (priced > paid) { try { plan = send(priced - paid); } catch { /* the least, then */ } }
    const transaction = buildMultiSendTx(kaspa, plan, { recipientAddress: to, signers });
    moves.push({ transaction, txId: String(transaction.id).toLowerCase(), amount: plan.amount, feeSompi: plan.feeSompi, spends: plan.spentOutpoints, coins: plan.coins });
  }
  return moves;
}
