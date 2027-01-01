// Kaspa another wallet left on these words' other addresses (K 79dc29e8 OtherWalletFinder, OtherWalletPresenter,
// OtherWalletViews.swift; engine/other-wallet.js looks for it): the line on the import screen, the card in Manage Addresses,
// the question after an import and on every refresh of Wallet while there's any, and the move's Review. It's only ever moved
// by hand. The app hands in what it knows; only the HTML pieces know of a page, so node tests drive the rest.
import { OTHER_WALLET_CHAINS, isChangeChain, isEcdsaChain, movablePlaces, ecdsaPlaces, sumPlaces } from "../engine/other-wallet.js";
import { vaultAmount } from "./timed-vaults.js";
import { SEND_OUTCOME_UNKNOWN } from "../engine/transactions.js";

const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const TRAY = svg('<path d="M4 13.5h4.5l1 2h5l1-2H20V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18zM12 3.5V11M8.5 7.8 12 11.3l3.5-3.5"/>');
const WARN = svg('<path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/>');
const XMARK = svg('<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>');

// MARK: - Words

export const OTHER_WALLET_TITLE = "Kaspa on Other Addresses";
const onAddresses = (places) => `${vaultAmount(sumPlaces(places))} on ${places.length === 1 ? "1 other address" : `${places.length} other addresses`}, likely from the wallet you used before.`;
export const otherWalletFoundText = (funds) => `Your words also hold ${onAddresses(movablePlaces(funds))}`;
export const otherWalletImportText = (funds) => `These words also hold ${onAddresses(movablePlaces(funds))} You can move it to this account after you import.`;
export const otherWalletEcdsaText = (funds) => `These words also hold ${vaultAmount(sumPlaces(ecdsaPlaces(funds)))} on ECDSA addresses, a kind K can't use. To bring it here, send it from the wallet you used before to an address in K.`;
export const OTHER_WALLET_FAILURES = Object.freeze({
  signedOut: "The account changed, so nothing was sent.",
  nothingToMove: "There's no Kaspa left to move on those addresses.",
  noAddress: "Couldn't get a fresh address. Try again in a moment.",
  changed: "The Kaspa on those addresses changed. Nothing was sent. Try again to see what's there now.",
  offline: "Couldn't reach the network. Try again in a moment.",
});

/** Whether there's anything to say about. */
export const hasOtherWalletFunds = (funds) => Boolean(funds && (movablePlaces(funds).length || ecdsaPlaces(funds).length));

/** Under what an import opens: what else these words hold, and an ECDSA wallet's Kaspa, which K can't move. */
export function otherWalletImportNoteHtml(funds) {
  if (!hasOtherWalletFunds(funds)) return "";
  const line = (text, icon, tone) => `<p class="other-wallet-line ${tone}">${icon}<span>${esc(text)}</span></p>`;
  return `${movablePlaces(funds).length ? line(otherWalletImportText(funds), TRAY, "accent") : ""}${ecdsaPlaces(funds).length ? line(otherWalletEcdsaText(funds), WARN, "warn") : ""}`;
}
/** Manage Addresses, under Total Balance, while there's Kaspa to bring in. */
export function otherWalletCardHtml(funds) {
  if (!hasOtherWalletFunds(funds)) return "";
  return `<h3>${OTHER_WALLET_TITLE}</h3>${movablePlaces(funds).length ? `<p>${esc(otherWalletFoundText(funds))}</p><button type="button" class="other-wallet-move" data-other-wallet-move>Move to This Account</button>` : ""}${ecdsaPlaces(funds).length ? `<p>${esc(otherWalletEcdsaText(funds))}</p>` : ""}`;
}

// MARK: - What was found, and the question

const readFunds = (text) => {
  try {
    const places = JSON.parse(text).places
      .map((place) => ({ chain: String(place.chain), index: Number(place.index), address: String(place.address), sompi: BigInt(place.sompi) }))
      .filter((place) => OTHER_WALLET_CHAINS.includes(place.chain) && Number.isInteger(place.index) && place.sompi > 0n);
    return places.length ? { places } : null;
  } catch { return null; }
};
const textOf = (funds) => JSON.stringify({ places: funds.places.map((place) => ({ ...place, sompi: String(place.sompi) })) });

/**
 * What was found for the account signed in, kept on the device so Manage Addresses shows it until it's moved, and the asking.
 * deps: `account()` ("" with none open, or locked), `find(owner)` (engine findOtherWalletFunds: null when it couldn't be
 * checked), `store: { get(name, owner), set(name, owner, text), remove(name, owner) }` (goes with the account), `isHeld()`
 * (something else comes first), `screenIsFree()`, `ask(question)` (the choice's id), `notice(title, note)`,
 * `move()` (opens the move's Review), `changed()`.
 */
export function createOtherWallet(deps, { lookMs = 1000, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let account = null, found = null, wanted = false, asking = false, running = null;
  /** The account on screen now: another one's findings and question go. */
  function sync() {
    const owner = deps.account() || null;
    if (owner !== account) { account = owner; wanted = false; found = owner ? readFunds(deps.store.get("found", owner) || "") : null; }
    return account;
  }
  function note(funds, owner) {
    if (sync() !== owner) return;
    let places = funds.places;
    if (funds.isPartial || funds.missedECDSA) {
      // only part of the answer: what an earlier look found stays (K 38e3570e, audit 2026-12-28 M9)
      const seen = new Set(places.map((place) => place.address));
      places = [...places, ...(found?.places || []).filter((place) => !seen.has(place.address) && (funds.isPartial || isEcdsaChain(place.chain)))];
    }
    found = places.length ? { places } : null;
    if (found) deps.store.set("found", owner, textOf(found)); else { deps.store.remove("found", owner); wanted = false; }
    deps.changed?.();
  }
  /** False when it couldn't be checked. `asks`: the question comes up for as long as there's anything there, on every refresh
   *  of Wallet, Not Now or not (owner, 2026-12-28). */
  async function look({ asks }) {
    const owner = sync();
    if (!owner) return false;
    if (running?.owner !== owner) {
      const task = Promise.resolve().then(() => deps.find(owner)).then((funds) => { if (!funds || sync() !== owner) return null; note(funds, owner); return funds; }, () => null);
      const mine = { owner, task };
      running = mine;
      task.finally(() => { if (running === mine) running = null; });
    }
    const went = await running.task;
    if (!went || sync() !== owner) return false;
    if (asks) {
      // part of an answer is still owed the rest
      if (!went.isPartial) deps.store.remove("owed", owner);
      if (hasOtherWalletFunds(found)) { wanted = true; void question(); }
    }
    return true;
  }
  /** Asks as soon as nothing is in the way. */
  async function question() {
    if (asking) return;
    asking = true;
    try {
      while (sync() && wanted) {
        if (!deps.isHeld() && deps.screenIsFree()) {
          const owner = account, funds = found;
          wanted = false;
          if (!movablePlaces(funds).length) { await deps.notice(OTHER_WALLET_TITLE, otherWalletEcdsaText(funds)); continue; }
          const answer = await deps.ask({
            title: OTHER_WALLET_TITLE, note: otherWalletFoundText(funds),
            choices: [{ id: "move", title: "Move to This Account", icon: TRAY }, { id: "later", title: "Not Now", hint: "It stays in Manage Addresses.", showsHint: true, icon: XMARK }],
          });
          if (answer === "move" && sync() === owner) deps.move();
          continue;
        }
        await wait(lookMs);
      }
    } finally { asking = false; }
  }
  return {
    found: () => { sync(); return found; },
    note, look,
    /** Looked through another day: the words came in as a chat-only account (K 5.7). */
    owe(owner) { deps.store.set("owed", owner, "1"); },
    /** Words were just imported: looked through now, or the next time K opens when this doesn't get through. */
    imported(owner) { deps.store.set("owed", owner, "1"); return look({ asks: true }); },
    resumeOwedLook() { const owner = sync(); return owner && deps.store.get("owed", owner) ? look({ asks: true }) : Promise.resolve(false); },
    /** Signed out: nothing waits to be asked. */
    reset() { account = null; found = null; wanted = false; },
  };
}

// MARK: - The move

const MOST_ROWS = 12;
/** The Review's From rows: each address with what leaves it, a long list's tail as one row. */
export function otherWalletParties(places, leaving) {
  const shown = places.length > MOST_ROWS ? places.slice(0, MOST_ROWS - 1) : places, rest = places.slice(shown.length);
  const rows = shown.map((place) => ({ name: `${isChangeChain(place.chain) ? "Change" : "Receive"} Address #${place.index}`, address: place.address, icon: "wallet", detail: vaultAmount(leaving.get(place.address) ?? 0n) }));
  if (rest.length) rows.push({ name: `${rest.length} more addresses`, address: null, icon: "more", detail: vaultAmount(rest.reduce((total, place) => total + (leaving.get(place.address) ?? 0n), 0n)) });
  return rows;
}

/**
 * Everything on those addresses to a fresh quantum-protected address of this account, as a vault plan with its Review
 * (ui/timed-vault-screens.js openPlanReview). Looked for again each time: the other wallet may have moved it since. Signed
 * here, so no key outlives this.
 * deps: `account()`, `find(owner)`, `note(funds, owner)`, `coins(addresses, { spendable })` (engine coinsOn), `feeRate()`,
 * `freshAddress()`, `usedFreshAddress(address)`, `build({ places, coins, to, feeRate })` -> engine buildOtherWalletMoves,
 * `submit(move)` -> txid, `markOwn(txId)`, `onSent()`.
 */
export async function planOtherWalletMove(deps) {
  const fail = (code) => Object.assign(new Error(OTHER_WALLET_FAILURES[code]), { code });
  const owner = deps.account();
  if (!owner) throw fail("signedOut");
  const sameOwner = () => { if (deps.account() !== owner) throw fail("signedOut"); };
  const found = await deps.find(owner);
  sameOwner();
  if (!found) throw fail("offline");
  deps.note(found, owner);
  const places = movablePlaces(found);
  if (!places.length) throw fail("nothingToMove");
  const addresses = places.map((place) => place.address);
  const [coins, feeRate] = await Promise.all([deps.coins(addresses, { spendable: true }), deps.feeRate()]);
  sameOwner();
  if (!coins.length) throw fail("nothingToMove");
  const home = await deps.freshAddress();
  sameOwner();
  if (!home) throw fail("noAddress");
  const moves = await deps.build({ places, coins, to: home, feeRate });
  sameOwner();
  if (!moves.length) throw fail("nothingToMove");

  const leaving = new Map(), outpoints = new Set();
  for (const move of moves) {
    for (const spend of move.spends) outpoints.add(String(spend).toLowerCase());
    for (const coin of move.coins) leaving.set(coin.address, (leaving.get(coin.address) ?? 0n) + BigInt(coin.entry.amount ?? coin.entry.entry?.amount ?? 0));
  }
  const moved = [...leaving.values()].reduce((total, sompi) => total + sompi, 0n), all = sumPlaces(places);
  const notes = [];
  if (leaving.size > 1) notes.push("Moving it ties these addresses to each other on chain, where anyone can see it.");
  if (all > moved) notes.push(`${vaultAmount(all - moved)} stays where it is: it costs more to move than it's worth, or can't be spent yet.`);
  return {
    headline: "You're moving", note: notes.join("\n\n"),
    to: { name: "Fresh Quantum-Resistant Address", address: home, icon: "vault", detail: null },
    from: otherWalletParties(places.filter((place) => leaving.has(place.address)), leaving),
    sompi: moves.reduce((total, move) => total + move.amount, 0n), fee: moves.reduce((total, move) => total + move.feeSompi, 0n),
    groups: ["Move to This Account"],
    steps: moves.map((move) => ({
      group: 0,
      async send() {
        sameOwner();
        // the account's own Kaspa coming in: no Received banner, no push
        deps.markOwn(move.txId);
        try { return String(await deps.submit(move) || move.txId).toLowerCase(); } catch (error) {
          // it may have landed: the next Fresh Address is another
          if (error?.code === SEND_OUTCOME_UNKNOWN) deps.usedFreshAddress(home);
          throw error;
        }
      },
    })),
    through: null, isChained: false, paidBy: null, leavesYou: false, fromCanChange: false, onFirst: null, made: null,
    async recheck() {
      sameOwner();
      const now = new Set((await deps.coins(addresses, { spendable: false })).map((coin) => `${coin.entry.outpoint.transactionId}:${coin.entry.outpoint.index}`.toLowerCase()));
      sameOwner();
      if ([...outpoints].some((spend) => !now.has(spend))) throw fail("changed");
    },
    afterFirst: () => deps.usedFreshAddress(home),
    onEnd(allSent) {
      if (deps.account() !== owner) return null;
      // what was found before and isn't in this move stays on the card
      const moving = new Set(addresses);
      if (allSent) deps.note({ places: (deps.found?.() || found).places.filter((place) => !moving.has(place.address)) }, owner);
      deps.onSent();
      return "It shows in Manage Addresses once it lands.";
    },
  };
}
