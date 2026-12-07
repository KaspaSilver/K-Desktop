// Covenants' first rule (K 7d1617b9 WaitingPeriod.swift, owner 2026-12-04; MESSAGING.md "Covenants: Waiting Period"):
// Kaspa that can't be sent straight away. A send is put on hold first, for as long as the rule says, and can be cancelled
// until it leaves. The network holds the rule, whoever has the key (K contracts/waiting_period.sil and
// waiting_period_hold.sil); no indexer has a part in it. Pure: ui/waiting-period-manager.js looks after them.
//
// Quantum resistant: every rule's address hides its key, and a spend, which shows it, leaves nothing behind: what isn't
// sent goes to the next rule, whose key nobody has seen. The rules of one wait are a chain made beforehand, each naming
// the one after it. Their keys come from the words, never from the Chatting Address's key, which is on chain.
import { concat, hex, unhex, utf8, fromUtf8, blake2b256, p2shScript, bytesEqual } from "./kachat-names/codec.js";
import { p2shAddress } from "./kachat-names/registry-state.js";
import { scriptPublicKeyFromAddress } from "./payment-signatures.js";
import { deriveKey, publicKeyOf, buildContractSpend, ContractSpendError } from "./contract-spend.js";
import { KAS_UNIT } from "./network.js";

/** Seconds. What's offered: the words bring a rule back because there are only these. Add to them; never change or drop
 *  one. */
export const WAIT_CHOICES = Object.freeze([600, 3600, 43_200, 86_400, 259_200, 604_800]);
/** How many rules one wait's chain has, one for every spend. Never changed: every address depends on it. */
export const WAIT_CHAIN_LENGTH = 1_000;
/** As many coins as one spend can use, and the most it can pay the network, as the contracts have them. */
export const WAIT_MAX_COINS = 8;
export const MAX_FEE_SOMPI = 10_000_000n;
/** The least that can be sent, or left behind: a smaller coin costs too much to keep on the network. */
export const WAIT_MINIMUM_SOMPI = 20_000_000n;
/** The least put under one: enough to send some and leave some. */
export const WAIT_MINIMUM_DEPOSIT_SOMPI = 50_000_000n;
/** A coin on a rule's address worth counting: anyone can send specks there. */
export const WAIT_SPECK_SOMPI = 1_000_000n;
/** Kaspa counts ten a second. */
const scoreOf = (wait) => BigInt(wait) * 10n;
/** After the last rule there is none: nothing can be spent to this. */
const NOWHERE = new Uint8Array(35);
export const HOLD_PAYLOAD_PREFIX = "kmr:1:hold:";
export const WAIT_TAGS = Object.freeze({ spend: "bbdd094a", send: "151a4c95", cancel: "7668511c" });

export const waitSpendKey = (root, wait, index) => deriveKey(root, `waiting:${wait}:${index}:spend`);
export const waitCancelKey = (root, wait, index) => deriveKey(root, `waiting:${wait}:${index}:cancel`);

// MARK: - The scripts, as silverc makes them

/** A script number, pushed: little-endian, with a zero on top when the last byte would read as a minus. */
function pushedNumber(number) {
  const bytes = [];
  for (let rest = BigInt(number); rest > 0n; rest >>= 8n) bytes.push(Number(rest & 0xffn));
  if (bytes.at(-1) & 0x80) bytes.push(0);
  return Uint8Array.of(bytes.length, ...bytes);
}
const pushed = (data) => (data.length <= 75 ? concat([data.length], data) : concat([0x4c, data.length], data));
/** A script as the contracts see it on an output: its version first. */
const versioned = (script) => concat([0, 0], script);
const PIECES = Object.fromEntries(Object.entries({
  headStart: `7604${WAIT_TAGS.send}876375`, headEnd: "7600050000000001a569b1b3519c69b4519c6900c3aa20",
  tailStart: `876900c200be048096980094a26951677604${WAIT_TAGS.cancel}876375788201209d75768201419d7578aa20`, tailMiddle: "8769765279ac69b3519c69b4519c6900c325", tailEnd: "876900c200be048096980094a269757551676a6868",
  ruleStart: `7604${WAIT_TAGS.spend}876375788201209d75768201419d757620`, ruleHold: "ac69", rulePay: "52797e", ruleFirst: "7e00c3765279aa02000001aa7e01207e7c7e01877e877825", ruleSecond: "879b6900c2b452a169b4529c6351c325",
  ruleEnd: `87697651c293776800b358a16900b3787853799458a169${"7652799f6376547978be93557a75785193537a757b75727b68".repeat(WAIT_MAX_COINS)}54795479048096980094a26975757575757575757551676a68`,
}).map(([name, text]) => [name, unhex(text)]));

const recipientHash = (script) => blake2b256(versioned(script));
const sumOf = (coins) => coins.reduce((sum, coin) => sum + BigInt(coin.amountSompi), 0n);
const kas = (sompi) => { const whole = sompi / 100_000_000n, part = String(sompi % 100_000_000n).padStart(8, "0").replace(/0+$/, ""); return `${whole}${part ? `.${part}` : ""} ${KAS_UNIT}`; };
/** The largest first, as many as one spend can use. */
const usable = (coins) => [...coins].sort((a, b) => (BigInt(b.amountSompi) > BigInt(a.amountSompi) ? 1 : BigInt(b.amountSompi) < BigInt(a.amountSompi) ? -1 : 0)).slice(0, WAIT_MAX_COINS);
const scriptOf = (address) => { const script = scriptPublicKeyFromAddress(address); if (!script) throw new ContractSpendError("That isn't a Kaspa address."); return script; };

/** One rule: its script, its address, and what it puts a send in. `index`: its place in the chain. `owner`: x-only, shown
 *  by the first spend. `cancelHash`: of the key that cancels this rule's sends, only shown when used. `next`: the script of
 *  the rule after this one, where everything that isn't sent goes. */
export class WaitingRule {
  constructor({ wait, index, owner, cancelHash, next, lockingScript = null }) { Object.assign(this, { wait, index, owner, cancelHash, next }); this.knownScript = lockingScript; }
  get waitScore() { return scoreOf(this.wait); }
  /** OnHold's script around who it's for. */
  get holdHead() { return concat(PIECES.headStart, pushedNumber(this.waitScore), PIECES.headEnd); }
  get holdTail() { return concat(PIECES.tailStart, this.cancelHash, PIECES.tailMiddle, versioned(this.next), PIECES.tailEnd); }
  get redeem() {
    return concat(PIECES.ruleStart, this.owner, PIECES.ruleHold, pushed(this.holdHead), PIECES.rulePay, pushed(this.holdTail),
      PIECES.ruleFirst, versioned(this.next), PIECES.ruleSecond, versioned(this.next), PIECES.ruleEnd);
  }
  get lockingScript() { return (this.knownScript ||= p2shScript(this.redeem)); }
  get address() { return (this.knownAddress ||= p2shAddress(this.lockingScript).toLowerCase()); }
  get isLast() { return bytesEqual(this.next, NOWHERE); }
  /** What a send for this script waits in. */
  hold(recipient) { const redeem = concat(this.holdHead, recipientHash(recipient), this.holdTail); return { redeem, lockingScript: p2shScript(redeem) }; }
  holdAddress(to) { const script = scriptPublicKeyFromAddress(to); return script ? p2shAddress(this.hold(script).lockingScript).toLowerCase() : null; }

  spend(coins, hash, payload, root, outputs) {
    return buildContractSpend({ coins, redeem: this.redeem, lockingScript: this.lockingScript, args: pushed(hash), tag: unhex(WAIT_TAGS.spend), sigOps: 1, payload, key: waitSpendKey(root, this.wait, this.index), outputs });
  }
  /** Puts `amount` on hold for `to`; the rest goes to the next rule. Null sends everything one transaction can carry. */
  start({ amount, to, coins: all, root }) {
    const recipient = scriptOf(to), hold = this.hold(recipient).lockingScript, hash = recipientHash(recipient), payload = utf8(HOLD_PAYLOAD_PREFIX + to.toLowerCase());
    // every coin that fits, even when fewer would do: this spend shows the key, so nothing should stay behind it
    const coins = usable(all), total = sumOf(coins);
    const everything = () => this.spend(coins, hash, payload, root, (fee) => (total > fee ? [{ value: total - fee, script: hold }] : null));
    if (amount == null) return everything();
    if (sumOf(all) <= amount) throw new ContractSpendError("This is more than this rule holds.");
    if (total <= amount) throw new ContractSpendError(`One send can carry ${kas(total)} from here. Send the rest after it.`);
    const leavesTooLittle = () => new ContractSpendError(`Leave at least ${kas(WAIT_MINIMUM_SOMPI)}, or send everything.`), tooLittle = () => new ContractSpendError(`Send at least ${kas(WAIT_MINIMUM_SOMPI)}.`);
    if (this.isLast) throw leavesTooLittle();
    // the fee is worked out on what's left before it
    if (total - amount < WAIT_MINIMUM_SOMPI + MAX_FEE_SOMPI / 2n) {
      const whole = everything(), over = whole.model.outputs[0].amount - amount;
      // a hundredth of a Kaspa more or less than everything is everything, however little that is
      const near = amount / 10n > 1n ? amount / 10n : 1n;
      if (over < 0n || over >= (near < 1_000_000n ? near : 1_000_000n)) throw amount < WAIT_MINIMUM_SOMPI ? tooLittle() : leavesTooLittle();
      return whole;
    }
    if (amount < WAIT_MINIMUM_SOMPI) throw tooLittle();
    return this.spend(coins, hash, payload, root, (fee) => (total > amount + fee ? [{ value: amount, script: hold }, { value: total - amount - fee, script: this.next }] : null));
  }
  /** Everything to the next rule, with no wait: for Kaspa on an address whose key has been shown. */
  move(all, root) {
    if (this.isLast) throw new ContractSpendError("This is more than this rule holds.");
    const coins = usable(all), total = sumOf(coins);
    return this.spend(coins, new Uint8Array(32), new Uint8Array(0), root, (fee) => (total > fee ? [{ value: total - fee, script: this.next }] : null));
  }
  /** Past its wait: to whoever it's for. Nobody's signature is needed. */
  send(coin, to) {
    const recipient = scriptOf(to), hold = this.hold(recipient), amount = BigInt(coin.amountSompi);
    return buildContractSpend({ coins: [coin], ...hold, tag: unhex(WAIT_TAGS.send), sigOps: 1, sequence: this.waitScore, outputs: (fee) => (fee < amount ? [{ value: amount - fee, script: recipient }] : null) });
  }
  /** To the next rule, at any time until it has left. */
  cancel(coin, to, root) {
    const hold = this.hold(scriptOf(to)), key = waitCancelKey(root, this.wait, this.index), amount = BigInt(coin.amountSompi);
    return buildContractSpend({ coins: [coin], ...hold, args: pushed(publicKeyOf(key)), tag: unhex(WAIT_TAGS.cancel), sigOps: 1, key, outputs: (fee) => (fee < amount ? [{ value: amount - fee, script: this.next }] : null) });
  }
}

/** What a spend of one of these scripts did (a TX_KINDS name), by its tag; null when it isn't one of them. */
export function waitingMove(redeem, tag, payloadHex) {
  const is = (start, end) => redeem.length > start.length + end.length && bytesEqual(redeem.slice(0, start.length), start) && bytesEqual(redeem.slice(-end.length), end);
  if (tag === WAIT_TAGS.spend && is(PIECES.ruleStart, PIECES.ruleEnd)) return String(payloadHex || "").toLowerCase().startsWith(hex(utf8(HOLD_PAYLOAD_PREFIX))) ? "waitingHeld" : "waitingAdded";
  if ((tag !== WAIT_TAGS.send && tag !== WAIT_TAGS.cancel) || !is(PIECES.headStart, PIECES.tailEnd)) return null;
  return tag === WAIT_TAGS.send ? "waitingSent" : "waitingCancelled";
}
/** The chain of one wait, from its last rule back: each has the script of the one after it. Plain, for covenant-work.js. */
export function* waitingChain({ root, wait, length = WAIT_CHAIN_LENGTH }) {
  const rules = [];
  let next = NOWHERE;
  for (let index = length - 1; index >= 0; index -= 1) {
    const rule = { wait, index, owner: publicKeyOf(waitSpendKey(root, wait, index)), cancelHash: blake2b256(publicKeyOf(waitCancelKey(root, wait, index))), next };
    rule.lockingScript = next = new WaitingRule(rule).lockingScript;
    rules.push(rule);
    if (index % 8 === 0) yield;
  }
  return rules.reverse();
}
/** Who a start's payload says it's for, or null. The payload only says who: the output's script has to agree. */
export function holdRecipientOf(payloadHex) {
  try { const text = fromUtf8(unhex(String(payloadHex || ""))); return text.startsWith(HOLD_PAYLOAD_PREFIX) ? text.slice(HOLD_PAYLOAD_PREFIX.length).toLowerCase() : null; } catch { return null; }
}
