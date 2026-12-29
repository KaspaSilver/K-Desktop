// Raise the Fee (K 5.6 RaiseFeeView, owner 2026-12-17): a payment still waiting, on its Review again with the fee
// controls of any send - only the fee can change. Swiped, the same payment goes out again with the same coins, and the
// network takes whichever pays more: never both (ui/slow-sends.js, engine/slow-sends.js).

import { createSwipeUpScreen, feeControlsHtml, formatSompiPlain, escapeSendHtml as esc } from "./send-kaspa-components.js";
import { reviewRowHtml } from "./send-steps.js";
import {
  slowSendFee, slowSendSompi, slowSendOutputsAtFee, slowSendAmountIsFixed, slowSendReplaces, slowSendWaitingText, slowSendShownId,
  SLOW_SEND_FAILURES, SLOW_SEND_HIGH_FEE_SOMPI,
} from "../engine/slow-sends.js";

const MULTIPLIERS = { normal: 1n, fast: 2n, priority: 5n };
const HOURGLASS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/></svg>';
const INFO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/></svg>';

/** The words shown, in one place. */
export const RAISE_FEE_TEXT = {
  title: "Raise the Fee",
  sending: "You're sending",
  fromAmount: "Nothing was left over from this payment, so the extra fee comes out of the amount.",
  paysNow: (kas) => `It pays ${kas} now. Pick a higher fee.`,
};

/**
 * Opens it over whatever is up. `slowSends`: ui/slow-sends.js. `id`: the payment's first id. `kaspa`: the SDK (the
 * fee math). `partyHtml({ label, address, name, isRecipient })`: a Review row for an address. `nameOf(address)`: what
 * to call an address. `signer()`: the spending addresses' words, when the payment spends from one. `askHighFee(sompi)`:
 * resolves true to pay a fee past 1 KAS. `explorerUrl(txid)`. `onReplaced(txid)`: a node took the raise.
 */
export function openRaiseFee({ slowSends, id, kaspa, kasUnit = "KAS", partyHtml, nameOf = (a) => a, signer = () => ({}), askHighFee = async () => true, explorerUrl = () => null, onReplaced = null, onClose = null }) {
  document.querySelector("[data-raise-fee-modal]")?.remove();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop raise-fee-backdrop";
  backdrop.dataset.raiseFeeModal = "";
  backdrop.innerHTML = `<section class="contact-modal send-kaspa-modal raise-fee-modal" role="dialog" aria-modal="true" aria-label="${esc(RAISE_FEE_TEXT.title)}"><div class="raise-fee-body" data-raise-fee-body></div></section>`;
  document.body.append(backdrop);
  const card = backdrop.querySelector(".raise-fee-modal");
  const body = backdrop.querySelector("[data-raise-fee-body]");

  // as it was when this opened: it may land, and go from the list, while the screen is up
  let item = slowSends.pending(id);
  let quote = null;
  let tier = "normal";
  let typedFee = null;
  let acceptedHighFee = null;
  let loading = true;
  let editing = false;
  let sending = false;
  let errorText = "";
  let closed = false;
  /** The Still Waiting look that's current: an older one waking on the beat stops. */
  let waitingRound = 0;
  const kas = (sompi) => `${formatSompiPlain(sompi)} ${kasUnit}`;

  /** A speed scales what the network asks now (the suggestion), never the stuck fee, which can't replace itself. */
  function fee() {
    if (typedFee != null) return typedFee;
    if (quote) {
      const scaled = quote.suggested * MULTIPLIERS[tier];
      return scaled < quote.least ? quote.least : scaled > quote.most ? quote.most : scaled;
    }
    return item ? slowSendFee(item) * MULTIPLIERS[tier] : null;
  }
  const takesFromAmount = () => (item?.outputs?.length ?? 2) < 2;
  function amount() {
    if (!item) return 0n;
    const f = fee();
    if (!takesFromAmount() || f == null) return slowSendSompi(item);
    const outputs = slowSendOutputsAtFee(item, f);
    return outputs ? BigInt(outputs[0].sompi) : slowSendSompi(item);
  }
  function problem() {
    const f = fee();
    if (!item || f == null || loading) return null;
    if (item.isSpentOn) return SLOW_SEND_FAILURES.dependedOn;
    if ((!quote || !slowSendOutputsAtFee(item, f)) && f > slowSendFee(item)) return slowSendAmountIsFixed(item) ? SLOW_SEND_FAILURES.amountFixed : SLOW_SEND_FAILURES.notEnough;
    return slowSendReplaces(kaspa, item, f) ? null : RAISE_FEE_TEXT.paysNow(kas(slowSendFee(item)));
  }

  const swipe = createSwipeUpScreen(card, {
    screenTitle: "Review",
    barTitle: "Swipe up to Send",
    kasUnit,
    getPreview: () => ({ amountSompi: amount(), recipient: item ? nameOf(item.recipient) : null }),
    getFailureMessage: () => errorText || null,
    onCancel: close,
    onDone: close,
    onAction: send,
  });

  function render() {
    if (closed) return;
    if (!item) {
      body.innerHTML = `<p class="raise-fee-problem">${esc(errorText || SLOW_SEND_FAILURES.gone)}</p>`;
      swipe.setEnabled(false);
      return;
    }
    const f = fee();
    const addresses = [...new Set(item.coins.map((coin) => coin.address))].sort();
    const shown = problem() || (errorText && !sending ? errorText : "");
    body.innerHTML = `
      <div class="raise-fee-head">
        <p class="raise-fee-lead">${esc(RAISE_FEE_TEXT.sending)}</p>
        <p class="raise-fee-amount">${esc(kas(amount()))}</p>
      </div>
      <p class="raise-fee-note">${HOURGLASS}<span>${esc(slowSendWaitingText(quote?.seconds))}</span></p>
      <div class="sk-card ss-review-card">
        ${partyHtml({ label: "To", address: item.recipient, name: null, fallbackName: nameOf(item.recipient), isRecipient: true })}
        ${addresses.map((address) => partyHtml({ label: "From", address, fallbackName: nameOf(address) })).join("")}
        ${reviewRowHtml("Total", f == null ? '<span class="sk-spinner" aria-hidden="true"></span>' : `<strong>${esc(kas(amount() + f))}</strong>`)}
      </div>
      ${feeControlsHtml({ prefix: "raise-fee", feeText: f == null ? null : kas(f), estimating: loading, editing, customValue: f == null ? "" : formatSompiPlain(f), tier: typedFee != null ? "" : tier, showCoinControl: false })}
      ${takesFromAmount() ? `<p class="raise-fee-note">${INFO}<span>${esc(RAISE_FEE_TEXT.fromAmount)}</span></p>` : ""}
      ${shown ? `<p class="raise-fee-problem" role="alert">${esc(shown)}</p>` : ""}`;
    swipe.setEnabled(Boolean(item) && f != null && !problem() && !loading && !sending);
    if (editing) body.querySelector("[data-raise-fee-fee-custom]")?.focus();
  }

  body.addEventListener("click", async (event) => {
    if (sending) return;
    const speed = event.target.closest("[data-raise-fee-fee]");
    if (speed) { tier = speed.dataset.raiseFeeFee; typedFee = null; editing = false; render(); return; }
    if (event.target.closest("[data-raise-fee-fee-edit]")) { editing = true; render(); return; }
    if (event.target.closest("[data-raise-fee-fee-commit]")) await commitTyped();
  });
  body.addEventListener("keydown", async (event) => {
    if (!event.target.closest("[data-raise-fee-fee-custom]")) return;
    if (event.key === "Enter") { event.preventDefault(); await commitTyped(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); editing = false; render(); }
  });
  async function commitTyped() {
    const text = String(body.querySelector("[data-raise-fee-fee-custom]")?.value || "").trim().replace(/,/g, ".");
    editing = false;
    if (!/^\d*(\.\d{0,8})?$/.test(text) || !text || text === ".") { render(); return; }
    const [whole, part = ""] = text.split(".");
    let typed = BigInt(whole || "0") * 100_000_000n + BigInt((part + "00000000").slice(0, 8));
    if (quote && typed < quote.least) typed = quote.least;
    // past 1 KAS it's asked, whichever way the fee was set
    if (typed > SLOW_SEND_HIGH_FEE_SOMPI) {
      if (!(await askHighFee(typed))) { render(); return; }
      acceptedHighFee = typed;
    }
    typedFee = typed;
    render();
  }

  async function load() {
    const found = item || slowSends.pending(id);
    if (!found) { loading = false; item = null; render(); return; }
    item = found;
    loading = true;
    render();
    quote = await slowSends.quote(found);
    loading = false;
    render();
  }

  async function send() {
    const f = fee();
    if (!item || f == null || sending) return;
    sending = true;
    errorText = "";
    swipe.setBusy(true);
    // past 1 KAS it's asked, whichever way the fee was set (K audit 2026-12-17-2)
    if (f > SLOW_SEND_HIGH_FEE_SOMPI && acceptedHighFee !== f) {
      if (!(await askHighFee(f))) {
        errorText = "Nothing was sent. Pick a lower fee, or swipe again to pay this one.";
        sending = false;
        swipe.setBusy(false);
        return;
      }
      acceptedHighFee = f;
    }
    const name = nameOf(item.recipient), sompi = amount(), first = item;
    try {
      const txid = await slowSends.raise(first.id, f, signer() || {});
      // only once a node took it: with its answer lost, whatever names the payment stays on the try before
      if (!slowSends.pending(first.id)?.follows) { try { onReplaced?.(txid); } catch { /* the opener's own */ } }
      await finish(txid, name, sompi);
    } catch (error) {
      if (error?.slowSend === "landed") {
        // the try that got there, and what that one paid
        const known = slowSends.landedTry?.(first.id), landed = known?.txid || slowSendShownId(first);
        swipe.setSent({ txid: landed, amountSompi: known?.sompi ?? slowSendSompi(first), recipient: name, explorerUrl: explorerUrl(landed) });
      } else {
        errorText = String(error?.message || error || "").trim() || "Send failed.";
        item = slowSends.pending(first.id) || item;
        void load();
      }
    } finally {
      sending = false;
      swipe.setBusy(false);
    }
  }

  async function finish(txid, name, sompi) {
    const now = await slowSends.landing(txid, 10_000);
    if (now === "waiting") {
      swipe.setWaiting({
        text: slowSendWaitingText(null),
        onRaise: () => { swipe.reset(); typedFee = null; item = slowSends.pending(id) || item; void load(); },
        onLeave: close,
      });
      // it may still get there while this is read: on the shared beat after a while, and only the newest look (K audit
      // 2026-12-21 B3)
      const round = ++waitingRound;
      const open = () => !closed && round === waitingRound && Boolean(swipe.waiting);
      void (async () => {
        const later = await slowSends.stillWaiting(txid, open);
        if (later?.landed && open()) swipe.setSent({ txid: later.landed, amountSompi: slowSends.landedSompi?.(later.landed) ?? sompi, recipient: name, explorerUrl: explorerUrl(later.landed) });
      })();
      return;
    }
    const final = now?.landed || txid;
    swipe.setSent({ txid: final, amountSompi: slowSends.landedSompi?.(final) ?? sompi, recipient: name, explorerUrl: explorerUrl(final) });
  }

  function close() {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener("keydown", onKey, true);
    slowSends.leave(id);
    try { onClose?.(); } catch { /* the opener's own */ }
  }
  const onKey = (event) => { if (event.key === "Escape" && !sending && !editing) { event.preventDefault(); close(); } };
  document.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("mousedown", (event) => { if (event.target === backdrop && !sending) close(); });

  slowSends.hold(item?.id || id);
  swipe.setScreenTitle("Review");
  render();
  void load();
  return { close };
}
