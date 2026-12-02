// node tools/test-audit-2026-11-29-posts.mjs - audit 2026-11-29, Posts and Profile's bell: Clear All
// takes only the wallet rows the bell drew, and an open bell redraws (and sees) rows as they come;
// a feed source left while page one loads comes back loading it; Translate keeps only final answers,
// per edit; the detection cache is keyed on the trimmed text; a notification with no time stays 0
// and Clear All takes it by id; the address catch-up's floor moves after its receives; Posts off
// calls off every countdown; the single submits re-check the account after the mention lookup;
// session caches are capped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as B from "../ui/bell-removed.js";
import { feedStashLoadedAt, stashFeedSource, restoredFeedIsFresh } from "../ui/kaposts-feed-sources.js";
import {
  translationHttpStatusIsFinal, verdictReasonIsRetryable, withoutRetryableVerdicts, translationVerdictKey,
} from "../ui/kaposts-translate-verdicts.js";
import { setCapped, SESSION_CACHE_MAX } from "../ui/capped-map.js";
import { createRepostOrigins } from "../ui/kaposts-repost-origins.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repo, p), "utf8");
const kaposts = read("ui/kaposts.js");
const app = read("ui/app.js");
const fnIn = (source, name) => {
  const start = source.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  const next = source.indexOf("\n}\n", start);
  return source.slice(start + 1, next + 3);
};
const fnText = (name) => fnIn(kaposts, name);
const appFn = (name) => fnIn(app, name);
const build = (source, env, returns, prelude = "") =>
  new Function(...Object.keys(env), `${prelude}\n${source.replace(/^export /gm, "")}\nreturn ${returns};`)(...Object.values(env));
const memoryStorage = () => {
  const map = new Map();
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};
const scoped = (wallet) => (base) => `kachat-account-data-v1:${wallet}:${base}`;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// --- 1. Clear All takes only what the bell drew -----------------------------------------------------

test("1: Clear All takes the wallet rows last drawn; one recorded since stays", () => {
  const rows = [{ id: "wallet-new" }, { id: "wallet-a" }, { id: "mention-b" }];
  assert.deepEqual(B.walletRowsToClear(rows, ["wallet-a", "mention-b"]).map((r) => r.id), ["wallet-a", "mention-b"]);
  assert.deepEqual(B.walletRowsToClear(rows, []), [], "nothing drawn, nothing cleared");
  assert.deepEqual(B.walletRowsToClear(rows, undefined).map((r) => r.id), ["wallet-new", "wallet-a", "mention-b"], "no list (the old overlay): every row");
  assert.deepEqual(B.walletRowsToClear(null, ["x"]), []);
});

test("1: the app clears by the ids given, and Profile's bell passes the ones it drew", () => {
  const clear = appFn("clearWalletNotifications");
  assert.match(clear, /^function clearWalletNotifications\(drawnIds\) \{/);
  assert.match(clear, /const cleared = walletRowsToClear\(globalNotifications, drawnIds\);/);
  assert.match(clear, /saveMentionsClearedThrough\(localStorage, \(base\) => accountScopedKey\(base\), cleared, notifCenterMentionsClearedThrough\)/, "the mention cut-off from the rows cleared");
  assert.match(clear, /globalNotifications = globalNotifications\.filter\(\(n\) => !gone\.has\(n\.id\)\);/);
  assert.match(app, /clearWalletNotifications: \(drawnIds\) => clearWalletNotifications\(drawnIds\),/);
  assert.match(app, /import \{ walletRowsToClear \} from "\.\/bell-removed\.js";/);
  const clearAll = fnText("clearAllBellNotifications");
  assert.match(clearAll, /deps\.clearWalletNotifications\?\.\(bellDrawnWalletIds\.slice\(\)\);/);
  const panel = fnText("renderPanel");
  assert.match(panel, /bellDrawnWalletIds = panel\.loading && items\.length === 0 \? \[\] : walletRows\.map\(\(row\) => row\.id\);/);
});

test("1: a wallet row recorded or removed redraws an open bell, and an on-screen one sees it", () => {
  for (const name of ["recordGlobalNotification", "removeMentionNotifications"]) {
    assert.match(appFn(name), /try \{ kaPostsWalletNotificationsChanged\(\); \} catch \{/, name);
  }
  assert.match(app, /import \{ kaPostsWalletNotificationsChanged \} from "\.\/kaposts\.js";/);
  const changed = fnText("kaPostsWalletNotificationsChanged");
  const log = [];
  let activePanel = { type: "notifications" };
  let onScreen = true;
  // activePanel is the module's: read through a getter here
  const withPanel = build(changed.replace(/activePanel/g, "panel()"), {
    deps: { markWalletNotificationsSeen: () => log.push("seen") },
    renderPanel: () => log.push("render"),
    bellOnScreen: () => onScreen,
    panel: () => activePanel,
  }, "{ kaPostsWalletNotificationsChanged }");
  withPanel.kaPostsWalletNotificationsChanged();
  assert.deepEqual(log, ["render", "seen"], "redrawn, then seen");
  log.length = 0; onScreen = false;
  withPanel.kaPostsWalletNotificationsChanged();
  assert.deepEqual(log, ["render"], "off screen (another tab, window hidden): redrawn, still unseen");
  log.length = 0; activePanel = { type: "profile" };
  withPanel.kaPostsWalletNotificationsChanged();
  assert.deepEqual(log, [], "the bell isn't open: nothing");
  assert.match(fnText("bellOnScreen"), /panelEl\.hidden \|\| document\.hidden/);
  assert.match(fnText("bellOnScreen"), /!panelEl\.closest\("\[data-app-tab-screen\]"\)\?\.hidden/);
});

test("1: the bell as a whole - drawn rows go, a row that came after the redraw stays", () => {
  let rows = [{ id: "wallet-1" }, { id: "wallet-2" }];
  const drawn = rows.map((r) => r.id);
  rows = [{ id: "wallet-3" }, ...rows]; // arrives while the confirm is up, before any redraw
  const cleared = new Set(B.walletRowsToClear(rows, drawn).map((r) => r.id));
  rows = rows.filter((r) => !cleared.has(r.id));
  assert.deepEqual(rows.map((r) => r.id), ["wallet-3"]);
});

// --- 2. A feed source left while page one loads ----------------------------------------------------

test("2: a source left mid-load is set aside with no time, so the way back loads page one", () => {
  const ready = { cursor: "c1", hasMore: true, seen: new Set(["a"]) };
  assert.equal(feedStashLoadedAt({ loadedAt: 5_000, pageOneLoading: false, pager: ready }), 5_000);
  assert.equal(feedStashLoadedAt({ loadedAt: 5_000, pageOneLoading: true, pager: ready }), 0, "page one in flight");
  const fresh = { cursor: null, hasMore: true, loading: true, seen: new Set() }; // loadFeed's new pager
  assert.equal(feedStashLoadedAt({ loadedAt: 5_000, pageOneLoading: false, pager: fresh }), 0, "no cursor to page on with");
  assert.equal(feedStashLoadedAt({ loadedAt: 5_000, pageOneLoading: false, pager: { cursor: null, hasMore: false } }), 5_000, "the whole feed on one page");
  assert.equal(feedStashLoadedAt({ loadedAt: 5_000, pageOneLoading: false, pager: null }), 0);
  const saved = stashFeedSource({ posts: [{ id: "old" }], pager: fresh, loadedAt: feedStashLoadedAt({ loadedAt: 5_000, pageOneLoading: true, pager: fresh }) });
  assert.equal(restoredFeedIsFresh(saved, 5_001, 300_000), false, "back within 5 minutes: page one again, no Load More of page one");
  const swap = fnText("switchFeedSource");
  assert.match(swap, /loadedAt: feedStashLoadedAt\(\{ loadedAt: lastFeedLoadAt, pageOneLoading: feedLoading, pager: feedPager \}\),/);
});

// --- 3. Translate keeps only final answers, per edit -----------------------------------------------

test("3: 408, 429 and 5xx are worth another tap; other 4xx are final", () => {
  for (const code of [400, 403, 404, 413, 422]) assert.equal(translationHttpStatusIsFinal(code), true, code);
  for (const code of [408, 429, 500, 502, 503, 504, 200, 0, undefined]) assert.equal(translationHttpStatusIsFinal(code), false, String(code));
  assert.equal(verdictReasonIsRetryable("HTTP 429"), true);
  assert.equal(verdictReasonIsRetryable("Too many requests, slow down"), true);
  assert.equal(verdictReasonIsRetryable("Request timed out"), true);
  assert.equal(verdictReasonIsRetryable("Already in your language"), false);
  assert.equal(verdictReasonIsRetryable("Unsupported language pair"), false);
  assert.deepEqual(withoutRetryableVerdicts({ a: "HTTP 408", b: "Already in your language", c: "Rate limit exceeded" }), { b: "Already in your language" });
  assert.deepEqual(withoutRetryableVerdicts(null), {});
});

test("3: an edited post's verdict is filed under its text too", () => {
  const tx = "ab".repeat(32);
  const hash = (text) => `h${text.length}`;
  assert.equal(translationVerdictKey({ remoteId: tx.toUpperCase(), text: "hola" }, "en", hash), `${tx}:en`, "unedited: the key older builds used");
  assert.equal(translationVerdictKey({ remoteId: tx, text: "hola amigos", editedAt: 9 }, "en", hash), `${tx}#h11:en`);
  assert.notEqual(
    translationVerdictKey({ remoteId: tx, text: "hola", editedAt: 9 }, "en", hash),
    translationVerdictKey({ remoteId: tx, text: "hello there", editedAt: 10 }, "en", hash));
  assert.equal(translationVerdictKey({ remoteId: "local-1", text: "x" }, "en", hash), null);
  assert.match(fnText("verdictKeyFor"), /return translationVerdictKey\(post, readerLanguage\(\), textHash\);/);
  assert.match(fnText("translatePost"), /const terminal = translationHttpStatusIsFinal\(response\.status\);/);
  assert.match(fnText("translateText"), /const terminal = translationHttpStatusIsFinal\(response\.status\);/);
  assert.match(fnText("loadTranslationVerdicts"), /withoutRetryableVerdicts\(/);
  assert.doesNotMatch(kaposts, /response\.status >= 400 && response\.status < 500/);
});

// --- 4. The detection cache's key -----------------------------------------------------------------

test("4: detection is filed and looked up under the trimmed text", () => {
  const api = build(`${fnText("strippedForDetection")}\n${fnText("detectionKeyFor")}`, {}, "{ detectionKeyFor }");
  assert.equal(api.detectionKeyFor("Hola amigos, ¿qué tal?  \n"), api.detectionKeyFor("Hola amigos, ¿qué tal?"));
  assert.equal(api.detectionKeyFor("  bonjour @alice"), "bonjour  ");
  assert.match(fnText("detectLanguageSoon"), /const stripped = detectionKeyFor\(post\?\.text\);/);
  assert.match(fnText("canOfferTranslation"), /kapostDetected\.get\(detectionKeyFor\(text\)\)/);
  assert.match(fnText("canOfferTextTranslation"), /kapostDetected\.get\(detectionKeyFor\(clean\)\)/);
  assert.doesNotMatch(kaposts, /kapostDetected\.(get|set|has)\(strippedForDetection\(/, "every lookup and write uses the one key");
});

// --- 5. A KaPost notification with no time -------------------------------------------------------

test("5: a row with no time stays 0, and Clear All takes it by id", () => {
  assert.match(fnText("mapNotificationRow"), /timestamp: Number\(n\.timestamp\) \|\| 0,/);
  assert.deepEqual(B.untimedRowIds([{ id: "a", timestamp: 0 }, { id: "b", timestamp: 1_700_000_000_000 }, { id: "c" }, { timestamp: 0 }]), ["a", "c"]);
  const storage = memoryStorage();
  const key = scoped("kaspa:me");
  const items = [{ id: "timed", timestamp: 1_700_000_000_000 }, { id: "untimed", timestamp: 0 }];
  // what clearAllBellNotifications does
  const through = B.clearAllThroughTime(items.map((i) => i.timestamp));
  B.clearKaPostNotificationsThrough(storage, key, through);
  B.dismissKaPostNotifications(storage, key, B.untimedRowIds(items));
  assert.equal(through, 1_700_000_000_000, "the cut-off is the newest real time, not now");
  const removal = B.loadKaPostBellRemoval(storage, key);
  assert.equal(B.isKaPostNotificationRemoved(removal, "untimed", 0), true, "the untimed row stays gone on the next load");
  assert.equal(B.isKaPostNotificationRemoved(removal, "timed", 1_700_000_000_000), true);
  assert.equal(B.isKaPostNotificationRemoved(removal, "later", 1_700_000_000_001), false, "a newer one still shows");
  assert.equal(B.isKaPostNotificationRemoved(removal, "other-untimed", 0), false, "an untimed row Clear All never saw still shows");
  B.dismissKaPostNotifications(storage, key, ["untimed", "x"]);
  assert.deepEqual(B.loadKaPostBellRemoval(storage, key).dismissedList, ["untimed", "x"], "each id once");
  const clearAll = fnText("clearAllBellNotifications");
  assert.match(clearAll, /dismissKaPostNotifications\(localStorage, \(base\) => deps\.accountScopedKey\(base\), untimedRowIds\(panel\.items\)\);/);
});

// --- 6. The address catch-up's floor --------------------------------------------------------------

test("6: the floor moves after the address's receives were handled, never before", () => {
  const fn = appFn("attributeAndNotifyAddressActivity");
  const look = fn.indexOf("catchUpLook(");
  const loop = fn.indexOf("for (const tx of candidates)");
  const saves = [...fn.matchAll(/saveActivityFloor\(address, floorToSave\)/g)].map((m) => m.index);
  assert.equal(saves.length, 2, "the first look's and the one after the loop");
  assert.ok(saves[0] > look && saves[0] < loop && /if \(firstLookOnly\) \{ if \(floorToSave\) saveActivityFloor\(address, floorToSave\); continue; \}/.test(fn), "a first look only sets it");
  // (K 46bde0ad: what the history didn't explain is read from the coins after this)
  const loopEnd = fn.indexOf("if (!attributed && !isChatting)");
  assert.ok(saves[1] > fn.indexOf("recordGlobalNotification({", loop) && saves[1] < loopEnd, "after the receives are announced");
});

// --- 7. Posts off calls off every countdown -------------------------------------------------------

test("7: turning Posts off cancels every held action, writing kept as a draft", () => {
  assert.match(fnText("kaPostsFeatureChanged"), /if \(!postsFeatureOn\(\)\) \{[\s\S]{0,140}cancelAllUndoables\(\);/);
  const source = [
    "let undoToDrafts = false;",
    fnText("cancelUndoable"), fnText("dropAllUndoables"), fnText("cancelAllUndoables"), fnText("keepUndoneAsDraft"),
  ].join("\n");
  const cleared = [];
  const pendingActions = new Map();
  const env = {
    pendingActions,
    clearTimeout: (t) => cleared.push(t),
    stopTickerIfIdle: () => {},
    renderAll: () => {},
    dropKaPostsHeldActions: (pending, clear) => { for (const e of pending.values()) clear(e.timer); pending.clear(); },
    saveDrafts: () => {},
    nowId: () => "d1",
    draftSourceIds: ({ quoteTarget = null, replyTarget = null } = {}) => ({ quotedRemoteId: quoteTarget?.remoteId || null, replyRemoteId: replyTarget?.remoteId || null }),
  };
  const api = build(source, env, "{ cancelAllUndoables, keepUndoneAsDraft, drafts: () => kapostDrafts, quiet: () => undoToDrafts }", "let kapostDrafts = [];");
  const undone = [];
  pendingActions.set("like:1", { timer: 1, undo: () => undone.push(["like", api.quiet()]) });
  pendingActions.set("post:2", { timer: 2, undo: () => { undone.push(["post", api.quiet()]); if (api.quiet()) api.keepUndoneAsDraft("my words", { replyTarget: { remoteId: "p" } }); } });
  api.cancelAllUndoables();
  assert.equal(pendingActions.size, 0, "nothing left counting down");
  assert.deepEqual(cleared.sort(), [1, 2], "every timer stopped");
  assert.deepEqual(undone, [["like", true], ["post", true]], "each undone, in draft mode");
  assert.equal(api.quiet(), false, "draft mode ends with it");
  assert.deepEqual(api.drafts().map((d) => [d.text, d.replyRemoteId]), [["my words", "p"]]);
  api.keepUndoneAsDraft("   ");
  assert.equal(api.drafts().length, 1, "blank writing isn't a draft");
  assert.match(fnText("restoreComposerDraft"), /if \(undoToDrafts\) \{ keepUndoneAsDraft\(value, \{ quoteTarget: quoted, segments \}\); return; \}/);
  assert.match(fnText("submitReply"), /if \(undoToDrafts\) \{ keepUndoneAsDraft\(text, \{ replyTarget: parent \}\); return; \}/);
});

// --- 8. The account re-checked after the mention lookup -------------------------------------------

test("8: single submits take the owner before the lookup and re-check it after", async () => {
  let address = "kaspa:a";
  const api = build(fnText("mentionsForOwner"), {
    mentionedPubkeysFor: async () => { address = "kaspa:b"; return ["02x"]; },
    kapostsAccountChangedError: () => Object.assign(new Error("changed"), { code: "KAPOSTS_ACCOUNT_CHANGED" }),
  }, "{ mentionsForOwner }");
  const owner = { still: () => address === "kaspa:a" };
  await assert.rejects(api.mentionsForOwner("hi @b", owner), (e) => e.code === "KAPOSTS_ACCOUNT_CHANGED");
  address = "kaspa:a";
  const steady = build(fnText("mentionsForOwner"), { mentionedPubkeysFor: async () => ["02y"], kapostsAccountChangedError: () => new Error("x") }, "{ mentionsForOwner }");
  assert.deepEqual(await steady.mentionsForOwner("hi", owner), ["02y"]);
  for (const name of ["schedulePost", "schedulePoll", "submitReply", "scheduleEdit", "retryPost", "submitQuickComposer"]) {
    const fn = fnText(name);
    assert.doesNotMatch(fn, /await mentionedPubkeysFor\(/, `${name} uses mentionsForOwner`);
    assert.match(fn, /mentionsForOwner\([^)]*, owner\)/, name);
    assert.ok(fn.indexOf("const owner = accountGuard(") >= 0 && fn.indexOf("const owner = accountGuard(") < fn.indexOf("mentionsForOwner("), `${name}: owner first`);
  }
});

// --- 9. Session caches capped ---------------------------------------------------------------------

test("9: session caches drop their oldest past a few hundred", async () => {
  const map = new Map();
  for (let i = 0; i < 5; i += 1) setCapped(map, `k${i}`, i, 3);
  assert.deepEqual([...map.keys()], ["k2", "k3", "k4"]);
  setCapped(map, "k2", "again", 3);
  setCapped(map, "k5", 5, 3);
  assert.deepEqual([...map.keys()], ["k4", "k2", "k5"], "setting again makes it the newest");
  assert.ok(SESSION_CACHE_MAX >= 200 && SESSION_CACHE_MAX <= 1000);
  const origins = createRepostOrigins({ quoteOf: async (id) => (id.startsWith("ok") ? { remoteId: `orig-${id}`, text: "words" } : null), max: 2 });
  for (const id of ["ok1", "ok2", "ok3"]) await origins.original({ remoteId: id, text: "" });
  assert.equal(origins.cached({ remoteId: "ok1", text: "" }), null, "the oldest found went");
  assert.equal(origins.cached({ remoteId: "ok3", text: "" })?.remoteId, "orig-ok3");
  assert.match(kaposts, /setCapped\(realMentionKeys, xOnly, real\)/);
  assert.match(kaposts, /setCapped\(kaPostLinkPreviews, id, entry\)/);
  assert.match(kaposts, /setCapped\(kaPostLinkPreviewMisses, id, Date\.now\(\)\)/);
  assert.doesNotMatch(kaposts, /kaPostLinkPreviews\.set\(|kaPostLinkPreviewMisses\.set\(|realMentionKeys\.set\(/);
});

let passed = 0;
for (const [name, fn] of tests) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
console.log(`audit-2026-11-29-posts: ${passed}/${tests.length} passed`);
