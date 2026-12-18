// The 5.6 beta runs on Testnet only (owner, 2026-12-18): branch 5.6, beta.kdigitalfreedom.app. vite.config.mjs sets
// __K_TESTNET_ONLY__, engine/network.js then reads Testnet whatever Settings says and the switch can't change it, and
// Settings says why. When 5.6 goes live, TESTNET_ONLY in vite.config.mjs goes to false and the first check below with it.
//   node tools/test-beta-testnet-only.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const vite = read("../vite.config.mjs");
const network = read("../engine/network.js");
const app = read("../ui/app.js");

assert.match(vite, /const TESTNET_ONLY = true;/, "this branch's builds are Testnet only");
assert.match(vite, /define: \{ __K_TESTNET_ONLY__: JSON\.stringify\(TESTNET_ONLY\) \}/);
assert.match(network, /export const TESTNET_ONLY = typeof __K_TESTNET_ONLY__ !== "undefined" && __K_TESTNET_ONLY__ === true;/);
assert.match(network, /function readStoredNetwork\(\) \{\n\s+if \(TESTNET_ONLY\) return "testnet";/);
assert.match(network, /export function setPreferredNetwork\(network\) \{\n\s+if \(TESTNET_ONLY\) return;/);
assert.match(app, /if \(toggle\) toggle\.disabled = TESTNET_ONLY;/);
assert.match(app, /"This beta of K runs on Testnet only\."/);

// plain node is no such build: mainnet as before
const N = await import("../engine/network.js");
assert.equal(N.TESTNET_ONLY, false);
assert.equal(N.NETWORK, "mainnet");
console.log("beta testnet only: ok");
