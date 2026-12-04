// Spending coins that sit under one of K's own scripts (K 7d1617b9 KasiaTransactionBuilder.buildContractSpend): Kaspa
// Gifts (engine/kaspa-gift.js) and Covenants (engine/waiting-period.js). Version 0 transactions, checked against
// Kaspa's own script engine (K scripts/kaspa_gift_check and waiting_period_check).
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { computeSighash, restModelTxIdHex, scriptPublicKeyFromAddress } from "./payment-signatures.js";
import { concat, hex, unhex, utf8, pushData } from "./kachat-names/codec.js";
import { submitConfirmingAcceptance } from "./transactions.js";
import { mnemonicSeed } from "./wallet.js";

const NATIVE_SUBNETWORK = "00".repeat(20);

// MARK: - Keys

/** A key for what the network's scripts hold (K CovenantKeys.derive). */
export const deriveKey = (key, info, length = 32) => hkdf(sha256, key, undefined, utf8(info), length);
/** Every one of them is made from the words, never from the chatting key, which is on chain (K CovenantKeys.root). */
export const covenantRootFromSeed = (seed) => deriveKey(seed, "kachat-covenants-v1");
/** `{ mnemonic, passphrase, passphraseForm }`, or null for an account without words. */
export function covenantRoot(kaspa, { mnemonic, passphrase = "", passphraseForm = "nfkd" } = {}) {
  if (!mnemonic) return null;
  const seed = mnemonicSeed(kaspa, mnemonic, passphrase, passphraseForm);
  try { return covenantRootFromSeed(seed); } finally { seed.fill(0); }
}
export const publicKeyOf = (key) => schnorr.getPublicKey(key);

// MARK: - The spend

export class ContractSpendError extends Error { constructor(message) { super(message); this.name = "ContractSpendError"; this.userFacing = true; } }
const tooSmall = () => new ContractSpendError("Amount is too small to cover the network fee");
const total = (values) => values.reduce((sum, value) => sum + value, 0n);
const harmonic = (values) => values.reduce((sum, value) => sum + 1_000_000_000_000n / value, 0n);

/** KIP-9, in its relaxed form wherever the network uses it (ui/kspt.js storageMass, without its imports). */
function fitsStorageMass(inputs, outputs) {
  if (!outputs.every((value) => value > 0n)) return false;
  const relaxed = outputs.length === 1 || inputs.length === 1 || (outputs.length === 2 && inputs.length === 2);
  const spent = relaxed ? harmonic(inputs) : BigInt(inputs.length) * (1_000_000_000_000n / (total(inputs) / BigInt(inputs.length)));
  return harmonic(outputs) - spent <= 100_000n;
}
/** What the network asks at least: 100 sompi a gram of the heavier of compute mass and twice the size. */
function minimumFee(inputs, scriptLength, outputs, payload, sigOps) {
  const bytes = 2 + 8 + inputs * (36 + 8 + scriptLength + 8) + 8 + outputs.reduce((sum, output) => sum + 18 + output.script.length, 0) + 8 + 20 + 8 + 32 + 8 + payload.length;
  const compute = bytes + outputs.reduce((sum, output) => sum + (2 + output.script.length) * 10, 0) + inputs * sigOps * 1000;
  return BigInt(Math.max(compute, bytes * 2)) * 100n;
}

/**
 * Spends coins of one contract. Each signature script is `args` (already pushed), the signature unless `key` is null,
 * `tag`, then the script itself. `outputs(fee)` answers `[{ value, script }]`, or null when there isn't enough.
 * Coins: `[{ transactionId, index, amountSompi }]`. The answer carries the finished signature scripts and its id.
 */
export function buildContractSpend({ coins, redeem, lockingScript, args = new Uint8Array(0), tag, sigOps, lockTime = 0n, sequence = 0n, payload = new Uint8Array(0), key = null, outputs }) {
  if (!coins.length) throw new ContractSpendError("No coins to spend");
  const tail = concat([tag.length], tag, pushData(redeem));
  const free = outputs(0n);
  if (!free) throw tooSmall();
  const fee = minimumFee(coins.length, args.length + (key ? 66 : 0) + tail.length, free, payload, sigOps);
  const paid = outputs(fee);
  const amounts = coins.map((coin) => BigInt(coin.amountSompi));
  if (!paid || !fitsStorageMass(amounts, paid.map((output) => output.value))) throw tooSmall();
  const model = {
    version: 0, lockTime: BigInt(lockTime), gas: 0n, payload, subnetworkId: new Uint8Array(20),
    inputs: coins.map((coin) => ({ txid: unhex(coin.transactionId), index: Number(coin.index), sequence: BigInt(sequence), sigOpCount: sigOps })),
    outputs: paid.map((output) => ({ amount: output.value, scriptVersion: 0, script: output.script, covenant: null })),
  };
  const scripts = coins.map((_, index) => {
    if (!key) return concat(args, tail);
    const signature = schnorr.sign(computeSighash(model, index, lockingScript, amounts[index]), key);
    return concat(args, [0x41], signature, [0x01], tail);
  });
  return { model, scripts, coins, lockingScript, fee: total(amounts) - total(paid.map((output) => output.value)), txId: restModelTxIdHex(model) };
}

/** Everything to one address (a gift's two spends). */
export function buildContractSweep({ to, ...spend }) {
  const script = scriptPublicKeyFromAddress(to);
  if (!script) throw new ContractSpendError("That isn't a Kaspa address.");
  const all = total(spend.coins.map((coin) => BigInt(coin.amountSompi)));
  return buildContractSpend({ ...spend, outputs: (fee) => (all > fee ? [{ value: all - fee, script }] : null) });
}

/** Sends one. The id worked out here must be the SDK's own, or nothing goes out. An answer that was lost counts as
 *  sent only once the network has the transaction (SEND_OUTCOME_UNKNOWN otherwise). */
export async function submitContractSpend(engine, spend, { label }) {
  const script = (bytes) => new engine.kaspa.ScriptPublicKey(0, hex(bytes));
  const tx = new engine.kaspa.Transaction({
    version: 0,
    inputs: spend.model.inputs.map((input, i) => {
      const outpoint = { transactionId: spend.coins[i].transactionId, index: input.index };
      return {
        previousOutpoint: outpoint, signatureScript: hex(spend.scripts[i]), sequence: input.sequence, sigOpCount: input.sigOpCount,
        utxo: { address: undefined, outpoint, amount: BigInt(spend.coins[i].amountSompi), scriptPublicKey: script(spend.lockingScript), blockDaaScore: 0n, isCoinbase: false },
      };
    }),
    outputs: spend.model.outputs.map((output) => ({ value: output.amount, scriptPublicKey: script(output.script) })),
    lockTime: spend.model.lockTime, subnetworkId: NATIVE_SUBNETWORK, gas: 0n, payload: hex(spend.model.payload),
  });
  tx.finalize();
  if (String(tx.id || "").toLowerCase() !== spend.txId) throw new ContractSpendError("This transaction couldn't be put together as planned, so it wasn't sent.");
  await engine.connect();
  const txid = await submitConfirmingAcceptance({
    withRpc: engine.withRpc.bind(engine),
    submit: (rpc, { allowOrphan = false } = {}) => rpc.submitTransaction({ transaction: tx, allowOrphan }),
    txid: spend.txId, spends: spend.coins.map((coin) => `${coin.transactionId}:${coin.index}`), escalateOrphan: false, label,
    log: typeof engine.log === "function" ? engine.log : () => {},
    marksUnknownOutcome: false, // no ordinary send picks these coins
  });
  return String(txid || spend.txId).toLowerCase();
}
