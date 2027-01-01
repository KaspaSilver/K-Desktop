// Your own edits on their way out, in private chats and groups (K 734f65fe OutgoingEdits, audit 2026-12-31 M1). One that never
// left goes back to what the message read before it, and its text waits here for Retry, as in public chats.
//
// An edit is stored as { text, at, status? }: no status once it went, "pending" on its way, "unconfirmed" when it may have gone.

/** @param startedAt when this page opened: an edit left "pending" from before it was cut off by K closing. */
export function createOutgoingEdits({ startedAt = Date.now() } = {}) {
  const failed = new Map();   // key -> the failed edit's text
  const current = new Map();  // key -> the try that counts: a later edit of the same message takes over
  const settled = new Map();  // key -> what the message read before the tries still going out (null: never edited)
  return {
    failedText: (key) => failed.get(key) ?? null,
    isSending: (key) => current.has(key),
    clear() { failed.clear(); current.clear(); settled.clear(); },
    begin(key, at, shown) {
      failed.delete(key);
      current.set(key, at);
      if (!settled.has(key)) settled.set(key, shown || null);
    },
    /** It went, or may have: what a later try goes back to. */
    went(key, edit, at) {
      if (current.get(key) === at) { current.delete(key); settled.delete(key); } else settled.set(key, edit);
    },
    /** It never left. `goesBack` with what the message goes back to, when no later edit of it is on its way. */
    neverLeft(key, text, at) {
      if (current.get(key) !== at) return { goesBack: false, to: null };
      const to = settled.get(key) ?? null;
      current.delete(key);
      settled.delete(key);
      failed.set(key, text);
      return { goesBack: true, to };
    },
    /** A stored edit as it's to be shown. One an older build left as failed never reached anybody: none. One still "pending" with
     *  no try of it here was cut off: it may have gone. */
    asRead(key, edit) {
      if (!edit || typeof edit !== "object" || edit.status === "failed") return null;
      if (edit.status === "pending" && !current.has(key) && Number(edit.at || 0) < startedAt) return { ...edit, status: "unconfirmed" };
      return edit;
    },
  };
}

/** Whether the network's own copy of an edit settles the one held: the same words, still waiting to hear. */
export function settlesEdit(held, text) {
  return Boolean(held?.status && held.status !== "failed" && held.text === text);
}
