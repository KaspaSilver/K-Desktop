// K's filled SF Symbols for a vault's step marks and Receive notes (checkmark.circle.fill, xmark.circle.fill,
// questionmark.circle.fill, info.circle.fill, xmark.octagon.fill): the shape in the colour, the glyph cut out in the
// background's (audit 2026-12-18: Desktop drew them as outlines). Inline styles, as the screens' CSS strokes every svg.
const filled = (shape, glyph) => `<svg viewBox="0 0 24 24" aria-hidden="true" class="filled-mark">${shape.replace("/>", ' style="fill:currentColor;stroke:none"/>')}<path d="${glyph}" style="fill:none;stroke:var(--bg, #000);stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round"/></svg>`;
const disc = '<circle cx="12" cy="12" r="10"/>';
export const FILLED_MARKS = {
  check: filled(disc, "m7.6 12.4 3 3 5.8-6"),
  x: filled(disc, "m8.6 8.6 6.8 6.8M15.4 8.6l-6.8 6.8"),
  question: filled(disc, "M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.4v.6M12 17.1v.1"),
  info: filled(disc, "M12 11v5.6M12 7.7v.1"),
  exclamation: filled(disc, "M12 7v6.2M12 16.6v.1"),
  down: filled(disc, "M12 6.8v10M7.8 12.8l4.2 4.2 4.2-4.2"),
  up: filled(disc, "M12 17.2v-10M7.8 11.2 12 7l4.2 4.2"),
  hourglass: filled(disc, "M8.6 7h6.8M8.6 17h6.8M9.4 7c0 3 5.2 3.4 5.2 5s-5.2 2-5.2 5M14.6 7c0 3-5.2 3.4-5.2 5s5.2 2 5.2 5"),
  swap: filled(disc, "M7.4 9.6h9.2M13.8 6.8l2.8 2.8-2.8 2.8M16.6 14.4H7.4M10.2 11.6l-2.8 2.8 2.8 2.8"),
  octagonX: filled('<path d="M8 2.5h8L21.5 8v8L16 21.5H8L2.5 16V8z"/>', "m9 9 6 6M15 9l-6 6"),
};
