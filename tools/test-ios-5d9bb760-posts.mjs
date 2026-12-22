// K iOS 5d9bb760 (AUDIT_2026-12-01.md), the Posts scheduled-posts side:
//  - scheduled posts can be edited (text and time) until 2 minutes before they go out: the new
//    version is signed on exactly the original's coins, its fee bumped a sompi at a time until its
//    txid is one no earlier version had (H1, `previousIds`); the row is busy while it saves (no tap,
//    cancel or submit); the original is cancelled first - a NOT_FOUND for one the indexer held is
//    checked against the node and reported as already gone out (M5) - then the new one scheduled;
//    on failure the text goes to Drafts; "sends from this browser" when the indexer didn't take it;
//  - Posts off cancels and deletes every scheduled post (purgeForPostsOff, L13): owed cancels are
//    the only Posts indexer calls made while Posts is off, retried each pass.
// M7 (Posts notifications start after sign-in) isn't ported: Desktop's notification poll runs from
// initKaPosts on its own interval whatever the account, and an account's activation zeroes its
// last-poll time, so the first tick after a sign-in asks.
// Pure functions under node, then source checks. Run from the repo root:
//
//   node tools/test-ios-5d9bb760-posts.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const K = await import("../engine/kaposts.js");
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const ui = read("ui/kaposts.js");
const engineSource = read("engine/kaposts.js");
const css = read("ui/kaposts-scheduled.css");

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const txid = (n) => n.toString(16).padStart(64, "0");
const sha = (text) => createHash("sha256").update(text).digest("hex");
const entry = (over = {}) => ({
  id: txid(1), text: "gm", notBefore: Date.now() + 3_600_000, spentOutpoints: [`${txid(90)}:0`],
  onServer: true, status: "scheduled", error: null, submittedAt: null, ...over,
});

// --- versions: ids and fee bumps (H1) ---------------------------------------------------------------

await test("every version's id is kept: allIds and the next version's previousIds", () => {
  assert.deepEqual([...K.scheduledEntryAllIds(entry())], [txid(1)]);
  const twice = entry({ id: txid(3), previousIds: [txid(1), txid(2)] });
  assert.deepEqual([...K.scheduledEntryAllIds(twice)].sort(), [txid(1), txid(2), txid(3)]);
  assert.deepEqual(K.scheduledEditPreviousIds(entry()), [txid(1)]);
  assert.deepEqual(K.scheduledEditPreviousIds(twice), [txid(1), txid(2), txid(3)], "oldest first, the original's own last");
});

await test("the fee goes up a sompi at a time until the id is one no version had (H1's example)", () => {
  // The same text on the same coins at the same fee is the same id (a txid leaves the signature out).
  const build = (text) => (extra) => ({ txId: sha(`${text}|coins|${extra}`), extra });
  const a = build("a")(0).txId;
  // a time-only edit builds A's bytes again: bumped to B
  const b = K.pickUnusedScheduledVersion({ build: build("a"), avoidingIds: [a] });
  assert.equal(b.extra, 1);
  // a second time-only edit builds A again, then B again: bumped to C, never back to either
  const c = K.pickUnusedScheduledVersion({ build: build("a"), avoidingIds: new Set([a, b.txId]) });
  assert.equal(c.extra, 2);
  assert.ok(![a, b.txId].includes(c.txId));
  // "a" -> "b" -> "a": the undo lands on neither earlier id
  const textB = K.pickUnusedScheduledVersion({ build: build("b"), avoidingIds: [a] });
  const back = K.pickUnusedScheduledVersion({ build: build("a"), avoidingIds: [a, textB.txId] });
  assert.notEqual(back.txId, a);
  // ids compare without case
  assert.equal(K.pickUnusedScheduledVersion({ build: build("a"), avoidingIds: [a.toUpperCase()] }).extra, 1);
  // count + 1 builds at most
  let calls = 0;
  assert.throws(() => K.pickUnusedScheduledVersion({ build: () => { calls += 1; return { txId: a }; }, avoidingIds: [a, txid(5)] }));
  assert.equal(calls, 3);
});

await test("an edit spends exactly the original's coins, in its order; one gone means it went out", () => {
  const utxo = (n, i = 0) => ({ outpoint: { transactionId: txid(n), index: i }, amount: 100_000_000n });
  const list = [utxo(7), utxo(8, 1), utxo(9)];
  const coins = K.scheduledEditCoins([`${txid(9)}:0`, `${txid(7)}:0`], list);
  assert.deepEqual(coins.map((c) => c.outpoint.transactionId), [txid(9), txid(7)]);
  assert.equal(K.scheduledEditCoins([`${txid(9)}:0`, `${txid(6)}:0`], list), null, "a coin is gone");
  assert.equal(K.scheduledEditCoins([], list), null);
  assert.equal(K.scheduledEditCoins([`${txid(9)}:0`, `${txid(9)}:0`], list), null);
  assert.equal(K.scheduledCoinsGone(entry({ spentOutpoints: [`${txid(7)}:0`] }), list), false);
  assert.equal(K.scheduledCoinsGone(entry({ spentOutpoints: [`${txid(7)}:0`, `${txid(6)}:0`] }), list), true);
});

function fakeEngine({ utxos, fee = 2_000n }) {
  const signedFees = [];
  const engine = {
    address: "kaspa:qtest",
    privateKeyHex: "11".repeat(32),
    privateKey: { toPublicKey: () => ({ toString: () => `02${"ab".repeat(32)}` }) },
    async connect() {},
    async withRpc(fn) { return fn({ getUtxosByAddresses: async () => ({ entries: utxos }) }); },
    kaspa: {
      signMessage: () => "5160",
      createTransaction: (inputs, outputs, priority, payload) => ({ inputs, outputs, payload }),
      calculateTransactionFee: (network, tx) => (tx.inputs.length > 2 ? undefined : fee),
      signTransaction(tx) {
        const keys = tx.inputs.map((e) => `${e.outpoint.transactionId}:${e.outpoint.index}`);
        signedFees.push(tx.outputs[0].amount);
        return {
          id: sha(`${keys.join(",")}|${tx.outputs[0].amount}|${new TextDecoder().decode(tx.payload)}`),
          serializeToObject: () => ({ inputs: tx.inputs.map((e) => ({ transactionId: e.outpoint.transactionId, index: e.outpoint.index })), outputs: [] }),
        };
      },
    },
  };
  return { engine, signedFees };
}

await test("buildScheduledPost(reusing, avoidingIds): the original's coins, a bumped fee, no split", async () => {
  const utxos = [
    { outpoint: { transactionId: txid(7), index: 0 }, amount: 500_000_000n, blockDaaScore: 5n },
    { outpoint: { transactionId: txid(8), index: 1 }, amount: 300_000_000n, blockDaaScore: 5n },
  ];
  const reusing = [`${txid(8)}:1`, `${txid(7)}:0`];
  const { engine, signedFees } = fakeEngine({ utxos });
  const first = await K.buildScheduledPost({ engine, text: "gm", reusing, avoidingIds: [] });
  assert.deepEqual(first.spentOutpoints, reusing, "exactly the original's coins, in its order");
  assert.equal(signedFees.at(-1), 800_000_000n - 2_000n);
  const again = await K.buildScheduledPost({ engine, text: "gm", reusing, avoidingIds: [first.txId] });
  assert.notEqual(again.txId, first.txId);
  assert.equal(signedFees.at(-1), 800_000_000n - 2_001n, "one sompi more fee");
  // a coin gone: it went out only when a version is in a mempool or on chain (K 46bde0ad L16,
  // tools/test-ios-46bde0ad-posts.mjs); here one is in the mempool
  const gone = fakeEngine({ utxos: utxos.slice(0, 1) });
  gone.engine.getMempoolEntry = async (id) => id === txid(42);
  await assert.rejects(K.buildScheduledPost({ engine: gone.engine, text: "gm", reusing, avoidingIds: [txid(42)], isOnChain: async () => false }), (error) => error.code === K.KAPOSTS_SCHEDULED_ALREADY_SENT && error.message === K.KAPOSTS_SCHEDULED_EDIT_GONE_OUT);
  // over the standard mass (the SDK's fee is undefined): refused before anything is cancelled
  const three = [...utxos, { outpoint: { transactionId: txid(9), index: 0 }, amount: 100_000_000n, blockDaaScore: 5n }];
  const heavy = fakeEngine({ utxos: three });
  await assert.rejects(K.buildScheduledPost({ engine: heavy.engine, text: "gm", reusing: three.map((u) => `${u.outpoint.transactionId}:${u.outpoint.index}`), avoidingIds: [] }), new RegExp(K.KAPOSTS_SCHEDULED_TOO_LONG_FOR_COINS.slice(0, 30)));
});

// --- the edit window and the busy row (M5) ----------------------------------------------------------

await test("editable until 2 minutes before, while scheduled and not being saved", () => {
  const now = 1_000_000;
  assert.equal(K.KAPOSTS_SCHEDULED_EDIT_MARGIN_MS, 120_000);
  assert.equal(K.canEditScheduledEntry(entry({ notBefore: now + 120_001 }), { now }), true);
  assert.equal(K.canEditScheduledEntry(entry({ notBefore: now + 120_000 }), { now }), false, "the cutoff itself");
  assert.equal(K.canEditScheduledEntry(entry({ notBefore: now + 3_600_000, status: "submitted" }), { now }), false);
  assert.equal(K.canEditScheduledEntry(entry({ notBefore: now + 3_600_000 }), { now, editing: new Set([txid(1)]) }), false);
});

function cancelArgs(e, over = {}) {
  const calls = { cancel: 0, removed: [], remembered: [], submitted: [], gone: 0 };
  const inFlight = new Set();
  const args = {
    id: e.id, readEntries: () => [e], inFlight,
    cancelOnServer: async () => { calls.cancel += 1; assert.ok(inFlight.has(e.id), "held in flight while the indexer is asked"); },
    hasGoneOut: async () => { calls.gone += 1; return false; },
    markSubmitted: (x) => calls.submitted.push(x.id),
    remove: (x) => calls.removed.push(x.id),
    rememberCancel: (id) => calls.remembered.push(id),
    ...over,
  };
  return { args, calls, inFlight };
}
const notFound = () => Object.assign(new Error("KaPost indexer request failed (404)"), { indexerAnswered: true, apiCode: "NOT_FOUND" });

await test("the edit's cancel: read afresh, the margin again, then the indexer", async () => {
  const e = entry();
  const ok = cancelArgs(e);
  assert.deepEqual(await K.cancelScheduledEntryForEdit(ok.args), { cancelled: e });
  assert.deepEqual(ok.calls.removed, [e.id]);
  assert.equal(ok.inFlight.size, 0);
  const late = cancelArgs(entry({ notBefore: Date.now() + 60_000 }));
  assert.deepEqual(await K.cancelScheduledEntryForEdit(late.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_ABOUT_TO_GO });
  assert.equal(late.calls.cancel, 0);
  const missing = cancelArgs(e, { readEntries: () => [] });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(missing.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_CHANGED });
  const sent = cancelArgs(entry({ status: "submitted" }));
  assert.deepEqual(await K.cancelScheduledEntryForEdit(sent.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_GONE_OUT });
  const owed = cancelArgs(e, { pendingCancels: () => [e.id] });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(owed.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_CHANGED });
  const switched = cancelArgs(e, { stillOurs: () => false });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(switched.args), { refused: K.KAPOSTS_SCHEDULED_ACCOUNT_CHANGED });
  assert.equal(owed.calls.cancel + switched.calls.cancel + missing.calls.cancel, 0);
});

await test("NOT_FOUND for a post the indexer held is checked against the node", async () => {
  const held = entry();
  const sent = cancelArgs(held, { cancelOnServer: async () => { throw notFound(); }, hasGoneOut: async () => true });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(sent.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_GONE_OUT });
  assert.deepEqual(sent.calls.submitted, [held.id], "marked as gone out");
  assert.deepEqual(sent.calls.removed, []);
  const unknown = cancelArgs(held, { cancelOnServer: async () => { throw notFound(); }, hasGoneOut: async () => null });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(unknown.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_UNCHECKED });
  assert.deepEqual(unknown.calls.removed, []);
  const thrown = cancelArgs(held, { cancelOnServer: async () => { throw notFound(); }, hasGoneOut: async () => { throw new Error("offline"); } });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(thrown.args), { refused: K.KAPOSTS_SCHEDULED_EDIT_UNCHECKED });
  const still = cancelArgs(held, { cancelOnServer: async () => { throw notFound(); } });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(still.args), { cancelled: held });
  assert.equal(still.calls.gone, 1);
  // kept only here: NOT_FOUND is nothing to cancel, and the node isn't asked
  const local = entry({ onServer: false });
  const here = cancelArgs(local, { cancelOnServer: async () => { throw notFound(); } });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(here.args), { cancelled: local });
  assert.equal(here.calls.gone, 0);
});

await test("any other answer: the indexer's post stays scheduled; a local one is cancelled and owed", async () => {
  const fail = async () => { throw Object.assign(new Error("429"), { indexerAnswered: true, apiCode: "RATE_LIMITED" }); };
  const held = cancelArgs(entry(), { cancelOnServer: fail });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(held.args), { refused: K.KAPOSTS_SCHEDULED_CANCEL_UNREACHED });
  assert.deepEqual(held.calls.removed, []);
  const local = entry({ onServer: false });
  const here = cancelArgs(local, { cancelOnServer: fail });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(here.args), { cancelled: local });
  assert.deepEqual(here.calls.remembered, [local.id]);
});

await test("a row being saved: no cancel, no remove, no submit", async () => {
  const e = entry({ notBefore: 1 });
  let asked = 0;
  const editing = new Set([e.id]);
  const problem = await K.cancelScheduledEntry({ id: e.id, readEntries: () => [e], inFlight: new Set(), editing, cancelOnServer: async () => { asked += 1; }, remove: () => { asked += 1; } });
  assert.equal(problem, K.KAPOSTS_SCHEDULED_EDIT_SAVING);
  assert.equal(problem, "This post's changes are being saved. Try again in a moment.");
  let submitted = 0;
  await K.submitDueScheduledPosts({ readEntries: () => [{ ...e, onServer: false }], inFlight: new Set(), editing, now: 10, submit: async () => { submitted += 1; }, handToIndexer: async () => {} });
  assert.equal(asked + submitted, 0);
});

// --- Posts off (L13) --------------------------------------------------------------------------------

await test("Posts off: every scheduled post becomes an owed cancel and the list empties", () => {
  const out = K.purgeScheduledForPostsOff([entry(), entry({ id: txid(2), status: "submitted" }), entry({ id: txid(3), onServer: false })], [txid(9), txid(3)]);
  assert.deepEqual(out.entries, []);
  assert.deepEqual(out.pending, [txid(9), txid(3), txid(1)]);
});

await test("Posts off: nothing goes out, nothing is scheduled with the indexer or asked of it", async () => {
  let submitted = 0;
  let on = true;
  const entries = [entry({ id: txid(1), onServer: false, notBefore: 1 }), entry({ id: txid(2), onServer: false, notBefore: 1 })];
  await K.submitDueScheduledPosts({ readEntries: () => entries, inFlight: new Set(), postsOn: () => on, now: 10, submit: async () => { submitted += 1; on = false; }, handToIndexer: async () => {} });
  assert.equal(submitted, 1, "turned off during the first's wait: the second stays");
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched += 1; throw new Error("no network in tests"); };
  try {
    await assert.rejects(K.scheduleOnServer({ engine: {}, txId: txid(1), notBeforeMs: 1, restJson: {}, postsOn: false }), (error) => error.message === K.KAPOSTS_POSTS_OFF && error.code === K.KAPOSTS_POSTS_OFF_CODE);
    await assert.rejects(K.fetchScheduledPosts({ engine: {}, postsOn: false }), new RegExp(K.KAPOSTS_POSTS_OFF));
    assert.equal(fetched, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(K.KAPOSTS_POSTS_OFF, "Posts is turned off.");
});

// --- ui/kaposts.js -----------------------------------------------------------------------------------

await test("ui: Posts off purges, and owed cancels are the only call made then", () => {
  // scheduledPostsGoOut: Posts on, or a wallet-only account, which still sends what it scheduled (K 953af3a1 M5)
  assert.match(fnSource(ui, "loadScheduled"), /if \(!scheduledPostsGoOut\(\) && scheduledPosts\.length\) purgeScheduledPostsForPostsOff\(\)/);
  const due = fnSource(ui, "sendDueScheduledNow");
  assert.ok(due.indexOf("if (!scheduledPostsGoOut()) { await purgeScheduledPostsForPostsOff(); return; }") < due.indexOf("flushScheduledCancels()"));
  assert.match(due, /editing: scheduledEditing,\n\s*postsOn: scheduledPostsGoOut,/);
  assert.match(due, /scheduleOnServer\(\{ [^}]*postsOn: scheduledPostsGoOut\(\) \}\)/);
  const refresh = fnSource(ui, "refreshScheduledFromServer");
  assert.ok(refresh.indexOf("if (!scheduledPostsGoOut()) { await purgeScheduledPostsForPostsOff(); return; }") < refresh.indexOf("fetchScheduledPosts("));
  const purge = fnSource(ui, "purgeScheduledPostsForPostsOff");
  assert.match(purge, /purgeScheduledForPostsOff\(scheduledPosts, pendingScheduledCancels\(\)\)/);
  assert.ok(purge.indexOf("saveScheduled();") < purge.indexOf("await flushScheduledCancels()"), "the list empties before the indexer is told");
  const add = fnSource(ui, "addScheduledEntry");
  assert.match(add, /if \(!postsFeatureOn\(\)\) return null;/);
  assert.match(add, /await scheduleOnServer\(\{ [^}]*postsOn: postsFeatureOn\(\) \}\);\n[\s\S]*if \(!postsFeatureOn\(\)\) \{\n\s*savePendingScheduledCancels\(/, "turned off while asked: its cancel is owed too");
});

await test("ui: saving an edit holds the row, builds on the original's coins, cancels, then schedules", () => {
  const save = fnSource(ui, "saveScheduledEdit");
  const order = [
    // K 46bde0ad (L12, L15): a refusal keeps the words in Drafts; the cutoff on the indexer's clock
    "if (!beginScheduledEdit(id)) { refuse(KAPOSTS_SCHEDULED_EDIT_BUSY); return; }",
    "const current = scheduledPosts.find((e) => e.id === id);",
    "current.notBefore - kaPostIndexerAwareNow() <= KAPOSTS_SCHEDULED_EDIT_MARGIN_MS",
    "await mentionedPubkeysFor(text)",
    "reusing: current.spentOutpoints || [], avoidingIds: scheduledEntryAllIds(current),",
    "await cancelScheduledEntryForEdit({",
    "const previousIds = scheduledEditPreviousIds(outcome.cancelled);",
    "cancelled = true;",
    "await addScheduledEntry(built, text, notBefore, { owner, previousIds });",
    "- sends from this browser`",
    "saveRescuedScheduledDraft(text, owner.account)",
    "endScheduledEdit(id);",
  ];
  let at = -1;
  for (const piece of order) {
    const next = save.indexOf(piece, at + 1);
    assert.ok(next > at, `in order: ${piece}`);
    at = next;
  }
  assert.match(save, /hasGoneOut: \(entry\) => scheduledPostHasGoneOut\(\{ engine: deps\.engine, entry, address: owner\.account \}\)/);
  assert.match(save, /say\(owner\.still\(\) \? KAPOSTS_SCHEDULED_EDIT_RESCUED : KAPOSTS_SCHEDULED_EDIT_RESCUED_ELSEWHERE\)/);
  assert.match(save, /\} finally \{\n\s*endScheduledEdit\(id\);/);
  assert.equal(K.KAPOSTS_SCHEDULED_EDIT_RESCUED, "Couldn't schedule the edited post. It's saved in Drafts.");
  // the coins stay held from other builds for the whole edit
  assert.match(fnSource(ui, "reservedOutpoints"), /\.\.\.\[\.\.\.scheduledEditHeld\.values\(\)\]\.flat\(\),/);
  assert.match(fnSource(ui, "beginScheduledEdit"), /if \(scheduledInFlight\.has\(id\) \|\| scheduledEditing\.has\(id\)\) return false;/);
  assert.match(fnSource(ui, "cancelScheduledPost"), /editing: scheduledEditing,/);
  // rescued under the owner's Drafts, only while that account is still in this browser
  const rescue = fnSource(ui, "saveRescuedScheduledDraft");
  assert.match(rescue, /deps\.accountScopedKey\(SCHEDULED_KEY, address\)\) == null\) return false;/);
  assert.match(rescue, /deps\.accountScopedKey\(KAPOSTS_DRAFTS_KEY, address\)/);
});

await test("ui: the Scheduled screen - tap or swipe right to edit, a pencil, a busy row, redrawn each minute", () => {
  const panel = fnSource(ui, "scheduledPanelHtml");
  assert.match(panel, /const editable = canEditScheduledEntry\(entry, \{ editing: scheduledEditing, now \}\);/);
  assert.match(panel, /data-kaposts-edit-scheduled="\$\{id\}"/);
  assert.match(panel, /kaposts-scheduled-pencil/);
  assert.match(panel, /data-kaposts-cancel-scheduled="\$\{id\}"\$\{saving \? " disabled" : ""\}/);
  assert.match(panel, /data-kaposts-scheduled-swipe="\$\{id\}"/);
  assert.match(ui, /const editScheduled = event\.target\.closest\("\[data-kaposts-edit-scheduled\]"\);\n\s*if \(editScheduled\) \{\n\s*openScheduledEdit\(/);
  assert.match(fnSource(ui, "openScheduledEdit"), /if \(!entry \|\| !canEditScheduledEntry\(entry, \{ editing: scheduledEditing \}\)\) return;/);
  assert.match(fnSource(ui, "attachScheduledRowSwipes"), /canEditScheduledEntry\(/);
  assert.match(fnSource(ui, "startScheduledMinuteRedraw"), /60_000 - \(Date\.now\(\) % 60_000\)/);
  assert.match(ui, /attachScheduledRowSwipes\(\);\n\s*startScheduledMinuteRedraw\(\);/);
  assert.match(ui, /import "\.\/kaposts-scheduled\.css";/);
  assert.match(css, /\.kaposts-scheduled-saving \{/);
});

await test("ui: the composer as Edit Scheduled Post - Save, no poll or thread, the time can't be cleared", () => {
  const thread = fnSource(ui, "renderComposerThreadUi");
  assert.match(thread, /composerScheduledEdit \? "Edit Scheduled Post"/);
  assert.match(thread, /composerEditTarget \|\| composerScheduledEdit \? "Save"/);
  assert.match(thread, /Boolean\(composerScheduledEdit\) \|\| Boolean\(quickCompose\)/);
  assert.match(fnSource(ui, "composerExtrasAllowed"), /!composerScheduledEdit/);
  const extras = fnSource(ui, "renderComposerExtras");
  assert.match(extras, /const scheduleAllowed = allowed \|\| Boolean\(composerScheduledEdit\);/);
  assert.match(extras, /pollToggle\.hidden = !allowed;/);
  assert.match(extras, /remove\.hidden = Boolean\(composerScheduledEdit\);/);
  assert.match(fnSource(ui, "closeComposer"), /if \(composerScheduledEdit\) save = false;/);
  assert.match(ui, /if \(composerScheduledEdit\) \{\n\s*const edit = composerScheduledEdit;[\s\S]{0,260}closeComposer\(\{ keepDraft: false \}\);\n\s*saveScheduledEdit\(edit, editedText, at\)/);
});

await test("engine: comments cite K 5d9bb760", () => {
  assert.match(engineSource, /K 5d9bb760 buildPayloadSelfSendTxSpendingAll/);
  assert.match(engineSource, /K 5d9bb760 purgeForPostsOff/);
  assert.match(engineSource, /K 5d9bb760 cancelForEdit/);
});

console.log(`\n${passed} passed`);
