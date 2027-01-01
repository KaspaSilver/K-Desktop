// Inheritance Vaults' manager and screens (ui/inheritance-vaults.js, ui/inheritance-screens.js; K 5.6 InheritanceManager.swift,
// InheritanceViews.swift). A fake node keeps a UTXO set in memory and "lands" every transaction at once: a vault is made with
// its whole backup, found again from the words alone, checked in, ended early and deleted; whoever it's left to finds it from
// the Trusted Address and claims it. Nothing goes to any network.
import assert from "node:assert/strict";

// testnet, as the 5.6 beta runs (engine/network.js reads it once, on import)
const memory = new Map([["kachat-network-v1", "testnet"]]);
globalThis.localStorage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, String(value)), removeItem: (key) => memory.delete(key) };

const { createInheritanceVaults, INHERITANCE_FAILURES, INHERITANCE_TEXT, inheritanceText, inheritanceHasSavedVaults, removeInheritanceData } = await import("../ui/inheritance-vaults.js");
const screens = await import("../ui/inheritance-screens.js");
const { InheritanceID, inheritanceMostSompi } = await import("../engine/inheritance-vault.js");
const { covenantRootFromSeed } = await import("../engine/contract-spend.js");
const { addressFromScriptPublicKey } = await import("../engine/kachat-names/registry-state.js");
const { scriptPublicKeyFromAddress } = await import("../engine/payment-signatures.js");
const { hex } = await import("../engine/kachat-names/codec.js");
const { schnorr } = await import("@noble/curves/secp256k1.js");

let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const KAS = 100_000_000n, DAY = 86_400_000;
const fill = (n, length = 32) => new Uint8Array(length).fill(n);
const keyAddress = (n) => addressFromScriptPublicKey(Uint8Array.of(0x20, ...schnorr.getPublicKey(fill(n)), 0xac));
const rejects = async (promise, text) => { await assert.rejects(promise, (error) => { assert.equal(error.message, text); return true; }); };

// MARK: - A fake node: a UTXO set in memory, and every transaction in a block at once

let clock = Date.UTC(2026, 11, 18, 12, 0, 0);
const chain = new Map(); // "tx:index" -> { address, coin }
let txCount = 0, submitted = [];
const score = () => 5_000_000n + BigInt(Math.floor((clock - Date.UTC(2026, 11, 1)) / 100));
function put(address, amount, txId = `${(++txCount).toString(16).padStart(8, "0")}${"ab".repeat(28)}`, index = 0) {
  chain.set(`${txId}:${index}`, { address: address.toLowerCase(), coin: { outpoint: { transactionId: txId, index }, amount: BigInt(amount), scriptPublicKey: hex(scriptPublicKeyFromAddress(address)), blockDaaScore: score(), isCoinbase: false, covenantId: null } });
  return txId;
}
const heldAt = (address) => [...chain.values()].filter((entry) => entry.address === address.toLowerCase()).reduce((sum, entry) => sum + entry.coin.amount, 0n);
const engine = {
  kaspa: null,
  async getUtxosWithCovenants(addresses) { const asked = new Set(addresses.map((a) => a.toLowerCase())); return [...chain.values()].filter((entry) => asked.has(entry.address)).map((entry) => ({ ...entry.coin })); },
  async currentDagPoint() { return { virtualDaaScore: score(), pastMedianTime: BigInt(clock - 120_000) }; },
  async currentVirtualDaaScore() { return score(); },
  async getFeeEstimate() { throw new Error("no estimate"); },
  async getMempoolEntry() { return null; },
};
/** What a node does with it: its coins spent, its outputs new coins. */
async function submit(built, label) {
  for (const coin of built.coins) assert.ok(chain.has(`${coin.transactionId}:${coin.index}`), `${label}: spends a coin that isn't there`);
  for (const coin of built.coins) chain.delete(`${coin.transactionId}:${coin.index}`);
  built.model.outputs.forEach((output, index) => put(addressFromScriptPublicKey(output.script), output.amount, built.txId, index));
  submitted.push({ label, txId: built.txId, lockTime: built.model.lockTime });
  return built.txId;
}

// MARK: - The accounts

const owner = { account: keyAddress(1), root: covenantRootFromSeed(fill(201)), payer: keyAddress(2), reset: keyAddress(3) };
const heir = { account: keyAddress(4), root: covenantRootFromSeed(fill(202)) };
let fresh = 10, expected = false, notices = [];
function managerFor(who, { storage = { map: new Map(), getItem(k) { return this.map.get(k) ?? null; }, setItem(k, v) { this.map.set(k, v); }, removeItem(k) { this.map.delete(k); } } } = {}) {
  const manager = createInheritanceVaults({
    engine, network: "testnet", account: () => who.account, root: () => who.root,
    freshQuantumAddress: async () => ({ address: keyAddress(fresh++), index: 1_000 + fresh }),
    payers: async () => [{ index: 1, address: who.payer, balanceSompi: heldAt(who.payer || who.account), label: "Savings" }],
    payFrom: async ({ to, amountSompi, address }) => {
      assert.equal(address, who.payer);
      const from = [...chain.entries()].find(([, entry]) => entry.address === address.toLowerCase());
      chain.delete(from[0]);
      const txId = put(to, amountSompi);
      put(address, from[1].coin.amount - amountSompi - 3_000n, txId, 1);
      return txId;
    },
    notify: (notice) => notices.push(notice), log: () => {},
    isExpected: async () => expected, submit,
  }, { storage, now: () => clock, sleep: (ms) => (ms >= 60_000 ? new Promise(() => {}) : Promise.resolve()) });
  return { manager, storage };
}

put(owner.payer, 100n * KAS);
const { manager, storage } = managerFor(owner);
let vault;

// MARK: - Making one

await test("nothing saved: an empty list, and the most a first vault's backup can cost", async () => {
  assert.equal(manager.vaults().length, 0);
  assert.equal(manager.hasSetup(), false);
  assert.equal(manager.totalSompi(), 0n);
  assert.equal(manager.mostSompi(true), inheritanceMostSompi(true));
  assert.ok(inheritanceMostSompi(true) > inheritanceMostSompi(false));
});

await test("Trusted and Reset Address checks say K's words", () => {
  assert.equal(manager.trustedCheck("kaspatest:nope").problem, INHERITANCE_FAILURES.notAnAddress);
  assert.equal(manager.trustedCheck(owner.account).problem, "That's one of this account's addresses. Pick one this account's words can't reach, like your KasSigner's.");
  assert.equal(manager.trustedCheck(heir.account).problem, null);
  assert.equal(manager.resetCheck(heir.account, heir.account).problem, INHERITANCE_FAILURES.sameAddress);
  assert.equal(manager.resetCheck(owner.account).isOwn, true);
  assert.equal(manager.resetCheck(owner.reset).problem, null);
});

await test("create: the whole backup goes out, paid through a temporary address, and the vault is on the list", async () => {
  const trusted = scriptPublicKeyFromAddress(heir.account), reset = scriptPublicKeyFromAddress(owner.reset);
  await rejects(manager.planCreate({ trusted, reset: trusted, months: 12, payerIndex: 1 }), INHERITANCE_FAILURES.sameAddress);
  const plan = await manager.planCreate({ trusted, reset, months: 12, payerIndex: 1 });
  assert.equal(plan.headline, "Create an Inheritance Vault");
  assert.deepEqual(plan.groups, ["Payment for the backup", "Backup coins"]);
  assert.equal(plan.isChained, true);
  assert.ok(plan.through?.startsWith("kaspatest:"));
  assert.equal(plan.from[0].address, owner.payer);
  // 12 Reset Address coins, the marker, 12 Trusted Address coins and two halves of what tells it: 27, and the payment
  assert.equal(plan.steps.length, 28);
  assert.equal(plan.steps[0].group, 0);
  assert.ok(plan.sompi > 7n * KAS && plan.sompi < inheritanceMostSompi(true));
  const states = [];
  const run = await manager.runPlan(plan, (state) => states.push(state.states.filter((s) => s?.sent).length));
  assert.equal(run.succeeded, true, run.error);
  assert.equal(run.allSent, true);
  vault = plan.madeInheritance;
  assert.equal(manager.vaults().length, 1);
  assert.equal(manager.vaults()[0].raw, vault.raw);
  assert.equal(manager.hasSetup(), true);
  assert.equal(manager.resetAddress(), owner.reset);
  assert.equal(manager.trustedAddress(vault), heir.account);
  assert.equal(inheritanceText.title(vault), "1 Year");
  assert.ok(inheritanceHasSavedVaults(storage, owner.account));
  // nothing left over on the temporary address that the next look wouldn't give back
  assert.ok(heldAt(owner.payer) < 100n * KAS - plan.sompi);
});

await test("the words alone find it again, on a computer that knew nothing", async () => {
  const { manager: other } = managerFor(owner);
  assert.equal(await other.restore(), true);
  assert.deepEqual(other.vaults().map((id) => id.raw), [vault.raw]);
  assert.equal(other.trustedAddress(vault), heir.account);
  assert.equal(other.resetAddress(), owner.reset);
});

// MARK: - Kaspa in, and checking in

let firstAddress, firstDay;
await test("Receive: the whole limit from today, and the address is the vault's own", async () => {
  const deposit = await manager.depositAddress(vault);
  firstAddress = deposit.address; firstDay = deposit.day;
  assert.equal(deposit.day, vault.clock.now(clock) + vault.limitDays);
  assert.ok(manager.isVaultAddress(deposit.address));
  assert.equal(manager.depositNote(deposit.address), INHERITANCE_TEXT.depositNote(inheritanceText.day(deposit.day, vault.clock)));
  put(deposit.address, 50n * KAS);
  await manager.refresh();
  assert.equal(manager.balance(vault), 50n * KAS);
  assert.equal(manager.totalSompi(), 50n * KAS);
  assert.equal(manager.endDay(vault), deposit.day);
  assert.equal(manager.standing(vault).ended, 0n);
  assert.ok(manager.addresses().includes(deposit.address));
});

await test("check-in timing: nothing to check in on the day it was filled, then a check-in moves its end", async () => {
  assert.equal(manager.canCheckIn(vault), false);
  await rejects(manager.planCheckIn(vault), inheritanceText.nextCheckIn(vault.clock, clock));
  clock += 10 * DAY;
  assert.equal(manager.canCheckIn(vault), true);
  const plan = await manager.planCheckIn(vault);
  const until = vault.clock.now(clock - 120_000) + vault.limitDays;
  assert.equal(plan.headline, "Check In");
  assert.equal(plan.note, `It will end on ${inheritanceText.day(until, vault.clock)} instead. Your Kaspa stays in this vault. Only the network fee leaves it.`);
  assert.equal(plan.to.detail, "The same vault's address for the new end date.");
  const run = await manager.runPlan(plan);
  assert.equal(run.allSent, true, run.error);
  assert.equal(run.outcome, `You're checked in. It ends on ${inheritanceText.day(until, vault.clock)} now.`);
  // the network's day is in its lock time: none that hasn't come
  assert.equal(submitted.at(-1).lockTime, BigInt(until - vault.limitDays) * BigInt(vault.clock.millis));
  await manager.refresh({ all: true });
  assert.equal(manager.endDay(vault), until);
  assert.ok(manager.balance(vault) > 49n * KAS && manager.balance(vault) < 50n * KAS);
  assert.equal(heldAt(firstAddress), 0n);
  assert.equal(manager.moves(vault)[0].kind, "checkedIn");
});

await test("reminders: three months (a limit of six or more), a month, a week and a day before, and the day it ends", () => {
  const list = manager.reminders();
  assert.deepEqual(list.map((r) => r.id.split("-").at(-1)).sort(), ["0", "1", "30", "7", "90"]);
  assert.ok(list.some((r) => r.title === INHERITANCE_TEXT.remindTitle));
  assert.ok(list.some((r) => r.title === INHERITANCE_TEXT.endedTitle));
});

// MARK: - Send guards

await test("refusal: an address whose date has passed, and an address that isn't a vault's", async () => {
  assert.equal(manager.refusal(heir.account), null);
  assert.equal(manager.refusal(firstAddress), null);
  clock = Date.UTC(2026, 11, 18) + (firstDay - Math.floor(Date.UTC(2026, 11, 18) / DAY)) * DAY + DAY;
  assert.equal(manager.hasEnded(firstAddress), true);
  assert.equal(manager.refusal(firstAddress), "This vault address has ended, so Kaspa sent here could be claimed right away. Open the vault and tap Receive for its address now.");
  assert.equal(manager.refusal(` ${firstAddress.toUpperCase()} `), INHERITANCE_FAILURES.ended);
  clock -= 30 * DAY;
});

// MARK: - Whoever it's left to

await test("whoever it's left to finds it from the Trusted Address alone", async () => {
  const { manager: theirs } = managerFor(heir);
  await theirs.refreshLeft({ look: true });
  const left = theirs.left();
  assert.equal(left.length, 1);
  // its limit, day and number: its place among its owner's only they know
  assert.equal(left[0].raw, vault.low);
  assert.equal(theirs.leftVault(left[0]).months, vault.months);
  assert.equal(theirs.leftContract(left[0]).trustedAddress, heir.account);
  const card = (screens.initInheritanceScreens({ manager: theirs, account: () => heir.account }), screens.inheritanceLeftCardHtml(left[0], clock));
  assert.ok(card.includes("It can be claimed once it ends, unless its owner checks in again."));
  await rejects(theirs.planClaim({ left: left[0] }), INHERITANCE_FAILURES.notOver);
  await rejects(theirs.lookUp(owner.reset), INHERITANCE_FAILURES.nothingLeft);
  await rejects(theirs.lookUp("kaspa:qq"), INHERITANCE_FAILURES.notAnAddress);
});

// MARK: - Delete and reset guards

await test("no vault deleted or reset while it holds Kaspa", async () => {
  await rejects(manager.planDelete(vault), INHERITANCE_FAILURES.holdsKaspa);
  await rejects(manager.planReset(), INHERITANCE_FAILURES.holdsKaspa);
});

await test("End Early: everything to the Reset Address", async () => {
  const before = heldAt(owner.reset);
  const plan = await manager.planEnd(vault);
  assert.equal(plan.headline, "End Early");
  assert.equal(plan.note, "Everything in this vault goes to your Reset Address now.");
  assert.equal(plan.to.address, owner.reset);
  const run = await manager.runPlan(plan);
  assert.equal(run.allSent, true, run.error);
  assert.ok(heldAt(owner.reset) - before > 49n * KAS);
  await manager.refresh({ all: true });
  assert.equal(manager.balance(vault), 0n);
});

await test("no vault deleted or reset while a withdrawal is on its way", async () => {
  expected = true;
  await rejects(manager.planDelete(vault), "A withdrawal from a Timed Vault is on its way to this vault. Wait until it arrives, or cancel it first.");
  await rejects(manager.planReset(), INHERITANCE_FAILURES.expected);
  expected = false;
});

await test("Delete for Good: the backup comes back to a fresh address, and its addresses are refused from then on", async () => {
  const plan = await manager.planDelete(vault);
  assert.equal(plan.headline, "Delete for Good");
  assert.equal(plan.note, "K can't find it again after this, so Kaspa sent to it later is lost. Its backup coin comes back to you.");
  assert.equal(plan.to.name, "Fresh Quantum-Resistant Address");
  assert.deepEqual(plan.groups, ["Your vault backup back to you"]);
  assert.ok(plan.steps.length >= 3);
  const home = plan.to.address;
  const run = await manager.runPlan(plan);
  assert.equal(run.allSent, true, run.error);
  assert.ok(heldAt(home) > 4n * KAS);
  assert.equal(manager.vaults().length, 0);
  assert.equal(manager.refusal(firstAddress), "This address belongs to a vault you deleted. Kaspa sent there can't be found again.");
  // once everything of it is back, nothing of it is left to delete
  await manager.run();
  await rejects(manager.planDelete(vault), INHERITANCE_FAILURES.returning);
});

await test("Reset gives the setup's own coins back, with no vault left", async () => {
  assert.equal(manager.hasSetup(), true);
  const plan = await manager.planReset();
  assert.equal(plan.headline, "Reset Inheritance Vaults");
  assert.ok(plan.note.startsWith("You Can't Recover These Vaults After This\n"));
  const run = await manager.runPlan(plan);
  assert.equal(run.allSent, true, run.error);
  assert.equal(manager.hasSetup(), false);
  removeInheritanceData(storage, owner.account);
  assert.equal(inheritanceHasSavedVaults(storage, owner.account), false);
});

await test("a five-minute test vault (testnet): made after a reset, then claimed by whoever it's left to once it ends", async () => {
  const trusted = scriptPublicKeyFromAddress(heir.account), reset = scriptPublicKeyFromAddress(keyAddress(5));
  const plan = await manager.planCreate({ trusted, reset, months: InheritanceID.testMinutes, payerIndex: 1 });
  const made = await manager.runPlan(plan);
  assert.equal(made.allSent, true, made.error);
  const test = plan.madeInheritance;
  assert.equal(inheritanceText.title(test), "5 Minutes");
  assert.equal(manager.resetAddress(), keyAddress(5));
  const deposit = await manager.depositAddress(test);
  put(deposit.address, 3n * KAS);
  const { manager: theirs } = managerFor(heir);
  await theirs.refreshLeft({ look: true });
  const left = theirs.left().find((item) => item.raw === test.low);
  assert.ok(left);
  await rejects(theirs.planClaim({ left }), INHERITANCE_FAILURES.notOver);
  clock += 12 * 60_000;
  await theirs.refreshLeft({ look: true });
  assert.ok(theirs.leftStanding(theirs.left().find((item) => item.raw === test.low)).ended > 2n * KAS);
  const claim = await theirs.planClaim({ left });
  assert.equal(claim.headline, "Claim");
  assert.equal(claim.note, "It can only go to the Trusted Address its owner chose.");
  assert.equal(claim.to.address, heir.account);
  const before = heldAt(heir.account), run = await theirs.runPlan(claim);
  assert.equal(run.allSent, true, run.error);
  assert.ok(heldAt(heir.account) - before > 29n * KAS / 10n);
  assert.equal(submitted.at(-1).lockTime, BigInt(deposit.day) * 60_000n);
  // its owner is told where it went once a history says so; here the card says it's empty
  await manager.refresh({ all: true });
  assert.equal(manager.balance(test), 0n);
});

// MARK: - Screens: K's words

await test("screens render K's key strings", async () => {
  const { manager: shown } = managerFor(owner);
  screens.initInheritanceScreens({ manager: shown, account: () => owner.account, worth: () => "", isTestnet: true });
  const intro = screens.inheritanceIntroHtml();
  for (const text of ["Leave Your Kaspa to Someone", "Pick a limit, from 1 month to 2 years. Until it ends, the Kaspa can&#39;t be spent.", "Check in any time to start the limit again.",
    "Changed your mind? End early sends it to your Reset Address.", "About 8 KAS is kept on chain for each vault as its backup"]) assert.ok(intro.includes(text), text);
  assert.ok(screens.inheritanceCovenantRowHtml().includes('data-covenant-row="inheritance"'));
  assert.ok(screens.inheritanceCovenantRowHtml().includes("Inheritance Vaults"));
  const main = screens.inheritanceMainHtml(clock);
  assert.ok(main.includes("Vault Actions") && main.includes("Leave Your Kaspa to Someone"));
  assert.deepEqual(screens.inheritanceVaultOptions().map((item) => item.title), ["Create an Inheritance Vault", "Scan for Past Vaults", "Look Up a Trusted Address"]);
  const state = { step: "payer", isFirst: true, payers: [{ index: 1, address: owner.payer, balanceSompi: 100n * KAS, label: "Savings" }], loaded: true, payer: 1, most: inheritanceMostSompi(true), trusted: "", reset: "", years: 1, months: 6, isTest: false };
  assert.ok(screens.inheritanceCreateHtml(state).includes("Back Up Your Vault"));
  assert.ok(screens.inheritanceCreateHtml(state).includes("in an address that is not your Chatting Address."));
  assert.ok(screens.inheritanceCreateHtml({ ...state, step: "trusted" }).includes("Who will inherit the Kaspa?"));
  assert.ok(screens.inheritanceCreateHtml({ ...state, step: "reset" }).includes("Choose a Reset Address"));
  const limit = screens.inheritanceCreateHtml({ ...state, step: "limit" });
  assert.ok(limit.includes("How long without a check-in?") && limit.includes("1 Year, 6 Months") && limit.includes("End after 5 minutes, for testing") && limit.includes("Every check-in starts it again."));
  assert.ok(screens.inheritanceCreateHtml({ ...state, step: "limit", years: 0, months: 0 }).includes("A limit is at least 1 month."));
  assert.ok(screens.inheritanceCreateHtml({ ...state, step: "limit", years: 2, months: 1 }).includes("A limit is at most 2 years."));
  assert.ok(screens.inheritanceLookUpHtml().includes("Look Up a Trusted Address"));
  const reset = screens.inheritanceResetHtml();
  assert.ok(reset.includes("You Can&#39;t Recover These Vaults After This") && reset.includes("Ready to Reset"));
  assert.ok(screens.inheritanceResetHtml({ understands: false }).includes("I understand that I can&#39;t recover these vaults."));
  const plan = { headline: "End Early", note: "Everything in this vault goes to your Reset Address now.", to: { name: "Reset Address", address: owner.reset, icon: "back" }, from: [], sompi: 5n * KAS, fee: 2_000n, groups: ["Everything in the vault"], steps: [{ group: 0 }], through: "kaspatest:qtemp", leavesYou: true, fromCanChange: false };
  const review = screens.inheritancePlanHtml(plan);
  for (const text of ["End Early", "Network Fee", "Total", "Transactions", "Everything in the vault", "A temporary address made from your account&#39;s words"]) assert.ok(review.includes(text), text);
  assert.ok(screens.inheritancePlanHtml({ ...plan, steps: [] }).includes("Nothing is sent: no transaction is needed."));
  const row = screens.inheritanceMoveRowHtml({ txId: "ab".repeat(32), vault: InheritanceID.make({ generation: 0, slot: 1, months: 12, madeDay: 20_805, nonce: 1 }).raw, kind: "claimed", sompi: KAS, at: clock }, true);
  assert.ok(row.includes("Claimed") && row.includes("To Trusted Address") && row.includes("1 Year"));
  assert.equal(INHERITANCE_TEXT.readyTitle, "An Inheritance Is Ready");
});

console.log(`\n${passed} passed`);
process.exit(0);
