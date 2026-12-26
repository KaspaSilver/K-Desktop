// A KaPlay arcade game's mark (K 518fdc8c ArcadeGameIcon): Snake's symbol, 2048 as the number
// itself (owner, 2026-11-24) and a piece of Blocks. Shared by KaPlay's cards (ui/chess-tournaments.js, ui/arcade.js) and
// KaPost's challenge card (ui/kaposts.js). Styled in ui/arcade.css (.arcade-icon-*), which
// ui/arcade.js loads; the icon inherits `color`.

const SNAKE_SVG = `<svg class="arcade-icon-snake" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 17.5c0 2 1.6 3 3.5 3s3.5-1.3 3.5-3.2V8.2C10.5 6.4 11.9 5 13.7 5s3.2 1.4 3.2 3.2v.6"/><path d="M16.9 8.8c0 1.4 1.2 2.4 2.6 2.4"/><circle cx="19.6" cy="11.4" r="1.4" fill="currentColor" stroke="none"/><path d="M3.5 17.5V14"/></svg>`;

const BLOCKS_SVG = `<svg class="arcade-icon-blocks" viewBox="0 0 24 24" aria-hidden="true"><rect x="8.4" y="4" width="7.2" height="7.2" rx="1.9"/><rect x=".8" y="12.4" width="7.2" height="7.2" rx="1.9"/><rect x="8.4" y="12.4" width="7.2" height="7.2" rx="1.9"/><rect x="16" y="12.4" width="7.2" height="7.2" rx="1.9"/></svg>`;

/** Chess' own mark, a rook and a knight (K ChessTabIcon): in Arcade, a chat's + panel and its header. */
export const CHESS_ICON_HTML = `<span class="chess-tab-glyph" aria-hidden="true">♜\uFE0E♞\uFE0E</span>`;

/** The game's icon as HTML. */
export function arcadeIconHtml(game) {
  if (game === "2048") return `<span class="arcade-icon-2048" aria-hidden="true">2048</span>`;
  if (game === "blocks") return BLOCKS_SVG;
  return SNAKE_SVG;
}
