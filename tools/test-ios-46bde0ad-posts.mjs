// K iOS 46bde0ad (AUDIT_2026-12-01-2.md, AUDIT_2026-12-01-3.md), the Posts, usernames, Nextcloud and
// indexer side:
//  - scheduled posts: a cancel whose answer was lost is checked against the indexer's list once (M5),
//    remembered, and rescheduled if the indexer did cancel it; another cancel the indexer made is
//    marked "cancelled on the server"; owed cancels re-read before writing back (L11); a refused edit
//    keeps its words in Drafts (L12); the edit cutoff on the indexer's clock (L15); a missing coin is
//    "gone out" only with a version in a mempool or on chain (L16, P4); Posts off keeps the words in
//    Drafts and asks first (M6, D4); nothing posts with Posts off (L13); a Posts profile's Tip;
//  - usernames: Username Fees' All Time counted from the genesis for an old copy, adopted only once
//    the copy has caught up (L25, R1), a failed rebuild waits 6 hours (R5); an indexer error is not
//    "no totals" and a failed 30-day page falls back (L29); an offer seen again after `applied` forgot
//    it isn't added twice (D3); Failures show a sentence, not their detail (L28); readOwnersOfNames
//    says whether the read completed (S2's registry half);
//  - Nextcloud: a backup writes only while the file is the one it read, else merges again (R7);
//  - the indexer probe falls back from /metrics to /stats and /broadcast-channels (U1).
// Pure functions under node, then source checks. No network. Run from the repo root:
//
//   node tools/test-ios-46bde0ad-posts.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// engine/network.js reads the network once, at import: testnet-10, as the names vectors are
globalThis.localStorage = {
  getItem: (k) => (k === "kachat-network-v1" ? "testnet" : null),
  setItem: () => {},
  removeItem: () => {},
};
// no request leaves this test
globalThis.fetch = async () => { throw new TypeError("no network in tests"); };

const K = await import("../engine/kaposts.js");
const C = await import("../engine/kachat-names/codec.js");
const T = await import("../engine/kachat-names/transaction.js");
const M = await import("../engine/kachat-names/manifest.js");
const R = await import("../engine/kachat-names/registry-state.js");
const { KachatNamesRegistry } = await import("../engine/kachat-names/registry.js");
const H = await import("../engine/indexer-health.js");
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const ui = read("ui/kaposts.js");
const engineSource = read("engine/kaposts.js");
const registrySource = read("engine/kachat-names/registry.js");
const nextcloud = read("ui/nextcloud.js");
const market = read("ui/kachat-market.js");
const namesLive = read("ui/kachat-names-live.js");
const hubSettings = read("ui/hub-settings.js");
const app = read("ui/app.js");

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
function methodSource(source, name) {
  const start = source.indexOf(`  ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const txid = (n) => n.toString(16).padStart(64, "0");
const entry = (over = {}) => ({
  id: txid(1), text: "gm", notBefore: Date.now() + 3_600_000, spentOutpoints: [`${txid(90)}:0`],
  onServer: true, status: "scheduled", error: null, submittedAt: null, ...over,
});

// --- M5: a cancel whose answer was lost ---------------------------------------------------------------

function cancelArgs(e, over = {}) {
  const calls = { removed: [], remembered: [], lost: [], forgot: [], asked: 0 };
  const args = {
    id: e.id, readEntries: () => [e], inFlight: new Set(),
    cancelOnServer: async () => { throw Object.assign(new Error("timed out"), { name: "AbortError" }); },
    hasGoneOut: async () => false,
    remove: (x) => calls.removed.push(x.id),
    rememberCancel: (id) => calls.remembered.push(id),
    rememberLostCancel: (id) => calls.lost.push(id),
    forgetLostCancel: (id) => calls.forgot.push(id),
    isCancelledOnServer: async () => { calls.asked += 1; return false; },
    ...over,
  };
  return { args, calls };
}

await test("an edit's cancel with no answer: the indexer is asked once; listed cancelled, the edit goes on", async () => {
  const held = entry();
  const landed = cancelArgs(held, { isCancelledOnServer: async () => true });
  assert.deepEqual(await K.cancelScheduledEntryForEdit(landed.args), { cancelled: held });
  assert.deepEqual(landed.calls.removed, [held.id]);
  assert.deepEqual(landed.calls.forgot, [held.id], "no longer a lost cancel");
  // not listed cancelled (or the list couldn't be read): still scheduled, said so, and remembered
  for (const answer of [false, null]) {
    const kept = cancelArgs(held, { isCancelledOnServer: async () => { kept.calls.asked += 1; return answer; } });
    assert.deepEqual(await K.cancelScheduledEntryForEdit(kept.args), { refused: K.KAPOSTS_SCHEDULED_CANCEL_UNREACHED });
    assert.equal(kept.calls.asked, 1);
    assert.deepEqual(kept.calls.lost, [held.id]);
    assert.deepEqual(kept.calls.removed, []);
  }
  // kept only here: owed, as before, and the indexer's list isn't asked
  const local = entry({ onServer: false });
  const here = cancelArgs(local);
  assert.deepEqual(await K.cancelScheduledEntryForEdit(here.args), { cancelled: local });
  assert.deepEqual(here.calls.remembered, [local.id]);
  assert.equal(here.calls.asked, 0);
});

await test("a plain cancel with no answer: carried on when the indexer lists it cancelled", async () => {
  const held = entry();
  const fail = async () => { throw new Error("502"); };
  let removed = 0;
  let forgot = 0;
  const base = { id: held.id, readEntries: () => [held], inFlight: new Set(), cancelOnServer: fail, remove: () => { removed += 1; }, forgetLostCancel: () => { forgot += 1; } };
  assert.equal(await K.cancelScheduledEntry({ ...base, isCancelledOnServer: async () => true }), null);
  assert.equal(removed, 1);
  assert.equal(forgot, 1);
  assert.equal(await K.cancelScheduledEntry({ ...base, isCancelledOnServer: async () => false }), K.KAPOSTS_SCHEDULED_CANCEL_UNREACHED);
  assert.equal(removed, 1, "still scheduled");
});

await test("the indexer's list: a lost cancel it did cancel is rescheduled; any other cancel is marked", () => {
  const lost = entry({ id: txid(1) });
  const other = entry({ id: txid(2) });
  const owed = entry({ id: txid(3) });
  const busy = entry({ id: txid(4) });
  const remote = [lost, other, owed, busy].map((e) => ({ txId: e.id, status: "cancelled" }));
  const toReschedule = [];
  const changed = K.applyScheduledOutcomes([lost, other, owed, busy], remote, new Set(), Date.now(), {
    lost: [txid(1)], owed: [txid(3)], editing: new Set([txid(4)]), toReschedule,
  });
  assert.equal(changed, true);
  assert.deepEqual(toReschedule, [txid(1)]);
  assert.equal(lost.status, "scheduled", "left for the reschedule");
  assert.equal(other.status, "cancelled");
  assert.equal(other.error, "This post was cancelled on the server, so it won't go out.");
  assert.equal(owed.status, "cancelled", "this browser's own cancel, still owed: the plain status, no note");
  assert.equal(owed.error, null);
  assert.equal(busy.status, "scheduled", "being edited: left alone");
  assert.equal(K.scheduledListedCancelled(remote, txid(2)), true);
  assert.equal(K.scheduledListedCancelled([{ txId: txid(2), status: "scheduled" }], txid(2)), false);
  assert.equal(K.scheduledListedCancelled([], txid(2)), false);
});

await test("a lost cancel brings the indexer's list early, before the post's time", () => {
  const future = entry({ notBefore: Date.now() + 3_600_000 });
  assert.equal(K.scheduledPostsAwaitIndexer([future]), false);
  assert.equal(K.scheduledPostsAwaitIndexer([future], Date.now(), [future.id]), true);
  assert.equal(K.scheduledPostsAwaitIndexer([{ ...future, onServer: false }], Date.now(), [future.id]), false);
});

// --- L11: owed cancels re-read before writing back -----------------------------------------------------

await test("a flush writes back the list as it stands, less what was answered", async () => {
  const asked = [];
  const left = await K.flushPendingScheduledCancels({
    ids: [txid(1), txid(2), txid(3)],
    cancel: async (id) => {
      asked.push(id);
      if (id === txid(2)) throw new Error("offline");
      if (id === txid(3)) throw Object.assign(new Error("404"), { apiCode: "NOT_FOUND" });
    },
  });
  assert.deepEqual(left, [txid(2)]);
  // a cancel recorded during the waits (txid 9) stays owed
  assert.deepEqual(K.owedScheduledCancelsAfterFlush([txid(1), txid(2), txid(3), txid(9)], [txid(1), txid(2), txid(3)], left), [txid(2), txid(9)]);
  // an account switch mid-flush: the rest wait for their own account
  let ours = true;
  const rest = await K.flushPendingScheduledCancels({ ids: [txid(1), txid(2)], stillOurs: () => ours, cancel: async () => { ours = false; } });
  assert.deepEqual(rest, [txid(2)]);
  const flush = fnSource(ui, "flushScheduledCancels");
  assert.match(flush, /localStorage\.getItem\(deps\.accountScopedKey\(KAPOSTS_PENDING_CANCELS_KEY, owner\)\)/);
  assert.match(flush, /if \(raw == null\) return;/, "not written back once the account's list was removed");
  assert.match(flush, /savePendingScheduledCancels\(owedScheduledCancelsAfterFlush\(current, ids, left\), owner\)/);
});

// --- L15: the indexer's clock --------------------------------------------------------------------------

await test("the edit cutoff counts from the indexer's clock when it runs ahead", () => {
  const at = 10_000_000;
  const ahead = K.nextKaPostIndexerClock(null, at + 90_000, at);
  assert.deepEqual(ahead, { offsetMs: 90_000, at });
  assert.equal(K.kaPostIndexerAwareNowFrom(ahead, at + 5_000), at + 5_000 + 90_000 + 1000, "a second more for the header's whole seconds");
  // never earlier than this computer's clock, and only from an answer in the last 30 minutes
  assert.equal(K.kaPostIndexerAwareNowFrom(K.nextKaPostIndexerClock(null, at - 60_000, at), at), at);
  assert.equal(K.kaPostIndexerAwareNowFrom(ahead, at + 30 * 60_000), at + 30 * 60_000);
  // a cached answer (an old Date) never replaces a fresh reading that ran ahead; a broken header is ignored
  assert.deepEqual(K.nextKaPostIndexerClock(ahead, at - 3_600_000, at + 1_000), ahead);
  assert.deepEqual(K.nextKaPostIndexerClock(ahead, at + 2 * 86_400_000, at + 1_000), ahead);
  assert.deepEqual(K.nextKaPostIndexerClock(null, Number.NaN, at), null);
  // the pencil goes at the indexer's cutoff
  const now = 1_000_000;
  const e = entry({ notBefore: now + 150_000 });
  assert.equal(K.canEditScheduledEntry(e, { now, awareNow: (n) => n }), true);
  assert.equal(K.canEditScheduledEntry(e, { now, awareNow: (n) => n + 60_000 }), false);
  assert.match(engineSource, /noteKaPostIndexerClock\(response\);\n\s*const text = await response\.text\(\);/);
  assert.match(fnSource(engineSource, "kapostPostJson"), /noteKaPostIndexerClock\(response\);/);
  assert.match(fnSource(ui, "saveScheduledEdit"), /current\.notBefore - kaPostIndexerAwareNow\(\) <= KAPOSTS_SCHEDULED_EDIT_MARGIN_MS/);
  assert.match(engineSource, /now = \(\) => kaPostIndexerAwareNow\(\), marginMs/);
});

// --- L16 / P4: a coin missing from one read --------------------------------------------------------------

function nodeEngine({ unspent, mempool = [] }) {
  return {
    getMempoolEntry: async (id) => (mempool.includes(id) ? { id } : null),
    withRpc: async (fn) => fn({ getUtxosByAddresses: async () => ({ entries: unspent.map((key) => { const [t, i] = key.split(":"); return { outpoint: { transactionId: t, index: Number(i) }, amount: 100_000_000n }; }) }) }),
  };
}

await test("hasGoneOut: every version in the mempool, and a missing coin only with a version found", async () => {
  const e = entry({ id: txid(3), previousIds: [txid(1), txid(2)], spentOutpoints: [`${txid(90)}:0`] });
  // an earlier version in the mempool: gone out
  assert.equal(await K.scheduledPostHasGoneOut({ engine: nodeEngine({ unspent: [`${txid(90)}:0`], mempool: [txid(1)] }), entry: e, address: "kaspa:q", isOnChain: async () => false }), true);
  // every coin still there: not gone
  assert.equal(await K.scheduledPostHasGoneOut({ engine: nodeEngine({ unspent: [`${txid(90)}:0`] }), entry: e, address: "kaspa:q", isOnChain: async () => false }), false);
  // a coin missing from a lagging read, no version anywhere: can't tell (the edit isn't refused as gone)
  assert.equal(await K.scheduledPostHasGoneOut({ engine: nodeEngine({ unspent: [] }), entry: e, address: "kaspa:q", isOnChain: async () => false }), null);
  // ...and on chain: gone out
  assert.equal(await K.scheduledPostHasGoneOut({ engine: nodeEngine({ unspent: [] }), entry: e, address: "kaspa:q", isOnChain: async (id) => id === txid(2) }), true);
  // the node can't be asked
  assert.equal(await K.scheduledPostHasGoneOut({ engine: { withRpc: async () => { throw new Error("down"); } }, entry: e, address: "kaspa:q" }), null);
  assert.equal(await K.scheduledVersionWentOut({ engine: {}, ids: [txid(1)], isOnChain: async () => { throw new Error("no REST"); } }), false);
});

await test("an edit's build: a missing coin with no version out is 'try again', not 'already gone'", async () => {
  const utxos = [{ outpoint: { transactionId: txid(7), index: 0 }, amount: 500_000_000n, blockDaaScore: 5n }];
  const engine = {
    address: "kaspa:qtest", privateKeyHex: "11".repeat(32),
    privateKey: { toPublicKey: () => ({ toString: () => `02${"ab".repeat(32)}` }) },
    async connect() {},
    async withRpc(fn) { return fn({ getUtxosByAddresses: async () => ({ entries: utxos }) }); },
    getMempoolEntry: async () => null,
    kaspa: { signMessage: () => "5160" },
  };
  const reusing = [`${txid(8)}:1`, `${txid(7)}:0`];
  await assert.rejects(
    K.buildScheduledPost({ engine, text: "gm", reusing, avoidingIds: [txid(1)], isOnChain: async () => false }),
    (error) => error.code === K.KAPOSTS_SCHEDULED_COINS_UNAVAILABLE_CODE && error.message === "This post's coins aren't available right now, so your changes weren't saved. Try again in a moment.",
  );
  await assert.rejects(
    K.buildScheduledPost({ engine, text: "gm", reusing, avoidingIds: [txid(1)], isOnChain: async (id) => id === txid(1) }),
    (error) => error.code === K.KAPOSTS_SCHEDULED_ALREADY_SENT,
  );
});

// --- L13: Posts off ------------------------------------------------------------------------------------

await test("Posts off: nothing posts, polls or schedules, whatever opened the composer", async () => {
  const off = (error) => error.code === K.KAPOSTS_POSTS_OFF_CODE && error.message === "Posts is turned off.";
  await assert.rejects(K.submitKaPost({ engine: null, text: "gm", postsOn: false }), off);
  await assert.rejects(K.submitKaPoll({ engine: null, question: "q", options: ["a", "b"], closesAtMs: 1, postsOn: false }), off);
  await assert.rejects(K.buildScheduledPost({ engine: { address: "kaspa:q" }, text: "gm", postsOn: () => false }), off);
  for (const call of ["submitKaPost({ engine: deps.engine, text, mentionedPubkeys: await mentionsForOwner(text, owner), postsOn: postsFeatureOn() })",
    "submitKaPoll({ engine: deps.engine, question, options, closesAtMs: closesAt, mentionedPubkeys: await mentionsForOwner(question, owner), postsOn: postsFeatureOn() })",
    "buildScheduledPost({ engine: deps.engine, text, mentionedPubkeys, reservedOutpoints, postsOn: postsFeatureOn })"]) {
    assert.ok(ui.includes(call), call);
  }
  for (const line of ui.split("\n").filter((l) => /submitKaPo(?:st|ll)\(\{/.test(l))) assert.match(line, /postsOn: postsFeatureOn\(\)/, "every post and poll passes postsOn");
});

// --- M6 / D4: Posts off keeps the words, and asks first ---------------------------------------------------

await test("Posts off: the scheduled posts' words go to Drafts", () => {
  const out = K.purgeScheduledForPostsOff([entry({ text: "one" }), entry({ id: txid(2), status: "submitted", text: "sent" }), entry({ id: txid(3), text: "  " })], []);
  assert.deepEqual(out.rescued, ["one"]);
  assert.deepEqual(out.pending, [txid(1), txid(3)]);
  const purge = fnSource(ui, "purgeScheduledPostsForPostsOff");
  assert.match(purge, /for \(const text of purged\.rescued\) saveRescuedScheduledDraft\(text, deps\.engine\.address\);/);
  assert.match(purge, /saveLostScheduledCancels\(\[\]\);/);
});

await test("turning Posts off always asks, with how many scheduled posts that cancels (Settings > Chats & Posts since K 1de489f0)", () => {
  assert.equal(K.KAPOSTS_TURN_OFF_TITLE, "Turn Off Posts?");
  assert.equal(K.KAPOSTS_TURN_OFF_CONFIRM, "Turn Off Posts");
  const what = "Turning Posts off turns the whole feature off: it leaves Profile, and its notifications stop.";
  assert.equal(K.kaPostsTurnOffMessage(0), what);
  assert.equal(K.kaPostsTurnOffMessage(1), `${what} 1 scheduled post will be cancelled. Its text is kept in Drafts.`);
  assert.equal(K.kaPostsTurnOffMessage(3), `${what} 3 scheduled posts will be cancelled. Their text is kept in Drafts.`);
  const confirm = fnSource(ui, "confirmTurnOffPosts");
  assert.match(confirm, /scheduledPosts\.filter\(\(entry\) => entry\.status === "scheduled"\)\.length/);
  assert.doesNotMatch(confirm, /return true;/);
  assert.match(confirm, /destructive: true/);
  assert.doesNotMatch(hubSettings + app, /confirmSave/, "the Dock's list has no Posts");
  assert.match(app, /if \(!on && !\(await confirmTurnOffPosts\(\)\.catch\(\(\) => false\)\)\) \{ syncPostsSettingsRows\(\); return; \}/);
});

// --- L12: a refused edit keeps its words ---------------------------------------------------------------

await test("every refused edit keeps the edited words in Drafts and says so", () => {
  const save = fnSource(ui, "saveScheduledEdit");
  assert.match(save, /if \(text === edit\.text \|\| !saveRescuedScheduledDraft\(text, owner\.account\)\) \{ say\(message\); return; \}/);
  assert.match(save, /say\(`\$\{message\} \$\{owner\.still\(\) \? KAPOSTS_SCHEDULED_EDIT_KEPT : KAPOSTS_SCHEDULED_EDIT_KEPT_ELSEWHERE\}`\);/);
  for (const refusal of ["refuse(KAPOSTS_SCHEDULED_EDIT_BUSY)", "refuse(KAPOSTS_SCHEDULED_EDIT_CHANGED)", "refuse(KAPOSTS_SCHEDULED_EDIT_ABOUT_TO_GO)", "refuse(outcome.refused)"]) {
    assert.ok(save.includes(refusal), refusal);
  }
  assert.match(save, /\} else \{\n\s*\/\/ nothing was changed: the edited words go to Drafts \(L12\)\n\s*refuse\(/);
  assert.equal(K.KAPOSTS_SCHEDULED_EDIT_KEPT, "Your changes are saved in Drafts.");
  assert.equal(K.KAPOSTS_SCHEDULED_EDIT_KEPT_ELSEWHERE, "Your changes are saved in that account's Drafts.");
  // the edit's cancel wires the lost-cancel handling
  assert.match(save, /rememberLostCancel: \(txId\) => rememberLostScheduledCancel\(txId, owner\.account\),/);
  assert.match(save, /isCancelledOnServer: \(entry\) => scheduledCancelledOnServer\(entry\.id,/);
});

await test("ui: the lost-cancel reschedule, and the row says when the server cancelled it", () => {
  const refresh = fnSource(ui, "refreshScheduledFromServer");
  assert.match(refresh, /lost: lostScheduledCancels\(\), owed: pendingScheduledCancels\(\), editing: scheduledEditing, toReschedule,/);
  assert.match(refresh, /await rescheduleAfterLostCancel\(id\);/);
  const again = fnSource(ui, "rescheduleAfterLostCancel");
  assert.match(again, /reusing: entry\.spentOutpoints \|\| \[\], avoidingIds: scheduledEntryAllIds\(entry\),/);
  assert.match(again, /previousIds: scheduledEditPreviousIds\(entry\)/);
  assert.match(again, /if \(!added\) saveRescuedScheduledDraft\(entry\.text, owner\.account\);/);
  assert.match(again, /row\.status = "cancelled"; row\.error = KAPOSTS_SCHEDULED_CANCELLED_ON_SERVER;/);
  assert.match(fnSource(ui, "sendDueScheduledNow"), /scheduledPostsAwaitIndexer\(scheduledPosts, Date\.now\(\), lostScheduledCancels\(\)\)/);
  assert.match(fnSource(ui, "scheduledPanelHtml"), /\(entry\.status === "failed" \|\| entry\.status === "cancelled"\) && entry\.error/);
});

// --- A Posts profile's Tip (owner, 2026-12-01) ----------------------------------------------------------

await test("someone's Posts profile has Tip beside Chat, opening the tip sheet", () => {
  assert.match(ui, /data-kaposts-profile-tip title="Tip \$\{deps\.escapeHtml\(posterName\(address\)\)\}"><img src="\$\{kaspaLogoUrl\}" alt="" aria-hidden="true" \/>Tip<\/button>/);
  assert.match(ui, /deps\.tipUser\?\.\(address, posterName\(address\), null, null, \{ sheet: true \}\)/);
  assert.match(app, /tipUser: async \(address, name, tip = null, onTipped = null, \{ sheet = false \} = \{\}\) => \{/);
  assert.match(app, /const defaultTip = sheet \? null : kaPostsDefaultTip\(\);/);
});

await test("someone's Posts profile: a QR of their Chatting Address, top right", () => {
  const button = fnSource(ui, "ensureProfileQrButton");
  assert.match(button, /setAttribute\("aria-label", "Chatting Address"\)/);
  assert.match(button, /openPosterAddressQr\(activePanel\.address\)/);
  assert.match(fnSource(ui, "renderPanel"), /qrButton\.hidden = !show \|\| !isOthersProfilePanel\(activePanel\);/);
  assert.match(fnSource(ui, "isOthersProfilePanel"), /!sameAddress\(panel\.address, deps\?\.engine\?\.address\)/, "not on your own profile");
  const open = fnSource(ui, "openPosterAddressQr");
  assert.match(open, /textContent = posterName\(address\)/, "titled with their name");
  assert.match(open, /\$\{posterAvatarHtml\(address\)\}<span>Chatting Address<\/span>/);
  assert.match(open, /receiveNotesHtml\("spending"\)\.notesHtml/, "the Kaspa and kUSDT note");
  assert.match(open, /deps\.explorerAddressUrl\?\.\(address\)/);
  assert.match(open, /deps\.engine\?\.drawQrFor\?\.\(canvas, address/);
  const screen = fnSource(ui, "ensurePosterQrScreen");
  assert.match(screen, /Tap anywhere to copy/);
  assert.match(screen, />View in Explorer<\/a>/);
  assert.match(screen, /data-kaposts-poster-qr-done>Done<\/button>/);
  assert.match(screen, /await deps\.copyText\?\.\(address\);/);
  assert.match(screen, /event\.key === "Escape"/);
  assert.match(app, /explorerAddressUrl,\n\s*addressCopiedToastText,\n\s*openPhotoPreview: \(url, name\) => \{ photoPreviewImage\?\.setAttribute\("referrerpolicy", "no-referrer"\); openPhotoPreview\(url, name\); \},/);
});

await test("someone's Posts profile: the picture and banner open full screen", () => {
  assert.match(ui, /const avatarHtml = !isMine && kachatCachedAvatarUrl\(address\)\n\s*\? `<button class="kaposts-profile-photo-open" type="button" data-kaposts-profile-photo="avatar" aria-label="Avatar">\$\{posterAvatarHtml\(address\)\}<\/button>`/);
  assert.match(ui, /\$\{isMine \? "" : ` data-kaposts-profile-photo="banner" role="button" tabindex="0" aria-label="Banner"`\}/);
  const photo = fnSource(ui, "openProfilePhoto");
  assert.match(photo, /which === "banner" \? posterProfilePieces\(address\)\.bannerUrl : kachatCachedAvatarUrl\(address\)/);
  assert.match(photo, /if \(!url\) return;/);
  assert.match(photo, /deps\.openPhotoPreview\?\.\(url, posterName\(address\)\)/);
  assert.match(ui, /if \(profilePhoto && isOthersProfilePanel\(activePanel\)\) \{\n\s*openProfilePhoto\(activePanel\.address, profilePhoto\.dataset\.kapostsProfilePhoto\);/);
  assert.match(ui, /const photo = event\.target\.closest\?\.\("img\[data-kaposts-profile-photo\]"\);/, "Enter or Space on the banner");
});

await test("a scheduled post's submit never steers the next payment after an unknown outcome (L3)", () => {
  assert.match(fnSource(engineSource, "submitScheduledLocally"), /label: "Scheduled post submit",[\s\S]*marksUnknownOutcome: false,\n\s*\}\);/);
  // every other KaPost action is a self-send through sendPayloadTransaction, which marks only money going out
  assert.match(fnSource(engineSource, "submitKaPostPayload"), /destinationAddress: owner, \/\/ SELF-SEND/);
  assert.match(read("engine/transactions.js"), /const movesMoneyOut = to !== sourceAddress && \(exactAmount \|\| !payload\);/);
});

// --- Usernames: the fee rebuild (L25, R1, R5) -------------------------------------------------------------

const vectors = JSON.parse(read("tools/fixtures/kachat-names-vectors.json"));
const m = M.decodeManifest(vectors.manifest);
const hx = (v) => C.unhex(String(v));
function view(st, at) {
  const e = st.expected;
  return new R.TxView({
    id: hx(e.txid),
    inputs: e.inputs.map((i) => ({ outpoint: T.makeOutpoint(hx(i.txid), Number(i.index)), signatureScript: hx(i.signatureScript) })),
    outputs: e.outputs.map((o) => T.makeTxOutput({
      value: BigInt(o.value), scriptVersion: Number(o.scriptVersion), script: hx(o.script),
      covenant: o.covenant ? T.makeCovenantBinding(Number(o.covenant.authorizingInput), hx(o.covenant.covenantId)) : null,
    })),
    payload: hx(e.payload),
    at: BigInt(at),
  });
}
let lead = 0;
while (lead < vectors.steps.length && vectors.steps[lead].op === "import") lead += 1;
const e2e = vectors.steps.slice(0, 21 + lead);
const stages = [R.RegistryState.atGenesis(m)];
for (const [i, st] of e2e.entries()) {
  const next = stages.at(-1).clone();
  next.apply(view(st, 1_000 + i), m);
  stages.push(next);
}
const finalState = stages.at(-1);
const lost = (st) => { const c = st.clone(); c.feeDays = null; return c; };
const daysJson = (days) => JSON.stringify([...(days ?? new Map())].map(([d, p]) => [d, String(p)]));

await test("a rebuild's totals go on a copy only once it has walked as far (R1)", () => {
  const mid = lead + 12;
  const rebuilt = stages[mid];
  const rebuild = R.RegistryState.feeRebuild(rebuilt, { counted: rebuilt.events.map((e) => e.txId), applied: rebuilt.applied });
  assert.equal(lost(stages[lead + 6]).hasCaughtUp(rebuild), false, "a copy behind it hasn't caught up");
  assert.equal(lost(stages[lead + 6]).adoptingFeeDays(rebuild, m.params), null, "not put on a copy behind it");
  assert.equal(daysJson(lost(stages[mid]).adoptingFeeDays(rebuild, m.params)?.feeDays), daysJson(rebuilt.feeDays), "a copy at its tip takes its totals");
  assert.equal(daysJson(lost(finalState).adoptingFeeDays(rebuild, m.params)?.feeDays), daysJson(finalState.feeDays), "a copy past its tip adds only the newer events");
  assert.equal(finalState.adoptingFeeDays(rebuild, m.params), null, "a copy with totals keeps them");
  const kept = lost(finalState);
  kept.adoptingFeeDays(rebuild, m.params);
  assert.equal(kept.feeDays, null, "the copy itself is never changed");
});

await test("re-applying once `applied` forgot them adds nothing (D3)", () => {
  const forgetful = finalState.clone();
  forgetful.applied = [];
  for (const [i, st] of e2e.entries()) { try { forgetful.apply(view(st, 1_000 + i), m); } catch { /* refused */ } }
  assert.equal(daysJson(forgetful.feeDays), daysJson(finalState.feeDays), "day totals unchanged");
  assert.equal(JSON.stringify(forgetful.toJSON().events), JSON.stringify(finalState.toJSON().events), "no events added");
  assert.equal(JSON.stringify(forgetful.toJSON().offers), JSON.stringify(finalState.toJSON().offers), "no offers added");
  assert.equal(JSON.stringify(forgetful.toJSON().names), JSON.stringify(finalState.toJSON().names), "names unchanged");
});

await test("the registry: rebuild only for a trimmed copy with no totals, 6 h after a failure, adopted by the walk", async () => {
  const registry = new KachatNamesRegistry({ manifest: m, indexerBase: () => "", restBase: () => "", log: () => {} });
  assert.equal(KachatNamesRegistry.feeRebuildRetryAfterMs, 6 * 3_600_000);
  // a copy with totals, or one whose events were never trimmed: nothing starts
  registry.chainState = finalState.clone();
  registry._rebuildFeeDaysIfNeeded(m);
  assert.equal(registry._feeRebuild, null);
  // failed 5 hours ago: waits
  const trimmed = lost(finalState);
  trimmed.events = Array.from({ length: R.RegistryState.eventsKeep }, () => new R.Event({ txId: "00", op: "list", name: "x", at: 5_000n }));
  registry.chainState = trimmed;
  registry._feeRebuildFailedAt = Date.now() - 5 * 3_600_000;
  registry._rebuildFeeDaysIfNeeded(m);
  assert.equal(registry._feeRebuild, null, "a failed rebuild waits 6 hours (R5)");
  // a finished rebuild goes on the copy once caught up, and the stats screen hears of it
  registry._preparedNetwork = m.network;
  let heard = 0;
  registry.onFeeTotalsChange(() => { heard += 1; });
  registry.chainState = lost(finalState);
  registry._saveCache = async () => {};
  registry._rebuiltFeeDays = { network: m.network, rebuild: R.RegistryState.feeRebuild(finalState, { counted: finalState.events.map((e) => e.txId), applied: finalState.applied }) };
  await registry._adoptRebuiltFeeDays(m);
  assert.equal(daysJson(registry.chainState.feeDays), daysJson(finalState.feeDays));
  assert.equal(registry._rebuiltFeeDays, null);
  assert.equal(heard, 1);
  assert.equal(registry.feeTotalsRevision, 1);
  // a reset lets a running rebuild go
  registry._feeRebuild = Promise.resolve();
  registry.reset();
  assert.equal(registry._feeRebuild, null);
  assert.equal(registry._rebuiltFeeDays, null);
  // the walk puts finished totals on what it walked
  const walk = methodSource(registrySource, "async _walk");
  assert.match(walk, /const outcome = this\._withRebuiltFeeDays\(state, m\);/);
  assert.match(walk, /if \(adopted\) this\._bumpFeeTotals\(\);/);
  assert.match(market, /registry\.onFeeTotalsChange\(\(\) => \{/);
  assert.match(fnSource(market, "openFeeStats"), /watchFeeTotals\(\);/);
});

await test("fee stats: an indexer that didn't answer isn't 'no totals'; a failed 30-day page falls back (L29)", () => {
  const stats = methodSource(registrySource, "async feeStats");
  assert.match(stats, /if \(this\._indexerIsDown\(error\)\) indexerError = error;/);
  assert.match(stats, /try \{ paid = \(await this\._feeChainCopy\(m\)\)\.pricesPaid\(now - 30n \* day, params\); \} catch \{ paid = null; \}/);
  assert.match(stats, /last30d: paid == null \? null : \(paid > week \? paid : week\)/);
  assert.match(stats, /throw indexerError \?\? error;/);
  assert.match(stats, /if \(total == null\) this\._rebuildFeeDaysIfNeeded\(m\);/);
});

// --- Usernames: what people see (L28), a complete names read (S2) -------------------------------------------

await test("a Failure shows one of a few sentences, never its detail", () => {
  const shown = (message) => new C.Failure(message).shown;
  assert.equal(shown("the registry is still being read from the chain"), "Usernames are still loading. Try again in a moment.");
  assert.equal(shown("the names indexer answered 502"), "The registry can't be checked right now. Try again in a moment.");
  assert.equal(shown("a name is 1..32 characters"), "A name is 1 to 32 characters.");
  assert.equal(shown("a name is a-z, 0-9 and '-' only"), "Use a-z, 0-9 and hyphens only.");
  assert.equal(shown("a name cannot start or end with '-'"), "A name can't start or end with a hyphen.");
  assert.equal(shown("Insufficient funds"), "Insufficient funds", "a sentence for people is shown as it is");
  assert.equal(shown("transaction: insufficient funds"), "Not enough KAS on your chatting address for this.");
  assert.equal(C.Failure.newerRegistry().shown, "Update K to use usernames.");
  assert.equal(shown("BLAKE3 domain longer than its key"), "Something went wrong with usernames. Try again in a moment.");
  assert.equal(shown("The registry can't be checked right now. Try again in a moment."), "The registry can't be checked right now. Try again in a moment.");
  assert.match(namesLive, /const errorText = \(e\) => \(e instanceof Failure \? e\.shown : userFacingError\(e\)\);/);
});

await test("readOwnersOfNames says whether every lookup answered", async () => {
  const registry = new KachatNamesRegistry({ manifest: m, indexerBase: () => "", restBase: () => "", isEnabled: () => true, log: () => {} });
  registry.refreshedAt = Date.now();
  const ok = "kaspatest:qz5xdn6e0clxsyey4k7pzhkrfjnhg6qneac0d0lyl8pk7tya6vyysf8pt3r8m";
  registry.heldNames = async () => { throw new Error("no answer"); };
  const failed = await registry.readOwnersOfNames([ok]);
  assert.equal(failed.complete, false);
  assert.equal(failed.owners.size, 0);
  registry.heldNames = async () => [{ name: "alpha" }];
  const answered = await registry.readOwnersOfNames([ok, "not-an-address"]);
  assert.equal(answered.complete, true, "an address that can't hold a name is a complete answer");
  assert.deepEqual([...answered.owners], [ok]);
  assert.deepEqual([...await registry.ownersOfNames([ok])], [ok]);
});

// --- Nextcloud: writes only over the file it read (R7) ---------------------------------------------------------

await test("a backup writes only while the file is the one it read, else merges again (3 tries)", () => {
  const changedSince = new Function(`return ${fnSource(nextcloud, "backupChangedSinceRead").replace(/^export /, "")}`)();
  assert.equal(changedSince("a", "a"), false);
  assert.equal(changedSince("a", "b"), true, "another device wrote it");
  assert.equal(changedSince(null, "b"), true, "created meanwhile");
  assert.equal(changedSince(null, null), false);
  assert.equal(changedSince(undefined, "b"), false, "unknown: written as before");
  assert.equal(changedSince("a", undefined), false);
  const pass = fnSource(nextcloud, "performBackupPass");
  const order = ["try { readETag = await fetchBackupETag(); } catch { readETag = undefined; }", "await downloadBackupFile(BACKUP_FILENAME)", "if (backupChangedSinceRead(readETag, currentETag)) {", "changed.backupChangedOnServer = true;", "let newETag = await uploadBackup(payload);"];
  let at = -1;
  for (const piece of order) { const next = pass.indexOf(piece, at + 1); assert.ok(next > at, `in order: ${piece}`); at = next; }
  const backup = fnSource(nextcloud, "performBackup");
  assert.match(backup, /if \(!error\?\.backupChangedOnServer\) throw error;/);
  assert.match(backup, /if \(attempt >= BACKUP_CHANGED_RETRIES\) throw new Error\("Nextcloud returned HTTP 412\."\);/);
  assert.match(nextcloud, /const BACKUP_CHANGED_RETRIES = 3;/);
});

// --- The indexer probe falls back from /metrics (U1) ---------------------------------------------------------

await test("the indexer probe tries /stats and /broadcast-channels when /metrics answers an error", async () => {
  const asked = [];
  const answer = (status, type = "application/json") => ({ ok: status >= 200 && status < 300, status, headers: { get: () => type } });
  const by = (table) => async (url) => { const path = new URL(url).pathname; asked.push(path); const r = table[path]; if (r instanceof Error) throw r; return r; };
  assert.equal(await H.probeIndexer("https://idx.example/", { fetchImpl: by({ "/metrics": answer(502), "/stats": answer(200) }) }), true);
  assert.deepEqual(asked, ["/metrics", "/stats"]);
  asked.length = 0;
  assert.equal(await H.probeIndexer("https://idx.example", { fetchImpl: by({ "/metrics": answer(502), "/stats": answer(404), "/broadcast-channels": answer(200, "text/html") }) }), false, "a proxy's page isn't the indexer");
  assert.deepEqual(asked, ["/metrics", "/stats", "/broadcast-channels"]);
  asked.length = 0;
  assert.equal(await H.probeIndexer("https://idx.example", { fetchImpl: by({ "/metrics": new TypeError("Failed to fetch") }) }), false);
  assert.deepEqual(asked, ["/metrics"], "no answer at all: another path won't do better");
  asked.length = 0;
  assert.equal(await H.probeIndexer("https://idx.example", { fetchImpl: by({ "/metrics": answer(200) }) }), true);
  assert.deepEqual(asked, ["/metrics"]);
  assert.equal(await H.probeIndexer("", { fetchImpl: by({}) }), false);
  // Connection Status and the once-a-minute recovery check both use it
  assert.match(fnSource(read("engine/indexer-health.js"), "checkIndexerNow"), /await probeIndexer\(baseUrl, \{ fetchImpl \}\);/);
  assert.match(fnSource(read("engine/indexer-health.js"), "shouldSkipIndexer"), /const check = probe \?\? \(\(\) => probeIndexer\(baseUrl\)\);/);
});

console.log(`${passed} passed`);
