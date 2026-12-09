// K 74cfd3d8 (5.5.1), the part Desktop shares: a tip's author check reads the post once more after a short
// pause when the chain read came back empty (failed, slow, or not indexed yet), and only then says "Tip didn't
// send. Try again in a moment."; an author that doesn't match is refused at once, with no second read.
// (Its other half, Portfolio's charts showing 1D to All as a row of buttons, Desktop always had: rangeButtonsHtml.)
//
//   node tools/test-ios-74cfd3d8.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const fnSource = (source, name) => {
  const start = source.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const kaposts = read("ui/kaposts.js");
const portfolio = read("ui/portfolio.js");
assert.match(kaposts, /const TIP_REREAD_MS = 2000;/);

// tipPost as it ships, run against stand-ins (the pause shortened so the test is quick).
function harness({ reads, signer = "02aa", postsOn = true, switchAccountAfterFirst = false }) {
  const calls = { reads: 0, toasts: [], tipped: 0 };
  const deps = {
    engine: { address: "kaspa:me" },
    postsEnabled: () => postsOn,
    appendEngineLog: () => {},
    showToast: (text) => calls.toasts.push(text),
    tipUser: () => { calls.tipped += 1; },
  };
  const fetchChainPost = async () => {
    const answer = reads[calls.reads];
    calls.reads += 1;
    if (switchAccountAfterFirst) deps.engine.address = "kaspa:other";
    if (answer instanceof Error) throw answer;
    return answer === "ok" ? { authorPubkey: signer } : null;
  };
  const run = new Function("deps", "fetchChainPost", "kaspaAddressFromPubkey", "posterName", "mutatePost", "renderAll",
    `const tipChecks = new Set(); const TIP_REREAD_MS = 5; ${fnSource(kaposts, "tipPost")}; return tipPost;`)(
    deps, fetchChainPost, (_engine, key) => (key === "02aa" ? "kaspa:author" : "kaspa:someone"), () => "Author", () => {}, () => {});
  const post = { id: "p1", remoteId: "tx1", posterPubkey: "02aa", posterAddress: "kaspa:author" };
  return { calls, tip: () => run(post) };
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}

await test("a read that answers sends the tip with no second read", async () => {
  const h = harness({ reads: ["ok"] });
  await h.tip();
  assert.deepEqual([h.calls.reads, h.calls.tipped, h.calls.toasts.length], [1, 1, 0]);
});
await test("an empty first read is read again, and the tip goes when the second answers", async () => {
  const h = harness({ reads: [null, "ok"] });
  await h.tip();
  assert.deepEqual([h.calls.reads, h.calls.tipped, h.calls.toasts.length], [2, 1, 0]);
});
await test("a failed first read is read again too", async () => {
  const h = harness({ reads: [new Error("network"), "ok"] });
  await h.tip();
  assert.deepEqual([h.calls.reads, h.calls.tipped, h.calls.toasts.length], [2, 1, 0]);
});
await test("two empty reads refuse with iPhone's words", async () => {
  const h = harness({ reads: [null, null] });
  await h.tip();
  assert.deepEqual([h.calls.reads, h.calls.tipped], [2, 0]);
  assert.deepEqual(h.calls.toasts, ["Tip didn't send. Try again in a moment."]);
});
await test("an author that doesn't match is refused at once, with no second read", async () => {
  const h = harness({ reads: ["ok", "ok"], signer: "02bb" });
  await h.tip();
  assert.deepEqual([h.calls.reads, h.calls.tipped], [1, 0]);
  assert.deepEqual(h.calls.toasts, ["Tip didn't send. Try again in a moment."]);
});
await test("another account signed in during the pause: no second read, nothing sent or said", async () => {
  const h = harness({ reads: [null, "ok"], switchAccountAfterFirst: true });
  await h.tip();
  assert.deepEqual([h.calls.reads, h.calls.tipped, h.calls.toasts.length], [1, 0, 0]);
});
await test("Portfolio's two charts draw every range as a button", () => {
  assert.match(portfolio, /function rangeButtonsHtml\(\) \{\n\s*return ranges\(\)\.map\(\(r\) => `<button class="portfolio-range/);
  assert.equal((portfolio.match(/\$\{rangeButtonsHtml\(\)\}/g) || []).length, 2);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
