// Invites (K 7e0a520b, fb6829bf; K INVITES.md, MESSAGING.md "Invites"): the three contracts' bytes and addresses, every
// transaction Desktop makes, what histories call them, the link, and the manager. Run: node tools/test-invites.mjs
// With a path, it also writes every transaction for Kaspa's own rules to judge, as K's InviteSelfTest does:
//   node tools/test-invites.mjs /tmp/invite.json && invite_check /tmp/invite.json   (K scripts/invite_check)
import assert from "node:assert/strict";
import fs from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  INVITES_MAINNET, INVITES_TESTNET, InviteLink, parseInviteLink, hasInviteLink, inviteMove,
  INVITE_AMOUNT, INVITE_LINK_AMOUNT, INVITE_GIVEN_SOMPI,
} from "../engine/invites.js";
import { KaspaGiftLink, parseGiftLink, giftLinkPreview } from "../engine/kaspa-gift.js";
import { publicKeyOf } from "../engine/contract-spend.js";
import { covenantKind, fundedCovenantKind, setOwnCovenants, ownCovenantKind } from "../engine/covenant-reader.js";
import { hex, nameFieldsFor } from "../engine/kachat-names/codec.js";
import { decodeManifest, templateScript } from "../engine/kachat-names/manifest.js";
import { Builder, makeEnv, planSignedBy, recommendedBudgetsFor } from "../engine/kachat-names/builder.js";
import { makeUtxo, makeUtxoEntry, makeOutpoint, txIdHex } from "../engine/kachat-names/transaction.js";
import { nameState } from "../engine/kachat-names/codec.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";

const tests = [];
const test = (name, run) => tests.push([name, run]);
const fill = (byte, length = 32) => new Uint8Array(length).fill(byte);
const keys = [1, 2, 3, 4].map((n) => fill(n));
const pubs = keys.map((key) => publicKeyOf(key));
const out = [];

test("the pots are K's, byte for byte", () => {
  assert.equal(hex(INVITES_MAINNET.potScript).slice(4, 68), "72b17b583f68ddc838dcb0b17919cd3553022a9f398a096f79ebe273928f2a3e");
  assert.equal(hex(INVITES_TESTNET.potScript).slice(4, 68), "15f0d01572b1b70ddc109ecd075d66b46cd21ed71c86f138d907a952964bad2b");
  assert.equal(INVITES_MAINNET.week, 6_048_000n);
  assert.equal(INVITES_TESTNET.week, 6_000n);
});

for (const [network, c, manifestFile] of [["mainnet", INVITES_MAINNET, "kachat-names-mainnet.json"], ["testnet-10", INVITES_TESTNET, "kachat-names-testnet-10.json"]]) {
  test(`${network}: invites out of the pot, saved, made, opened, back and merged`, () => {
    const daa = c.clockDaa + 200_000_000n;
    const now = c.clockMs + 20_000_000_000n;
    const [ownerKey, , linkKey] = keys;
    const [owner, keeper, linkPub, friendKey] = pubs;
    const friend = addressOf(friendKey);
    const manifest = decodeManifest(fs.readFileSync(new URL(`../engine/kachat-names/${manifestFile}`, import.meta.url), "utf8"));
    const builder = new Builder(manifest);
    const fields = nameFieldsFor("alice", owner, 0n, now, now + 4_000_000_000_000n);
    for (const [count, potSompi] of [[1, 60_000_000n], [3, 10_000_000_000n], [5, 10_000_000_000n]]) {
      const age = BigInt(count) * c.week + 50n;
      const name = makeUtxo(makeOutpoint(fill(0xa1), 0), makeUtxoEntry({ amount: manifest.params.bond, script: templateScript(manifest.name, nameState(fields)), blockDaaScore: daa - age, covenantId: manifest.registryCovenantId }));
      const pot = makeUtxo(makeOutpoint(fill(0xa2), 1), makeUtxoEntry({ amount: potSompi, script: c.potScript, blockDaaScore: 1_000n }));
      const env = makeEnv({ me: owner, blockDaa: daa, blockTimeMs: now, wallMs: now, feerate: count === 5 ? 5_000 : 100, budgets: { ...recommendedBudgetsFor(manifest.registryVersion) } });
      const plan = builder.invite({ env, name: { fields, value: manifest.params.bond, utxo: name }, pot, count, keeper, contracts: c });
      const tx = planSignedBy(plan, (sighash) => schnorr.sign(sighash, ownerKey));
      assert.equal(tx.lockTime, daa - age + BigInt(count) * c.week);
      assert.equal(tx.outputs[1].value, BigInt(count) * INVITE_AMOUNT);
      assert.ok(plan.networkFee <= 3_000_000n, "the pot pays no more than its cap");
      assert.equal(covenantKind({ signatureScripts: tx.inputs.map((input) => hex(input.signatureScript)) }), "inviteMade", "named");
      out.push({
        name: `${network}: ${count} out of the pot`, network, daa: Number(daa), time: Number(now), version: 1, lockTime: Number(tx.lockTime), id: txIdHex(tx), mass: Number(tx.storageMass), payload: hex(tx.payload),
        inputs: tx.inputs.map((input, i) => ({ txId: hex(input.outpoint.txid), index: input.outpoint.index, sequence: Number(input.sequence), budget: input.computeBudget, signatureScript: hex(input.signatureScript),
          amount: Number(plan.entries[i].amount), script: hex(plan.entries[i].script), coinDaa: Number(plan.entries[i].blockDaaScore), covenant: plan.entries[i].covenantId ? hex(plan.entries[i].covenantId) : "" })),
        outputs: tx.outputs.map((output) => ({ value: Number(output.value), script: hex(output.script), covenant: output.covenant ? hex(output.covenant.covenantId) : "", by: output.covenant?.authorizingInput ?? 0 })),
      });
    }
    // too soon, and listed: nothing to take
    const young = makeUtxo(makeOutpoint(fill(0xa1), 0), makeUtxoEntry({ amount: manifest.params.bond, script: templateScript(manifest.name, nameState(fields)), blockDaaScore: daa - c.week + 5n, covenantId: manifest.registryCovenantId }));
    const pot = makeUtxo(makeOutpoint(fill(0xa2), 1), makeUtxoEntry({ amount: 10_000_000_000n, script: c.potScript, blockDaaScore: 1_000n }));
    const env = makeEnv({ me: owner, blockDaa: daa, blockTimeMs: now, wallMs: now });
    assert.throws(() => builder.invite({ env, name: { fields, value: manifest.params.bond, utxo: young }, pot, count: 1, keeper, contracts: c }), /too soon/);
    // the rest, all of them small and version 0
    const coin = (script, amount, age, index = 0) => ({ transactionId: "b7".repeat(32), index, amountSompi: amount, script, coinDaa: daa - age });
    const book = c.bookScript(keeper), link = c.linkScript(linkPub);
    const five = coin(book, 5n * INVITE_AMOUNT, 5n), one = coin(book, INVITE_AMOUNT, 5n), behind = coin(link, INVITE_LINK_AMOUNT, 5n);
    const oldLink = coin(link, INVITE_LINK_AMOUNT, c.linkBack + 1n), oldBook = coin(book, 3n * INVITE_AMOUNT, c.bookBack + 1n);
    const small = Array.from({ length: 8 }, (_, i) => coin(c.potScript, 20_000_000n + BigInt(i), 100n, i));
    const cases = [
      ["a link, five saved", [five], c.make({ coin: five, link: linkPub, keeperKey: keys[1] })],
      ["a link, the last one", [one], c.make({ coin: one, link: linkPub, keeperKey: keys[1] })],
      ["opened", [behind], c.open({ coins: [behind], linkKey, to: friend })],
      ["a link goes back", [oldLink], c.linkGoesBack({ coin: oldLink, key: linkPub })],
      ["saved ones go back", [oldBook], c.bookGoesBack({ coin: oldBook, keeper })],
      ["two pot coins", small.slice(0, 2), c.merge({ coins: small.slice(0, 2) })],
      ["eight pot coins", small, c.merge({ coins: small })],
    ];
    assert.equal(cases[0][2].model.outputs.length, 2);
    assert.equal(cases[0][2].model.outputs[1].amount, 4n * INVITE_AMOUNT, "the rest back to the book");
    assert.equal(cases[1][2].model.outputs.length, 1);
    assert.ok(cases[2][2].model.outputs[0].amount >= INVITE_GIVEN_SOMPI, "the person gets 0.2 at least");
    for (const [what, coins, spend] of cases) {
      out.push({
        name: `${network}: ${what}`, network, daa: Number(daa), time: Number(now), version: 0, lockTime: Number(spend.model.lockTime), id: spend.txId, payload: hex(spend.model.payload),
        inputs: spend.model.inputs.map((input, i) => ({ txId: coins[i].transactionId, index: coins[i].index, sequence: Number(input.sequence), sigOps: input.sigOpCount, signatureScript: hex(spend.scripts[i]),
          amount: Number(coins[i].amountSompi), script: hex(coins[i].script), coinDaa: Number(coins[i].coinDaa), covenant: "" })),
        outputs: spend.model.outputs.map((output) => ({ value: Number(output.amount), script: hex(output.script), covenant: "", by: 0 })),
      });
    }
    // what histories and the Explorer make of each
    const pot2 = c.potAddress;
    const kind = (spend, to) => covenantKind({ signatureScripts: spend.scripts.map((script) => hex(script)), outputs: [to] });
    assert.equal(kind(cases[0][2], ""), "inviteMade");
    assert.equal(kind(cases[2][2], friend), "inviteOpened");
    assert.equal(kind(cases[2][2], pot2), "inviteReturned", "cancelled by whoever made it");
    assert.equal(kind(cases[3][2], pot2), "inviteReturned");
    assert.equal(kind(cases[4][2], pot2), "inviteReturned");
    assert.equal(kind(cases[6][2], pot2), "inviteAdded");
    assert.equal(fundedCovenantKind(hex(cases[2][2].scripts[0])), "inviteMade");
    // the rules
    const at = (coinDaa, { price = 0, expiresAt = now } = {}) => c.earned({ coinDaa, nowDaa: daa, price, expiresAt });
    assert.equal(at(daa - c.week), 0);
    assert.equal(at(daa - c.week - 1n), 1);
    assert.equal(at(daa - 50n * c.week), 5);
    assert.equal(at(daa - 50n * c.week, { price: 1 }), 0, "for sale");
    assert.equal(at(daa - c.week - 1n, { expiresAt: now - 2n * c.week * 100n }), 0, "not paid for");
  });
}

test("the link, read back from its text alone; a gift's isn't one, and neither is a broken one", () => {
  const link = InviteLink.own(fill(7), "ab:1", fill(9));
  const read = parseInviteLink(link.url);
  assert.equal(read.id, link.id);
  assert.equal(InviteLink.own(fill(7), "ab:2", fill(9)).id === link.id, false);
  assert.equal(hasInviteLink(`Join me: ${link.url} .`), true);
  const gift = KaspaGiftLink.own(fill(7), publicKeyOf(fill(9)), 1_800_000_000_000);
  assert.equal(hasInviteLink(gift.url), false);
  assert.equal(InviteLink.fromCode("abc"), null);
  assert.equal(parseGiftLink(link.url), null, "never read as a gift");
  assert.equal(giftLinkPreview(link.url), "💌 Invite to K");
  assert.equal(giftLinkPreview(link.url, { sentYou: true }), "💌 Sent you an invite");
  assert.equal(giftLinkPreview(gift.url), "🎁 Kaspa gift");
});
test("Kaspa added to the pot is named for whoever sees it", () => {
  setOwnCovenants("pot", [INVITES_MAINNET.potAddress]);
  assert.equal(ownCovenantKind([INVITES_MAINNET.potAddress]), "inviteAdded");
  assert.equal(inviteMove(INVITES_MAINNET.potRedeem, "63d25bc2").move, "merged");
});

// --- The manager ---------------------------------------------------------------------------------------------------
const { createInviteManager } = await import("../ui/invite-manager.js");
const { INVITES } = await import("../engine/invites.js");
const { p2shAddress } = await import("../engine/kachat-names/registry-state.js");
const { deriveKey } = await import("../engine/contract-spend.js");
function world() {
  const c = INVITES, store = new Map(), root = fill(5);
  const w = { at: 1_900_000_000_000, daa: c.clockDaa + 300_000_000n, account: addressOf(pubs[0]), coins: [], histories: {}, sent: [], taken: [], mark: null, owns: false, ownerAnywhere: false, notices: [] };
  const keeper = publicKeyOf(deriveKey(root, "invite:keeper", 32));
  w.book = c.bookAddress(keeper);
  w.storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  const addCoin = (address, amountSompi, { age = 10n, covenantId = null, scriptHex = "" } = {}) => {
    const coin = { address, transactionId: (w.coins.length + 1).toString(16).padStart(64, "c"), index: 0, amountSompi: BigInt(amountSompi), blockDaaScore: w.daa - age, covenantId, scriptHex };
    w.coins.push(coin);
    return coin;
  };
  w.addCoin = addCoin;
  w.deps = {
    account: () => w.account, ownKey: () => pubs[0], root: () => root, scopedKey: (key) => `${w.account}:${key}`,
    utxos: async (addresses) => w.coins.filter((coin) => addresses.map((a) => String(a).toLowerCase()).includes(coin.address)),
    virtualDaa: async () => w.daa, history: async (address) => ({ transactions: w.histories[address] || [], complete: true }),
    submit: async (spend) => {
      w.sent.push(spend);
      const used = new Set(spend.coins.map((coin) => `${coin.transactionId}:${coin.index}`));
      w.coins = w.coins.filter((coin) => !used.has(`${coin.transactionId}:${coin.index}`));
      spend.model.outputs.forEach((output, index) => { const address = p2shAddress(output.script)?.toLowerCase() || addressOf(output.script.slice(1, 33)); w.coins.push({ address, transactionId: spend.txId, index, amountSompi: output.amount, blockDaaScore: w.daa, covenantId: null }); });
      return spend.txId;
    },
    markOwn: () => {}, ownNames: async () => w.names || [], registryCovenantId: async () => c.registryCovenantId,
    nameScript: () => fill(0x5a, 35), nameAddress: () => "kaspa:pnamecoin", nameOf: () => "alice",
    takeInvites: async ({ count }) => { w.taken.push(count); addCoin(w.book, BigInt(count) * INVITE_AMOUNT, { age: 0n }); return "ab".repeat(32); },
    ownsAny: () => w.owns, isOwnerAnywhere: async () => w.ownerAnywhere, mark: () => w.mark, setMark: (mark) => { w.mark = mark; },
    onOpenedNotice: (notice) => w.notices.push(notice), log: () => {},
  };
  w.options = { storage: w.storage, now: () => w.at, wait: async () => {} };
  w.make = () => createInviteManager(w.deps, w.options);
  w.manager = w.make();
  return w;
}
test("counts what the network says: the pot, and the saved ones", async () => {
  const w = world();
  w.addCoin(INVITES.potAddress, 5_000_000_000n);
  w.addCoin(w.book, 3n * INVITE_AMOUNT);
  await w.manager.refresh();
  assert.deepEqual([w.manager.potSompi, w.manager.savedCount, w.manager.readyCount, w.manager.isLoaded], [5_000_000_000n, 3, 3, true]);
});
test("Invite Someone: a saved one behind a link, the rest back to the book, and its link the words make again", async () => {
  const w = world();
  w.addCoin(w.book, 3n * INVITE_AMOUNT);
  await w.manager.refresh();
  const item = await w.manager.make();
  assert.equal(w.sent.length, 1);
  assert.equal(w.manager.state(item.address).kind, "waiting");
  assert.equal(w.make().made[0].address, item.address, "saved before it left");
  assert.equal(w.manager.link(item).address, item.address);
  assert.equal(w.coins.filter((coin) => coin.address === w.book)[0].amountSompi, 2n * INVITE_AMOUNT);
});
test("none saved: taken out of the pot first, everything the username earned, then one behind a link", async () => {
  const w = world();
  const none = await w.manager.make().catch((error) => error);
  assert.equal(none.code, "noneReady", "no username, nothing earned");
  // usernames are read again five minutes on
  w.at += 301_000;
  w.names = [{ name: "alice", fields: { price: 0n, expiresAt: BigInt(w.at) + 10n ** 12n } }];
  w.addCoin("kaspa:pnamecoin", 100_000_000n, { age: 3n * INVITES.week + 5n, covenantId: INVITES.registryCovenantId, scriptHex: hex(fill(0x5a, 35)) });
  w.addCoin(INVITES.potAddress, 5_000_000_000n);
  await w.manager.refresh();
  assert.equal(w.manager.readyCount, 3);
  const item = await w.manager.make();
  assert.deepEqual(w.taken, [3], "never less than all it earned: taking starts its count over");
  assert.equal(w.manager.state(item.address).kind, "waiting");
  assert.equal(w.manager.savedCount, 2);
});
test("opening one: never one's own, not for a username owner, one per browser", async () => {
  const w = world();
  const theirs = InviteLink.own(fill(8), "ee:0", pubs[3]);
  w.addCoin(theirs.address, INVITE_LINK_AMOUNT);
  const mine = InviteLink.own(fill(8), "ee:1", pubs[0]);
  await assert.rejects(w.manager.open(mine), (error) => error.code === "own");
  w.ownerAnywhere = true;
  await assert.rejects(w.manager.open(theirs), (error) => error.code === "notNew");
  const v = world();
  v.addCoin(theirs.address, INVITE_LINK_AMOUNT);
  v.mark = { link: "kaspa:pother", opener: v.account, at: v.at, isSure: true };
  await assert.rejects(v.manager.open(theirs), (error) => error.code === "openedOne");
  v.mark = null;
  await v.manager.open(theirs);
  assert.equal(v.sent.length, 1);
  assert.ok(v.sent[0].model.outputs[0].amount >= INVITE_GIVEN_SOMPI);
  assert.equal(v.mark.link, theirs.address);
  assert.equal(v.manager.wasOpenedHere(theirs.address), true);
  assert.equal(v.manager.state(theirs.address).kind, "opened");
});
test("one's own, cancelled: back to the pot, not to whoever made it", async () => {
  const w = world();
  w.addCoin(w.book, INVITE_AMOUNT);
  const item = await w.manager.make();
  await w.manager.cancel(w.manager.link(item));
  assert.equal(p2shAddress(w.sent[1].model.outputs[0].script).toLowerCase(), INVITES.potAddress);
  assert.equal(w.manager.state(item.address).kind, "returned");
});
test("not opened in 30 days: K sends it back to the pot by itself; links made elsewhere are found from the book", async () => {
  const w = world();
  w.addCoin(w.book, INVITE_AMOUNT);
  const item = await w.manager.make();
  w.at += 2 * 86_400_000;
  w.coins.find((coin) => coin.address === item.address).blockDaaScore = w.daa - INVITES.linkBack - 1n;
  const v = w.make();
  await v.run();
  const back = w.sent.at(-1);
  assert.equal(p2shAddress(back.model.outputs[0].script).toLowerCase(), INVITES.potAddress);
  assert.equal(back.model.inputs[0].sequence, INVITES.linkBack);
  // the words alone: a new device finds it in the book's history
  const u = world();
  u.histories[u.book] = [{ transaction_id: "f".repeat(64), block_time: u.at, inputs: [{ previous_outpoint_address: u.book, previous_outpoint_hash: item.coin.split(":")[0], previous_outpoint_index: item.coin.split(":")[1] }], outputs: [{ script_public_key_address: item.address }] }];
  await u.manager.run();
  assert.equal(u.manager.made[0]?.address, item.address);
});

test("a speck sent to an opened invite leaves it opened, and doesn't free this browser's mark (audit 2026-12-05)", async () => {
  const v = world();
  const theirs = InviteLink.own(fill(8), "ee:5", pubs[3]);
  v.addCoin(theirs.address, INVITE_LINK_AMOUNT);
  await v.manager.open(theirs);
  const openTx = v.sent[0];
  // the chain shows the open; then someone sends 0.01 KAS to the same address
  v.histories[theirs.address] = [{ transaction_id: openTx.txId, block_time: v.at, is_accepted: true, inputs: [{ previous_outpoint_address: theirs.address, previous_outpoint_amount: String(INVITE_LINK_AMOUNT) }], outputs: [{ script_public_key_address: v.account.toLowerCase(), amount: String(openTx.model.outputs[0].amount) }] }];
  v.coins = v.coins.filter((coin) => coin.address !== theirs.address);
  v.addCoin(theirs.address, 1_000_000n);
  v.at += 120_000;
  const u = v.make();
  assert.equal((await u.refreshLink(theirs)).kind, "opened", "not waiting again");
  await u.run();
  assert.equal(v.mark?.link, theirs.address, "the mark stays");
  assert.equal(v.mark?.isSure, true);
  const another = InviteLink.own(fill(8), "ee:6", pubs[3]);
  v.addCoin(another.address, INVITE_LINK_AMOUNT);
  await assert.rejects(u.open(another), (error) => error.code === "openedOne");
});
test("the mark is down before an open goes out, and a refused open takes it back (audit 2026-12-05)", async () => {
  const v = world();
  const link = InviteLink.own(fill(8), "ee:7", pubs[3]);
  v.addCoin(link.address, INVITE_LINK_AMOUNT);
  const submit = v.manager;
  let markAtSubmit = "unset";
  const w2 = world();
  w2.addCoin(link.address, INVITE_LINK_AMOUNT);
  // a refused send: no mark left behind
  const refusing = createInviteManager({ ...w2.deps, submit: async () => { markAtSubmit = w2.mark; throw new Error("refused"); } }, w2.options);
  await assert.rejects(refusing.open(link));
  assert.equal(markAtSubmit?.link, link.address, "set before it went out");
  assert.equal(w2.mark, null, "taken back");
  void submit;
});
test("another tab's invites aren't written over (audit 2026-12-05)", async () => {
  const w = world();
  w.addCoin(w.book, 2n * INVITE_AMOUNT);
  const tabA = w.manager, tabB = w.make();
  tabB.load();
  const first = await tabA.make();
  w.at += 1_000;
  const second = await tabB.make();
  const saved = w.make().made.map((item) => item.address).sort();
  assert.deepEqual(saved, [first.address, second.address].sort());
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`invites: ${tests.length} passed`);
