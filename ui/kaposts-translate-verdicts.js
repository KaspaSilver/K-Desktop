// Translate's remembered answers (audit 2026-11-29). A post the service will never translate for
// this reader - already in their language, a pair it doesn't serve - is remembered per post and
// language, so the offer stops appearing for good (ui/kaposts.js rememberTerminalVerdict). Only an
// answer that is really final is kept: a timeout (408), being asked to slow down (429) or a server
// fault (5xx) is worth another tap, and an edited post is a new text with its own answer. Pure, so
// tools/test-audit-2026-11-29-posts.mjs runs it without the app.

/** Whether an HTTP error from the service is its final word on this text: a 4xx other than 408
 *  Request Timeout and 429 Too Many Requests. 5xx and the rest are worth another tap. */
export function translationHttpStatusIsFinal(status) {
  const code = Number(status) || 0;
  if (code < 400 || code >= 500) return false;
  return code !== 408 && code !== 429;
}

/** A reason saved by older builds that was really a timeout or a rate limit: dropped on load, so
 *  those posts offer Translate again. */
export function verdictReasonIsRetryable(reason) {
  return /\b(408|429)\b|too many requests|rate.?limit|timed? ?out/i.test(String(reason || ""));
}

/** The remembered answers less the retryable ones older builds kept. */
export function withoutRetryableVerdicts(verdicts) {
  if (!verdicts || typeof verdicts !== "object") return {};
  return Object.fromEntries(Object.entries(verdicts).filter(([, reason]) => !verdictReasonIsRetryable(reason)));
}

/** The key a verdict is filed under: the post's transaction id and the reader's language, plus the
 *  text's hash once the post was edited (the answer was about the text before the edit). A post
 *  with no transaction id yet has none: its verdict stays in memory. */
export function translationVerdictKey(post, language, hash) {
  const remoteId = String(post?.remoteId || "");
  if (!/^[0-9a-f]{64}$/i.test(remoteId)) return null;
  const txId = remoteId.toLowerCase();
  const edited = post?.editedAt && typeof hash === "function" ? `#${hash(String(post.text || ""))}` : "";
  return `${txId}${edited}:${language}`;
}

/** Whether a translation is the same words as the text (K 712ac6ae PostTranslationService.wordsOnly): a language the server
 *  doesn't know (Latin) comes back as it was, under a guessed source, and "Translated from Romanian" over the same words
 *  looked broken. Letters and digits alone: it can drop an emoji or a space. */
export function sameWords(a, b) {
  const words = (text) => String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return words(a) === words(b);
}
