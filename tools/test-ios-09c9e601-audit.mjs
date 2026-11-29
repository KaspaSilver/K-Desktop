// K 09c9e601, audit 2026-11-28 (AUDIT_2026-11-28.md in K-iPhone), the parts Desktop shares:
// - L10: Hangul jamo alone ("ㅋㅋ") offers nothing; two or three letters of non-Latin text need 0.5
//   for their language, its variants summed ("大家好" still offers); a few Kanji don't offer
//   Chinese to a Japanese reader.
// - M10: a finished detection repaints the feed and the open room only when it now offers Translate.
// - M9: Clear All sets the Posts cut-off only from rows loaded (none: no cut-off), and a page still
//   loading is dropped (a fresh pager), so it can't put cleared rows back.
// - L8: Clear All remembers the newest mention it removed; older mentions don't refill the bell.
// - M7: a sheet of rows (chooseDialog: the room bell, a post's overflow sheet) never cuts off its
//   last row; the rows scroll inside the sheet.
// Plain node, run from the repo root:
//
//   node tools/test-ios-09c9e601-audit.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as B from "../ui/bell-removed.js";
import { guessLanguage } from "../ui/language-guess.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const posts = read("ui/kaposts.js");
const app = read("ui/app.js");
const css = read("ui/styles.css");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

/** A top-level function of ui/kaposts.js, as written. */
function pick(name) {
  const start = posts.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is in ui/kaposts.js`);
  const open = posts.indexOf("{", posts.indexOf(")", start));
  let depth = 0, i = open;
  for (; i < posts.length; i++) { if (posts[i] === "{") depth++; else if (posts[i] === "}" && --depth === 0) break; }
  return posts.slice(start, i + 1);
}
const constant = (name) => posts.match(new RegExp(`const ${name} = [^;]+;`))[0];

// The detection pieces, run on their own; the reader's language and the service's list stubbed.
const detection = new Function("reader", "offerable", `
  const readerLanguage = () => reader;
  const detectedLanguageIsOfferable = offerable;
  ${["KAPOSTS_MIN_DETECT_LETTERS", "KAPOSTS_MIN_DETECT_NONLATIN_LETTERS", "KAPOSTS_LATIN_LONG_LETTERS", "KAPOSTS_MIN_DETECT_CONFIDENCE", "KAPOSTS_SHORT_LATIN_CONFIDENCE", "KAPOSTS_SHORT_NONLATIN_CONFIDENCE"].map(constant).join("\n")}
  ${["strippedForDetection", "detectableLetterCount", "dominantScriptIsLatin", "hasEnoughTextToDetect", "detectConfidenceFloor", "pickDetectedLanguage", "isHangulJamoOnly", "isShortHanOnly", "detectionOffers"].map(pick).join("\n")}
  return { hasEnoughTextToDetect, pickDetectedLanguage, isHangulJamoOnly, isShortHanOnly, detectionOffers };
`);
const offerable = (reader) => (code) => Boolean(code) && code !== reader;
const en = detection("en", offerable("en"));
const ja = detection("ja", offerable("ja"));

test("L10: Hangul jamo alone is laughter, not Korean", () => {
  assert.equal(en.isHangulJamoOnly("ㅋㅋ"), true);
  assert.equal(en.isHangulJamoOnly("ㅠㅠㅠ ㅋㅋㅋ!!"), true);
  assert.equal(en.isHangulJamoOnly("ᄒᄒ"), true, "the conjoining block too");
  assert.equal(en.isHangulJamoOnly("안녕하세요"), false, "syllables are Korean");
  assert.equal(en.isHangulJamoOnly("ㅋㅋ 진짜"), false);
  assert.equal(en.isHangulJamoOnly("🙂"), false, "no letters: not jamo");
  // the offline guess (no LanguageDetector) agrees
  assert.equal(guessLanguage("ㅋㅋㅋ"), "");
  assert.equal(guessLanguage("안녕하세요"), "ko");
  // and the detection path checks it before asking anything
  const soon = pick("detectLanguageSoon");
  assert.match(soon, /if \(!hasEnoughTextToDetect\(stripped\) \|\| isHangulJamoOnly\(stripped\)\) \{\s*kapostDetected\.set\(stripped, ""\);\s*return;/);
});

test("L10: two or three non-Latin letters need 0.5 for their language, variants summed", () => {
  const { pickDetectedLanguage: pickLang } = en;
  // "大家好": zh-Hant 0.46 + zh-Hans 0.45 = 0.91
  assert.equal(pickLang("大家好", [{ detectedLanguage: "zh-Hant", confidence: 0.46 }, { detectedLanguage: "zh-Hans", confidence: 0.45 }, { detectedLanguage: "ja", confidence: 0.09 }]), "zh");
  assert.equal(pickLang("大家好", [{ detectedLanguage: "zh", confidence: 0.92 }]), "zh");
  // a coin-flip on two letters: nothing
  assert.equal(pickLang("ㅋ하", [{ detectedLanguage: "ko", confidence: 0.3 }, { detectedLanguage: "ja", confidence: 0.25 }]), "");
  assert.equal(pickLang("да", [{ detectedLanguage: "ru", confidence: 0.49 }, { detectedLanguage: "bg", confidence: 0.3 }]), "");
  assert.equal(pickLang("да", [{ detectedLanguage: "ru", confidence: 0.5 }]), "ru");
  // four letters and up: no floor for non-Latin text, as before
  assert.equal(pickLang("привет", [{ detectedLanguage: "ru", confidence: 0.2 }]), "ru");
  // Latin keeps its floors (0.75 short, 0.55 from twelve letters)
  assert.equal(pickLang("bom dia amigo", [{ detectedLanguage: "pt", confidence: 0.7 }]), "");
  assert.equal(pickLang("bom dia amigo", [{ detectedLanguage: "pt", confidence: 0.8 }]), "pt");
  assert.equal(pickLang("hello there my friends", [{ detectedLanguage: "en", confidence: 0.6 }]), "en");
  // "und" and junk are skipped; nothing usable is ""
  assert.equal(pickLang("привет", [{ detectedLanguage: "und", confidence: 0.9 }, { detectedLanguage: "uk", confidence: 0.1 }]), "uk");
  assert.equal(pickLang("привет", null), "");
  assert.equal(pickLang("привет", []), "");
  // the detector's answer goes through it
  assert.match(pick("detectLanguageSoon"), /code = pickDetectedLanguage\(stripped, await detector\.detect\(stripped\)\);/);
});

test("L10: a few Kanji don't offer Chinese to a Japanese reader", () => {
  assert.equal(ja.isShortHanOnly("大家"), true);
  assert.equal(ja.isShortHanOnly("大家好"), true);
  assert.equal(ja.isShortHanOnly("大家好啊"), false, "four letters: a sentence");
  assert.equal(ja.isShortHanOnly("大丈夫です"), false, "kana: Japanese");
  assert.equal(ja.isShortHanOnly("@alice 大家"), true, "a mention isn't a letter");
  assert.equal(ja.detectionOffers("大家好", "zh"), false);
  assert.equal(ja.detectionOffers("大家好啊朋友们", "zh"), true);
  assert.equal(en.detectionOffers("大家好", "zh"), true, "an English reader is still offered");
  assert.equal(ja.detectionOffers("大家好", "ko"), true, "only the Chinese answer is doubted");
  // both Translate checks (Posts, rooms) go through it
  assert.match(pick("canOfferTranslation"), /return detectionOffers\(text, detected\);/);
  assert.match(pick("canOfferTextTranslation"), /return detectionOffers\(clean, detected\);/);
  assert.doesNotMatch(pick("canOfferTranslation") + pick("canOfferTextTranslation"), /return detectedLanguageIsOfferable\(/);
});

test("M10: a finished detection repaints only when it now offers Translate", () => {
  const soon = pick("detectLanguageSoon");
  assert.match(soon, /kapostDetected\.set\(stripped, code\);\s*kapostDetecting\.delete\(stripped\);[\s\S]{0,300}if \(detectionOffers\(stripped, code\)\) scheduleDetectionRepaint\(\);/);
  assert.equal((soon.match(/scheduleDetectionRepaint\(\)/g) || []).length, 1, "too little text repaints nothing");
  // the repaint still reaches the rooms (one per burst)
  assert.match(pick("scheduleDetectionRepaint"), /renderAll\(\);\s*notifyTranslationListeners\(\);/);
});

const T = 1_700_000_000_000;

test("M9: Clear All's Posts cut-off comes only from rows loaded", () => {
  assert.equal(B.clearAllThroughTime([T + 1000, T + 5000]), T + 5000);
  assert.equal(B.clearAllThroughTime([]), 0, "none loaded: no cut-off");
  // a 0 cut-off writes nothing
  const map = new Map();
  const storage = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
  const key = (base) => `kachat-account-data-v1:kaspa:me:${base}`;
  B.clearKaPostNotificationsThrough(storage, key, B.clearAllThroughTime([]));
  assert.equal(map.size, 0);
  assert.equal(B.loadKaPostBellRemoval(storage, key).clearedThrough, 0);
  assert.equal(B.isKaPostNotificationRemoved(B.loadKaPostBellRemoval(storage, key), "late-like", T - 60_000), false,
    "a like the indexer serves late isn't hidden by a clear that saw no Posts rows");

  const fn = pick("clearAllBellNotifications");
  assert.match(fn, /const through = clearAllThroughTime\(\(panel\.items \|\| \[\]\)\.map\(\(item\) => item\.timestamp\)\);/);
  // a fresh pager: a first page or load-more in flight checks `panel.pager !== pager` and drops out
  assert.match(fn, /panel\.pager = makePager\(\{ pageSize: PAGER_THREAD_PAGE_SIZE \}\);\s*panel\.pager\.hasMore = false;\s*panel\.loading = false;/);
  assert.match(pick("loadNotificationsFirstPage"), /if \(activePanel !== panel \|\| generation !== panelGeneration \|\| panel\.pager !== pager\) return false;/);
  assert.match(pick("loadMoreNotifications"), /isStale: \(\) => generation !== panelGeneration \|\| activePanel !== panel \|\| panel\.pager !== pager,/);
});

test("L8: older mentions don't refill a cleared bell", () => {
  const rows = [
    { id: "kusdt-1", source: "wallet", timestamp: T + 9000 },
    { id: "mention-a", source: "mention", timestamp: T + 5000 },
    { id: "mention-b", source: "mention", timestamp: T + 3000 },
  ];
  assert.equal(B.mentionsClearedThroughAfterClear(rows), T + 5000, "the newest mention, not the newest row");
  assert.equal(B.mentionsClearedThroughAfterClear(rows, T + 8000), T + 8000, "never moves back");
  assert.equal(B.mentionsClearedThroughAfterClear([{ source: "wallet", timestamp: T }]), 0, "no mentions: no cut-off");
  assert.equal(B.mentionsClearedThroughAfterClear([{ source: "mention", timestamp: 1_700_000_005 }]), T + 5000, "seconds read as seconds");

  const through = T + 5000;
  assert.equal(B.isMentionBeforeClear({ source: "mention", timestamp: T + 4000 }, through), true, "a room's backfill stays out");
  assert.equal(B.isMentionBeforeClear({ source: "mention", timestamp: T + 5000 }, through), true);
  assert.equal(B.isMentionBeforeClear({ source: "mention", timestamp: T + 6000 }, through), false, "a new mention comes in");
  assert.equal(B.isMentionBeforeClear({ source: "wallet", timestamp: T }, through), false, "a receive found late is still news");
  assert.equal(B.isMentionBeforeClear({ source: "mention" }, through), false, "no time: it's new");
  assert.equal(B.isMentionBeforeClear({ source: "mention", timestamp: T }, 0), false, "never cleared");

  // stored per account, moving only forward
  const map = new Map();
  const storage = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
  const alice = (base) => `kachat-account-data-v1:kaspa:alice:${base}`;
  const bob = (base) => `kachat-account-data-v1:kaspa:bob:${base}`;
  assert.equal(B.loadMentionsClearedThrough(storage, alice), 0);
  assert.equal(B.saveMentionsClearedThrough(storage, alice, rows, 0), T + 5000);
  assert.equal(B.loadMentionsClearedThrough(storage, alice), T + 5000);
  assert.equal(B.saveMentionsClearedThrough(storage, alice, [{ source: "mention", timestamp: T }], T + 5000), T + 5000);
  assert.equal(B.loadMentionsClearedThrough(storage, alice), T + 5000);
  assert.equal(B.loadMentionsClearedThrough(storage, bob), 0, "another account's bell is its own");
  for (const key of map.keys()) assert.ok(key.startsWith("kachat-account-data-v1:kaspa:alice:"), key);

  // ui/app.js: loaded with the account, checked on record, set by Clear All
  assert.match(app, /notifCenterMentionsClearedThrough = engine\.address \? loadMentionsClearedThrough\(localStorage, \(base\) => accountScopedKey\(base\)\) : 0;/);
  const record = app.slice(app.indexOf("function recordGlobalNotification(item)"), app.indexOf("globalNotifications.unshift({", app.indexOf("function recordGlobalNotification(item)")));
  assert.match(record, /if \(isMentionBeforeClear\(item, notifCenterMentionsClearedThrough\)\) return;/);
  // of the rows Clear All takes, the ones the bell last drew (audit 2026-11-29)
  const clear = app.slice(app.indexOf("function clearWalletNotifications(drawnIds)"), app.indexOf("persistNotifCenter();", app.indexOf("function clearWalletNotifications(drawnIds)")));
  assert.match(clear, /notifCenterMentionsClearedThrough = saveMentionsClearedThrough\(localStorage, \(base\) => accountScopedKey\(base\), cleared, notifCenterMentionsClearedThrough\);\s*rememberRemovedNotifications/);
});

test("M7: a sheet of rows scrolls instead of cutting off its last row", () => {
  // the dialog hides its overflow, so rows that don't shrink were cut off below it
  assert.match(css, /\.app-dialog \{ max-height: calc\(100dvh - 32px\); display: flex; flex-direction: column; overflow: hidden; \}/);
  assert.match(css, /\.app-dialog > \.cold-action-rows, \.app-dialog > \.action-tiles \{ flex-shrink: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; \}/);
  const at = (needle) => css.lastIndexOf(needle);
  assert.ok(at(".app-dialog > .cold-action-rows, .app-dialog > .action-tiles {") > at(".app-dialog > * { flex-shrink: 0; }"), "after the rule that stops shrinking");
  // the composer's step sheets (media route, dollars) already scroll inside themselves
  assert.match(css, /\.composer-shell \.composer-plus-menu\.composer-plus-sheet \{[^}]*max-height:[^}]*overflow-y: auto;/);
});

console.log(`ios 09c9e601 audit: ${passed} passed`);
