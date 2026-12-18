// Inheritance Vaults (K 5.6 Inheritance.swift, InheritanceSelfTest.swift): silverc's scripts byte for byte, the spends K
// signs, the backup on chain and how whoever it's left to finds it. `node tools/test-inheritance-vault.mjs out.json` writes
// the signed transactions for K's scripts/inheritance_check (Kaspa's own script engine): `inheritance_check <silverc> out.json`.
// With INHERITANCE_SILVERC_JSON=<compile.py's output> every script is compared with it whole too.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  Inheritance, InheritanceClock, InheritanceID, InheritanceSeal, inheritanceStanding, inheritanceOwnerKey, inheritanceBackupKey, covenantKeyName,
  INHERITANCE_TAGS, INHERITANCE_MAX_OWNER_FEE_SOMPI, INHERITANCE_MAX_FEE_SOMPI, inheritanceMove, packScript, unpackScript,
  INHERITANCE_DATA_COINS, INHERITANCE_DATA_BASE, INHERITANCE_GENERATIONS, INHERITANCE_RESET_FUNDS, inheritanceResetItem, inheritanceTrustedItem,
  inheritanceFirstSetup, inheritanceFundKey, inheritanceKeyPlace, inheritanceFund, inheritanceDataPlaces, encodeInheritanceData, decodeInheritanceData, readInheritanceData,
  inheritanceBeaconRedeem, inheritanceBeaconAddress, inheritanceBeaconAmounts, inheritanceBeaconSeals, inheritanceBeaconOwn, inheritanceBeaconMissing, takeInheritanceBeacon,
  inheritanceMarkerRedeem, inheritanceMarkerAddress, inheritanceMarkerAmount, inheritanceMarkerId, inheritanceMarkerIds, takeInheritanceMarker,
  inheritanceDepositDay, inheritanceCanCheckIn, inheritanceNewestDays, inheritanceBatches, inheritanceMostSompi, inheritanceHasEnded, inheritanceRefusal, inheritanceHistoryMove,
  pricedFee,
} from "../engine/inheritance-vault.js";
import { covenantRootFromSeed, publicKeyOf } from "../engine/contract-spend.js";
import { hex, unhex, p2shScript, indexOfBytes, bytesEqual } from "../engine/kachat-names/codec.js";

let passed = 0;
const test = async (name, run) => { try { await run(); } catch (error) { console.error(`not ok - ${name}`); throw error; } passed += 1; console.log(`ok - ${name}`); };
const fill = (n, length = 32) => new Uint8Array(length).fill(n);
const KAS = 100_000_000n;
const scripts = (spend) => spend.model.outputs.map((output) => hex(output.script));

// what silverc makes of K's contracts (K scripts/inheritance_check/compile.py): SHA-256 of each script's hex
const SILVERC = {
  "vault:key:20805:2": "6a2bca8f1755193d1efc2fc9fbc8eec2f9cce48868c9fbffc632aa910b5dbcb4",
  "vault:key:20805:16": "b987283752c8b0e4a3b942f0a141cd065bd113107eb75a9deb0f4e07c19e1aae",
  "vault:key:20805:17": "9a3a1dec0066d3e2b0cd59bf50d1ca4f8e6b40c6ae0ace8fe5c075c1fc9ef9b5",
  "vault:key:20805:31": "744990d80c2a960c8727811a3569ac39e4c2568d4a19f68ab23fba39ae944747",
  "vault:key:20838:32": "2e5a70ff6fe72ba5055acfde40b4b39ba0444773dfe18bc7803aaf4692398b6e",
  "vault:key:21170:366": "a368fac52c091963981f0a803e8b69aaa25427404bdc89eaae8f19d25090d14c",
  "vault:key:24457:3653": "6fbcc3e32ec8ace6304faa172e505203f2aac40a1ff0f5fd2167847f3c6a752f",
  "vault:key:32767:127": "9308819db8168bf65b5ebac307674ca9a4b0f19798c2813a97e4be93ceda36c9",
  "vault:key:32768:128": "93bd46c8ac3de6b32a14dbd2f01174c447581f675fb653e3915fdac7e11f0a62",
  "vault:key:20900:255": "987553cf21bc8c794916197c08874e5d627ca83eadb8b0908419ff75e0a366e0",
  "vault:key:40000:256": "8d5a4b110dbf90d6aa386182e9fe8a263c71bf844c6a43bc3f01296335a403c2",
  "vault:key:65535:1827": "5771c911c73d0815d284821afb3e09090d1979b54068d4b04771a7bd628ae1cc",
  "minutes:key:29780000:8": "d862291bcec9cd212cf7d0559c157c13acfcebd1c8853b01d52020d47e0bd5ea",
  "minutes:key:30000000:8": "5b416b5645a1cbcda5a293e28c3474148e29198b3c62d922080a08c0672ba562",
  "beacon:key": "4b160b0034860a2e82e27f516428b9eb9069a776e28917d9cb16554e4ad5e48b",
  "vault:script:20805:2": "2a9058626371547cd126d2e97dd8e53f536aed25a89f4df10352928be329a352",
  "vault:script:20805:16": "89702fcd4e241bb4e7b4068849170402510fa1a97cca847560cd2aba57cefffe",
  "vault:script:20805:17": "d535e2a53aa64e7f970587951c69fea115f8e0c9bb179bd6aa93d811ac4c14ff",
  "vault:script:20805:31": "ddc94e8a7d8e943fc67b9675c2c4a1e705313d02875c4a5128d252c7f82bb90f",
  "vault:script:20838:32": "ccd0ca2b42b692c52f9fcabb610def569d2187dd8ae5850452bb084b60a41660",
  "vault:script:21170:366": "7b9fe9e332e7720811b5d71117f839881f3a96ac2913c977d40c4d9135cf460c",
  "vault:script:24457:3653": "b30996553e72c8c6b2d27b29ba99186ba2151823157b917a5bde1dae3cad3d20",
  "vault:script:32767:127": "787ab24a91b53e641331869fb91b5cb664af2e11108af623b6b912543bf8ed63",
  "vault:script:32768:128": "68795f626c51c3182338038ec47acfe579c1ac2c8173378886dc77e175d38d25",
  "vault:script:20900:255": "5ef5de353b0c77bb3480415eddfe04d44926ca3a016a46bfa48e96255587d012",
  "vault:script:40000:256": "70a6df9a47649a3beec0ad3ae9ea37e3cdaa81a512f6aad339610d6bba14691a",
  "vault:script:65535:1827": "eacca7d53bc8b6a1e9ab22fb550e7768046412a1d9c39f4a9c6e9b18204f14d1",
  "minutes:script:29780000:8": "9c3f0a13c47ac56e6b9a8423bf40af5ca6e10fbcda3be937b5d1c838fce6b181",
  "minutes:script:30000000:8": "8db043a4a3b23dc94bebcaf1508d0181774faee4c315c28c064329c02ac2699f",
  "beacon:script": "b7172c95524ce0fede1ff451918438f34f5d4d6498d8243312e21c1de756f28e",
  "marker:0": "7445650380af2e7ad0836594ab2f683169e5c471d3c994841dd3e0a38d4adec5",
  "marker:7": "2d651f882dcfe3e5e97df5ebda0fabd51ba1cbfa9eaa2019da334b39ce137e27",
  "marker:31": "5ec8df76f83446c17673914aecffdf9433517bfb4d22591b1d12d9dff0a37876",
};

await test("the scripts are silverc's, byte for byte, with its tags", () => {
  // compile.py's values: which vault a1a2a3, the seal 5555..., the Trusted Address 20 7777... ac or aa20 6666... 87
  const sealed = fill(0x55, 24), mark = Uint8Array.of(0xa1, 0xa2, 0xa3);
  const kinds = { key: Uint8Array.of(0x20, ...fill(0x77), 0xac), script: Uint8Array.of(0xaa, 0x20, ...fill(0x66), 0x87) };
  const made = (name) => {
    const parts = name.split(":");
    if (parts[0] === "vault" || parts[0] === "minutes") {
      const clock = parts[0] === "minutes" ? InheritanceClock.minutes : InheritanceClock.days;
      return new Inheritance({ seal: sealed, mark, limitDays: Number(parts[3]), trusted: kinds[parts[1]], clock }).redeem(Number(parts[2]));
    }
    return parts[0] === "beacon" ? inheritanceBeaconRedeem(kinds[parts[1]]) : inheritanceMarkerRedeem(sealed, Number(parts[1]));
  };
  for (const [name, digest] of Object.entries(SILVERC)) assert.equal(createHash("sha256").update(hex(made(name))).digest("hex"), digest, name);
  assert.equal(Object.keys(SILVERC).length, 33);
  assert.deepEqual({ ...INHERITANCE_TAGS }, { checkIn: "64102af3", claim: "26aa3fc0", end: "1980f71c", take: "433e8698" });
  assert.equal(hex(made("marker:0")), `7604433e869887637553798201209d7552798201209d7578825197009d75768201419d750120827c75519600a069765379ac695279aa5479787e53797eaa0001187f18${"55".repeat(24)}8769757575757551676a68`);
  if (process.env.INHERITANCE_SILVERC_JSON) {
    const compiled = JSON.parse(fs.readFileSync(process.env.INHERITANCE_SILVERC_JSON, "utf8"));
    for (const [name, entry] of Object.entries(compiled)) {
      assert.equal(hex(made(name)), entry.script, name);
      for (const [tag, value] of Object.entries(entry)) if (tag !== "script") assert.equal(INHERITANCE_TAGS[tag], value, `${name} ${tag}`);
    }
  }
});

// InheritanceSelfTest's vault
const root = covenantRootFromSeed(fill(0x07, 64));
const today = InheritanceClock.days.now();
const id = InheritanceID.make({ generation: 1, slot: 4, months: 18, madeDay: InheritanceID.firstDay + 20, nonce: 9 });
const key = inheritanceOwnerKey(root, id.place), backupKey = inheritanceBackupKey(root, id.place);
const trusted = Uint8Array.of(0x20, ...fill(0x55), 0xac);
const reset = p2shScript(Uint8Array.of(0x52));
const seal = InheritanceSeal.fromRoot(root, id.place, reset);
const contract = Inheritance.of(id, seal.bytes, trusted);
const day = today + 200;
const coin = (n, kas, on, of = contract) => ({ transactionId: n.toString(16).padStart(2, "0").repeat(32), index: 0, amountSompi: BigInt(kas) * KAS, day: on, script: of.lockingScript(on) });
const cases = [];
const add = (name, spend) => cases.push({ name, spend });
const one = [coin(1, 100, day)];
const eight = Array.from({ length: 8 }, (_, i) => coin(i + 1, (i + 1) * 10, day));
const mixed = [coin(11, 50, day), coin(12, 5, today + 3), coin(13, 7, today - 2)];
const short = InheritanceID.make({ generation: 1, slot: 5, months: InheritanceID.testDay, madeDay: InheritanceID.firstDay + 20, nonce: 3 });
const quick = Inheritance.of(short, seal.bytes, trusted);
const brief = [today + 1, today].map((on, n) => coin(60 + n, 5, on, quick));
const five = InheritanceID.make({ generation: 1, slot: 6, months: InheritanceID.testMinutes, madeDay: today, nonce: 2 });
const fiveContract = Inheritance.of(five, seal.bytes, trusted);
const minute = five.clock.now();
const minutes = [minute + 3, minute].map((at, n) => coin(0x64 + n, 5, at, fiveContract));

await test("the vault's own: check in, claim and end early, one coin, eight and coins of different days, at the least and the most fee", () => {
  add("check in, one coin", contract.checkIn(one, { today, seal, ownerKey: key }));
  add("check in, eight coins", contract.checkIn(eight, { today, seal, ownerKey: key }));
  add("check in, coins of different days", contract.checkIn(mixed, { today, seal, ownerKey: key }));
  add("claim", contract.claim(coin(21, 100, today - 1)));
  const most = contract.checkIn(eight, { today, seal, ownerKey: key, feeRate: 1_000_000 });
  add("check in, at the most it can pay", most);
  const endMost = contract.end(eight, { seal, ownerKey: key, feeRate: 1_000_000 });
  add("end early, at the most it can pay", endMost);
  const claimMost = contract.claim(coin(21, 100, today - 1), { feeRate: 1_000_000 });
  add("claim, at the most it can pay", claimMost);
  add("end early, one coin", contract.end(one, { seal, ownerKey: key }));
  add("end early, eight coins", contract.end(eight, { seal, ownerKey: key }));
  add("end early, coins of different days", contract.end(mixed, { seal, ownerKey: key }));
  assert.deepEqual([most.fee, endMost.fee, claimMost.fee], [INHERITANCE_MAX_OWNER_FEE_SOMPI, INHERITANCE_MAX_OWNER_FEE_SOMPI, INHERITANCE_MAX_FEE_SOMPI]);
  // a tenth of what moves when that's less
  assert.equal(pricedFee(20_000n, 1_000_000, 50_000_000n, INHERITANCE_MAX_FEE_SOMPI), 5_000_000n);
  assert.equal(pricedFee(20_000n, 0, 50_000_000n, INHERITANCE_MAX_FEE_SOMPI), 20_000n);
  const signed = cases[2].spend;
  assert.deepEqual([signed.model.lockTime, signed.model.inputs.length, signed.lockingScripts.map(hex)], [BigInt(today) * 86_400_000n, 3, mixed.map((entry) => hex(entry.script))]);
  assert.equal(cases[3].spend.model.lockTime, BigInt(today - 1) * 86_400_000n);
  assert.equal(cases[3].spend.scripts[0].length, 1 + 4 + 3 + contract.redeem(day).length); // nobody's signature: its tag and its script
});
await test("testnet's one day and five minutes, the same three", () => {
  add("check in, one day's limit", quick.checkIn([brief[0]], { today, seal, ownerKey: key }));
  add("claim, one day's limit", quick.claim(brief[1]));
  add("end early, one day's limit", quick.end([brief[0]], { seal, ownerKey: key }));
  const putOff = fiveContract.checkIn([minutes[0]], { today: minute, seal, ownerKey: key });
  add("check in, five minutes", putOff);
  add("claim, five minutes", fiveContract.claim(minutes[1]));
  add("end early, five minutes", fiveContract.end([minutes[0]], { seal, ownerKey: key }));
  assert.equal(putOff.model.lockTime, BigInt(minute) * 60_000n);
  assert.deepEqual(scripts(putOff), [hex(fiveContract.lockingScript(minute + 8))]);
});

// the backup taken back: what tells the one it's left to, and a vault's coin
const beacon = inheritanceBeaconAddress(trusted), beaconScript = p2shScript(inheritanceBeaconRedeem(trusted));
const amounts = inheritanceBeaconAmounts(seal.bytes);
const left = (list, n, score = 5n) => list.map((amount, index) => ({ transactionId: n.toString(16).padStart(2, "0").repeat(32), index, amountSompi: amount, blockDaaScore: BigInt(score), address: beacon }));
const halves = [...left(amounts.slice(0, 4), 0x81), ...left(amounts.slice(4), 0x82)];
const others = InheritanceSeal.fromRoot(covenantRootFromSeed(fill(0x09, 64)), 0, reset);
const otherAmounts = inheritanceBeaconAmounts(others.bytes);
const crowd = [...left(otherAmounts.slice(0, 4), 0x83, 2), ...left([5n, 900_000_000n], 0x84), halves[5], halves[2], halves[7], halves[0], halves[3], halves[6], halves[1], halves[4], ...left(otherAmounts.slice(4), 0x85, 9)];
const own = inheritanceBeaconOwn(crowd, seal.bytes) ?? [];
const home = Uint8Array.of(0x20, ...fill(0x56), 0xac);
const marked = { transactionId: "91".repeat(32), index: 0, amountSompi: inheritanceMarkerAmount(id), blockDaaScore: 1n };

await test("the backup taken back with the backup key, and found from the Trusted Address alone", () => {
  const taken = takeInheritanceBeacon(own, { trusted, seal, backupKey, to: home });
  add("backup, what tells them taken back", taken);
  add("backup, a vault's coin taken back", takeInheritanceMarker([marked], { seal, backupKey, to: home }));
  assert.equal(hex(taken.lockingScript), hex(beaconScript));
  assert.ok(hex(taken.scripts[0]).startsWith(hex(seal.shownToBackup)));
  // the seal, then the vault's coin, then the vault's own address on any day
  const found = inheritanceBeaconSeals(crowd).map(hex);
  const read = inheritanceMarkerIds([marked], 0, 0)[0];
  const theirs = read && Inheritance.of(read, seal.bytes, trusted);
  assert.deepEqual(own.map((entry) => entry.amountSompi), amounts);
  assert.ok(found.includes(hex(seal.bytes)) && found.includes(hex(others.bytes)));
  assert.equal(read.madeDay, id.madeDay);
  assert.equal(theirs.address(day), contract.address(day));
  assert.deepEqual(inheritanceBeaconMissing(crowd, seal.bytes), []);
  assert.deepEqual(inheritanceBeaconMissing(halves.slice(0, 4), seal.bytes), [1]);
  assert.equal(inheritanceBeaconOwn(halves.slice(0, 7), seal.bytes), null);
  assert.ok(amounts.every((amount) => amount >= 45_000_000n && amount < 45_000_000n + (1n << 24n)));
});
await test("with a crowd of somebody's coins there, the two that landed together are still tried", () => {
  const busy = Array.from({ length: 400 }, (_, n) => {
    const score = BigInt(n < 200 ? 1_000 + n * 50 : 90_000 + n * 50), transactionId = (1_000_000 + n).toString(16).padStart(64, "0");
    return [0, 1, 2, 3].map((part) => ({ transactionId, index: part, amountSompi: 45_000_000n + BigInt(n * 4 + part), blockDaaScore: score }));
  }).flat();
  assert.ok(inheritanceBeaconSeals([...busy, ...left(amounts.slice(0, 4), 0x81, 50_000n), ...left(amounts.slice(4), 0x82, 50_012n)]).map(hex).includes(hex(seal.bytes)));
});
await test("two made in one place on two devices: both found, each with its own backup", () => {
  const twin = InheritanceID.make({ generation: id.generation, slot: id.slot, months: 6, madeDay: id.madeDay + 3, nonce: 4 });
  const twins = [marked, { transactionId: "93".repeat(32), index: 0, amountSompi: inheritanceMarkerAmount(twin), blockDaaScore: 7n }];
  const kept = [id, twin].map((entry) => inheritanceDataPlaces(root, inheritanceTrustedItem(entry))[0].address);
  assert.equal(twin.place, id.place);
  assert.equal(new Set(kept).size, 2);
  assert.deepEqual(inheritanceMarkerIds(twins, id.generation, id.slot, { network: "mainnet" }).map((entry) => entry.raw), [id.raw, twin.raw]);
});

await test("the test limits on testnet only, read from a coin too (K audit 2026-12-16 S3)", () => {
  const testCoin = [short, InheritanceID.make({ generation: 1, slot: 5, months: InheritanceID.testMinutes, madeDay: InheritanceID.firstDay, nonce: 1 })]
    .map((entry) => ({ transactionId: "92".repeat(32), index: 0, amountSompi: inheritanceMarkerAmount(entry), blockDaaScore: 1n }));
  assert.ok(!short.isValid("mainnet") && id.isValid("mainnet") && short.isValid("testnet"));
  assert.deepEqual(inheritanceMarkerIds(testCoin, 1, 5, { network: "mainnet" }), []);
  assert.equal(inheritanceMarkerIds(testCoin, 1, 5, { network: "testnet" }).length, 2);
  assert.equal(short.limitDays, 2);
  // put in today it ends where it's first looked for, and a check-in the same day puts it off
  assert.equal(InheritanceID.firstDays(short.months), short.limitDays - 1);
  assert.equal(InheritanceID.firstDays(18), InheritanceID.limitDays(18));
  assert.deepEqual(scripts(quick.checkIn([brief[0]], { today, seal, ownerKey: key })), [hex(quick.lockingScript(today + 2))]);
});
await test("five minutes, counted in minutes; a real one's ends", () => {
  const real = InheritanceID.make({ generation: 1, slot: 7, months: 18, madeDay: InheritanceID.firstDay + 2, nonce: 1 });
  const has = (range, value) => range.from <= value && value <= range.through;
  assert.ok(five.isValid("testnet") && !five.isValid("mainnet"));
  assert.ok(five.clock === InheritanceClock.minutes && short.clock === InheritanceClock.days && id.clock === InheritanceClock.days);
  assert.ok(has(five.ends(), minute + 8) && has(five.ends(), minute));
  assert.ok(five.clock.isOver(minute) && !five.clock.isOver(minute + 2));
  assert.ok(Math.abs(five.clock.date(minute + 8) - Date.now() - 300_000) <= 61_000);
  assert.ok(has(real.ends(), today + real.limitDays) && has(real.ends(), InheritanceID.firstDay + 2 + real.limitDays));
  assert.equal(InheritanceClock.days.claimable(today), (today * 86_400 + 7_200) * 1000);
});

await test("a speck or a little on an ended day beside the real Kaspa never moves the vault's own end (K audit 2026-12-16 I10)", () => {
  const isOver = (entry) => entry <= today;
  const plainOne = inheritanceStanding({ [day]: 100n * KAS }, isOver);
  const beside = inheritanceStanding(new Map([[day, 100n * KAS], [today - 3, KAS / 5n], [today + 1, KAS / 5n]]), isOver);
  const over = inheritanceStanding({ [today - 3]: 100n * KAS, [today - 9]: KAS }, isOver);
  const mostly = inheritanceStanding({ [today]: 100n * KAS, [day]: KAS }, isOver);
  assert.deepEqual(plainOne, { day, ended: 0n, sooner: 0n, soonerDay: null });
  assert.deepEqual(beside, { day, ended: KAS / 5n, sooner: KAS / 5n, soonerDay: today + 1 });
  assert.deepEqual([over.day, over.ended, mostly.day, mostly.ended], [today - 3, 101n * KAS, day, 100n * KAS]);
});
await test("a day before 1970 is never signed; each spend goes where it should", () => {
  for (const bad of [-1, -today, 0]) assert.throws(() => contract.checkIn(one, { today: bad, seal, ownerKey: key }), (error) => error.code === "badDay");
  assert.deepEqual(scripts(contract.checkIn(one, { today, seal, ownerKey: key })), [hex(contract.lockingScript(today + id.limitDays))]);
  assert.deepEqual(scripts(contract.claim(one[0])), [hex(trusted)]);
  assert.deepEqual(scripts(contract.end(one, { seal, ownerKey: key })), [hex(reset)]);
  assert.throws(() => contract.end([...eight, coin(9, 1, day)], { seal, ownerKey: key }), /at most 8/);
});
await test("none of the owner's keys, nor the Reset Address, is in anything left on chain before it's used", () => {
  for (const script of [contract.redeem(day), inheritanceBeaconRedeem(trusted), inheritanceMarkerRedeem(seal.bytes)]) {
    for (const secret of [seal.owner, seal.backup, reset.slice(2, -1)]) assert.equal(indexOfBytes(script, secret), -1);
  }
});
await test("histories and the Explorer name each move", () => {
  // a signature script's last two pushes: the tag, then the script
  const lastTwo = (bytes) => {
    const pushes = [];
    for (let at = 0; at < bytes.length;) {
      let count = bytes[at];
      if (count >= 1 && count <= 75) at += 1;
      else if (count === 0x4c) { count = bytes[at + 1]; at += 2; } else if (count === 0x4d) { count = bytes[at + 1] | (bytes[at + 2] << 8); at += 3; } else { count = 0; at += 1; }
      pushes.push(bytes.slice(at, at + count)); at += count;
    }
    return pushes.slice(-2);
  };
  let named = 0;
  for (const { name, spend } of cases) {
    const expected = name.startsWith("backup") ? null : name.startsWith("check in") ? "inheritanceCheckedIn" : name.startsWith("claim") ? "inheritanceClaimed" : "inheritanceEnded";
    for (const script of spend.scripts) { const [tag, redeem] = lastTwo(script); assert.equal(inheritanceMove(redeem, hex(tag)), expected, name); }
    named += 1;
  }
  assert.equal(named, 18); // K's 19 but its backup payment, which a manager makes
  assert.equal(inheritanceMove(contract.redeem(day), "433e8698"), null);
  assert.equal(inheritanceMove(inheritanceMarkerRedeem(seal.bytes), INHERITANCE_TAGS.checkIn), null);
});

const ids = [[0, 0, 1, 0, 1], [0, 31, 120, 8_191, 15], [31, 7, 18, 400, 0], [3, 12, 6, 1, 8], [2, 9, InheritanceID.testDay, 30, 5], [1, 5, 18, 20, 9]]
  .map(([generation, slot, months, made, nonce]) => InheritanceID.make({ generation, slot, months, madeDay: InheritanceID.firstDay + made, nonce })).concat([id]);
await test("every vault reads back from its marker coin; each has keys, a seal and places of its own", () => {
  const ownSeals = ids.map((entry) => InheritanceSeal.fromRoot(root, entry.place, reset));
  for (const entry of ids) {
    assert.ok(entry.isValid("testnet"));
    assert.equal(inheritanceMarkerId(inheritanceMarkerAmount(entry), entry.generation, entry.slot, "testnet")?.raw, entry.raw);
    assert.equal(entry.place, entry.generation * 32 + entry.slot);
  }
  assert.equal(InheritanceID.make({ generation: 31, slot: 31, months: 127, madeDay: InheritanceID.lastDay, nonce: 15 }).raw, 2 ** 34 - 1);
  assert.equal(new Set(ownSeals.map((entry) => hex(entry.bytes))).size, ids.length);
  assert.equal(new Set(ownSeals.flatMap((entry) => [hex(entry.owner), hex(entry.backup)])).size, 2 * ids.length);
  assert.equal(new Set(ownSeals.map((entry) => inheritanceMarkerAddress(entry.bytes))).size, ids.length);
  assert.equal(new Set(ids.map((entry, i) => Inheritance.of(entry, ownSeals[i].bytes, trusted).address(day))).size, ids.length);
  const places = ids.flatMap((entry) => [...inheritanceDataPlaces(root, inheritanceTrustedItem(entry)), ...inheritanceDataPlaces(root, inheritanceResetItem(entry.generation))]);
  assert.equal(new Set(places.map((place) => place.address)).size, 12 * (ids.length + 5));
});
await test("each address back from its 12 amounts; other words, another vault or the other use read nothing", () => {
  const other = covenantRootFromSeed(fill(0x08, 64));
  const kinds = [trusted, reset, Uint8Array.of(0x21, 0x02, ...fill(0x33), 0xab), Uint8Array.of(0x21, 0x03, ...fill(0x34), 0xab)];
  for (const script of kinds) {
    assert.equal(hex(unpackScript(packScript(script))), hex(script));
    for (const item of [inheritanceResetItem(2), inheritanceTrustedItem(id)]) {
      const coded = encodeInheritanceData(script, root, item);
      assert.equal(coded.length, INHERITANCE_DATA_COINS);
      const nudged = [...coded]; nudged[5] += 1n;
      assert.equal(hex(decodeInheritanceData(coded, root, item)), hex(script));
      for (const [words, which] of [[other, item], [root, inheritanceResetItem(3)], [root, inheritanceTrustedItem(ids[0])]]) assert.equal(decodeInheritanceData(coded, words, which), null);
      assert.equal(decodeInheritanceData(nudged, root, item), null);
      // strangers' coins at some of the places, before the own ones or after (K audit 2026-12-17 I1)
      const crowded = coded.map((amount, i) => (i % 4 === 0 ? [INHERITANCE_DATA_BASE + 77n, amount, INHERITANCE_DATA_BASE + 9n, 5n] : [amount, INHERITANCE_DATA_BASE + 3n]));
      assert.equal(hex(readInheritanceData(crowded, root, item)), hex(script));
      assert.equal(readInheritanceData(coded.map((amount, i) => (i === 2 ? [INHERITANCE_DATA_BASE + 77n] : [amount])), root, item), null);
    }
  }
  assert.equal(encodeInheritanceData(Uint8Array.of(0x51), root, inheritanceResetItem(0)), null);
});
await test("every vault's backup is paid from an address of its own, and another Reset Address most often gets another setup", () => {
  const funds = Array.from({ length: INHERITANCE_RESET_FUNDS + INHERITANCE_GENERATIONS }, (_, n) => inheritanceFund(root, n).address);
  const data = [...inheritanceDataPlaces(root, inheritanceResetItem(1)), ...inheritanceDataPlaces(root, inheritanceTrustedItem(id))].map((place) => place.address);
  assert.equal(funds.length, 1_056);
  assert.equal(new Set(funds).size, funds.length);
  assert.equal(funds[id.place], inheritanceKeyPlace(inheritanceFundKey(root, id.place)).address);
  assert.ok(data.every((address) => !funds.includes(address)));
  const setups = new Set(Array.from({ length: 64 }, (_, n) => inheritanceFirstSetup(Uint8Array.of(0x20, ...fill(n), 0xac))));
  assert.ok(setups.size > 8 && [...setups].every((setup) => setup >= 0 && setup < INHERITANCE_GENERATIONS));
  assert.equal(inheritanceFirstSetup(reset), inheritanceFirstSetup(reset));
});
await test("keys have names of their own on each network (K audit 2026-12-16 MON-1)", () => {
  assert.equal(covenantKeyName("inherit:3:36:owner", "mainnet"), "mainnet:inherit:3:36:owner");
  assert.equal(covenantKeyName("inherit:3:36:owner", "testnet"), "testnet2:inherit:3:36:owner");
  assert.equal(covenantKeyName("vault:1:2:spend", "testnet"), "testnet2:vault:1:2:spend");
  assert.equal(covenantKeyName("waiting:600:0:spend", "testnet"), "waiting:600:0:spend");
  assert.notEqual(hex(inheritanceOwnerKey(root, 3, "mainnet")), hex(inheritanceOwnerKey(root, 3, "testnet")));
  assert.equal(hex(seal.owner), hex(publicKeyOf(key)));
});
await test("each limit at least as long as its months, and every day's address its own", () => {
  for (let months = 1; months <= InheritanceID.maximumMonths; months += 1) {
    const from = new Date(1_797_000_000_000), to = new Date(from);
    to.setUTCMonth(to.getUTCMonth() + months);
    assert.ok(Math.abs(InheritanceID.limitDays(months) - Math.round((to - from) / 86_400_000)) <= 4, `${months} months`);
  }
  const began = Date.now(), addresses = contract.addresses(today, today + 3_652);
  assert.equal(addresses.size, 3_653);
  assert.equal(addresses.get(contract.address(day)), day);
  console.log(`# ten years of addresses in ${((Date.now() - began) / 1000).toFixed(2)} s`);
});

await test("whoever it's left to can put Kaspa on any day's address: the next deposit never ends with theirs (K audit 2026-12-17 I4)", () => {
  const deposit = (held, isTest = false) => inheritanceDepositDay(held, { today: 1_000, whole: 366, isTest });
  assert.equal(deposit({}), 1_366);
  assert.equal(deposit({ 1_001: KAS / 2n }), 1_366);
  assert.equal(deposit({ 1_001: KAS }), 1_366);
  assert.equal(deposit({ 1_001: 5_000n * KAS }), 1_366);
  assert.equal(deposit({ 1_182: 50n * KAS }), 1_366);
  assert.equal(deposit({ 1_300: 50n * KAS }), 1_300);
  assert.equal(deposit({ 1_300: 50n * KAS, 1_001: KAS }), 1_300);
  assert.equal(deposit({ 1_300: 50n * KAS, 1_360: KAS / 4n }), 1_300);
  assert.equal(deposit({ 900: 50n * KAS }), 1_366);
  assert.equal(deposit({ 1_300: 50n * KAS }, true), 1_366);
});
await test("the manager's other pure parts: check in, the newest days, batches, cost, refusals and history", () => {
  assert.ok(inheritanceCanCheckIn({ [today + 3]: KAS }, id) && !inheritanceCanCheckIn({ [today + id.limitDays]: KAS }, id));
  assert.deepEqual(inheritanceNewestDays(id), [today + id.limitDays - 1, today + id.limitDays, today + id.limitDays + 1]);
  assert.deepEqual(inheritanceNewestDays(five), []);
  const specks = Array.from({ length: 10 }, (_, n) => ({ transactionId: "aa".repeat(32), index: n, amountSompi: n < 8 ? 10n * KAS : 1_000n, day }));
  assert.deepEqual(inheritanceBatches(specks).map((batch) => batch.length), [8]);
  assert.deepEqual([inheritanceMostSompi(true), inheritanceMostSompi(false)], [1_430_000_000n, 990_000_000n]);
  const at = Date.now(), past = { id, day: InheritanceClock.days.now(at) - 1 }, ahead = { id, day };
  const placeOf = (address) => ({ "kaspa:past": past, "kaspa:ahead": ahead }[address] ?? null);
  assert.ok(inheritanceHasEnded(past, at) && !inheritanceHasEnded(ahead, at));
  assert.equal(inheritanceRefusal(" Kaspa:Past ", { placeOf }, at), "ended");
  assert.equal(inheritanceRefusal("kaspa:ahead", { placeOf, gone: ["kaspa:ahead"] }, at), null);
  assert.equal(inheritanceRefusal("kaspa:deleted", { placeOf, gone: ["kaspa:deleted"] }, at), "deletedVault");
  assert.equal(inheritanceRefusal("kaspa:other", { placeOf, isGone: (address) => address === "kaspa:other" }, at), "deletedVault");
  assert.equal(inheritanceRefusal("kaspa:nothing", { placeOf }, at), null);
  const dayOf = new Map([[contract.address(day), day], [contract.address(day + 5), day + 5]]);
  const tx = (inputs, outputs) => ({ transaction_id: "AB", block_time: 7, inputs: inputs.map((address) => ({ previous_outpoint_address: address })), outputs: outputs.map(([address, amount]) => ({ script_public_key_address: address, amount })) });
  assert.deepEqual(inheritanceHistoryMove(tx(["kaspa:x"], [[contract.address(day), 5]]), { vault: id.raw, dayOf }), { txId: "ab", vault: id.raw, kind: "received", sompi: 5n, at: 7 });
  assert.equal(inheritanceHistoryMove(tx([contract.address(day)], [[contract.address(day + 5), 5]]), { vault: id.raw, dayOf }).day, day + 5);
  assert.equal(inheritanceHistoryMove(tx([contract.address(day)], [["kaspa:t", 5]]), { vault: id.raw, dayOf, kind: "inheritanceClaimed" }).kind, "claimed");
  assert.equal(inheritanceHistoryMove(tx([contract.address(day)], [["kaspa:t", 5]]), { vault: id.raw, dayOf }).kind, "ended");
});

if (process.argv[2]) {
  // as InheritanceSelfTest writes them, for K's scripts/inheritance_check
  fs.writeFileSync(process.argv[2], JSON.stringify({
    cases: cases.map(({ name, spend }) => ({
      name, id: spend.txId, payload: hex(spend.model.payload), lockTime: Number(spend.model.lockTime),
      outputs: spend.model.outputs.map((output) => ({ value: Number(output.amount), script: hex(output.script) })),
      inputs: spend.model.inputs.map((input, i) => ({ txId: spend.coins[i].transactionId, index: input.index, sequence: Number(input.sequence), sigOps: input.sigOpCount,
        signatureScript: hex(spend.scripts[i]), amount: Number(spend.coins[i].amountSompi), script: hex(spend.lockingScripts?.[i] ?? spend.lockingScript) })),
    })),
  }, null, 1));
}
console.log(`inheritance vault: ${passed} passed`);
