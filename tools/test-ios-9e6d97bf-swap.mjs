// K 9e6d97bf: an approved kUSDT trade shows "Sending…" over Swap until Trestly's pool answers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../ui/swaps.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../ui/swaps.css", import.meta.url), "utf8");
let failed = 0;
function test(name, fn) { try { fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); } }
function fnSource(name) {
  const start = src.search(new RegExp(`(export )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0; let i = src.indexOf("{", src.indexOf(")", start));
  for (; i < src.length; i += 1) { if (src[i] === "{") depth += 1; else if (src[i] === "}") { depth -= 1; if (depth === 0) break; } }
  return src.slice(start, i + 1).replace(/^export /, "");
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(`${fnSource("kusdtSendingSummary")}; this.summary = kusdtSendingSummary;`, ctx);

test("the summary names both sides when the other is known (K kusdtExecutingSummary)", () => {
  assert.equal(ctx.summary({ amountText: "10", receiveText: "52.3", buying: false }), "10 kUSDT → 52.3 KAS");
  assert.equal(ctx.summary({ amountText: "100", receiveText: "2.6", buying: true }), "100 KAS → 2.6 kUSDT");
  assert.equal(ctx.summary({ amountText: "10", receiveText: "", buying: false }), "10 kUSDT");
});

test("the text is K's", () => {
  assert.match(src, /title: "Sending…"/);
  assert.match(src, /detail: "Trestly's pool is taking your trade\. Keep K open; this takes a few seconds\."/);
});

test("on only after Approve, off while an approval shows, off when the pool answers", () => {
  const run = fnSource("executeKusdtSwap");
  // only this trade's session moves the cover (K 5d9bb760 kusdtSession, audit 2026-12-01 M4)
  assert.match(run, /if \(kusdtExecuting && mine\(\)\) \{ kusdtExecuting = false; render\(\); \}\s*const approved = await askApproval\(request, session\);\s*if \(approved && account\(\) === startedOn && mine\(\)\) \{ kusdtExecuting = true; render\(\); \}/);
  assert.match(run, /if \(!kusdtSession \|\| mine\(\)\) kusdtExecuting = false;\s*if \(mine\(\)\) kusdtSession = null;\s*render\(\);\s*\}$/);
});

test("render draws it over the step and runs the DAG only while it shows", () => {
  const render = fnSource("render");
  assert.match(render, /\$\{kusdtExecuting \? sendingOverlayHtml\(\) : ""\}/);
  assert.match(render, /sendingDag\?\.stop\(\)/);
  assert.match(render, /mountSendingDag\(rootEl\)/);
  assert.match(css, /\.swap-sending-overlay \{[^}]*position: absolute; inset: -8px -8px 0;/);
});

test("an account switch drops it", () => {
  assert.match(fnSource("resetSwapsForAccount"), /kusdtExecuting = false;/);
});

if (failed) process.exit(1);
