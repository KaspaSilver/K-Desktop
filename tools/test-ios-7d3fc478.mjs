// K 7d3fc478: kUSDT, Trestly and the debit card buy are back as they were (5.5 (59) undone, its invite and Receive
// fixes kept); a chat's Send asks Kaspa, kUSDT or Kaspa Gift - kUSDT waits in the composer as a card once built, the
// gift's link goes into the message field; a gift's Expires is one pill opening its own step; a saved invite spent on
// another device makes Invites read the book's history at once.
//
//   node tools/test-ios-7d3fc478.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createInviteManager } from "../ui/invite-manager.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const app = read("ui/app.js"), html = read("index.html"), gifts = read("ui/gift-screens.js"), kusdt = read("ui/kusdt-screens.js");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

await test("kUSDT is back: its modules, the Assets row with both logos, Send's kUSDT row", () => {
  for (const path of ["ui/kusdt-screens.js", "ui/kusdt-wallet.js", "ui/kusdt-icons.js", "ui/swap-approval.js", "engine/kusdt.js", "engine/kusdt-transfer.js", "kusdt/kusdt_wasm_bg.wasm"]) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path);
  assert.ok(!existsSync(new URL("../ui/send-choice.js", import.meta.url)), "Send's chooser is kusdt-screens.js's again");
  assert.match(html, /<span class="wallet-assets-copy"><span class="wallet-assets-name">Assets<\/span><small class="wallet-assets-hint">Tap to Manage Addresses<\/small><\/span>/);
  assert.match(html, /data-wallet-assets-kaspa><\/span><span data-wallet-assets-kusdt><\/span>/);
  assert.match(kusdt, /title: "Kaspa Gift", subtitle: "A QR code or link anyone can open\. Yours again if they don't\."/);
});

await test("kept from 5.5 (59): a cancelled invite never rings, Receive one pick at a time, handed out on both chains", () => {
  assert.equal((app.match(/noteTakenBack: noteGiftTakenBack,/g) || []).length, 2);
  assert.match(app, /function freshReceiveAddress\(options = \{\}\) \{\n\s+const pick = receivePicks\.then/);
  assert.match(fnSource(app, "revealWaitingReceiveAddress"), /\n\s+noteHandedOutReceive\(index, owner\);/);
});

await test("a chat's Send: Kaspa with the account's whole Kaspa under it, kUSDT, Kaspa Gift", () => {
  const plus = fnSource(app, "composerPlusItems");
  assert.match(plus, /\{ id: "pay", title: "Kaspa", hint: composerKaspaTotalText\(\), picture: KASPA_LOGO_PICTURE, startsGroup: true, showsHint: true, action: \(\) => openPaymentSheet\(\) \}/);
  assert.doesNotMatch(app, /title: "Send Dollars"/);
  const total = fnSource(app, "composerKaspaTotalText");
  assert.match(total, /const chatting = sompiFromUserText\(String\(currentBalanceKas \?\? ""\)\);[\s\S]*chatOnlyActive\(\) \? chatting : walletTotalSompi\(chatting, profileSpendingTotal\.get\(\)\)/);
  assert.match(total, /return composerKaspaLooking \? "Checking…" : "--";/);
  assert.match(fnSource(app, "lookUpComposerKaspa"), /Date\.now\(\) - composerKaspaReadAt < 30_000/, "read at most every 30 s");
  assert.match(app, /lookUpComposerDollars\("\[data-composer-plus\]"\); lookUpComposerKaspa\("\[data-composer-plus\]"\);/);
});

await test("Send > Kaspa Gift: once made, its link goes into the chat's field (or its draft), not its QR screen", () => {
  assert.match(fnSource(app, "openChatGift"), /openSendKaspaModal\(\{ gift: true, onGiftLink: \(url\) => placeGiftLink\(url, conversationId\) \}\)/);
  assert.match(app, /if \(onGiftLink\) onGiftLink\(link\.url\); else openGift\(address, \{ isNew: true \}\);/);
  const place = fnSource(app, "placeGiftLink");
  assert.match(place, /return text \? `\$\{text\}\\n\$\{url\}` : url;/);
  assert.match(place, /if \(activeConversationId === conversationId && field && composerMode === "message" && !editingMessageId\)/);
  assert.match(place, /conversationEntry\.draft = join\(conversationEntry\.draft\);/);
  assert.match(app, /sendKaspaGiftLinkTarget = options\?\.gift && typeof options\.onGiftLink === "function" \? options\.onGiftLink : null;/);
});

await test("Send > kUSDT: built on Review, staged in the composer as a card; Send sends it, then what's typed", () => {
  assert.match(kusdt, /if \(S\.onStage && S\.open && send\.flow\.current === "review" && preparedIsCurrent\(\) && !S\.preparing\) \{/);
  assert.match(kusdt, /send\.swipe\.setEnabled\(!S\.onStage && preparedIsCurrent\(\)/, "never slid in the sheet");
  assert.match(app, /onStage: \(prepared\) => stageChatKusdt\(\{ conversationId, contactAddress, owner, prepared \}\),/);
  assert.match(html, /data-composer-staged-kusdt hidden><\/div>\n\s+<div class="composer-pay-preview" data-composer-pay-preview hidden>/);
  assert.match(app, /if \(!pendingPhotoAttachment && !editingMessageId && stagedKusdtHere\(\)\) \{ void sendStagedKusdt\(\); return; \}/);
  const send = fnSource(app, "sendStagedKusdt");
  assert.match(send, /if \(result\.changed\) \{/);
  assert.match(send, /composer\.requestSubmit\(\)/);
  assert.match(send, /staged\.outcomeUnknown = true;/);
  // shown only in its own chat, for its own account
  assert.match(fnSource(app, "stagedKusdtHere"), /stagedKusdts\.get\(stagedKusdtKey\(engine\.address, activeConversationId\)\)/, "per chat and account since K 7612c310");
  const submit = fnSource(kusdt, "submitStagedKusdt");
  assert.match(submit, /if \(!outcomeUnknown && \(needsRebuild \|\| isReviewStale\(built\)\)\) \{/);
  assert.match(submit, /if \(rebuilt\.fee > built\.fee \|\| rebuilt\.kasToRecipient !== built\.kasToRecipient/);
  assert.match(submit, /wallet\.submit\(built, \{ retryingUnknown: outcomeUnknown \}\)/);
});

await test("a gift's Expires: one pill, its own step of lengths and Choose a Date", () => {
  assert.match(gifts, /\$\{from == null \? "" : pill\("data-gift-from", "From", from\)\}\$\{pill\("data-gift-expires", "Expires", giftExpiryTitle\(\{ lifetime, expiresAt \}\)\)\}/);
  assert.doesNotMatch(gifts, /gift-pills|data-gift-lifetime|function pickGiftDay/);
  const step = fnSource(gifts, "pickGiftExpiry");
  assert.match(step, /title: "Expires", back: "back", cancelTitle: "", continueTitle: "Done"/);
  assert.match(step, /length: \(button\) => \{ picked = \{ lifetime: Number\(button\.dataset\.giftLength\) \}; screen\.close\(\); \}/);
  assert.match(step, /row\('data-step="date"', "Choose a Date", choosingDate\)/);
  assert.match(app, /const picked = await pickGiftExpiry\(\{ lifetime: gift\.lifetime, day: gift\.day \}\);/);
  assert.match(gifts, /You\\'ll find it again in Wallet > Covenants > Kaspa Gifts\./);
});

await test("Invites: a saved invite gone that this browser didn't spend reads the book's history at once", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  let histories = 0;
  const coin = (id) => ({ transactionId: id, index: 0, amountSompi: "2000000000", blockDaaScore: "1" });
  let book = [coin("aa"), coin("bb")];
  const root = new Uint8Array(32).fill(7), own = new Uint8Array(32).fill(9);
  let clock = 1_800_000_000_000;
  const manager = createInviteManager({
    account: () => "kaspa:qowner", root: () => root, ownKey: () => own, scopedKey: (key) => `${key}:kaspa:qowner`,
    utxos: async () => book, history: async () => { histories += 1; return { transactions: [], complete: true }; },
    ownNames: async () => [], log() {},
  }, { storage, now: () => clock });
  const settle = () => new Promise((r) => setTimeout(r, 10));
  manager.load();
  await manager.refresh();
  await settle();
  assert.equal(histories, 1, "the first read of the book looks once");
  clock += 120_000;
  await manager.refresh();
  await settle();
  assert.equal(histories, 1, "nothing gone: no look");
  book = [coin("aa"), coin("bb"), coin("cc")];
  await manager.refresh();
  await settle();
  assert.equal(histories, 1, "one more saved: no look");
  book = [coin("aa"), coin("cc")];
  clock += 30_000;
  await manager.refresh();
  await settle();
  assert.equal(histories, 2, "one gone that this browser didn't spend: looked at once (the daily look already ran)");
  book = [coin("cc")];
  clock += 10_000;
  await manager.refresh();
  await settle();
  assert.equal(histories, 2, "at most once a minute");
  clock += 60_000;
  await manager.refresh();
  await settle();
  assert.equal(histories, 3, "the next minute it looks again, as the last one still hadn't been seen");
});

console.log(`\nios 7d3fc478: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
