// K 3404f8b7 (2026-12-29): Network Activity on the Explorer's home, and the December 29 audit's findings Desktop shares.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import * as X from "../engine/explorer.js";
import { receivedSoundKind, soundKindOfDataUrl, shownSeconds, opusSeconds } from "../engine/received-audio.js";
import { buildWebM, makeOpusHead } from "../engine/webm-opus.js";
import { decodeEntities } from "../engine/link-preview-policy.js";
import { hasEverHeldKusdt, kusdtStorageKeys } from "../engine/kusdt-store.js";
import { validPaymentNotice } from "../engine/payment-notice.js";
import { MAX_SUPPLY_SOMPI } from "../engine/amounts.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const HOUR = 3_600_000, NOW = Date.UTC(2026, 11, 3, 10, 20);
const newest = Date.UTC(2026, 11, 3, 9);
const hours = (count, value = (i) => i) => Array.from({ length: count }, (_, i) => ({ timestamp: newest - (count - 1 - i) * HOUR, regular: value(i), coinbase: 9 }));

test("two weeks of hours, across a month's end", () => {
  assert.deepEqual(X.networkMonths(NOW), ["2026-11", "2026-12"]);
  assert.deepEqual(X.networkMonths(Date.UTC(2026, 11, 29)), ["2026-12"]);
  const all = hours(400);
  const split = [all.slice(0, 300), all.slice(300)];
  const counts = X.hourlyTransactions(split, NOW);
  assert.equal(counts.length, 336);
  assert.equal(counts.at(-1), 399);
  // an hour missing, too old, or no answer: nothing, never a quiet hour
  assert.equal(X.hourlyTransactions([all.filter((_, i) => i !== 350)], NOW), null);
  assert.equal(X.hourlyTransactions(split, NOW + 6 * HOUR), null);
  assert.equal(X.hourlyTransactions([{ detail: "no" }], NOW), null);
  assert.equal(X.hourlyTransactions([], NOW), null);
});

test("a window against the one before it", () => {
  const counts = X.hourlyTransactions([hours(400, (i) => (i >= 376 ? 20 : 10))], NOW);
  const day = X.networkWindow("day", counts, { length: 24, bars: 24, source: "kaspaStream" });
  assert.equal(day.total, 480);
  assert.equal(day.change, 100);
  assert.equal(day.bars.length, 24);
  const week = X.networkWindow("week", counts, { length: 168, bars: 7, source: "kaspaStream" });
  assert.equal(week.bars.length, 7);
  assert.equal(week.bars.reduce((a, b) => a + b, 0), week.total);
  assert.equal(X.networkWindow("day", counts.slice(0, 10), { length: 24, bars: 24 }), null);
  assert.equal(X.networkWindow("day", counts.slice(0, 24), { length: 24, bars: 24 }).change, null);
});

test("Kaspalytics' full days, block rewards left out", () => {
  const answer = (last, days = 20) => ({
    labels: Array.from({ length: days }, (_, i) => new Date(last - (days - 1 - i) * 24 * HOUR).toISOString()),
    datasets: [{ label: "Coinbase", data: Array(days).fill(7) }, { label: "Standard", data: Array.from({ length: days }, (_, i) => i) }],
  });
  const yesterday = Date.UTC(2026, 11, 2);
  assert.deepEqual(X.kaspalyticsDays(answer(yesterday), NOW), Array.from({ length: 14 }, (_, i) => i + 6));
  // today isn't over: left out
  assert.equal(X.kaspalyticsDays(answer(Date.UTC(2026, 11, 3)), NOW).at(-1), 18);
  assert.equal(X.kaspalyticsDays(answer(yesterday - 3 * 24 * HOUR), NOW), null);
  assert.equal(X.kaspalyticsDays(answer(yesterday, 10), NOW), null);
  assert.equal(X.kaspalyticsDays(null, NOW), null);
  assert.equal(X.transactionsEver({ regular: 2199544653, coinbase: 5 }), 2199544653);
  assert.equal(X.transactionsEver({ regular: "lots" }), null);
});

test("the card sits under K Activity and says whose numbers they are", () => {
  const ui = read("ui/explorer.js");
  assert.ok(ui.indexOf("data-kx-kactivity></div>") < ui.indexOf("data-kx-nactivity></div>"));
  for (const text of ["Network Activity", "unique transactions", "Block rewards left out. Data: kaspa.stream", "Full days, block rewards left out. Data: Kaspalytics"]) assert.ok(ui.includes(text), text);
  assert.match(read("ui/wide-layout.css"), /\.kx-main > \.kx-activity \{ grid-column: 1;/);
});

const bytes = (...parts) => {
  const out = [];
  for (const p of parts) out.push(...(typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p));
  return Uint8Array.from([...out, ...Array(Math.max(0, 64 - out.length)).fill(0)]);
};
const le = (n, size) => Array.from({ length: size }, (_, i) => Math.floor(n / 256 ** i) % 256);
const wav = ({ kind = 1, channels = 1, rate = 48_000, bits = 16, block = channels * bits / 8 } = {}) =>
  bytes("RIFF", le(56, 4), "WAVE", "fmt ", le(16, 4), le(kind, 2), le(channels, 2), le(rate, 4), le(rate * block, 4), le(block, 2), le(bits, 2));

test("a received sound plays by its bytes, never by the type it names", () => {
  assert.equal(receivedSoundKind(bytes([0x1a, 0x45, 0xdf, 0xa3])), "webm");
  assert.equal(receivedSoundKind(bytes("OggS")), "ogg");
  assert.equal(receivedSoundKind(bytes([0, 0, 0, 24], "ftypM4A ")), "mp4");
  assert.equal(receivedSoundKind(bytes("ID3", [4])), "mp3");
  assert.equal(receivedSoundKind(bytes([0xff, 0xf1])), "mp3");
  assert.equal(receivedSoundKind(wav()), "wav");
  for (const bad of [{ channels: 0 }, { channels: 9 }, { rate: 1 }, { rate: 4_000_000_000 }, { bits: 12 }, { block: 7 }, { kind: 85 }]) assert.equal(receivedSoundKind(wav(bad)), null, JSON.stringify(bad));
  const flac = (rate, channels) => bytes("fLaC", [0, 0, 0, 34], Array(10).fill(0), [rate >> 12, (rate >> 4) & 255, ((rate & 15) << 4) | ((channels - 1) << 1)]);
  assert.equal(receivedSoundKind(flac(44_100, 2)), "flac");
  assert.equal(receivedSoundKind(flac(0, 2)), null);
  assert.equal(receivedSoundKind(flac(44_100, 8)), null);
  for (const other of [bytes("caff"), bytes(".snd"), bytes("FORM"), bytes("caffftyp"), bytes("#!AMR")]) assert.equal(receivedSoundKind(other), null);
  assert.equal(receivedSoundKind(new Uint8Array(10)), null);
  const url = (b) => `data:audio/webm;codecs=opus;base64,${Buffer.from(b).toString("base64")}`;
  assert.equal(soundKindOfDataUrl(url(wav())), "wav");
  assert.equal(soundKindOfDataUrl(url(bytes("caff"))), null);
  assert.equal(soundKindOfDataUrl("data:audio/webm,hello"), null);
  assert.equal(soundKindOfDataUrl("https://example.com/a.webm"), null);
});

test("a recording's length is counted, not believed", () => {
  // 60 ms packets (config 11, one frame): 100 of them are 6 s, whatever the file says
  const packets = Array.from({ length: 100 }, () => Uint8Array.from([0x58, 1, 2, 3]));
  const webm = buildWebM({ packets, opusHead: makeOpusHead(), durationSeconds: 90_000 });
  assert.equal(opusSeconds(webm), 6);
  const page = (...some) => [...bytes("OggS").slice(0, 26), some.length, ...some.map((p) => p.length), ...some.flatMap((p) => [...p])];
  const text = (s) => [...s].map((c) => c.charCodeAt(0));
  const ogg = Uint8Array.from([...page(text("OpusHead")), ...page(text("OpusTags")), ...page(...packets)]);
  assert.equal(opusSeconds(ogg), 6);
  assert.equal(opusSeconds(ogg.slice(0, -3)), null);
  assert.equal(opusSeconds(new Uint8Array(64)), null);
  assert.equal(shownSeconds(12.5), 12.5);
  for (const bad of [0, -1, NaN, Infinity, 86_400, 1e300, "x"]) assert.equal(shownSeconds(bad), null);
});

test("a payment notice never says more Kaspa than there is", () => {
  const address = "x";
  const notice = (amountSompi) => ({ txId: "ab".repeat(32), amountSompi, address });
  // refused before its address is even looked at
  assert.equal(validPaymentNotice(notice(MAX_SUPPLY_SOMPI + 1n), address), null);
  assert.match(read("engine/payment-notice.js"), /amountSompi > MAX_SUPPLY_SOMPI\) return null/);
  assert.match(read("ui/app.js"), /if \(!valid\) \{\s+dropImpossiblePayments\(conversationEntry\);/);
});

test("card titles read every HTML code, once", () => {
  assert.equal(decodeEntities("Don&#8217;t &amp; &ldquo;won&rsquo;t&rdquo; &#x1F600;"), "Don\u2019t & \u201cwon\u2019t\u201d \u{1F600}");
  assert.equal(decodeEntities("&amp;lt;"), "&lt;");
});

test("kUSDT an account has had here", () => {
  const map = new Map(), storage = { getItem: (k) => map.get(k) ?? null }, keys = kusdtStorageKeys("kaspa:a");
  assert.equal(hasEverHeldKusdt(storage, "kaspa:a"), false);
  map.set(keys.seen, "{}");
  assert.equal(hasEverHeldKusdt(storage, "kaspa:a"), false);
  map.set(keys.activity, JSON.stringify([{ id: 1 }]));
  assert.equal(hasEverHeldKusdt(storage, "kaspa:a"), true);
  assert.equal(hasEverHeldKusdt(storage, "kaspa:b"), false);
});

test("the smaller ones", () => {
  const app = read("ui/app.js"), names = read("ui/kachat-names-live.js"), market = read("ui/kachat-market.js");
  assert.ok(app.includes("Couldn't prepare the next address. Try again."));
  assert.ok(read("ui/grouped-amount.js").includes("[data-portfolio-editor-fee]"));
  assert.ok(read("ui/kaposts.js").includes('panel.mode === "followers" && panel.address === deps.engine.address ? "Follow Back"'));
  assert.ok(names.includes("if (liveHubConnecting()) return testnetBadge();"));
  assert.ok(market.includes("liveNotReadyText()"));
});
