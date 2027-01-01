// K 5.6 c0c4ee64 (owner 2026-12-14), the parts Desktop shares (its Vault comes with the Timed Vault builds): Request
// Payment's Any Amount, tips filed in Your Address with who they're from / to and announced as Posts notices, the
// Explorer's Top Addresses tile, full dates, payload Decode and faster Market Cap, no "Checking sender…" in chats, a
// balance click copies the Chatting Address, testnet-10's default node, Claim Testnet Kaspa in Transact, and Continue
// buttons with no bar behind them. Plain node, from the repo root:
//   node tools/test-ios-5-6-c0c4ee64.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { ago, fullDate, payloadText, topAddressesFrom } from "../engine/explorer.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const explorer = read("ui/explorer.js");
const html = read("index.html");
const endpoints = read("engine/endpoints.js");
function fnOf(src, name) {
  const start = src.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = src.indexOf("{\n", start); i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

test("Request Payment: Exact Amount or Any Amount, and Any Amount makes a request without one", () => {
  const create = fnOf(app, "openCreatePaymentRequest");
  assert.match(create, /title: "Exact Amount", selected: true/);
  assert.match(create, /title: "Any Amount"/);
  assert.match(create, /Whoever pays picks the amount\./);
  assert.match(create, /canContinue: \(\) => anyAmount \|\| amountSompi\(\) != null/);
  assert.match(create, /const sompi = anyAmount \? 0n : amountSompi\(\);/);
  assert.match(create, /<strong class="ss-review-big">Any Amount<\/strong>/);
});

test("paying an Any Amount request: the keypad, not a fixed amount", () => {
  assert.match(fnOf(app, "sendKaspaFixedRequest"), /!isAnyAmountRequest\(sendKaspaPaymentRequest\)/);
  assert.match(app, /if \(!sendKaspaAmountInput \|\| sendKaspaFixedRequest\(\) \|\| sendKaspaSlider\.busy\) return false;/);
  assert.match(fnOf(app, "paintSendKaspaAmountStep"), /const request = sendKaspaFixedRequest\(\);/);
  assert.match(fnOf(app, "applyPaymentRequestToSendKaspa"), /isAnyAmountRequest\(request\) \? "" : paymentRequestAmountText\(request\)/);
  // chat rows, cards and the QR say "Any Amount" / "Payment Request"
  assert.match(app, /isAnyAmountRequest\(internal\.request\) \? "Payment Request"/);
  assert.match(app, /amountText: paymentRequestAmountLabel\(request, KAS_UNIT\)/);
  assert.match(app, /isAnyAmountRequest\(request\) \? "Any Amount" : `\$\{formatSompiPlain\(request\.amountSompi\)\} \$\{KAS_UNIT\}`/);
});

test("a tip is filed in Your Address, its card saying who it's from or to", () => {
  const file = fnOf(app, "fileTipInOwnChat");
  assert.match(file, /message\.direction === "incoming" \? "From:" : "To:"/);
  assert.match(file, /hiddenMessageKeys/, "the chat it left never gets it back from a sync");
  assert.match(file, /contact\.createdByTip && activeConversationId !== conversationEntry\.id/);
  assert.match(file, /ensureSelfConversation\(\)/);
  // received (once the payload says it's a tip) and sent
  assert.match(app, /if \(conversationEntry && fileTipInOwnChat\(conversationEntry, message\)\) return;/);
  assert.match(app, /if \(liveMessage\.tipPostId\) fileTipInOwnChat\(conversationEntry, liveMessage\);/);
  assert.match(fnOf(app, "appendIncomingOrReactionMessage"), /kaPostTipResolver\.resolveArrived\(filed\)/);
  assert.match(app, /createdByTip: true,/);
  // the card: "From <name>" / "To <name>" off the text's last line
  const parts = fnOf(app, "parsePaymentCardParts");
  assert.match(parts, /words\.length === 2 && words\[0\]\.endsWith\(":"\) && isPaymentAddress/);
  assert.match(app, /const paymentCounterpartyLine = \(parts, outgoing\) => `\$\{outgoing \? "To" : "From"\} \$\{displayNameForAddress/);
  assert.match(fnOf(app, "buildPaymentCard"), /who\.textContent = paymentCounterpartyLine\(parts, outgoing\);/);
  // and the notice is Posts': "Posts", opening the post
  assert.match(app, /tipCheck\.then\(\(tipPostId\) => showAppNotification\(tipPostId && postsFeatureOn\(\) \? \{\n    title: "Posts",/);
  assert.match(read("public/sw-push.js"), /out\.title = "Posts";\n          const tipText/);
});

test("Explorer: full dates past an hour, Decode, Top Addresses in Market Cap's place", () => {
  const now = Date.UTC(2026, 11, 14, 18, 0, 0);
  assert.equal(ago(now - 2000, now), "just now");
  assert.match(ago(now - 30 * 60_000, now), /30 min/);
  const old = new Date(2026, 11, 1, 13, 5).getTime();
  assert.equal(fullDate(old), "12/01/2026 1:05PM");
  assert.equal(ago(old, old + 2 * 3600_000), "12/01/2026 1:05PM");
  assert.equal(fullDate(new Date(2026, 0, 2, 0, 7).getTime()), "01/02/2026 12:07AM");
  const hex = (text) => Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(payloadText(hex("ciph_msg:1:hello")), "ciph_msg:1:hello");
  assert.equal(payloadText("00ff10e2"), null, "not UTF-8");
  assert.equal(payloadText(hex("\u0001\u0002\u0003ab")), null, "mostly control bytes");
  assert.equal(payloadText(""), null);
  const list = topAddressesFrom([{ timestamp: 1765700000, ranking: [
    { rank: 2, address: "kaspa:b", amount: 5.9 }, { rank: 1, address: "kaspa:a", amount: 1e12 },
    { rank: 3, address: "bad", amount: 1 }, { rank: 4, address: "kaspa:b", amount: 1 }, { rank: 5, address: "kaspa:c", amount: -1 },
  ] }], { isValid: (address) => address.startsWith("kaspa:") });
  assert.deepEqual(list.rows, [{ rank: 1, address: "kaspa:a", kas: 30_000_000_000 }, { rank: 2, address: "kaspa:b", kas: 5 }]);
  assert.equal(list.updated, 1765700000 * 1000);
  assert.equal(topAddressesFrom([{ ranking: [] }]), null);
  assert.equal(topAddressesFrom(null), null);
  assert.match(explorer, /title: "Top Addresses", value: "1,000", detail: "holding the most Kaspa", open: "top:addresses"/);
  assert.match(explorer, /apiGet\("\/addresses\/top"\)/);
  assert.doesNotMatch(explorer, /title: "KAS Price"/);
  assert.match(explorer, /\$\{entry\.payloadDecoded \? "Show Hex" : "Decode"\}/);
  assert.match(fnOf(explorer, "showExplorer"), /fetchKasPriceHistory\(priceDays\("month"\)/);
  assert.match(read("engine/prices.js"), /if \(!force && historyRunning\.has\(key\)\) return historyRunning\.get\(key\);/);
});

test("no sender check in chats", () => {
  assert.equal(existsSync(new URL("../ui/sender-check.js", import.meta.url)), false);
  assert.doesNotMatch(app, /senderCheck|Checking sender…|Sender not verified|senderTagElement/);
  assert.match(app, /statusEl: deliveryIcon,/);
});

test("a balance click copies the Chatting Address", () => {
  const copy = fnOf(app, "copyChattingAddressFromBalance");
  assert.match(copy, /copyTextToClipboard\(address\)/);
  assert.match(copy, /`Chatting Address copied \$\{short\}`/);
  assert.match(copy, /`\$\{prefix\}:\$\{body\.slice\(0, 4\)\}\.\.\.\$\{body\.slice\(-4\)\}`/);
  assert.doesNotMatch(app, /Balance copied to clipboard/);
});

test("testnet-10's default node, the faucet in Transact, Continue without a bar", () => {
  assert.match(endpoints, /TESTNET_DEFAULT_NODE = "wss:\/\/alpha-10\.kaspa\.stream\/kaspa\/testnet-10\/wrpc\/borsh"/);
  assert.match(endpoints, /DEFAULT_TRUSTED_NODE = IS_TESTNET \? TESTNET_DEFAULT_NODE : ""/);
  assert.match(endpoints, /const flag = "kachat-tn10-default-node-v1";/);
  assert.match(app, /label: DEFAULT_TRUSTED_NODE \? "Automatic Scan" : "Automatic Scan \(Recommended\)"/);
  assert.match(app, /const FAUCET_URL = "https:\/\/faucet-tn10\.kaspa\.stream";/);
  assert.match(app, /title: "Claim Testnet Kaspa",/);
  assert.doesNotMatch(html, /data-testnet-faucet/);
  assert.match(read("ui/send-steps.css"), /\.ss-bar \{\n[^}]*background: transparent;\n\}/);
});

test("version 5.6 or later", () => {
  assert.match(app, /const APP_VERSION = "5\.\d+(\.\d+)?";/);
});

console.log(`ios 5.6 c0c4ee64: ${passed} passed`);
