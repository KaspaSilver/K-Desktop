// The address a coin sits on, for coins a node lists without one (K 03fbc59c UTXOsByAddress): matched by its script to the
// addresses that were asked, so its Kaspa isn't left out of a balance.

/** A coin's script as hex, whatever form it came in: `{ version, script }`, or the version's 4 digits with the script. */
function scriptHexOf(entry) {
  const spk = entry?.scriptPublicKey ?? entry?.entry?.scriptPublicKey ?? entry?.utxoEntry?.scriptPublicKey;
  if (typeof spk === "string") return spk.slice(4).toLowerCase();
  return String(spk?.script ?? spk?.scriptPublicKey ?? "").toLowerCase();
}

/** `(entry) => address`: the node's own answer when it names one of `asked`'s form, else the asked address with that
 *  script, else "". */
export function coinAddressFinder(kaspa, asked) {
  let byScript = null;
  return (entry) => {
    const named = String(entry?.address ?? entry?.entry?.address ?? entry?.utxoEntry?.address ?? "");
    if (named) return named;
    if (!byScript) {
      byScript = new Map();
      for (const address of asked || []) {
        try {
          const spk = kaspa.payToAddressScript(String(address));
          const script = String(typeof spk === "string" ? spk.slice(4) : spk?.script ?? "").toLowerCase();
          if (script && !byScript.has(script)) byScript.set(script, String(address));
        } catch { /* not an address: matches nothing */ }
      }
    }
    return byScript.get(scriptHexOf(entry)) || "";
  };
}
