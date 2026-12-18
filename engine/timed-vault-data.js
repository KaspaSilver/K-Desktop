// Timed Vaults' backup on chain (K 5.6 WaitingPeriodManager.swift's VaultMarker, VaultData, VaultPayment and the temporary
// paying address; owner 2026-12-15): so the account's words alone bring every vault back from any full node's UTXO set.
//
// - A marker coin per vault at one of 32 KIP-22 addresses made from the words: 0.2 KAS plus the vault's wait in minutes and
//   its random number, XORed with a mask from the words (`vaultMarkerAmount`).
// - 35 data coins per setup: the Recovery Phrase's two public keys and the Trusted Address's script, 105 bytes in the last
//   digits of 35 amounts, XORed with a stream from the words (`encodeVaultData`, `readVaultData`).
// - A temporary KIP-22 paying address per setup (`vaultFund`): one ordinary send fills it, and it pays each coin, so the
//   account's own address isn't tied to the vault.
//
// Pure and deterministic: keys, addresses, amounts and the KIP-22 spends that pay or give back these coins. No node, no
// storage. Every key name is K's (CovenantKeys.derive, network-named: engine/timed-vault.js vaultDerive).
//
// API (all `network` arguments default to the page's network):
//   VAULT_MARKER_SLOTS, VAULT_MARKER_BASE, VAULT_MARKER_CLOSE_COST
//   vaultMarkerKey/Redeem/Address({ root, generation, slot, closed, network }), vaultMarkerAmount(vault, root, { closed, network })
//   vaultOfMarker({ amount, root, generation, slot, closed, network }) -> VaultID | null
//   VAULT_DATA_COINS, VAULT_DATA_BASE, VAULT_DATA_VERSION
//   vaultDataKey/Redeem/Address({ root, generation, coin, network }), isVaultDataAmount(amount)
//   encodeVaultData({ recovery, safe, trusted }, root, generation, network) -> bigint[35] | null
//   readVaultData(amounts[35][], root, generation, network) -> { kind: "keys", keys } | { kind: "newer"|"older"|"incomplete"|"unreadable" }
//   decodeVaultData(amounts[35], root, generation, network) -> keys | null
//   vaultFund({ root, generation, network }) -> { address, key, redeem }
//   VAULT_SPECK_SOMPI, VAULT_LEAST_HOLD_SOMPI, isWorthMoving(coins), splitVaultCoins(coins)
//   VAULT_PAYMENT_MOST_FEE_SOMPI, VAULT_PAYMENT_USUAL_FEE_SOMPI, VAULT_BACKUP_MOST_SOMPI, VAULT_MARKER_PAYER_SOMPI
//   vaultMarkerCandidates(markers), isVaultDataMostlyThere(dataCoins)
//   buildKip22Spend({ coins, key, redeem, outputs(fee) }), buildVaultReturn({ coins, key, redeem, to })
//   vaultPaymentFee({ fund, outputs, feeRate }), buildVaultPayment({ fund, outputs, coins, fee })
// Coins: `{ transactionId, index, amountSompi, blockDaaScore? }`. A spend: as engine/contract-spend.js buildContractSpend
// answers, so engine/contract-spend.js submitContractSpend sends it.
import { sha256 } from "@noble/hashes/sha2.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concat, unhex, p2shScript, pushData } from "./kachat-names/codec.js";
import { p2shAddress } from "./kachat-names/registry-state.js";
import { computeSighash, restModelTxIdHex, scriptPublicKeyFromAddress } from "./payment-signatures.js";
import { ContractSpendError } from "./contract-spend.js";
import {
  vaultDerive, vaultPublicKey, VaultID, DEFAULT_VAULT_NETWORK, VAULT_GENERATIONS, VAULT_MAX_COINS, vaultPriced, storageMass,
} from "./timed-vault.js";

const big = (value) => BigInt(value ?? 0);
const sumOf = (coins) => coins.reduce((sum, coin) => sum + big(coin.amountSompi), 0n);

/** `<x-only key> OP_CHECKSIG`: the redeem script of every KIP-22 address here. */
export const kip22Redeem = (publicKey) => concat([0x20], publicKey, [0xac]);
const addressOfRedeem = (redeem) => p2shAddress(p2shScript(redeem))?.toLowerCase() ?? null;
const redeemOfKey = (key) => { const shown = vaultPublicKey(key); return shown ? kip22Redeem(shown) : null; };

// MARK: - Marker coins (K VaultMarker)

export const VAULT_MARKER_SLOTS = 32;
export const VAULT_MARKER_BASE = 20_000_000n;
/** A vault could be closed for a day (2026-12-15): its coin moved to its slot's closed address, this much smaller. Still
 *  read; nothing makes one. */
export const VAULT_MARKER_CLOSE_COST = 1_000_000n;

export const vaultMarkerKey = ({ root, generation, slot, closed = false, network = DEFAULT_VAULT_NETWORK }) =>
  vaultDerive(root, `vault:${closed ? "closed-mark" : "mark"}:${generation}:${slot}`, network);
export const vaultMarkerRedeem = (place) => redeemOfKey(vaultMarkerKey(place));
export const vaultMarkerAddress = (place) => { const redeem = vaultMarkerRedeem(place); return redeem ? addressOfRedeem(redeem) : null; };
const markerMask = (root, generation, slot, network) => vaultDerive(root, `vault:mark-mask:${generation}:${slot}`, network, 3).reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
/** K VaultMarker.amount. */
export function vaultMarkerAmount(vault, root, { closed = false, network = DEFAULT_VAULT_NETWORK } = {}) {
  const id = vault instanceof VaultID ? vault : new VaultID(vault);
  const plain = (BigInt(id.nonce) << 16n) | BigInt(id.wait / 60);
  return VAULT_MARKER_BASE + (plain ^ markerMask(root, id.generation, id.slot, network)) - (closed ? VAULT_MARKER_CLOSE_COST : 0n);
}
/** The vault a coin of this amount at this slot names; null when it names none (K VaultMarker.vault). */
export function vaultOfMarker({ amount, root, generation, slot, closed = false, network = DEFAULT_VAULT_NETWORK }) {
  const full = big(amount) + (closed ? VAULT_MARKER_CLOSE_COST : 0n);
  if (full < VAULT_MARKER_BASE || full - VAULT_MARKER_BASE >= 1n << 24n) return null;
  const plain = Number((full - VAULT_MARKER_BASE) ^ markerMask(root, generation, slot, network));
  if (plain >= 1 << 23) return null;
  const vault = VaultID.of({ generation, slot, nonce: plain >> 16, wait: (plain & 0xffff) * 60 });
  return vault.isValid ? vault : null;
}

// MARK: - Data coins (K VaultData)

export const VAULT_DATA_COINS = 35;
export const VAULT_DATA_BASE = 20_000_000n;
export const VAULT_DATA_VERSION = 3;
const DATA_LENGTH = VAULT_DATA_COINS * 3;

export const vaultDataKey = ({ root, generation, coin, network = DEFAULT_VAULT_NETWORK }) => vaultDerive(root, `vault:data:${generation}:${coin}`, network);
export const vaultDataRedeem = (place) => redeemOfKey(vaultDataKey(place));
export const vaultDataAddress = (place) => { const redeem = vaultDataRedeem(place); return redeem ? addressOfRedeem(redeem) : null; };
/** Its own stream for every generation: never one stream over two different contents. */
const dataStream = (root, generation, network) => vaultDerive(root, `vault:data-stream:${generation}`, network, DATA_LENGTH);
export const isVaultDataAmount = (amount) => { const value = big(amount); return value >= VAULT_DATA_BASE && value - VAULT_DATA_BASE < 1n << 24n; };

/** The 35 amounts, in order; null for keys that can't be (K VaultData.encode). */
export function encodeVaultData({ recovery, safe, trusted }, root, generation, network = DEFAULT_VAULT_NETWORK) {
  if (recovery?.length !== 32 || safe?.length !== 32 || !(trusted?.length >= 1 && trusted.length <= 35)) return null;
  let plain = concat([VAULT_DATA_VERSION], recovery, safe, [trusted.length], trusted, new Uint8Array(35 - trusted.length));
  plain = concat(plain, sha256(plain).slice(0, 4));
  const pad = dataStream(root, generation, network);
  const amounts = [];
  for (let j = 0; j < VAULT_DATA_COINS; j += 1) {
    const value = ((plain[3 * j] ^ pad[3 * j]) << 16) | ((plain[3 * j + 1] ^ pad[3 * j + 1]) << 8) | (plain[3 * j + 2] ^ pad[3 * j + 2]);
    amounts.push(VAULT_DATA_BASE + BigInt(value));
  }
  return amounts;
}

/** What a setup's data coins say, from everything at each place, the likeliest first: the first of each, then the others a
 *  stranger's coin hid (audit 2026-12-16 V1). At most 65,536 tries (K VaultData.read). */
export function readVaultData(amounts, root, generation, network = DEFAULT_VAULT_NETWORK) {
  if (amounts?.length !== VAULT_DATA_COINS || !amounts.every((list) => list?.length && list.every(isVaultDataAmount))) return { kind: "incomplete" };
  const pad = dataStream(root, generation, network), plain = new Uint8Array(DATA_LENGTH);
  const put = (index, amount) => {
    const value = Number(big(amount) - VAULT_DATA_BASE);
    plain[3 * index] = ((value >> 16) & 0xff) ^ pad[3 * index];
    plain[3 * index + 1] = ((value >> 8) & 0xff) ^ pad[3 * index + 1];
    plain[3 * index + 2] = (value & 0xff) ^ pad[3 * index + 2];
  };
  const isWhole = () => { const check = sha256(plain.slice(0, 101)).slice(0, 4); return check.every((byte, i) => byte === plain[101 + i]); };
  const keys = () => {
    const count = plain[65];
    if (plain[0] !== VAULT_DATA_VERSION || count < 1 || count > 35 || !isWhole()) return null;
    return { recovery: plain.slice(1, 33), safe: plain.slice(33, 65), trusted: plain.slice(66, 66 + count) };
  };
  for (let index = 0; index < VAULT_DATA_COINS; index += 1) put(index, amounts[index][0]);
  let found = keys();
  if (found) return { kind: "keys", keys: found };
  if (plain[0] !== VAULT_DATA_VERSION && isWhole()) return { kind: plain[0] > VAULT_DATA_VERSION ? "newer" : "older" };
  const several = [];
  for (let index = 0; index < VAULT_DATA_COINS; index += 1) if (amounts[index].length > 1) several.push(index);
  if (!several.length) return { kind: "unreadable" };
  const picks = new Array(several.length).fill(0);
  for (let tries = 1; tries < 65_536; tries += 1) {
    // the next combination, as a number goes up by one
    let at = 0;
    while (at < several.length) {
      const index = several[at];
      picks[at] = (picks[at] + 1) % amounts[index].length;
      put(index, amounts[index][picks[at]]);
      if (picks[at] !== 0) break;
      at += 1;
    }
    if (at === several.length) break;
    found = keys();
    if (found) return { kind: "keys", keys: found };
  }
  return { kind: "unreadable" };
}
/** The keys back from the 35 amounts in order; null when any is off, or they were made from other words (K VaultData.decode). */
export function decodeVaultData(amounts, root, generation, network = DEFAULT_VAULT_NETWORK) {
  if (amounts?.length !== VAULT_DATA_COINS) return null;
  const read = readVaultData(amounts.map((amount) => [amount]), root, generation, network);
  return read.kind === "keys" ? read.keys : null;
}

// MARK: - The temporary paying address (K WaitingPeriodManager.fund)

/** Per setup, from the words: filled by one ordinary send, it pays each backup coin. */
export function vaultFund({ root, generation, network = DEFAULT_VAULT_NETWORK }) {
  const key = vaultDerive(root, `vault:fund:${generation}`, network), redeem = redeemOfKey(key), address = redeem && addressOfRedeem(redeem);
  return address ? { address, key, redeem } : null;
}

// MARK: - Specks, batches, what the backup costs (K WaitingPeriodManager statics)

/** Anyone can send specks to an address that's been on chain, and no transaction can move them: up to this much is nothing. */
export const VAULT_SPECK_SOMPI = 5_000_000n;
/** The least that's believed to be a withdrawal K didn't start. */
export const VAULT_LEAST_HOLD_SOMPI = 10_000_000n;
/** Specks anyone can send there don't stop the rest from moving. */
export const isWorthMoving = (coins) => sumOf(coins) > VAULT_SPECK_SOMPI;
/** One address's coins as spends of at most eight, the largest first; specks no transaction can move are left out (K split). */
export function splitVaultCoins(coins) {
  const sorted = [...coins].sort((a, b) => (big(b.amountSompi) > big(a.amountSompi) ? 1 : big(b.amountSompi) < big(a.amountSompi) ? -1 : 0));
  const out = [];
  for (let start = 0; start < sorted.length; start += VAULT_MAX_COINS) out.push(sorted.slice(start, start + VAULT_MAX_COINS));
  return out.filter(isWorthMoving);
}
/** On a busy network one payment can pay ten times the usual, and no more (K VaultPayment). */
export const VAULT_PAYMENT_MOST_FEE_SOMPI = 10_000_000n;
export const VAULT_PAYMENT_USUAL_FEE_SOMPI = 300_000n;
/** The most a first vault's backup can cost: 35 data coins at their largest, their fees, the payment that fills the
 *  temporary address and the first vault's marker; up to the next tenth of a Kaspa (K backupMostSompi). */
export const VAULT_BACKUP_MOST_SOMPI = (() => {
  const most = BigInt(VAULT_DATA_COINS) * (VAULT_DATA_BASE + (1n << 24n) - 1n + VAULT_PAYMENT_USUAL_FEE_SOMPI) + VAULT_MARKER_BASE + (1n << 24n) - 1n + 2_000_000n + 5_000_000n;
  return ((most + 9_999_999n) / 10_000_000n) * 10_000_000n;
})();
/** What the payer of one more vault's backup coin must hold (K markerPayerSompi). */
export const VAULT_MARKER_PAYER_SOMPI = 100_000_000n;

/** The vaults a setup's marker coins name, the oldest at each place first (`isFirst`), a few of each: a stranger's coin there
 *  can read as one too (audit 2026-12-16 V1). `markers`: `[{ slot, closed, coin, vault }]` (K candidates). */
export function vaultMarkerCandidates(markers) {
  const found = [], count = new Map();
  const sorted = [...markers].sort((a, b) => (big(a.coin.blockDaaScore) < big(b.coin.blockDaaScore) ? -1 : big(a.coin.blockDaaScore) > big(b.coin.blockDaaScore) ? 1 : 0));
  for (const marker of sorted) {
    if (!marker.vault) continue;
    const place = `${marker.slot}:${marker.closed}`, before = count.get(place) || 0;
    count.set(place, before + 1);
    if (before < 8 && !found.some((entry) => entry.vault.raw === marker.vault.raw)) found.push({ vault: marker.vault, isFirst: before === 0 });
  }
  return found;
}
/** More than half of a setup's places hold a coin that could be its own (audit 2026-12-16 VR-2). `dataCoins`: `{ index: coins }`. */
export const isVaultDataMostlyThere = (dataCoins) => Object.values(dataCoins).filter((coins) => coins.some((coin) => isVaultDataAmount(coin.amountSompi))).length > VAULT_DATA_COINS / 2;

// MARK: - KIP-22 spends

/** What the network asks at least: 100 sompi a gram of the heavier of compute mass and twice the size (engine/contract-spend.js). */
function minimumFee(inputs, scriptLength, outputs) {
  const bytes = 2 + 8 + inputs * (36 + 8 + scriptLength + 8) + 8 + outputs.reduce((sum, output) => sum + 18 + output.script.length, 0) + 8 + 20 + 8 + 32 + 8;
  const compute = bytes + outputs.reduce((sum, output) => sum + (2 + output.script.length) * 10, 0) + inputs * 1000;
  return BigInt(Math.max(compute, bytes * 2)) * 100n;
}
const harmonic = (values) => values.reduce((sum, value) => sum + 1_000_000_000_000n / (value > 0n ? value : 1n), 0n);
function fitsStorageMass(inputs, outputs) {
  if (!outputs.every((value) => value > 0n)) return false;
  const relaxed = outputs.length === 1 || inputs.length === 1 || (outputs.length === 2 && inputs.length === 2);
  const total = inputs.reduce((sum, value) => sum + value, 0n);
  const spent = relaxed ? harmonic(inputs) : BigInt(inputs.length) * (1_000_000_000_000n / (total / BigInt(inputs.length) || 1n));
  return harmonic(outputs) - spent <= 100_000n;
}

/** Coins of one KIP-22 address (`<key> OP_CHECKSIG` behind P2SH), signed with `key`. `outputs(fee)`: `[{ value, script }]`,
 *  or null when there isn't enough. Each signature script is the signature, then the redeem script. */
export function buildKip22Spend({ coins, key, redeem, outputs }) {
  if (!coins?.length) throw new ContractSpendError("No coins to spend");
  const lockingScript = p2shScript(redeem), tail = pushData(redeem);
  const free = outputs(0n);
  if (!free) throw new ContractSpendError("Amount is too small to cover the network fee");
  const paid = outputs(minimumFee(coins.length, 66 + tail.length, free));
  const amounts = coins.map((coin) => big(coin.amountSompi));
  if (!paid || !fitsStorageMass(amounts, paid.map((output) => output.value))) throw new ContractSpendError("Amount is too small to cover the network fee");
  const model = {
    version: 0, lockTime: 0n, gas: 0n, payload: new Uint8Array(0), subnetworkId: new Uint8Array(20),
    inputs: coins.map((coin) => ({ txid: unhex(coin.transactionId), index: Number(coin.index), sequence: 0n, sigOpCount: 1 })),
    outputs: paid.map((output) => ({ amount: output.value, scriptVersion: 0, script: output.script, covenant: null })),
  };
  const scripts = coins.map((_, index) => concat([0x41], schnorr.sign(computeSighash(model, index, lockingScript, amounts[index]), key), [0x01], tail));
  const total = amounts.reduce((sum, value) => sum + value, 0n), out = paid.reduce((sum, output) => sum + output.value, 0n);
  return { model, scripts, coins, lockingScript, fee: total - out, txId: restModelTxIdHex(model) };
}
const scriptOf = (address) => { const script = scriptPublicKeyFromAddress(address); if (!script) throw new ContractSpendError("That isn't a Kaspa address."); return script; };

/** Everything on one of the vault's own KIP-22 addresses back to `to`, less the least fee (K returnTransaction). */
export function buildVaultReturn({ coins, key, redeem, to }) {
  const total = sumOf(coins), script = scriptOf(to);
  return buildKip22Spend({ coins, key, redeem, outputs: (fee) => (total > fee ? [{ value: total - fee, script }] : null) });
}

/** A payment of exact amounts from the temporary address: `outputs` `[{ address, amount }]`, the largest coins first, as many
 *  as it takes; its change, when there's enough to be a coin of its own, back to the temporary address, last. `fee`: what
 *  `vaultPaymentFee` said, at least (0: the least) (K VaultPayment.transaction). */
export function buildVaultPayment({ fund, outputs, coins: all, fee: planned = 0n }) {
  const paid = outputs.map((output) => ({ value: big(output.amount), script: scriptOf(output.address) }));
  const sompi = paid.reduce((sum, output) => sum + output.value, 0n), home = p2shScript(fund.redeem);
  const coins = [];
  for (const coin of [...all].sort((a, b) => (big(b.amountSompi) > big(a.amountSompi) ? 1 : -1))) {
    if (sumOf(coins) >= sompi + (planned > 2_000_000n ? big(planned) : 2_000_000n)) break;
    coins.push(coin);
  }
  const total = sumOf(coins);
  return buildKip22Spend({
    coins, key: fund.key, redeem: fund.redeem,
    outputs: (least) => {
      if (total < sompi + least) return null;
      const fee = least === 0n ? 0n : (big(planned) > least ? (big(planned) < total - sompi ? big(planned) : total - sompi) : least);
      const rest = total - sompi - fee;
      // a change too small for the network to keep goes to its fee
      const keeps = rest >= 20_000_000n && fitsStorageMass(coins.map((coin) => big(coin.amountSompi)), [...paid.map((output) => output.value), rest]);
      return keeps ? [...paid, { value: rest, script: home }] : paid;
    },
  });
}
/** What one payment pays at the network's rate (`feeRate` sompi a gram; 0: the least), worked out on a trial coin with plenty
 *  on it: the same is paid when its turn comes (K VaultPayment.fee). */
export function vaultPaymentFee({ fund, outputs, feeRate = 0 }) {
  const trial = { transactionId: "00".repeat(32), index: 0, amountSompi: 10_000_000_000n };
  const made = buildVaultPayment({ fund, outputs, coins: [trial] });
  const least = made.fee, storage = storageMass([trial.amountSompi], made.model.outputs.map((output) => output.amount));
  const cap = VAULT_PAYMENT_MOST_FEE_SOMPI * BigInt(outputs.length);
  return vaultPriced(least, feeRate, { storage, moving: 1n << 62n, cap: cap > least ? cap : least });
}

/** For tests: every generation an account can have. */
export const VAULT_DATA_GENERATIONS = VAULT_GENERATIONS;
