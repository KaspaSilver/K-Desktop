// K 5d533a44 and 4b37172c on Desktop: rooms record, listen, send; Your Address first except in search; Photo / GIF
// Quality as the panel; the slim funding banner in 1:1, groups and rooms; the + panel's next steps.
// Run: node tools/test-ios-5d533a44-4b37172c.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("ui/app.js"), rooms = read("ui/broadcasts.js"), html = read("index.html"), css = read("ui/styles.css");
const fnSource = (source, name) => {
  const start = source.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  const open = source.indexOf(") {", start) + 2;
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") { depth -= 1; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`${name} not closed`);
};
const tests = [];
const test = (name, run) => tests.push([name, run]);

test("the funding banner: under the header in 1:1, groups and rooms, Show QR and Buy Kaspa, no card over the chat", () => {
  for (const attr of ["data-funding-gate", "data-group-funding-gate", "data-broadcast-funding-gate"]) {
    const at = html.indexOf(`${attr} hidden>`);
    assert.ok(at > 0, attr);
    const banner = html.slice(at, html.indexOf("</div>", at));
    assert.match(banner, /<strong>Fund your chatting address to start chatting<\/strong>/);
    assert.match(banner, /data-funding-show-qr>[\s\S]*<span>Show QR<\/span>/);
    assert.match(banner, /data-funding-buy>[\s\S]*<span>Buy Kaspa<\/span>/);
    assert.doesNotMatch(banner, /canvas|Copy Address/);
  }
  assert.doesNotMatch(html, /class="chat-funding-gate"[^>]*data-(group-|broadcast-)?funding-gate/);
  // a request has no composer to wait; the banner stays while a Buy it opened is up
  assert.match(fnSource(app, "updateChatFundingGate"), /\(zero \|\| fundFlowOpen\(\)\) && !\(entry && isMessageRequest\(entry\)\)/);
  assert.match(app, /closest\?\.\("\[data-funding-show-qr\]"\)[\s\S]{0,120}openChattingAddressScreen\(\);/);
  assert.match(css, /\.conversation-view:has\(> \.chat-funding-banner:not\(\[hidden\]\)\) \.message-area/);
});
test("the + panel's next steps: which dollars in the same panel; media straight on chain (K fda98c49)", () => {
  // kUSDT is one of Send's choices since K 7d3fc478 (Send Dollars folded in)
  assert.match(app, /\.\.\.\(dollarsHere\(\) \? composerDollarItems\(\)\.map\(\(item\) => \(\{ \.\.\.item, startsGroup: false \}\)\) : \[\]\),/);
  assert.match(app, /const media = \(kind\) => \(\{ action: \(\) => startComposerMedia\(kind\) \}\);/);
  assert.doesNotMatch(app, /mediaRouteItems|Send Photo or Video via Nextcloud|Record via Nextcloud/);
  assert.doesNotMatch(html, /data-composer-dollars-menu|data-composer-media-route-menu/);
  assert.doesNotMatch(app, /chooseMediaRouteDialog/);
});
test("Photo and GIF Quality are the panel in the middle, Cancel last", () => {
  const ask = fnSource(app, "askPhotoTier");
  assert.match(ask, /askInPanel\(\{/);
  assert.match(ask, /\{ id: "cancel", title: "Cancel", icon: PANEL_XMARK, startsGroup: true \}/);
  assert.match(app, /askPhotoTier\("Photo Quality"\)/);
  assert.match(app, /askPhotoTier\("GIF Quality"\)/);
  assert.match(app, /querySelector\(`\[data-action-menu-item="\$\{tier\.id\}"\] small`\)/);
});
test("Your Address is first, except in search results", () => {
  assert.match(fnSource(app, "renderChats"), /pinned: !searching && isSelfConversation\(conversationEntry\)/);
});
test("rooms record, stop into Audio ready, and only then send; on chain only; leaving cancels", () => {
  assert.doesNotMatch(rooms, /deps\.chooseMediaRoute/);
  assert.match(rooms, /maxDurationSeconds: \(\) => onchainVoiceMaxSeconds\(\),/);
  const finished = fnSource(rooms, "handleVoiceRecordingFinished");
  assert.doesNotMatch(finished, /sendBroadcastVoice/, "stopping never sends");
  assert.match(finished, /voicePreview = \{ channel, owner, blob, mimeType, seconds, envelopes, url, audio: null \};\s*showRecordingBar\("ready"\);/);
  assert.match(fnSource(rooms, "sendVoicePreview"), /if \(preview\.channel !== activeChannel \|\| preview\.owner !== deps\.engine\.address\) \{ discardVoicePreview\(\); return; \}/);
  assert.match(fnSource(rooms, "cancelVoiceRecordingIfActive"), /discardVoicePreview\(\);/);
  assert.match(rooms, /if \(voiceRecorder\?\.isRecording\(\)\) voiceRecorder\.stop\(false\); \/\/ into "Audio ready"\s*else if \(voicePreview\) void sendVoicePreview\(\);/);
  const bar = fnSource(rooms, "showRecordingBar");
  assert.match(bar, /`Audio ready • \$\{mmss\(/);
  assert.match(bar, /`Recording\.\.\. \$\{mmss\(voiceRecordedSeconds\)\} \/ \$\{mmss\(onchainVoiceMaxSeconds\(\)\)\}`/);
  assert.match(bar, /state === "recording" \? "Stop Recording" : "Send Voice Message"/);
  assert.match(rooms, /if \(deps\.isChattingBalanceZero\?\.\(\)\) \{\s*deps\.showFundingGate\?\.\(\);/);
});

let failed = 0;
for (const [name, run] of tests) {
  try { await run(); console.log(`ok - ${name}`); } catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log(`ios 5d533a44 4b37172c: ${tests.length} passed`);
