// Kaspa another wallet left on the same words (K 79dc29e8; engine/other-wallet.js, ui/other-wallet.js): the six chains'
// addresses, the search, the signed moves, the question and the Review's plan. Offline: a public test phrase, made-up coins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../engine/other-wallet.js";
import * as U from "../ui/other-wallet.js";
import { reviewHtml } from "../ui/timed-vault-screens.js";
import { deriveIdentityAddressRange, importMnemonicWithFamily } from "../engine/wallet.js";
import { NETWORK_ID } from "../engine/utils.js";
import { SEND_OUTCOME_UNKNOWN } from "../engine/transactions.js";

const kaspa = await import("../kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../kaspa/kaspa_bg.wasm", import.meta.url)) });
const mnemonic = [...Array(23).fill("abandon"), "art"].join(" ");
const KAS = 100_000_000n;
const tests = [];
const test = (name, run) => tests.push([name, run]);
const keys = E.otherWalletKeys(kaspa, { mnemonic });
let made = 0;
const coin = (address, sompi, extra = {}) => {
  const entry = { address, outpoint: { transactionId: (0xabc000 + (made += 1)).toString(16).padStart(64, "0"), index: 0 }, amount: sompi, scriptPublicKey: kaspa.payToAddressScript(address), blockDaaScore: 1000n, isCoinbase: false };
  return { address, sompi, entry, isCovenant: false, ...extra };
};
/** A network: `held` coins, `history` addresses. */
const network = (held, history = [], calls = { activity: 0, coins: 0, asked: new Set() }) => ({
  calls, pause: () => {},
  activity: async (addresses) => { calls.activity += 1; for (const a of addresses) calls.asked.add(a); return new Map(addresses.filter((a) => history.includes(a)).map((a) => [a, 1])); },
  coins: async (addresses) => { calls.coins += 1; return held.filter((one) => addresses.includes(one.address)); },
});
const at = (chain, index) => keys.addressAt(chain, index);

test("each chain's addresses are the paths other wallets use", async () => {
  const master = new kaspa.XPrv(new kaspa.Mnemonic(mnemonic).toSeed(""));
  const paths = { receive: (i) => `m/44'/111111'/0'/0/${i}`, change: (i) => `m/44'/111111'/0'/1/${i}`, legacyReceive: (i) => `m/44'/972/0'/0'/${i}'`, legacyChange: (i) => `m/44'/972/0'/1'/${i}'` };
  for (const [chain, path] of Object.entries(paths)) for (const i of [0, 1, 29]) {
    const key = master.derivePath(path(i)).toPrivateKey();
    assert.equal(at(chain, i), key.toAddress(NETWORK_ID).toString(), `${chain} ${i}`);
    assert.equal(keys.privateKeyHexAt(chain, i), key.toString());
  }
  for (const [chain, plain] of [["ecdsaReceive", "receive"], ["ecdsaChange", "change"]]) {
    assert.equal(at(chain, 2), master.derivePath(paths[plain](2)).toPrivateKey().toAddressECDSA(NETWORK_ID).toString());
    assert.match(at(chain, 2), /^kaspa(test)?:qyp/, "the ECDSA kind of address");
  }
  // the ones K itself opens
  const own = await deriveIdentityAddressRange(kaspa, mnemonic, "", { family: "kaspaStandard", count: 3 });
  assert.deepEqual(own.map((one) => one.address), [0, 1, 2].map((i) => at("receive", i)));
  const legacy = await deriveIdentityAddressRange(kaspa, mnemonic, "", { family: "kaspaLegacy972", count: 2 });
  assert.deepEqual(legacy.map((one) => one.address), [0, 1].map((i) => at("legacyReceive", i)));
  const passphrased = E.otherWalletKeys(kaspa, { mnemonic, passphrase: "pass" });
  assert.equal(passphrased.addressAt("receive", 0), (await importMnemonicWithFamily(kaspa, mnemonic, "pass")).address);
  assert.throws(() => keys.addressAt("receive", E.OTHER_WALLET_LIMIT));
});

test("change is found, past an emptied address, and K's own accounts are left out", async () => {
  const held = [coin(at("receive", 0), 5n * KAS), coin(at("change", 0), 90n * KAS), coin(at("receive", 1), 3n * KAS), coin(at("receive", 1), 1n * KAS)];
  const found = await E.findOtherWalletFunds(keys, { ...network(held), isKnown: (address) => address === at("receive", 0) });
  assert.deepEqual(found.places.map(({ chain, index, sompi }) => [chain, index, sompi]), [["receive", 1, 4n * KAS], ["change", 0, 90n * KAS]]);
  assert.equal(E.sumPlaces(E.movablePlaces(found)), 94n * KAS);
  assert.deepEqual(E.fundsWithout(found, at("receive", 1)).places.map((p) => p.chain), ["change"]);
});

test("a chain ends after 30 unused in a row, by history or by coins", async () => {
  // #25 is known only by its history, #50 only by its coins, #81 is past the gap
  const net = network([coin(at("change", 50), 2n * KAS), coin(at("change", 81), 9n * KAS)], [at("change", 25)]);
  const found = await E.findOtherWalletFunds(keys, net);
  assert.deepEqual(found.places.map((p) => [p.chain, p.index]), [["change", 50]]);
  assert.ok(net.calls.asked.has(at("change", 80)) && !net.calls.asked.has(at("change", 81)));
  assert.ok(net.calls.asked.has(at("receive", 99)) && !net.calls.asked.has(at("receive", 100)), "100 deep on receive, whatever the gaps");
  assert.ok(net.calls.asked.has(at("legacyChange", 29)) && !net.calls.asked.has(at("legacyChange", 30)));
});

test("a server that says every address is used still ends", async () => {
  const net = network([]);
  net.activity = async (addresses) => new Map(addresses.map((a) => [a, 1]));
  const few = { addressAt: (chain, index) => `${chain}:${index}` };
  assert.deepEqual(await E.findOtherWalletFunds(few, net), { places: [], isPartial: false, missedECDSA: false });
});

test("no answer is never 'nothing'", async () => {
  const net = network([coin(at("change", 0), KAS)]);
  const down = async () => { throw new Error("offline"); };
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, activity: async () => null, coins: down }), null);
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, activity: async () => new Map([[at("change", 0), 1]]), coins: down }), null, "used, but nobody says what it holds");
  assert.equal((await E.findOtherWalletFunds(keys, { ...net, activity: async () => null })).places.length, 1, "a node alone is enough");
  // a server that doesn't know ECDSA addresses doesn't lose the rest
  const isEcdsa = (addresses) => addresses.some((a) => a.includes(":qyp"));
  const found = await E.findOtherWalletFunds(keys, { ...net, activity: async (a) => (isEcdsa(a) ? null : new Map()), coins: async (a) => { if (isEcdsa(a)) throw new Error("no"); return net.coins(a); } });
  assert.equal(found.places.length, 1);
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, still: () => false }), null, "another account meanwhile");
});

test("a covenant's coins aren't Kaspa to move, and a speck isn't worth asking about", async () => {
  const found = await E.findOtherWalletFunds(keys, network([coin(at("change", 0), 4n * KAS, { isCovenant: true }), coin(at("change", 1), 5_000_000n)]));
  assert.deepEqual(found.places.map((p) => p.sompi), [5_000_000n]);
  assert.deepEqual(E.movablePlaces(found), []);
  assert.equal(U.hasOtherWalletFunds(found), false);
});

test("ECDSA is only explained", async () => {
  const found = await E.findOtherWalletFunds(keys, network([coin(at("ecdsaReceive", 0), 7n * KAS)]));
  assert.deepEqual(E.movablePlaces(found), []);
  assert.match(U.otherWalletEcdsaText(found), /^These words also hold 7 T?KAS on ECDSA addresses, a kind K can't use\. To bring it here, send it from the wallet you used before to an address in K\.$/);
  assert.doesNotMatch(U.otherWalletCardHtml(found), /data-other-wallet-move/);
  assert.match(U.otherWalletImportNoteHtml(found), /other-wallet-line warn/);
});

const home = keys.addressAt("receive", 77);
const signersOf = (coins, places) => Object.fromEntries(places.filter((p) => coins.some((c) => c.address === p.address)).map((p) => [p.address, { privateKey: keys.privateKeyHexAt(p.chain, p.index) }]));
const place = (chain, index, sompi) => ({ chain, index, address: at(chain, index), sompi });

test("one signed transaction takes them all, from every kind of path K can sign for", () => {
  const places = [place("receive", 1, KAS), place("change", 0, 9n * KAS), place("legacyReceive", 0, 2n * KAS), place("legacyChange", 3, 3n * KAS)];
  const coins = places.map((p) => coin(p.address, p.sompi));
  const [move, ...more] = E.buildOtherWalletMoves(kaspa, { coins, to: home, signers: signersOf(coins, places) });
  assert.equal(more.length, 0);
  assert.equal(move.amount + move.feeSompi, 15n * KAS);
  assert.equal(move.transaction.inputs.length, 4);
  assert.ok([...move.transaction.inputs].every((input) => String(input.signatureScript).length >= 130), "signed");
  assert.equal(move.transaction.outputs.length, 1, "no change: everything goes");
  assert.equal(move.transaction.outputs[0].value, move.amount);
  assert.match(move.txId, /^[0-9a-f]{64}$/);
});

test("many coins go in several transactions, the largest first; specks stay; a busy network costs more", () => {
  const places = [place("change", 0, 0n), place("change", 1, 0n)];
  const coins = [...Array(100)].map((_, i) => coin(places[i % 2].address, BigInt(i + 1) * KAS / 10n));
  const speck = coin(places[0].address, 100_000n);
  const signers = signersOf(coins, places);
  const moves = E.buildOtherWalletMoves(kaspa, { coins: [speck, ...coins], to: home, signers });
  assert.deepEqual(moves.map((move) => move.coins.length), [80, 20]);
  assert.ok(!moves.flatMap((move) => move.spends).includes(`${speck.entry.outpoint.transactionId}:0`));
  assert.equal(new Set(moves.flatMap((move) => move.spends)).size, 100);
  assert.ok(moves[0].amount > moves[1].amount);
  const busy = E.buildOtherWalletMoves(kaspa, { coins, to: home, signers, feeRate: 300 });
  assert.ok(busy[0].feeSompi > moves[0].feeSompi && busy[0].feeSompi < moves[0].feeSompi * 4n);
  assert.deepEqual(E.buildOtherWalletMoves(kaspa, { coins: [speck], to: home, signers }), []);
});

const store = () => { const all = new Map(); return { all, get: (n, o) => all.get(`${n}:${o}`) ?? null, set: (n, o, t) => all.set(`${n}:${o}`, t), remove: (n, o) => all.delete(`${n}:${o}`) }; };
const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const funds = { places: [place("change", 0, 90n * KAS), place("receive", 1, 2n * KAS)] };
function app(over = {}) {
  const seen = { asked: [], notices: [], moves: 0, finds: 0 };
  const state = { account: "a", free: true, held: false, answer: "later", funds };
  const kept = store();
  const deps = { account: () => state.account, find: async () => { seen.finds += 1; return state.funds; }, store: kept, isHeld: () => state.held, screenIsFree: () => state.free,
    ask: async (question) => { seen.asked.push(question); return state.answer; }, notice: async (...words) => { seen.notices.push(words); }, move: () => { seen.moves += 1; }, ...over };
  return { seen, state, kept, wallet: U.createOtherWallet(deps, { wait: () => new Promise((resolve) => setImmediate(resolve)) }) };
}

test("asked on every refresh of Wallet while there's any, Not Now or not; Discover never asks", async () => {
  const { seen, state, wallet, kept } = app();
  assert.equal(await wallet.look({ asks: false }), true);
  await settle();
  assert.equal(seen.asked.length, 0);
  assert.equal(E.movablePlaces(wallet.found()).length, 2);
  await wallet.look({ asks: true }); await settle();
  await wallet.look({ asks: true }); await settle();
  assert.equal(seen.asked.length, 2);
  assert.match(seen.asked[0].note, /^Your words also hold 92 T?KAS on 2 other addresses, likely from the wallet you used before\.$/);
  assert.deepEqual(seen.asked[0].choices.map((c) => c.title), ["Move to This Account", "Not Now"]);
  assert.equal(seen.moves, 0);
  state.answer = "move";
  await wallet.look({ asks: true }); await settle();
  assert.equal(seen.moves, 1);
  // gone since: nothing asked, nothing kept
  state.funds = { places: [] };
  await wallet.look({ asks: true }); await settle();
  assert.equal(seen.asked.length, 3);
  assert.equal(wallet.found(), null);
  assert.equal(kept.all.size, 0);
});

test("it waits for the guide and a free screen, and an import that didn't get through is looked at next time", async () => {
  const { seen, state, wallet, kept } = app();
  state.funds = null; state.held = true;
  assert.equal(await wallet.imported("a"), false);
  assert.equal(kept.get("owed", "a"), "1");
  state.funds = funds;
  assert.equal(await wallet.resumeOwedLook(), true);
  assert.equal(kept.get("owed", "a"), null);
  await settle(); assert.equal(seen.asked.length, 0, "the guide is up");
  state.held = false; state.free = false;
  await settle(); assert.equal(seen.asked.length, 0, "a sheet is up");
  state.free = true;
  await settle(); assert.equal(seen.asked.length, 1);
  assert.equal(await wallet.resumeOwedLook(), false, "nothing owed any more");
});

test("another account's finding never shows, and what was found is there after a reload", async () => {
  const { state, wallet, kept, seen } = app();
  await wallet.look({ asks: false });
  state.account = "b";
  assert.equal(wallet.found(), null);
  state.account = "a";
  assert.deepEqual(wallet.found(), funds);
  assert.deepEqual(U.createOtherWallet({ account: () => "a", store: kept }).found(), funds);
  kept.set("found", "a", "{broken");
  assert.equal(U.createOtherWallet({ account: () => "a", store: kept }).found(), null);
  // switched while it looked
  state.free = false;
  const looking = wallet.look({ asks: true });
  state.account = "b";
  assert.equal(await looking, false);
  state.free = true; await settle();
  assert.equal(seen.asked.length, 0);
  // ECDSA alone: a notice, nothing to move
  state.account = "a"; state.funds = { places: [place("ecdsaChange", 0, 3n * KAS)] };
  await wallet.look({ asks: true }); await settle();
  assert.equal(seen.notices.length, 1);
});

function mover(over = {}) {
  const places = [place("receive", 1, 2n * KAS), place("change", 0, 90n * KAS), place("ecdsaReceive", 0, 3n * KAS)];
  const coins = [coin(places[0].address, 2n * KAS - 100_000n), coin(places[0].address, 100_000n), coin(places[1].address, 90n * KAS)];
  const seen = { own: [], used: [], notes: [], submitted: [], sent: 0 };
  const state = { account: "a", coins };
  return { places, coins, seen, state, deps: {
    account: () => state.account, find: async () => ({ places }), note: (f) => seen.notes.push(f), coins: async () => state.coins, feeRate: async () => 0,
    freshAddress: async () => home, usedFreshAddress: (a) => seen.used.push(a), build: ({ places: p, coins: c, to, feeRate }) => E.buildOtherWalletMoves(kaspa, { coins: c, to, feeRate, signers: signersOf(c, p) }),
    submit: async (move) => { seen.submitted.push(move.txId); return move.txId; }, markOwn: (id) => seen.own.push(id), onSent: () => { seen.sent += 1; }, ...over } };
}

test("the Review: every address with what leaves it, the fee, where it goes", async () => {
  const { deps, seen, places } = mover();
  const plan = await U.planOtherWalletMove(deps);
  assert.equal(plan.sompi + plan.fee, 92n * KAS - 100_000n);
  assert.deepEqual(plan.from.map((row) => row.name), ["Receive Address #1", "Change Address #0"]);
  assert.deepEqual([plan.to.address, plan.to.name], [home, "Fresh Quantum-Resistant Address"]);
  assert.match(plan.note, /^Moving it ties these addresses to each other on chain, where anyone can see it\.\n\n0\.001 T?KAS stays where it is: it costs more to move than it's worth, or can't be spent yet\.$/);
  const html = reviewHtml(plan, null);
  for (const word of ["You&#39;re moving", "Network Fee", "Move to This Account", places[1].address]) assert.ok(html.includes(word) || html.includes(word.replace("&#39;", "'")), word);
  await plan.recheck();
  const txId = await plan.steps[0].send();
  assert.deepEqual([seen.own, seen.submitted], [[txId], [txId]]);
  plan.afterFirst();
  assert.deepEqual(seen.used, [home]);
  assert.equal(plan.onEnd(true), "It shows in Manage Addresses once it lands.");
  assert.deepEqual(seen.notes.at(-1).places.map((p) => p.chain), ["ecdsaReceive"], "the card keeps only what K can't move");
});

test("nothing is sent once the coins or the account changed", async () => {
  const one = mover(), plan = await U.planOtherWalletMove(one.deps);
  one.state.coins = one.coins.slice(0, 2);
  await assert.rejects(plan.recheck(), /The Kaspa on those addresses changed\. Nothing was sent\./);
  one.state.account = "b";
  await assert.rejects(plan.steps[0].send(), /The account changed, so nothing was sent\./);
  assert.deepEqual(one.seen.submitted, []);
  assert.equal(plan.onEnd(true), null);
  const cases = [[{ find: async () => null }, "offline"], [{ find: async () => ({ places: [] }) }, "nothingToMove"], [{ coins: async () => [] }, "nothingToMove"], [{ freshAddress: async () => null }, "noAddress"], [{ build: () => [] }, "nothingToMove"], [{ account: () => "" }, "signedOut"]];
  for (const [over, code] of cases) await assert.rejects(U.planOtherWalletMove(mover(over).deps), (error) => error.code === code, code);
});

test("a send whose outcome is unknown takes another fresh address next time", async () => {
  const { deps, seen } = mover({ submit: async () => { throw Object.assign(new Error("?"), { code: SEND_OUTCOME_UNKNOWN }); } });
  const plan = await U.planOtherWalletMove(deps);
  await assert.rejects(plan.steps[0].send());
  assert.deepEqual(seen.used, [home]);
});

test("a long list ends in one row", () => {
  const places = [...Array(20)].map((_, i) => ({ chain: "change", index: i, address: `x${i}`, sompi: KAS }));
  const rows = U.otherWalletParties(places, new Map(places.map((p) => [p.address, KAS])));
  assert.equal(rows.length, 12);
  assert.equal(rows.at(-1).name, "9 more addresses");
  assert.match(rows.at(-1).detail, /^9 T?KAS$/);
});

test("the app looks after an import, on Wallet's refresh and in Discover Addresses", () => {
  const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8"), page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(app, /void otherWallet\.imported\(restoredWallet\)/);
  assert.match(app, /if \(accountOpen && !chatOnlyActive\(\)\) void otherWallet\.resumeOwedLook\(\)/);
  assert.match(app, /whileWalletScans\(otherWallet\.look\(\{ asks: true \}\)\)/);
  assert.match(app, /const otherLook = otherWallet\.look\(\{ asks: false \}\)/);
  assert.match(app, /Found Kaspa on another wallet's addresses\./);
  assert.equal((app.match(/otherWallet\.reset\(\)/g) || []).length, 2, "signed out, and an account removed");
  for (const mark of ["data-other-wallet-card", "data-passphrase-other-wallet"]) assert.ok(page.includes(mark), mark);
});

let failed = 0;
for (const [name, run] of tests) { try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.error(`FAIL - ${name}\n${error.stack}`); } }
keys.free();
console.log(`${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
