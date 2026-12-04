// What's finished but not offered yet: every push goes live (owner, 2026-12-03, about multisig), and no real Kaspa has
// been through these. True brings one to everybody; the dev server always has them, so K's changes are still ported and
// tested. Whoever already has a gift or a covenant on this device keeps all of it. Multisig's is in multisig-screens.js.
const OFFERED = Object.freeze({ gifts: false, covenants: false });
export const isOffered = (feature) => OFFERED[feature] === true || import.meta.env?.DEV === true;
