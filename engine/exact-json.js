// Exact JSON (they lived in engine/kusdt.js until kUSDT left K with Trestly, K cf8b57dd): parsing that keeps every
// integer of 16 or more digits exact, and a u64 read from a JSON value. Used by engine/payment-notice.js.

const U64_MAX = (1n << 64n) - 1n;

/** The most digits kept as an exact integer: a uint256. Past it the text itself stays. */
const MAX_INTEGER_DIGITS = 78;

function exactInteger(token) {
  const m = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!m) return null;
  const digits = m[2] + (m[3] ?? "");
  const point = m[2].length + (m[4] ? Number(m[4]) : 0);
  const first = digits.search(/[1-9]/);
  if (first < 0) return null; // zero
  if (digits.slice(Math.max(point, 0)).search(/[1-9]/) >= 0) return null; // a fraction
  const count = point - first;
  if (count < 16) return null;
  if (count > MAX_INTEGER_DIGITS) return token;
  return m[1] + digits.slice(first, point).padEnd(count, "0");
}

function quoteLargeIntegers(text) {
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 34) { // a string: to its closing quote, past escapes
      i += 1;
      while (i < text.length && text.charCodeAt(i) !== 34) i += text.charCodeAt(i) === 92 ? 2 : 1;
      i += 1;
    } else if (c === 45 || (c >= 48 && c <= 57)) { // a number, fraction and exponent included
      const start = i;
      i += 1;
      for (; i < text.length; i += 1) {
        const d = text.charCodeAt(i);
        if (!((d >= 48 && d <= 57) || d === 46 || d === 101 || d === 69 || d === 43 || d === 45)) break;
      }
      const exact = exactInteger(text.slice(start, i));
      if (exact !== null) {
        out += `${text.slice(copied, start)}"${exact}"`;
        copied = i;
      }
    } else {
      i += 1;
    }
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/** JSON.parse that keeps every integer of 16 or more digits exact, as a string of digits. */
export function parseExactJson(text) {
  return JSON.parse(quoteLargeIntegers(String(text)));
}

/** A non-negative u64 from a JSON number (a safe integer) or a string of digits; null otherwise
 *  (a Bool, a fraction, a negative, anything bigger than a u64). iOS `KusdtTransfer.number`, a payment notice's amount. */
export function jsonU64(v) {
  if (typeof v === "string") {
    if (!/^[0-9]+$/.test(v)) return null;
    const n = BigInt(v);
    return n <= U64_MAX ? n : null;
  }
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null;
  if (typeof v === "bigint") return v >= 0n && v <= U64_MAX ? v : null;
  return null;
}
