// node tools/test-ios-712ac6ae.mjs - K 712ac6ae on Desktop: a poll vote shows on every copy of the poll and stays when it may have
// gone out; a reaction that may have gone out has no Retry; a group edit's mentions stay mentions; an unchanged translation
// says Translation unavailable.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sameWords } from "../ui/kaposts-translate-verdicts.js";
import { encodeGroupMentionText } from "../ui/username-mentions.js";

let passed = 0;
const test = async (name, run) => { await run(); passed += 1; };
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), posts = read("ui/kaposts.js");
const fn = (source, name) => { const at = source.search(new RegExp(`(async )?function ${name}\\(`)); assert.ok(at >= 0, name); return source.slice(at, source.indexOf("\n}", at) + 2); };

const vote = async (outcome, { votedAlready = false } = {}) => {
  const poll = (myVote = null) => ({ options: ["a", "b"], counts: [1, myVote === 1 ? 3 : 2], total: myVote == null ? 3 : 4, myVote });
  const mine = { id: "local", remoteId: "tx", poll: poll() }, feeds = { id: "remote", remoteId: "tx", poll: poll(votedAlready ? 1 : null) }, other = { id: "x", remoteId: "ty", poll: poll() };
  const toasts = []; let sends = 0, held;
  const box = new Function("env", `with (env) { ${fn(posts, "mutatePost")}\n${fn(posts, "mutatePostsByRemoteId")}\n${fn(posts, "scheduleVote")}\nreturn scheduleVote; }`)({
    allPostLists: () => [mine, feeds, other], threadChains: new Map(), stashedFeeds: new Map(), openedPosts: new Map([["local", mine]]),
    pollVotesInFlight: new Set(), scheduleUndoable: (key, run) => { held = run; }, renderAll() {}, refreshPollNumbers() {},
    submitKaPollVote: async () => { sends += 1; if (outcome !== "sent") throw Object.assign(new Error("x"), { code: outcome }); return "txid"; },
    kapostOutcomeUnknown: (error) => error.code === "unknown", showFailureToast: (text) => toasts.push(text), showActionToast: (text) => toasts.push(text),
    deps: { engine: {} }, Date, Boolean, Math, Set,
  });
  box(mine, 1);
  await Promise.all([held(), held()]);
  return { mine: mine.poll, feeds: feeds.poll, other: other.poll, toasts, sends };
};

await test("a vote shows on your own copy and the network's, once each, and goes out once", async () => {
  const r = await vote("sent");
  for (const poll of [r.mine, r.feeds]) assert.deepEqual([poll.myVote, poll.counts, poll.total], [1, [1, 3], 4]);
  assert.equal(r.other.myVote, null); assert.equal(r.sends, 1);
  assert.deepEqual(r.toasts, ["Vote posted to the network"]);
  assert.deepEqual((await vote("sent", { votedAlready: true })).feeds.counts, [1, 3], "one that came with the vote isn't counted twice");
});

await test("a vote that may have gone out shows; one that didn't says so", async () => {
  const maybe = await vote("unknown");
  assert.equal(maybe.mine.myVote, 1); assert.deepEqual(maybe.toasts, []);
  const failed = await vote("failed");
  assert.equal(failed.mine.myVote, null); assert.deepEqual(failed.toasts, ["Couldn't post your vote"]);
});

await test("a reaction that may have gone out loses its mark and has no Retry, in private chats and groups", () => {
  const status = new Map([["k", { status: "pending" }]]); let drawn = 0;
  const may = new Function("SEND_OUTCOME_UNKNOWN", "reactionSendStatus", "appendEngineLog", `${fn(app, "reactionMayHaveGone")}\nreturn reactionMayHaveGone;`)("U", status, () => {});
  assert.equal(may({ code: "other" }, "k", () => { drawn += 1; }), false); assert.equal(status.size, 1);
  assert.equal(may({ code: "U" }, "k", () => { drawn += 1; }), true); assert.equal(status.size, 0); assert.equal(drawn, 1);
  for (const name of ["sendReaction", "sendGroupReaction"]) assert.match(fn(app, name), /catch \(error\) \{\n\s+if \(reactionMayHaveGone\(error, statusKey, rerender\)\) return;/);
});

await test("a removal that failed comes back in red, and Retry removes it again; one that may have gone out stays gone", async () => {
  const status = new Map(), entry = { id: "c", reactionsByTxId: { tx: [{ reactorAddress: "me", emoji: "👍" }] }, lastReactionEvent: { timestamp: 9 } };
  let code = "other";
  const env = { engine: { address: "me", createEncryptedMessageEnvelope: async () => ({}), sendMessageOnchain: async () => { if (code) throw Object.assign(new Error("x"), { code }); } }, SEND_OUTCOME_UNKNOWN: "U", reactionSendStatus: status, appendEngineLog() {}, contactForConversation: () => ({}), persistState() {}, renderMessages() {}, renderChats() {}, activeConversationId: "c", nowId: () => "n", onchainAmountKas: () => "0", showCopyToast() {}, userFacingError: String, window: { setTimeout() {} }, ownReactionList: (all, tx) => all[tx], waitForQuantumSafeHistory: async () => {}, state: { conversations: [] } };
  const send = new Function("env", `with (env) { ${["setReactionSendStatus", "forgetReactionStatus", "reactionMayHaveGone", "reactionEntry", "settleReactionEntry", "applyLocalReaction", "removeLocalReaction", "sendReaction"].map((name) => fn(app, name)).join("\n")}\nreturn sendReaction; }`)(env);
  await send(entry, { txid: "tx" }, "👍");
  assert.equal(entry.reactionsByTxId.tx.length, 1); assert.equal(status.get("dm|tx|👍").status, "failed"); assert.deepEqual(entry.lastReactionEvent, { timestamp: 9 });
  code = ""; await status.get("dm|tx|👍").retry();
  assert.equal(entry.reactionsByTxId.tx.length, 0); assert.equal(status.size, 0);
  entry.reactionsByTxId.tx = [{ reactorAddress: "me", emoji: "👍" }]; code = "U"; await send(entry, { txid: "tx" }, "👍");
  assert.equal(entry.reactionsByTxId.tx.length, 0); assert.equal(status.size, 0);
});

await test("an edit's mentions are usernames or addresses, never your own name for someone, and go out as they were", () => {
  const a = (c) => `kaspa:${c.repeat(61)}`, ann = a("q"), ben = a("p"), me = a("z");
  const names = { [ann]: "ann", [me]: "myself" };
  const re = app.match(/const CHAT_MENTION_TOKEN_RE = (.*);/)[1];
  const decode = new Function("engine", "mentionUsernameOf", `const CHAT_MENTION_TOKEN_RE = ${re};\n${fn(app, "decodeGroupMentionsForEditing")}\nreturn decodeGroupMentionsForEditing;`)({ address: me }, (address) => names[address] || "");
  const text = `hi @${ann} and @${ben}, from @${me}`;
  assert.equal(decode(text), `hi @ann and @${ben}, from @${me}`);
  assert.equal(encodeGroupMentionText(decode(text), [{ address: ann, name: "ann" }]), text);
});

await test("the same words back are no translation", () => {
  assert.ok(sameWords("E primum ceptu soli cadet 🎉", "e primum  ceptu soli cadet"));
  assert.ok(!sameWords("Hello", "Hola")); assert.ok(!sameWords("Привет", "Hi")); assert.ok(sameWords("Привет!", "привет"));
  for (const [name, text] of [["translateText", "text"], ["translatePost", "post.text"]]) {
    const at = posts.indexOf(`sameWords(entry.text, ${text})`);
    assert.ok(at > 0, name); assert.match(posts.slice(at, at + 200), /status: "unavailable", reason: "Translation unavailable"/);
  }
});

console.log(`iOS 712ac6ae: ${passed}/${passed} passed`);
