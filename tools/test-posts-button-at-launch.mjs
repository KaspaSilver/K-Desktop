// Owner, 2026-12-30: K opened straight on Posts had no Post Actions button until a post, a profile or a feed was picked.
//
//   node tools/test-posts-button-at-launch.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../ui/kaposts.js", import.meta.url), "utf8");
const fn = (name) => { const i = source.search(new RegExp(`^(export )?function ${name}\\(`, "m")); assert.ok(i >= 0, name); return source.slice(i, source.indexOf("\n}\n", i) + 2); };

const button = { hidden: false };
const box = { feedEl: undefined, on: true, document: { querySelector: () => button }, postsFeatureOn: () => box.on };
vm.createContext(box);
vm.runInContext(fn("syncComposeButton"), box);
box.syncComposeButton();
assert.equal(button.hidden, true, "Posts still starting");
box.feedEl = { hidden: false }; box.syncComposeButton();
assert.equal(button.hidden, false, "the feed is up");
box.feedEl.hidden = true; box.syncComposeButton();
assert.equal(button.hidden, true, "a thread or a profile is over it");
box.feedEl.hidden = false; box.on = false; box.syncComposeButton();
assert.equal(button.hidden, true, "a wallet-only account has no Posts");

const init = fn("initKaPosts");
assert.ok(init.indexOf("  syncComposeButton();") > init.indexOf('feedEl = document.querySelector("[data-kaposts-feed]")'), "shown once the feed is known");
assert.match(fn("refreshKaPostsFeed"), /if \(!deps\)[^\n]*\n\s*syncComposeButton\(\);/, "and each time the tab opens");
console.log("Posts button at launch: 6 passed");
