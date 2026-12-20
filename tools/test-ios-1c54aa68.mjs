// K 1c54aa68 (seven whole-app audits, 2026-12-10): what Desktop took from it. Static checks of the wiring; the logic
// has its own tests (test-media-privacy, test-payment-storage-mass, test-room-deletes, ...).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const css = read("ui/styles.css");
const tests = [];
const test = (name, run) => tests.push([name, run]);

test("Delete Account shows the account's Total Balance, a REST-only zero as Couldn't check", () => {
  assert.match(app, /withBalance: true/);
  assert.match(app, /async function readDeleteAccountTotal\(accountAddress\)/);
  assert.match(app, /if \(total === 0n \|\| addresses\.length > 200\) throw new Error\("No Kaspa node answered"\)/);
  assert.match(app, /value\.textContent = "Couldn't check"/);
  assert.match(css, /\.delete-account-balance \{/);
});
test("reply quotes come from the stored original, else name nobody (1:1, groups, mentions-only)", () => {
  assert.match(app, /const original = oneToOneMessageByTxid\(conversationEntry, replyEnvelope\.replyToId\);/);
  assert.match(app, /"Original message not loaded"/);
  assert.match(app, /function groupReplyQuote\(groupId, reply\)/);
  assert.match(app, /const original = groupMessageByKey\(groupId, reply\.replyToId\);\n  return Boolean\(original && /);
  assert.match(app, /!isReplyToMyGroupMessage\(text, groupId\)/);
});
test("Change Chatting Address carries the seed's spending data, then Discovers", () => {
  assert.match(app, /carrySpendingData\(previousAddress, engine\.address\);/);
  assert.match(app, /function carrySpendingData\(from, to\)/);
  assert.match(app, /for \(const key of \[RECEIVE_WAITING_KEY, RECEIVE_HANDED_OUT_KEY\]\)/);
});
test("swaps with other cryptos: mainnet only, never a kaspatest: payout or refund", () => {
  assert.match(read("ui/swap-start.js"), /testnet \? null : \{ id: "other"/);
  assert.match(read("ui/swaps.js"), /if \(IS_TESTNET \|\| kaspaSide\.some/);
});
test("a typed fee past 1 KAS asks Use a High Fee?", () => {
  assert.match(read("ui/send-steps.js"), /if \(sompi > HIGH_FEE_SOMPI && !\(await confirmDialog\(\{\n\s*title: "Use a High Fee\?"/);
  for (const name of ["commitSendKaspaCustomFee", "commitTipCustomFee", "commitPaymentCustomFee"]) assert.match(app, new RegExp(`async function ${name}\\(\\)[\\s\\S]{0,400}walletFeeAllowed`), name);
});
test(".kachat change under 0.2 KAS stays when its storage mass allows", () => {
  assert.match(read("engine/kachat-names/builder.js"), /if \(m != null && BigInt\(m\) <= MAX_CHANGE_STORAGE_MASS\) withChange = true;/);
});
test("a tip's memo is sealed with the sender's key, readable from the seed", () => {
  assert.match(read("engine/index.js"), /sealPaymentRecord\(\{ receiver, note, amountSompi, encryptMessage: \(address, text\) => this\.sealForPeer\(address, text\) \}\)/);
  // today's way, when the chat isn't quantum-safe, is still sealed with the sender's key (K 4e2f96c6 sealForPeer)
  assert.match(read("engine/index.js"), /return encryptKasiaContextualMessage\(address, clearText, this\.privateKeyHex\);/);
});
test("own gift link's Take It Back asks; a gift screen backs off and rests while hidden", () => {
  const gifts = read("ui/gift-screens.js");
  assert.match(gifts, /if \(isOwn\) \{\n\s*const answer = await askInPanel\(\{\n\s*title: "Take This Gift Back\?"/);
  assert.match(gifts, /Math\.min\(60, looks < 10 \? 3 : looks \* 2\) \* 1000/);
});
test("Edit KaChat Profile: a failed read is Try Again, never blank fields to save", () => {
  const names = read("ui/kachat-names-live.js");
  assert.match(names, /readFailed = true;\n\s*renderBody\(\);\n\s*return;/);
  assert.match(names, /data-kl-profile-retry/);
  assert.match(names, /Couldn't load usernames/);
});
test("the chatting address picker: a failed balance read says so and doesn't move on", () => {
  assert.match(app, /Couldn't check these addresses' balances/);
});
test("a claim that kept running shows its progress, not Failed; offers use a fresh DAA score", () => {
  assert.match(read("ui/kachat-names-live.js"), /const kept = !closed \? \[\.\.\.\(rt\.actions\.pending \|\| \[\]\)\]\.reverse\(\)/);
  assert.match(read("engine/kachat-names/actions.js"), /if \(daa == null\) return null;/);
});
test("Portfolio lives in IndexedDB, moved over from localStorage once", () => {
  const portfolio = read("ui/portfolio.js");
  assert.match(portfolio, /chatStorageSetSync\(deps\.accountScopedKey\(PORTFOLIO_KEY\), JSON\.stringify\(state\)\)/);
  assert.match(portfolio, /if \(chatStorageGetSync\(key\) === legacy\) localStorage\.removeItem\(key\);/);
  assert.match(app, /DELETED_GROUP_MESSAGES_KEY, "kachat-portfolios-v1"\]/);
});
test("group and room drafts are saved as you type", () => {
  assert.match(app, /function scheduleGroupDraftSave\(\)/);
  assert.match(read("ui/broadcasts.js"), /function scheduleRoomDraftSave\(\)/);
});
test("chess boards read left to right; testnet has no price; Desktop's banner named", () => {
  assert.match(css, /\.chess-board-frame, \.chess-files, \.chess-ranks, \.chess-mid, \.chess-board, \.chess-thumb-board \{ direction: ltr; \}/);
  assert.match(app, /if \(!IS_TESTNET\) fetchKasPrice\(selectedCurrency\)/);
  assert.match(app, /click the backup banner at the top of the window/);
});
test("reply previews cut on graphemes, a Nextcloud share quoted by its caption", () => {
  assert.match(app, /function cutGraphemes\(text, max\)/);
  assert.match(app, /function nextcloudSharePreviewLabel\(text\)/);
  assert.match(app, /return cutGraphemes\(nextcloudSharePreviewLabel\(message\.text\) \?\? String\(message\.text \|\| ""\), REPLY_PREVIEW_MAX_LENGTH\);/);
});
test("Reply and React wait for a transaction id", () => {
  assert.match(app, /function hasChainTxid\(message\)/);
  assert.match(app, /onReply: giftRow \|\| !hasChainTxid\(message\) \? null/);
});
test("a group invite's Reject asks, Accept opens the group", () => {
  assert.match(app, /title: "Reject This Invite\?"/);
  assert.match(app, /openGroupChat\(groupId\);/);
});
test("failed reads look failed: the Posts feed and a room", () => {
  assert.match(read("ui/kaposts.js"), /Couldn't load posts/);
  assert.match(read("ui/broadcasts.js"), /Couldn't load messages/);
});
test("a gift opening is Returned only when its largest output pays the giver", () => {
  assert.match(read("engine/covenant-reader.js"), /returned = paysGiver\(rows\[largest\]\.address\);/);
});
test("KaPost mentions once per x-only key; an early group edit kept; unknown-outcome coins kept a day", () => {
  assert.ok((read("engine/kaposts.js").match(/const mentions = cleanMentions\(engine, /g) || []).length >= 5, "post, reply, edit, poll, scheduled");
  assert.match(app, /if \(!target\) \{ applyGroupEdit\(decoded\.groupId, editEnvelope\.targetTxId/);
  assert.match(read("engine/transactions.js"), /const UNKNOWN_OUTCOME_HOLD_MS = 24 \* 60 \* 60 \* 1000;/);
});
test("no Nextcloud voice upload is left to fail (K fda98c49 retired the question with it)", () => {
  assert.equal((app.match(/title: "Send on Chain Instead\?"/g) || []).length, 0);
});
test("Combine Coins doesn't mark its own coins as an unknown send", () => {
  assert.match(read("engine/kusdt-transfer.js"), /marksUnknownOutcome: prepared\.kind !== "combine"/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.message}`); }
}
console.log(failed ? `${failed} of ${tests.length} failed` : `ios-1c54aa68: ${tests.length} passed`);
if (failed) process.exit(1);
