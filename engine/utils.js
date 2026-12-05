import { NETWORK_ID, ADDRESS_PREFIX, IS_TESTNET, otherNetworkReason, isValidKaspaAddress, lowercasedKaspaAddress } from "./network.js";
import { kasTextFromSompi } from "./amounts.js";

// The running network (engine/network.js): fixed for the life of the page.
export { NETWORK_ID };

export function stringify(value) {
  try {
    return typeof value === "string"
      ? value
      : JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v, 2);
  } catch {
    return String(value);
  }
}

export function requireKaspa(kaspa) {
  if (!kaspa) throw new Error("Load Rusty Kaspa WASM first.");
}

export function validatePrivateKeyHex(hex) {
  const clean = String(hex || "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error("Private key must be 64 hex characters.");
  }
  return clean;
}

/** A destination on the running network (the name predates testnet support). */
export function validateMainnetAddress(address) {
  const clean = lowercasedKaspaAddress(String(address || "").trim());
  if (!clean.toLowerCase().startsWith(ADDRESS_PREFIX)) {
    // The other network's address names the same key on another chain (IOS-003): say so.
    const reason = otherNetworkReason(clean);
    if (reason) throw new Error(reason);
    throw new Error(IS_TESTNET ? "Destination must be a testnet kaspatest: address." : "Destination must be a mainnet kaspa: address.");
  }
  // every send checks the whole address, not just its prefix (iOS 5.3 sendWithdrawal): a mixed-case
  // or wrong-length one would reach the WASM SDK, which panics on it
  if (!isValidKaspaAddress(clean)) throw new Error("That isn't a valid Kaspa address.");
  return clean;
}

/** Sompi as plain KAS text ("1234.56789012"), exact. Never the SDK's sompiToKaspaString: it groups thousands
 *  ("1,234.56789012"), which no parser here reads back, so any balance of 1,000 KAS or more read as unknown (audit
 *  2026-12-05). `kaspa` is unused, kept for the callers. */
export function sompiToKaspaDisplay(kaspa, totalSompi) {
  return kasTextFromSompi(totalSompi);
}
