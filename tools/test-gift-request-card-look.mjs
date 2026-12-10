// The gift request card in a chat looks like K's giftRequestBubble (owner 2026-12-10): its lines are divs, so the chat's
// own <p> rule (.conversation-view p: small grey monospace) never reaches them, and its symbols are filled like K's
// gift.fill, checkmark.circle.fill and paperplane.fill.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../ui/gift-requests.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
const card = app.slice(app.indexOf("function buildGiftRequestCard("), app.indexOf("const GIFT_REQUEST_LINE_ICONS"));
assert.ok(card.length > 500);
assert.ok(!/<p[\s>]/.test(card), "no <p> in the card");
for (const cls of ["gift-request-card-head", "gift-request-card-text", "gift-request-card-line", "gift-request-card-facts"]) assert.ok(card.includes(`<div class="${cls}`), cls);
assert.match(styles, /\.conversation-view p \{[^}]*monospace/, "the chat's <p> rule the card avoids");
const icons = app.slice(app.indexOf("const GIFT_REQUEST_LINE_ICONS"), app.indexOf("let giftingRequestId"));
for (const name of ["alert", "check", "send"]) assert.match(icons, new RegExp(`${name}: '<svg class="filled"`), name);
assert.match(app, /const GIFT_REQUEST_CARD_ICON = '<svg class="filled"/);
assert.match(css, /\.gift-request-card svg\.filled \{ fill: currentColor; stroke: none; \}/);
assert.match(css, /\.gift-request-card > div \{[^}]*font-family: inherit/);
assert.match(css, /\.gift-request-card-text \{[^}]*font-size: 16px[^}]*color: inherit/);
console.log("gift request card look ok");
