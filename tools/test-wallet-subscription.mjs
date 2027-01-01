// The live "coins changed" watch (engine/index.js): it asks the node for the addresses and keeps no wallet of its own,
// so a chat with a very large wallet can't break it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { KaspaEngine } = await import("../engine/index.js");

let passed = 0;
async function test(name, run) { await run(); passed += 1; console.log(`ok - ${name}`); }
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const ME = "kaspa:qme", BEN = "kaspa:qben", ANN = "kaspa:qann";

function fakeRpc(url = "wss://node.test") {
  const rpc = { url, listening: new Map(), watched: new Set(), calls: [],
    addEventListener(type, handler) { const all = rpc.listening.get(type) || new Set(); all.add(handler); rpc.listening.set(type, all); },
    removeEventListener(type, handler) { rpc.listening.get(type)?.delete(handler); },
    async subscribeUtxosChanged(list) { rpc.calls.push(["on", ...list]); for (const one of list) rpc.watched.add(one); },
    async unsubscribeUtxosChanged(list) { rpc.calls.push(["off", ...list]); for (const one of list) rpc.watched.delete(one); },
    say(type, event = {}) { for (const handler of [...(rpc.listening.get(type) || [])]) handler({ type, ...event }); },
    handlers() { return [...rpc.listening.values()].reduce((sum, all) => sum + all.size, 0); },
  };
  return rpc;
}
function setup(rpc = fakeRpc()) {
  const engine = new KaspaEngine({ log: () => {} });
  engine.address = ME;
  engine.requireWallet = () => {};
  engine.rpc = rpc;
  engine.connect = async () => engine.rpc;
  const heard = [];
  engine.onWalletActivity((event) => heard.push(event.type));
  return { engine, rpc, heard };
}

await test("the account and its chats are asked of the node; a change is heard", async () => {
  const { engine, rpc, heard } = setup();
  engine.setSubscriptionAddresses([BEN], { restart: false });
  await engine.startWalletSubscription();
  assert.deepEqual([...rpc.watched], [ME, BEN]);
  assert.equal(engine.subscriptionSnapshot().active, true);
  heard.length = 0;
  rpc.say("utxos-changed", { data: { added: [{ amount: 56_560_801_093_320_781n }] } });
  assert.deepEqual(heard, ["utxos-changed"]);
  await engine.startWalletSubscription();
  assert.equal(rpc.calls.length, 1, "already on: not asked again");
});

await test("a new chat is added in place; a removed one goes the full way", async () => {
  const { engine, rpc } = setup();
  await engine.startWalletSubscription();
  engine.setSubscriptionAddresses([BEN]);
  await tick(5);
  assert.deepEqual(rpc.calls, [["on", ME], ["on", BEN]], "no gap");
  engine.setSubscriptionAddresses([ANN]);
  await tick(5);
  assert.deepEqual([...rpc.watched], [ME, ANN]);
  assert.equal(rpc.handlers(), 3, "one set of handlers");
});

await test("the socket coming back asks again", async () => {
  const { engine, rpc, heard } = setup();
  engine.setSubscriptionAddresses([BEN], { restart: false });
  await engine.startWalletSubscription();
  rpc.watched.clear(); heard.length = 0;
  rpc.say("disconnect");
  assert.equal(engine.subscriptionSnapshot().status, "error");
  rpc.say("connect");
  await tick(5);
  assert.deepEqual([...rpc.watched], [ME, BEN]);
  assert.deepEqual(heard, ["resubscribed"]);
  assert.equal(engine.subscriptionSnapshot().active, true);
});

await test("another node: subscribed there, the old one is neither heard nor waited for", async () => {
  const { engine, rpc, heard } = setup();
  rpc.unsubscribeUtxosChanged = () => new Promise(() => {});
  await engine.startWalletSubscription();
  const next = fakeRpc("wss://next.test");
  engine.rpc = next;
  await engine.rebuildWalletSubscription();
  assert.deepEqual([...next.watched], [ME]);
  heard.length = 0;
  rpc.say("utxos-changed"); rpc.say("disconnect");
  assert.deepEqual(heard, []);
  assert.equal(rpc.handlers(), 0);
  assert.equal(engine.subscriptionSnapshot().active, true);
});

await test("a stop ends it, also while it starts or widens", async () => {
  const { engine, rpc, heard } = setup();
  await engine.startWalletSubscription();
  await engine.stopWalletSubscription();
  assert.deepEqual([rpc.watched.size, rpc.handlers(), engine.subscriptionSnapshot().status], [0, 0, "idle"]);

  const plain = rpc.subscribeUtxosChanged;
  let go;
  rpc.subscribeUtxosChanged = async (list) => { await new Promise((resolve) => { go = resolve; }); return plain(list); };
  const starting = engine.startWalletSubscription({ force: true });
  await tick(5);
  await engine.stopWalletSubscription();
  go(); await starting;
  assert.deepEqual([rpc.watched.size, rpc.handlers(), engine.subscriptionSnapshot().active], [0, 0, false]);

  rpc.subscribeUtxosChanged = plain;
  await engine.startWalletSubscription({ force: true });
  rpc.subscribeUtxosChanged = async (list) => { await new Promise((resolve) => { go = resolve; }); return plain(list); };
  engine.setSubscriptionAddresses([BEN]);
  await tick(5);
  await engine.stopWalletSubscription();
  go(); await tick(5);
  heard.length = 0; rpc.say("utxos-changed");
  assert.deepEqual([rpc.watched.size, rpc.handlers(), heard.length], [0, 0, 0]);
});

await test("a node that refuses says so and leaves nothing behind", async () => {
  const { engine, rpc } = setup();
  rpc.subscribeUtxosChanged = async () => { throw new Error("no utxo index"); };
  await assert.rejects(engine.startWalletSubscription(), /no utxo index/);
  assert.equal(engine.subscriptionSnapshot().status, "error");
  assert.equal(rpc.handlers(), 0);
});

await test("the library's own wallet tracking stays out", () => {
  assert.doesNotMatch(readFileSync(new URL("../engine/index.js", import.meta.url), "utf8"), /new this\.kaspa\.Utxo/);
});
await test("a wallet that moves all the time doesn't put the refresh off for good", () => {
  const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
  const from = app.indexOf("engine.onWalletActivity?.((event)");
  const body = app.slice(from, app.indexOf("\n});", from));
  assert.match(body, /if \(walletActivityRefreshTimer\) return;/);
  assert.match(body, /walletActivityRefreshTimer = null;/);
  assert.doesNotMatch(body, /clearTimeout/);
});
console.log(`wallet subscription: ${passed} passed`);
