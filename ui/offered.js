// What's finished but not offered yet: every push goes live (owner, 2026-12-03, about multisig), and no real Kaspa has
// been through these. True brings one to everybody; the dev server always has them, so K's changes are still ported and
// tested. Until then nothing of one shows or runs; a gift's note from another device is still kept for later. Multisig's is
// in multisig-screens.js.
// Cold Storage (owner, 2026-12-05: "direct people to download the mobile version of K"): its screen sends people to K on
// their phone; its code stays, in case someone asks for it back.
// Gifts, Covenants (its Coming soon) and Invites as K shows them (owner, 2026-12-05: "make sure everything is matching iOS now").
const OFFERED = Object.freeze({ gifts: true, covenants: true, invites: true, coldStorage: false });
export const isOffered = (feature) => OFFERED[feature] === true || import.meta.env?.DEV === true;
