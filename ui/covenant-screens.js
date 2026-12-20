// Covenants' screens (K 7d1617b9 MoneyRulesViews.swift, owner 2026-12-04; its own Hub section since K 52d9b709): rules
// for your Kaspa that the network itself keeps, a row for each kind: Kaspa Gifts, then Waiting Period. Adding Kaspa, sending from a rule and taking it out are Send
// Kaspa's (ui/app.js, `deposit` and `rule`).
import { presentStep, stepScreenHtml, escapeText as esc } from "./step-screen.js";
import { WAIT_CHOICES } from "../engine/waiting-period.js";
import { holdOutcome, holdLeavesAt } from "./waiting-period-manager.js";
import { giftDay } from "./gift-screens.js";
import { formatSompiPlain } from "./send-kaspa-components.js";
import { KAS_UNIT } from "../engine/network.js";
import { userFacingError } from "./dialogs.js";
import { askInPanel, noticeInPanel, registerActionMenu } from "./action-menu.js";

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
export const COVENANT_ICON = icon('<path d="M6 3h12M6 21h12M7.5 3v3.5L12 12l4.5-5.5V3M7.5 21v-3.5L12 12l4.5 5.5V21"/>');
const ICONS = {
  hourglass: COVENANT_ICON, chevron: icon('<path d="m9 5 7 7-7 7"/>'), plus: icon('<path d="M12 5v14M5 12h14"/>'), up: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  out: icon('<path d="M4 13.5h4.5l1 2h5l1-2H20V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18zM12 12V3.5M8.5 7 12 3.5 15.5 7"/>'),
  lock: icon('<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'), stop: icon('<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>'), done: icon('<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9.6"/>'),
  gift: icon('<rect x="3.5" y="8" width="17" height="4" rx="1"/><path d="M5 12v7.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V12M12 8v13M12 8S10.5 3.5 8 3.5a2.2 2.2 0 0 0 0 4.5zM12 8s1.5-4.5 4-4.5a2.2 2.2 0 0 1 0 4.5z"/>'),
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'), back: icon('<path d="M4 9h10a5 5 0 0 1 0 10H8"/><path d="m8 4.5-4.5 4.5L8 13.5"/>'), trash: icon('<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>'), dots: icon('<path d="M5 12h.01M12 12h.01M19 12h.01"/>'),
};
const kas = (sompi) => `${formatSompiPlain(sompi)} ${KAS_UNIT}`;

let deps = {}, manager = null;
/** `deps`: manager; account(); worth(sompi): what it's worth, or ""; titleOf(hold): who it's for; openSend(options). */
export function initCovenantScreens(dependencies) { deps = dependencies; manager = deps.manager; }

// MARK: - Words

const counted = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;
/** "1 day" */
export const waitLength = (seconds) => (seconds >= 604_800 ? counted(seconds / 604_800, "week") : seconds >= 86_400 ? counted(seconds / 86_400, "day") : seconds >= 3600 ? counted(seconds / 3600, "hour") : counted(seconds / 60, "minute"));
const heading = (seconds) => waitLength(seconds).replace(/[a-z]/, (letter) => letter.toUpperCase());
/** A rule's name: "1 Day Wait", "10 Minute Wait". */
export const waitTitle = (seconds) => `${heading(seconds).replace(/s$/, "")} Wait`;
/** "23 hours, 12 minutes"; nothing left is "". */
export function waitLeft(until, at = Date.now()) {
  const minutes = Math.ceil((until - at) / 60_000);
  if (minutes <= 0) return "";
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  return (days ? [counted(days, "day"), hours && counted(hours, "hour")] : hours ? [counted(hours, "hour"), rest && counted(rest, "minute")] : [counted(rest, "minute")]).filter(Boolean).join(", ");
}
const holdLine = (hold) => { const left = waitLeft(holdLeavesAt(hold)); return hold.isUnsure ? "Checking…" : left ? `Leaves in ${left}` : "Its wait is over. K is sending it."; };
/** Covenants aren't out yet (K 66c47099, owner 2026-12-04: gifts first): nothing new goes under a waiting period, and
 *  Covenants lists only Kaspa Gifts (K 52d9b709). Whoever already has Kaspa under one still gets its screens, to send it
 *  or take it out. */
export const COVENANTS_COMING_SOON = true;
/** Someone who tried one before still has Kaspa in it, or may have (a balance not read yet counts). */
const hasKaspaUnderRules = () => manager.waiting().length > 0 || manager.waits().some((wait) => manager.balance(wait) !== 0n);
/** Send Kaspa's Review, and the end of a send from a rule. Covenants is a section of its own since K 52d9b709. */
export const ruleReviewNote = (wait) => `It waits for ${waitLength(wait)} first. Until it leaves you can cancel it in Covenants.`;
export const DEPOSIT_REVIEW_NOTE = "From then on it can only be sent from Covenants, and always waits first. That goes for you too.";
export const holdOutcomeHtml = (hold) => `<div class="covenant-outcome"><strong>Leaves ${esc(giftDay(holdLeavesAt(hold)))}</strong><p>Changed your mind? Cancel it in Wallet > Covenants before then. K sends it on when it's open after that, and reminds you.</p></div>`;

// MARK: - Covenants: a row for each kind of rule

/** Covenants (K 52d9b709 MoneyRulesView, owner 2026-12-07: a Kaspa Hub section, a Wallet square before): Kaspa Gifts
 *  first, so the Kaspa under that covenant is seen there, then Waiting Period once it's out or while it holds Kaspa.
 *  Each row is `data-covenant-row`: "gifts" or "waiting". `gifts`: `{ lockedSompi, count }`, the gifts given. */
/** Settings > Advanced's Testnet switch, under Covenants' rows too (K 7ad2f09c MoneyRulesView.testnetSwitch, owner
 *  2026-12-20): the vaults are on Testnet only for now. As there, it's applied when K loads next, so it says so and offers
 *  Reload Now. `on`: Testnet is the choice; `pending`: that isn't what K runs on now; `locked`: a Testnet-only build. */
const TESTNET_GLYPH = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 3.5h5M14.5 3.5h5"/><path d="M5.5 3.5v15a1.5 1.5 0 0 0 3 0v-15M15.5 3.5v15a1.5 1.5 0 0 0 3 0v-15"/><path class="fill" d="M5.5 11h3v7.5a1.5 1.5 0 0 1-3 0z"/><path d="M5.5 7h1.5M5.5 9h1"/><path d="M17 7h1.5M17.5 9h1M17 11h1.5"/></svg>`;
export function covenantsTestnetSwitchHtml({ on = false, pending = false, locked = false } = {}) {
  const note = on ? "Reload K to finish switching to Testnet." : "Reload K to finish switching back to Mainnet.";
  return `<div class="sk-card covenant-testnet-card"><label class="covenant-testnet-top"><span class="covenant-testnet-label">${TESTNET_GLYPH}<strong>Testnet</strong></span><span class="switch-control testnet-switch"><input type="checkbox" data-covenants-testnet${on ? " checked" : ""}${locked ? " disabled" : ""}><span></span></span></label>
    <p class="covenant-testnet-text">Try Timed Vaults and Inheritance Vaults on Testnet, with Kaspa that has no value.</p>
    ${pending && !locked ? `<div class="testnet-restart-note covenant-testnet-note"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M16 9.5A4.5 4.5 0 1 0 16.5 13" fill="none"/><path d="M16.5 6.5v3.2h-3.2" fill="none"/></svg><span>${note}</span><button type="button" class="testnet-reload-button" data-covenants-testnet-reload>Reload Now</button></div>` : ""}</div>`;
}
export function covenantsTabHtml({ gifts = { lockedSompi: 0n, count: 0 }, extraRows = "", footer = "" } = {}) {
  if (!manager) return "";
  const total = manager.total(), showsWaiting = !COVENANTS_COMING_SOON || hasKaspaUnderRules();
  const giftsLine = gifts.lockedSompi > 0n ? `${kas(gifts.lockedSompi)} waiting to be opened` : gifts.count ? `${gifts.count} Given` : "";
  const row = (kind, glyph, title, detail) => `<button type="button" class="gift-row covenant-kind" data-covenant-row="${kind}"><span class="gift-row-icon">${glyph}</span><span class="gift-row-copy"><strong>${esc(title)}</strong>${detail ? `<em>${esc(detail)}</em>` : ""}</span>${ICONS.chevron}</button>`;
  return `<p class="gift-line covenant-intro">Rules for your Kaspa that Kaspa's network itself keeps, so nobody can get around them.</p>
    ${row("gifts", ICONS.gift, "Kaspa Gifts", giftsLine)}${extraRows}${showsWaiting ? row("waiting", ICONS.hourglass, "Waiting Period", total > 0n ? kas(total) : "") : ""}${footer}`;
}

// MARK: - The waiting periods set up, each with what it holds, and the sends on hold

const POINTS = [
  ["lock", "Put some Kaspa under a waiting period: 10 minutes, a day, up to a week."], ["hourglass", "Every send from it waits that long first. Nothing can skip the wait."],
  ["stop", "Wrong address, or it wasn't you? Cancel it before it leaves and the Kaspa comes back."], ["done", "When the wait is over, K sends it on the next time it's open."],
];
const introHtml = () => `
  <span class="gift-badge">${ICONS.hourglass}</span><h3 class="covenant-title">Time to Change Your Mind</h3>
  <ul class="sk-card covenant-points">${POINTS.map(([glyph, text]) => `<li>${ICONS[glyph]}<span>${esc(text)}</span></li>`).join("")}</ul>
  <p class="gift-note">It protects against mistakes and against someone using your device. It can't protect you from someone who has your 12 or 24 words.</p>`;
function ruleCardHtml(wait) {
  const held = manager.balance(wait), none = !(held > 0n);
  const button = (action, glyph, title, disabled = false) => `<button type="button" class="address-card-action" data-step="${action}" data-wait="${wait}"${disabled ? " disabled" : ""}><span class="address-card-action-circle">${ICONS[glyph]}</span><span>${title}</span></button>`;
  return `<div class="spending-address-row address-card covenant-card">
    <span class="address-card-head"><strong class="address-card-name">${esc(waitTitle(wait))}</strong>${manager.canRemove(wait) ? `<button type="button" class="covenant-dots" data-covenant-menu="${wait}" data-action-menu-button aria-haspopup="menu" aria-label="More">${ICONS.dots}</button>` : ""}</span>
    <span class="quantum-tag safe">Quantum Protected</span>
    <span class="address-card-amount">${esc(held == null ? `-- ${KAS_UNIT}` : kas(held))}</span>${held == null ? "" : `<span class="covenant-worth">${esc(deps.worth(held))}</span>`}
    <span class="address-card-actions">${COVENANTS_COMING_SOON ? "" : button("add", "plus", "Add Kaspa")}${button("send", "up", "Send", none)}${button("out", "out", "Take Out", none)}</span></div>`;
}
function holdCardHtml(hold) {
  const isBusy = manager.isBusy(hold.txId), done = Math.min(100, Math.max(0, ((Date.now() - hold.startedAt) / (hold.wait * 10))));
  return `<div class="sk-card covenant-hold"><span class="covenant-hold-top"><strong>${esc(kas(hold.sompi))}</strong>${ICONS.hourglass}</span>
    <span class="covenant-hold-to">To <b>${esc(deps.titleOf(hold))}</b></span><span class="covenant-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(done)}"><i style="width:${done.toFixed(1)}%"></i></span>
    <span class="gift-line">${esc(holdLine(hold))}</span><button type="button" class="covenant-cancel" data-step="cancel" data-tx="${esc(hold.txId)}"${isBusy ? " disabled" : ""}>${isBusy ? "Cancelling…" : "Cancel the Send"}</button></div>`;
}
function pastRowHtml(hold) {
  const sent = holdOutcome(hold) === "sent", at = hold.endedAt || hold.pendingAt || hold.startedAt;
  return `<div class="gift-row over covenant-past"><span class="gift-row-icon">${sent ? ICONS.check : ICONS.back}</span><span class="gift-row-copy"><strong>${esc(kas(hold.sompi))}</strong><small>${sent ? "Sent to" : "Cancelled, was for"} ${esc(deps.titleOf(hold))}</small></span><span class="gift-row-date">${esc(new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(at)))}</span></div>`;
}
registerActionMenu("[data-covenant-menu]", {
  label: "More", placement: "card",
  items: (button) => [{ id: "remove", title: "Remove", icon: ICONS.trash, destructive: true, action: () => manager.remove(Number(button.dataset.covenantMenu)) }],
});
export function openWaitingPeriods() {
  if (!deps.account()) return;
  const screen = presentStep("waiting-periods", {
    label: "Waiting Period", page: true,
    html() {
      const waits = manager.waits(), waiting = manager.waiting(), past = manager.past(), started = waits.length || waiting.length || past.length;
      const more = !COVENANTS_COMING_SOON && started && waits.length < WAIT_CHOICES.length ? `<button type="button" class="ss-cancel covenant-add" data-step="set-up" aria-label="Set Up a Waiting Period" title="Set Up a Waiting Period">${ICONS.plus}</button>` : "";
      const part = (title, html) => (html ? `<h3 class="covenant-heading">${title}</h3>${html}` : "");
      return stepScreenHtml({
        title: "Waiting Period", back: "close", cancelTitle: null, headRight: more, className: started ? "covenants-page" : "covenants-page covenants-empty",
        body: started ? part("On Hold", waiting.map(holdCardHtml).join("")) + part("Your Waiting Periods", waits.map(ruleCardHtml).join("")) + part("History", past.map(pastRowHtml).join("")) : introHtml(),
        bar: started || COVENANTS_COMING_SOON ? "" : '<button type="button" class="ss-continue" data-step="set-up">Set Up a Waiting Period</button>',
      });
    },
    on: {
      "set-up": () => openSetUp(), add: (button) => addKaspa(Number(button.dataset.wait)),
      send: (button) => deps.openSend({ rule: Number(button.dataset.wait), onClosed: () => manager.run() }),
      // the way out of a rule, through its wait like any other
      out: (button) => deps.openSend({ rule: Number(button.dataset.wait), prefillAddress: deps.account(), prefillName: "Chatting Address", onClosed: () => manager.run() }),
      cancel: (button) => cancelHold(manager.waiting().find((hold) => hold.txId === button.dataset.tx)),
    },
    onClosed: () => { window.clearInterval(timer); unsubscribe(); },
  });
  const unsubscribe = manager.subscribe(() => screen.update());
  const timer = window.setInterval(() => { screen.update(); if (!document.hidden) manager.run(); }, 20_000);
  manager.run();
}
async function cancelHold(hold) {
  if (!hold) return;
  const answer = await askInPanel({
    title: "Cancel This Send?", note: `${kas(hold.sompi)} goes back under your ${waitTitle(hold.wait)} and never reaches ${deps.titleOf(hold)}.`,
    choices: [{ id: "cancel", title: "Cancel the Send", icon: ICONS.stop, destructive: true }, { id: "keep", title: "Let It Go Ahead", icon: ICONS.hourglass }],
  });
  if (answer !== "cancel") return;
  try { await manager.cancel(hold.txId); } catch (error) { noticeInPanel("That Didn't Work", userFacingError(error)); }
}

// MARK: - Setting one up: how long every send should wait, then the Kaspa that goes under it

const detail = (wait) => (wait < 3600 ? "Catch a wrong address or amount." : wait < 43_200 ? "Time to look again." : wait < 86_400 ? "Sleep on it." : wait < 259_200 ? "A good fit for savings." : wait < 604_800 ? "For Kaspa you rarely move." : "For Kaspa you plan to leave alone.");
function openSetUp() {
  const screen = presentStep("waiting-set-up", {
    label: "Waiting Period",
    html: () => stepScreenHtml({
      title: "Waiting Period", body: `<h3 class="ss-question">How long should every send wait?</h3>${WAIT_CHOICES.filter((wait) => !manager.waits().includes(wait)).map((wait) => `<button type="button" class="gift-row" data-step="pick" data-wait="${wait}"><span class="gift-row-copy"><strong>${esc(heading(wait))}</strong><small>${esc(detail(wait))}</small></span>${ICONS.chevron}</button>`).join("")}`,
    }),
    on: { pick: (button) => { screen.close(); addKaspa(Number(button.dataset.wait)); } },
  });
}
/** Kaspa from one of your addresses, under the rule. Where it goes is worked out first. */
async function addKaspa(wait) {
  let problem = "";
  const screen = presentStep("waiting-add", {
    label: "Add Kaspa",
    html: () => stepScreenHtml({ title: "Add Kaspa", body: problem ? `<h3 class="ss-question">${esc(problem)}</h3>` : '<span class="covenant-loading"><span class="sk-spinner" aria-hidden="true"></span>Finding its next address…</span>' }),
  });
  try {
    const address = await manager.depositAddress(wait);
    if (!screen.open) return;
    screen.close();
    deps.openSend({ deposit: wait, prefillAddress: address, prefillName: waitTitle(wait), onClosed: () => manager.run() });
  } catch (error) { problem = userFacingError(error); screen.update(); }
}
