// K cf8b57dd: what stayed after K 7d3fc478 brought kUSDT, Trestly and the debit card buy back: a cancelled invite (or one
// gone back to the pot) never rings "opened"; Receive (regular addresses again) picks one at a time and a handed-out slot
// is noted on both chains.
//
//   node tools/test-ios-cf8b57dd.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const fnSource = (source, name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0, i = source.indexOf(") {", start) + 2;
  for (; i < source.length; i += 1) { if (source[i] === "{") depth += 1; else if (source[i] === "}" && (depth -= 1) === 0) break; }
  return source.slice(start, i + 1);
};
const app = read("ui/app.js"), invites = read("ui/invite-manager.js");

// MARK: - Receive

await test("Receive: one pick at a time", () => {
  assert.match(app, /let receivePicks = Promise\.resolve\(\);\nfunction freshReceiveAddress\(options = \{\}\) \{\n\s+const pick = receivePicks\.then\(\(\) => pickReceiveAddress\(options\)\);\n\s+receivePicks = pick\.catch\(\(\) => \{\}\);\n\s+return pick;\n\}/);
});

await test("a receive address handed out is noted on both chains", () => {
  const reveal = fnSource(app, "revealWaitingReceiveAddress");
  assert.match(reveal, /\n\s+noteHandedOutReceive\(index, owner\);/);
  assert.doesNotMatch(reveal, /isQuantumIndex\(index\)\) noteHandedOutReceive/);
});

// MARK: - A cancelled invite never rings "opened"

await test("an invite cancelled or gone back is noted as taken back before it's sent", () => {
  const cancel = invites.indexOf('if (kind === "returned") deps.noteTakenBack?.(spend.txId);');
  assert.ok(cancel > 0 && cancel < invites.indexOf("await deps.submit(spend, kind === \"returned\""), "cancel: before the submit");
  const back = invites.indexOf("deps.noteTakenBack?.(back.txId);");
  assert.ok(back > 0 && back < invites.indexOf('await deps.submit(back, "An invite going back");'), "gone back: before the submit");
  assert.equal((app.match(/noteTakenBack: noteGiftTakenBack,/g) || []).length, 2, "gifts and invites");
});

await test("the push: a gift_opened of a transaction this device sent back is never opened, checked first", () => {
  const sandbox = { console, BigInt, Math, JSON, String, Number, Array, Object, RegExp, Set, Map };
  sandbox.self = sandbox;
  vm.runInNewContext(read("public/sw-push.js"), sandbox);
  const { notificationFromPush } = sandbox.KaChatPushMap;
  const me = "kaspa:qqme", link = "kaspa:qqlink", opener = "kaspa:qqopener";
  const push = (mirror) => notificationFromPush({ type: "gift_opened", tx_id: "AB12", address: link, taken: "500000000", outputs: [{ address: opener, amount: "500000000" }] }, mirror);
  const base = { account: me, giftLinks: { [link]: "invite" }, names: {} };
  assert.notEqual(push(base).suppress, true, "an opening from someone else still rings");
  assert.equal(push({ ...base, giftTakenBack: ["ab12"] }).title, "Your invite was canceled", "sent back here: never opened (said since K 03fbc59c)");
  assert.match(read("public/sw-push.js"), /const returned = !isInvite && \(sentBack \|\| cameHome\);/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
