// K 5.6 8004db51 / CLAUDE.md (owner 2026-12-16, 2026-12-17): Usernames for sale cheapest first (the row and See All,
// which can turn it round), amounts grouped; online chess off (Play opens the bots, only their boards, no arena joined
// or polled; its code kept). Plain node, from the repo root:
//   node tools/test-ios-5-6-names-chess.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const names = read("ui/kachat-names-live.js");
const chess = read("ui/chess-tournaments.js");
let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}

// the sort, lifted out pure (the module needs a browser to load)
const start = names.indexOf("export function sortListingsCheapestFirst(");
const body = names.slice(start, names.indexOf("\n}\n", start) + 2).replace("export ", "");
const sortListingsCheapestFirst = new Function(`${body}; return sortListingsCheapestFirst;`)();

test("names for sale: cheapest first, then by name; See All can turn it round", () => {
  const listed = [
    { display: "zeta", price: 500n }, { display: "alpha", price: 9_000_000_000n }, { display: "beta", price: 500n }, { display: "gamma", price: 100n },
  ];
  assert.deepEqual(sortListingsCheapestFirst(listed).map((n) => n.display), ["gamma", "beta", "zeta", "alpha"]);
  assert.match(names, /hub\.listings = sortListingsCheapestFirst\(await registry\.listings\(\)\);/);
  assert.match(names, /title: "Price: Low to High"[^]*title: "Price: High to Low"/);
  assert.match(names, /hub\.listings\.length > 1 \? cycleBarHtml\(\{ name: "kl-market-order"/);
  assert.match(names, /const shown = marketOrder === "highToLow" \? \[\.\.\.hub\.listings\]\.reverse\(\) : hub\.listings;/);
  // amounts grouped: "12,000 TKAS"
  assert.match(names, /export function amountText\(sompi\) \{ return `\$\{groupedAmountText\(plainAmount\(sompi\)\)\} \$\{KAS_UNIT\}`; \}/);
});

test("online chess off: Play opens the bots, the boards are theirs, the arena isn't joined", () => {
  assert.match(chess, /export const CHESS_ONLINE_ON = globalThis\.KACHAT_CHESS_ONLINE === true;/);
  assert.match(chess, /const BOARD_CHOICES = CHESS_ONLINE_ON \? chessBoardChoices\(\) : chessBoardChoices\(\)\.filter\(\(c\) => c\.kind === "bot"\);/);
  assert.match(chess, /if \(CHESS_ONLINE_ON\) openPlaySheet\(\)\.catch\(\(\) => \{\}\); else openBots\(\);/);
  assert.match(chess, /function isBusyOnline\(\) \{\n  if \(!CHESS_ONLINE_ON\) return false;/);
  const show = chess.slice(chess.indexOf("export function showChessTournaments()"), chess.indexOf("tickTimer = window.setInterval"));
  assert.match(show, /if \(CHESS_ONLINE_ON\) \{\n    setServiceScanWanted\(\[T\.ARENA_CHANNEL\]\);/);
  assert.match(chess, /Five bots, level 1 to 5\. Beat one to unlock the next\. Each game's result is stamped on Kaspa when it ends\./);
});

const app = read("ui/app.js");
const html = read("index.html");

test("named pills at the bottom center: Chat, Contact, Portfolio, Post and Address Actions", () => {
  assert.match(html, /data-new-chat-fab data-action-menu-button aria-haspopup="menu" aria-expanded="false" aria-label="Chat Actions">[^]*<span data-new-chat-fab-title>Chat Actions<\/span>/);
  assert.match(app, /registerActionMenu\("\[data-new-chat-fab\]", \{\n  label: "Chat Actions",\n  placement: "pill",/);
  assert.match(app, /chatListFilter === "groups" \? "New Group Chat" : chatListFilter === "publicChats" \? "Add Public Chat" : chatListFilter === "bots" \? "Add Bot" : "Chat Actions"/);
  assert.match(read("ui/address-book.js"), /registerActionMenu\("\[data-ab-actions\]", \{ label: "Contact Actions", width: 272, placement: "pill"/);
  assert.match(read("ui/portfolio.js"), /registerActionMenu\("\[data-portfolio-actions\]", \{ label: "Portfolio Actions", width: 272, placement: "pill"/);
  assert.match(read("ui/kaposts.js"), /registerActionMenu\("\[data-kaposts-compose\]", \{ label: "Post Actions", placement: "pill"/);
  assert.match(app, /label: "Address Actions", width: 312, placement: "pill"/);
  // Address Visibility moved into Address Actions
  assert.match(app, /\{ id: "visibility", title: "Address Visibility", hint: "Choose which addresses show on this list\."/);
  assert.match(html, /data-open-spending-visibility aria-label="Address Visibility" hidden>/);
  assert.match(read("ui/action-pills.css"), /left: 50%; right: auto !important; transform: translateX\(-50%\);/);
});

test("Manage Addresses starts with just the Chatting Address; Address #1 comes back when paid", () => {
  const once = app.slice(app.indexOf("function hideFirstAddressOnce("), app.indexOf("function spendingIsUnseenFirst("));
  assert.match(once, /accountShellPrefs\.kaPostsTipSources\?\.\[owner\] === 0/);
  assert.match(once, /cached\?\.used === true \|\| Number\(cached\?\.kas\) > 0/);
  assert.match(app, /localStorage\.setItem\(accountScopedKey\(SPENDING_MADE_HERE_KEY, wallet\.address\), "1"\)/);
  assert.match(app, /if \(i === 0 && !quantum && !spendingIsUnseenFirst\(0, owner\)\) continue;/);
  assert.match(app, /if \(showAutoHiddenFunded\(\(index\) => addressOf\.has\(index\)/);
});

console.log(`ios 5.6 names/chess: ${passed} passed`);
