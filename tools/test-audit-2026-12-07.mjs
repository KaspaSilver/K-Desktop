// Audit 2026-12-07 (AUDIT_2026-12-07.md): the fixes, checked. Behaviour where a piece runs on its own (normalizeMessage,
// the history reader's `truncated`, the chain reader's shared reads, the group dedupe), the wiring elsewhere.
//
//   node tools/test-audit-2026-12-07.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeMessage } from "../engine/conversations.js";
import { fetchAddressHistoryResult } from "../ui/address-history.js";
import { createChainHistory } from "../engine/chain-history.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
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
const app = read("ui/app.js");

// MARK: - High

await test("H1: a message's edit (and blockTime, nodeOnlyConfirmed) survives a reload; the sent cursor too", () => {
  const kept = normalizeMessage({ id: "m1", text: "hello", direction: "incoming", edit: { text: "hi", at: 5, status: "sent" }, blockTime: 1234, nodeOnlyConfirmed: true, chatPayment: true }, "c1");
  assert.deepEqual(kept.edit, { text: "hi", at: 5, status: "sent" });
  assert.equal(kept.blockTime, 1234);
  assert.equal(kept.nodeOnlyConfirmed, true);
  assert.equal(kept.chatPayment, true);
  const plain = normalizeMessage({ id: "m2", text: "x", edit: { at: 1 } }, "c1");
  assert.equal("edit" in plain, false, "an edit with no text isn't one");
  assert.match(app, /sentCursor: Number\(conversationEntry\?\.sync\?\.sentCursor \|\| 0\),/);
});

await test("H2: every read the message sweep waits on ends", () => {
  const sync = read("engine/sync.js");
  assert.equal((sync.match(/signal: timeoutSignal\(SYNC_READ_TIMEOUT_MS\)/g) || []).length, 7);
  assert.match(sync, /const SYNC_READ_TIMEOUT_MS = 20_000;/);
  assert.equal((read("engine/group-indexer.js").match(/signal: readTimeout\(\)/g) || []).length, 2);
  assert.match(read("engine/chain-history.js"), /AbortSignal\.timeout\(20_000\)/);
});

// MARK: - Medium

await test("M1: Send a Gift marks only that chat's request, and a cancelled one is for nobody", () => {
  const mark = fnSource(app, "markGiftRequestGifted");
  assert.match(mark, /const theirs = waiting\.filter\(\(r\) => contact && String\(r\.address\)\.toLowerCase\(\) === String\(contact\.address\)\.toLowerCase\(\)\);/);
  assert.match(fnSource(app, "closePaymentSheet"), /giftingRequestId = null;/);
  assert.match(fnSource(app, "openPaymentSheet"), /giftingRequestId = null;/);
});

await test("M2: a gift request's notification opens the asker's chat", () => {
  assert.match(read("public/sw-push.js"), /route = \{ kind: "giftRequests", txId: lower\(p\.tx_id\) \};/);
  assert.match(app, /else if \(route\.kind === "giftRequests"\) void openGiftRequestChat\(route\.txId\);/);
  assert.match(fnSource(app, "openGiftRequestChat"), /await giftRequestManager\.waitForRequest\(id\);/);
});

await test("M3: Max shows the fee it pays", () => {
  assert.match(app, /if \(plan\.feeSompi != null && BigInt\(plan\.feeSompi\) > shownFeeSompi\) \{/);
});

await test("M4: bitcoin takes 8 decimals on the chat's Send KAS and the Tip sheet", () => {
  assert.match(app, /function fiatDecimalsNow\(\) \{ return selectedCurrency === "btc" \? 8 : 2; \}/);
  assert.ok((app.match(/fiatDecimalsNow\(\)/g) || []).length >= 11);
  assert.doesNotMatch(app, /paymentUnit === "fiat" \? 2 : 8|tip\.unit === "fiat" \? 2 : 8/);
});

await test("M5: the key and words sheets close on every sign-out, lock and account change", () => {
  const close = fnSource(app, "closeKeySheets");
  assert.match(close, /closePrivatekeyModal\(\)/);
  assert.match(close, /recoveryModalClosed = null; closeRecoveryModal\(\);/);
  assert.equal((app.match(/closeKeySheets\(\)/g) || []).length, 7, "six paths and the function itself");
  assert.doesNotMatch(app.replace(/function closeKeySheets\(\) \{[^}]*\}/, ""), /^\s*closeAccountBackup\(\);/m);
});

await test("M6-M8: one tab sends a request; the owner reads back far enough; a deleted chat stays deleted (K 65001a63)", () => {
  const manager = read("ui/gift-request-manager.js");
  assert.match(manager, /locks\.request\(`kachat-giftask-\$\{request\.account\}`, \{ ifAvailable: true \}/);
  // by the link's key since two pots (K 9ca47639 linkKey: version 1's address, whichever pot is asked)
  assert.match(manager, /if \(hasAsked\(linkKey\)\) \{ setPending\(me, null\); throw failure\.alreadyAsked\(\); \}/);
  assert.match(manager, /if \(requests\.length && !sealsOwed && history\?\.truncated && oldestRead > newestKnown - 15 \* 60_000\) \{/);
  assert.match(fnSource(app, "postGiftRequestRow"), /if \(tomb && !tomb\.reopened\) return;/);
});

await test("M9: a request row offers no Edit, Explorer, reactions or Reply", () => {
  const menu = fnSource(app, "openOneToOneMessageMenu");
  assert.match(menu, /const giftRow = message\.messageType === "giftRequest";/);
  assert.match(menu, /txid: giftRow \? null : message\.txid,/);
  assert.match(menu, /const reaction = giftRow \? null :/);
  assert.match(app, /if \(messageSelectionMode \|\| isPendingHandshakeRequest \|\| giftCard\) return;/);
});

await test("M10: deleted messages and request rows aren't gaps; old ones don't rewind every session", () => {
  const gaps = fnSource(app, "scheduleReplyGapRefetch");
  assert.match(gaps, /\.\.\.\(conversationEntry\.hiddenMessageKeys \|\| \[\]\)\.map\(String\),/);
  assert.match(gaps, /\.\.\.giftRequestRowIds\(\),/);
  assert.match(gaps, /if \(!force && Date\.now\(\) - at > REFETCH_REACH_MS\) continue;/);
  assert.match(app, /const REFETCH_REACH_MS = 7 \* 86_400_000;/);
});

await test("M11: the group dedupe compares a message only with copies that could be it", () => {
  const dedupe = fnSource(app, "dedupeStoredGroupMessages");
  assert.doesNotMatch(dedupe, /kept\.find\(/);
  assert.match(dedupe, /byTx\.get\(message\.txId\)/);
  assert.match(dedupe, /sort\(\(a, b\) => keptAt\.get\(a\) - keptAt\.get\(b\)\)\[0\]/, "the earliest kept, as the scan found it");
});

await test("M12: an open post's pin takes removals, edits and fresh counts", () => {
  const posts = read("ui/kaposts.js");
  assert.match(fnSource(posts, "removePostEverywhere"), /if \(gone\(pinned\)\) openedPosts\.delete\(key\);/);
  assert.match(fnSource(posts, "mergeLivePosts"), /const after = applyLiveAmendments\(\[pinned\]\);/);
  assert.match(posts, /refreshPinnedPosts\(remotePosts\);/);
});

await test("M13: a history read stopped at its limit says so", async () => {
  const pageOf = (n) => Array.from({ length: n }, (_, i) => ({ transaction_id: `t${i}` }));
  const fetchImpl = async (url) => ({ ok: true, json: async () => pageOf(Number(new URL(url).searchParams.get("limit"))) });
  const cut = await fetchAddressHistoryResult("kaspa:qqx", { baseUrl: "https://rest.test", pageSize: 5, maxTransactions: 5, fetchImpl, sleep: async () => {} });
  assert.equal(cut.truncated, true);
  const whole = await fetchAddressHistoryResult("kaspa:qqx", { baseUrl: "https://rest.test", pageSize: 5, maxTransactions: 50, fetchImpl: async () => ({ ok: true, json: async () => pageOf(3) }), sleep: async () => {} });
  assert.equal(whole.truncated, false);
  assert.match(read("ui/gift-request-manager.js"), /else if \(history\?\.complete && !history\.truncated\) row\.isNewAccount = true;/);
  assert.match(read("ui/gift-manager.js"), /if \(owner !== account \|\| !history\.complete \|\| history\.truncated\) return known;/);
});

await test("M14-M17: payment pages last 30 s and go on activity; one probe per 10 s; history checks and lookups end", () => {
  const sync = read("engine/sync.js");
  assert.match(sync, /const PAYMENT_PAGE_TTL_MS = 30_000;/);
  assert.match(app, /if \(String\(balanceBefore\) !== String\(currentBalanceKas\)\) invalidatePaymentPages\(\);/);
  const engine = read("engine/index.js");
  assert.match(engine, /if \(!force && probed && this\.rpcAnsweredAt && Date\.now\(\) - this\.rpcAnsweredAt < RPC_FRESH_MS\) return probed;/);
  assert.match(app, /async function spendingAddressHasHistory\(address, \{ timeoutMs = 8_000, base = getEndpoint\("kaspaApi"\) \} = \{\}\)/);
  assert.match(read("engine/transactions.js"), /AbortSignal\.timeout\(8_000\) : undefined;\n\s+const response = await fetch\(`\$\{base\}\/transactions\//);
});

// MARK: - Low

await test("L1-L4: Log Out says why it stopped; remembered accounts merge; Delete removes the waiting request; sign-in Delete relocks; a bad key clears only its source", () => {
  const logout = fnSource(app, "performLogout");
  assert.match(logout, /Promise\.race\(\[engine\.disconnect\?\.\(\), new Promise/);
  assert.match(logout, /showCopyToast\(`Couldn't log out:/);
  assert.match(read("ui/vault-remember.js"), /if \(kept && typeof kept === "object"\) keys = \{ \.\.\.kept, \.\.\.keys \};/);
  assert.match(read("ui/vault-remember.js"), /"Keep me signed in" is always on \(owner, 2026-12-07/);
  assert.match(fnSource(app, "removeAccountScopedLocalData"), /localStorage\.removeItem\(`\$\{GIFT_REQUEST_PENDING_KEY_V2\}:\$\{encoded\.toLowerCase\(\)\}`\)/);
  assert.match(app, /for \(const address of before\) if \(!after\.has\(canonicalAccountAddress\(address\)\)\) webPushForgetAccount\(address\)/);
  assert.match(app, /const relock = \(\) => \{ if \(!engine\.address\)/);
  assert.match(app, /if \(storedWalletKeySource === "persisted"\) localStorage\.removeItem\(PERSISTED_WALLET_KEY\);\n\s+else if \(storedWalletKeySource === "legacy"\) clearPersistedTestingWallet\(\);/);
});

await test("L5-L9: Take Out and the rebuild wait for each other; equal coins pick the same; rows keep their account; cheaper rows", () => {
  const manager = read("ui/gift-request-manager.js");
  assert.match(manager, /if \(isMerging \|\| isTakingOut \|\| !coins\.length\) return;/);
  assert.match(manager, /idOf\(a\) < idOf\(b\) \? -1 : idOf\(a\) > idOf\(b\) \? 1 : 0/);
  assert.match(manager, /if \(saved \|\| raw != null\) return null;/);
  assert.match(read("ui/gift-request-screens.js"), /deps\.markAskFailed\?\.\(rowId, why, request\.account\);/);
  assert.match(app, /"This request didn't go out\. You asked again\."/);
  assert.match(app, /const othersLink = saved\?\.owner && engine\.address/);
  // the largest output (and, since K 7aea37ee, a spend taken back on this device)
  assert.match(read("ui/gift-manager.js"), /const wentHome = entry === "takeBack"[\s\S]{0,160}\|\| String\(largest\?\.script_public_key_address/);
  assert.match(app, /const giftRequestRowCache = \{ key: null, ids: null, failedKey: null, failed: null \};/);
});

await test("L10-L14: links in Select mode select; notifications wait for an account and their own; wallet and network leftovers", () => {
  assert.equal((app.match(/&& \(messageSelectionMode \|\| groupSelectionMode\)\) \{ event\.preventDefault\(\); return; \}/g) || []).length, 2);
  assert.match(fnSource(app, "offerLinkChoices"), /host\.kLinkPointer = event\.pointerType/);
  assert.match(fnSource(app, "routeNotificationClickNow"), /if \(!engine\.address \|\| isAppLocked\(\) \|\| !state\.conversations\) \{/);
  assert.match(fnSource(app, "routeNotificationClickNow"), /if \(data\.account && String\(data\.account\)\.toLowerCase\(\) !== String\(engine\.address\)\.toLowerCase\(\)\) return;/);
  assert.match(read("ui/web-push.js"), /function speaksForPushes\(\)/);
  assert.match(read("engine/transactions.js"), /const share = totalFeeSompi != null \? BigInt\(totalFeeSompi\) \* BigInt\(chunk\.length\) \/ BigInt\(entries\.length\) : 0n;/);
  assert.match(read("engine/transactions.js"), /if \(attempt >= 2 && String\(error\?\.message \|\| error \|\| ""\)\.toLowerCase\(\)\.includes\("insufficient"\)\) throw error;/);
  assert.match(app, /let spendableSompi = sendKaspaUnreservedBalance\(balance\)\.totalSompi;/);
  assert.match(app, /if \(!document\.hidden && engine\.address\) checkClockAgainstChain\(\);/);
  assert.match(read("engine/index.js"), /this\.reconnectAfter = Date\.now\(\) \+ Math\.min\(15_000 \* 2 \*\* Math\.min\(this\.reconnectFailures, 4\), 120_000\);/);
  assert.match(read("ui/broadcasts.js"), /const backfillsGoing = new Map\(\);/);
  assert.match(app, /const kasPriceInFlight = new Map\(\);/);
  assert.match(app, /function scheduleRenderChats\(\)/);
});

await test("L14: one address read serves a second ask going at the same time", async () => {
  let calls = 0;
  const history = createChainHistory({
    sleep: async () => {}, restBase: () => "https://rest.test",
    fetchImpl: async () => { calls += 1; await new Promise((r) => setTimeout(r, 5)); return new Response(JSON.stringify([]), { status: 200 }); },
  });
  const [a, b] = await Promise.all([history.chainTransactions("kaspa:qqx", 0), history.chainTransactions("kaspa:qqx", 10)]);
  assert.deepEqual([a, b], [[], []]);
  assert.equal(calls, 1, "one read for both");
});

await test("Owner decisions: Receive stays regular, its comment says so", () => {
  assert.match(app, /Receive hands out REGULAR \(P2PK\) addresses \(owner, 2026-11-19, as K and KaPay; confirmed 2026-12-07/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
