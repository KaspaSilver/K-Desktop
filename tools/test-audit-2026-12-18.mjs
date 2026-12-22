// The side-by-side audit with K iPhone 5.6 on testnet (2026-12-18): what Desktop drew or did differently, fixed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { totalCardKasText } from "../ui/wallet-balance.js";
import { stepScreenHtml } from "../ui/step-screen.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), timed = read("ui/timed-vault-screens.js"), inheritance = read("ui/inheritance-screens.js");
const timedCss = read("ui/timed-vaults.css"), inheritanceCss = read("ui/inheritance-vaults.css"), push = read("public/sw-push.js");
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok - ${name}`); };

await test("Received notices: the sentence is the banner's body, with no title (K b5ca77e2)", () => {
  assert.equal((app.match(/title: "",\n\s*body: receivedTitle\(/g) || []).length, 2);
  assert.match(push, /out\.title = kas \? "" : "Funds received";/);
  assert.match(app, /showCopyToast\(title && body \? `\$\{title\}: \$\{body\}` : title \|\| body\)/);
});

await test("Total Balance cards drop trailing zeros (K 47463893 groupedAmount)", () => {
  const en = { commaDecimal: false };
  assert.equal(totalCardKasText(1_000_000_000_000n, "TKAS", en), "10,000 TKAS");
  assert.equal(totalCardKasText(699_999_796_400n, "TKAS", en), "6,999.997964 TKAS");
  assert.match(read("ui/coldstorage.js"), /totalCardKasText\(BigInt\(sompi \|\| 0\), KAS_UNIT\)/);
});

await test("a vault's first step: Cancel at the top left, Continue alone at the bottom", () => {
  const html = stepScreenHtml({ title: "Backup", body: "", continueTitle: "Continue", cancelOnTop: true });
  assert.match(html, /class="ss-cancel ss-cancel-left" data-step="close">Cancel/);
  assert.doesNotMatch(html, /ss-bar-cancel/);
  // everywhere else a first step keeps Cancel beside Continue
  assert.match(stepScreenHtml({ title: "Send", body: "", continueTitle: "Continue" }), /ss-bar-cancel/);
  for (const source of [timed, inheritance]) assert.match(source, /const stepScreenHtml = \(options\) => baseStepScreenHtml\(\{ cancelOnTop: true, \.\.\.options \}\);/);
  // ...but the wait step, K's SendStepScreen, keeps Cancel beside Continue
  assert.match(timed, /html: \(\) => stepScreenHtml\(\{ cancelOnTop: step !== "wait", title: step === "wait" \? "Timed Vault" : "Backup"/);
});

await test("Go to Manage Addresses: a 50-point capsule, in Inheritance too, and Manage Addresses opens over the vault", () => {
  assert.match(timedCss, /\[data-step-screen\^="tv-"\] \.ss-body > \.ss-continue \{ flex: 0 0 auto; width: 100%; height: 50px; \}/);
  assert.match(inheritance, /data-step="manage">Go to Manage Addresses<\/button>/);
  assert.match(app, /function openManageAddressesOverSteps\(\) \{[\s\S]*?querySelectorAll\("\.step-screen:not\(\[hidden\]\)"\)[\s\S]*?el\.hidden = true;/);
  assert.match(read("ui/gifts.css"), /\.step-screen\[hidden\] \{ display: none; \}/);
});

await test("Vault Actions: K's pill with the sliders, Scanning… while it scans", () => {
  assert.match(timed, /class="tv-actions-pill" data-tv-actions[^`]*\$\{ICONS\.sliders\}<span>\$\{scanning \? "Scanning…" : "Vault Actions"\}/);
  assert.match(timed, /scanning = true;\n\s*pageScreen\?\.update\?\.\(\);/);
  for (const css of [timedCss, inheritanceCss]) assert.match(css, /background: var\(--sheet-bg, var\(--panel\)\);[^}]*color: var\(--kaspa-ink\)/);
});

await test("payer rows: the check first, filled when picked, the address cut in the middle; both vault kinds", () => {
  for (const source of [timed, inheritance]) assert.match(source, /const middleCut = \(address\) => \{[^}]*text\.slice\(0, 18\)\}…\$\{text\.slice\(-19\)\}/);
  assert.match(inheritance, /<i>\$\{payer\.index === picked \? INHERITANCE_ICONS\.check : INHERITANCE_ICONS\.circle\}<\/i>/);
  assert.match(timedCss, /\.tv-payer\.picked i svg circle \{ fill: var\(--kaspa-ink\); \}/);
});

await test("address fields: Send's Paste and Scan QR pills; Scan QR wired on both", () => {
  assert.match(timed, /class="sk-recipient-pill" data-step="scan-trusted">\$\{SEND_ICONS\.scan\}/);
  assert.match(inheritance, /class="sk-recipient-pill" data-step="scan" data-field=/);
  assert.match(app, /scanAddress: \(\) => scanKaspaAddress\(\),/);
  assert.match(app, /scanQr: \(\) => scanKaspaAddress\(\),/);
});

await test("Recovery Phrase: the check in one row, the first box focused, on to the next on a whole word", () => {
  assert.match(timed, /class="tv-words tv-check-words"/);
  assert.match(timedCss, /\.tv-check-words \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(timed, /isBip39Word\(word\) && bip39Matches\(word, 2\)\.length === 1/);
  assert.match(timed, /<span class="tv-phrase-links">/);
});

await test("a vault's Review: Back until something went, the amount on one line, K's icons, steps while sending", () => {
  assert.match(timed, /if \(onBack\) swipe\.setBack\?\.\(back\);/);
  assert.match(timed, /tried = true;\n\s*swipe\.setBack\?\.\(null\);/);
  assert.match(timed, /onBack: \(\) => \{ screen\.el\.hidden = false; \},/);
  assert.match(timed, /const bigAmountHtml = \(sompi\) =>/);
  assert.match(timed, /address: plan\.through, icon: "branch",/);
  assert.match(read("ui/send-kaspa-components.js"), /const showOutcome = Boolean\(outcomeHtml\);/);
});

await test("Send: Your Other Addresses inside the To card, its menu under the pill; the Chatting card's Send has its From fixed", () => {
  assert.match(app, /const pillsRow = sendKaspaRecipientCard\?\.querySelector\("\.sk-recipient-pills"\);/);
  assert.match(app, /registerActionMenu\("\[data-send-kaspa-own\]", \{ label: "Your Other Addresses", width: 310, placement: "title"/);
  assert.match(read("ui/send-steps.css"), /\.sk-own-pill \{ flex: 0 0 auto;/);
  assert.match(app, /else if \(what === "send"\) openSendKaspaModal\(\{ lockSource: true, sourceAddress: engine\.address \}\);/);
  assert.doesNotMatch(app, /"No domain"/);
});

await test("Wallet: Covenants counts both kinds of vault; Portfolio shows nothing on testnet", () => {
  assert.match(app, /sompi \+= BigInt\(timedVaults\.totalSompi\(\) \|\| 0n\)/);
  assert.match(app, /sompi \+= BigInt\(inheritanceVaults\.totalSompi\(\) \|\| 0n\)/);
  assert.match(read("ui/portfolio.js"), /if \(IS_TESTNET \|\| !state\.portfolios\.length \|\| !price\) return "";/);
});

await test("K 47463893 sweep: top bar and address pages drop trailing zeros; Payment Request names its Fresh Address", () => {
  assert.match(app, /`\$\{shownSompi == null \? "--" : kasTextFromSompi\(shownSompi\)\} \$\{KAS_UNIT\}`/);
  assert.match(app, /function addressDetailKasText\(value\)/);
  assert.equal((app.match(/manageAddressBalanceEl\.textContent = addressDetailKasText\(currentBalanceKas\)/g) || []).length, 2);
  assert.match(app, /addressResolutionCardHtml\(shown, \{ domain: "Fresh Address",/);
  assert.match(read("ui/gift-screens.js"), /Scan it in K with Transact > Receive > Kaspa Gift, or send the link/);
});

await test("K 47463893 sweep: Add Members stops at 50, words copy numbered, the mempool error and Max failure are said", async () => {
  assert.match(app, /function addMembersOverCap\(\) \{\n\s*return groupOtherMemberCount\(addMembersGroup\(\)\) \+ addMembersSheet\.selected\.size > MAX_GROUP_MEMBERS;/);
  assert.match(app, /data-add-members-cap hidden>A group can't have more than 50 members\.<\/p>/);
  assert.match(app, /\.map\(\(word, i\) => `\$\{i \+ 1\}\. \$\{word\}`\)\.join\("\\n"\)/);
  const { userFacingError } = await import("../ui/dialogs.js");
  assert.equal(userFacingError(new Error("RPC error: transaction abc is already spent by transaction def in the mempool")),
    "An earlier payment from this address is still waiting for the network, so it can't pay again yet. Try again later, or pay from another address.");
  assert.match(app, /appendEngineLog\(`Max calculation failed: \$\{userFacingError\(error\)\}`\);\n\s*\/\/.*\n\s*showCopyToast\(userFacingError\(error\)\);/);
});

await test("K 47463893 sweep: Send's From list ticks a lone funded address and says when balances couldn't be read", () => {
  const send = read("ui/send-kaspa-components.js");
  assert.match(send, /if \(!single && sure && !touched && picked\.size === 0 && rows\.length === 1\) \{ picked = new Set\(\[rows\[0\]\.address\]\); ticked = true; \}/);
  assert.match(send, /Some addresses couldn\\'t be checked, so one holding Kaspa may be missing here\./);
  assert.match(send, /None of your addresses hold Kaspa\./);
});

await test("K 47463893 sweep: mentions, expired listings, named hidden addresses, wallet-only, replayed edits, a waiting gift", async () => {
  const posts = read("ui/kaposts.js");
  assert.match(posts, /return signedForToken \? kaspaAddressFromPubkey\(deps\.engine, signedForToken\) \|\| null : null;/);
  assert.match(posts, /function keySignedForOnlyMention\(post\)/);
  assert.match(read("engine/kachat-names/actions.js"), /throw ActionError\.buyNameNotActive\(\);/);
  assert.match(app, /showAutoHiddenFunded\(\(index\) => named\.has\(index\), tidyOwner\)/);
  assert.match(app, /pendingAccountKind === "walletOnly" \? "Your Main Address" : "Your chatting address"/);
  assert.match(app, /if \(!there\) \{ showCopyToast\("This account is wallet only, so it can't open that\."\); return false; \}/);
  assert.match(read("ui/gift-screens.js"), /\$\{raiseFeeCardHtml\(address\)\}\$\{qrHtml\(link, copy\.copied\)\}/);
  // an older signed edit put on chain again doesn't become the newest
  const fallback = read("engine/kaposts-chain-fallback.js");
  assert.match(fallback, /if \(amendment\.timestampMs < \(firstEdits\.get\(amendment\.signature\)\?\.timestampMs \?\? Infinity\)\) firstEdits\.set\(amendment\.signature, amendment\);/);
});

await test("a vault's Receive is K's AddressReceiveView; Add Kaspa opens over it, one address, never the Chatting Address", () => {
  assert.match(timed, /headRight: '<button type="button" class="ss-cancel" data-step="close">Done<\/button>'/);
  assert.match(timed, /<p class="tv-tap-hint">Tap anywhere to copy<\/p>/);
  assert.match(timed, /note\("allowed", "Only Kaspa can be sent here\."\)/);
  assert.match(timed, /drawKaspaQr\(canvas, makeQrPayload\(deposit\.address\), \{ dark: "#000000", light: "#ffffff" \}\)/);
  assert.doesNotMatch(timed, /Add at least \$\{esc\(vaultAmount\(VAULT_MINIMUM_DEPOSIT_SOMPI\)\)\}/);
  assert.match(app, /openDeposit: \(\{ address, name \}\) => openSendOverSteps\(/);
  assert.match(app, /openSend: \(options\) => openSendOverSteps\(options\),/);
  assert.match(app, /&& !sendKaspaSwapDeposit && !sendKaspaFixedRecipient && Boolean\(activeAccountMnemonic\(\)\);/);
  assert.match(app, /sendKaspaDeposit \|\| sendKaspaFixedRecipient \? "Add Kaspa"/);
  assert.match(app, /excludeChatting: sendKaspaPaysOwnVault\(\),/);
  assert.match(app, /if \(!vaultNote && !sendKaspaGift && !sendKaspaRule && sendKaspaPaysOwnVault\(\)\) vaultNote = DEPOSIT_REVIEW_NOTE;/);
});

await test("a vault's Send and Take Out are Send Kaspa's own steps, the vault as From; On Hold and Done as K says them", () => {
  assert.match(timed, /if \(deps\.openVaultSend\) deps\.openVaultSend\(vault, \{ toSelf: false \}\);/);
  assert.match(app, /if \(!toSelf\) \{ openSendOverSteps\(\{ rule: \{ vault \} \}\); return; \}/);
  assert.match(app, /return timedVaults\.start\(vault, \{ \.\.\.args, feeRate: sendKaspaRuleQuoted\?\.feeRate \}\)/);
  assert.match(app, /It waits for \$\{vaultWaitLength\(vault\.wait\)\} first\. Until it leaves you can cancel it in Wallet > Covenants\./);
  assert.match(read("ui/covenant-screens.js"), /Cancel it in Wallet > Covenants before then\. K sends it on when it's open after that, and reminds you\./);
  assert.match(timed, /done: "Done" \}\);/);
  assert.match(app, /labelOf: \(address\) => vaultPartyName\(address\),/);
});

await test("a vault paid from a quantum-protected address sends its change to a fresh slot, as any send from it does (K pays it)", () => {
  const pay = app.slice(app.indexOf("async function vaultPayFrom("), app.indexOf("/** A vault's notice"));
  assert.match(pay, /const plan = await spendingChangePlan\(index, \{ purpose: "withdraw", destination: to, account, primaryFollows \}\);/);
  assert.match(pay, /changeAddress: plan\.changeAddress, changeIfEmptied: plan\.changeIfEmptied,/);
  assert.match(pay, /\.catch\(\(error\) => plan\.onError\(error\)\);/);
  assert.match(pay, /runPostSubmitStep\("Change-address rotation", \(\) => plan\.settle\(result\)\);/);
});

await test("an Inheritance Vault's Receive is K's AddressReceiveView: Done on top, white QR, tap to copy, + Add Kaspa", () => {
  const html = inheritance.slice(inheritance.indexOf("export function inheritanceReceiveHtml("), inheritance.indexOf("export function openInheritanceReceive("));
  assert.match(html, /headRight: '<button type="button" class="ss-cancel" data-step="close">Done<\/button>'/);
  assert.match(html, /<p class="inh-tap-hint">Tap anywhere to copy<\/p>/);
  assert.match(html, /note\("warning", FILLED_MARKS\.octagonX, T\.receiveChanges\)/);
  assert.match(html, /bar: `<button type="button" class="ss-continue inh-add-kaspa" data-step="add">/);
  assert.doesNotMatch(html, /ss-bar-cancel/);
  assert.match(inheritanceCss, /\.inh-qr \{ padding: 18px; border-radius: 22px; background: #ffffff; \}/);
});

await test("a line of several transactions is shut until its chevron opens it, its bar in the accent (K VaultActionView)", () => {
  assert.match(inheritance, /const many = line\.steps\.length > 1, open = !many \|\| openedStepLines\.has\(line\.title\);/);
  assert.match(inheritance, /\$\{\(open \? sent : \[\]\)\.map\(\(txId\) =>/);
  assert.match(timed, /const many = line\.steps\.length > 1, open = !many \|\| openedStepGroups\.has\(line\.group\);/);
  assert.match(timed, /\$\{\(open \? sent : \[\]\)\.map\(\(txId\) =>/);
  assert.match(inheritanceCss, /\.covenant-progress\.inh-step-progress i \{ background: var\(--kaspa-ink\); \}/);
  assert.match(timedCss, /\.tv-step-progress\.failed i \{ background: var\(--ios-orange\); \}/);
});

await test("Sending names the address (or its username), Sent the name the screens called it (K resolvedDomain ?? address, then recipientName ?? address)", () => {
  assert.match(app, /return \{ amountSompi, recipient: sendKaspaCompound \|\| sendKaspaGift \? null : sendKaspaController\.recipientText\(\) \};/);
  assert.match(app, /const named = sendKaspaCompound \|\| sendKaspaGift \? null : sendKaspaRecipientName\(\);\n\s*const sent = named \? \{ \.\.\.sentAs, recipient: named \} : sentAs;/);
});

await test("the Review's notes carry K's icons: an hourglass before a wait, a vault or invites, a gift before a gift's day", () => {
  assert.match(app, /const noteIcon = sendKaspaRule \|\| sendKaspaDeposit \|\| sendKaspaInvitePot \? "hourglass" : sendKaspaGift\?\.draft \? "gift" : null;/);
  assert.match(app, /reviewNoteHtml\(vaultNote, "hourglass", "data-send-kaspa-vault-note"\)/);
  assert.match(read("ui/styles.css"), /\.sk-review-note-icon \{ flex: none;/);
  assert.ok(Number(read("index.html").match(/styles\.css\?v=(\d+)/)[1]) >= 526);
});

await test("K's dates: \"Dec 18 at 3:45 PM\"; vault addresses cut 16…6; filled step marks; a space kept where a line is cut", async () => {
  const { kDateText } = await import("../ui/date-text.js");
  const at = new Date(2026, 11, 18, 15, 45).getTime();
  assert.equal(kDateText(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, "en-US"), "Dec 18 at 3:45\u202fPM".replace("\u202f", kDateText(at, { hour: "numeric", minute: "2-digit" }, "en-US").includes("\u202f") ? "\u202f" : " "));
  assert.equal(kDateText(at, { month: "short", day: "numeric" }, "en-US"), "Dec 18");
  assert.match(read("ui/inheritance-vaults.js"), /const dateText = \(ms, options\) => kDateText\(ms, options, "en-US"\);/);
  assert.match(timed, /const day = \(at\) => kDateText\(at, \{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" \}\);/);
  assert.match(app, /who: \(address\) => \{ const name = slowSendName\(address\); return name === shortAddress\(String\(address \|\| ""\)\.trim\(\)\) \? null : name; \}/);
  assert.match(inheritance, /const mark = isUnsure \? FILLED_MARKS\.question : failure \? FILLED_MARKS\.x : sent\.length === line\.steps\.length \? FILLED_MARKS\.check :/);
  assert.match(timed, /<i class="tv-step-mark done">\$\{FILLED_MARKS\.check\}<\/i>/);
  assert.match(read("ui/send-kaspa-components.js"), /const keep = \(text\) => esc\(text\)\.replace\(\/\^ \| \$\/g, "\\u00a0"\);/);
});

await test("every From step is one list (K 5.6 fromStep): one to pick on a gift, a request or a fixed recipient, the Chatting Address in it unless the Kaspa goes to your own vault", async () => {
  const { multiPickRows } = await import("../ui/send-kaspa-components.js");
  assert.match(app, /onShow: \(\) => \{ if \(sendKaspaOneList\) showSendKaspaPickList\(\); else showSendKaspaSingleList\(\); \},/);
  assert.match(app, /exclude: \[ownVault \? chatting : null, \/\^kaspa\(test\)\?:p\/\.test\(recipient\) \? recipient : null\],/);
  assert.match(app, /Pick every address the Kaspa may leave from\. Sending from several at once shows on chain that they belong to the same person\./);
  assert.match(app, /sendKaspaFromSection\.hidden = true;/);
  const loaded = { chatting: { address: "kaspatest:qchat", balanceSompi: 5n }, spending: [{ address: "kaspatest:pone", index: 1, balanceSompi: 7n }] };
  assert.deepEqual(multiPickRows(loaded, { exclude: ["kaspatest:qchat", null] }).map((r) => r.address), ["kaspatest:pone"]);
  assert.match(read("ui/send-kaspa-components.js"), /if \(single\) picked = new Set\(\[address\]\);/);
});

await test("a send spends the fewest coins, largest first, as K's selectUtxosForPayment; a gift's Review says \"You're giving\"", async () => {
  const { withFewestCoins } = await import("../engine/transactions.js");
  const coins = [{ amount: 500n }, { amount: 100n }, { amount: 50n }];
  const tried = [];
  const build = async (list) => { tried.push(list.length); const total = list.reduce((all, c) => all + c.amount, 0n); if (total < 560n) throw new Error("Insufficient funds"); return total; };
  assert.deepEqual(await withFewestCoins(coins, 120n, build), { result: 600n, entries: coins.slice(0, 2) });
  assert.deepEqual(tried, [1, 2], "from the least that add up, one more on Insufficient funds");
  await assert.rejects(withFewestCoins(coins, 10n, async () => { throw new Error("Storage mass exceeds maximum"); }), /Storage mass/);
  const tx = read("engine/transactions.js");
  assert.match(tx, /withFewestCoins\(entries, amountSompi \+ prioritySompi, \(list\) => buildWith\(list, change\)\)/);
  assert.match(tx, /withFewestCoins\(entries, amountSompi, \(list\) => pricedWith\(list, changeAddress\)\)/);
  assert.match(app, /sendKaspaCompound \? "Consolidating" : sendKaspaGift \? "You're giving" : "You're sending"/);
});

await test("Timed Vaults as K draws them: History rows in a card with their symbol, fee and year; the phrase typed three across with Paste and Scan; the hold bar orange", () => {
  assert.match(timed, /const mark = isIn \? FILLED_MARKS\.down : move\.kind === "started" \? FILLED_MARKS\.hourglass : stays \? FILLED_MARKS\.swap : FILLED_MARKS\.up;/);
  assert.match(timed, /fee = deps\.feeText\?\.\(move\.tx\) \|\| ""/);
  assert.match(timed, /<div class="sk-card tv-moves">/);
  assert.match(timed, /const dayWithYear = \(at\) => kDateText\(at, \{ year: "numeric"/);
  assert.match(timed, /<div class="tv-words tv-entry-words">/);
  assert.match(timed, /data-step="scan" aria-label="Scan SeedQR">\$\{ICONS\.qr\}Scan<\/button>/);
  assert.match(app, /scanSeedQr: \(\) => scanSeedQrWords\(\),/);
  assert.match(timedCss, /\.tv-words\.tv-entry-words \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(timedCss, /\.tv-progress i \{ display: block; height: 100%; border-radius: 2px; background: var\(--ios-orange\); \}/);
  assert.doesNotMatch(timedCss, /\.tv-progress i \{[^}]*kaspa-ink/);
  assert.match(timed, /title: "Let It Go Ahead", icon: ICONS\.hourglass, startsGroup: true/);
  assert.match(timed, /title: "Reset Timed Vaults", icon: ICONS\.reset, destructive: true, startsGroup: true/);
  assert.match(timed, /<span class="tv-detail-head">\$\{ICONS\.trustedFill\}<strong>Trusted Address<\/strong>/);
});

await test("Reset Timed Vaults as K's VaultResetView: Cancel on top, filled marks, the red loss card, Back on its Review, then its own Start a New Timed Vault? step", () => {
  const reset = timed.slice(timed.indexOf("function openReset("), timed.indexOf("function openReset(") + 4000);
  assert.match(reset, /title: "Reset Timed Vaults", continueTitle: "Continue", canContinue: isClear\(\) && understands,/);
  assert.match(reset, /\$\{place\.isClear \? FILLED_MARKS\.check : FILLED_MARKS\.exclamation\}/);
  assert.match(reset, /onBack: \(\) => openReset\(manager, deps\),/);
  assert.match(reset, /onDone: \(_, allSent\) => \{ if \(allSent\) openResetDone\(manager, deps\); \},/);
  assert.match(timed, /<h3>Start a New Timed Vault\?<\/h3>/);
  assert.match(timedCss, /\.sk-card\.tv-loss \{ background: rgba\(255,69,58,\.14\);/);
  assert.match(timedCss, /\.tv-reset-done \.ss-bar \{ flex-direction: column;/);
  assert.match(timed, /const PARTY_ICONS = \{ vault: ICONS\.sweep, lock: ICONS\.sweep, wallet: ICONS\.walletFill,/);
  assert.match(timed, /title: "Cancel", icon: ICONS\.xmark, startsGroup: true \}/);
  assert.match(inheritance, /const ICON_OF = \{ hourglass: "hourglass", trusted: "trustedFill", back: "back", wallet: "walletFill", lock: "shieldLockFill" \};/);
});

console.log(`audit 2026-12-18: ${passed} passed`);
