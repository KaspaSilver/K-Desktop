// Timed Vaults (K 5.6 WaitingPeriod.swift, VaultRecovery.swift, WaitingPeriodSelfTest.swift): the scripts against what
// silverc makes of K's contracts (scripts/vault_check/compile.py's placeholder values), the chain, the keys, and every
// spend K makes. `node tools/test-timed-vault.mjs [cases.json]` also writes the signed spends in the form K's
// scripts/vault_check reads, for Kaspa's own script engine to judge. With K's tools on this machine:
//   K_SILVERC=<silverc> K_VAULT_CHECK=<vault_check binary> node tools/test-timed-vault.mjs
// compiles K's contracts live (K_KIPHONE: the K iPhone checkout) and runs every spend through the engine (any of them
// set to 1 uses this Mac's usual paths).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hmac } from "@noble/hashes/hmac.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import * as V from "../engine/timed-vault.js";
import { covenantKind } from "../engine/covenant-reader.js";
import { hex, unhex, utf8, p2shScript, indexOfBytes } from "../engine/kachat-names/codec.js";
import { addressOf, p2shAddress, addressFromScriptPublicKey } from "../engine/kachat-names/registry-state.js";
import { scriptPublicKeyFromAddress, restModelTxIdHex } from "../engine/payment-signatures.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const fill = (n, length = 32) => new Uint8Array(length).fill(n);
const KAS = 100_000_000n;
const has = (data, part) => indexOfBytes(data, part) >= 0;
const refused = (run) => { try { run(); return false; } catch { return true; } };
const network = "testnet";

// K's WaitingPeriodSelfTest values
const root = V.covenantRootFromSeed(fill(0x07, 64));
const recoveryKey = fill(0x31), safeKey = fill(0x41);
const recoveryPublic = V.vaultPublicKey(recoveryKey), safePublic = V.vaultPublicKey(safeKey);
const trusted = Uint8Array.of(0x20, ...fill(0x55), 0xac);
const vault = V.VaultID.of({ generation: 2, slot: 5, nonce: 77, wait: 86_400 });
const began = performance.now();
const chain = V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network });
const took = performance.now() - began;
const rule = chain[3];
const friend = addressOf(fill(0x44)), quantum = p2shAddress(p2shScript(Uint8Array.of(0x51)));
const coin = (n, kas, script) => ({ transactionId: hex([n]).repeat(32), index: 0, amountSompi: BigInt(kas) * KAS, script });
const coins = Array.from({ length: 9 }, (_, i) => coin(i + 1, (i + 1) * 10, rule.lockingScript));
const heldOf = (start) => ({ transactionId: start.txId, index: 0, amountSompi: start.model.outputs[0].amount, script: start.model.outputs[0].script });
const outputsOf = (spend) => spend.model.outputs.map((output) => hex(output.script));

// what K's scripts/vault_check reads (WaitingPeriodSelfTest's `cases`)
const cases = [];
const add = (name, spend, spent) => {
  const byId = new Map(spent.map((c) => [c.transactionId, c]));
  cases.push({
    name, id: spend.txId, payload: hex(spend.model.payload),
    outputs: spend.model.outputs.map((output) => ({ value: Number(output.amount), script: hex(output.script) })),
    inputs: spend.model.inputs.map((input, i) => {
      const from = byId.get(spend.coins[i].transactionId);
      return { txId: spend.coins[i].transactionId, index: input.index, sequence: Number(input.sequence), sigOps: input.sigOpCount, signatureScript: hex(spend.scripts[i]), amount: Number(from.amountSompi), script: hex(from.script) };
    }),
  });
};

await test("the scripts are silverc's, byte for byte, for every wait (compile.py's values)", () => {
  const safe = Uint8Array.of(0xaa, 0x20, ...fill(0x66), 0x87), placeholderTrusted = Uint8Array.of(0x20, ...fill(0x77), 0xac), secret = fill(0x44);
  const waits = [...V.VAULT_WAIT_CHOICES, ...V.VAULT_TEST_WAITS];
  const made = waits.map((wait) => new V.TimedVaultRule({ vault: V.VaultID.of({ generation: 0, slot: 0, nonce: 0, wait }), index: 0, owner: fill(0x22), recoveryHash: fill(0x55),
    safe, next: fill(0x33, 35), ahead: fill(0x33), trusted: placeholderTrusted, trustedSecret: secret, network }));
  const safeRedeem = V.safeRedeem({ safeKey: fill(0x99), escapeKey: fill(0x88), trustedHash: V.trustedHash(placeholderTrusted, secret) });
  const all = `${made.map((r) => `${hex(r.redeem)}|${hex(r.holdRedeem)}`).join("\n")}\n${hex(safeRedeem)}`;
  // silverc 0.1.0 on K 5.7's contracts/vault.sil, vault_hold.sil and vault_safe.sil (K 734f65fe)
  assert.equal(createHash("sha256").update(all).digest("hex"), "91ae27619d31e916914eee1b85fded78132eb7e0059060cb086bc6eb83dea4da");
  assert.equal(made[0].redeem.length, 1239);
  assert.equal(made[0].holdRedeem.length, 1396);
  assert.deepEqual({ ...V.VAULT_TAGS }, { start: "b5db2731", recover: "0f9275c2", send: "e445fe19", hurry: "3d12c82f", cancel: "7668511c", escape: "5c364751", back: "8a3ae821", safeSpend: "bf4a1660" });
  const silverc = process.env.K_SILVERC === "1" ? "/Users/restosaved/silverscript/target/release/silverc" : process.env.K_SILVERC;
  if (!silverc) return;
  // live, from K's own compile.py
  const kiphone = process.env.K_KIPHONE || "/Users/restosaved/Desktop/K/K-iPhone", out = join(mkdtempSync(join(tmpdir(), "timed-vault-")), "vault.silverc.json");
  execFileSync("python3", [join(kiphone, "scripts/vault_check/compile.py"), silverc, out], { stdio: "ignore" });
  const compiled = JSON.parse(readFileSync(out, "utf8"));
  waits.forEach((wait, i) => {
    const entry = compiled[String(wait)];
    assert.equal(hex(made[i].redeem), entry.rule, `rule, ${wait}`);
    assert.equal(hex(made[i].holdRedeem), entry.hold, `hold, ${wait}`);
    for (const name of ["start", "recover", "send", "hurry", "cancel", "escape", "back"]) assert.equal(entry[name], V.VAULT_TAGS[name], name);
  });
  assert.equal(hex(safeRedeem), compiled.safe.script);
  assert.equal(compiled.safe.spend, V.VAULT_TAGS.safeSpend);
  assert.equal(compiled.safe.escape, V.VAULT_TAGS.escape);
  console.log("  (checked against silverc live)");
});

await test("a chain of a thousand, each naming the next, every key its own, the same every time", () => {
  assert.equal(chain.length, V.VAULT_CHAIN_LENGTH);
  assert.ok(chain.slice(0, -1).every((entry, i) => hex(entry.next) === hex(chain[i + 1].lockingScript)));
  assert.equal(new Set(chain.map((entry) => hex(entry.owner))).size, chain.length);
  assert.ok(chain.at(-1).isLast && !chain[0].isLast && hex(chain.at(-1).next) === hex(chain.at(-1).safe));
  assert.equal(chain.at(-1).nextAddress, null);
  const again = V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network, length: 5 });
  // a shorter chain ends elsewhere, so only its own last rule's next differs; the keys are the same
  assert.ok(again.every((entry, i) => hex(entry.owner) === hex(chain[i].owner) && hex(entry.safe) === hex(chain[i].safe) && hex(entry.recoveryHash) === hex(chain[i].recoveryHash)));
  const steps = V.timedVaultChainSteps({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network, length: 16 });
  let step, yields = 0;
  while (!(step = steps.next()).done) yields += 1;
  assert.equal(yields, 2);
  assert.equal(hex(step.value[15].lockingScript), hex(V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network, length: 16 })[15].lockingScript));
  assert.ok(rule.address.startsWith("kaspa") && rule.holdAddress && rule.safeAddress && rule.nextAddress === addressFromScriptPublicKey(chain[4].lockingScript).toLowerCase());
  assert.deepEqual(V.timedVaultChain({ root, vault, recoveryKey: fill(1, 31), safeKey: safePublic, trusted, network }), []);
  assert.deepEqual(V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted: new Uint8Array(0), network }), []);
  console.log(`  (a thousand rules in ${(took / 1000).toFixed(2)} s)`);
});

await test("K iPhone makes the same vault: its own self-test's addresses (K 734f65fe WaitingPeriodSelfTest, mainnet's names)", () => {
  const same = V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network: "mainnet" });
  assert.deepEqual([same[3].lockingScript, same[3].holdScript, same[4].lockingScript, same[640].lockingScript].map((script) => hex(script)), [
    "aa205383f0e203fbde2e70d321f7cdc8513c4f0ee8b4532e61981e2207339c57d65387",
    "aa20a1cd2324fffa24588b761482ada96c25e6350f849f10b9e28cc2ade8f3363a8687",
    "aa201e0152252eb7734c24b852545e0bb7ce9baf3d473c7b5fab81b1e5b0b7569a9887",
    "aa20b609decb86bea87cd4efd9c0b046d99291357d88bdb789b0cdce291326cf6ce887",
  ]);
});

await test("every rule's tree holds exactly the rules after it (K WaitingPeriod.Ahead)", () => {
  for (const at of [0, 3, 500, 998, 999]) assert.equal(hex(chain[at].ahead), hex(V.VaultAhead.of(chain, at).root));
  assert.equal(hex(chain[999].ahead), hex(new V.VaultAhead().root));
  assert.equal(new Set(chain.map((entry) => hex(entry.ahead))).size, chain.length);
  const tree = V.VaultAhead.of(chain, 3);
  for (const at of [4, 5, 16, 700, 999]) assert.equal(hex(V.VaultAhead.climb(chain[at].lockingScript, at, tree.path(at))), hex(rule.ahead));
  // the rule itself, one before it, and a place its script isn't at, climb elsewhere
  for (const [script, at] of [[rule.lockingScript, 3], [chain[2].lockingScript, 2], [chain[700].lockingScript, 4], [chain[4].lockingScript, 700]]) assert.notEqual(hex(V.VaultAhead.climb(script, at, tree.path(at))), hex(rule.ahead));
  assert.equal(V.VaultAhead.climb(chain[4].lockingScript, 1028, tree.path(4)), null);
  assert.equal(V.VaultAhead.climb(chain[4].lockingScript, -1, tree.path(4)), null);
  assert.equal(V.VaultAhead.climb(chain[4].lockingScript, 4, tree.path(4).slice(32)), null);
  // a rule made without its tree would be another contract's: refused outright
  assert.throws(() => new V.TimedVaultRule({ ...rule, ahead: undefined }));
});

await test("another Recovery Phrase, Trusted Address, vault number or network makes other addresses", () => {
  const mine = new Set(chain.slice(0, 3).map((r) => hex(r.lockingScript))), owners = new Set(chain.slice(0, 3).map((r) => hex(r.owner)));
  const three = (changes) => V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network, length: 3, ...changes });
  const otherVault = three({ recoveryKey: V.vaultPublicKey(fill(0x02)) });
  const otherTrusted = three({ trusted: Uint8Array.of(0x20, ...fill(0x56), 0xac) });
  const otherPhrase = three({ safeKey: V.vaultPublicKey(fill(0x42)) });
  const mainnet = three({ network: "mainnet" });
  for (const other of [otherVault, otherTrusted, otherPhrase, mainnet]) {
    assert.equal(other.length, 3);
    assert.ok(other.every((r) => !mine.has(hex(r.lockingScript))));
  }
  assert.ok(mainnet.every((r) => !owners.has(hex(r.owner))));
  const others = [{ generation: 1, slot: 5, nonce: 77, wait: 86_400 }, { generation: 2, slot: 6, nonce: 77, wait: 86_400 }, { generation: 2, slot: 5, nonce: 78, wait: 86_400 }, { generation: 2, slot: 5, nonce: 77, wait: 86_460 }];
  for (const parts of others) {
    const made = three({ vault: V.VaultID.of(parts) });
    assert.equal(made.length, 3);
    assert.ok(made.every((r) => !owners.has(hex(r.owner))));
  }
  // every rule's Safe Address, recovery key and hold are its own
  const safes = new Set(chain.map((r) => hex(r.safe)));
  assert.equal(safes.size, chain.length);
  assert.equal(new Set(chain.map((r) => hex(r.recoveryHash))).size, chain.length);
  assert.equal(new Set(chain.map((r) => hex(r.holdScript))).size, chain.length);
  const nextWait = three({ vault: V.VaultID.of(others[3]) });
  assert.ok([...otherTrusted, ...nextWait, ...otherPhrase].every((r) => !safes.has(hex(r.safe))));
});

await test("network-specific key names (audit MON-1): vault and inherit only", () => {
  assert.equal(V.vaultKeyName("vault:x", "mainnet"), "mainnet:vault:x");
  assert.equal(V.vaultKeyName("inherit:x", "mainnet"), "mainnet:inherit:x");
  // Timed Vaults' contracts changed on 2026-12-21 and 2026-12-31, Inheritance Vaults' didn't
  assert.equal(V.vaultKeyName("vault:x", "testnet"), "testnet4:vault:x");
  assert.equal(V.vaultKeyName("inherit:x", "testnet"), "testnet2:inherit:x");
  for (const info of ["gift:1", "gift-testnet:1", "invite:keeper", "invite:link:a", "kachat-covenants-v1"]) {
    assert.equal(V.vaultKeyName(info, "mainnet"), info);
    assert.equal(V.vaultKeyName(info, "testnet"), info);
  }
  assert.throws(() => V.vaultKeyName("vault:x", "devnet"));
  assert.equal(hex(V.vaultSpendKey(root, vault, 3, "testnet")), hex(V.vaultDerive(root, "vault:2:5:77:86400:3:spend", "testnet")));
  assert.notEqual(hex(V.vaultSpendKey(root, vault, 3, "testnet")), hex(V.vaultSpendKey(root, vault, 3, "mainnet")));
  assert.equal(hex(rule.owner), hex(V.vaultPublicKey(V.vaultSpendKey(root, vault, 3, network))));
});

await test("vault ids: every part read back, in every slot and setup", () => {
  for (const wait of [...V.VAULT_WAIT_CHOICES, ...V.VAULT_TEST_WAITS, 660, 2_591_940]) {
    for (const [generation, slot, nonce] of [[0, 0, 0], [0, 31, 127], [1, 0, 64], [31, 12, 1]]) {
      const id = V.VaultID.of({ generation, slot, nonce, wait });
      assert.deepEqual([id.generation, id.slot, id.nonce, id.wait, id.isValid], [generation, slot, nonce, wait, true]);
      assert.equal(new V.VaultID(JSON.parse(JSON.stringify(id))).seed, `${generation}:${slot}:${nonce}:${wait}`);
    }
  }
  assert.equal(vault.raw, ((2 * 32 + 5) * 128 + 77) * 65_536 + 1_440);
  assert.ok(!V.VaultID.of({ generation: 32, slot: 0, nonce: 0, wait: 600 }).isValid && !V.VaultID.of({ generation: 0, slot: 0, nonce: 0, wait: 540 }).isValid && !new V.VaultID(0).isValid);
  assert.ok(V.isValidVaultWait(600) && V.isValidVaultWait(660) && !V.isValidVaultWait(630) && !V.isValidVaultWait(V.VAULT_MAXIMUM_WAIT + 60));
  const sorted = [V.VaultID.of({ generation: 0, slot: 1, nonce: 0, wait: 3600 }), V.VaultID.of({ generation: 0, slot: 0, nonce: 0, wait: 600 }), V.VaultID.of({ generation: 0, slot: 0, nonce: 0, wait: 3600 })].sort(V.compareVaultIDs);
  assert.deepEqual(sorted.map((id) => [id.wait, id.slot]), [[600, 0], [3600, 0], [3600, 1]]);
});

await test("each place's keys: the phrase's private and public halves meet, none is the phrase's own", () => {
  for (let index = 0; index < 200; index += 1) {
    const at = { vault, index };
    for (const [what, key, shown] of [[V.PHRASE_KEYS.safe, safeKey, safePublic], [V.PHRASE_KEYS.recovery, recoveryKey, recoveryPublic]]) {
      const pub = V.placePublicKey(shown, what, at, network);
      assert.equal(hex(V.vaultPublicKey(V.placePrivateKey(key, what, at, network))), hex(pub));
      assert.notEqual(hex(pub), hex(shown));
    }
    assert.equal(hex(chain[index].safe), hex(V.safeScriptAt(safePublic, at, trusted, root, network)));
  }
  // keys whose public point has an odd y too (libsecp256k1 negates them before the tweak)
  for (let n = 1; n < 40; n += 1) {
    const key = fill(n), at = { vault, index: n };
    assert.equal(hex(V.vaultPublicKey(V.placePrivateKey(key, "recovery", at, network))), hex(V.placePublicKey(V.vaultPublicKey(key), "recovery", at, network)));
  }
  assert.ok(!has(chain[7].redeem, safePublic) && !has(chain[7].holdRedeem, recoveryPublic) && !has(rule.redeem, recoveryPublic) && !has(rule.holdRedeem, safePublic));
  const safeScript = V.safeScriptAt(safePublic, rule.place, trusted, root, network);
  assert.ok(safeScript.length === 35 && safeScript[0] === 0xaa);
});

let held, proof;
await test("start, send, Speed Up, cancel, Put Back and escape a withdrawal, for a key's address and a script address", () => {
  for (const [name, to] of [["a friend", friend], ["a script address", quantum]]) {
    const started = rule.start({ amount: 25n * KAS, to, coins, root });
    add(`start for ${name}`, started, coins);
    assert.equal(started.model.outputs[0].amount, 25n * KAS);
    assert.deepEqual(outputsOf(started), [hex(rule.holdScript), hex(rule.next)]);
    assert.equal(started.coins.length, V.VAULT_MAX_COINS);
    const coinHeld = heldOf(started), shown = V.timedVaultProof(started.model);
    // the hold is the same whoever it's for, and who it's for is read back from the transaction
    assert.equal(hex(coinHeld.script), hex(rule.holdScript));
    assert.equal(V.timedVaultRecipient(started.model.payload), to.toLowerCase());
    assert.equal(V.timedVaultRecipient(hex(started.model.payload)), to.toLowerCase());
    assert.ok(!has(rule.holdRedeem, scriptPublicKeyFromAddress(to)));
    // the proof is the start's id preimage up to its payload
    const preimage = V.transactionIdPreimage(started.model);
    assert.equal(hex(shown), hex(preimage.slice(0, preimage.length - started.model.payload.length)));
    assert.equal(hex(blake2b(preimage, { dkLen: 32, key: utf8("TransactionID") })), started.txId);
    const sent = rule.send(coinHeld, to, shown);
    assert.equal(sent.model.inputs[0].sequence, rule.waitScore);
    assert.deepEqual(outputsOf(sent), [hex(scriptPublicKeyFromAddress(to))]);
    add(`send to ${name}`, sent, [coinHeld]);
    add(`hurry to ${name}, at once, by the Recovery Phrase`, rule.hurry(coinHeld, to, shown, recoveryKey), [coinHeld]);
    const cancelled = rule.cancel(coinHeld, recoveryKey);
    assert.deepEqual(outputsOf(cancelled), [hex(rule.safe)]);
    add(`cancel for ${name}, to the Safe Address`, cancelled, [coinHeld]);
    const back = rule.back(coinHeld, chain[4], chain, root);
    assert.deepEqual(outputsOf(back), [hex(rule.next)]);
    add(`back into the vault's next address, for ${name}`, back, [coinHeld]);
    // straight to where the vault is now (owner, 2026-12-21), near, far, and the chain's last
    for (const at of [16, 17, 640, chain.length - 1]) {
      const straight = rule.back(coinHeld, chain[at], chain, root);
      assert.deepEqual(outputsOf(straight), [hex(chain[at].lockingScript)]);
      assert.equal(straight.model.inputs[0].sigOpCount, 2);
      add(`back straight to #${at + 1}, for ${name}`, straight, [coinHeld]);
    }
    const escaped = rule.escapeHold(coinHeld, root);
    assert.deepEqual(outputsOf(escaped), [hex(trusted)]);
    add(`escape for ${name}, to the Trusted Address`, escaped, [coinHeld]);
    held = coinHeld; proof = shown;
  }
  assert.equal(V.timedVaultProof({ ...rule.move(coins, root).model }), null);
  assert.equal(V.timedVaultRecipient(utf8("kvt:2:hold:")), null);
});

await test("starts, sweeps, moves and escapes of up to eight coins", () => {
  const all = rule.start({ amount: null, to: friend, coins, root });
  assert.equal(all.model.outputs.length, 1);
  add("start, all eight coins", all, coins);
  const several = rule.start({ amount: 300n * KAS, to: friend, coins, root });
  assert.equal(several.model.outputs[0].amount, 300n * KAS);
  add("start, several coins", several, coins);
  const sweep = rule.recover(coins, recoveryKey);
  assert.deepEqual(outputsOf(sweep), [hex(V.safeScriptAt(safePublic, rule.place, trusted, root, network))]);
  add("sweep, eight coins to the Safe Address", sweep, coins);
  add("sweep, one coin", rule.recover([coins[4]], recoveryKey), [coins[4]]);
  const moved = rule.move(coins, root);
  assert.deepEqual(outputsOf(moved), [hex(rule.next)]);
  add("moved on, eight coins", moved, coins);
  const escaped = rule.escape(coins, root);
  assert.deepEqual(outputsOf(escaped), [hex(trusted)]);
  add("escape, eight coins to the Trusted Address", escaped, coins);
  add("escape, one coin", rule.escape([coins[2]], root), [coins[2]]);
});

await test("fees: at the most the contracts let each spend pay, and priced as K prices them", () => {
  const dearHeld = coin(50, 30, rule.holdScript);
  const dear = [rule.cancel(dearHeld, recoveryKey, { feeRate: 1_000_000 }), rule.recover(coins, recoveryKey, { feeRate: 1_000_000 })];
  add("cancel, at the most it can pay", dear[0], [dearHeld]);
  add("sweep, at the most it can pay", dear[1], coins);
  assert.equal(dear[0].model.outputs[0].amount, BigInt(dearHeld.amountSompi) - V.VAULT_MAX_EXIT_FEE_SOMPI);
  assert.equal(dear[1].fee, V.VAULT_MAX_EXIT_FEE_SOMPI);
  assert.equal(rule.back(dearHeld, chain[9], chain, root, { feeRate: 1_000_000 }).model.outputs[0].amount, BigInt(dearHeld.amountSompi) - V.VAULT_MAX_FEE_SOMPI);
  // an escape's depends on what moves: a hundredth, 0.1 KAS at least and 1 KAS at most (K, owner 2026-12-31)
  const few = [coin(51, 5, rule.lockingScript)], safeHeld = [coin(52, 40, V.safeScriptAt(safePublic, rule.place, trusted, root, network))];
  const escapes = [rule.escape(coins, root, { feeRate: 1_000_000 }), rule.escape(few, root, { feeRate: 1_000_000 }), rule.escapeHold(dearHeld, root, { feeRate: 1_000_000 }),
    V.escapeSafe({ coins: safeHeld, place: rule.place, safeKey: safePublic, trusted, root, feeRate: 1_000_000, network })];
  add("escape, at the most it can pay", escapes[0], coins);
  add("escape, a small vault at the most it can pay", escapes[1], few);
  add("escape, on hold, at the most it can pay", escapes[2], [dearHeld]);
  add("safe escape, at the most it can pay", escapes[3], safeHeld);
  assert.deepEqual(escapes.map((spend) => spend.fee), [100_000_000n, 10_000_000n, 30_000_000n, 40_000_000n]);
  assert.deepEqual([1n, 999_999_999n, 1_100_000_000n, 10_000_000_000n, 500_000_000_000n].map(V.vaultMaxEscapeFeeSompi), [10_000_000n, 10_000_000n, 11_000_000n, 100_000_000n, 100_000_000n]);
  const busyStart = rule.start({ amount: 25n * KAS, to: friend, coins, root, feeRate: 1_000_000 });
  add("start, at the most it can pay", busyStart, coins);
  const busyHeld = heldOf(busyStart);
  const busySend = rule.send(busyHeld, friend, V.timedVaultProof(busyStart.model), { feeRate: 1_000_000 });
  add("send, at the most it can pay", busySend, [busyHeld]);
  const busyMove = rule.move(coins, root, { feeRate: 1_000_000 });
  add("moved on, at the most it can pay", busyMove, coins);
  assert.deepEqual([busyStart.fee, busySend.fee, busyMove.fee], [V.VAULT_MAX_FEE_SOMPI, V.VAULT_MAX_FEE_SOMPI, V.VAULT_MAX_FEE_SOMPI]);
  add("start, on a busy network", rule.start({ amount: 25n * KAS, to: friend, coins, root, feeRate: 208 }), coins);
  // the least that can be left behind, whatever the fee
  const tight = coin(60, 1, rule.lockingScript);
  add("start, leaving the least there can be", rule.start({ amount: 70_000_000n, to: friend, coins: [tight], root, feeRate: 1_000_000 }), [tight]);
  assert.ok(refused(() => rule.start({ amount: 75_000_000n, to: friend, coins: [tight], root, feeRate: 1_000_000 })));
  assert.equal(V.vaultPriced(2_000_000n, 200, { moving: 10_000_000_000n }), 4_000_000n);
  assert.equal(V.vaultPriced(2_000_000n, 50, { moving: 10_000_000_000n }), 2_000_000n);
  assert.equal(V.vaultPriced(200_000n, 100_000, { moving: 20_000_000n }), 2_000_000n);
  assert.equal(V.vaultPriced(200_000n, Number.NaN, { moving: 20_000_000n }), 200_000n);
  assert.equal(V.vaultPriced(0n, 1_000, { moving: 20_000_000n }), 0n);
  // the storage mass: K KasiaTransactionBuilder.storageMass
  assert.equal(V.storageMass([20_000_000n], [19_800_000n]), 1_000_000_000_000n / 19_800_000n - 1_000_000_000_000n / 20_000_000n);
  assert.equal(V.storageMass([10n * KAS, 10n * KAS, 10n * KAS], [20_000_000n, 29n * KAS]), 1_000_000_000_000n / 20_000_000n + 1_000_000_000_000n / (29n * KAS) - 3n * (1_000_000_000_000n / (10n * KAS)));
  assert.equal(V.storageMass([KAS], [2n * KAS]), 0n);
});

await test("specks anyone can send beside the rest never stop the others", () => {
  const speck = { transactionId: "ee".repeat(32), index: 0, amountSompi: 1_200_000n, script: rule.lockingScript };
  assert.ok(refused(() => rule.recover([speck], recoveryKey)));
  const beside = [coins[0], speck];
  add("sweep, a speck beside a coin", rule.recover(beside, recoveryKey), beside);
  assert.ok(!refused(() => rule.escape(beside, root)));
});

await test("the Safe Address: the Recovery Phrase's key anywhere, the account's escape key to the Trusted Address only", () => {
  const safeCoins = [40, 41, 42].map((n) => coin(n, 10, rule.safe)), place = rule.place;
  const moved = V.spendSafe({ coins: safeCoins, place, to: friend, safePrivateKey: safeKey, trusted, root, network });
  assert.deepEqual(outputsOf(moved), [hex(scriptPublicKeyFromAddress(friend))]);
  assert.equal(hex(moved.lockingScript), hex(rule.safe));
  add("safe, moved by the Recovery Phrase", moved, safeCoins);
  const escaped = V.escapeSafe({ coins: safeCoins, place, safeKey: safePublic, trusted, root, network });
  assert.deepEqual(outputsOf(escaped), [hex(trusted)]);
  assert.equal(hex(escaped.lockingScript), hex(rule.safe));
  add("safe escape, to the Trusted Address", escaped, safeCoins);
});

await test("what K itself refuses: amounts it can't send, and any key but the Recovery Phrase's to cancel or sweep", () => {
  const start = (amount, from) => refused(() => rule.start({ amount, to: friend, coins: from, root }));
  const ownerKey = V.vaultSpendKey(root, rule.vault, rule.index, network), probe = coin(30, 10, rule.lockingScript);
  assert.ok(start(1_000_000n, coins) && start(9_990_000_000n, [coins[8], coin(20, 10, rule.lockingScript)]) && start(50_000_000_000n, coins) && start(10n * KAS - 10_000_000n, [coins[0]]));
  const codes = (run) => { try { run(); } catch (error) { return error.code; } return null; };
  assert.equal(codes(() => rule.start({ amount: 1_000_000n, to: friend, coins, root })), "tooSmall");
  assert.equal(codes(() => rule.start({ amount: 50_000_000_000n, to: friend, coins, root })), "notEnough");
  assert.equal(codes(() => rule.start({ amount: 445n * KAS, to: friend, coins, root })), "tooManyCoins");
  assert.equal(codes(() => rule.start({ amount: 9_990_000_000n, to: friend, coins: [coins[8], coin(20, 10, rule.lockingScript)], root })), "leavesTooLittle");
  assert.equal(codes(() => rule.start({ amount: KAS, to: "kaspa:nope", coins, root })), "invalidAddress");
  assert.equal(codes(() => rule.recover([probe], ownerKey)), "notThisVault");
  assert.equal(codes(() => rule.recover([probe], fill(0x32))), "notThisVault");
  assert.equal(codes(() => rule.cancel(probe, ownerKey)), "notThisVault");
  assert.equal(codes(() => rule.hurry(probe, friend, Uint8Array.of(1), ownerKey)), "notThisVault");
  assert.equal(codes(() => chain.at(-1).back(probe, chain.at(-1), chain, root)), "lastAddress");
  // never back to a rule the vault already left, nor to itself, nor into another vault (K 2026-12-21)
  const elsewhere = V.timedVaultChain({ root, vault: V.VaultID.of({ generation: 2, slot: 5, nonce: 78, wait: 86_400 }), recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network, length: 8 });
  for (const target of [chain[2], rule, undefined]) assert.equal(codes(() => rule.back(probe, target, chain, root)), "lastAddress");
  // another vault's rule isn't "the last address" (K audit 2026-12-21 L-Vaults)
  assert.equal(codes(() => rule.back(probe, elsewhere[5], chain, root)), "notThisVault");
  // nor with another chain's path: the contract would refuse it, so K does first
  const shorter = V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network, length: 8 });
  assert.equal(codes(() => rule.back(probe, shorter[5], shorter, root)), "notThisVault");
  assert.equal(codes(() => chain.at(-1).move([probe], root)), "notEnough");
  // a chain made on the other network is another vault: its recovery keys aren't this one's
  const other = V.timedVaultChain({ root, vault, recoveryKey: recoveryPublic, safeKey: safePublic, trusted, network: "mainnet", length: 1 })[0];
  assert.ok(!refused(() => other.recover([probe], recoveryKey)));
  assert.equal(codes(() => new V.TimedVaultRule({ ...rule, network: "mainnet" }).recover([probe], recoveryKey)), "notThisVault");
});

await test("the chain's last address sends everything or nothing", () => {
  const last = chain.at(-1), fifty = [coin(1, 50, last.lockingScript)];
  assert.equal(refused(() => last.start({ amount: 10n * KAS, to: friend, coins: fifty, root })), true);
  const most = last.start({ amount: null, to: friend, coins: fifty, root });
  assert.equal(most.model.outputs.length, 1);
  // the amount Max fills in, typed: everything too, the same transaction
  const typed = last.start({ amount: most.model.outputs[0].amount, to: friend, coins: fifty, root });
  assert.deepEqual(typed.model.outputs.map((o) => o.amount), most.model.outputs.map((o) => o.amount));
  assert.equal(typed.txId, most.txId);
});

/** A signature script's last two pushes (engine/covenant-reader.js lastPushes). */
function lastPushes(bytes) {
  let before = null, last = null;
  for (let at = 0; at < bytes.length;) {
    let count = bytes[at];
    if (count >= 1 && count <= 75) at += 1;
    else if (count === 0x4c) { count = bytes[at + 1]; at += 2; } else if (count === 0x4d) { count = bytes[at + 1] | (bytes[at + 2] << 8); at += 3; } else if (count === 0x00 || (count >= 0x51 && count <= 0x60)) { count = 0; at += 1; } else return null;
    before = last; last = bytes.slice(at, at + count); at += count;
  }
  return before?.length === 4 ? { tag: hex(before), redeem: last } : null;
}

await test("what histories and the Explorer make of each (K WaitingPeriod.move)", () => {
  for (const item of cases) {
    const name = item.name;
    const expected = name.startsWith("start") ? "waitingHeld" : name.startsWith("send") || name.startsWith("hurry") ? "waitingSent"
      : name.startsWith("back") ? "waitingBack" : name.startsWith("cancel") || name.startsWith("sweep") ? "waitingCancelled"
        : name.startsWith("escape") || name.startsWith("safe escape") ? "waitingEscaped" : name.startsWith("safe,") ? null : "waitingAdded";
    const pushes = lastPushes(unhex(item.inputs[0].signatureScript));
    assert.ok(pushes, name);
    assert.equal(V.timedVaultMove(pushes.redeem, pushes.tag, item.payload), expected, name);
    assert.equal(V.timedVaultMove(hex(pushes.redeem), unhex(pushes.tag), item.payload), expected, name);
    // and as the app's own reader reads it, script and all (Put Back is the longest: a place, a path of 320 bytes)
    assert.equal(covenantKind({ signatureScripts: [item.inputs[0].signatureScript], payloadHex: item.payload }), expected, name);
  }
  assert.equal(V.timedVaultMove(rule.redeem, "deadbeef", ""), null);
  assert.equal(V.timedVaultMove(rule.redeem.slice(0, -1), V.VAULT_TAGS.start, ""), null);
  assert.equal(V.timedVaultMove(Uint8Array.of(1, 2, 3), V.VAULT_TAGS.send, ""), null);
});

await test("every transaction's id is the network's, its signatures check with the right key and fail with a wrong one", () => {
  for (const item of cases) assert.match(item.id, /^[0-9a-f]{64}$/);
  // the signatures K's engine would check, here by hand: the sighash with the key shown, and nothing with another
  const spend = rule.cancel(held, recoveryKey), own = rule.own(recoveryKey);
  assert.equal(restModelTxIdHex(spend.model), spend.txId);
  const script = spend.scripts[0];
  // pushed key (33), 0x41 + 64-byte signature + 0x01, tag, redeem
  assert.equal(hex(script.slice(1, 33)), hex(own.shown));
  const signature = script.slice(34, 98);
  return import("../engine/payment-signatures.js").then(({ computeSighash }) => import("@noble/curves/secp256k1.js").then(({ schnorr }) => {
    const sighash = computeSighash(spend.model, 0, rule.holdScript, BigInt(held.amountSompi));
    assert.ok(schnorr.verify(signature, sighash, own.shown));
    assert.ok(!schnorr.verify(signature, sighash, V.vaultPublicKey(fill(0x32))));
    assert.ok(!schnorr.verify(signature, computeSighash(spend.model, 0, rule.lockingScript, BigInt(held.amountSompi)), own.shown));
  }));
});

await test("the Recovery Phrase's two keys are BIP32's m/44'/111111'/0'/0/0 and m/22'/111111'/0'/0/0", async () => {
  globalThis.WebSocket = globalThis.WebSocket || class {};
  const kaspa = await import("../kaspa/kaspa.js");
  await kaspa.default({ module_or_path: readFileSync(join(repo, "kaspa/kaspa_bg.wasm")) });
  const words = "legal winner thank year wave sausage worth useful legal winner thank yellow".split(" ");
  // BIP39 and BIP32 worked out here on their own, as K's WalletManager does them
  const seed = pbkdf2(sha512, utf8(words.join(" ")), utf8("mnemonic"), { c: 2048, dkLen: 64 });
  const N = secp256k1.Point.Fn.ORDER, num = (b) => BigInt(`0x${hex(b)}`), b32 = (n) => unhex(n.toString(16).padStart(64, "0"));
  const derive = (purpose) => {
    let I = hmac(sha512, utf8("Bitcoin seed"), seed), key = I.slice(0, 32), chainCode = I.slice(32);
    for (const index of [purpose + 0x8000_0000, 111_111 + 0x8000_0000, 0x8000_0000, 0, 0]) {
      const data = index >= 0x8000_0000 ? Uint8Array.of(0, ...key) : secp256k1.getPublicKey(key, true);
      I = hmac(sha512, chainCode, Uint8Array.of(...data, index >>> 24, (index >>> 16) & 0xff, (index >>> 8) & 0xff, index & 0xff));
      key = b32((num(I.slice(0, 32)) + num(key)) % N); chainCode = I.slice(32);
    }
    return key;
  };
  assert.equal(hex(V.vaultRecoveryPrivateKey(kaspa, words, "recovery")), hex(derive(44)));
  assert.equal(hex(V.vaultRecoveryPrivateKey(kaspa, ` ${words.join("  ").toUpperCase()} `, "safe")), hex(derive(22)));
  const keys = V.vaultRecoveryPublicKeys(kaspa, words);
  assert.equal(hex(keys.recovery), hex(V.vaultPublicKey(derive(44))));
  assert.equal(hex(keys.safe), hex(V.vaultPublicKey(derive(22))));
  assert.equal(hex(V.vaultRecoveryKey(kaspa, words, keys)), hex(derive(44)));
  assert.equal(hex(V.vaultSafeKey(kaspa, words, keys)), hex(derive(22)));
  const other = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about".split(" ");
  assert.equal(V.vaultRecoveryKey(kaspa, other, keys), null);
  assert.equal(V.vaultSafeKey(kaspa, other, keys), null);
  assert.equal(V.vaultRecoveryPublicKeys(kaspa, Array(12).fill("abandon")), null);
  const setup = { ...keys, trusted };
  assert.deepEqual(V.parseVaultSetup(V.encodeVaultSetup(setup)), setup);
  assert.equal(V.parseVaultSetup("00".repeat(64)), null);
});

const out = process.argv[2];
const checker = process.env.K_VAULT_CHECK === "1" ? "/Users/restosaved/Desktop/K/K-iPhone/scripts/vault_check/target/release/vault_check" : process.env.K_VAULT_CHECK;
if (out || checker) {
  const path = out || join(mkdtempSync(join(tmpdir(), "timed-vault-")), "vault.json");
  writeFileSync(path, JSON.stringify({ cases }, null, 1));
  if (out) console.log(`  (${cases.length} signed spends written to ${out})`);
  if (checker) {
    await test("Kaspa's script engine takes every spend (K scripts/vault_check)", () => {
      const silverc = !process.env.K_SILVERC || process.env.K_SILVERC === "1" ? "/Users/restosaved/silverscript/target/release/silverc" : process.env.K_SILVERC;
      assert.ok(existsSync(checker) && existsSync(silverc), "vault_check and silverc");
      const report = execFileSync(checker, [silverc, path], { encoding: "utf8", maxBuffer: 1 << 24 });
      const ours = report.split("\n").filter((line) => line.includes(" K: "));
      assert.equal(ours.length, cases.length);
      assert.deepEqual(ours.filter((line) => !line.startsWith("ok")), []);
      assert.match(report, /(\d+) of \1 as they should be/);
      console.log(`  (${ours.length} of ours and ${report.match(/(\d+) of \1 as they should be/)[1]} in all as they should be)`);
    });
  }
}
console.log(`${passed} passed, ${cases.length} spends made`);
