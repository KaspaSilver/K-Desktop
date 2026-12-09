// K 8e1c3500 (5.5.1 (6)): Diagnostics keep what a crash needs and the file is "K-diagnostics-<time>.zip" (owner,
// 2026-12-09: a crash's file held only the launch after it). Desktop keeps every engine log line across reloads
// (log-history.txt, 3 MB at most, a "Launch K …" line at each load) and each uncaught error or unhandled rejection
// with its stack (crashes/, the newest 20, each once). K's other half (retention waits for the app to be open) is
// iOS's background launches and Core Data; Desktop's retention runs only in the open page.
//
//   node tools/test-ios-8e1c3500.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCrashCapture, installCrashHandlers, crashFileStamp, crashDigest } from "../ui/crash-capture.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

function memoryBackend() {
  let next = 1;
  const log = new Map(), crashes = new Map();
  return {
    log, crashes,
    addChunk: async (text) => { log.set(next++, text); },
    chunks: async () => [...log].map(([key, text]) => ({ key, text })),
    deleteChunks: async (keys) => { for (const key of keys) log.delete(key); },
    putReport: async (report) => { crashes.set(report.name, report); },
    reports: async () => [...crashes.values()],
    deleteReports: async (names) => { for (const name of names) crashes.delete(name); },
  };
}

function capture(options = {}) {
  let t = Date.parse("2026-12-09T22:00:00.000Z");
  const timers = [];
  const backend = memoryBackend();
  const c = createCrashCapture({ backend, now: () => new Date(t), setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {}, ...options });
  return { c, backend, tick: (ms) => { t += ms; }, runTimers: () => { const due = timers.splice(0); for (const fn of due) fn(); } };
}

const ADDRESS = `kaspa:qq${"x".repeat(55)}abcd1234`;

await test("lines are kept across loads, a Launch line first, addresses shortened", async () => {
  const { c, backend } = capture();
  c.append(`Sent to ${ADDRESS}`);
  c.start({ versionLabel: "5.5.1 (6)", build: 461, userAgent: "TestBrowser" });
  c.append("second");
  await c.flush();
  const history = [...backend.log.values()].join("");
  const lines = history.trim().split("\n");
  assert.match(lines[0], /^2026-12-09T22:00:00\.000Z === Launch K 5\.5\.1 \(6\), build 461, TestBrowser ===$/);
  assert.match(lines[1], /Sent to …abcd1234$/);
  assert.ok(!history.includes(ADDRESS));
  assert.match(lines[2], /second$/);
  // A second page load appends to the same history.
  const again = createCrashCapture({ backend, setTimer: () => 0, clearTimer: () => {} });
  again.start({ versionLabel: "5.5.1 (6)", build: 461 });
  await again.flush();
  const files = await again.exportFiles();
  assert.equal(files[0].name, "log-history.txt");
  assert.equal((files[0].data.match(/=== Launch K/g) || []).length, 2);
});

await test("lines wait for the 2 s batch; an error writes at once", async () => {
  const { c, backend, runTimers } = capture();
  c.append("one");
  await Promise.resolve();
  assert.equal(backend.log.size, 0);
  runTimers();
  await c.flush();
  assert.equal(backend.log.size, 1);
  c.append("two");
  await c.recordError("Uncaught error", new TypeError("x is undefined"));
  assert.match([...backend.log.values()].join(""), /two\n.*Uncaught error/s);
});

await test("the log stays within its cap, oldest chunks dropped", async () => {
  const { c, backend } = capture({ logCapBytes: 1000 });
  for (let i = 0; i < 40; i += 1) { c.append(`${i} ${"y".repeat(80)}`); await c.flush(); }
  await c.trimLog();
  const total = [...backend.log.values()].reduce((n, text) => n + text.length, 0);
  assert.ok(total <= 1000, `${total}`);
  assert.match([...backend.log.values()].join(""), / 39 y+\n$/);
  assert.ok(![...backend.log.values()].join("").includes(" 0 y"));
});

await test("an error is a report with its stack, kept once, named as iOS names them", async () => {
  const { c, backend, tick } = capture();
  c.start({ versionLabel: "5.5.1 (6)", build: 461 });
  const error = new TypeError(`bad ${ADDRESS}`);
  await c.recordError("Uncaught error", error);
  tick(60_000);
  await c.recordError("Uncaught error", error);
  assert.equal(backend.crashes.size, 1);
  const [report] = backend.crashes.values();
  assert.match(report.name, /^2026-12-09T22-00-00Z-error-[0-9a-f]{8}\.txt$/);
  assert.match(report.text, /Uncaught error\nK 5\.5\.1 \(6\), build 461\nTypeError: bad …abcd1234\n/);
  assert.match(report.text, /at .*test-ios-8e1c3500/);
  assert.equal((report.text.match(/TypeError: bad/g) || []).length, 1);
  // The event's own "Uncaught TypeError: …" message isn't used when the error is there.
  await c.recordError("Uncaught error", new RangeError("own"), "Uncaught RangeError: own");
  assert.ok([...backend.crashes.values()].some((r) => /\nRangeError: own\n/.test(r.text) && !r.text.includes("Uncaught RangeError")));
  assert.ok(!report.text.includes(ADDRESS));
  await c.recordError("Unhandled rejection", "plain reason");
  assert.ok([...backend.crashes.keys()].some((name) => /-rejection-/.test(name)));
  assert.equal(crashFileStamp(new Date("2026-12-09T22:06:18.123Z")), "2026-12-09T22-06-18Z");
  assert.equal(crashDigest("a"), crashDigest("a"));
  assert.notEqual(crashDigest("a"), crashDigest("b"));
});

await test("the newest 20 reports are kept; export lists them newest first under crashes/", async () => {
  const { c, backend, tick } = capture();
  for (let i = 0; i < 25; i += 1) { await c.recordError("Uncaught error", new Error(`e${i}`)); tick(1000); }
  assert.equal(backend.crashes.size, 20);
  const files = await c.exportFiles();
  const reports = files.filter((file) => file.name.startsWith("crashes/"));
  assert.equal(reports.length, 20);
  assert.match(reports[0].data, /Error: e24/);
  assert.match(reports[19].data, /Error: e5/);
});

await test("the window's errors and rejections are caught; noise and resource errors aren't", async () => {
  const listeners = {};
  const target = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  const calls = [];
  installCrashHandlers({ recordError: (...args) => { calls.push(args); return Promise.resolve(); }, flush: () => {} }, target);
  listeners.error({ target, error: new Error("boom"), message: "Uncaught Error: boom" });
  listeners.unhandledrejection({ reason: new Error("nope") });
  listeners.error({ target: { tagName: "IMG" }, message: "" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "Uncaught error");
  assert.equal(calls[1][0], "Unhandled rejection");
  const { c, backend } = capture();
  await c.recordError("Uncaught error", null, "Script error.");
  await c.recordError("Uncaught error", null, "ResizeObserver loop completed with undelivered notifications.");
  assert.equal(backend.crashes.size, 0);
});

await test("app.js: every log line is kept, the Launch line at load, the file is K-diagnostics with the kept files", () => {
  const app = read("ui/app.js");
  assert.match(app, /import \{ crashCapture \} from "\.\/crash-capture\.js";/);
  assert.match(app, /crashCapture\.append\(line\);\n  if \(!engineLog\) return;/);
  assert.match(app, /crashCapture\.start\(\{ versionLabel: APP_VERSION_LABEL, build: APP_BUILD, userAgent: navigator\.userAgent \}\);/);
  assert.match(app, /const kept = await crashCapture\.exportFiles\(\);[\s\S]{0,300}\.\.\.kept,/);
  assert.match(app, /downloadBlob\(`K-diagnostics-\$\{stamp\}\.zip`/);
  assert.ok(!app.includes("`kasia-diagnostics-"));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
