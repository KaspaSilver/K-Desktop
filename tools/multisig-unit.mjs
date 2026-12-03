// A KasSigner stand-in for the multisig tests: a cosigner key made from a plain secret, and the signatures a unit
// would add to a request. Test keys only: never send to their addresses.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import { computeSighash } from "../engine/payment-signatures.js";
import { MultisigTransaction } from "../ui/multisig.js";

const ORDER = secp256k1.Point.Fn.ORDER;
const toBig = (bytes) => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
const toBytes = (n) => Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * (31 - i))) & 0xffn));
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** `{ kpub, sign(transaction) }`: the key of the unit named `name`, and the transaction with its signatures. */
export function testUnit(name) {
  const seed = sha512(new TextEncoder().encode(`K multisig test ${name}`));
  const root = { secret: toBig(seed.slice(0, 32)) % ORDER, chain: seed.slice(32) };
  const body = new Uint8Array(78);
  body.set([0x03, 0x8f, 0x33, 0x2e, 3]); // a kpub at depth 3, as m/45'/111111'/0'
  body.set(root.chain, 13);
  body.set(secp256k1.getPublicKey(toBytes(root.secret), true), 45);
  let value = toBig([...body, ...sha256(sha256(body)).slice(0, 4)]), kpub = "";
  while (value > 0n) { kpub = B58[Number(value % 58n)] + kpub; value /= 58n; }
  const child = (key, index) => {
    const data = new Uint8Array(37);
    data.set(secp256k1.getPublicKey(toBytes(key.secret), true));
    new DataView(data.buffer).setUint32(33, index);
    const hash = hmac(sha512, key.chain, data);
    return { secret: (toBig(hash.slice(0, 32)) + key.secret) % ORDER, chain: hash.slice(32) };
  };
  const sign = (transaction) => {
    const position = transaction.group.position(kpub);
    const inputs = transaction.inputs.map((input, i) => {
      const { cosigner, chain, index } = input.place;
      const key = child(child(child(root, cosigner), chain), index);
      const signature = schnorr.sign(computeSighash(transaction.model, i, input.script, input.amount), toBytes(key.secret));
      return { ...input, signatures: new Map([...input.signatures, [position, signature]]) };
    });
    return new MultisigTransaction(transaction.group, inputs, transaction.outputs);
  };
  return { kpub, sign };
}
