// K b5b43d9f: gift requests' new-account check falls back to the node, an account made in the Welcome Guide counts as
// new without asking, and the sign-in screen's solid card for a waiting gift, invite or gift request link.
// (K's Ignore fix and Accept-from-Message-Requests were already how Desktop works: checked here too.)
//
//   node tools/test-ios-b5b43d9f.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createGiftRequestManager } from "../ui/gift-request-manager.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { failed += 1; console.error(`not ok - ${name}\n${error?.stack || error}`); }
}
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const me = "kaspa:qqadzltv4msagf2qrh5emxy475f3k6d7kq0l39828mth3hw4xr8ekkkugdq4c";
const manager = ({ history, utxos }) => createGiftRequestManager({
  account: () => me, scopedKey: (base) => `${me}:${base}`, privateKey: () => null,
  history, utxos, virtualDaa: async () => 1n, submit: async () => "", markOwn: () => {}, log: () => {},
}, { storage: memoryStorage(), wait: async () => {} });

await test("isUnused: REST history first; when it can't be read, the node's coins (none: new)", async () => {
  const fail = async () => { throw new Error("offline"); };
  assert.equal(await manager({ history: async () => ({ transactions: [{}], complete: false }), utxos: fail }).isUnused(me), false, "has history");
  assert.equal(await manager({ history: async () => ({ transactions: [], complete: true }), utxos: fail }).isUnused(me), true, "read whole: new");
  assert.equal(await manager({ history: async () => ({ transactions: [], complete: false }), utxos: async () => [] }).isUnused(me), true, "cut short, holds nothing: new");
  assert.equal(await manager({ history: fail, utxos: async () => [] }).isUnused(me), true, "REST down, holds nothing: new");
  assert.equal(await manager({ history: fail, utxos: async () => [{ amount: 1n }] }).isUnused(me), false, "REST down, holds Kaspa: not new");
  assert.equal(await manager({ history: fail, utxos: fail }).isUnused(me), null, "neither: couldn't tell");
});

const app = read("ui/app.js"), screens = read("ui/gift-request-screens.js"), html = read("index.html"), css = read("ui/gift-requests.css");

await test("a new account's Welcome Guide counts it as new; an imported one is asked", () => {
  assert.match(screens, /export function openGiftAsk\(ownerAddress, \{ onDone = null, brandNew = false \} = \{\}\)/);
  assert.match(screens, /brandNew \? true : manager\.isUnused\(me\)/);
  assert.match(app, /openGiftAsk\(gift\.parsed\.address, \{ onDone, brandNew: !setupGuideIsImportRun \}\)/);
});

await test("the sign-in screen's card: solid, titled, for gifts, invites and gift requests", () => {
  assert.match(html, /<div class="link-waiting-card" data-link-waiting-card role="status" hidden><\/div>\s*<h1 class="logged-out-logo">/);
  for (const words of ["A Kaspa Gift Is Waiting", "You're Invited to K", "Ask for a Gift", "Ask @${name} for a Gift",
    "A Kaspa gift is waiting for you. Create an account or sign in to open it.",
    "You're invited to K, with some Kaspa to start with. Create an account to open it.",
    "Create a new account to ask for a gift. Only brand-new accounts can ask."]) assert.ok(app.includes(words), words);
  assert.match(app, /const signedOut = Boolean\(loggedOutScreen && !loggedOutScreen\.hidden\);/, "only on the sign-in screen");
  assert.match(app, /if \(!link \|\| link === ASK_LINK_BROKEN\) return null;/, "nothing for a broken link");
  assert.match(app, /window\.setInterval\(paintLinkWaitingCard, 1000\);/);
  // a page opened from the link paints before usernames can be looked up: no name yet is asked again
  assert.match(app, /!known\.name && !known\.looking && Date\.now\(\) - known\.at > LINK_WAITING_NAME_RETRY_MS/);
  assert.match(app, /openPendingGiftLink\(\);\n  paintLinkWaitingCard\(\);/, "painted as a launch link lands");
  assert.match(css, /\.logged-out-content > \.link-waiting-card \{\n  grid-row: 1;/);
  assert.match(css, /background: var\(--kaspa, #70c7ba\);\n  color: #000;/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.link-waiting-icon \{ animation: none; \}/);
});

await test("already so on Desktop: Ignore keeps its request's id; a request opened from Message Requests is a chat in Chats", () => {
  assert.match(screens, /if \(answer === "yes"\) manager\.answer\(id, \{ kind: "ignored" \}\);/);
  assert.match(app, /el\.hidden = true;\n    setActiveAppTab\("chats"\);\n    openConversation\(row\.dataset\.requestConversationId\);/);
});

console.log(`ios b5b43d9f: ${passed} passed${failed ? `, ${failed} failed` : ""}`);
if (failed) process.exit(1);
