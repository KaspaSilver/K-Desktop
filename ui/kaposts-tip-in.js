// KaPost Settings > Tipping: the instant tip's limits (K KaPostsSettingsView.instantTip). Tip In (Kaspa, kUSDT or ask
// each time, KaPost iOS f954738) left with kUSDT (K cf8b57dd): a tip is always Kaspa.
//
// Pure, so it's checked in Node.

import { kapostsDefaultTipSompi, KAPOSTS_TIP_MIN_SOMPI } from "./kaposts-format.js";

// --- The default tip's limits (K KaPostsSettingsView.instantTip) ----------------------------------
/** A default tip goes out without asking up to 10 KAS; a bigger one opens the tip screen. */
export const INSTANT_TIP_LIMIT_SOMPI = 10 * 100_000_000;
export const INSTANT_TIP_LIMIT_NOTICE = "Instant tips are limited to 10 KAS. Swipe up to send this one.";
export const INSTANT_TIP_LIMIT_FOOTER = "Up to 10 KAS goes out without asking; a bigger tip opens the tip screen.";

/**
 * What a Kaspa tip with the saved default does now, on a post and in a chat:
 * `{ kind: "none" }` (no default: the tip screen asks the amount), `{ kind: "send", sompi }`,
 * `{ kind: "overLimit" }` (over 10 KAS, or no real amount: the tip screen, which says why),
 * `{ kind: "tooSmall" }` (under what the network takes) or `{ kind: "noPrice" }` (a currency default
 * with no price to turn it into KAS). `price`: 1 KAS in the default's currency, when it has one.
 */
export function instantTipPlan({ defaultTip = null, price = null, minSompi = KAPOSTS_TIP_MIN_SOMPI, limitSompi = INSTANT_TIP_LIMIT_SOMPI } = {}) {
  if (!defaultTip) return { kind: "none" };
  const fiat = Number(defaultTip.fiat) > 0;
  if (!fiat && !(Number(defaultTip.sompi) > 0)) return { kind: "none" };
  if (fiat && !(Number(price) > 0)) return { kind: "noPrice" };
  const sompi = kapostsDefaultTipSompi(defaultTip, price);
  if (!sompi) return { kind: "overLimit" };
  if (sompi < minSompi) return { kind: "tooSmall" };
  if (sompi > limitSompi) return { kind: "overLimit" };
  return { kind: "send", sompi };
}
