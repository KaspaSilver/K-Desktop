// Kaspa Gifts (K 7d1617b9): the contract byte for byte, the link, and what becomes of a gift. K's scripts/kaspa_gift_check
// runs the same transactions through Kaspa's own script engine: write them with `node tools/test-kaspa-gift.mjs out.json`.
import assert from "node:assert/strict";
import fs from "node:fs";
import { KaspaGift, KaspaGiftLink, parseGiftLink, giftLinkPreview, giftEntryOf, parseGiftNote, giftNoteText, freeGiftExpiry, GIFT_FIRST_SLOT } from "../engine/kaspa-gift.js";
import { publicKeyOf, covenantRootFromSeed } from "../engine/contract-spend.js";
import { covenantWork } from "../engine/covenant-work.js";
import { addressOf } from "../engine/kachat-names/registry-state.js";
import { hex } from "../engine/kachat-names/codec.js";
import { parsePaymentPoolEnvelope } from "../engine/payment-notice.js";
import { covenantKind, fundedCovenantKind, setOwnCovenants } from "../engine/covenant-reader.js";
import { historyKind, transactionsFromIndexedPage, TX_KINDS } from "../engine/explorer.js";
import { createGiftManager } from "../ui/gift-manager.js";

let passed = 0;
const test = async (name, run) => { await run(); passed += 1; };
const fill = (n, length = 32) => new Uint8Array(length).fill(n);
const keys = [fill(7), fill(9)], pubs = keys.map(publicKeyOf), addresses = pubs.map((key) => addressOf(key));
const END = 1_800_000_000_000;
const gift = new KaspaGift(pubs[0], pubs[1], END);
const coins = [5n, 2n].map((kas, index) => ({ transactionId: "ab".repeat(32), index, amountSompi: kas * 100_000_000n }));

await test("the script is silverc's own", () => {
  assert.equal(hex(new KaspaGift(fill(0x11), fill(0x22), END).redeem), "76042426ad45876375768201419d7576201111111111111111111111111111111111111111111111111111111111111111ac6975516776045e85493e876375768201419d750600505c18a30176050088526a74a269b076202222222222222222222222222222222222222222222222222222222222222222ac697551676a6868");
  assert.throws(() => new KaspaGift(pubs[0], pubs[0], END));
  assert.throws(() => new KaspaGift(pubs[0], pubs[1], 2 ** 47));
  assert.equal(gift.senderAddress, addresses[1]);
});
await test("spends: version 0, the fee out of the gift, a lock time only to take it back", () => {
  const open = gift.spend("open", { coins, to: addresses[0], key: keys[0] }), back = gift.spend("takeBack", { coins, to: addresses[1], key: keys[1] });
  assert.deepEqual([open.model.version, open.model.lockTime, back.model.lockTime], [0, 0n, BigInt(END)]);
  assert.equal(open.model.outputs[0].amount + open.fee, 700_000_000n);
  assert.match(hex(open.scripts[0]), /^41[0-9a-f]{128}01042426ad454c80/);
  const spent = (spend) => ({ inputs: [{ previous_outpoint_address: gift.address, signature_script: hex(spend.scripts[0]) }] });
  assert.deepEqual([giftEntryOf(spent(open), gift.address), giftEntryOf(spent(back), gift.address), giftEntryOf(spent(open), "kaspa:other")], ["open", "takeBack", null]);
  assert.throws(() => gift.spend("open", { coins: [{ ...coins[0], amountSompi: 200_000n }], to: addresses[0], key: keys[0] }), /network fee/);
});
await test("the link carries everything, after the #, and nothing that shows a message shows it", () => {
  const link = KaspaGiftLink.own(covenantRootFromSeed(fill(3, 64)), pubs[1], END), read = parseGiftLink(link.url);
  assert.equal(read.gift.address, link.gift.address);
  assert.deepEqual(read.claimKey, link.claimKey);
  assert.equal(parseGiftLink(`kachat://gift/open#${link.code}`).gift.address, link.gift.address);
  for (const bad of ["abc", `https://share.kdigitalfreedom.app/gift/open?${link.code}`, `https://evil.com/gift/open#${link.code}`, `https://share.kdigitalfreedom.app:a@evil.com/gift/open#${link.code}`]) assert.equal(parseGiftLink(bad), null);
  assert.equal(giftLinkPreview(`Open this: ${link.url}`), "🎁 Kaspa gift");
  assert.equal(giftLinkPreview(link.url, { sentYou: true }), "🎁 Sent you a Kaspa gift");
  assert.equal(giftLinkPreview("hi"), null);
  const app = fs.readFileSync(new URL("../ui/app.js", import.meta.url), "utf8"), rooms = fs.readFileSync(new URL("../ui/broadcasts.js", import.meta.url), "utf8");
  assert.match(app, /function webLinkPreviewLabel\(text\) \{\n\s*const gift = giftLinkPreview\(text\);/);
  assert.match(app, /const linkSafe = \(text\) => giftLinkPreview\(text\) \|\|/);
  assert.match(app, /replyToPreview: giftLinkPreview\(parsed\.replyToPreview\) \|\|/);
  assert.match(app, /if \(hasGiftLink\(asReply\?\.text \?\? message\.text\)\) return giftLinkPreview/);
  assert.match(rooms, /const gift = giftLinkPreview\(reply \? reply\.text : content\);/);
});
await test("the note to oneself is read only whole, and never shows", () => {
  const note = { address: gift.address, amountSompi: 500_000_000n, expiresAt: END, txId: "ab".repeat(32) };
  assert.deepEqual(parseGiftNote(giftNoteText(note)), note);
  assert.equal(giftNoteText(note), `{"type":"kaspa_gift_link","address":"${gift.address}","amountSompi":500000000,"expiresAt":${END},"txId":"${"ab".repeat(32)}"}`);
  for (const bad of ["hi", '{"type":"reply"}', '{"type":"kaspa_gift_link"}']) assert.equal(parseGiftNote(bad), null);
  assert.equal(parsePaymentPoolEnvelope('{"type":"kaspa_gift_link"}').kind, "giftNote");
});
await test("a gift ends on a whole hour, so the words find it", () => {
  const at = freeGiftExpiry(END + 1, [END + 3_600_000, END + 3_600_001, END + 3_600_003]);
  assert.equal(at, END + 3_600_002);
  const root = fill(4), rows = new Map(covenantWork("giftAddresses", { root, sender: pubs[1], from: GIFT_FIRST_SLOT, to: GIFT_FIRST_SLOT + 7_200_000 }));
  assert.equal(rows.size, 12);
  assert.equal(rows.get(KaspaGiftLink.own(root, pubs[1], GIFT_FIRST_SLOT + 3_600_002).gift.address), GIFT_FIRST_SLOT + 3_600_002);
});

await test("histories and the Explorer name a gift: anyone's once it's spent, one's own before (K 77cb89a5)", () => {
  const kind = (spend, to) => covenantKind({ signatureScripts: spend.scripts.map(hex), outputs: [to] });
  const open = gift.spend("open", { coins, to: addresses[0], key: keys[0] });
  assert.equal(kind(open, addresses[0]), "giftOpened");
  assert.equal(kind(open, addresses[1]), "giftReturned"); // the giver opened their own link
  assert.equal(kind(gift.spend("takeBack", { coins, to: addresses[1], key: keys[1] }), addresses[1]), "giftReturned");
  assert.equal(fundedCovenantKind(hex(open.scripts[0])), "giftSent");
  for (const script of ["41".repeat(250), `41${"ab".repeat(65)}`, "zz".repeat(250)]) assert.equal(covenantKind({ signatureScripts: [script] }), null);
  const sent = { transaction_id: "01", inputs: [{ previous_outpoint_address: addresses[1], signature_script: `41${"ab".repeat(65)}` }], outputs: [{ script_public_key_address: gift.address }] };
  const opened = { transaction_id: "02", inputs: [{ previous_outpoint_address: gift.address, signature_script: hex(open.scripts[0]) }], outputs: [{ script_public_key_address: addresses[0] }] };
  assert.equal(historyKind(sent, { isOutgoing: true }).title, "Sent");
  setOwnCovenants("gifts", [gift.address]);
  assert.deepEqual([historyKind(sent, { isOutgoing: true }).title, historyKind(sent, { isOutgoing: true }).icon], ["Kaspa Gift Sent", "gift"]);
  setOwnCovenants("gifts", []);
  assert.equal(historyKind(opened, { isOutgoing: false }).title, "Kaspa Gift Opened");
  assert.deepEqual(transactionsFromIndexedPage([opened, sent], {}).map((tx) => tx.kind), ["giftOpened", "giftSent"]);
  const icons = fs.readFileSync(new URL("../ui/explorer.js", import.meta.url), "utf8");
  for (const { icon } of Object.values(TX_KINDS)) assert.match(icons, new RegExp(`\\n  ${icon}: svg\\(`));
});

// --- The manager -------------------------------------------------------------------------------------------------
function world({ at = GIFT_FIRST_SLOT + 1000 } = {}) {
  const store = new Map(), w = { at, account: addresses[1], coins: [], history: [], complete: true, sent: [], notes: [], bells: [], noteFails: false, submitFails: null, found: [] };
  w.storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  w.make = () => createGiftManager({
    account: () => w.account, ownKey: () => pubs[addresses.indexOf(w.account)], root: () => fill(4), privateKey: () => keys[addresses.indexOf(w.account)], scopedKey: (key) => `${w.account}:${key}`,
    readCoins: async (list) => w.coins.filter((coin) => list.includes(coin.address)), history: async () => ({ transactions: w.history, complete: w.complete }),
    submit: async (spend) => { if (w.submitFails) throw w.submitFails; w.sent.push(spend); w.coins = []; }, sendNote: async (text) => { if (w.noteFails) throw new Error("no Kaspa"); w.notes.push(text); },
    recordBack: (row) => w.bells.push(row), findAddresses: async () => w.found,
  }, { storage: w.storage, now: () => w.at, wait: () => new Promise(() => {}) });
  w.manager = w.make();
  w.put = (address, amountSompi = 500_000_000n) => { w.coins = [{ transactionId: "cd".repeat(32), index: 0, amountSompi, address, hasCovenant: false }]; };
  return w;
}
const DAY = 86_400_000;
await test("given: saved before it leaves, listed, noted once there's Kaspa for it, and back by itself", async () => {
  const w = world(), draft = w.manager.draft(w.at + DAY);
  w.manager.willSend(draft, 500_000_000n);
  assert.equal(w.make().given(draft.address).amountSompi, 500_000_000n);
  assert.equal(w.manager.sent().length, 0); // its Kaspa hasn't left
  w.noteFails = true;
  w.manager.didSend(draft, "AB".repeat(32));
  w.put(draft.address);
  await w.manager.run();
  assert.deepEqual(w.manager.state(draft.address), { kind: "waiting", sompi: 500_000_000n });
  assert.deepEqual([w.manager.sent().length, w.manager.lockedSompi(), w.manager.given(draft.address).isNoted], [1, 500_000_000n, false]);
  w.noteFails = false;
  await w.manager.run(); await w.manager.run();
  assert.equal(w.notes.length, 1);
  w.at = draft.expiresAt + 60_000;
  await w.manager.run();
  assert.equal(w.sent.length, 0); // the network's clock runs a little behind
  w.at = draft.expiresAt + 200_000;
  await w.manager.run();
  assert.equal(w.sent[0].model.lockTime, BigInt(draft.expiresAt));
  assert.equal(w.manager.state(draft.address).kind, "returned");
  // what the chain says of it, filed for good
  w.at += 100_000;
  w.history = [{ is_accepted: true, block_time: w.at, inputs: [{ previous_outpoint_address: draft.address, previous_outpoint_amount: "500000000", signature_script: hex(w.sent[0].scripts[0]) }], outputs: [{ script_public_key_address: w.account }] }];
  await w.manager.run();
  assert.deepEqual([w.bells.length, w.manager.lockedSompi(), w.make().state(draft.address).kind], [1, 0n, "returned"]);
});
await test("a send whose answer was lost: kept when it's there, dropped after a day and two looks when not", async () => {
  const w = world(), lost = w.manager.draft(w.at + DAY);
  w.manager.willSend(lost, 300_000_000n);
  w.manager.didLose(lost);
  w.put(lost.address, 300_000_000n);
  await w.manager.run();
  assert.equal(w.manager.given(lost.address).txId, "cd".repeat(32));
  const v = world(), gone = v.manager.draft(v.at + 5 * DAY);
  v.manager.willSend(gone, 300_000_000n);
  await v.manager.run();
  v.at += 2 * DAY;
  await v.manager.run();
  assert.ok(v.manager.given(gone.address));
  await v.manager.run();
  assert.equal(v.manager.given(gone.address), null);
});
await test("opening someone's: to this account, and whose it was is the chain's word", async () => {
  const w = world(), link = KaspaGiftLink.own(fill(5), pubs[0], GIFT_FIRST_SLOT + DAY), { address } = link.gift;
  await assert.rejects(w.manager.open(link), /isn't there any more/);
  w.put(address);
  await w.manager.open(link);
  assert.equal(addressOf(w.sent[0].model.outputs[0].script.slice(1, 33)), w.account);
  assert.deepEqual([w.manager.state(address).kind, w.manager.wasOpenedHere(address)], ["opened", true]);
  // someone else's transaction won
  w.at += 100_000;
  w.history = [{ block_time: w.at, inputs: [{ previous_outpoint_address: address, previous_outpoint_amount: "500000000", signature_script: hex(w.sent[0].scripts[0]) }], outputs: [{ script_public_key_address: "kaspa:qsomeoneelse" }] }];
  await w.manager.refresh(link.gift);
  assert.equal(w.manager.wasOpenedHere(address), false);
  assert.equal(w.manager.sent().length, 0);
});
await test("another device's gifts: found from the words once, or from their note; a forged one isn't", async () => {
  const w = world(), other = KaspaGiftLink.own(fill(4), pubs[1], GIFT_FIRST_SLOT + DAY);
  w.found = [[other.gift.address, other.expiresAt]];
  w.put(other.gift.address);
  await w.manager.run();
  assert.equal(w.manager.given(other.gift.address).expiresAt, other.expiresAt);
  const v = world(), noted = KaspaGiftLink.own(fill(4), pubs[1], GIFT_FIRST_SLOT + 2 * DAY);
  v.manager.noteOwn({ address: "kaspa:pforged", amountSompi: 1n, expiresAt: noted.expiresAt, txId: "" }, 1);
  assert.equal(v.manager.hasAny(), false);
  v.manager.noteOwn({ address: noted.gift.address, amountSompi: 1n, expiresAt: noted.expiresAt, txId: "ab" }, 1);
  assert.equal(v.manager.given(noted.gift.address).isNoted, true);
});
await test("another tab's gift isn't written over, and another account starts from its own", async () => {
  const w = world(), other = w.make(), one = w.manager.draft(w.at + DAY), two = other.draft(w.at + 2 * DAY);
  w.manager.willSend(one, 1n); other.willSend(two, 1n); w.manager.didSend(one, "ab");
  assert.ok(w.make().given(one.address) && w.make().given(two.address));
  w.account = addresses[0];
  assert.equal(w.manager.hasAny(), false);
});

if (process.argv[2]) {
  const link = KaspaGiftLink.own(keys[0], pubs[1], END);
  const cases = [["open", gift, "open", addresses[0], keys[0]], ["takeBack", gift, "takeBack", addresses[1], keys[1]], ["openByOther", gift, "open", addresses[1], keys[1]], ["openByLink", link.gift, "open", addresses[0], parseGiftLink(link.url).claimKey]];
  fs.writeFileSync(process.argv[2], JSON.stringify(cases.map(([name, of, entry, to, key]) => {
    const spend = of.spend(entry, { coins, to, key });
    return {
      name, lockTime: Number(spend.model.lockTime), script: hex(of.lockingScript), id: spend.txId, outputs: spend.model.outputs.map((output) => ({ value: Number(output.amount), script: hex(output.script) })),
      inputs: spend.model.inputs.map((input, i) => ({ txId: coins[i].transactionId, index: input.index, sequence: Number(input.sequence), sigOps: input.sigOpCount, signatureScript: hex(spend.scripts[i]), amount: Number(coins[i].amountSompi) })),
    };
  })));
}
console.log(`kaspa gift: ${passed} passed`);
