// K ad477625: a failed first-25 history read reports at once; a quantum "not spent" answer is
// reused for 10 minutes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadAddressHistory } from "../ui/address-history.js";

const cold = readFileSync(new URL("../ui/coldstorage.js", import.meta.url), "utf8");
let failed = 0;
async function test(name, fn) { try { await fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); } }

await test("a first read that fails with nothing stops there: no 200 read", async () => {
  const reads = [];
  const result = await loadAddressHistory({ firstPage: true, read: async (p, m) => { reads.push([p, m]); return { transactions: [], complete: false }; } });
  assert.deepEqual(reads, [[25, 25]]);
  assert.deepEqual(result, { transactions: [], complete: false, remember: false });
});

await test("a first read with rows still goes on to the 200 read", async () => {
  const reads = [];
  await loadAddressHistory({ firstPage: true, read: async (p, m) => { reads.push([p, m]); return { transactions: [{ transaction_id: "a" }], complete: false }; } });
  assert.equal(reads.length, 2);
});

await test("not spent is reused for 10 minutes; spent marks and failures aren't cached", async () => {
  assert.match(cold, /QUANTUM_NOT_SPENT_REUSE_MS = 10 \* 60_000/);
  assert.match(cold, /if \(checked != null && Date\.now\(\) - checked < QUANTUM_NOT_SPENT_REUSE_MS\) return false;/);
  assert.match(cold, /if \(spent === false\) quantumNotSpentCheckedAt\.set\(lowered, Date\.now\(\)\);/);
  assert.ok(cold.indexOf("loadQuantumMarks().spent.has(lowered)) return true;") < cold.indexOf("quantumNotSpentCheckedAt.get(lowered)"), "a local spent mark is checked first");
});

if (failed) process.exit(1);
