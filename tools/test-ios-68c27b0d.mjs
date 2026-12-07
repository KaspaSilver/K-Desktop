// K 68c27b0d (owner, 2026-12-07): gift links name and show the giver; an opened gift or invite reaches Message & Gift
// Requests (read again while the history catches up); gift notes drawn as a payment card with a gift, never dated 1969.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { console.error(`not ok - ${name}`); throw error; }
}
function fnSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`no ${name}`);
  let depth = 0;
  // the body, past any destructured arguments
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

await test("a gift note is a payment card with a gift on it: what happened small, the amount large", () => {
  const card = (icon, text) => vm.runInNewContext(`${fnSource(app, "giftNoteCardHtml")}; giftNoteCardHtml(icon, text)`, { escapeHtml, KAS_UNIT: "KAS", icon, text });
  const opened = card("gift", "Opened your gift: 1.5 KAS");
  assert.match(opened, /<span class="gift-note-emoji" aria-hidden="true">🎁<\/span>/);
  assert.match(opened, /<span class="gift-note-head">Opened your gift<\/span><strong class="amount">1\.5 KAS<\/strong>/);
  assert.match(opened, /aria-label="Opened your gift: 1\.5 KAS"/);
  assert.match(card("gift", "Sent you a gift: 2 KAS"), /<span class="gift-note-head">Sent you a gift<\/span><strong class="amount">2 KAS<\/strong>/);
  // no amount: the line large under what it is
  assert.match(card("gift", "Sent you a gift."), /<span class="gift-note-head">Kaspa Gift<\/span><strong class="">Sent you a gift\.<\/strong>/);
  const invite = card("invite", "Joined K with your invite.");
  assert.match(invite, /🎉/);
  assert.match(invite, /<span class="gift-note-head">Invite<\/span><strong class="">Joined K with your invite\.<\/strong>/);
  // Chinese and Japanese colons
  assert.match(card("gift", "打开了你的礼物：1 KAS"), /<span class="gift-note-head">打开了你的礼物<\/span><strong class="amount">1 KAS<\/strong>/);
  assert.match(app, /if \(giftCard\.kind === "note"\) bubble\.classList\.add\("gift-note-bubble"\);/);
  assert.match(read("ui/gift-requests.css"), /\.message-bubble\.gift-note-bubble \{/);
});

await test("a missing block time (the REST API's 0) is now, never Dec 31, 1969", () => {
  const time = vm.runInNewContext(`${app.match(/const GIFT_NOTE_EARLIEST_MS = [^;]+;/)[0]}\n${app.match(/const giftNoteTime = [^;]+;/)[0]}; giftNoteTime`, { Date: { now: () => 1_800_000_000_000 } });
  assert.equal(time(0), 1_800_000_000_000);
  assert.equal(time(undefined), 1_800_000_000_000);
  assert.equal(time(5_000), 1_800_000_000_000);
  assert.equal(time(1_765_000_000_000), 1_765_000_000_000);
  assert.match(app.slice(app.indexOf("function postGiftNote("), app.indexOf("function postGiftNote(") + 300), /at = giftNoteTime\(at\);/);
  assert.match(app.slice(app.indexOf("async function announceGiftOpened("), app.indexOf("async function announceGiftOpened(") + 1500), /const when = giftNoteTime\(at\), age = Date\.now\(\) - when;/);
});

await test("an opened gift's push reads the gifts and invites now and over the next five minutes", async () => {
  const timers = [], runs = [];
  const ctx = {
    engine: { address: "kaspa:me" }, giftsOpen: () => true, invitesOpen: () => true,
    giftManager: { run: async () => runs.push("gift") }, inviteManager: { run: async () => runs.push("invite") },
    window: { setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; } },
  };
  vm.runInNewContext(`${app.match(/let giftsOpenedFollow = null;/)[0]}\n${app.slice(app.indexOf("function followGiftsOpened("), app.indexOf("\n}\n", app.indexOf("function followGiftsOpened(")) + 2)}; globalThis.follow = followGiftsOpened; globalThis.current = () => giftsOpenedFollow;`, ctx);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  ctx.follow();
  await settle();
  assert.deepEqual(runs, ["gift", "invite"]);
  const gaps = [];
  for (;;) {
    const next = timers.filter((t) => !t.cleared && !t.done).at(-1);
    if (!next) break;
    gaps.push(next.ms / 1000); next.done = true; next.run(); await settle();
  }
  assert.deepEqual(gaps, [4, 6, 10, 20, 35, 75, 150], "at 0, 4, 10, 20, 40, 75, 150 and 300 seconds");
  assert.equal(runs.length, 16);
  assert.equal(ctx.current(), null, "over after five minutes");
  // a link seen gone leaves a follow already going alone; a push starts it over
  ctx.follow(); await settle();
  const first = ctx.current();
  ctx.follow({ restart: false });
  assert.equal(ctx.current(), first);
  ctx.follow();
  assert.notEqual(ctx.current(), first);
  // another account: it stops
  ctx.engine.address = "kaspa:other";
  for (const t of timers.filter((t) => !t.cleared && !t.done)) { t.done = true; t.run(); }
  await settle();
  const before = runs.length;
  for (const t of timers.filter((t) => !t.cleared && !t.done)) { t.done = true; t.run(); }
  await settle();
  assert.equal(runs.length, before);
});

await test("the push, a tap on its notice, and a link seen gone all follow", () => {
  assert.match(app, /if \(data\.type === "gift_opened"\) \{[\s\S]{0,160}followGiftsOpened\(\);\n\s+return;/);
  assert.match(fnSource(app, "openGiftOpenedChat"), /entry = find\(\);\n[^\n]*\n\s+followGiftsOpened\(\);/);
  assert.equal(app.match(/onGone: \(\) => followGiftsOpened\(\{ restart: false \}\),/g).length, 2, "gifts and invites");
  const invites = read("ui/invite-manager.js");
  assert.match(invites, /if \(!held\.length && made\.some\(\(entry\) => entry\.address === address && entry\.txId\) && !followedGone\.has\(address\)\) \{ followedGone\.add\(address\); deps\.onGone\?\.\(\); \}/);
  assert.match(read("ui/gift-manager.js"), /if \(!coins\.length && find\(address\)\?\.txId && !followedGone\.has\(address\)\) \{ followedGone\.add\(address\); deps\.onGone\?\.\(\); \}/);
});

await test("a gift link names and shows who gave it: your name for them, else a confirmed @name, else Someone", () => {
  const screens = read("ui/gift-screens.js"), link = fnSource(screens, "openGiftLink");
  assert.match(link, /giverName \? `\$\{giverName\} sent you a Kaspa gift\.` : "Someone sent you a Kaspa gift\."/);
  assert.match(link, /\$\{isOwn \? "" : `<span class="gift-giver">\$\{deps\.giverAvatarHtml\?\.\(gift\.senderAddress\) \|\| ""\}<\/span>`\}/);
  assert.match(link, /Promise\.resolve\(deps\.giverName\(gift\.senderAddress\)\)\.then\(\(name\) => \{ if \(name && screen\.open\) \{ giverName = name; screen\.update\(\); \} \}\)/);
  assert.match(app, /giverName: giftOpenerName,/);
  assert.match(app, /kachatAvatarSpanHtml\(address, "gift-giver-avatar", \{ lookUpAnyone: true \}\)/);
  const name = fnSource(app, "giftOpenerName");
  assert.match(name, /contact\?\.nameIsCustom/);
  assert.match(name, /addressBookName\(lower\)/);
  assert.match(name, /verifyKachatLabel\(lower\)/);
});

console.log(`\n${passed} passed`);
