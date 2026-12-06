// node tools/test-ios-9e6d97bf-wallet.mjs - K 9e6d97bf (owner 2026-11-30), the wallet side Desktop
// shares (its KaPost @mentions and the kUSDT "Sending…" screen are ported elsewhere):
// - Address history: a page's retry doesn't wait on the try that hung (K: a fresh connection; here a
//   timeout per try), the newest 25 show first, and the last list read shows at once on reopening.
// - Hot wallet history offers Add to Portfolio, as Cold Storage's does.
// - A spending-address send reveals its fresh change slot only when change lands on it, so a Max
//   send leaves no empty quantum address.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchAddressHistoryResult, loadAddressHistory, createAddressHistoryMemory, addressHistoryMemory,
  HISTORY_PAGE_RETRY_DELAYS_MS, HISTORY_FIRST_TRY_TIMEOUT_MS, HISTORY_RETRY_TIMEOUT_MS,
  HISTORY_FIRST_SHOWN, HISTORY_FULL_READ, HISTORY_MEMORY_LIMIT,
} from "../ui/address-history.js";
import { transactionsPayAddress } from "../engine/transactions.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const app = read("ui/app.js");
const cold = read("ui/coldstorage.js");
const engineTx = read("engine/transactions.js");
const history = read("ui/address-history.js");
const css = read("ui/styles.css");

// --- source extraction (as tools/test-wallet-screen-races.mjs) ---------------------------------
function skipLiteral(src, i) {
  const c = src[i];
  if (c === "/" && src[i + 1] === "/") { const end = src.indexOf("\n", i); return end < 0 ? src.length : end; }
  if (c === "/" && src[i + 1] === "*") return src.indexOf("*/", i + 2) + 2;
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < src.length; j += 1) { if (src[j] === "\\") { j += 1; continue; } if (src[j] === c) return j + 1; }
  }
  if (c === "`") {
    for (let j = i + 1; j < src.length; j += 1) {
      if (src[j] === "\\") { j += 1; continue; }
      if (src[j] === "`") return j + 1;
      if (src[j] === "$" && src[j + 1] === "{") j = matchClose(src, j + 1, "{", "}") - 1;
    }
  }
  return i;
}
function matchClose(src, open, a, b) {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const next = skipLiteral(src, i);
    if (next !== i) { i = next - 1; continue; }
    if (src[i] === a) depth += 1;
    else if (src[i] === b) { depth -= 1; if (depth === 0) return i + 1; }
  }
  throw new Error("unbalanced source");
}
/** A function's source, by name. */
function fnOf(src, name) {
  const match = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
  assert.ok(match, `function ${name} in the source`);
  const paramsEnd = matchClose(src, match.index + match[0].length - 1, "(", ")");
  const bodyStart = src.indexOf("{", paramsEnd);
  return src.slice(match.index, matchClose(src, bodyStart, "{", "}"));
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
}

const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
const txs = (n, prefix = "t") => Array.from({ length: n }, (_, i) => ({ transaction_id: `${prefix}${i}` }));

// --- Reading a history: retries with a timeout each ---------------------------------------------

await test("history: a page is retried on K's backoff, each try with a timeout of its own", async () => {
  assert.deepEqual([...HISTORY_PAGE_RETRY_DELAYS_MS], [0, 600, 2000, 5000]);
  assert.equal(HISTORY_FIRST_TRY_TIMEOUT_MS, 10_000);
  assert.equal(HISTORY_RETRY_TIMEOUT_MS, 20_000);
  const slept = [];
  const seen = [];
  const answers = [Promise.reject(new Error("dead connection")), Promise.resolve(status(503)), Promise.resolve(okJson(txs(3)))];
  const result = await fetchAddressHistoryResult("kaspa:qaddr", {
    baseUrl: "https://api.test/", pageSize: 200, maxTransactions: 200,
    fetchImpl: (url, init) => { seen.push({ url, init }); return answers.shift(); },
    sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal(result.complete, true);
  assert.equal(result.transactions.length, 3);
  assert.deepEqual(slept, [600, 2000], "the first try straight away, then the backoff");
  assert.equal(seen.length, 3);
  assert.equal(seen[0].url, "https://api.test/addresses/kaspa%3Aqaddr/full-transactions?limit=200&offset=0&resolve_previous_outpoints=light");
  for (const { init } of seen) {
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal, "every try can be cut short: a hung one never holds the read");
  }
  assert.match(history, /signal: timeoutSignal\(attempt === 0 \? HISTORY_FIRST_TRY_TIMEOUT_MS : HISTORY_RETRY_TIMEOUT_MS\),/);
});

await test("history: every try failing is an incomplete read, never the end of the list", async () => {
  let calls = 0;
  const result = await fetchAddressHistoryResult("kaspa:qaddr", { pageSize: 50, fetchImpl: async () => { calls += 1; throw new Error("offline"); }, sleep: async () => {} });
  assert.deepEqual(result, { transactions: [], complete: false });
  assert.equal(calls, 4);
  // a 4xx other than 429 won't improve by asking again
  calls = 0;
  const gone = await fetchAddressHistoryResult("kaspa:qaddr", { fetchImpl: async () => { calls += 1; return status(404); }, sleep: async () => {} });
  assert.equal(gone.complete, false);
  assert.equal(calls, 1);
  calls = 0;
  await fetchAddressHistoryResult("kaspa:qaddr", { fetchImpl: async () => { calls += 1; return status(429); }, sleep: async () => {} });
  assert.equal(calls, 4, "rate limited: asked again");
  // an empty address would 404 as /addresses//…
  assert.deepEqual(await fetchAddressHistoryResult("  ", { fetchImpl: () => assert.fail("not asked") }), { transactions: [], complete: true });
});

await test("history: pages follow on until a short one or the cap; a later page failing keeps the earlier ones", async () => {
  const offsets = [];
  const pages = [txs(2, "a"), txs(2, "b"), txs(1, "c")];
  const whole = await fetchAddressHistoryResult("kaspa:qaddr", { pageSize: 2, fetchImpl: async (url) => { offsets.push(/offset=(\d+)/.exec(url)[1]); return okJson(pages.shift()); }, sleep: async () => {} });
  assert.deepEqual(offsets, ["0", "2", "4"]);
  assert.equal(whole.transactions.length, 5);
  assert.equal(whole.complete, true);
  const capped = await fetchAddressHistoryResult("kaspa:qaddr", { pageSize: 25, maxTransactions: 25, fetchImpl: async () => okJson(txs(25)), sleep: async () => {} });
  assert.equal(capped.transactions.length, 25);
  assert.equal(capped.complete, true);
  let n = 0;
  const partial = await fetchAddressHistoryResult("kaspa:qaddr", { pageSize: 2, fetchImpl: async () => (n++ === 0 ? okJson(txs(2)) : status(500)), sleep: async () => {} });
  assert.equal(partial.transactions.length, 2);
  assert.equal(partial.complete, false);
});

// --- One load: the newest 25 first, then up to 200; a failed read keeps what's shown ------------

await test("history: nothing on screen - the newest 25 first, then up to 200", async () => {
  assert.equal(HISTORY_FIRST_SHOWN, 25);
  assert.equal(HISTORY_FULL_READ, 200);
  const reads = [];
  const shown = [];
  const result = await loadAddressHistory({
    shown: [], firstPage: true,
    read: async (pageSize, max) => { reads.push([pageSize, max]); return { transactions: txs(pageSize === 25 ? 25 : 60), complete: true }; },
    show: (list) => shown.push(list.length),
  });
  assert.deepEqual(reads, [[25, 25], [200, 200]]);
  assert.deepEqual(shown, [25], "the 25 drawn while the rest load");
  assert.equal(result.transactions.length, 60);
  assert.equal(result.complete, true);
  assert.equal(result.remember, true);
});

await test("history: fewer than 25 is the whole history - no second read", async () => {
  const reads = [];
  const result = await loadAddressHistory({ firstPage: true, read: async (p, m) => { reads.push([p, m]); return { transactions: txs(7), complete: true }; } });
  assert.deepEqual(reads, [[25, 25]]);
  assert.deepEqual(result, { transactions: txs(7), complete: true, remember: true });
});

await test("history: a list already on screen (the last one read) skips the 25; a failed read keeps it", async () => {
  const remembered = txs(40, "old");
  const reads = [];
  const failed = await loadAddressHistory({ shown: remembered, firstPage: true, read: async (p, m) => { reads.push([p, m]); return { transactions: [], complete: false }; } });
  assert.deepEqual(reads, [[200, 200]]);
  assert.equal(failed.transactions, remembered, "what's shown stays");
  assert.equal(failed.complete, false);
  assert.equal(failed.remember, false, "never kept as the last list");
  // the first 25 drawn, then the 200 failing with nothing: the 25 stay
  const kept = await loadAddressHistory({ firstPage: true, read: async (p) => (p === 25 ? { transactions: txs(25), complete: true } : { transactions: [], complete: false }) });
  assert.equal(kept.transactions.length, 25);
  assert.equal(kept.complete, false);
  // a part that came back replaces it, marked incomplete
  const part = await loadAddressHistory({ shown: remembered, read: async () => ({ transactions: txs(3, "new"), complete: false }) });
  assert.equal(part.transactions[0].transaction_id, "new0");
  assert.equal(part.complete, false);
  assert.equal(part.remember, false);
});

await test("history: unaccepted block rewards are filtered; a newer load wins", async () => {
  const belongs = (tx) => !tx.unaccepted;
  const result = await loadAddressHistory({ read: async () => ({ transactions: [{ transaction_id: "a" }, { transaction_id: "b", unaccepted: true }], complete: true }), belongs });
  assert.deepEqual(result.transactions.map((t) => t.transaction_id), ["a"]);
  let current = true;
  const stale = await loadAddressHistory({ read: async () => { current = false; return { transactions: txs(2), complete: true }; }, isCurrent: () => current });
  assert.equal(stale, null);
});

// --- The last list read, per address, while K runs ----------------------------------------------

await test("history memory: a copy per address, 12 addresses, dropped on an account switch", () => {
  assert.equal(HISTORY_MEMORY_LIMIT, 12);
  const memory = createAddressHistoryMemory();
  assert.equal(memory.transactions("kaspa:qa", "kaspa:qme"), null);
  const list = txs(3);
  memory.store(list, "kaspa:QA", "kaspa:qme");
  const back = memory.transactions("kaspa:qa", "kaspa:qme");
  assert.deepEqual(back, list);
  assert.notEqual(back, list, "a copy: a redraw can't change what's kept");
  for (let i = 0; i < 12; i += 1) memory.store(txs(1), `kaspa:q${i}`, "kaspa:qme");
  assert.equal(memory.transactions("kaspa:qa", "kaspa:qme"), null, "the oldest went first");
  assert.ok(memory.transactions("kaspa:q11", "kaspa:qme"));
  // storing again makes it the newest
  memory.store(txs(1), "kaspa:q0", "kaspa:qme");
  memory.store(txs(1), "kaspa:qz", "kaspa:qme");
  assert.ok(memory.transactions("kaspa:q0", "kaspa:qme"));
  assert.equal(memory.transactions("kaspa:q1", "kaspa:qme"), null);
  assert.equal(memory.transactions("kaspa:q11", "kaspa:qother"), null, "another account sees nothing");
  assert.equal(memory.transactions("kaspa:q11", "kaspa:qme"), null, "and the switch dropped it all");
  assert.equal(typeof addressHistoryMemory.store, "function");
});

await test("Manage Addresses: a spending address's history opens on its last list, else the newest 25", () => {
  const load = fnOf(app, "loadManageAddressTransactions");
  assert.match(load, /async function loadManageAddressTransactions\(address, listEl = manageAddressTransactionsList, \{ remember = listEl === spendingDetailTxList \} = \{\}\)/);
  assert.match(load, /const remembered = remember \? addressHistoryMemory\.transactions\(address, owner\) : null;\n\s+if \(remembered\) drawManageAddressTxRows\(listEl, address, remembered\);\n\s+else listEl\.innerHTML = '<div class="manage-address-empty">Loading…<\/div>';/);
  assert.match(load, /firstPage: remember,/);
  assert.match(load, /read: \(pageSize, maxTransactions\) => fetchAddressHistoryResult\(address, \{ baseUrl: getEndpoint\("kaspaApi"\), pageSize, maxTransactions \}\),/);
  assert.match(load, /belongs: transactionBelongsInHistory,/);
  assert.match(load, /if \(remember && loaded\.remember\) addressHistoryMemory\.store\(loaded\.transactions, address, owner\);/);
  assert.match(load, /drawManageAddressTxRows\(listEl, address, loaded\.transactions, \{ incomplete: !loaded\.complete \}\);/);
  const draw = fnOf(app, "drawManageAddressTxRows");
  assert.match(draw, /Could not load transactions\./);
  assert.match(draw, /Some transactions could not be loaded\./);
  assert.match(draw, /listEl\.querySelector\("\[data-manage-tx-retry\]"\)\?\.addEventListener\("click", \(\) => loadManageAddressTransactions\(address, listEl\)\);/);
  assert.match(css, /\/\* K 9e6d97bf: an address's history that read only part of its list/);
  assert.match(css, /\.manage-address-history-partial > span \{ color: var\(--ios-orange, #ff9f0a\);/);
  // the spending address screen passes its own list, so it remembers
  assert.match(app, /loadManageAddressTransactions\(address, spendingDetailTxList\);/);
});

await test("Cold Storage: an address's history opens on its last list and keeps it on a failed read", () => {
  const open = fnOf(cold, "showAddressScreen");
  assert.match(open, /const remembered = addressHistoryMemory\.transactions\(entry\.address, deps\.engine\?\.address\);\n\s+addrTxs = remembered \? \{ state: "ready", txs: remembered, error: null \} : \{ state: "loading", txs: \[\], error: null \};/);
  const load = fnOf(cold, "loadAddrTxs");
  assert.doesNotMatch(load, /firstPage/, "Cold Storage reads its 200 at once, as K's");
  assert.match(load, /shown,\n\s+read: \(pageSize, maxTransactions\) => fetchAddressHistoryResult\(entry\.address,/);
  assert.match(load, /if \(loaded\?\.remember\) addressHistoryMemory\.store\(loaded\.transactions, entry\.address, owner\);/);
  assert.match(load, /\? \{ state: "error", txs: \[\], error: "Could not load transactions\." \}\n\s+: \{ state: "ready", txs, error: null, incomplete: !complete \};/);
  assert.match(fnOf(cold, "addressTxRowsHtml"), /const partial = addrTxs\.incomplete\n\s+\? '<div class="manage-address-empty utxo-load-failed manage-address-history-partial"><span>Some transactions could not be loaded\.<\/span><button type="button" class="cold-inline-link" data-cold-txs-retry>Try Again<\/button><\/div>'/);
});

// --- Hot wallet history: Add to Portfolio, as Cold Storage's -------------------------------------

await test("hot wallet history: a transaction offers Add to Portfolio for the address it moved money for", () => {
  const draw = fnOf(app, "drawManageAddressTxRows");
  assert.match(draw, /openTransactionActionsSheet\(\{\n\s+txId: tx\.transaction_id,\n\s+outgoing: Boolean\(info\?\.isOutgoing\),\n\s+\/\/[^\n]+\n\s+amountSompi: info && !breakdown\?\.moved \? Number\(info\.amountSompi\) : null,\n\s+blockTime: tx\.block_time \? Number\(tx\.block_time\) : null,\n\s+sourceAddress: address,\n\s+\}\);/);
  // the app's panel (K 4b37172c transactionActionsPanel)
  const panel = fnOf(cold, "askTransactionActions");
  assert.match(panel, /\{ id: "portfolio", title: "Add to Portfolio", hint: "Records it as a buy or a sell in a portfolio of your choosing\.",/);
  assert.match(panel, /else if \(choice === "portfolio"\) startAddToPortfolio\(tx, sourceAddress\);/);
});

// --- A spending send reveals its fresh change slot only when change lands on it -----------------

await test("change: whether a built transaction pays the change address, by script", () => {
  const kaspa = { payToAddressScript: (address) => ({ version: 0, script: address === "kaspa:qchange" ? "AA20CC87" : "20dd" }) };
  const out = (script) => ({ value: 1n, scriptPublicKey: { version: 0, script } });
  assert.equal(transactionsPayAddress(kaspa, [{ outputs: [out("20ee"), out("aa20cc87")] }], "kaspa:qchange"), true);
  assert.equal(transactionsPayAddress(kaspa, [{ outputs: [out("20ee")] }], "kaspa:qchange"), false, "a Max: one output, to the recipient");
  assert.equal(transactionsPayAddress(kaspa, [{ outputs: [{ value: 1n, scriptPublicKey: "aa20cc87" }] }], "kaspa:qchange"), true, "a hex string too");
  // anything unreadable is not "no change"
  assert.equal(transactionsPayAddress({ payToAddressScript: () => { throw new Error("bad"); } }, [{ outputs: [out("20ee")] }], "kaspa:qx"), null);
  assert.equal(transactionsPayAddress(kaspa, [{ outputs: [{ value: 1n }] }], "kaspa:qchange"), null);
  assert.equal(transactionsPayAddress(kaspa, [], "kaspa:qchange"), null);
});

await test("change: the engine says whether change landed, on the result and on an error after the build", () => {
  const send = fnOf(engineTx, "sendKaspaNow");
  assert.match(send, /const changeLanded = changeTo !== sourceAddress\n\s+\? transactionsPayAddress\(kaspa, result\.transactions\.map\(\(pending\) => pending\?\.transaction\), changeTo\)\n\s+: null;/);
  assert.equal((send.match(/if \(error && typeof error === "object" && error\.changeLanded === undefined\) error\.changeLanded = changeLanded;/g) || []).length, 2, "signing and submitting");
  assert.match(send, /return \{ result, txids, changeLanded, sourceEmptied, changeAddress: changeElsewhere, spentOutpoints: spentBy\(result\) \};\n\}$/);
  // built after the chain check, before anything is signed
  assert.ok(send.indexOf("const changeLanded") > send.indexOf("chainNeedsCompoundError()"));
  assert.ok(send.indexOf("const changeLanded") < send.indexOf("pending.sign("));
});

await test("change: only a known no-change send holds the reveal back; an unknown outcome reveals only if change was built", () => {
  const src = [fnOf(app, "freshChangeLanded"), fnOf(app, "keepChangeVisibleIfOutcomeUnknown")].join("\n");
  const steps = [];
  // eslint-disable-next-line no-new-func
  const { freshChangeLanded, keepChangeVisibleIfOutcomeUnknown } = new Function("SEND_OUTCOME_UNKNOWN", "runPostSubmitStep", "revealSpendingChangeAddress",
    `${src}\nreturn { freshChangeLanded, keepChangeVisibleIfOutcomeUnknown };`)("SEND_OUTCOME_UNKNOWN", (label, step) => { steps.push(label); step(); }, () => {});
  assert.equal(freshChangeLanded({ changeLanded: true }), true);
  assert.equal(freshChangeLanded({ changeLanded: false }), false);
  assert.equal(freshChangeLanded({ changeLanded: null }), true, "couldn't be read: reveal, as before");
  assert.equal(freshChangeLanded({}), true);
  assert.equal(freshChangeLanded(null), true);
  const fresh = { index: 1_000_003, address: "kaspa:pfresh" };
  const noted = [];
  const keep = keepChangeVisibleIfOutcomeUnknown(fresh, "kaspa:qowner", (f, owner) => noted.push([f.index, owner]));
  const unknown = (changeLanded) => Object.assign(new Error("no answer"), { code: "SEND_OUTCOME_UNKNOWN", changeLanded });
  assert.throws(() => keep(unknown(true)));
  assert.deepEqual(noted, [[1_000_003, "kaspa:qowner"]]);
  assert.throws(() => keep(unknown(false)));
  assert.equal(noted.length, 1, "a Max whose answer never came: no empty slot revealed");
  assert.throws(() => keep(unknown(undefined)));
  assert.equal(noted.length, 2, "failed before the build said: revealed, as before");
  assert.throws(() => keep(Object.assign(new Error("refused"), { changeLanded: true })));
  assert.equal(noted.length, 2, "a refused send reveals nothing");
});

await test("change: every spending send with a fresh slot reveals (or moves the primary) only when change landed", () => {
  // Send KAS from a spending address: rotate the primary or reveal, only with change on the slot
  // Since K 46bde0ad every one goes through its change plan, whose settle() reveals (or replaces
  // the source, or moves the primary) only when change landed on the slot.
  assert.match(app, /\.then\(\(result\) => \{ runPostSubmitStep\("Change-address rotation", \(\) => plan\.settle\(result\)\); return result; \}\)\)/);
  // an instant tip, a KaPost tip and a chat payment from a spending address
  assert.match(app, /if \(changePlan\) runPostSubmitStep\("Change-address reveal", \(\) => changePlan\.settle\(result\)\);/);
  assert.match(app, /if \(tipChange\) runPostSubmitStep\("Change-address reveal", \(\) => tipChange\.settle\(result\)\);/);
  assert.match(app, /runPostSubmitStep\("Change-address reveal", \(\) => payChange\.settle\(result\)\);/);
  const plan = app.slice(app.indexOf("async function spendingChangePlan("), app.indexOf("async function spendingChangePlan(") + 4000);
  assert.match(plan, /if \(!slot \|\| !freshChangeLanded\(result\)\) return;/);
  assert.doesNotMatch(app, /if \((fresh|tipFresh|payFresh)\) runPostSubmitStep/);
});

console.log(`\nios 9e6d97bf wallet: ${passed} passed`);
