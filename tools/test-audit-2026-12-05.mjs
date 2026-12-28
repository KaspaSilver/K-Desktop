// The whole-app audit of 2026-12-05: what each finding's fix has to keep true. The invite, discovery, username and
// balance fixes have their own tests (test-invites, test-spending-discovery, test-kachat-names-service,
// test-wallet-balance); this covers the push worker and the app's wiring. Run: node tools/test-audit-2026-12-05.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
const tests = [];
const test = (name, run) => tests.push([name, run]);
/** A function's source in app.js, by name. */
function fnSource(name) {
  const start = app.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} in app.js`);
  const open = app.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < app.length; i += 1) {
    if (app[i] === "{") depth += 1;
    else if (app[i] === "}") { depth -= 1; if (depth === 0) return app.slice(start, i + 1); }
  }
  throw new Error(`${name} not closed`);
}

const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
sandbox.self = sandbox;
vm.runInNewContext(read("public/sw-push.js"), sandbox);
const { notificationFromPush } = sandbox.KaChatPushMap;
const ME = "kaspa:qqme";
const FRIEND = "kaspa:qqfriend";
const STRANGER = "kaspa:qqstranger";
const mirror = { account: ME, unit: "KAS", sound: true, names: { [FRIEND]: "Friend" }, quiet: [], off: [], loud: [], blocked: [], requests: [], chats: [FRIEND] };

test("closed app: a stranger's first message, a handshake from an old client included, is a message request", () => {
  for (const type of ["handshake", "contextual", "audio"]) {
    const out = notificationFromPush({ type, sender: STRANGER, tx_id: "t" }, mirror);
    assert.equal(out.title, "New message request", type);
    assert.equal(out.options.data.route.kind, "requests", type);
  }
  // someone you chat with: as before
  assert.equal(notificationFromPush({ type: "handshake", sender: FRIEND, tx_id: "t" }, mirror).options.body, "Started a conversation");
  // a payment from a stranger still says what it is
  assert.match(notificationFromPush({ type: "payment", sender: STRANGER, amount: "150000000", tx_id: "t" }, mirror).options.body, /Sent you 1\.5 KAS/);
  // Who Can Message You? usernames: a stranger with none rings nothing, whatever the push type
  const strict = { ...mirror, whoCanMessage: "usernames", kachatNamed: [] };
  const quiet = notificationFromPush({ type: "handshake", sender: STRANGER, tx_id: "t" }, strict);
  assert.equal(quiet.suppress, true);
  assert.equal(quiet.hiddenRequest, STRANGER);
  // an older mirror without the list: as before
  const older = { ...mirror };
  delete older.chats;
  assert.equal(notificationFromPush({ type: "handshake", sender: STRANGER, tx_id: "t" }, older).options.body, "Started a conversation");
});

test("the mirror lists every chat that isn't a request", () => {
  const mirrorFn = fnSource("whoCanMessageMirror");
  assert.match(mirrorFn, /if \(isMessageRequest\(entry\)\) continue;[\s\S]*chats\.push\(address\)/);
  assert.match(mirrorFn, /return \{ whoCanMessage: setting, requests, kachatNamed, chats \};/);
});

test("a blocked account is hidden in every joined room for pushes, not only rooms with a bell or a hide", () => {
  const rooms = read("ui/broadcasts.js");
  assert.match(rooms, /const anyBlocked = \(deps\.blockedAccounts\?\.\(\) \|\| \[\]\)\.length > 0;/);
  assert.match(rooms, /anyBlocked \? joinedChannels :/);
});

test("unread: a live payment counts, a hidden group member doesn't", () => {
  assert.match(app, /if \(message\.direction === "incoming" && !catchUp && isLiveMessageTime\(message\.createdAt\)\) liveAdded \+= 1;/);
  assert.match(app, /if \(live && !groupOnScreen\(decoded\.groupId\) && !isGroupMemberHidden\(decoded\.groupId, decoded\.senderAddress\)\) \{/);
});

test("Gift Kaspa's Max leaves no pinned Max in force", () => {
  const max = fnSource("fillMaxAmountNow");
  const gift = max.slice(max.indexOf("if (sendKaspaGift && source == null"));
  assert.match(gift.slice(0, gift.indexOf("return;")), /sendKaspaMaxMode = false;\s*sendKaspaMaxPin = null;/);
});

test("Discover Addresses says when it couldn't read every balance", () => {
  assert.match(app, /summary = spendingDiscoveryIncomplete \|\| !lookedAtOthers\s*\? `Couldn't check every address/);
});

test("invites in another tab are read back", () => {
  assert.match(app, /window\.addEventListener\("storage", \(event\) => \{ if \(event\.key\) inviteManager\.reload\(event\.key\); \}\);/);
});

test("a socket that drops mid-send is a lost answer, never the node's verdict (K Extension audit)", async () => {
  const { isLostSubmitAnswer } = await import("../engine/transactions.js");
  for (const message of ["WebSocket disconnected", "RPC: channel receive error", "RPC: channel send error"]) assert.equal(isLostSubmitAnswer(new Error(message)), true, message);
  // not connected at all: nothing was sent
  assert.equal(isLostSubmitAnswer(new Error("WebSocket is not connected")), false);
  assert.equal(isLostSubmitAnswer(new Error("transaction rejected: already spent")), false);
});
test("a Max to its own address (a Compound) never marks its coins on an unknown outcome", () => {
  assert.match(read("engine/transactions.js"), /label: "Max send broadcast", log, marksUnknownOutcome: destinationAddress !== sourceAddress \}\)/);
});

// --- K Extension's audit, the rest ------------------------------------------------------------------------------
test("a username's grace before any manifest is mainnet's 90 days, never 10", async () => {
  const { KachatNamesRegistry } = await import("../engine/kachat-names/registry.js");
  const reg = new KachatNamesRegistry({ fetch: async () => { throw new Error("offline"); }, restBase: () => "", indexerBase: () => "", getUtxosByAddresses: async () => [], storage: null, manifest: null, now: () => Date.now(), log: () => {} });
  assert.equal(reg.graceMs, 7_776_000_000n);
});
test("a price more than a year back isn't asked for, and each day is its 00:00 price whatever the range", async () => {
  const prices = await import("../engine/prices.js");
  assert.equal(prices.isBeyondPriceHistory("2024-01-01", Date.UTC(2026, 11, 5)), true);
  assert.equal(prices.isBeyondPriceHistory("2026-06-01", Date.UTC(2026, 11, 5)), false);
  const realFetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked += 1; throw new Error("no network in tests"); };
  try { assert.equal(await prices.resolveDailyPriceSingle("2023-03-03", "usd"), null); } finally { globalThis.fetch = realFetch; }
  assert.equal(asked, 0, "not asked: CoinGecko refuses it");
  assert.match(read("engine/prices.js"), /if \(byDay\[key\] === undefined\) byDay\[key\] = value;/);
  assert.match(read("ui/portfolio.js"), /isBeyondPriceHistory\(utcDayKey\(tx\.timestamp\)\)\) \{[\s\S]{0,200}PRICE_TOO_OLD_NOTE/);
});
test("KasSigner codes: a 0x01 request with trailing bytes or more than the supply is refused, and two v1.0.7 transmissions are never joined", async () => {
  const kspt = await import("../ui/kspt.js");
  const input = { prevTxId: "ab".repeat(32), prevIndex: 0, amountSompi: 100_000_000n, sequence: 0n, sigOpCount: 1, spkVersion: 0, spkScriptHex: `20${"11".repeat(32)}ac` };
  const output = { valueSompi: 50_000_000n, spkVersion: 0, spkScriptHex: `20${"22".repeat(32)}ac` };
  const good = kspt.encodeUnsignedKspt({ inputs: [input], outputs: [output] });
  assert.equal(kspt.decodeKspt(good).outputs[0].valueSompi, 50_000_000n);
  assert.throws(() => kspt.decodeKspt(Uint8Array.of(...good, 0)), /trailing/);
  const huge = kspt.encodeUnsignedKspt({ inputs: [input], outputs: [{ ...output, valueSompi: 2n ** 63n }] });
  assert.throws(() => kspt.decodeKspt(huge), /total supply/);
  const frames = new kspt.QrFrameAccumulator(() => false);
  const frame = (n, total, byte) => Uint8Array.of(n, total, 2, byte, byte);
  frames.addFrame(frame(0, 2, 1));
  frames.addFrame(frame(0, 2, 9)); // another transmission's frame 0
  const joined = frames.addFrame(frame(1, 2, 9));
  assert.ok(!joined || joined.every((b) => b === 9), "only the second transmission's frames");
});
test("Cold Storage's quantum change never goes to an address the person hid", () => {
  // nor one a multisig wallet watches (K f5def5c8)
  assert.match(read("ui/coldstorage.js"), /records: \(found\.account\.quantumAddresses \|\| \[\]\)\.filter\(\(record, position\) => !hidden\.has\(COLD_QUANTUM_INDEX_BASE \+ position\)\s*&& !\(deps\.multisigWatched/);
});
test("a quantum-safe send's folded change is paid once, not times the speed", () => {
  const total = fnSource("sendKaspaPickedFeeKas");
  assert.match(total, /const least = sendKaspaBaseFeeKas \+ sendKaspaFoldedKas;/);
  assert.match(total, /Math\.max\(sendKaspaBaseFeeKas \* \(SEND_FEE_MULTIPLIERS\[sendKaspaFeeTier\] \|\| 1\), least\)/);
  assert.match(read("engine/transactions.js"), /feeSompi: plan\.feeSompi - plan\.foldedChangeSompi/);
});
test("username actions: the Review's account signs or nothing does; an unlanded claim goes only on a certain answer; offers act on chain-checked answers", () => {
  const actions = read("engine/kachat-names/actions.js");
  assert.match(actions, /async perform\(op, \{[^}]*wallet = null \} = \{\}\) \{\s*\/\/[^\n]*\n[^\n]*\n\s*if \(wallet != null && String\(wallet\)\.toLowerCase\(\) !== String\(this\.myAddress/);
  assert.match(actions, /async removeUnlandedClaim\(p\) \{[\s\S]*if \(found\.kind !== "gone"\) return false;[\s\S]*if \(\(await this\._inMempoolAnswer\(tx\)\) !== false\) return false;/);
  assert.match(actions, /if \(r\.kind !== "registered"\) continue;\s*try \{ await this\.registry\.confirmOnChain\(r\.info, this\.service\); \} catch \{ continue; \}/);
  const live = read("ui/kachat-names-live.js");
  assert.match(live, /wallet: sheet\.wallet \}\)/);
  assert.match(live, /feeTier: tier, maxFeerate: q\.feerate, wallet: claimWallet \}\)/);
});
test("Select is on the bar's own row, never pushed down by the page's top padding", () => {
  const css = read("ui/styles.css");
  // Build 310 left `.app-topbar .topbar-select-cluster,` heading the app body's padding-top rule.
  assert.doesNotMatch(css, /\.topbar-select-cluster,\s*body(?:\.chats-tab)? \.app-body/);
  assert.match(css, /\.app-topbar \.topbar-select-cluster \{ margin-left: auto; flex: 0 0 auto; \}/);
});
test("Log Out is the computer's dock's last item, under Settings, and not on a phone's bar", () => {
  const html = read("index.html");
  const dock = html.slice(html.indexOf('<nav class="sidebar-tabbar"'), html.indexOf("</nav>", html.indexOf('<nav class="sidebar-tabbar"')));
  assert.match(dock, /<button class="sidebar-tab dock-logout" type="button" data-shell-action="logout" data-dock-logout[^>]*>/);
  assert.doesNotMatch(dock.match(/<button class="sidebar-tab dock-logout"[^>]*>/)[0], /data-app-tab/, "not a tab");
  assert.match(fnSource("applyDockLayout"), /const logOut = tabbar\.querySelector\("\[data-dock-logout\]"\);\s*if \(logOut\) foot\.appendChild\(logOut\);/);
  const css = read("ui/styles.css");
  assert.match(css, /\n\.sidebar-tabbar \.dock-logout \{ display: none; \}/);
  assert.match(read("ui/side-dock.css"), /#side-dock \.sidebar-tab\.dock-logout \{ display: flex; color: var\(--d-out\); \}/);
});
test("the Cold Storage page still says what KasSigner is", () => {
  assert.match(read("index.html"), /data-cold-elsewhere[\s\S]*href="https:\/\/youtu\.be\/eTplBPaoUH8"[^>]*>[\s\S]*What is KasSigner\?<\/a>/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`audit 2026-12-05: ${tests.length} passed`);
