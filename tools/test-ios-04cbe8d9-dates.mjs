// K 04cbe8d9: a date from another year shows its year ("Dec 31, 2025"), this year's doesn't ("Dec 31"),
// in the Chats/Groups/Rooms rows and on a room message's time line. And a room row never takes a 0 time.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const rooms = readFileSync(new URL("../ui/broadcasts.js", import.meta.url), "utf8");
const engine = readFileSync(new URL("../engine/broadcasts.js", import.meta.url), "utf8");

function grab(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is in the source`);
  let depth = 0, i = src.indexOf("{", start);
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}

const cache = new Map();
const dateFormatter = (key, opts) => cache.get(key) || cache.set(key, new Intl.DateTimeFormat("en-US", opts)).get(key);
const formatTime = (ts) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(ts));
const formatChatListDate = new Function("dateFormatter", "formatTime",
  `${grab(app, "chatDayLabel")}\n${grab(app, "formatChatListDate")}\nreturn formatChatListDate;`)(dateFormatter, formatTime);
const timeLine = new Function(`${grab(rooms, "messageTimeLineText")}\nreturn messageTimeLineText;`)();

const now = new Date();
const y = now.getFullYear();
const lastYear = new Date(y - 1, 10, 15, 15, 0).getTime(); // never yesterday, on January 1 either
// a day this year that is neither today nor yesterday
const thisYear = new Date(y, 0, 2, 9, 0);
const thisYearIsOld = (now - thisYear) > 2 * 86_400_000;

assert.equal(formatChatListDate(lastYear), `Nov 15, ${y - 1}`, "Chats row: last year's date carries its year");
assert.ok(timeLine(lastYear).startsWith(`Nov 15, ${y - 1}, `), `room time line: ${timeLine(lastYear)}`);
assert.equal(formatChatListDate(new Date(2020, 5, 4, 8).getTime()), "Jun 4, 2020");
assert.equal(formatChatListDate(0), "", "a 0 time shows nothing, never Dec 31, 1969");
if (thisYearIsOld) {
  assert.equal(formatChatListDate(thisYear.getTime()), "Jan 2", "this year's date: no year");
  assert.ok(/^Jan 2, \d/.test(timeLine(thisYear.getTime())) && !timeLine(thisYear.getTime()).includes(String(y)), timeLine(thisYear.getTime()));
}
assert.equal(formatChatListDate(Date.now()), formatTime(Date.now()), "today: a clock time");
const yesterday = new Date(y, now.getMonth(), now.getDate() - 1, 12).getTime();
assert.equal(formatChatListDate(yesterday), "Yesterday");
assert.ok(timeLine(yesterday).startsWith("Yesterday, "));

// Rooms: a live block row takes the block's time when its transaction has none; an indexer row with
// no time is never kept (the 1969 rows on the phone).
assert.match(engine, /blockTime: toNumber\(verbose\?\.blockTime \|\| verbose\?\.block_time\) \|\| headerTime/);
assert.match(engine, /if \(!\(blockTime > 0\) \|\| blockTime > now \+ 24 \* 3600 \* 1000\) continue;/);

console.log("ok - K 04cbe8d9 dates");
