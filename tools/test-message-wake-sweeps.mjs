// Faster pick-up of what this account sent from another device (owner, 2026-12-10): this address's coins moving
// wakes a sweep; a wake-up during a sweep runs right after it instead of being dropped; the chats are read again
// about 2, 5, 10 and 20 s later while the indexer and the REST API catch up (the payment page read afresh each time); and a sweep reads the open chat, then the latest, first.
//
//   node tools/test-message-wake-sweeps.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const fnSource = (name) => { const i = app.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return app.slice(i, app.indexOf("\n}\n", i) + 2); };

/** The wake-up functions with a fake clock and a sweep that finishes when told to. */
function harness() {
  const timers = new Map();
  let nextId = 1, now = 0;
  const env = {
    engine: { address: "kaspa:qme" },
    window: {
      setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
      clearTimeout: (id) => timers.delete(id),
    },
    sweeps: 0, pending: null,
    messageRefreshInFlight: false, messageSweepWanted: false, messageWakeFollowUps: [], MESSAGE_WAKE_FOLLOW_UPS_MS: [2_000, 5_000, 10_000, 20_000], invalidatePaymentPages: () => { env.cleared += 1; }, cleared: 0,
  };
  // a sweep: in flight until finish(), then its `finally` as app.js has it
  env.refreshAllConversations = () => {
    env.sweeps += 1;
    env.messageRefreshInFlight = true;
    return new Promise((resolve) => { env.pending = () => {
      env.messageRefreshInFlight = false;
      if (env.messageSweepWanted) { env.messageSweepWanted = false; env.window.setTimeout(env.sweepMessagesSoon, 0); }
      resolve(0);
    }; });
  };
  vm.createContext(env);
  vm.runInContext(`${fnSource("sweepMessagesSoon")}\n${fnSource("wakeMessageSweeps")}\nthis.sweepMessagesSoon = sweepMessagesSoon; this.wakeMessageSweeps = wakeMessageSweeps;`, env);
  const advance = (ms) => {
    now += ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      due[1].fn();
    }
  };
  const finish = () => { const done = env.pending; env.pending = null; done?.(); };
  return { env, advance, finish, timers };
}

await test("a wake-up reads at once, then again at about 2, 5, 10 and 20 seconds, each asking the REST API afresh", () => {
  const h = harness();
  h.env.wakeMessageSweeps();
  assert.equal(h.env.sweeps, 1);
  h.finish();
  for (const [ms, total] of [[2_000, 2], [3_000, 3], [5_000, 4], [10_000, 5]]) { h.advance(ms); h.finish(); assert.equal(h.env.sweeps, total, `at +${ms}`); }
  assert.equal(h.env.cleared, 4, "the payment page is read again on every follow-up");
  h.advance(60_000);
  assert.equal(h.env.sweeps, 5, "nothing more");
});

await test("a wake-up during a sweep runs right after it, once, instead of being dropped", () => {
  const h = harness();
  h.env.refreshAllConversations(); // the 5 s loop's sweep, running
  h.env.sweepMessagesSoon();
  h.env.sweepMessagesSoon();
  assert.equal(h.env.sweeps, 1, "not on top of the running one");
  h.finish();
  h.advance(0);
  assert.equal(h.env.sweeps, 2, "one more, as soon as it ended");
  h.finish();
  h.advance(0);
  assert.equal(h.env.sweeps, 2);
});

await test("a newer wake-up starts the follow-ups again rather than adding to them", () => {
  const h = harness();
  h.env.wakeMessageSweeps(); h.finish();
  h.advance(1_000);
  h.env.wakeMessageSweeps(); h.finish();
  assert.equal(h.timers.size, 4, "four follow-ups pending, not eight");
});

await test("the wallet's activity wakes the sweeps; a sweep's end runs a wanted one; open and latest chats first", () => {
  assert.match(app, /await refreshBalanceOnly\(\{ quiet: true \}\);\n\s*\/\/ A message sent from another device[^\n]*\n[^\n]*\n\s*wakeMessageSweeps\(\);/);
  assert.match(app, /messageRefreshInFlight = false;\n[\s\S]{0,400}?\/\/ a wake-up that came meanwhile[^\n]*\n\s*if \(messageSweepWanted\) \{ messageSweepWanted = false; window\.setTimeout\(sweepMessagesSoon, 0\); \}/);
  // a slow sweep says so in Diagnostics
  assert.match(app, /if \(sweepMs >= 4_000 && !catchUp\) appendEngineLog\(`Message sweep took/);
  const sortLine = app.match(/sweepTargets\.sort\(\(a, b\) => [^\n]+/)[0];
  const order = vm.runInNewContext(`const activeConversationId = "c2"; const lastAt = new Map(sweepTargets.map((t) => [t, t.at])); ${sortLine} sweepTargets.map((t) => t.id)`,
    { sweepTargets: [{ id: "c1", at: 5 }, { id: "c2", at: 1 }, { id: "c3", at: 9 }, { id: "c4", at: 0 }] });
  assert.deepEqual([...order], ["c2", "c3", "c1", "c4"]);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
