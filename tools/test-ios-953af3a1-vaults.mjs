// K 953af3a1 (AUDIT_2026-12-21.md): the whole-app audit's fixes for Cold Storage, multisig, Timed and Inheritance Vaults on
// Desktop. Cold Storage's Review and Build run as ui/coldstorage.js has them, with stand-ins around; the vaults run against
// in-memory nodes, as tools/test-timed-vaults-ui.mjs and tools/test-inheritance-vaults-ui.mjs do. Nothing is sent anywhere.
//   node tools/test-ios-953af3a1-vaults.mjs
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { schnorr } from "@noble/curves/secp256k1.js";

// testnet, as the 5.6 beta's vaults run (engine/network.js reads it once, on import)
const network = new Map([["kachat-network-v1", "testnet"]]);
globalThis.localStorage = { getItem: (key) => network.get(key) ?? null, setItem: (key, value) => network.set(key, String(value)), removeItem: (key) => network.delete(key) };

const K = await import("../ui/kspt.js");
const T = await import("../ui/timed-vaults.js");
const S = await import("../ui/timed-vault-screens.js");
const { hex, utf8 } = await import("../engine/kachat-names/codec.js");
const { addressOf, addressFromScriptPublicKey, decodeAddress } = await import("../engine/kachat-names/registry-state.js");
const { scriptPublicKeyFromAddress } = await import("../engine/payment-signatures.js");
const { covenantRootFromSeed, vaultPublicKey } = await import("../engine/timed-vault.js");
const { createInheritanceVaults } = await import("../ui/inheritance-vaults.js");
const { covenantRoot } = await import("../engine/contract-spend.js");
const { MultisigGroup } = await import("../ui/multisig.js");
const { createMultisigManager } = await import("../ui/multisig-manager.js");
const { testUnit } = await import("./multisig-unit.mjs");

let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const KAS = 100_000_000n;
const fill = (n, length = 32) => new Uint8Array(length).fill(n);

// MARK: - Cold Storage (ui/coldstorage.js, K ColdStorageView)

const cold = readFileSync(new URL("../ui/coldstorage.js", import.meta.url), "utf8");
/** A top-level function of ui/coldstorage.js on its own. */
const grab = (name) => {
  let at = cold.indexOf(`\nfunction ${name}(`);
  if (at < 0) at = cold.indexOf(`\nasync function ${name}(`);
  assert.ok(at > 0, name);
  return cold.slice(at + 1, cold.indexOf("\n}\n", at) + 2);
};
const coldContext = (extra) => {
  const context = vm.createContext({
    calculateMass: K.calculateMass, calculateFee: K.calculateFee, storageMass: K.storageMass, utxoKey: K.utxoKey, KCC3_SIG_SCRIPT_LEN: K.KCC3_SIG_SCRIPT_LEN,
    REFERENCE_MASS_FOR_FEE_EDITOR: K.REFERENCE_MASS_FOR_FEE_EDITOR, MIN_RELAY_FEE_PER_GRAM: K.MIN_RELAY_FEE_PER_GRAM, TIER_MULTIPLIER: { normal: 1n, fast: 2n, priority: 5n },
    HIGH_FEE_SOMPI: 100_000_000n, BigInt, Map, Boolean, ...extra,
  });
  return context;
};
const coin = (kas, n = 1) => ({ transactionId: String(n).repeat(64).slice(0, 64), index: 0, amountSompi: BigInt(Math.round(kas * 1e8)) });

await test("M1: coin control's Review fee is priced on storage mass too, as the build prices it", () => {
  const big = coin(1000), amount = 50_000_000n;
  const context = coldContext({ send: { isQuantumSource: false, multisig: null, manualUtxoKeys: [K.utxoKey(big)], coinControlUtxos: [big], liveFeeRate: null, customFeeRate: null, feeTier: "normal", preview: null }, sendAmountSompi: () => amount });
  for (const name of ["sendReferenceMass", "manualPricedMass", "sendBaseFeeRate", "sendDefaultFee", "sendExtraFee", "sendEffectiveFee"]) vm.runInContext(grab(name), context);
  const shown = vm.runInContext("sendEffectiveFee()", context);
  const compute = K.calculateFee(K.calculateMass(1, [34, 34], 0), 100n);
  const storage = K.calculateFee(K.storageMass([big.amountSompi], [amount, big.amountSompi - amount - compute]), 100n);
  assert.ok(storage > compute * 5n, "a small send from a big coin weighs on storage mass");
  assert.ok(shown >= storage, `the Review shows ${shown}, the build charges at least ${storage}`);
  // a typed fee becomes a rate over that mass: 0.2 KAS typed is about 0.2 KAS built, not ten times it
  context.send.customFeeRate = (20_000_000n + vm.runInContext("sendReferenceMass()", context) - 1n) / vm.runInContext("sendReferenceMass()", context);
  const typed = vm.runInContext("sendEffectiveFee()", context);
  assert.ok(typed >= 20_000_000n && typed < 20_100_000n, String(typed));
  // the coins not known (a compound's fixed set): compute mass, as before
  context.send.coinControlUtxos = null; context.send.customFeeRate = null;
  assert.equal(vm.runInContext("sendEffectiveFee()", context), compute);
});

/** sendBuild with stand-ins: the dialog's answers, the build's fee, what was shown. */
function buildContext({ shownFee, builtFee, answers }) {
  const asked = [], flow = { building: false, step: "review", manualUtxoKeys: null, preview: null, isQuantumSource: false, isCompound: false, fromAddress: "kaspa:from", resolvedDomain: null };
  const context = coldContext({
    send: flow, asked,
    confirmDialog: async (options) => { asked.push(options); return answers.shift(); },
    sendAmountSompi: () => 50_000_000n, sendHasValidRecipient: () => true, sendEffectiveAddress: () => "kaspa:to", sendEffectiveFee: () => shownFee, sendFeeRateOverride: () => 100n,
    renderSendFlow: () => {}, quantumRecordFor: () => null, releaseQuantumChange: () => {}, freshQuantumChangeAddress: async () => null, QUANTUM_CHAIN_RECEIVE: 0,
    deps: { engine: {} }, buildUnsignedTransaction: async () => ({ feeSompi: builtFee, outputs: [{ valueSompi: 50_000_000n }], changeAddress: null }),
    chunkQrFrames: () => ["frame"], unsignedToKsptBytes: () => new Uint8Array(1), startSendFrameTimer: () => {}, closeSendFlow: () => {}, openSign: () => {},
  });
  for (const name of ["agreesToFee", "sendBuild"]) vm.runInContext(grab(name), context);
  return { context, flow, asked };
}

await test("M1: a fee past 1 KAS asks \"Use a High Fee?\" before the KasSigner sees it, and a larger built fee asks again", async () => {
  // the Review showed 0.2 KAS; the build charges 1.96 KAS: asked, and No stays on the Review with nothing to sign
  let built = buildContext({ shownFee: 20_000_000n, builtFee: 196_000_000n, answers: [false] });
  await vm.runInContext("sendBuild()", built.context);
  assert.equal(built.asked.length, 1);
  assert.equal(built.asked[0].title, "Use a High Fee?");
  assert.equal(built.asked[0].message, "This is much more than the network needs.");
  assert.deepEqual([built.flow.step, built.flow.unsigned ?? null, built.flow.building], ["review", null, false]);
  // Yes: on to the QR
  built = buildContext({ shownFee: 20_000_000n, builtFee: 196_000_000n, answers: [true] });
  await vm.runInContext("sendBuild()", built.context);
  assert.deepEqual([built.asked.length, built.flow.step], [1, "qr"]);
  // past 1 KAS on the Review: asked before anything is built; a built fee no larger isn't asked again, a larger one is
  built = buildContext({ shownFee: 150_000_000n, builtFee: 150_000_000n, answers: [true] });
  await vm.runInContext("sendBuild()", built.context);
  assert.deepEqual([built.asked.length, built.flow.step], [1, "qr"]);
  built = buildContext({ shownFee: 150_000_000n, builtFee: 300_000_000n, answers: [true, true] });
  await vm.runInContext("sendBuild()", built.context);
  assert.deepEqual([built.asked.length, built.flow.step], [2, "qr"]);
  built = buildContext({ shownFee: 150_000_000n, builtFee: 150_000_000n, answers: [false] });
  await vm.runInContext("sendBuild()", built.context);
  assert.deepEqual([built.asked.length, built.flow.step, built.flow.unsigned ?? null], [1, "review", null], "No: nothing built");
  // under 1 KAS both times: nothing asked
  built = buildContext({ shownFee: 20_000_000n, builtFee: 30_000_000n, answers: [] });
  await vm.runInContext("sendBuild()", built.context);
  assert.deepEqual([built.asked.length, built.flow.step], [0, "qr"]);
});

// MARK: - Multisig (ui/multisig-manager.js, K MultisigManager)

await test("L-Cold: a multisig send from a big coin pays its rate on storage mass, and keeps its change", async () => {
  const units = ["ana", "bob", "cleo"].map(testUnit), group = new MultisigGroup(2, units.map((u) => u.kpub));
  const store = new Map();
  const deps = {
    engine: {}, isMainnet: () => true, accountScopedKey: (k) => `me:${k}`, account: () => "me",
    readCoins: async (addresses) => coins.filter((entry) => addresses.includes(entry.address)), lastActivity: async () => new Map(), isAccepted: async () => false, forgetCoinLabels: () => {},
    isAddress: (a) => /^kaspa(test)?:[a-z0-9]{61,63}$/.test(a), scriptFor: (address) => { const a = decodeAddress(address); return a ? Uint8Array.of(0x20, ...a.payload, 0xac) : null; },
  };
  const saved = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null };
  const place = { cosigner: 0, chain: 0, index: 0 }, made = group.at(place);
  const coins = [{ transactionId: "c".repeat(64), index: 0, amountSompi: 1000n * KAS, spkScriptHex: K.bytesToHex(made.script), address: made.address, spendable: true, place }];
  try {
    const m = createMultisigManager(deps), { id } = m.add(group, { own: 0 });
    const out = addressOf(vaultPublicKey(fill(0x41)));
    const spend = await m.build(id, { address: out, amount: KAS / 2n, rate: 100n });
    const amounts = spend.outputs.map((o) => o.amount);
    assert.equal(amounts.length, 2, "the change stays in the wallet");
    const storage = K.calculateFee(K.storageMass([1000n * KAS], amounts), 100n);
    assert.ok(spend.fee >= storage, `paid ${spend.fee}, its storage mass needs ${storage}`);
    assert.ok(spend.fee < storage + 1_000_000n, "and not much more");
  } finally { globalThis.localStorage = saved; }
});

// MARK: - Timed Vaults (ui/timed-vaults.js, K WaitingPeriodManager)

const addressFor = (n) => addressOf(vaultPublicKey(fill(n)));
const CHATTING = addressFor(0x11), PAYER = addressFor(0x12), FRIEND = addressFor(0x13), TRUSTED = addressFor(0x14), OTHER = addressFor(0x15);
const FRESH = [addressFor(0x21), addressFor(0x22), addressFor(0x23), addressFor(0x24)];
const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident".split(" ");

/** The fake node (as tools/test-timed-vaults-ui.mjs): coins by address, every transaction in the REST form K reads. */
function makeWorld() {
  const coins = new Map(), txs = [];
  const world = { coins, txs, daa: 1_000_000n, clock: Date.UTC(2026, 11, 18, 12), failNext: null, sent: [], notices: [] };
  const newId = () => hex(randomBytes(32));
  world.add = (address, amount, { txId = null, index = 0, daa = world.daa } = {}) => {
    const fresh = !txId, id = txId || newId();
    const entry = { transactionId: id, index, amount: BigInt(amount), address: address.toLowerCase(), blockDaaScore: daa };
    coins.set(`${id}:${index}`, entry);
    if (fresh) txs.push({ transaction_id: id, inputs: [{ previous_outpoint_hash: newId(), previous_outpoint_index: "0", previous_outpoint_address: "kaspa:outside" }], outputs: [{ index: 0, amount: String(amount), script_public_key_address: entry.address }], payload: "", block_time: world.clock, is_accepted: true });
    return entry;
  };
  world.balance = (address) => [...coins.values()].filter((entry) => entry.address === address.toLowerCase()).reduce((sum, entry) => sum + entry.amount, 0n);
  world.apply = (spend) => {
    if (world.failNext) { const error = world.failNext; world.failNext = null; throw error; }
    for (const used of spend.coins) if (!coins.has(`${used.transactionId}:${used.index}`)) throw new Error("double spend");
    const inputs = spend.coins.map((used, i) => ({ previous_outpoint_hash: used.transactionId, previous_outpoint_index: String(used.index), previous_outpoint_address: coins.get(`${used.transactionId}:${used.index}`).address, signature_script: hex(spend.scripts[i]), index: i, sequence: 0 }));
    for (const used of spend.coins) coins.delete(`${used.transactionId}:${used.index}`);
    const outputs = spend.model.outputs.map((output, index) => {
      const address = addressFromScriptPublicKey(output.script).toLowerCase();
      world.add(address, output.amount, { txId: spend.txId, index });
      return { index, amount: String(output.amount), script_public_key_address: address };
    });
    txs.push({ transaction_id: spend.txId, inputs, outputs, payload: hex(spend.model.payload), block_time: world.clock, is_accepted: true });
    world.sent.push(spend);
    return spend.txId;
  };
  world.pay = ({ from, to, amountSompi, fee = 2_000n }) => {
    const source = [...coins.values()].filter((entry) => entry.address === from.toLowerCase());
    const total = source.reduce((sum, entry) => sum + entry.amount, 0n);
    if (total < amountSompi + fee) throw new Error("not enough");
    const txId = newId();
    for (const entry of source) coins.delete(`${entry.transactionId}:${entry.index}`);
    world.add(to, amountSompi, { txId, index: 0 });
    world.add(from, total - amountSompi - fee, { txId, index: 1 });
    txs.push({ transaction_id: txId, inputs: source.map((entry) => ({ previous_outpoint_hash: entry.transactionId, previous_outpoint_index: String(entry.index), previous_outpoint_address: entry.address })), outputs: [{ index: 0, amount: String(amountSompi), script_public_key_address: to.toLowerCase() }], payload: "", block_time: world.clock, is_accepted: true });
    return txId;
  };
  world.engine = {
    kaspa: null,
    async connect() {},
    async getUtxosWithCovenants(addresses) {
      const asked = new Set(addresses.map((address) => address.toLowerCase()));
      return [...coins.values()].filter((entry) => asked.has(entry.address)).map((entry) => ({
        outpoint: { transactionId: entry.transactionId, index: entry.index }, amount: entry.amount, scriptPublicKey: hex(scriptPublicKeyFromAddress(entry.address)),
        scriptVersion: 0, blockDaaScore: entry.blockDaaScore, isCoinbase: false, covenantId: null,
      }));
    },
    async currentVirtualDaaScore() { return world.daa; },
    async getMempoolEntry() { return null; },
    async getFeeEstimate() { throw new Error("no estimate"); },
  };
  world.tick = (ms) => { world.clock += ms; world.daa += BigInt(Math.floor(ms / 100)); };
  return world;
}
const memoryStorage = () => { const map = new Map(); return { map, getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: (key) => map.delete(key) }; };
const phraseKey = (words, which) => sha256(utf8(`${[...words].join(" ")}|${which}`));
const root = covenantRootFromSeed(fill(0x07, 64));
function makeManager(world) {
  const deps = {
    engine: world.engine, network: "testnet", account: () => CHATTING, root: () => root, phraseKey, newRecoveryWords: () => WORDS,
    freshQuantumAddress: async () => ({ address: FRESH.shift() || addressFor(0x30), index: 1_000_000 }),
    ownAddresses: async () => [CHATTING, PAYER, OTHER].map((address, i) => ({ address, index: i, balanceSompi: world.balance(address) })),
    payFee: async () => 2_000n,
    paySend: async ({ fromIndex, to, amountSompi }) => world.pay({ from: [CHATTING, PAYER, OTHER][fromIndex], to, amountSompi }),
    notify: (notice) => world.notices.push(notice), log: () => {}, inheritanceAddresses: () => new Set(),
    history: async (address) => ({ complete: true, transactions: world.txs.filter((tx) => tx.outputs.some((output) => output.script_public_key_address === address) || tx.inputs.some((input) => input.previous_outpoint_address === address)).reverse() }),
    lastActivity: async (addresses) => new Map(addresses.filter((address) => world.txs.some((tx) => tx.outputs.some((output) => output.script_public_key_address === address))).map((address) => [address, 1])),
    fullTransaction: async (txId) => world.txs.find((tx) => tx.transaction_id === txId) || null,
    submit: async (spend) => world.apply(spend),
  };
  return { manager: T.createTimedVaults(deps, { storage: memoryStorage(), now: () => world.clock, sleep: async () => { world.tick(1000); }, loop: false, chainLength: 12 }), deps };
}
/** A vault, its backup on chain, holding `kas` (none: empty). */
async function vaultWith(kas, wait = 600) {
  const world = makeWorld(), { manager, deps } = makeManager(world);
  world.add(PAYER, 50n * KAS);
  const made = manager.makeRecovery();
  assert.equal((await manager.runPlan(await manager.planBackup({ ...made.keys, trusted: manager.trustedCheck(TRUSTED).script }, 1))).allSent, true);
  const create = await manager.planCreate(wait, 1);
  assert.equal((await manager.runPlan(create)).allSent, true);
  const vault = create.made;
  world.tick(11 * 60_000);
  if (kas) { world.add((await manager.depositAddress(vault)).address, BigInt(kas) * KAS); await manager.refresh(); }
  return { world, manager, deps, vault, rules: await manager.chainOf(vault) };
}

await test("M2: a stranger's coin on a hold address holds up no Delete for Good or Reset, and Put Back or Send to Safe Address can take it", async () => {
  const { world, manager, vault, rules } = await vaultWith(0);
  world.notices.length = 0;
  world.add(rules[0].holdAddress, 2n * KAS);
  await manager.refresh();
  // listed quietly: no red dot, banner or alarm, and not "on hold to send"
  assert.equal(manager.waiting().length, 0);
  assert.equal(manager.onHold(), 0);
  assert.equal(world.notices.length, 0);
  // Delete for Good isn't held up by it
  const plan = await manager.planDelete(vault);
  assert.equal(plan.headline, "Delete for Good");
  const [stray] = manager.strays();
  assert.ok(stray?.stray, "listed for moving");
  const page = S.timedVaultsPageHtml(manager, world.clock);
  assert.match(page, /On Hold/);
  assert.doesNotMatch(page, /tv-progress|wasn't started on this device|Leaves in/, "no countdown and no alarm on its card");
  // and Sweep, Put Back and Send to Safe Address each take it in
  assert.equal((await manager.planSweep(vault, WORDS)).steps.length, 1);
  assert.equal((await manager.planCancel(stray, WORDS)).steps.length, 1);
  const back = await manager.planBack(stray);
  assert.equal((await manager.runPlan(back)).allSent, true);
  await manager.refresh();
  assert.equal(manager.strays().length, 0, "moved: nothing left to show");
  assert.equal(manager.past().some((hold) => hold.txId === stray.txId), false, "and nothing to tell");
});

await test("M2: deleting the vault leaves a stranger's coin where the stranger put it", async () => {
  const { world, manager, vault, rules } = await vaultWith(0);
  world.add(rules[0].holdAddress, 2n * KAS);
  await manager.refresh();
  assert.equal(manager.strays().length, 1);
  assert.equal((await manager.runPlan(await manager.planDelete(vault))).allSent, true);
  assert.equal(manager.vaults().length, 0);
  assert.equal(manager.strays().length, 0);
  assert.equal(world.balance(rules[0].holdAddress), 2n * KAS);
});

await test("L-Vaults: Put Back isn't offered on the last rule", async () => {
  const { manager, vault, rules } = await vaultWith(20, 3_600);
  const hold = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  assert.equal(manager.canPutBack(hold), true);
  assert.equal(manager.canPutBack({ ...hold, index: rules.length - 1 }), false);
  await assert.rejects(manager.planBack({ ...hold, index: rules.length - 1 }), { message: T.FAILURES.lastAddress });
});

await test("L-Vaults: Put Back goes where a node has the vault now, not where this device last saw it", async () => {
  const { world, manager, vault, rules } = await vaultWith(20, 3_600);
  const hold = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  assert.equal(manager.addressesLeft(vault), 11, "this device has it on its second address");
  // another device moved it on: Kaspa at the sixth address, which this device hasn't seen
  world.add(rules[5].address, 3n * KAS);
  const plan = await manager.planBack(hold);
  assert.equal(plan.to.address, rules[5].address, "not an address it already used");
});

await test("L-Vaults: another device's Put Back, less a fee of up to 0.1 KAS, is filed as Put Back, never as a send", async () => {
  const { world, manager, deps, vault, rules } = await vaultWith(20, 3_600);
  const hold = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  await manager.refresh();
  const seen = manager.waiting().find((entry) => entry.txId === hold.txId);
  assert.ok(seen.score != null);
  // it leaves for the vault's next address with a 0.08 KAS fee, and no history says so
  const history = deps.history;
  deps.history = async (address, most) => (address === seen.address ? { complete: false, transactions: [] } : history(address, most));
  world.coins.delete(`${hold.txId}:0`);
  world.tick(1_000);
  world.add(rules[1].address, seen.sompi - 8_000_000n, { txId: "e".repeat(64) });
  world.tick(2 * 60_000);
  await manager.refresh();
  world.tick(5 * 60_000);
  await manager.refresh();
  for (let i = 0; i < 4; i += 1) { world.tick(30 * 60_000); await manager.refresh(); }
  const settled = manager.past().find((entry) => entry.txId === hold.txId);
  assert.equal(settled?.end, "back");
});

await test("L-Vaults: Put Back's errors say what went wrong: another vault's address isn't \"the last address\"", async () => {
  const { manager, rules } = await vaultWith(0);
  const other = await manager.runPlan(await manager.planCreate(3_600, 1));
  assert.equal(other.allSent, true);
  const second = manager.vaults().find((entry) => entry.raw !== rules[0].vault.raw), elsewhere = await manager.chainOf(second);
  const probe = { transactionId: "a".repeat(64), index: 0, amountSompi: 2n * KAS };
  assert.throws(() => rules[0].back(probe, elsewhere[3], rules, covenantRoot(root)), { code: "notThisVault" });
  assert.throws(() => rules[2].back(probe, rules[1], rules, covenantRoot(root)), { code: "lastAddress" });
});

await test("B8: the Timed Vault loop and screen run on the beat about once a minute from the last run, whatever ran it", async () => {
  const { world, manager } = await vaultWith(5);
  world.tick(10 * 60_000);
  await manager.run();
  assert.equal(manager.isDueOnBeat(), false, "just ran");
  world.tick(30_000);
  assert.equal(manager.isDueOnBeat(), false, "the next beat waits");
  world.tick(30_000);
  assert.equal(manager.isDueOnBeat(), true);
  const source = readFileSync(new URL("../ui/timed-vaults.js", import.meta.url), "utf8");
  assert.match(source, /timer = onForegroundBeat\(/, "on the shared beat, not its own minute");
});

// MARK: - Inheritance Vaults (ui/inheritance-vaults.js, K InheritanceManager)

let clock = Date.UTC(2026, 11, 18, 12, 0, 0);
const chain = new Map();
let txCount = 0;
const score = () => 5_000_000n + BigInt(Math.floor((clock - Date.UTC(2026, 11, 1)) / 100));
function put(address, amount, txId = `${(++txCount).toString(16).padStart(8, "0")}${"cd".repeat(28)}`, index = 0) {
  chain.set(`${txId}:${index}`, { address: address.toLowerCase(), coin: { outpoint: { transactionId: txId, index }, amount: BigInt(amount), scriptPublicKey: hex(scriptPublicKeyFromAddress(address)), blockDaaScore: score(), isCoinbase: false, covenantId: null } });
  return txId;
}
const heldAt = (address) => [...chain.values()].filter((entry) => entry.address === address.toLowerCase()).reduce((sum, entry) => sum + entry.coin.amount, 0n);
const keyAddress = (n) => addressFromScriptPublicKey(Uint8Array.of(0x20, ...schnorr.getPublicKey(fill(n)), 0xac));
const inheritanceEngine = {
  kaspa: null,
  async getUtxosWithCovenants(addresses) { const asked = new Set(addresses.map((a) => a.toLowerCase())); return [...chain.values()].filter((entry) => asked.has(entry.address)).map((entry) => ({ ...entry.coin })); },
  async currentDagPoint() { return { virtualDaaScore: score(), pastMedianTime: BigInt(clock - 120_000) }; },
  async currentVirtualDaaScore() { return score(); },
  async getFeeEstimate() { throw new Error("no estimate"); },
  async getMempoolEntry() { return null; },
};
async function submitBuilt(built) {
  for (const used of built.coins) chain.delete(`${used.transactionId}:${used.index}`);
  built.model.outputs.forEach((output, index) => put(addressFromScriptPublicKey(output.script), output.amount, built.txId, index));
  return built.txId;
}
let fresh = 10;
function inheritanceFor(who, { history = null, sleeps = null } = {}) {
  const storage = { map: new Map(), getItem(k) { return this.map.get(k) ?? null; }, setItem(k, v) { this.map.set(k, v); }, removeItem(k) { this.map.delete(k); } };
  return createInheritanceVaults({
    engine: inheritanceEngine, network: "testnet", account: () => who.account, root: () => who.root,
    freshQuantumAddress: async () => ({ address: keyAddress(fresh++), index: 1_000 + fresh }),
    payers: async () => [{ index: 1, address: who.payer, balanceSompi: heldAt(who.payer), label: "Savings" }],
    payFrom: async ({ to, amountSompi, address }) => {
      const from = [...chain.entries()].find(([, entry]) => entry.address === address.toLowerCase());
      chain.delete(from[0]);
      const txId = put(to, amountSompi);
      put(address, from[1].coin.amount - amountSompi - 3_000n, txId, 1);
      return txId;
    },
    notify: () => {}, log: () => {}, isExpected: async () => false, submit: submitBuilt, ...(history ? { history } : {}),
  }, { storage, now: () => clock, sleep: (ms) => { sleeps?.push(ms); return ms >= 60_000 ? new Promise(() => {}) : Promise.resolve(); } });
}

await test("L-Vaults: Inheritance's slot pick never falls back to a slot just found used", async () => {
  const who = { account: keyAddress(31), root: covenantRootFromSeed(fill(211)), payer: keyAddress(32) };
  put(who.payer, 100n * KAS);
  // every place asked about has been on chain, then nobody can say: the pick was among those found used
  const used = new Set();
  let asked = 0;
  const history = async (address) => { asked += 1; if (asked > 3) throw new Error("no answer"); used.add(address.toLowerCase()); return { complete: true, transactions: [{ transaction_id: "f".repeat(64) }] }; };
  const random = Math.random;
  let calls = 0;
  // the first pick is the first of the places, and the places are asked in order: it's among the ones found used
  Math.random = () => (calls++ === 0 ? 0 : 0.9);
  try {
    const manager = inheritanceFor(who, { history });
    const plan = await manager.planCreate({ trusted: scriptPublicKeyFromAddress(keyAddress(33)), reset: scriptPublicKeyFromAddress(keyAddress(34)), months: 12, payerIndex: 1 });
    assert.equal(used.size, 3);
    assert.ok(plan.through, "paid through the vault's own funding address");
    assert.equal(used.has(plan.through.toLowerCase()), false, "not a place whose funding address was on chain");
  } finally { Math.random = random; }
});

await test("B8: the Inheritance loop wakes on the shared beat, six seconds in", async () => {
  const who = { account: keyAddress(41), root: covenantRootFromSeed(fill(221)), payer: keyAddress(42) };
  put(who.payer, 100n * KAS);
  const sleeps = [];
  const manager = inheritanceFor(who, { sleeps });
  const plan = await manager.planCreate({ trusted: scriptPublicKeyFromAddress(keyAddress(43)), reset: scriptPublicKeyFromAddress(keyAddress(44)), months: 12, payerIndex: 1 });
  assert.equal((await manager.runPlan(plan)).allSent, true);
  await manager.run();
  const long = sleeps.filter((ms) => ms >= 60_000);
  assert.ok(long.length, "the loop is waiting");
  for (const ms of long) {
    assert.equal((clock + ms) % 30_000, 6_000, `wakes on a beat: ${ms}`);
    assert.ok(ms >= 118_000, "and no sooner than K asked");
  }
});

console.log(`\n${passed} passed`);
