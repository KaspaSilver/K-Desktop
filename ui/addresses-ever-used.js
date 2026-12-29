// Which addresses were ever used, asking the Kaspa REST API only about ones it hasn't answered for (K 9eb1c52b
// AddressActivityService.everUsed). It counts every address against an allowance the whole internet connection shares: 3,000
// points that fill back up at about 2 a second. Each look through an account's addresses took over a thousand of them, after
// which nothing could be read for minutes and gifts stayed on "Checking…" (owner, 2026-12-28).
//
// A used address stays used; "never used" is good for a day, and what landed there since is for a node to say.

const UNUSED_GOOD_FOR_S = 86_400;
/** By the address's last 16 characters: its checksum covers the network. */
const keyOf = (address) => String(address).toLowerCase().slice(-16);

/**
 * `ask(addresses)` -> Map (the used ones are its keys) or null when it couldn't be asked (ui/spending-discovery.js
 * fetchAddressActivity); `store: { get(owner), set(owner, text) }` is kept per account and goes with it; `batchSize()`: how
 * many one question holds.
 */
export function createAddressActivityMemory({ ask, store, batchSize = () => 100, now = () => Date.now(), oneAtATime = () => false }) {
  // Mainnet's server refuses an address too many at once: two scans side by side (Wallet's and the other wallets') each lost
  // part of their answer. One part after another, whoever asks (K 38e3570e, audit 2026-12-28 M9). Testnet's is only slow.
  let lastInLine = Promise.resolve();
  const askInTurn = (part) => {
    if (!oneAtATime()) return ask(part);
    const task = lastInLine.then(() => ask(part));
    lastInLine = task.then(() => {}, () => {});
    return task;
  };
  const remembered = new Map(); // key -> 0 for used, else when it was said to be unused (seconds)
  const loaded = new Set();
  const readSaved = (owner) => {
    try {
      const saved = JSON.parse(store.get(owner) || "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved).filter(([, said]) => Number.isFinite(said) && said >= 0)) : {};
    } catch { return {}; }
  };
  /** Used wins, then the later answer. */
  const merged = (one, other) => (one == null ? other : other == null ? one : one === 0 || other === 0 ? 0 : Math.max(one, other));

  /**
   * `{ used: Set of addresses, isFromMemory }`, or null when it couldn't be asked. `isFromMemory`: some "never used" were
   * remembered from an earlier look, so ask a node what they hold.
   */
  return async function everUsed(addresses, owner = null) {
    const list = [...new Set(addresses || [])];
    if (owner && !loaded.has(owner)) {
      loaded.add(owner);
      for (const [key, said] of Object.entries(readSaved(owner))) remembered.set(key, merged(remembered.get(key), said));
    }
    const at = Math.floor(now() / 1000);
    const answer = (address) => {
      const said = remembered.get(keyOf(address));
      if (said == null) return null;
      if (said === 0) return true;
      return said <= at && at - said < UNUSED_GOOD_FOR_S ? false : null;
    };
    const isFromMemory = list.some((address) => answer(address) === false);
    const unasked = list.filter((address) => answer(address) == null);
    let isComplete = true;
    // a part at a time, each kept: a refusal halfway doesn't have the first part asked, and counted, again
    const size = Math.max(1, batchSize());
    for (let start = 0; start < unasked.length; start += size) {
      const part = unasked.slice(start, start + size);
      let said = null;
      try { said = await askInTurn(part); } catch { said = null; }
      if (!said) { isComplete = false; break; }
      const used = new Set([...said.keys()].map(keyOf));
      for (const address of part) remembered.set(keyOf(address), used.has(keyOf(address)) ? 0 : at);
    }
    if (owner) {
      const saved = readSaved(owner);
      let isChanged = false;
      for (const address of list) {
        const key = keyOf(address), said = remembered.get(key);
        if (said == null || saved[key] === said) continue;
        saved[key] = said;
        isChanged = true;
      }
      if (isChanged) { try { store.set(owner, JSON.stringify(saved)); } catch { /* asked again next time */ } }
    }
    if (!isComplete) return null;
    return { used: new Set(list.filter((address) => answer(address) === true)), isFromMemory };
  };
}
