// K b4ca4a7b: Gift Requests (engine/gift-request.js, ui/gift-request-manager.js, ui/gift-request-screens.js), checked
// against K's own self-test (KaChat/Utilities/GiftRequestSelfTest.swift), and the second 2026-12-05 audit's fixes.
//
//   node tools/test-ios-b4ca4a7b.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  GiftRequestPot, takesGiftRequests, giftRequestEntry, isGiftRequestRedeem, makeGiftRequestNote, sealGiftRequestNote, openGiftRequestNote,
  parseGiftAskLink, giftAskUrl, trimGiftRequestMessage, cutGiftRequestMessage, activeAskAddress,
  GIFT_REQUEST_MAX_FEE, GIFT_REQUEST_LEAST, GIFT_REQUEST_GAP, GIFT_REQUEST_MAX_PAYLOAD, GIFT_REQUEST_TAGS,
} from "../engine/gift-request.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { hex } from "../engine/kachat-names/codec.js";
import { covenantKind } from "../engine/covenant-reader.js";
import { createGiftRequestManager } from "../ui/gift-request-manager.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

const ownerKey = new Uint8Array(32).fill(0x07), askerKey = new Uint8Array(32).fill(0x09);
const owner = addressOf(schnorr.getPublicKey(ownerKey)), asker = addressOf(schnorr.getPublicKey(askerKey));
const pot = GiftRequestPot.forAddress(owner);
const potAddress = pot.address;

await test("the contract is silverc's, byte for byte (K GiftRequestSelfTest, an owner key of 0x22 bytes)", () => {
  const silverc = "7604030e3147876375b3519c69b4519c690270177600050000000001a569b1b9bf00c378876900d5200000000000000000000000000000000000"
    + "000000000000000000000000000000876900c2b9be0390d00394a26900c20480969800a26975516776048e53bef6876375768201419d75762022"
    + "22222222222222222222222222222222222222222222222222222222222222ac697551676a6868";
  assert.equal(hex(new GiftRequestPot(new Uint8Array(32).fill(0x22)).redeem), silverc);
  assert.ok(isGiftRequestRedeem(pot.redeem));
  assert.equal(pot.ownerAddress, owner);
  assert.match(potAddress, /^kaspa:p/, "a P2SH address");
  assert.equal(GiftRequestPot.forAddress(owner.replace(/^kaspa:/, ""))?.address, potAddress, "a link's bare address finds the same pot");
});

await test("the note: signed by the asker, sealed to the owner, read by the owner only; a forged one is refused", () => {
  const note = makeGiftRequestNote({ pot: potAddress, address: asker, message: "Hi! Just made my account 👋", mark: "0123456789abcdef", key: askerKey });
  const payload = sealGiftRequestNote(note, { owner: pot.owner, senderKey: askerKey });
  assert.equal(new TextDecoder().decode(payload.slice(0, 16)), "kchat:1:giftask:");
  const opened = openGiftRequestNote({ payloadHex: hex(payload), privateKey: ownerKey, pot: potAddress });
  assert.deepEqual(opened, note);
  assert.equal(openGiftRequestNote({ payloadHex: hex(payload), privateKey: askerKey, pot: potAddress }), null, "the asker's key can't open it as the owner");
  assert.equal(openGiftRequestNote({ payloadHex: hex(payload), privateKey: ownerKey, pot: owner }), null, "for another pot: refused");
  // signed by someone else in the asker's name
  const forged = { ...makeGiftRequestNote({ pot: potAddress, address: asker, message: "pls", mark: "0123456789abcdef", key: ownerKey }), a: asker };
  assert.equal(openGiftRequestNote({ payloadHex: hex(sealGiftRequestNote(forged, { owner: pot.owner, senderKey: ownerKey })), privateKey: ownerKey, pot: potAddress }), null);
  // the longest message still fits the fee cap
  const long = sealGiftRequestNote(makeGiftRequestNote({ pot: potAddress, address: asker, message: "👨‍👩‍👧‍👦".repeat(100), mark: "0123456789abcdef", key: askerKey }), { owner: pot.owner, senderKey: askerKey });
  assert.ok(long.length <= GIFT_REQUEST_MAX_PAYLOAD);
  assert.ok(new TextEncoder().encode(trimGiftRequestMessage("é".repeat(400))).length <= 300);
  assert.equal([...trimGiftRequestMessage("a".repeat(150))].length, 100);
  assert.equal(cutGiftRequestMessage("hi there "), "hi there ", "typing keeps a space between words");
});

const coin = (amount, daa = 1_000n, index = 0) => ({ transactionId: "c4".repeat(32), index, amountSompi: BigInt(amount), blockDaaScore: daa, covenantId: null });

await test("a request: the coin back to the pot less at most MAX_FEE, ten minutes old, no key", () => {
  const payload = sealGiftRequestNote(makeGiftRequestNote({ pot: potAddress, address: asker, message: "hi", mark: "0123456789abcdef", key: askerKey }), { owner: pot.owner, senderKey: askerKey });
  const spend = pot.ask({ coin: coin(100_000_000), payload });
  assert.equal(spend.model.inputs.length, 1);
  assert.equal(spend.model.outputs.length, 1);
  assert.equal(hex(spend.model.outputs[0].script), hex(pot.lockingScript), "back to the pot itself");
  assert.ok(spend.fee > 0n && spend.fee <= GIFT_REQUEST_MAX_FEE, `fee ${spend.fee}`);
  assert.equal(spend.model.inputs[0].sequence, GIFT_REQUEST_GAP);
  assert.equal(spend.model.inputs[0].sigOpCount, 0);
  assert.equal(giftRequestEntry(hex(spend.scripts[0])), "ask");
  assert.ok(hex(spend.scripts[0]).startsWith(`04${GIFT_REQUEST_TAGS.ask}`));
  assert.equal(covenantKind({ signatureScripts: [hex(spend.scripts[0])], outputs: [potAddress] }), "giftRequest", "histories and the Explorer call it a Gift Request");
  assert.throws(() => pot.ask({ coin: coin(GIFT_REQUEST_LEAST), payload }), /too small/i, "never below the least");
  assert.equal(takesGiftRequests(coin(GIFT_REQUEST_LEAST + GIFT_REQUEST_MAX_FEE)), true);
  assert.equal(takesGiftRequests(coin(GIFT_REQUEST_LEAST + GIFT_REQUEST_MAX_FEE - 1n)), false);
  assert.equal(takesGiftRequests({ ...coin(500_000_000), covenantId: "ab".repeat(32) }), false, "a covenant's coin isn't the pot's");
});

await test("taking out: the owner's signature, then the tag", () => {
  const spend = pot.takeOut({ coins: [coin(100_000_000, 1n, 0), coin(30_000_000, 1n, 1)], to: owner, key: ownerKey });
  assert.equal(spend.model.outputs.length, 1);
  assert.equal(spend.model.inputs[0].sigOpCount, 1);
  assert.equal(giftRequestEntry(hex(spend.scripts[0])), "takeOut");
  assert.equal(covenantKind({ signatureScripts: [hex(spend.scripts[0])], outputs: [owner] }), "giftRequestTakenOut");
});

await test("the link: share.kdigitalfreedom.app/ask/<address> and kachat://ask/<address>", () => {
  const bare = owner.replace(/^kaspa:/, "");
  assert.equal(giftAskUrl(owner), `https://share.kdigitalfreedom.app/ask/${bare}`);
  assert.deepEqual(parseGiftAskLink(giftAskUrl(owner)), { address: owner });
  assert.deepEqual(parseGiftAskLink(`kachat://ask/${bare}`), { address: owner });
  assert.deepEqual(parseGiftAskLink(`https://kachat.app/ask/${owner}`), { address: owner });
  assert.equal(parseGiftAskLink(`https://share.kdigitalfreedom.app/ask/${bare.slice(0, -1)}x`), null, "a bad checksum");
  assert.equal(parseGiftAskLink("https://share.kdigitalfreedom.app/ask/"), null);
  assert.equal(parseGiftAskLink(`https://evil.example/ask/${bare}`), null);
  assert.equal(activeAskAddress(potAddress), null, "a pot's own address can't be a link's");
});

// MARK: - The manager, with a pretend network

function network() {
  const coins = new Map(), history = new Map(), sent = [];
  let daa = 100_000n;
  return {
    coins, history, sent, setDaa: (v) => { daa = v; },
    deps: (account, key, extra = {}) => {
      const store = new Map();
      return {
        account: () => account, scopedKey: (base) => `${account}:${base}`, privateKey: () => key,
        utxos: async ([address]) => [...(coins.get(address) || [])],
        virtualDaa: async () => daa,
        history: async (address) => ({ transactions: history.get(address) || [], complete: true }),
        submit: async (spend) => { sent.push(spend); return spend.txId; },
        markOwn: () => {}, verifiedUsername: async () => null, isBlocked: () => false, log: () => {},
        ...extra, storage: store,
      };
    },
  };
}
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

await test("asking: a new account's request goes through the pot, once; its own link and a closed pot say so", async () => {
  const net = network();
  const askerManager = createGiftRequestManager(net.deps(asker, askerKey), { storage: memoryStorage(), wait: async () => {} });
  net.coins.set(potAddress, []);
  assert.equal((await askerManager.status(owner)).status, "closed");
  await assert.rejects(askerManager.ask(owner, "hi"), /isn't accepting requests/);
  net.coins.set(potAddress, [coin(200_000_000, 50_000n)]);
  assert.deepEqual(await askerManager.status(owner), { status: "open", readyAt: null });
  assert.equal(await askerManager.isUnused(asker), true);
  const txId = await askerManager.ask(owner, "Hello there");
  assert.equal(net.sent.length, 1);
  assert.equal(net.sent[0].txId, txId);
  assert.equal(giftRequestEntry(hex(net.sent[0].scripts[0])), "ask");
  assert.equal(askerManager.hasAsked(potAddress), true);
  await assert.rejects(askerManager.ask(owner, "again"), /already asked/);
  const ownManager = createGiftRequestManager(net.deps(owner, ownerKey), { storage: memoryStorage(), wait: async () => {} });
  await assert.rejects(ownManager.ask(owner, "me"), /your own gift request link/);
});

await test("asking during the pot's wait: it counts down to its turn, then goes", async () => {
  const net = network();
  let waits = 0;
  net.coins.set(potAddress, [coin(200_000_000, 99_000n)]); // 1,000 DAA old: 5,001 more to go
  const m = createGiftRequestManager(net.deps(asker, askerKey), { storage: memoryStorage(), wait: async () => { waits += 1; net.setDaa(200_000n); } });
  const status = await m.status(owner);
  assert.equal(status.status, "open");
  assert.ok(status.readyAt > Date.now() + 490_000, "about 8 minutes 20 seconds away");
  let heard = [];
  await m.ask(owner, "hi", { onWait: (next) => heard.push(next) });
  assert.ok(waits >= 1 && heard[0] > Date.now() && heard.at(-1) === null);
  assert.equal(net.sent.length, 1);
});

await test("the owner: reads each request, flags who asked before, sets aside the blocked, and merges the pot into one coin", async () => {
  const net = network();
  const note = (address, key, mark, message) => hex(sealGiftRequestNote(makeGiftRequestNote({ pot: potAddress, address, message, mark, key }), { owner: pot.owner, senderKey: key }));
  const third = new Uint8Array(32).fill(0x0b), thirdAddress = addressOf(schnorr.getPublicKey(third));
  const blocked = new Uint8Array(32).fill(0x0c), blockedAddress = addressOf(schnorr.getPublicKey(blocked));
  const askTx = (id, at, payload) => ({ transaction_id: id, block_time: at, is_accepted: true, payload, inputs: [{ previous_outpoint_address: potAddress, signature_script: `04${GIFT_REQUEST_TAGS.ask}4c73${"00".repeat(115)}` }], outputs: [] });
  const now = Date.now();
  net.history.set(potAddress, [
    askTx("aa".repeat(32), now - 60_000, note(asker, askerKey, "1111111111111111", "first")),
    askTx("bb".repeat(32), now - 30_000, note(thirdAddress, third, "1111111111111111", "same phone")),
    askTx("cc".repeat(32), now - 20_000, note(blockedAddress, blocked, "2222222222222222", "spam")),
    { ...askTx("dd".repeat(32), now - 10_000, "6b636861743a"), inputs: [{ previous_outpoint_address: potAddress, signature_script: "00" }] },
  ]);
  net.coins.set(potAddress, [coin(100_000_000, 1n, 0), coin(50_000_000, 1n, 1), coin(500_000, 1n, 2)]);
  let rung = [];
  // each waiting request is a message in its asker's chat since K cbf88b2d (onWaiting), no bell row
  const m = createGiftRequestManager(net.deps(owner, ownerKey, { isBlocked: (a) => a === blockedAddress, onWaiting: (list) => { rung = list.map((r) => r.id); } }), { storage: memoryStorage(), wait: async () => {} });
  await m.refresh({ force: true });
  assert.equal(m.requests().length, 3, "the one that isn't a request is left out");
  assert.equal(m.potSompi(), 150_500_000n);
  assert.equal(m.isTaking(), true);
  const [byId] = [Object.fromEntries(m.requests().map((r) => [r.id, r]))];
  assert.equal(byId["aa".repeat(32)].message, "first");
  assert.equal(byId["aa".repeat(32)].askedBefore, false);
  assert.equal(byId["bb".repeat(32)].askedBefore, true, "the same phone asked before");
  assert.equal(byId["cc".repeat(32)].answer.kind, "ignored", "someone blocked is set aside");
  assert.deepEqual(rung.sort(), ["aa".repeat(32), "bb".repeat(32)].sort(), "the blocked one never rings");
  assert.equal(byId["aa".repeat(32)].isNewAccount, true);
  // two coins that can each take a request, for a pot kept as up to three (K cbf88b2d): left alone
  assert.equal(net.sent.length, 0);
  // answers, and deleting one keeps it out for good
  m.answer("aa".repeat(32), { kind: "gifted", sompi: "0", txId: "ee".repeat(32) });
  assert.equal(m.gifted().length, 1);
  m.clearIgnored();
  assert.equal(m.ignored().length, 0);
  await m.refresh({ force: true });
  assert.equal(m.requests().some((r) => r.id === "cc".repeat(32)), false, "a deleted request isn't read again");
  assert.equal(m.registeredPot(), potAddress, "once the pot held Kaspa, it's what the push registration sends");
});

await test("a pending request goes out later, and goes with its account", async () => {
  const net = network();
  const storage = memoryStorage();
  storage.setItem("kachat-gift-request-pending-v1", JSON.stringify({ account: asker, owner, message: "later", since: Date.now() }));
  net.coins.set(potAddress, [coin(200_000_000, 1n)]);
  const m = createGiftRequestManager(net.deps(asker, askerKey), { storage, wait: async () => {} });
  // resumed through the countdown since K 1e8a5e22: prepared again, then started
  const request = await m.resumePending();
  assert.ok(request, "prepared again");
  const sentId = await m.start(request);
  assert.ok(sentId && net.sent.length === 1);
  assert.equal(storage.getItem("kachat-gift-request-pending-v1"), null, "the old single key moved");
  assert.equal(m.pending(), null, "sent: nothing waits");
  // per account (K audit 2026-12-06 L8); gone when the account is deleted from this browser
  storage.setItem(`kachat-gift-request-pending-v2:${asker.toLowerCase()}`, JSON.stringify({ account: asker, owner, message: "x", since: Date.now() }));
  m.forgetAccount(asker);
  assert.equal(m.pending(), null);
});

// MARK: - Wired into K

await test("Kaspa Gifts opens on its choices, Gift Requests among them; links, the guide, pushes and the bell know requests", () => {
  const app = read("ui/app.js"), gifts = read("ui/gift-screens.js"), sw = read("public/sw-push.js"), push = read("ui/web-push-core.js");
  assert.match(gifts, /row\("requests", HAND, "Share Your Referral Link"/);
  assert.match(gifts, /title: "Kaspa Gifts"/); // the gifts given, under Covenants since K 52d9b709
  assert.match(app, /if \(link\.kind === "giftAsk"\) \{ closeOpenSheets\(\); openGiftAsk\(link\.address\); return; \}/);
  assert.match(app, /<small>New to K\? Ask them for a gift\.<\/small>/);
  assert.match(app, /if \(internal\.kind === "giftAsk"\) return "Gift request link";/);
  assert.match(app, /const ask = \/\^#ask\\\/\(\[\^\/\?#\]\*\)\\\/\?\$\/i\.exec/);
  assert.match(app, /if \(gift\.ask\) \{ if \(!openGiftAsk\(gift\.parsed\.address, \{ onDone, brandNew: !setupGuideIsImportRun \}\)\) then\(\); \}/);
  assert.match(app, /giftRequestPots: \(\(\) => \{/);
  assert.match(push, /gift_request_pots: cappedUnique\(/);
  assert.match(sw, /if \(type === "gift_request"\) \{/);
  // with its transaction since audit 2026-12-07 M2: the click opens the asker's chat
  assert.match(sw, /out\.options\.data\.route = \{ kind: "giftRequests", txId: lower\(p\.tx_id\) \};/);
  // no bell row for a request since K cbf88b2d: it's a chat; the rows older builds filed go
  assert.match(app, /String\(n\.id \|\| ""\)\.startsWith\("giftask-"\)/);
  // a request's bell row opens the asker's chat since audit 2026-12-07 M2
  assert.match(app, /\} else if \(notif\.targetKind === "giftRequests"\) \{\n\s+void openGiftRequestChat\(notif\.targetId\);/);
  assert.match(read("engine/explorer.js"), /giftRequest: \{ title: "Gift Request"/);
});

await test("audit 2026-12-05-2: the chess promotion is a sheet again; panels dim what can't be done; questions are dialogs", () => {
  const app = read("ui/app.js"), menu = read("ui/action-menu.js"), dialogs = read("ui/dialogs.js");
  assert.match(app, /function dismissChessPromo\(\)/);
  assert.match(app, /btn\.textContent = Chess\.PIECE_GLYPHS\[t\];/);
  assert.match(menu, /if \(item\?\.disabled\) return;/);
  assert.match(menu, /role="dialog" aria-modal="true" aria-labelledby="action-menu-question"/);
  assert.match(dialogs, /disabled: Boolean\(option\.disabled\),/);
  assert.match(app, /title: "Create group", note: feeLine\.trim\(\)/);
  assert.match(read("ui/portfolio.js"), /const what = `\$\{typeName\} · \$\{fmtKas\(tx\.amountKas\)\} · \$\{fmtDate\(tx\.timestamp\)\}`;/);
  assert.match(app, /footer: lastSweepFailed \? "K is having trouble syncing right now\./);
});

console.log(`ios b4ca4a7b: ${passed} passed${failed ? `, ${failed} failed` : ""}`);
if (failed) process.exit(1);
