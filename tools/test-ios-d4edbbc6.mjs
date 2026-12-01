// K d4edbbc6 (5.5, owner 2026-11-30, as K Android build 13): inside Posts (feed, threads, profiles,
// search, follow lists, notifications) any author's .kachat avatar may be looked up; outside Posts
// the 2026-11-21 gate still starts no lookup, but an answer this device already saved shows (it
// went blank after every restart, when the opened-profile set emptied).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const live = read("ui/kachat-names-live.js");
const kaposts = read("ui/kaposts.js");
const app = read("ui/app.js");
let failed = 0;
async function test(name, fn) { try { await fn(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}`); console.log(error); } }
function fnSource(src, name) {
  const start = src.search(new RegExp(`(export )?function ${name}\\(`));
  assert.ok(start >= 0, `${name} exists`);
  // past the signature's own `{ ... } = {}` destructuring, to the body's brace
  let depth = 0; let i = src.indexOf(") {", start) + 2;
  for (; i < src.length; i += 1) { if (src[i] === "{") depth += 1; else if (src[i] === "}") { depth -= 1; if (depth === 0) break; } }
  return src.slice(start, i + 1).replace(/^export /, "");
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The live module's avatar path, run against a fake resolver: `saved` is what this device
 *  already holds (link -> profile), `gate` the app's half of the gate. */
function harness({ saved = {}, gate = () => false, identities = {} } = {}) {
  const calls = { profile: [], cached: [] };
  const profileOf = (avatar) => (avatar ? { avatar, piece: (kind) => (kind === "avatar" ? avatar : null) } : null);
  const ctx = {
    Date, Math, String, Boolean, Number,
    IDENTITY_MAX_AGE_MS: 300_000,
    SOCIAL_CACHE_MAX: 100,
    cachedSocial: new Map(),
    openedProfileAddresses: new Set(),
    socialLookupGate: gate,
    trimMap: () => {},
    socialSig: (p) => (p ? p.avatar : ""),
    notified: 0,
    SocialKind: { avatar: "avatar", banner: "banner", bio: "bio" },
    SocialSource: { fromLink: (link) => ({ link }) },
    kachatCachedIdentity: (address) => identities[address] ?? null,
    cachedImageSrc: (url) => url,
    socialImages: () => ({
      profile: async (link) => { calls.profile.push(link); return profileOf(saved[link]); },
      cached: async (link) => { calls.cached.push(link); return profileOf(saved[link]); },
    }),
  };
  ctx.scheduleIdentityNotify = () => { ctx.notified += 1; };
  vm.createContext(ctx);
  vm.runInContext([
    fnSource(live, "cachedSocialProfile"),
    fnSource(live, "mayLookUpSocial"),
    fnSource(live, "kachatCachedAvatarUrl"),
    "this.avatar = kachatCachedAvatarUrl;",
  ].join("\n"), ctx);
  return { ctx, calls };
}

await test("outside Posts, an author the gate refuses starts no lookup but a saved avatar shows", async () => {
  const { ctx, calls } = harness({
    saved: { "x.com/alice": "https://pbs.example/alice.jpg" },
    identities: { "kaspa:alice": { profile: { avatar: "x.com/alice" } } },
  });
  assert.equal(ctx.avatar("kaspa:alice"), null); // read in the background
  await tick();
  assert.deepEqual(calls.profile, [], "no lookup for someone past the gate");
  assert.deepEqual(calls.cached, ["x.com/alice"], "the saved answer is read");
  assert.equal(ctx.avatar("kaspa:alice"), "https://pbs.example/alice.jpg");
  assert.equal(ctx.notified, 1);
});

await test("inside Posts (lookUpAnyone), any author's avatar is looked up", async () => {
  const { ctx, calls } = harness({ identities: { "kaspa:bob": { profile: { avatar: "x.com/bob" } } } });
  ctx.avatar("kaspa:bob", { lookUpAnyone: true });
  await tick();
  assert.deepEqual(calls.profile, ["x.com/bob"]);
  assert.deepEqual(calls.cached, []);
});

await test("a Posts read after a gated read of the same link still asks for a lookup", async () => {
  const { ctx, calls } = harness({ identities: { "kaspa:bob": { profile: { avatar: "x.com/bob" } } } });
  ctx.avatar("kaspa:bob");
  ctx.avatar("kaspa:bob", { lookUpAnyone: true }); // while the saved read is still in flight
  await tick();
  assert.deepEqual(calls.cached, ["x.com/bob"]);
  assert.deepEqual(calls.profile, ["x.com/bob"]);
  ctx.avatar("kaspa:bob", { lookUpAnyone: true }); // asked once per 5 minutes, as before
  ctx.avatar("kaspa:bob");
  await tick();
  assert.equal(calls.profile.length, 1);
  assert.equal(calls.cached.length, 1);
});

await test("you, your chats and your Address Book are looked up anywhere, as before", async () => {
  const { ctx, calls } = harness({ gate: (a) => a === "kaspa:friend", identities: { "kaspa:friend": { profile: { avatar: "x.com/friend" } } } });
  ctx.avatar("kaspa:friend");
  await tick();
  assert.deepEqual(calls.profile, ["x.com/friend"]);
});

await test("profile pieces (User Info, a KaPost profile) show saved answers past the gate too", () => {
  const pieces = fnSource(live, "kachatCachedProfilePieces");
  assert.doesNotMatch(pieces, /if \(!mayLookUpSocial\(address\)\) return pieces;/);
  assert.equal((pieces.match(/cachedSocialProfile\(profile\.(avatar|banner|bio), \{ lookUp \}\)/g) || []).length, 3);
  // the rescan's fresh answer counts as a lookup just made
  assert.match(live, /cachedSocial\.set\(source\.link, \{ profile: fresh, loading: 0, at: Date\.now\(\), lookedUpAt: Date\.now\(\) \}\);/);
});

await test("Posts' avatars look up anyone; a KaPost link's card in a chat doesn't", () => {
  assert.match(kaposts, /function posterAvatarHtml\(address, \{ lookUpAnyone = true \} = \{\}\) \{/);
  assert.match(kaposts, /const avatarUrl = kachatCachedAvatarUrl\(address, \{ lookUpAnyone \}\);/);
  assert.match(kaposts, /avatarHtml: posterAvatarHtml\(entry\.authorAddress, \{ lookUpAnyone: false \}\)/);
  // every other posterAvatarHtml call (feed, quotes, profiles, notifications, follow lists, search,
  // tippers) takes the default
  const calls = kaposts.match(/posterAvatarHtml\([^)]*\)/g) || [];
  assert.ok(calls.length >= 10);
  assert.equal(calls.filter((c) => /lookUpAnyone: /.test(c)).length, 1);
});

await test("KaPost's @suggestions look up anyone; rooms and groups keep the gate", () => {
  assert.match(app, /mentionAvatarHtml: \(address\) => memberAvatarHtml\(address, "chat-avatar", \{ lookUpAnyone: true \}\),/);
  assert.equal((app.match(/mentionAvatarHtml: \(address\) => memberAvatarHtml\(address, "chat-avatar"\),/g) || []).length, 1, "rooms' stays gated");
  assert.match(app, /function kachatAvatarImgHtml\(address, attrs = "", \{ lookUpAnyone = false \} = \{\}\) \{\n\s*if \(!kachatNamesUiEnabled\(\) \|\| !address\) return "";\n\s*const src = kachatCachedAvatarUrl\(address, \{ lookUpAnyone \}\);/);
  assert.match(app, /if \(kachatNamesUiEnabled\(\)\) return kachatAvatarSpanHtml\(address, className, options\);/);
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("ios d4edbbc6: all passed");
