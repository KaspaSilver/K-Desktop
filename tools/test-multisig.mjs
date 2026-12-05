// node tools/test-multisig.mjs - KasSigner multisig (K 345a03c3), ui/multisig.js against KasSigner's own vectors:
// the groups and addresses rusty-kaspa's wallet makes, and a 2-of-3 spend, each cosigner's reply and the finished
// transaction, byte for byte (K MultisigSelfTest); altered replies refused; what Copy writes and Paste reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MultisigGroup, MultisigTransaction, readMultisigImport, keyText, walletText, requestText, inviteText, keysInText, ksptFromText, ksptText, RECEIVE_CHAIN, CHANGE_CHAIN,
} from "../ui/multisig.js";
import { hexToBytes, bytesToHex, v11Display, QrFrameAccumulator, QR_V11, looksLikeKspt } from "../ui/kspt.js";

const V = JSON.parse(readFileSync(new URL("./fixtures/kassigner-multisig-vectors.json", import.meta.url)));
const code = (fn) => { try { fn(); return null; } catch (error) { return error.code || error.message; } };
let passed = 0;
async function test(name, fn) { try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; } }

await test("every group's order, descriptor and addresses are rusty-kaspa's", () => {
  let addresses = 0;
  for (const entry of V.groups) {
    const keys = entry.members.map((i) => V.accounts[i]);
    if (keys.length < 2) { assert.equal(code(() => new MultisigGroup(entry.required, keys)), "keyCount", "K makes no wallet of one key"); continue; }
    const group = new MultisigGroup(entry.required, keys);
    assert.deepEqual([...group.kpubs], entry.stored_order_kpub);
    assert.ok(MultisigGroup.fromDescriptor(`# KasSigner multisig\n${group.descriptor}\n`).equals(group));
    for (const wallet of entry.wallets) {
      assert.equal(group.position(V.accounts[wallet.member]), wallet.cosigner_index);
      for (const [list, chain] of [[wallet.receive, RECEIVE_CHAIN], [wallet.change, CHANGE_CHAIN]]) {
        list.forEach((address, index) => { assert.equal(group.address({ cosigner: wallet.cosigner_index, chain, index }), address); addresses += 1; });
      }
    }
  }
  assert.ok(addresses >= 60, String(addresses));
});

await test("wrong groups, keys and descriptors are refused", () => {
  const [a, b] = V.accounts;
  assert.equal(code(() => new MultisigGroup(2, [a, a])), "repeatedKey");
  assert.equal(code(() => new MultisigGroup(3, [a, b])), "threshold");
  assert.equal(code(() => new MultisigGroup(1, [a, `${b.slice(0, -1)}x`])), "badKey", "a wrong checksum");
  for (const text of ["", "multi_hd45(2)", `multi_hd45(02,${a},${b})`, `multi_hd45(2,${a},${b}`, `multi_hd45(0,${a},${b})`]) assert.ok(code(() => MultisigGroup.fromDescriptor(text)), text);
  assert.deepEqual(readMultisigImport(`[73c5da0a/45'/111111'/0']${a}`), { kind: "key", kpub: a, marked: true });
  assert.deepEqual(readMultisigImport(` ${a}\n`), { kind: "key", kpub: a, marked: false });
  assert.equal(code(() => readMultisigImport(`[73c5da0a/44'/111111'/0']${a}`)), "notACosignerKey");
  assert.equal(code(() => readMultisigImport("hello")), "badKey");
});

const group = new MultisigGroup(2, V.benchKeys);
const request = hexToBytes(V.spend.request);
const unsigned = MultisigTransaction.read(request, group);
const [a, z] = V.spend.replies.map((reply) => MultisigTransaction.read(hexToBytes(reply), group));

await test("the spend: read, written back, each reply added, and finished as KasSigner's SDK finishes it", () => {
  assert.equal(bytesToHex(unsigned.kspt), V.spend.request);
  assert.equal(unsigned.signers.length, 0);
  assert.equal(unsigned.payments.length, 1);
  assert.equal(unsigned.fee, 421_700n);
  assert.ok(unsigned.change > 0n);
  assert.equal(bytesToHex(a.kspt), V.spend.replies[0]);
  assert.ok(a.signers.length === 1 && z.signers.length === 1 && a.signers[0] !== z.signers[0]);
  const half = unsigned.adding(a);
  assert.ok(!half.isComplete);
  assert.equal(code(() => half.finishedScripts()), "notComplete");
  assert.equal(code(() => half.adding(a)), "nothingNew");
  const full = half.adding(z);
  assert.ok(full.isComplete);
  assert.equal(bytesToHex(full.finishedScripts()[0]), V.spend.signatureScript);
  assert.equal(full.finishedScripts()[0].length, group.signatureScriptLength);
  assert.equal(unsigned.txId, V.spend.id);
  assert.equal(full.txId, unsigned.txId, "signed or not");
  assert.equal(group.total, V.spend.sigOpCount);
  assert.equal(unsigned.signers.length, 0, "adding changes neither");
});

await test("a reply changed on the way is refused, whatever byte", () => {
  for (let at = 6; at < V.spend.replies[1].length / 2; at += 7) {
    const reply = hexToBytes(V.spend.replies[1]);
    reply[at] ^= 0x01;
    assert.ok(code(() => unsigned.adding(MultisigTransaction.read(reply, group))), `byte ${at}`);
  }
  const other = new MultisigGroup(2, [V.accounts[1], V.accounts[2], V.accounts[3]].filter((k) => !V.benchKeys.includes(k)).concat(V.benchKeys).slice(0, 3));
  if (!other.equals(group)) assert.equal(code(() => MultisigTransaction.read(request, other)), "otherWallet");
});

await test("as Copy and Paste carry them, with words around them, broken over lines or with curly quotes (K MultisigText)", () => {
  const text = requestText(unsigned);
  assert.match(text, /^# Multisig transaction, 0 of 2 signatures\n/);
  const base64 = text.split("\n")[1];
  const wrapped = base64.replace(/(.{70})/g, "$1\n");
  for (const pasted of [text, `Please sign:\n${text}\nthanks`, ksptText(request), base64, `sign ${base64} please`, `Hi Bob,\n${wrapped}\nsee you`]) assert.equal(bytesToHex(ksptFromText(pasted)), V.spend.request, pasted.slice(0, 30));
  for (const pasted of [walletText(group), `Here it is: ${group.descriptor} ok?`, group.descriptor.replaceAll(",", ",\n"), group.descriptor]) assert.ok(readMultisigImport(pasted).group.equals(group), pasted.slice(0, 30));
  const key = keyText(V.benchKeys[0]);
  for (const pasted of [key, `Mine:\n${key}\nbye`, key.replaceAll("'", "\u2019")]) assert.deepEqual(readMultisigImport(pasted), { kind: "key", kpub: V.benchKeys[0], marked: true });
  // a wallet's code cut short is no key, pasted or scanned; a scan is a whole key or a whole wallet (K 1756bbed)
  const cut = group.descriptor.slice(0, -40);
  assert.equal(code(() => readMultisigImport(cut)), "notADescriptor");
  const bytes = (text) => new TextEncoder().encode(text);
  assert.equal(code(() => readMultisigImport(bytes(cut))), "notADescriptor");
  assert.ok(readMultisigImport(bytes(`# KasSigner multisig\n${group.descriptor}\n`)).group.equals(group));
  assert.equal(code(() => readMultisigImport(bytes(`one frame ${V.benchKeys[0]}`))), "badKey");
  assert.deepEqual(readMultisigImport(bytes(V.benchKeys[0])), { kind: "key", kpub: V.benchKeys[0], marked: false });
  assert.equal(keysInText(V.benchKeys.map(keyText).join("\n")).length, 3);
  assert.match(inviteText(2, 3), /2 of 3 multisig wallet/);
  for (const ordinary of ["Hi", "", "4b5", "multisig", "[1] KSPT", "S1NQVAY", "# note", "hello"]) { assert.ok(code(() => readMultisigImport(ordinary)), ordinary); assert.equal(ksptFromText(ordinary), null, ordinary); }
});

await test("the codes a unit scans: v1.1 frames that read back, one bare code when it fits", () => {
  const reader = (payload, format, isComplete) => { const it = new QrFrameAccumulator(isComplete, { v11Format: format }); return v11Display(payload, format).map((f) => it.addFrame(f)).find(Boolean); };
  assert.equal(bytesToHex(reader(request, QR_V11.formatKspt, looksLikeKspt)), V.spend.request);
  const descriptor = new TextEncoder().encode(group.descriptor);
  const frames = v11Display(descriptor, QR_V11.formatDescriptor);
  assert.ok(frames.length > 1 && frames.every((f) => f.length <= 134));
  assert.equal(new TextDecoder().decode(reader(descriptor, QR_V11.formatDescriptor, () => false)), group.descriptor);
  assert.equal(v11Display(new Uint8Array(134), 1).length, 1);
});

console.log(`multisig: ${passed} passed`);
