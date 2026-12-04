// The long sums behind Kaspa Gifts and Covenants: thousands of keys, worked out off the page (covenant-worker.js), or in
// slices on it where there's no worker. Pure.
import { KaspaGiftLink, GIFT_SLOT_HOUR, GIFT_SLOTS_PER_HOUR } from "./kaspa-gift.js";
import { waitingChain } from "./waiting-period.js";

/** Every address one's own gift links could have, with the moment each ends on: `[[address, expiresAt], ...]`. */
function* giftAddresses({ root, sender, from, to }) {
  const rows = [];
  for (let at = from; at <= to; at += GIFT_SLOT_HOUR) {
    for (let slot = 0; slot < GIFT_SLOTS_PER_HOUR; slot += 1) rows.push([KaspaGiftLink.own(root, sender, at + slot).gift.address, at + slot]);
    yield;
  }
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
