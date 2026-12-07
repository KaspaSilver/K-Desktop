// K cf8b57dd: kUSDT, Trestly and the debit card buy are gone (Trestly is closing down); Receive hands out
// quantum-protected addresses, never one handed out twice on either chain; a cancelled invite (or one gone back to the
// pot) never rings "opened". What stays so old data still reads: a saved "Sent 12.50 kUSDT" row (a plain $ mark), past
// Trestly swaps, the bell's kUSDT rows (open Wallet), the Explorer's kUSDT label on past transactions; an incoming
// token_payment_notice is dropped quietly. Two Receive fixes from testing it: a remembered slot whose address can't be
// worked out yet decides nothing, and two asks at once are taken one at a time.
//
//   node tools/test-ios-cf8b57dd.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { chooseReceiveAddress } from "../ui/spending-discovery.js";
import { QUANTUM_INDEX_BASE } from "../engine/quantum.js";
import { parsePaymentPoolEnvelope } from "../engine/payment-notice.js";
import { explorerKusdt } from "../engine/explorer.js";
import { receiveNotesFor } from "../ui/receive-notes.js";
import { FRESH_SLOT_PURPOSE } from "../ui/receive-waiting.js";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const app = read("ui/app.js"), html = read("index.html"), invites = read("ui/invite-manager.js"), swaps = read("ui/swaps.js");

// MARK: - Receive: quantum-protected

const A = "kaspa:qaccounta", B = "kaspa:qaccountb", Q = QUANTUM_INDEX_BASE;
function receive({ remembered = Q + 4, untouched = true, fresh = Q + 9, derive = (i) => `${A}-${i}`, switchAt = null } = {}) {
  let active = A;
  const calls = { fresh: 0, retired: [], revealed: [] };
  const run = chooseReceiveAddress({
    owner: A, activeAddress: () => active, rememberedIndex: remembered, deriveAt: derive,
    untouched: async () => { if (switchAt === "untouched") active = B; return untouched; },
    freshIndex: async () => { calls.fresh += 1; if (switchAt === "fresh") active = B; return fresh; },
    fallbackAddress: () => `${A}-primary`,
    retire: (i) => calls.retired.push(i), reveal: (i) => calls.revealed.push(i),
  });
  return { run, calls };
}

await test("Receive reuses an untouched quantum pointer, revealed, without taking a new slot", async () => {
  const { run, calls } = receive();
  assert.equal(await run, `${A}-${Q + 4}`);
  assert.deepEqual(calls, { fresh: 0, retired: [], revealed: [Q + 4] });
});

await test("a used quantum pointer: a fresh quantum slot instead", async () => {
  const { run, calls } = receive({ untouched: false });
  assert.equal(await run, `${A}-${Q + 9}`);
  assert.deepEqual(calls, { fresh: 1, retired: [], revealed: [Q + 9] });
});

await test("a regular pointer from before is retired (never handed out again), and a fresh quantum slot taken", async () => {
  const { run, calls } = receive({ remembered: 3 });
  assert.equal(await run, `${A}-${Q + 9}`);
  assert.deepEqual(calls.retired, [3]);
  assert.equal(calls.fresh, 1);
});

await test("a switch while it's decided drops the answer; nothing revealed", async () => {
  for (const switchAt of ["untouched", "fresh"]) {
    const { run, calls } = receive({ switchAt, untouched: switchAt !== "fresh" ? true : false });
    assert.equal(await run, null, switchAt);
    assert.deepEqual(calls.revealed, [], switchAt);
  }
});

await test("a remembered quantum slot whose address can't be worked out yet decides nothing (the QR moved on at every start)", async () => {
  const { run, calls } = receive({ derive: () => null });
  assert.equal(await run, null);
  assert.deepEqual(calls, { fresh: 0, retired: [], revealed: [] });
});

await test("app.js: one pick at a time, in line with the change picks, remembered as the pointer in the same step", () => {
  assert.match(app, /let receivePicks = Promise\.resolve\(\);\nfunction freshReceiveAddress\(options = \{\}\) \{\n\s+const pick = receivePicks\.then\(\(\) => pickReceiveAddress\(options\)\);\n\s+receivePicks = pick\.catch\(\(\) => \{\}\);\n\s+return pick;\n\}/);
  const pick = fnSource(app, "pickReceiveAddress");
  assert.match(pick, /const pick = changeSlotPicks\.then\(async \(\) => \{\n\s+const \{ index \} = await freshQuantumSlotFor\(account\);/);
  assert.match(pick, /localStorage\.setItem\(accountScopedKey\(RECEIVE_INDEX_KEY, owner\), String\(index\)\)/);
  assert.match(pick, /retire: \(index\) => noteHandedOutReceive\(index, owner\),/);
  // the pointer kept only while it's not a send's change and its key was never revealed
  assert.match(pick, /if \(\(claims\?\.get\(chainLocalIndex\(index\)\) \|\| 0\) > Date\.now\(\)\) return false;/);
  assert.match(pick, /if \(isQuantumAddressSpentLocally\(address, owner\)\) return false;/);
  assert.ok(!app.includes("function lowestUnusedRegularIndex("), "no regular recycling for Receive any more");
});

await test("a receive address handed out is noted on both chains", () => {
  const reveal = fnSource(app, "revealWaitingReceiveAddress");
  assert.match(reveal, /\n\s+noteHandedOutReceive\(index, owner\);/);
  assert.doesNotMatch(reveal, /isQuantumIndex\(index\)\) noteHandedOutReceive/);
});

await test("Receive's notes: Kaspa only, quantum-protected; no kUSDT anywhere", () => {
  assert.deepEqual(receiveNotesFor("wallet").notes.map((n) => n.text), [
    "Only Kaspa can be sent here.", "A quantum-resistant address: its key stays hidden until it spends.",
    "It lands in this account and shows in your spending total. Use it for everything except .kachat names.",
  ]);
  for (const screen of ["wallet", "chatting", "spending", "quantum"]) {
    assert.ok(!JSON.stringify(receiveNotesFor(screen)).includes("kUSDT"), screen);
  }
  assert.deepEqual(Object.keys(FRESH_SLOT_PURPOSE), ["swapPayout"]);
});

// MARK: - A cancelled invite never rings "opened"

await test("an invite cancelled or gone back is noted as taken back before it's sent", () => {
  const cancel = invites.indexOf('if (kind === "returned") deps.noteTakenBack?.(spend.txId);');
  assert.ok(cancel > 0 && cancel < invites.indexOf("await deps.submit(spend, kind === \"returned\""), "cancel: before the submit");
  const back = invites.indexOf("deps.noteTakenBack?.(back.txId);");
  assert.ok(back > 0 && back < invites.indexOf('await deps.submit(back, "An invite going back");'), "gone back: before the submit");
  assert.equal((app.match(/noteTakenBack: noteGiftTakenBack,/g) || []).length, 2, "gifts and invites");
});

await test("the push: a gift_opened of a transaction this device sent back says nothing, checked first", () => {
  const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
  sandbox.self = sandbox;
  vm.runInNewContext(read("public/sw-push.js"), sandbox);
  const { notificationFromPush } = sandbox.KaChatPushMap;
  const me = "kaspa:qqme", link = "kaspa:qqlink", opener = "kaspa:qqopener";
  const push = (mirror) => notificationFromPush({ type: "gift_opened", tx_id: "AB12", address: link, taken: "500000000", outputs: [{ address: opener, amount: "500000000" }] }, mirror);
  const base = { account: me, giftLinks: { [link]: "invite" }, names: {} };
  assert.notEqual(push(base).suppress, true, "an opening from someone else still rings");
  assert.equal(push({ ...base, giftTakenBack: ["ab12"] }).suppress, true, "sent back here: quiet");
  assert.match(read("public/sw-push.js"), /if \(sentBack \|\| forAnotherAccount \|\|/);
});

// MARK: - kUSDT gone; old data still reads

await test("a token_payment_notice is still recognised, and dropped quietly", () => {
  assert.deepEqual(parsePaymentPoolEnvelope(JSON.stringify({ type: "token_payment_notice", token: "kusdt", txId: "a".repeat(64), index: 0, amount: "5", address: "kaspa:x" })), { kind: "tokenNotice", notice: null });
  assert.doesNotMatch(app, /handleTokenPaymentNotice|Sent you kUSDT/);
  assert.match(app, /if \(poolEnvelope && !\(poolEnvelope\.kind === "notice" && validPaymentNotice\(poolEnvelope\.notice, engine\.address\)\)\) return;/, "no notification");
});

await test("an old \"Sent 12.50 kUSDT\" row still reads, with a $ mark", () => {
  const ctx = { KAS_UNIT: "KAS" };
  vm.createContext(ctx);
  vm.runInContext(['const LEGACY_TOKEN_SYMBOLS = ["kUSDT"];', fnSource(app, "legacyTokenOfPaymentText"), fnSource(app, "parsePaymentCardParts"), fnSource(app, "legacyTokenPaymentIconHtml"),
    "this.api = { parsePaymentCardParts, legacyTokenPaymentIconHtml };"].join("\n"), ctx);
  const parts = ctx.api.parsePaymentCardParts({ messageType: "payment", text: "Sent 12.50 kUSDT — lunch" });
  assert.equal(parts.amountText, "12.50");
  assert.equal(parts.unit, "kUSDT");
  assert.equal(parts.note, "lunch");
  assert.equal(ctx.api.parsePaymentCardParts({ messageType: "payment", text: "Sent 1.5 KAS" }).token, null);
  assert.match(ctx.api.legacyTokenPaymentIconHtml(46), /class="legacy-token-icon"[^>]*>\$<\/span>/);
  assert.match(read("ui/send-choice.css"), /\.legacy-token-icon \{/);
});

await test("no file of the app imports a kUSDT module, and none is left", () => {
  const files = [];
  const walk = (dir) => { for (const name of readdirSync(join(root, dir))) { const p = join(dir, name); if (statSync(join(root, p)).isDirectory()) walk(p); else if (/\.(js|css|html)$/.test(name)) files.push(p); } };
  walk("ui"); walk("engine"); walk("public");
  for (const file of files) {
    assert.ok(!/kusdt|token-payment-notice/i.test(file), `${file} is gone`);
    assert.doesNotMatch(read(file), /from "[^"]*(kusdt[a-z-]*|token-payment-notice|swap-approval)\.js"/, file);
  }
  assert.doesNotMatch(html, /data-kusdt|data-help-kusdt|trestlyApi/);
});

await test("Wallet: a Kaspa row opening Manage Addresses, no Assets screen; Send is Kaspa or a gift", () => {
  assert.ok(!html.includes("data-wallet-assets-screen"));
  // the hint under the amount since K ea45b47c
  assert.match(html, /<span class="wallet-assets-name">Kaspa<\/span>[\s\S]{0,200}<small class="wallet-assets-hint">Tap to Manage Addresses<\/small>/);
  assert.match(app, /document\.querySelector\("\[data-wallet-assets\]"\)\?\.addEventListener\("click", \(\) => \{ if \(engine\.address\) openSpendingManageScreen\(\); \}\);/);
  const rows = [...read("ui/send-choice.js").matchAll(/\{ id: "(\w+)", iconHtml/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["kaspa", "gift"]);
  const send = fnSource(app, "walletSend");
  assert.match(send, /if \(pick === "gift"\) openSendKaspaModal\(\{ gift: true \}\);\n\s+else if \(pick === "kaspa"\) openSendKaspaModal\(\{\}\);/);
});

await test("Swap and Buy are ChangeNOW's, at once; no card buy", () => {
  assert.match(read("ui/swap-start.js"), /export const WALLET_SWAP_STARTS = Object\.freeze\(\{ other: "swapOther", buy: "buy" \}\);/);
  assert.match(fnSource(app, "walletBuy"), /openBuySell\("buy"\)/);
  assert.match(app, /\{ id: "buy", title: "Buy", icon:/);
  assert.doesNotMatch(app + swaps, /openDebitCardBuy|chooseCardBuyAddress|Buy with Debit Card|Buy Kaspa with Debit Card/);
  const buy = fnSource(app, "openBuyKaspa");
  assert.doesNotMatch(buy, /card/);
});

await test("KaPost tips are always Kaspa: no Tip In", () => {
  assert.doesNotMatch(app, /data-kaposts-tip-in|TIP_IN_|openKaPostKusdtTip/);
  assert.match(app, /\/\/ A tip is always Kaspa \(K cf8b57dd: Tip In and kUSDT tips left with Trestly\)\./);
});

await test("the Explorer: no kUSDT balance row; past kUSDT transactions keep their label and amount", () => {
  const ui = read("ui/explorer.js");
  assert.doesNotMatch(ui, /kusdtUnits|A dollar token on Kaspa/);
  assert.equal(explorerKusdt(2659812n), "2.66 kUSDT");
  assert.equal(explorerKusdt("2659812"), "2.66 kUSDT");
  assert.match(read("engine/explorer.js"), /kusdtTransfer: \{ title: "kUSDT Transfer"/);
});

await test("Delete Account still removes an account's old kUSDT lists", () => {
  const remove = fnSource(app, "removeAccountScopedLocalData");
  assert.match(remove, /if \(key\?\.startsWith\("token_"\) && key\.endsWith\(`_\$\{encoded\}`\)\) \{ try \{ localStorage\.removeItem\(key\); \}/);
});

await test("the bell's old kUSDT rows open Wallet", () => {
  assert.match(app, /\} else if \(notif\.targetKind === "kusdt"\) \{\n[^\n]*\n\s+setActiveAppTab\("wallet"\);\n\s+\} else if/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
