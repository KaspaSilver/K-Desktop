// What kind of account this is (K 5.6 8004db51 AccountKind, owner 2026-12-16; Chat Only from K 5.7 d36810a1, owner 2026-12-31),
// picked when it's made or imported and changed in Settings > Appearance > Account Type. The words say nothing of it: the same
// ones imported again can be another kind.
//   social      everything: chats, posts, rooms, games, the whole wallet. Shown as All Features.
//   chatOnly    chats alone: private, group and public chats and bots, on one Chatting Address, with Kaspa and Kaspa Gifts to
//               send. No Posts, Arcade, Websites, Wallet, kUSDT, other addresses or notifications screen.
//   walletOnly  the wallet alone: its own dock, nothing social read, shown or pushed. Its first address (the Chatting
//               Address of a social account) is just its Main Address.

const KEYS = Object.freeze({ walletOnly: "kachat-wallet-only-accounts-v1", chatOnly: "kachat-chat-only-accounts-v1" });

/** The three, All Features first: what each is called, what it has, and its picture (K AccountKind title, summary, icon). */
export const ACCOUNT_KINDS = Object.freeze([
  { id: "social", title: "All Features", summary: "Everything in K: chats, posts, public chats, games and your wallet.",
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/></svg>' },
  { id: "chatOnly", title: "Chat Only", summary: "Private, group and public chats. Send Kaspa and gifts to anyone you chat with.",
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4.5h10A2.5 2.5 0 0 1 16.5 7v3.5A2.5 2.5 0 0 1 14 13H8.5L5 16v-3H4a2.5 2.5 0 0 1-2.5-2.5V7A2.5 2.5 0 0 1 4 4.5Z"/><path d="M19.5 9H20a2.5 2.5 0 0 1 2.5 2.5V15a2.5 2.5 0 0 1-2.5 2.5h-1v3l-3.5-3H11a2.5 2.5 0 0 1-2-1"/></svg>' },
  { id: "walletOnly", title: "Wallet Only", summary: "Just your Kaspa and usernames. No chats, posts or anything else social.",
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5h14.5A2 2 0 0 1 20.5 9.5v8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2H17"/><circle cx="16.5" cy="13.5" r="1.2"/></svg>' },
]);
export function accountKindTitle(kind) { return ACCOUNT_KINDS.find((k) => k.id === kind)?.title || ACCOUNT_KINDS[0].title; }
/** What "Switch to ...?" says under it (K SettingsView.kindNote). */
export function accountKindSwitchNote(kind) {
  if (kind === "chatOnly") return "Posts, Arcade, Websites, your Wallet and your other addresses are hidden. Kaspa on them stays where it is.";
  if (kind === "walletOnly") return "Chats, posts and public chats are hidden and stop notifying you. Your Kaspa stays where it is.";
  return ACCOUNT_KINDS[0].summary;
}
/** What a link or a notification to something this kind doesn't have says (K AccountKind.sayNotHere). */
export function notOnThisAccountText(kind) {
  return `This account is ${kind === "walletOnly" ? "wallet" : "chat"} only, so it can't open that.`;
}

/** A wallet-only account's dock (K AppTab.walletOnlyDock): Wallet in the middle. */
export const WALLET_ONLY_DOCK = Object.freeze(["kachat-names", "address-book", "wallet", "notifications", "settings"]);
/** A chat-only account's (K AppTab.chatOnlyDock): Chats in the middle, Settings and Profile an item each, no notifications. */
export const CHAT_ONLY_DOCK = Object.freeze(["kachat-names", "address-book", "chats", "settings", "profile"]);
/** The same on a computer's left side: what you land on first, you and Settings at the foot, as on every account's. */
export const CHAT_ONLY_RAIL = Object.freeze(["chats", "address-book", "kachat-names", "profile", "settings"]);
/** The screens a wallet-only account doesn't have (K AppTab.onThisAccount: nil). */
const SOCIAL_TABS = new Set(["chats", "broadcasts", "kaposts", "hub", "chess", "leaderboard", "apps", "kasshi"]);
/** And the ones a chat-only account doesn't. */
const NOT_CHAT_TABS = new Set(["wallet", "portfolio", "cold-storage", "covenants", "swaps", "kas-price", "kaposts", "hub", "chess", "leaderboard", "apps", "kasshi"]);

function savedList(kind, storage) {
  try {
    const list = JSON.parse(storage?.getItem(KEYS[kind]) || "[]");
    return new Set(Array.isArray(list) ? list.map((a) => String(a).toLowerCase()) : []);
  } catch { return new Set(); }
}
/** Every saved wallet-only account, lowercased, both networks' spellings. */
export function walletOnlyAccounts(storage = globalThis.localStorage) { return savedList("walletOnly", storage); }
/** Every saved chat-only account. */
export function chatOnlyAccounts(storage = globalThis.localStorage) { return savedList("chatOnly", storage); }
/** The kind of `address` (any of its spellings, `variants(address)`): "social", "chatOnly" or "walletOnly". */
export function accountKindOf(address, { storage = globalThis.localStorage, variants = (a) => [a] } = {}) {
  if (!address) return "social";
  const names = variants(address).map((a) => String(a).toLowerCase());
  for (const kind of ["walletOnly", "chatOnly"]) {
    const saved = savedList(kind, storage);
    if (names.some((a) => saved.has(a))) return kind;
  }
  return "social";
}
/** Whether `address` is a wallet-only account. */
export function isWalletOnlyAccount(address, options = {}) { return accountKindOf(address, options) === "walletOnly"; }
/** Kept before the account goes live: its dock is built from it. */
export function setAccountKind(address, kind, { storage = globalThis.localStorage, variants = (a) => [a] } = {}) {
  if (!address) return;
  const names = variants(address).map((a) => String(a).toLowerCase());
  for (const of of ["walletOnly", "chatOnly"]) {
    const saved = savedList(of, storage);
    for (const name of names) { if (of === kind) saved.add(name); else saved.delete(name); }
    try {
      if (saved.size) storage?.setItem(KEYS[of], JSON.stringify([...saved].sort()));
      else storage?.removeItem(KEYS[of]);
    } catch { /* best-effort */ }
  }
}

/** Where a screen goes on a wallet-only account: Settings has what Profile had; null for what it doesn't have. */
export function walletOnlyTabFor(tab) { return tabOnKind("walletOnly", tab); }
/** Where a screen goes on an account of `kind`, null for what it doesn't have (K AppTab.onThisAccount). A wallet-only one's
 *  Settings has what Profile had; a chat-only one has Chats for what a notifications screen would list. */
export function tabOnKind(kind, tab) {
  if (kind === "walletOnly") {
    if (SOCIAL_TABS.has(tab)) return null;
    return tab === "profile" ? "settings" : tab;
  }
  if (kind === "chatOnly") {
    if (NOT_CHAT_TABS.has(tab)) return null;
    return tab === "notifications" ? "chats" : tab;
  }
  return tab;
}
/** The screen an account of `kind` opens on (K AppTab.landing). */
export function landingTab(kind) { return kind === "walletOnly" ? "wallet" : "chats"; }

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

/** What a chat-only account reads in place of a text naming a place it doesn't have (K WalletOnly.chatWords). */
const CHAT_PHRASES = [
  ["You'll find it again in Wallet > Covenants > Kaspa Gifts.", "You'll find it again in Profile > Kaspa Gifts."],
  ["Send Kaspa, kUSDT or a Kaspa Gift.", "Send Kaspa or a Kaspa Gift."],
  ["Your messages and posts come from it, so people know it's you.", "Your messages come from it, so people know it's you."],
  ["Keep only what you need for chatting here, and the rest on your other addresses in Wallet.", "Keep only what you need for chatting and gifts here."],
  ["Your names are in Wallet > Your Usernames.", "Your names are in Usernames, under Your Names."],
];
export function chatOnlyWords(text) {
  let out = String(text ?? "");
  for (const [from, to] of CHAT_PHRASES) if (out.includes(from)) out = out.split(from).join(to);
  return out;
}

/** Keeps the page's words in step while a wallet-only or chat-only account is open: on a wallet-only one every text and label
 *  naming the Chatting Address reads Main Address (K accountWord everywhere). `kind()`: the open account's. Returns a stop
 *  function. */
export function watchAccountWords(root = globalThis.document?.body, kind = () => "social") {
  if (!root || typeof MutationObserver === "undefined") return () => {};
  const ATTRS = ["aria-label", "title", "placeholder"];
  let words = walletOnlyWords;
  const isOn = () => { const now = kind(); words = now === "chatOnly" ? chatOnlyWords : walletOnlyWords; return now !== "social"; };
  const fixText = (node) => {
    const was = node.nodeValue;
    if (!was || was.length < 12) return;
    const now = words(was);
    if (now !== was) node.nodeValue = now;
  };
  const fixElement = (el) => {
    for (const name of ATTRS) {
      const was = el.getAttribute?.(name);
      if (!was || was.length < 12) continue;
      const now = words(was);
      if (now !== was) el.setAttribute(name, now);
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
