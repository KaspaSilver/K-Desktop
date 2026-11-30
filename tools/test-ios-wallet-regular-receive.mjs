// node tools/test-ios-wallet-regular-receive.mjs - KaPay 3d126db / KaChat 5b7c772c wallet changes
// that come with kUSDT: Receive hands out regular addresses (owner's call, 2026-11-19), Address
// Actions has a Generate row for each kind, and Wallet's refresh sweeps every address, showing only
// new ones (a hidden address stays hidden), at most every 10 minutes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { applySpendingDiscovery, applyQuantumDiscovery } from "../ui/spending-discovery.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(join(repo, "ui/app.js"), "utf8");
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

test("Receive: regular slots, recycled hidden unused ones first, else past the regular end", () => {
  assert.match(app, /lowestUnusedIndex: lowestUnusedRegularIndex,/);
  const fn = app.slice(app.indexOf("async function lowestUnusedRegularIndex()"), app.indexOf("/// The lowest hidden quantum-safe slot"));
  // never a waiting address or Receive's pointer (audit 2026-11-29 wallet 1)
  assert.match(fn, /if \(isQuantumIndex\(i\) \|\| !hidden\.has\(i\) \|\| i === state\.activeIndex \|\| reserved\.has\(i\)\) continue;/);
  // read again after the probes: holds and waiting slots change meanwhile (K e0ecf6ec)
  assert.match(fn, /return freshRegularIndex\(getSpendingState\(\)\.maxIndex, \[\.\.\.reservedReceiveIndexSet\(\)\]\);/);
});
test("Address Actions: a Generate row for each kind, iOS's words", () => {
  // the floating + asks which (K 824a30bb newAddressSheet, word for word since 2026-11-30), with
  // the kUSDT warning under both
  assert.match(app, /\{ id: "generate-regular", title: "Regular Address", subtitle: "Works with everything: Kaspa and kUSDT\.", leadingHtml: manageAddressSheetIcon\("plusCircle"\) \}/);
  assert.match(app, /\{ id: "generate", title: "Quantum-Protected Address", subtitle: "Keeps its key hidden until it spends\. Kaspa only\.", leadingHtml: manageAddressSheetIcon\("shield"\) \}/);
  assert.match(app, /<span>kUSDT can\\'t be sent to or received on a quantum-protected address\.<\/span>/);
  assert.match(app, /if \(isQuantumIndex\(i\) !== quantum\) continue;/);
});
test("Wallet's sweep shows only new addresses; one you hid stays hidden", () => {
  assert.deepEqual(applySpendingDiscovery({ maxIndex: 5, hidden: [2, 3, 7] }, { lastMatchIndex: 9, matchedIndices: [2, 9] }, { newOnly: true }), { maxIndex: 9, hidden: [2, 3, 6, 7, 8] });
  assert.deepEqual(applySpendingDiscovery({ maxIndex: 5, hidden: [2, 3, 7] }, { lastMatchIndex: 9, matchedIndices: [2, 9] }).hidden, [3, 6, 7, 8], "Discover still shows every match");
  assert.deepEqual(applyQuantumDiscovery({ qMaxIndex: 3, hidden: [1000001, 1000005] }, { matchedIndices: [1000001, 1000005], highestUsed: 5 }, 1000000, { newOnly: true }), { qMaxIndex: 5, hidden: [1000001, 1000004] });
  assert.match(app, /const WALLET_SWEEP_EVERY_MS = 10 \* 60 \* 1000;/);
  assert.match(app, /await discoverSpendingAddressesFor\(wallet, \{ newOnly: true \}\);/);
});
console.log(`wallet regular receive: ${passed} passed`);
