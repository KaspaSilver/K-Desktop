// A date as K's SwiftUI `.formatted(.dateTime…)` says it: in English the time follows " at ", where Intl puts a comma
// ("Dec 18 at 3:45 PM", "Dec 18, 2026 at 7:00 PM"; audit 2026-12-18). Other languages read as Intl has them.
export function kDateText(ms, options, locale = undefined) {
  const format = new Intl.DateTimeFormat(locale, options);
  const date = new Date(ms);
  if (!/^en\b/i.test(format.resolvedOptions().locale)) return format.format(date);
  const parts = format.formatToParts(date);
  return parts.map((part, index) => (part.type === "literal" && parts[index + 1]?.type === "hour" && /^,\s*$/.test(part.value) ? " at " : part.value)).join("");
}
