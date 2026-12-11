// An import's Change Chatting Address in the Setup Guide (K WelcomeGuideView.changeChattingAddressLink): a small icon
// beside its words. Its rules were the Fund step's (.setup-funding), gone since K 824a30bb, which left the icon
// unsized and filled: a big black box over the link (owner 2026-12-10).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../ui/setup-guide.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
assert.match(app, /pickerBtn\.className = "linklike-button setup-funding-link"/);
assert.match(css, /\.setup-guide-modal \.setup-funding-link \{[^}]*display: inline-flex/);
assert.match(css, /\.setup-guide-modal \.setup-funding-link svg \{[^}]*width: 18px; height: 18px; fill: none; stroke: currentColor/);
console.log("setup change-address icon ok");
