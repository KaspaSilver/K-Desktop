// K has no Nextcloud of its own since 5.6 (K fda98c49 NextcloudRetirement): every login left in this
// browser has its app password revoked on its server, then is forgotten with the rest of the
// Nextcloud settings; a server that can't be reached is tried on later loads and forgotten after
// the fifth; a login sealed with a password not entered yet waits.
//
//   node tools/test-nextcloud-retirement.mjs
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { configureKeyVault, lockKeyVault, NEXTCLOUD_STORAGE_KEY } from "../ui/key-vault.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
}

const KEY_A = `kachat-account-data-v1:kaspa:qpaaaa:${NEXTCLOUD_STORAGE_KEY}`;
const KEY_B = `kachat-account-data-v1:kaspa:qpbbbb:${NEXTCLOUD_STORAGE_KEY}`;
const login = (server) => JSON.stringify({ server, username: "me", appPassword: "pw", direct: true, autoBackup: true });

let answer = () => ({ status: 200 });
const asked = [];
globalThis.fetch = async (url, init) => {
  asked.push({ url: String(url), method: init?.method, auth: init?.headers?.get?.("Authorization"), ocs: init?.headers?.get?.("OCS-APIRequest") });
  const out = answer(String(url));
  if (out instanceof Error) throw out;
  return out;
};

let store;
function fresh() {
  store = new MemoryStorage();
  asked.length = 0;
  lockKeyVault();
  configureKeyVault({ storage: store, session: new MemoryStorage(), canonicalize: (a) => String(a || "").toLowerCase() });
}
// Each import is a new page load: its "tried this load" memory starts empty.
let load = 0;
async function pageLoad() {
  load += 1;
  return import(`../ui/nextcloud-retirement.js?load=${load}`);
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); }
  catch (error) { console.error(`not ok - ${name}`); throw error; }
}

await test("a revoked login is forgotten with every other Nextcloud setting", async () => {
  fresh();
  store.setItem(KEY_A, login("https://cloud.a.test"));
  store.setItem("kachat-nextcloud-upload-id", "id");
  store.setItem("kachat-nextcloud-single-portfolio-logins-v1", "[]");
  store.setItem("kachat-other-setting", "kept");
  answer = () => ({ status: 200 });
  const { retireNextcloud } = await pageLoad();
  await retireNextcloud({ store });
  assert.deepEqual(asked.map((a) => [a.url, a.method, a.ocs]), [["https://cloud.a.test/ocs/v2.php/core/apppassword", "DELETE", "true"]]);
  assert.equal(asked[0].auth, `Basic ${btoa("me:pw")}`);
  assert.equal(store.getItem(KEY_A), null);
  assert.equal(store.getItem("kachat-nextcloud-upload-id"), null);
  assert.equal(store.getItem("kachat-nextcloud-single-portfolio-logins-v1"), null);
  assert.equal(store.getItem("kachat-other-setting"), "kept");
});

await test("401 counts as revoked (that password no longer signs in)", async () => {
  fresh();
  store.setItem(KEY_A, login("https://cloud.a.test"));
  answer = () => ({ status: 401 });
  const { retireNextcloud } = await pageLoad();
  await retireNextcloud({ store });
  assert.equal(store.getItem(KEY_A), null);
});

await test("an unreachable server is tried once per load, counted once a day, and forgotten after the fifth", async () => {
  fresh();
  store.setItem(KEY_A, login("https://down.test"));
  answer = () => new TypeError("Failed to fetch");
  const DAY = 86_400_000;
  for (let n = 1; n <= 4; n += 1) {
    const now = () => n * DAY;
    const { retireNextcloud } = await pageLoad();
    await retireNextcloud({ store, now });
    await retireNextcloud({ store, now }); // an unlock in the same load doesn't try it again
    assert.ok(store.getItem(KEY_A), `kept after try ${n}`);
    assert.equal(JSON.parse(store.getItem("kachat-nextcloud-retire-tries-v1"))[KEY_A], n);
    // another load the same day tries again, but doesn't count (K 9ca47639, audit 2026-12-19)
    const again = await pageLoad();
    await again.retireNextcloud({ store, now: () => n * DAY + 3_600_000 });
    assert.equal(JSON.parse(store.getItem("kachat-nextcloud-retire-tries-v1"))[KEY_A], n);
  }
  assert.equal(asked.length, 8);
  const { retireNextcloud } = await pageLoad();
  await retireNextcloud({ store, now: () => 5 * DAY });
  assert.equal(store.getItem(KEY_A), null, "forgotten on the fifth");
  assert.equal(store.getItem("kachat-nextcloud-retire-tries-v1"), null);
  assert.equal(store.getItem("kachat-nextcloud-retire-last-try-v1"), null);
});

await test("a server that isn't https is forgotten without its password ever sent; redirects are refused", async () => {
  fresh();
  store.setItem(KEY_A, login("http://plain.test"));
  answer = () => ({ status: 200 });
  const { retireNextcloud } = await pageLoad();
  await retireNextcloud({ store });
  assert.equal(asked.length, 0);
  assert.equal(store.getItem(KEY_A), null);
  const source = (await import("node:fs")).readFileSync(new URL("../ui/nextcloud-retirement.js", import.meta.url), "utf8");
  assert.equal((source.match(/redirect: "error"/g) || []).length, 2);
});

await test("a refusal (500) is a failed try too; another account's login goes on its own", async () => {
  fresh();
  store.setItem(KEY_A, login("https://a.test"));
  store.setItem(KEY_B, login("https://b.test"));
  answer = (url) => ({ status: url.startsWith("https://a.test") ? 500 : 200 });
  const { retireNextcloud } = await pageLoad();
  await retireNextcloud({ store });
  assert.ok(store.getItem(KEY_A));
  assert.equal(store.getItem(KEY_B), null);
});

await test("a record with nothing to revoke is forgotten without a request", async () => {
  fresh();
  store.setItem(KEY_A, JSON.stringify({ server: "https://a.test", username: "me" }));
  const { retireNextcloud } = await pageLoad();
  await retireNextcloud({ store });
  assert.equal(asked.length, 0);
  assert.equal(store.getItem(KEY_A), null);
});

console.log(`nextcloud-retirement: ${passed} passed`);
