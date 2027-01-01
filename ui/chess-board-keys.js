// The chess boards by keyboard and for a screen reader (audit 2027-01-01): each square says its name and what stands on
// it, the board is one Tab stop, the arrows move between squares, Enter or Space is the click.
import { pieceName } from "../engine/chess.js";

/** "e4, white pawn, can move here" */
export function squareLabel(square, piece, { selected = false, legal = false } = {}) {
  const name = `${String.fromCharCode(97 + square.file)}${square.rank + 1}`;
  return [name, piece ? `${piece.color} ${String(pieceName(piece.type)).toLowerCase()}` : "empty",
    selected ? "selected" : "", legal ? "can move here" : ""].filter(Boolean).join(", ");
}

/** The attributes of one square, for a board made of text. `first`: the square Tab lands on. */
export function squareAttributes(square, piece, { first = false, ...state } = {}) {
  return `role="button" tabindex="${first ? 0 : -1}" data-board-square="${square.file},${square.rank}" aria-label="${squareLabel(square, piece, state)}"`;
}

const ARROWS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };

/** Draws the board (`draw`) and puts the keyboard back on the square it was on. */
export function keepBoardFocus(root, draw) {
  const at = document.activeElement?.closest?.("[data-board-square]");
  const square = at && root?.contains(at) ? at.dataset.boardSquare : "";
  draw();
  if (square) focusSquare(root.querySelector(`[data-board-square="${square}"]`));
}

function focusSquare(next) {
  if (!next) return;
  for (const other of next.parentElement.querySelectorAll('[data-board-square][tabindex="0"]')) other.tabIndex = -1;
  next.tabIndex = 0;
  next.focus({ preventScroll: true });
}

/** Arrows, Enter and Space for every board inside `root` (squares in reading order, eight to a row). */
export function wireBoardKeys(root) {
  root?.addEventListener("keydown", (event) => {
    const square = event.target.closest?.("[data-board-square]");
    if (!square || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      square.click();
      return;
    }
    const step = ARROWS[event.key];
    if (!step) return;
    event.preventDefault();
    const squares = [...square.parentElement.querySelectorAll("[data-board-square]")];
    const index = squares.indexOf(square);
    if (Math.abs(step) === 1 && Math.floor(index / 8) !== Math.floor((index + step) / 8)) return; // not round the edge
    focusSquare(squares[index + step]);
  });
}
