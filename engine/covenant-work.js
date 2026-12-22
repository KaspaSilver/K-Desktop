// The long sums behind Kaspa Gifts and Covenants: thousands of keys, worked out off the page (covenant-worker.js), or in
// slices on it where there's no worker. Pure.
import { KaspaGiftLink, GIFT_SLOT_QUARTER, GIFT_SLOT_MINUTE, GIFT_MINUTES_BACK, GIFT_MINUTES_AHEAD, giftSlotCount, giftMoment } from "./kaspa-gift.js";
import { waitingChain } from "./waiting-period.js";

/** Every address one's own gift links could have, with the moment each ends on: `[[address, expiresAt], ...]`. Every
 *  quarter from `from` to `to`, then every other minute from 30 days before `now` (or `minutesFrom`, when earlier: K audit
 *  2026-12-21 L-Gifts) to 2 days after it (K ecf192bc). */
function* giftAddresses({ root, sender, from, to, now = Date.now(), minutesFrom = undefined, testnet = undefined }) {
  // the network comes with the work: a worker has no stored choice of network (K f5def5c8 M1, testnet's own secrets)
  const options = testnet == null ? {} : { testnet: Boolean(testnet) };
  const rows = [];
  function* look(start, end, step, skipping) {
    for (let at = start; at <= end; at += step) {
      if (skipping && at % skipping === 0) continue;
      for (let slot = 0; slot < giftSlotCount(at); slot += 1) rows.push([KaspaGiftLink.own(root, sender, at + slot, options).gift.address, at + slot]);
      yield;
    }
  }
  yield* look(from, to, GIFT_SLOT_QUARTER);
  const minuteStart = Number.isFinite(minutesFrom) ? Math.min(now - GIFT_MINUTES_BACK, minutesFrom) : now - GIFT_MINUTES_BACK;
  yield* look(Math.max(from, giftMoment(minuteStart, GIFT_SLOT_MINUTE)), Math.min(to, giftMoment(now + GIFT_MINUTES_AHEAD, GIFT_SLOT_MINUTE)), GIFT_SLOT_MINUTE, GIFT_SLOT_QUARTER);
  return rows;
}
const WORK = { giftAddresses, waitingChain };

/** The whole of it at once (in the worker). */
export function covenantWork(kind, input) {
  const work = WORK[kind](input);
  for (;;) { const step = work.next(); if (step.done) return step.value; }
}
async function inSlices(kind, input) {
  const work = WORK[kind](input);
  for (;;) {
    const until = performance.now() + 8;
    do { const step = work.next(); if (step.done) return step.value; } while (performance.now() < until);
    await new Promise((resolve) => setTimeout(resolve, 12));
  }
}
/** One worker for one sum: what it was told (keys made from the words) goes with it. */
export function runCovenantWork(kind, input) {
  if (typeof Worker === "undefined") return inSlices(kind, input);
  return new Promise((resolve) => {
    let worker = null;
    const end = (value) => { try { worker?.terminate(); } catch { /* gone */ } resolve(value); };
    try {
      worker = new Worker(new URL("./covenant-worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => end(data?.error ? inSlices(kind, input) : data.value);
      worker.onerror = (event) => { event?.preventDefault?.(); end(inSlices(kind, input)); };
      worker.postMessage({ kind, input });
    } catch { end(inSlices(kind, input)); }
  });
}
