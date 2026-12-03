// A chart's card: what it is and its figure, the move over the range its chart is on, and the line itself,
// the whole width; a click opens the full chart (K a512e744 TrendCard, owner 2026-12-02). Wallet's Kaspa
// price and Portfolio's Value.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const TREND_WIDTH = 400;
export const TREND_HEIGHT = 60;

/** The line's points in the card's box, from `[[ms, value], ...]`: time across, value up. A value that
 *  never moved is a line through the middle, not along the bottom. */
export function trendPoints(points, width = TREND_WIDTH, height = TREND_HEIGHT, inset = 2) {
  if (!points?.length) return [];
  const values = points.map((p) => p[1]);
  const low = Math.min(...values), high = Math.max(...values);
  const start = points[0][0], duration = Math.max(points[points.length - 1][0] - start, 1);
  const room = Math.max(height - inset * 2, 1);
  return points.map(([time, value]) => [
    Math.round((width * (time - start) / duration) * 10) / 10,
    Math.round((inset + room * (high === low ? 0.5 : 1 - (value - low) / (high - low))) * 10) / 10,
  ]);
}
function trendSvg(points, title) {
  // its own per card: a gradient taken from a hidden screen's copy draws nothing
  const fill = `trend-fill-${String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const line = trendPoints(points).map(([x, y]) => `${x} ${y}`).join(" L");
  return `<svg class="trend-card-line" viewBox="0 0 ${TREND_WIDTH} ${TREND_HEIGHT}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${fill}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--kaspa)" stop-opacity=".28"/><stop offset="1" stop-color="var(--kaspa)" stop-opacity=".02"/></linearGradient></defs>
      <path d="M${line} L${TREND_WIDTH} ${TREND_HEIGHT} L0 ${TREND_HEIGHT} Z" fill="url(#${fill})"/>
      <path d="M${line}" fill="none" stroke="var(--kaspa)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
}
/** `attrs`: what makes it clickable. `icon`: markup. `placeholder`: in the line's place while there's too
 *  little to draw; none, and it's still loading. */
export function trendCardHtml({ attrs = "", icon, title, value, changePercent = null, rangeLabel = "", points = [], placeholder = "" }) {
  const up = (changePercent ?? 0) >= 0;
  return `<button class="trend-card" type="button" ${attrs}>
      <span class="trend-card-head">
        <span class="trend-card-icon" aria-hidden="true">${icon}</span>
        <span class="trend-card-title">${esc(title)}</span>
        <span class="trend-card-figures">
          <span class="trend-card-value">${esc(value)}</span>
          ${changePercent == null ? "" : `<span class="trend-card-change ${up ? "gain" : "loss"}">${up ? "↑" : "↓"} ${Math.abs(changePercent).toFixed(2)}% <em>${esc(rangeLabel)}</em></span>`}
        </span>
        <svg class="trend-card-chevron" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5l5 5-5 5"/></svg>
      </span>
      <span class="trend-card-chart">${points.length >= 2 ? trendSvg(points, title) : placeholder ? `<span class="trend-card-note">${esc(placeholder)}</span>` : '<span class="initial-sync-spinner" aria-hidden="true"></span>'}</span>
    </button>`;
}
