// Buy Kaspa with Debit Card on Desktop (owner, 2026-11-27; K bc0e6ba9 / 6d1971c8 / 824a30bb): the
// Wallet's Buy offers Crypto or Debit Card on mainnet (straight to crypto elsewhere); the debit card
// asks where the kUSDT lands (Fresh Address, the default, or the Chatting Address), copies it, and
// opens Trestly's buy page in a new tab, since Desktop embeds no sites.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
const fn = (name) => {
  const start = app.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  return app.slice(start, app.indexOf("\n}\n", start));
};
let passed = 0;
const test = (name, f) => { try { f(); passed += 1; console.log(`ok - ${name}`); } catch (e) { console.error(`not ok - ${name}`); throw e; } };

test("Buy: Crypto or Debit Card on mainnet, straight to crypto on testnet; the funding cards too", () => {
  const buy = fn("openBuyKaspa");
  // straight to crypto on testnet unless the sheet has more to offer (K 09c9e601: the fund button's Receive Kaspa)
  assert.match(buy, /if \(IS_TESTNET && !offersReceive[^)]*\) \{ openBuySell\("buy", \{ toChatting \}\); return "crypto"; \}/);
  // mainnet only (K DebitCardBuy.isOffered), one condition for every card entry (K 7dcef32f)
  assert.match(buy, /debitCardBuyOffered\(\) \? \{ id: "card", title: "Buy Kaspa with Debit Card"[^\n]*\} : null,/);
  assert.match(app, /function debitCardBuyOffered\(\) \{\n\s+return !IS_TESTNET;\n\}/);
  assert.match(buy, /title: "Buy Kaspa with Crypto"/);
  assert.match(buy, /title: "Buy Kaspa with Debit Card"/);
  // the Wallet tab's Buy also offers Buy kUSDT, on every network (K 09c9e601)
  assert.match(app, /\[data-wallet-buy\]"\)\?\.addEventListener\("click", \(\) => openBuyKaspa\(\{ offersKusdt: true \}\)\);/);
  // its subtitle names the card where it's offered (K 7dcef32f, tools/test-ios-7dcef32f.mjs)
  assert.match(buy, /offersKusdt \? \{ id: "kusdt", title: "Buy kUSDT", subtitle: buyKusdtRowSubtitle\(debitCardBuyOffered\(\)\) \} : null,/);
  assert.match(buy, /if \(choice === "kusdt"\) openBuySell\("buyKusdtHow"\);/);
  assert.match(app, /openBuyKaspa\(\{ toChatting: true \}\);/);
});

test("Debit Card: where the kUSDT lands, copied, then Trestly's /buy in a new tab", () => {
  const card = fn("openDebitCardBuy");
  // Fresh Address or Choose an Address, any regular one, the Chatting Address too (K 09c9e601):
  // ui/swaps.js chooseCardBuyAddress, the funding card starting on the Chatting Address
  assert.match(card, /const picked = await chooseCardBuyAddress\(\{\n\s+freshAddress,/);
  assert.match(card, /\n\s+toChatting,\n/);
  assert.match(card, /const address = choice === "fresh" \? freshAddress : picked\.address;/);
  const swaps = readFileSync(new URL("../ui/swaps.js", import.meta.url), "utf8");
  assert.match(swaps, /<h2 class="swap-step-question">Where should your kUSDT land\?<\/h2>/);
  assert.match(swaps, /data-swap-card-fresh>Fresh Address<\/button>/);
  assert.match(swaps, /data-swap-card-choose>Choose an Address<\/button>/);
  assert.match(swaps, /picked: !useFresh && chatting \? \{ kind: "chatting", address: chatting \} : null,/, "the funding card picks the Chatting Address");
  assert.match(swaps, /excludeQuantum: true,\n\s+onPick:/, "regular addresses only");
  assert.match(card, /freshRegularIndex\(getSpendingState\(owner\)\.maxIndex, \[\.\.\.kusdtListedSpendingIndices\(\), \.\.\.reservedReceiveIndexSet\(owner, \{ except: purpose \}\)\]\)/, "a regular address, never a quantum one, past the kUSDT ones and those handed out (audit 2026-11-29 wallet 1), its own hold aside (K e0ecf6ec)");
  // checked on chain while the sheet is up (audit 2026-11-27; drawn again with the checked one
  // before Continue, audit 2026-11-29 wallet 5): the address copied is the one shown
  assert.match(card, /const slot = await verifiedFreshRegularSlot\(owner, \{ purpose \}\);/);
  assert.match(card, /verifyFresh,\n/);
  assert.match(card, /freshAddress = picked\.address;/);
  // every candidate checked, a failed lookup never taken as fresh (audit 2026-11-29 #4)
  assert.match(fn("verifiedFreshRegularSlot"), /usedState: async \(index\) => \{\n\s+const address = deriveSpendingAddressAt\(index\);\n\s+return address \? spendingAddressUsedState\(address, owner\) : undefined;/);
  const copy = card.indexOf("copyTextToClipboard(address)");
  const open = card.indexOf('window.open(`${site}/buy`, "_blank", "noopener,noreferrer")');
  assert.ok(copy > 0 && open > copy, "copied before the tab opens");
  assert.match(card, /if \(!picked \|\| engine\.address !== owner\) return;/, "an account switch meanwhile does nothing");
  assert.match(headers, /frame-src 'none'/, "still no embedded sites");
});

console.log(`debit card buy: ${passed} passed`);
