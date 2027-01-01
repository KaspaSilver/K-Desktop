// Timed Vaults' manager and screens (ui/timed-vaults.js, ui/timed-vault-screens.js; K 5.6 WaitingPeriodManager.swift,
// MoneyRulesViews.swift, VaultActionViews.swift) against a fake node: an in-memory ledger that takes the very spends the
// manager builds, so setup, deposits, withdrawals, deletes and resets run end to end. No network, nothing sent anywhere.
// `node tools/test-timed-vaults-ui.mjs`
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "node:crypto";
import { hex, utf8 } from "../engine/kachat-names/codec.js";
import { addressOf, addressFromScriptPublicKey } from "../engine/kachat-names/registry-state.js";
import { scriptPublicKeyFromAddress } from "../engine/payment-signatures.js";
import { covenantRootFromSeed, VaultID, vaultPublicKey } from "../engine/timed-vault.js";
import * as D from "../engine/timed-vault-data.js";

// DOM-free stubs for the screens' module (it only touches the page when a screen opens)
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const T = await import("../ui/timed-vaults.js");
const S = await import("../ui/timed-vault-screens.js");

let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const KAS = 100_000_000n;
const fill = (n, length = 32) => new Uint8Array(length).fill(n);
const addressFor = (n) => addressOf(vaultPublicKey(fill(n)));
const CHATTING = addressFor(0x11), PAYER = addressFor(0x12), FRIEND = addressFor(0x13), TRUSTED = addressFor(0x14), OTHER = addressFor(0x15), INHERIT = addressFor(0x16);
const FRESH = [addressFor(0x21), addressFor(0x22), addressFor(0x23), addressFor(0x24)];
const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident".split(" ");

/** The fake node: coins by address, every transaction in the REST form K reads, a DAA score and a clock. */
function makeWorld() {
  const coins = new Map(), txs = [];
  const world = { coins, txs, daa: 1_000_000n, clock: Date.UTC(2026, 11, 18, 12), failNext: null, withhold: null, sent: [], notices: [] };
  const newId = () => hex(randomBytes(32));
  world.add = (address, amount, { txId = null, index = 0, daa = world.daa } = {}) => {
    const fresh = !txId, id = txId || newId();
    const coin = { transactionId: id, index, amount: BigInt(amount), address: address.toLowerCase(), blockDaaScore: daa };
    coins.set(`${id}:${index}`, coin);
    // from outside: a transaction of its own in the histories
    if (fresh) txs.push({ transaction_id: id, inputs: [{ previous_outpoint_hash: newId(), previous_outpoint_index: "0", previous_outpoint_address: "kaspa:outside" }], outputs: [{ index: 0, amount: String(amount), script_public_key_address: coin.address }], payload: "", block_time: world.clock, is_accepted: true });
    return coin;
  };
  world.balance = (address) => [...coins.values()].filter((coin) => coin.address === address.toLowerCase()).reduce((sum, coin) => sum + coin.amount, 0n);
  world.apply = (spend) => {
    if (world.failNext) { const error = world.failNext; world.failNext = null; throw error; }
    for (const coin of spend.coins) if (!coins.has(`${coin.transactionId}:${coin.index}`)) throw new Error("double spend");
    const inputs = spend.coins.map((coin, i) => ({ previous_outpoint_hash: coin.transactionId, previous_outpoint_index: String(coin.index), previous_outpoint_address: coins.get(`${coin.transactionId}:${coin.index}`).address, signature_script: hex(spend.scripts[i]), index: i, sequence: 0 }));
    for (const coin of spend.coins) coins.delete(`${coin.transactionId}:${coin.index}`);
    const outputs = spend.model.outputs.map((output, index) => {
      const address = addressFromScriptPublicKey(output.script).toLowerCase();
      if (world.withhold !== address) world.add(address, output.amount, { txId: spend.txId, index });
      return { index, amount: String(output.amount), script_public_key_address: address };
    });
    txs.push({ transaction_id: spend.txId, inputs, outputs, payload: hex(spend.model.payload), block_time: world.clock, is_accepted: true });
    world.sent.push(spend);
    return spend.txId;
  };
  world.pay = ({ from, to, amountSompi, fee = 2_000n }) => {
    if (world.failNext) { const error = world.failNext; world.failNext = null; throw error; }
    const source = [...coins.values()].filter((coin) => coin.address === from.toLowerCase());
    const total = source.reduce((sum, coin) => sum + coin.amount, 0n);
    if (total < amountSompi + fee) throw new Error("not enough");
    const txId = newId();
    for (const coin of source) coins.delete(`${coin.transactionId}:${coin.index}`);
    if (world.withhold !== to.toLowerCase()) world.add(to, amountSompi, { txId, index: 0 });
    world.add(from, total - amountSompi - fee, { txId, index: 1 });
    txs.push({ transaction_id: txId, inputs: source.map((coin) => ({ previous_outpoint_hash: coin.transactionId, previous_outpoint_index: String(coin.index), previous_outpoint_address: coin.address })), outputs: [{ index: 0, amount: String(amountSompi), script_public_key_address: to.toLowerCase() }], payload: "", block_time: world.clock, is_accepted: true });
    return txId;
  };
  world.engine = {
    kaspa: null,
    async connect() {},
    async getUtxosWithCovenants(addresses) {
      const asked = new Set(addresses.map((address) => address.toLowerCase()));
      return [...coins.values()].filter((coin) => asked.has(coin.address)).map((coin) => ({
        outpoint: { transactionId: coin.transactionId, index: coin.index }, amount: coin.amount, scriptPublicKey: hex(scriptPublicKeyFromAddress(coin.address)),
        scriptVersion: 0, blockDaaScore: coin.blockDaaScore, isCoinbase: false, covenantId: null,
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

function makeManager(world, { storage = memoryStorage(), inheritance = new Set(), account = CHATTING } = {}) {
  const deps = {
    engine: world.engine, network: "testnet", account: () => account, root: () => root, phraseKey, newRecoveryWords: () => WORDS,
    freshQuantumAddress: async () => ({ address: FRESH.shift() || addressFor(0x30), index: 1_000_000 }),
    ownAddresses: async () => [CHATTING, PAYER, OTHER].map((address, i) => ({ address, index: i, balanceSompi: world.balance(address) })),
    payFee: async () => 2_000n,
    paySend: async ({ fromIndex, to, amountSompi }) => world.pay({ from: [CHATTING, PAYER, OTHER][fromIndex], to, amountSompi }),
    notify: (notice) => world.notices.push(notice), log: () => {}, inheritanceAddresses: () => inheritance,
    history: async (address) => ({ complete: true, transactions: world.txs.filter((tx) => tx.outputs.some((output) => output.script_public_key_address === address) || tx.inputs.some((input) => input.previous_outpoint_address === address)).reverse() }),
    lastActivity: async (addresses) => new Map(addresses.filter((address) => world.txs.some((tx) => tx.outputs.some((output) => output.script_public_key_address === address))).map((address) => [address, 1])),
    fullTransaction: async (txId) => world.txs.find((tx) => tx.transaction_id === txId) || null,
    submit: async (spend) => world.apply(spend),
  };
  return { manager: T.createTimedVaults(deps, { storage, now: () => world.clock, sleep: async () => { world.tick(1000); }, loop: false, chainLength: 12 }), storage, deps };
}

/** A whole setup: the backup paid from PAYER, then a one-day vault. */
async function setUp(world, manager, wait = 86_400) {
  world.add(PAYER, 50n * KAS);
  const made = manager.makeRecovery();
  const keys = { ...made.keys, trusted: manager.trustedCheck(TRUSTED).script };
  const backup = await manager.planBackup(keys, 1);
  const run = await manager.runPlan(backup);
  assert.equal(run.allSent, true, run.error || "backup not sent");
  const create = await manager.planCreate(wait, 1);
  const made2 = await manager.runPlan(create);
  assert.equal(made2.allSent, true, made2.error || "vault not made");
  return { vault: create.made, keys };
}

await test("the backup coins: markers and the 35 data coins say what they were made of, and nothing else", () => {
  const vault = VaultID.of({ generation: 3, slot: 7, nonce: 99, wait: 86_400 });
  const amount = D.vaultMarkerAmount(vault, root, { network: "testnet" });
  assert.ok(amount >= D.VAULT_MARKER_BASE && amount < D.VAULT_MARKER_BASE + (1n << 24n));
  assert.equal(D.vaultOfMarker({ amount, root, generation: 3, slot: 7, network: "testnet" }).raw, vault.raw);
  assert.notEqual(D.vaultOfMarker({ amount, root, generation: 4, slot: 7, network: "testnet" })?.raw, vault.raw);
  assert.equal(D.vaultOfMarker({ amount: 100_000_000n, root, generation: 0, slot: 0, network: "testnet" }), null);
  const places = new Set();
  for (let slot = 0; slot < 32; slot += 1) for (const closed of [false, true]) places.add(D.vaultMarkerAddress({ root, generation: 0, slot, closed, network: "testnet" }));
  assert.equal(places.size, 64);
  const keys = { recovery: fill(1), safe: fill(2), trusted: scriptPublicKeyFromAddress(TRUSTED) };
  const amounts = D.encodeVaultData(keys, root, 0, "testnet");
  assert.equal(amounts.length, 35);
  assert.deepEqual(D.decodeVaultData(amounts, root, 0, "testnet"), keys);
  assert.equal(D.decodeVaultData(amounts, covenantRootFromSeed(fill(8, 64)), 0, "testnet"), null);
  assert.equal(D.decodeVaultData(amounts.map((value, i) => (i === 3 ? value + 1n : value)), root, 0, "testnet"), null);
  // a stranger's coin at a place, older than ours: still read (audit 2026-12-16 V1)
  const crowded = amounts.map((value, i) => ([0, 9, 34].includes(i) ? [D.VAULT_DATA_BASE + 5n, D.VAULT_DATA_BASE + 77n, value] : [value]));
  assert.deepEqual(D.readVaultData(crowded, root, 0, "testnet").keys, keys);
  assert.equal(D.readVaultData(amounts.slice(1).map((value) => [value]), root, 0, "testnet").kind, "incomplete");
  assert.ok(D.VAULT_BACKUP_MOST_SOMPI > 10n * KAS && D.VAULT_BACKUP_MOST_SOMPI < 15n * KAS);
  assert.equal(D.isWorthMoving([{ amountSompi: 5_000_000n }]), false);
  assert.equal(D.splitVaultCoins(Array.from({ length: 17 }, () => ({ amountSompi: KAS }))).length, 3);
});

await test("setup: the Trusted Address is never one of this account's, the backup goes out whole, then a vault with its marker", async () => {
  const world = makeWorld(), { manager } = makeManager(world, { inheritance: new Set([INHERIT]) });
  assert.equal(manager.trustedCheck(CHATTING).problem, T.FAILURES.ownTrusted);
  assert.equal(manager.trustedCheck(INHERIT).problem, T.FAILURES.ownTrusted);
  assert.equal(manager.trustedCheck("kaspa:nope").problem, T.FAILURES.invalidAddress);
  assert.equal(manager.trustedCheck(TRUSTED).problem, null);
  assert.equal(manager.hasSetup(), false);
  world.add(PAYER, 50n * KAS);
  const made = manager.makeRecovery();
  assert.equal(made.words.length, 12);
  const keys = { ...made.keys, trusted: manager.trustedCheck(TRUSTED).script };
  const plan = await manager.planBackup(keys, 1);
  assert.equal(plan.headline, "Back Up Your Vault");
  assert.equal(plan.isChained, true);
  assert.deepEqual(plan.groups, ["Payment for the backup", "Backup coins"]);
  assert.equal(plan.steps.length, 36, "one payment and 35 coins");
  assert.equal(plan.steps.filter((entry) => entry.group === 1).length, 35);
  assert.equal(plan.from[0].address, PAYER.toLowerCase());
  assert.ok(plan.through, "through the temporary address");
  const states = [];
  const run = await manager.runPlan(plan, (state) => states.push(state.states.filter((entry) => entry.sent).length));
  assert.equal(run.allSent, true);
  assert.equal(manager.hasSetup(), true);
  assert.equal(manager.trustedAddress(), TRUSTED.toLowerCase());
  // the paying address paid once; the temporary address paid every coin
  assert.equal(world.txs.filter((tx) => tx.inputs.some((input) => input.previous_outpoint_address === PAYER.toLowerCase())).length, 1);
  const create = await manager.planCreate(86_400, 1);
  assert.equal(create.headline, "Create a Timed Vault");
  assert.equal(create.fromCanChange, true);
  assert.equal((await manager.runPlan(create)).allSent, true);
  assert.equal(manager.vaults().length, 1);
  assert.equal(manager.vaults()[0].wait, 86_400);
  const entries = await manager.backupEntries();
  assert.equal(entries.length, 2, "the vault's own coin and the setup's data coins");
  assert.equal(entries[1].coins.length, 35);
});

await test("a new device finds every vault from the words and the UTXO set alone", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  const { vault } = await setUp(world, manager);
  const again = makeManager(world).manager;
  assert.equal(again.hasSetup(), false);
  assert.equal(await again.restoreFromData(), true);
  assert.equal(again.hasSetup(), true);
  assert.deepEqual(again.vaults().map((entry) => entry.raw), [vault.raw]);
  assert.equal(again.trustedAddress(), TRUSTED.toLowerCase());
});

await test("backup before deposit: Receive waits for the backup on chain, and refuses with a piece of it missing", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  world.add(PAYER, 50n * KAS);
  const made = manager.makeRecovery();
  await manager.runPlan(await manager.planBackup({ ...made.keys, trusted: manager.trustedCheck(TRUSTED).script }, 1));
  // the marker paid, and not on chain yet
  const create = await manager.planCreate(3_600, 1);
  world.withhold = create.to.address;
  await manager.runPlan(create);
  world.withhold = null;
  const vault = create.made;
  assert.equal((await manager.depositAddress(vault)).kind, "backingUp");
  // ten minutes on and still not there: not restorable, nothing goes in
  world.tick(11 * 60_000);
  await manager.checkBackup();
  world.tick(2 * 60_000);
  assert.equal((await manager.depositAddress(vault)).kind, "notBackedUp");
  // Back Up Again sends the missing marker; then Receive gives the vault's first address
  const repair = await manager.planRepair();
  assert.equal(repair.headline, "Back Up Again");
  assert.equal((await manager.runPlan(repair)).allSent, true);
  world.tick(11 * 60_000);
  const deposit = await manager.depositAddress(vault);
  assert.equal(deposit.kind, "address");
  const rules = await manager.chainOf(vault);
  assert.equal(deposit.address, rules[0].address);
  assert.equal(manager.isVaultAddress(deposit.address), true);
});

await test("withdrawals: only one started on this device leaves by itself; one started elsewhere warns and waits for Send It", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  const { vault } = await setUp(world, manager, 600);
  world.tick(11 * 60_000);
  const deposit = await manager.depositAddress(vault);
  world.add(deposit.address, 20n * KAS);
  await manager.refresh();
  assert.equal(manager.balance(vault), 20n * KAS);
  // own vault and Inheritance Vault addresses are refused before anything is built
  await assert.rejects(manager.quote(vault, { amount: KAS, to: deposit.address }), { message: T.FAILURES.ownAddress });
  const quote = await manager.quote(vault, { amount: 2n * KAS, to: FRIEND });
  assert.equal(quote.amount, 2n * KAS);
  const hold = await manager.start(vault, { amount: 2n * KAS, to: FRIEND, expectedFee: quote.fee });
  assert.equal(T.holdWasStartedHere(hold), true);
  assert.equal(manager.waiting().length, 1);
  assert.equal(manager.onHold(), 1);
  assert.equal(manager.addressesLeft(vault), 11);
  // someone else with the words starts one from the vault's next address
  const rules = await manager.chainOf(vault);
  const from = rules[1], coins = [...world.coins.values()].filter((coin) => coin.address === from.address).map((coin) => ({ transactionId: coin.transactionId, index: coin.index, amountSompi: coin.amount }));
  assert.ok(coins.length, "the change went to the next address");
  world.apply(from.start({ amount: 3n * KAS, to: OTHER, coins, root }));
  world.notices.length = 0;
  await manager.refresh();
  const foreign = manager.waiting().find((entry) => entry.to === OTHER.toLowerCase());
  assert.ok(foreign, "found from the node, who it's for from the history");
  assert.equal(T.holdWasStartedHere(foreign), false);
  assert.ok(world.notices.some((notice) => notice.title === "A send was started" && notice.ring));
  // both waits over by the network's count
  world.tick(15 * 60_000);
  await manager.refresh();
  assert.equal(T.holdOutcome(manager.past().find((entry) => entry.txId === hold.txId) || {}), "sent", "the one started here went out by itself");
  assert.equal(manager.waiting().some((entry) => entry.txId === foreign.txId), true, "the other one waits");
  assert.equal(world.balance(FRIEND) > 0n, true);
  assert.equal(world.balance(OTHER), 0n);
  assert.equal(await manager.sendNow(manager.waiting().find((entry) => entry.txId === foreign.txId)), null);
  assert.ok(world.balance(OTHER) > 0n, "Send It sent it");
});

await test("Cancel and Put Back in Vault: the Recovery Phrase is checked against the vault; a cancel goes to the Safe Address", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  const { vault } = await setUp(world, manager, 3_600);
  world.tick(11 * 60_000);
  world.add((await manager.depositAddress(vault)).address, 10n * KAS);
  await manager.refresh();
  const hold = await manager.start(vault, { amount: 3n * KAS, to: FRIEND });
  await assert.rejects(manager.planCancel(hold, ["wrong", ...WORDS.slice(1)]), { message: T.FAILURES.notThisVault });
  const cancel = await manager.planCancel(hold, WORDS);
  assert.equal(cancel.headline, "Cancel the Send");
  assert.match(cancel.note, /goes to your Safe Address, not back into the vault/);
  assert.equal((await manager.runPlan(cancel)).allSent, true);
  assert.equal(T.holdOutcome(manager.past()[0]), "cancelled");
  const safe = await manager.safeHoldings();
  assert.equal(safe.length, 1);
  assert.ok(manager.onSafe() > 2n * KAS);
  const second = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  const back = await manager.planBack(second);
  assert.equal(back.headline, "Put Back in Vault");
  await manager.runPlan(back);
  assert.equal(T.holdOutcome(manager.past().find((entry) => entry.txId === second.txId)), "back");
});

/** A vault holding `kas`, its backup on chain. */
async function funded(wait, kas) {
  const world = makeWorld(), { manager, storage } = makeManager(world);
  const { vault } = await setUp(world, manager, wait);
  world.tick(11 * 60_000);
  world.add((await manager.depositAddress(vault)).address, BigInt(kas) * KAS);
  await manager.refresh();
  return { world, manager, storage, vault, rules: await manager.chainOf(vault) };
}

await test("Put Back in Vault goes straight to the address the vault is on now (owner, 2026-12-21)", async () => {
  const { world, manager, vault, rules } = await funded(3_600, 20);
  const first = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  // the vault moves on three more addresses while the first waits
  for (let i = 0; i < 3; i += 1) { await manager.start(vault, { amount: KAS, to: OTHER }); await manager.refresh(); }
  assert.equal(manager.addressesLeft(vault), 8, "on its fifth address");
  const plan = await manager.planBack(first);
  assert.equal(plan.to.address, rules[4].address);
  assert.notEqual(plan.to.address, rules[1].address);
  world.notices.length = 0;
  assert.equal((await manager.runPlan(plan)).allSent, true);
  await manager.refresh();
  assert.ok([...world.coins.values()].some((coin) => coin.address === rules[4].address && coin.transactionId === world.sent.at(-1).txId), "nothing walked it on from there");
  assert.equal(world.notices.some((notice) => /^Moved Within/.test(notice.title)), false);
  // the chain says the same, to a device that only has the history
  const settled = manager.past().find((entry) => entry.txId === first.txId);
  assert.equal(T.holdOutcome(settled), "back");
  assert.equal(settled.end, "back", "closed from the history: the fifth address is the vault's too");
});

await test("a stop that was refused never ends with K sending it on by itself: Send It does (K audit 2026-12-20 M10)", async () => {
  for (const planned of ["planBack", "planCancel"]) {
    const { world, manager, storage, vault } = await funded(600, 10);
    const hold = await manager.start(vault, { amount: 2n * KAS, to: OTHER });
    await manager.refresh();
    assert.equal(T.holdLetsThroughBySelf(manager.waiting()[0]), true);
    const plan = await manager[planned](hold, WORDS);
    world.failNext = new Error("rejected");
    assert.equal((await manager.runPlan(plan)).allSent, false);
    assert.equal(T.holdLetsThroughBySelf(manager.waiting()[0]), false);
    assert.equal(manager.nextLeavesAt(), null);
    // kept with the hold: another launch doesn't let it through either
    const key = [...storage.map.keys()].find((name) => name.startsWith("kachat-timed-vaults-v6:"));
    assert.ok(JSON.parse(storage.map.get(key)).holds[0].stopTriedAt > 0);
    world.tick(20 * 60_000);
    await manager.refresh();
    await manager.refresh();
    assert.equal(world.balance(OTHER), 0n, "it stayed");
    const waiting = manager.waiting()[0];
    assert.match(S.timedVaultsPageHtml(manager), /Send It/);
    assert.match(S.timedVaultsPageHtml(manager), /Its wait is over, so it can leave at any moment\./);
    assert.equal(await manager.sendNow(waiting), null);
    assert.ok(world.balance(OTHER) > KAS);
  }
});

await test("a stranger's Kaspa at an address withdrawals waited on is no withdrawal, and rings nothing (K audit 2026-12-20)", async () => {
  const { world, manager, rules } = await funded(600, 10);
  world.notices.length = 0;
  world.add(rules[0].holdAddress, KAS);
  await manager.refresh();
  await manager.refresh();
  assert.equal(manager.waiting().length, 0);
  assert.equal(manager.onHold(), 0);
  assert.equal(world.notices.length, 0);
});

await test("a refused withdrawal leaves the vault where it was (K audit 2026-12-20)", async () => {
  const { world, manager, vault, rules } = await funded(600, 10);
  world.failNext = new Error("rejected");
  await assert.rejects(manager.start(vault, { amount: KAS, to: FRIEND }), /rejected/);
  assert.equal(manager.addressesLeft(vault), 12);
  assert.equal(manager.waiting().length, 0);
  assert.equal(manager.balance(vault), 10n * KAS);
  const again = await manager.start(vault, { amount: KAS, to: FRIEND });
  assert.equal(again.index, 0);
  assert.equal(again.address, rules[0].holdAddress);
});

await test("a build before the contracts of 2026-12-31: its vaults go, and no send in K goes to one of their addresses", async () => {
  const world = makeWorld(), storage = memoryStorage(), lower = CHATTING.toLowerCase();
  const oldVault = addressFor(0x51).toLowerCase(), oldGone = addressFor(0x52).toLowerCase(), oldFresh = addressFor(0x53).toLowerCase();
  storage.map.set(`kachat-timed-vaults-v4:${lower}`, JSON.stringify({ vaults: [VaultID.of({ generation: 0, slot: 0, nonce: 1, wait: 600 }).raw], rules: [oldVault], gone: [oldGone], holds: [], current: {} }));
  storage.map.set(`kachat-vault-setups-v4:${lower}`, JSON.stringify({ setups: { 0: "ab".repeat(99) }, generation: 2, payer: 1, takeOut: oldFresh }));
  const { manager } = makeManager(world, { storage });
  assert.equal(manager.vaults().length, 0);
  assert.equal(manager.hasSetup(), false);
  assert.equal(manager.generation(), 0);
  for (const address of [oldVault, oldGone]) assert.equal(manager.refusal(address), T.FAILURES.deletedVault);
  assert.equal(manager.refusal(FRIEND), null);
  assert.deepEqual([...storage.map.keys()].sort(), [`kachat-timed-vaults-v6:${lower}`, `kachat-vault-setups-v6:${lower}`]);
  // and still so on the next launch, and with a new vault made since
  assert.equal(makeManager(world, { storage }).manager.refusal(oldVault), T.FAILURES.deletedVault);
  const { vault } = await setUp(world, manager, 600);
  assert.equal(manager.vaults()[0].raw, vault.raw);
  assert.equal(manager.refusal(oldVault), T.FAILURES.deletedVault);
  // 5.6's (2026-12-21) too, and both at once
  const both = memoryStorage(), v5 = addressFor(0x54).toLowerCase();
  both.map.set(`kachat-timed-vaults-v4:${lower}`, JSON.stringify({ rules: [oldVault] }));
  both.map.set(`kachat-timed-vaults-v5:${lower}`, JSON.stringify({ rules: [v5], holds: [] }));
  both.map.set(`kachat-vault-setups-v5:${lower}`, JSON.stringify({ setups: {}, returns: oldFresh }));
  const later = makeManager(world, { storage: both }).manager;
  for (const address of [oldVault, v5]) assert.equal(later.refusal(address), T.FAILURES.deletedVault);
  assert.deepEqual([...both.map.keys()].sort(), [`kachat-timed-vaults-v6:${lower}`, `kachat-vault-setups-v6:${lower}`]);
});

const MOVING = "Kaspa Is Moving in Your Timed Vault";
const coinsAt = (world, address) => [...world.coins.values()].filter((coin) => coin.address === address).map((coin) => ({ transactionId: coin.transactionId, index: coin.index, amountSompi: coin.amount }));
await test("what this device does with a vault is never an alarm; what it didn't do rings once (owner, 2026-12-31)", async () => {
  const { world, manager, storage, vault, rules } = await funded(600, 20);
  world.notices.length = 0;
  // everything done here: a withdrawal, a sweep, a move from the Safe Address
  const hold = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  await manager.refresh();
  await manager.runPlan(await manager.planBack(hold));
  world.tick(5 * 60_000);
  await manager.refresh();
  assert.equal(world.notices.some((notice) => notice.title === MOVING), false);
  // the account's words on another device send it all to the Trusted Address
  const at = rules.find((rule) => coinsAt(world, rule.address).length), stolen = coinsAt(world, at.address);
  world.apply(at.escape(stolen, root));
  world.tick(20_000);
  await manager.refresh();
  const told = world.notices.filter((notice) => notice.title === MOVING);
  assert.equal(told.length, 1);
  assert.equal(told[0].ring, true);
  assert.equal(told[0].body, "It wasn't done on this device. Not you? Use Sweep to Safe Address with your Recovery Phrase, in Wallet > Covenants.");
  // once, however often it's looked at, and on the next launch
  world.tick(20 * 60_000);
  await manager.refresh();
  const again = makeManager(world, { storage }).manager;
  await again.refresh();
  assert.equal(world.notices.filter((notice) => notice.title === MOVING).length, 1);
});

await test("Kaspa gone from a vault with no history to say where to: said after three minutes", async () => {
  const world = makeWorld(), made = makeManager(world), { manager, deps } = made;
  const { vault } = await setUp(world, manager, 600);
  world.tick(11 * 60_000);
  world.add((await manager.depositAddress(vault)).address, 9n * KAS);
  await manager.refresh();
  world.notices.length = 0;
  const rules = await manager.chainOf(vault);
  deps.history = async () => ({ complete: false, transactions: [] });
  deps.lastActivity = async () => null;
  world.apply(rules[0].escape(coinsAt(world, rules[0].address), root));
  await manager.refresh();
  world.tick(60_000);
  await manager.refresh();
  assert.equal(world.notices.some((notice) => notice.title === MOVING), false, "not yet");
  world.tick(3 * 60_000);
  await manager.refresh();
  assert.equal(world.notices.filter((notice) => notice.title === MOVING).length, 1);
  world.tick(60 * 60_000);
  await manager.refresh();
  assert.equal(world.notices.filter((notice) => notice.title === MOVING).length, 1);
});

await test("refusal(): a vault's own addresses and any Inheritance Vault's; a deleted vault's for every send", async () => {
  const world = makeWorld(), { manager } = makeManager(world, { inheritance: new Set([INHERIT.toLowerCase()]) });
  const { vault } = await setUp(world, manager);
  const rules = await manager.chainOf(vault);
  assert.equal(manager.refusal(rules[0].address, { vault }), T.FAILURES.ownAddress);
  assert.equal(manager.refusal(rules[5].holdAddress, { vault }), T.FAILURES.ownAddress);
  assert.equal(manager.refusal(INHERIT, { vault }), T.FAILURES.inheritance);
  assert.equal(manager.refusal(FRIEND, { vault }), null);
  assert.equal(manager.refusal(rules[0].address), null, "anyone else may pay a vault");
  const plan = await manager.planDelete(vault);
  assert.equal(plan.headline, "Delete for Good");
  assert.deepEqual(plan.groups, ["This vault's backup coin back to you", "Your vault backup back to you"]);
  assert.equal((await manager.runPlan(plan)).allSent, true);
  assert.equal(manager.vaults().length, 0);
  assert.equal(manager.refusal(rules[0].address), T.FAILURES.deletedVault);
  assert.equal(manager.refusal(rules[0].address, { vault }), T.FAILURES.deletedVault);
  assert.equal(manager.isGone(rules[0].address), true);
});

await test("Delete and Reset only once nothing holds Kaspa or is on its way to a vault", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  const { vault } = await setUp(world, manager, 600);
  const second = await manager.runPlan(await manager.planCreate(3_600, 1));
  assert.equal(second.allSent, true);
  const other = manager.vaults().find((entry) => entry.raw !== vault.raw);
  world.tick(11 * 60_000);
  world.add((await manager.depositAddress(vault)).address, 10n * KAS);
  await manager.refresh();
  await assert.rejects(manager.planDelete(vault), { message: T.FAILURES.holdsKaspa });
  await assert.rejects(manager.planReset(), { message: T.FAILURES.notEmpty });
  // a withdrawal on its way to the other vault: that one isn't deleted under it
  const otherAddress = (await manager.depositAddress(other)).address;
  await manager.start(vault, { amount: null, to: otherAddress });
  await assert.rejects(manager.planDelete(other), { message: T.FAILURES.expected });
  const places = await manager.resetPlaces();
  assert.equal(places.at(-1).kind, "safe");
  assert.equal(places.some((place) => !place.isClear), true);
});

await test("Reset: everything back, and the next setup is another", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  await setUp(world, manager);
  const before = world.balance(FRESH[0]);
  const plan = await manager.planReset();
  assert.equal(plan.headline, "Reset Timed Vaults");
  assert.equal(plan.steps.length, 36, "the marker and the 35 data coins");
  assert.match(plan.paidBy, /comes back to you/);
  const run = await manager.runPlan(plan);
  assert.equal(run.allSent, true);
  assert.equal(run.outcome, "Deleted. Your Recovery Phrase and Trusted Address were reset too: a new vault starts with new ones.");
  assert.equal(manager.hasSetup(), false);
  assert.equal(manager.generation(), 1);
  assert.equal(manager.vaults().length, 0);
  assert.ok(world.balance(plan.to.address) > before + 9n * KAS);
});

await test("the end of a vault's addresses: the last must send everything, and a used-up vault takes nothing in", async () => {
  const world = makeWorld(), { manager, storage } = makeManager(world);
  const { vault } = await setUp(world, manager, 600);
  world.tick(11 * 60_000);
  const rules = await manager.chainOf(vault);
  // the vault is at its last address
  const key = [...storage.map.keys()].find((name) => name.startsWith("kachat-timed-vaults-v6:"));
  const saved = JSON.parse(storage.map.get(key));
  saved.current = { [vault.raw]: 11 };
  storage.map.set(key, JSON.stringify(saved));
  manager.reload(key);
  world.add(rules[11].address, 5n * KAS);
  await manager.refresh();
  assert.equal(manager.addressesLeft(vault), 1);
  await assert.rejects(manager.quote(vault, { amount: KAS, to: FRIEND }), /last address: send everything/);
  const all = await manager.quote(vault, { amount: null, to: FRIEND });
  assert.ok(all.amount > 4n * KAS);
  await manager.start(vault, { amount: all.amount, to: FRIEND, expectedFee: all.fee });
  assert.equal(manager.addressesLeft(vault), 0);
  assert.equal((await manager.depositAddress(vault)).kind, "usedUp");
  // the screens' warnings, from 10 left
  assert.match(S.chainEndNoteHtml(10, false), /10 addresses left: each send uses one\. Make a new Timed Vault soon\./);
  assert.match(S.chainEndNoteHtml(1, true), /Last address left: the next send must send everything\./);
  assert.match(S.chainEndNoteHtml(0, true), /This vault is used up, and its last address&#39;s key is on chain\./);
  assert.match(S.chainEndNoteHtml(0, false), /This vault is used up\. Make a new Timed Vault for more Kaspa\./);
});

await test("Speed Up, Sweep, Move from Safe Address, I Lost My Recovery Phrase, History and Vault Addresses", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  const { vault } = await setUp(world, manager, 86_400);
  world.tick(11 * 60_000);
  world.add((await manager.depositAddress(vault)).address, 30n * KAS);
  await manager.refresh();
  const hold = await manager.start(vault, { amount: 4n * KAS, to: FRIEND });
  const hurry = await manager.planHurry(hold, WORDS);
  assert.equal(hurry.headline, "Speed Up");
  assert.equal((await manager.runPlan(hurry)).allSent, true);
  assert.equal(world.balance(FRIEND) > 3n * KAS, true, "sent at once, no wait");
  const second = await manager.start(vault, { amount: 2n * KAS, to: FRIEND });
  const sweep = await manager.planSweep(vault, WORDS);
  assert.equal(sweep.headline, "Sweep to Safe Address");
  assert.deepEqual(sweep.groups, ["Cancel the withdrawal", "Everything in the vault"]);
  assert.equal(sweep.steps.length, 2);
  assert.equal((await manager.runPlan(sweep)).allSent, true);
  await manager.refresh();
  assert.equal(manager.balance(vault), 0n);
  assert.equal(T.holdOutcome(manager.past().find((entry) => entry.txId === second.txId)), "cancelled");
  assert.equal((await manager.safeHoldings()).length, 2, "a new Safe Address for every cancel or sweep");
  const move = await manager.planMoveFromSafe(OTHER, WORDS);
  assert.equal(move.headline, "Move from Safe Address");
  await assert.rejects(manager.planMoveFromSafe(OTHER, ["wrong", ...WORDS.slice(1)]), { message: T.FAILURES.notThisVault });
  assert.equal((await manager.runPlan(move)).allSent, true);
  assert.ok(world.balance(OTHER) > 20n * KAS);
  // more in, then the Recovery Phrase lost: everything to the Trusted Address, with no wait
  world.add((await manager.depositAddress(vault)).address, 6n * KAS);
  await manager.refresh();
  await manager.start(vault, { amount: KAS, to: FRIEND });
  const escape = await manager.planEscape(null);
  assert.equal(escape.headline, "Send Everything to Trusted Address");
  assert.equal((await manager.runPlan(escape)).allSent, true);
  assert.ok(world.balance(TRUSTED) > 5n * KAS);
  assert.equal(T.holdOutcome(manager.past()[0]), "escaped");
  const { moves, complete } = await manager.history(vault);
  assert.equal(complete, true);
  const kinds = new Set(moves.map((entry) => entry.kind));
  for (const kind of ["received", "started", "sent", "cancelled", "swept", "escaped"]) assert.ok(kinds.has(kind), kind);
  const lines = await manager.addressLines(vault);
  assert.equal(lines.length, 12);
  assert.deepEqual(new Set(lines.map((line) => line.state)), new Set(["used", "current", "unused"]));
  const found = await manager.addressBalances(vault);
  assert.equal(found.at.size, 0);
  // a new device: Scan for Past Vaults finds it
  const again = makeManager(world).manager;
  assert.equal(await again.scanForPast(), "found");
  assert.equal(again.vaults().length, 1);
});

await test("the screens say K's words", async () => {
  const world = makeWorld(), { manager } = makeManager(world);
  const empty = S.timedVaultsPageHtml(manager);
  const has = (html, words) => assert.ok(html.includes(words.replace(/&/g, "&amp;").replace(/'/g, "&#39;")), words);
  for (const words of ["A Timed Vault for Your Kaspa", "Every withdrawal waits first, from 10 minutes to 30 days.", "Your 12-word Recovery Phrase can stop one, or send it right away. Keep it apart from your account's words.", "If you lose your Recovery Phrase, everything can go to your Trusted Address.", "Vault Actions"]) has(empty, words);
  assert.match(S.timedVaultsCovenantRowHtml(manager), /Timed Vaults/);
  const { vault } = await setUp(world, manager, 86_400);
  world.tick(11 * 60_000);
  world.add((await manager.depositAddress(vault)).address, 7n * KAS);
  await manager.refresh();
  await manager.start(vault, { amount: KAS, to: FRIEND });
  const page = S.timedVaultsPageHtml(manager);
  for (const words of ["1 Day Wait", "On Hold", "Send", "Receive", "Take Out", "Sweep", "Tap to View History", "Speed Up", "Cancel", "Quantum Protected"]) has(page, words);
  assert.match(S.timedVaultsCovenantRowHtml(manager), /data-red-dot/);
  assert.match(S.holdBannerHtml(manager), /Kaspa Is on Hold to Send/);
  assert.match(S.holdBannerHtml(manager), /waiting to leave your Timed Vault\. Tap to see it or cancel it\./);
  const plan = await manager.planCreate(3_600, 1);
  const review = S.reviewHtml(plan, null);
  for (const words of ["Create a Timed Vault", "Network Fee", "Total", "Transactions", "This vault's backup coin", "This small coin stays on chain so your account's words can always find this vault. It comes back when you delete the vault."]) has(review, words);
  assert.equal(T.vaultWaitTitle(600), "10 Minute Wait");
  assert.equal(T.vaultWaitTitle(86_400 + 7_200), "1 Day, 2 Hours Wait");
  assert.equal(T.vaultWaitTitle(604_800), "1 Week Wait");
  assert.equal(S.waitDetail(600), "Catch a wrong address or amount.");
  assert.equal(S.waitProblem(300, []), "A wait is at least 10 minutes.");
  assert.equal(S.waitProblem(31 * 86_400, []), "A wait is at most 30 days.");
  assert.equal(S.waitProblem(86_400, [new VaultID(vault.raw)]), "You already have a vault with this wait.");
});

console.log(`${passed} passed`);
