// What's finished but not offered yet: every push goes live (owner, 2026-12-03, about multisig), and no real Kaspa has
// been through these. True brings one to everybody; the dev server always has them, so K's changes are still ported and
// tested. Until then nothing of one shows or runs; a gift's note from another device is still kept for later. Multisig's is
// in multisig-screens.js.
const OFFERED = Object.freeze({ gifts: false, covenants: false, invites: false });
export const isOffered = (feature) => OFFERED[feature] === true || import.meta.env?.DEV === true;
