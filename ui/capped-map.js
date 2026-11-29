// A session-long cache that can't grow for the whole run (audit 2026-11-29): past `max` entries
// the oldest set goes. Maps keep insertion order, so setting a key again moves it to the newest.
// Pure, so tools/test-audit-2026-11-29-posts.mjs runs it without the app.

export const SESSION_CACHE_MAX = 500;

/** `map.set(key, value)`, then the oldest entries out past `max`. Returns the map. */
export function setCapped(map, key, value, max = SESSION_CACHE_MAX) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  const limit = Math.max(1, Math.floor(Number(max) || SESSION_CACHE_MAX));
  while (map.size > limit) map.delete(map.keys().next().value);
  return map;
}
