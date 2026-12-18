// What kind of account this is (K 5.6 8004db51 AccountKind, owner 2026-12-16), picked when it's made or imported. The words
// say nothing of it: the same ones imported again can be the other kind.
//   social      everything: chats, posts, rooms, games.
//   walletOnly  the wallet alone: its own dock, nothing social read, shown or pushed. Its first address (the Chatting
//               Address of a social account) is just its Main Address.

const KEY = "kachat-wallet-only-accounts-v1";

/** A wallet-only account's dock (K AppTab.walletOnlyDock): Wallet in the middle. */
export const WALLET_ONLY_DOCK = Object.freeze(["kachat-names", "address-book", "wallet", "notifications", "settings"]);
/** The screens a wallet-only account doesn't have (K AppTab.onWalletOnly: nil). */
const SOCIAL_TABS = new Set(["chats", "broadcasts", "kaposts", "hub", "chess", "leaderboard", "apps", "kasshi"]);

/** Every saved wallet-only account, lowercased, both networks' spellings. */
export function walletOnlyAccounts(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(KEY) || "[]");
    return new Set(Array.isArray(list) ? list.map((a) => String(a).toLowerCase()) : []);
  } catch { return new Set(); }
}
/** Whether `address` (any of its spellings, `variants(address)`) is a wallet-only account. */
export function isWalletOnlyAccount(address, { storage = globalThis.localStorage, variants = (a) => [a] } = {}) {
  if (!address) return false;
  const saved = walletOnlyAccounts(storage);
  return variants(address).some((a) => saved.has(String(a).toLowerCase()));
}
/** Kept before the account goes live: its dock is built from it. */
export function setAccountKind(address, kind, { storage = globalThis.localStorage, variants = (a) => [a] } = {}) {
  if (!address) return;
  const saved = walletOnlyAccounts(storage);
  for (const a of variants(address)) {
    const key = String(a).toLowerCase();
    if (kind === "walletOnly") saved.add(key); else saved.delete(key);
  }
  try {
    if (saved.size) storage?.setItem(KEY, JSON.stringify([...saved].sort()));
    else storage?.removeItem(KEY);
  } catch { /* best-effort */ }
}

/** Where a screen goes on a wallet-only account: Settings has what Profile had; null for what it doesn't have. */
export function walletOnlyTabFor(tab) {
  if (SOCIAL_TABS.has(tab)) return null;
  if (tab === "profile") return "settings";
  return tab;
}

/** What a wallet-only account reads in place of a text about the Chatting Address (K WalletOnly.word): the address
 *  is its Main Address. Whole phrases first, then the name alone. */
const PHRASES = [
  ["Generate one below to start sending payments from a separate address than the one you chat from.", "Add one below to receive and send from another address."],
  ["Your Chatting Address shows your .kachat name and identity: whoever pays here can see it's you.", "Your Main Address can show your username: whoever pays here can see it's you."],
  ["This is the public half of your chatting address. It identifies you and cannot spend anything.", "This is the public half of your Main Address. It cannot spend anything."],
  ["Your wallet, your chatting address and your messages all come from them.", "All of your addresses come from them."],
  ["Use for chatting and acquiring usernames.", "Use it for Kaspa, kUSDT and your usernames."],
  ["Signs out of this account. Wallet and message data stay on this device.", "Signs out of this account. Its data stays on this device."],
  [", and pays for your first messages", ""],
];
export function walletOnlyWords(text) {
  let out = String(text ?? "");
  if (!/chatting address/i.test(out) && !PHRASES.some(([from]) => out.includes(from))) return out;
  for (const [from, to] of PHRASES) out = out.split(from).join(to);
  return out.replace(/Chatting Address/g, "Main Address").replace(/chatting address/g, "Main Address").replace(/Chatting address/g, "Main Address");
}

/** Keeps the page's words in step while a wallet-only account is open: every text and label naming the Chatting Address
 *  reads Main Address (K accountWord everywhere). Returns a stop function. */
export function watchWalletOnlyWords(root = globalThis.document?.body, isOn = () => true) {
  if (!root || typeof MutationObserver === "undefined") return () => {};
  const ATTRS = ["aria-label", "title", "placeholder"];
  const fixText = (node) => {
    const was = node.nodeValue;
    if (!was || !/hatting address|for your first messages/.test(was)) return;
    const now = walletOnlyWords(was);
    if (now !== was) node.nodeValue = now;
  };
  const fixElement = (el) => {
    for (const name of ATTRS) {
      const was = el.getAttribute?.(name);
      if (was && /hatting address/.test(was)) el.setAttribute(name, walletOnlyWords(was));
    }
  };
  const sweep = (node) => {
    if (!isOn()) return;
    if (node.nodeType === 3) { fixText(node); return; }
    if (node.nodeType !== 1) return;
    fixElement(node);
    const walker = node.ownerDocument.createTreeWalker(node, 5 /* elements and text */);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { if (n.nodeType === 3) fixText(n); else fixElement(n); }
  };
  const observer = new MutationObserver((changes) => {
    if (!isOn()) return;
    for (const change of changes) {
      if (change.type === "characterData") fixText(change.target);
      else if (change.type === "attributes") fixElement(change.target);
      else change.addedNodes.forEach(sweep);
    }
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  sweep(root);
  return () => observer.disconnect();
}
