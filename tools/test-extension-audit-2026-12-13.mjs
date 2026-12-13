// The K Extension's audit of 2026-12-13, on the engine it shares with Desktop (K-Browser-Extension/AUDIT_2026-12-13.md):
//   K1  two windows driving one .kachat claim: each wrote its whole claim list over the stored one, dropping a claim
//       (and its salt) the other had just started, or a resend's txid; each checked "already claiming" against its
//       own copy. Now: merged by claim id, removed claims remembered, reloaded on another window's write, and a claim
//       starts under a per-name Web Lock.
//   K4  a claim's commit went out at the fee rate of the moment, not the one shown: now never above the quote's.
//   W1  the kUSDT trade hold is written before execute (tools/test-swap-k54.mjs runs it).
//   K2  (a resend not reusing the first send's coins) doesn't hold on Desktop: `_walletUtxos({ includingHeld })` asks
//       for the held coins, and `excludeReservedUtxos` drops only scheduled KaPosts' reserved ones.
// Plain node, from the repo root: node tools/test-extension-audit-2026-12-13.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KachatNamesActions, mergeRegistrations, registrationsStorageKey, registrationsRemovedKey } from "../engine/kachat-names/actions.js";

const actionsSrc = readFileSync(new URL("../engine/kachat-names/actions.js", import.meta.url), "utf8");
const live = readFileSync(new URL("../ui/kachat-names-live.js", import.meta.url), "utf8");
const trade = readFileSync(new URL("../engine/kusdt-trade.js", import.meta.url), "utf8");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

const rec = (id, name, extra = {}) => ({ id, name, stage: "waiting", createdAt: 1, updatedAt: 1, salt: `salt-${id}`, ...extra });

test("K1 merge: a claim only one side has is kept, the newer copy wins, removed ones stay gone", () => {
  assert.deepEqual(mergeRegistrations([rec("a", "x")], [rec("b", "y", { createdAt: 2 })]).map((r) => r.id), ["a", "b"]);
  const stored = rec("a", "x", { updatedAt: 5, commitTxIds: ["t1", "t2"] });
  const mine = rec("a", "x", { updatedAt: 3, commitTxIds: ["t1"] });
  assert.deepEqual(mergeRegistrations([stored], [mine])[0].commitTxIds, ["t1", "t2"], "the newer copy (another window's resend)");
  assert.deepEqual(mergeRegistrations([mine], [stored])[0].commitTxIds, ["t1", "t2"]);
  assert.deepEqual(mergeRegistrations([rec("a", "x")], [rec("a", "x"), rec("b", "y")], { a: 9 }).map((r) => r.id), ["b"]);
  assert.deepEqual(mergeRegistrations(null, [null, { id: 1 }, rec("c", "z")]).map((r) => r.id), ["c"], "malformed rows dropped");
});

// two windows: two actions objects over one storage
const store = new Map();
const storage = { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) };
const wallet = "kaspa:qwindowtest";
const windowOf = () => {
  const w = new KachatNamesActions({ engine: { address: wallet }, registry: {}, service: {}, storage });
  w._loadPending(wallet);
  return w;
};
const storedList = () => JSON.parse(store.get(registrationsStorageKey) || "{}")[wallet] || [];

test("K1 two windows: a claim one starts survives the other's write, salt and all", () => {
  const A = windowOf();
  const B = windowOf(); // loaded before A's claim
  A._upsert(rec("r1", "alpha", { createdAt: 1 }));
  B._upsert(rec("r2", "beta", { createdAt: 2 }));
  assert.deepEqual(storedList().map((r) => [r.id, r.salt]), [["r1", "salt-r1"], ["r2", "salt-r2"]]);
  assert.deepEqual(B._pending.map((r) => r.id), ["r1", "r2"], "B's list takes A's claim");
});

test("K1 two windows: a resend's txid written by one isn't lost to the other's next step", () => {
  const A = windowOf();
  const B = windowOf();
  A._set({ id: "r1" }, (q) => { q.commitTxIds = ["t1", "t2"]; });
  B._set({ id: "r1" }, (q) => { q.lastError = "slow"; });
  const r1 = storedList().find((r) => r.id === "r1");
  assert.deepEqual(r1.commitTxIds, ["t1", "t2"]);
  assert.equal(r1.lastError, "slow");
});

test("K1 two windows: a claim one dismisses isn't brought back by the other", () => {
  const A = windowOf();
  const B = windowOf();
  A.dismiss("r1");
  assert.ok(JSON.parse(store.get(registrationsRemovedKey)).r1 > 0);
  B._set({ id: "r2" }, (q) => { q.lastError = null; });
  assert.deepEqual(storedList().map((r) => r.id), ["r2"]);
  assert.equal(B._find("r1"), null);
});

test("K1 reloadPending: another window's new claim shows here before the 'already claiming' check", () => {
  const A = windowOf();
  const B = windowOf();
  A._upsert(rec("r3", "gamma", { createdAt: 3 }));
  assert.equal(B._find("r3"), null);
  let told = 0;
  B._emit = () => { told += 1; };
  B.reloadPending();
  assert.ok(B._find("r3"));
  assert.equal(told, 1);
  B.reloadPending();
  assert.equal(told, 1, "nothing new: nobody told");
});

test("K1 sources: the per-name lock, the reload before the check, the storage event", () => {
  assert.match(actionsSrc, /return withClaimLock\(name, \(\) => this\._startRegistrationLocked\(/);
  assert.match(actionsSrc, /locks\.request\(`kachat-names-claim:\$\{name\}`, fn\)/);
  assert.match(actionsSrc, /this\._loadPending\(walletAddress\);\n\s+\/\/ what another window started too[^\n]*\n\s+this\.reloadPending\(\);\n[\s\S]{0,400}You're already claiming/);
  assert.match(actionsSrc, /globalThis\.addEventListener\?\.\("storage", \(event\) => \{/);
});

test("K4: the quote's rate caps the commit's", () => {
  assert.match(actionsSrc, /const feerate = await this\.feerateForTier\(feeTier\);\n\s+const \{ builder: b, env, wallet \} = await this\._context\(s, feerate\);/);
  assert.match(actionsSrc, /\n\s+feerate,\n\s+\};/);
  assert.match(actionsSrc, /const rate = Number\.isFinite\(quoted\) && quoted > 0 \? Math\.min\(current, quoted\) : current;/);
  assert.match(live, /startRegistration\(\{ name, years: q\.years, maxPrice: q\.price, feeTier: tier, maxFeerate: q\.feerate, wallet: claimWallet \}\)/);
});

test("W1: the trade hold before execute", () => {
  assert.match(trade, /hold\(address, coinsBefore\);\n\s+try \{\n\s+const answer = await call\("execute", request\);/);
});

console.log(`ok - extension audit 2026-12-13 (${passed} tests)`);
