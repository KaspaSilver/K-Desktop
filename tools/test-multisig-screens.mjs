// node tools/test-multisig-screens.mjs - what the multisig cards say (K 345a03c3 MultisigSignText), and how they are
// wired into the chats and Cold Storage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (name) => readFileSync(new URL(`../ui/${name}`, import.meta.url), "utf8");
const screens = read("multisig-screens.js"), app = read("app.js"), cold = read("coldstorage.js"), styles = read("styles.css");
let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

const start = screens.indexOf("const joinNames"), end = screens.indexOf("/** \"Ana, Bob\"");
const { turnText } = await import(`data:text/javascript,${encodeURIComponent(screens.slice(start, end))}`);
const turn = (required, total, signers, own) => turnText({ isComplete: signers.length >= required, signers, group: { required, kpubs: Array.from({ length: total }, (_, i) => i) } }, own, (i) => ["Ana", "Bob", "Cleo", "Dan"][i]);

test("whose turn it is", () => {
  assert.deepEqual(turn(2, 3, [0, 1], 2), { text: "Ready. Tap to send it.", mine: true });
  assert.deepEqual(turn(2, 3, [], 2), { text: "Your turn, or another signer's.", mine: true });
  assert.deepEqual(turn(2, 3, [1], 2), { text: "Your turn, or Ana's.", mine: true });
  assert.deepEqual(turn(2, 3, [2], 2), { text: "Ana or Bob can sign next.", mine: false });
});
test("when everyone left has to sign, it says so", () => {
  assert.deepEqual(turn(2, 2, [0], 1), { text: "Your turn to sign.", mine: true });
  assert.deepEqual(turn(2, 2, [1], 1), { text: "Ana's turn to sign.", mine: false });
  assert.deepEqual(turn(3, 3, [2], 2), { text: "Waiting for Ana and Bob.", mine: false });
  assert.deepEqual(turn(3, 3, [], 2), { text: "Your turn to sign, and Ana and Bob's.", mine: true });
});
test("a wallet with no key of yours still names the others", () => {
  assert.equal(turn(2, 3, [0], null).text, "Bob or Cleo can sign next.");
  assert.equal(turn(2, 3, [0], null).mine, false);
});
test("the card is the message in a person's chat and in a group, and its line in the lists", () => {
  assert.match(app, /kind: "person", id: requestContact\.address/);
  assert.match(app, /kind: "group", id: activeGroupId/);
  assert.ok((app.match(/multisigMessagePreview\(/g) || []).length >= 4);
  assert.match(app, /case "multisig": return \[reply, copyMessage, explorer, retry, select\]/);
});
test("a K link card keeps its small lines in a bubble, where the old message footer stays hidden", () => {
  assert.match(styles, /\.message-bubble small:not\(\.internal-link-card small\),\n\.message-bubble \.message-status \{\n\s*display: none !important/);
});
test("a message counts as out once it's broadcast", () => {
  const send = app.slice(app.indexOf("async function sendMultisigInChat"), app.indexOf("async function sendMultisigInChat") + 2200);
  assert.match(send, /MESSAGE_STATUSES\.BROADCAST/);
  assert.doesNotMatch(send, /MESSAGE_STATUSES\.SENT/);
});
test("another account, or leaving the window, closes the multisig screens", () => {
  assert.match(app, /closeKusdtScreens\(\); closeMultisigScreens\(\)/);
  assert.match(app, /resetMultisig\(\)/);
});
test("Cold Storage lists the wallets and watches their addresses", () => {
  assert.match(cold, /multisigCardsHtml\(/);
  assert.match(cold, /multisigButtonHtml\(/);
  assert.match(cold, /walletId/);
});
test("not offered yet: no button, no import and no card opens, but a wallet already here keeps working", () => {
  const from = screens.indexOf("const MULTISIG_OFFERED"), to = screens.indexOf("const NOT_YET");
  const body = screens.slice(from, to).replace("export ", "").replace("import.meta.env?.DEV", "dev");
  const gate = (dev, wallets, available = true) => new Function("dev", "manager", "multisigAvailable", `${body}; return { button: multisigOffered(), opens: multisigOpens() };`)(dev, { wallets }, () => available);
  assert.deepEqual(gate(false, []), { button: false, opens: false });
  assert.deepEqual(gate(false, [{}]), { button: false, opens: true });
  assert.deepEqual(gate(true, []), { button: true, opens: true });
  assert.equal(gate(true, [{}], false).opens, false);
  assert.match(screens, /multisigButtonHtml = \(\) => \(multisigAvailable\(\) && multisigOffered\(\)/);
  assert.match(cold, /function beginMultisigImport\(text\) \{\n\s*if \(!multisigOpens\(\)\) return false;/);
});
console.log(`${passed} passed`);
