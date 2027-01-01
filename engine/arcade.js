// KaPlay's arcade (K 518fdc8c ArcadeEngines.swift, ARCADE.md): Snake, 2048 and Blocks (K 5f571d4d). Every game is
// seeded and deterministic, so a finished game's stamp (its seed and its moves) replays to the same
// score anywhere: the indexer checks a score by playing it again. Nothing here knows about time or
// the screen: ui/arcade.js drives these engines and draws them. Tests: tools/test-arcade-engines.mjs.

/** The arcade's games (K ArcadeGame), in KaPlay's order. */
export const ARCADE_GAMES = Object.freeze([
  Object.freeze({ id: "snake", title: "Snake", detail: "Eat, grow, don't hit the walls or yourself. Scores go on Kaspa.", blurb: "Eat, grow, don't hit the walls." }),
  Object.freeze({ id: "2048", title: "2048", detail: "Swipe to merge tiles and reach 2048. Scores go on Kaspa.", blurb: "Merge tiles to reach 2048." }),
  Object.freeze({ id: "blocks", title: "Blocks", detail: "Fill rows to clear them, before the stack reaches the top. Scores go on Kaspa.", blurb: "Fill rows to clear them." }),
]);
export function arcadeGame(id) {
  return ARCADE_GAMES.find((game) => game.id === String(id ?? "").toLowerCase()) || null;
}

// --- Chance: SplitMix64 (ARCADE.md §2) -----------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;

/** SplitMix64, the arcade's only source of chance: the same seed gives the same game on any
 *  device and in the indexer. `seed` is a BigInt (or anything BigInt() takes), wrapped to 64 bits. */
export class ArcadeRandom {
  constructor(seed) {
    this.state = BigInt.asUintN(64, BigInt(seed));
  }

  /** The next 64-bit value, a BigInt. */
  next() {
    this.state = (this.state + 0x9E3779B97F4A7C15n) & MASK64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & MASK64;
    return z ^ (z >> 31n);
  }

  /** 0 ..< n (n > 0), as `next() % n`. */
  below(n) {
    return Number(this.next() % BigInt(n));
  }
}

/** A fresh seed for a new game (K ArcadeRandom.newSeed). */
export function newArcadeSeed() {
  const words = new Uint32Array(2);
  globalThis.crypto.getRandomValues(words);
  return (BigInt(words[0]) << 32n) | BigInt(words[1]);
}

/** 16 lowercase hex digits (K ArcadeRandom.hex). */
export function arcadeSeedHex(seed) {
  return BigInt.asUintN(64, BigInt(seed)).toString(16).padStart(16, "0");
}

/** A seed back from its 16 hex digits, or null (K ArcadeRandom.seed(fromHex:)). */
export function arcadeSeedFromHex(text) {
  const value = String(text ?? "");
  if (!/^[0-9a-fA-F]{16}$/.test(value)) return null;
  return BigInt(`0x${value}`);
}

// --- Directions ------------------------------------------------------------------------------------

export const DIRECTIONS = Object.freeze({
  U: Object.freeze({ dx: 0, dy: -1, opposite: "D" }),
  D: Object.freeze({ dx: 0, dy: 1, opposite: "U" }),
  L: Object.freeze({ dx: -1, dy: 0, opposite: "R" }),
  R: Object.freeze({ dx: 1, dy: 0, opposite: "L" }),
});
export const isDirection = (letter) => Object.prototype.hasOwnProperty.call(DIRECTIONS, letter);

// --- Snake (ARCADE.md §3) ------------------------------------------------------------------------

export const SNAKE_WIDTH = 16;
export const SNAKE_HEIGHT = 16;
/** Ticks a replay may run before the stamp counts as invalid. */
export const SNAKE_REPLAY_LIMIT = 1_000_000;

const cellKey = (x, y) => y * SNAKE_WIDTH + x;

/** A 16 by 16 board. The snake starts three long at (6,8), (5,8), (4,8), heading right. Each tick
 *  it takes the turn queued for that tick (if any), moves one cell, and either eats the apple
 *  (grows by one, score +1, a new apple) or moves its tail along. Hitting a wall or its own body
 *  ends the game (the tail cell it is leaving doesn't count, unless it is eating). */
export class SnakeEngine {
  constructor(seed) {
    this.random = new ArcadeRandom(seed);
    this.body = [{ x: 6, y: 8 }, { x: 5, y: 8 }, { x: 4, y: 8 }];
    this.heading = "R";
    this.food = null;
    this.score = 0;
    this.ticks = 0;
    this.isOver = false;
    /** The turns taken: [{ tick, direction }]. */
    this.turns = [];
    this.placeFood();
  }

  get head() { return this.body[0]; }

  /** Whether `direction` would be taken now: not the way it is already going, nor straight back. */
  canTurn(direction) {
    return isDirection(direction) && direction !== this.heading && direction !== DIRECTIONS[this.heading].opposite;
  }

  /** One step. `turn`, if it can be taken, is taken first and recorded. False when the game is
   *  (or just went) over. */
  tick(turn = null) {
    if (this.isOver) return false;
    if (turn && this.canTurn(turn)) {
      this.heading = turn;
      this.turns.push({ tick: this.ticks, direction: turn });
    }
    this.ticks += 1;
    const { dx, dy } = DIRECTIONS[this.heading];
    const next = { x: this.head.x + dx, y: this.head.y + dy };
    const eating = this.food != null && next.x === this.food.x && next.y === this.food.y;
    if (next.x < 0 || next.x >= SNAKE_WIDTH || next.y < 0 || next.y >= SNAKE_HEIGHT) {
      this.isOver = true;
      return false;
    }
    const blocking = eating ? this.body.length : this.body.length - 1;
    for (let index = 0; index < blocking; index += 1) {
      const part = this.body[index];
      if (part.x === next.x && part.y === next.y) {
        this.isOver = true;
        return false;
      }
    }
    this.body.unshift(next);
    if (eating) {
      this.score += 1;
      this.placeFood();
    } else {
      this.body.pop();
    }
    return true;
  }

  /** The apple goes on one of the empty cells, counted row by row from the top left. */
  placeFood() {
    const taken = new Set(this.body.map((part) => cellKey(part.x, part.y)));
    const empty = [];
    for (let y = 0; y < SNAKE_HEIGHT; y += 1) {
      for (let x = 0; x < SNAKE_WIDTH; x += 1) {
        if (!taken.has(cellKey(x, y))) empty.push({ x, y });
      }
    }
    if (!empty.length) {
      this.food = null;
      this.isOver = true;
      return;
    }
    this.food = empty[this.random.below(empty.length)];
  }

  /** The turns as the stamp writes them: "12R 30U" (the tick it was taken on, then the direction). */
  get movesText() {
    return this.turns.map((turn) => `${turn.tick}${turn.direction}`).join(" ");
  }
}

/** Replays a Snake stamp: `{ score, ticks }` it really reaches, or null when the moves don't make a
 *  game (a bad token, ticks not strictly increasing, a turn that is the heading or its opposite, or
 *  no end within SNAKE_REPLAY_LIMIT ticks). */
export function replaySnake(seed, moves) {
  const turns = new Map();
  let lastTick = -1;
  for (const token of String(moves ?? "").split(" ")) {
    if (!token) continue;
    const letter = token.slice(-1);
    const digits = token.slice(0, -1);
    if (!isDirection(letter) || !/^\d+$/.test(digits)) return null;
    const tick = Number(digits);
    if (!Number.isSafeInteger(tick) || tick <= lastTick) return null;
    turns.set(tick, letter);
    lastTick = tick;
  }
  const game = new SnakeEngine(seed);
  while (!game.isOver && game.ticks < SNAKE_REPLAY_LIMIT) {
    const turn = turns.get(game.ticks);
    if (turn) {
      if (!game.canTurn(turn)) return null;
      game.tick(turn);
    } else {
      game.tick();
    }
  }
  return game.isOver ? { score: game.score, ticks: game.ticks } : null;
}

/** How long a Snake step takes: 240 ms, 5 ms less per apple, down to 85 (K SnakePlayView). */
export function snakeStepMs(score) {
  return Math.max(85, 240 - Math.max(0, Number(score) || 0) * 5);
}

// --- 2048 (ARCADE.md §4) -------------------------------------------------------------------------

export const G2048_SIZE = 4;

/** The cells of one line, from the wall the tiles move toward (K Game2048Engine.lineIndices). */
export function lineIndices2048(line, direction) {
  const size = G2048_SIZE;
  const cells = [];
  for (let step = 0; step < size; step += 1) {
    if (direction === "L") cells.push(line * size + step);
    else if (direction === "R") cells.push(line * size + (size - 1 - step));
    else if (direction === "U") cells.push(step * size + line);
    else cells.push((size - 1 - step) * size + line);
  }
  return cells;
}

/** One line, slid toward its start: equal neighbours merge once each, the first pair first.
 *  `{ line, points }`. */
export function slideLine2048(values) {
  const tiles = values.filter((value) => value !== 0);
  const out = [];
  let points = 0;
  let index = 0;
  while (index < tiles.length) {
    if (index + 1 < tiles.length && tiles[index] === tiles[index + 1]) {
      const merged = tiles[index] * 2;
      out.push(merged);
      points += merged;
      index += 2;
    } else {
      out.push(tiles[index]);
      index += 1;
    }
  }
  while (out.length < G2048_SIZE) out.push(0);
  return { line: out, points };
}

/** A 4 by 4 board. Two tiles to start, then one after every move that changes the board: on one
 *  of the empty cells (row by row from the top left), a 4 one time in ten, else a 2. A move that
 *  changes nothing isn't a move. The game is over when no move changes the board. */
export class Game2048Engine {
  constructor(seed) {
    this.random = new ArcadeRandom(seed);
    /** Row by row: tiles[y * 4 + x], 0 for empty. */
    this.tiles = new Array(16).fill(0);
    this.score = 0;
    this.moves = "";
    this.isOver = false;
    /** Where the last tile appeared, for the view's pop. */
    this.lastSpawn = null;
    this.spawn();
    this.spawn();
  }

  get bestTile() { return Math.max(...this.tiles); }

  /** Plays `direction`; false (and nothing recorded) when it changes nothing. */
  move(direction) {
    if (this.isOver || !isDirection(direction)) return false;
    let changed = false;
    let gained = 0;
    for (let line = 0; line < G2048_SIZE; line += 1) {
      const indices = lineIndices2048(line, direction);
      const values = indices.map((index) => this.tiles[index]);
      const { line: merged, points } = slideLine2048(values);
      if (merged.some((value, i) => value !== values[i])) {
        changed = true;
        indices.forEach((index, i) => { this.tiles[index] = merged[i]; });
      }
      gained += points;
    }
    if (!changed) return false;
    this.score += gained;
    this.moves += direction;
    this.spawn();
    if (!this.canMove) this.isOver = true;
    return true;
  }

  get canMove() {
    if (this.tiles.includes(0)) return true;
    for (let y = 0; y < G2048_SIZE; y += 1) {
      for (let x = 0; x < G2048_SIZE; x += 1) {
        const value = this.tiles[y * G2048_SIZE + x];
        if (x + 1 < G2048_SIZE && this.tiles[y * G2048_SIZE + x + 1] === value) return true;
        if (y + 1 < G2048_SIZE && this.tiles[(y + 1) * G2048_SIZE + x] === value) return true;
      }
    }
    return false;
  }

  spawn() {
    const empty = [];
    this.tiles.forEach((value, index) => { if (value === 0) empty.push(index); });
    if (!empty.length) { this.lastSpawn = null; return; }
    const cell = empty[this.random.below(empty.length)];
    this.tiles[cell] = this.random.below(10) === 0 ? 4 : 2;
    this.lastSpawn = cell;
  }
}

/** Replays a 2048 stamp: `{ score, isOver }`, or null when a letter isn't a move or a move changes
 *  nothing (a real game never records one). */
export function replay2048(seed, moves) {
  const game = new Game2048Engine(seed);
  for (const letter of String(moves ?? "")) {
    if (!game.move(letter)) return null;
  }
  return { score: game.score, isOver: game.isOver };
}

// --- Blocks (ARCADE.md §4b) ------------------------------------------------------------------------

export const BLOCKS_WIDTH = 10;
export const BLOCKS_HEIGHT = 18;

/** The four turns of each shape in its own box, each a quarter turn clockwise of the one before:
 *  BLOCKS_SHAPES[kind][rotation] is four [x, y]. */
export const BLOCKS_SHAPES = Object.freeze([
  [4, [[0, 1], [1, 1], [2, 1], [3, 1]]],
  [2, [[0, 0], [1, 0], [0, 1], [1, 1]]],
  [3, [[1, 0], [0, 1], [1, 1], [2, 1]]],
  [3, [[1, 0], [2, 0], [0, 1], [1, 1]]],
  [3, [[0, 0], [1, 0], [1, 1], [2, 1]]],
  [3, [[0, 0], [0, 1], [1, 1], [2, 1]]],
  [3, [[2, 0], [0, 1], [1, 1], [2, 1]]],
].map(([box, cells]) => {
  const turns = [cells];
  for (let i = 1; i < 4; i += 1) turns.push(turns[i - 1].map(([x, y]) => [box - 1 - y, x]));
  return Object.freeze(turns);
}));
const BLOCKS_START_X = [3, 4, 3, 3, 3, 3, 3];
/** Where a turn that doesn't fit is tried next, in this order. */
const BLOCKS_NUDGES = [[0, 0], [-1, 0], [1, 0], [0, -1], [-2, 0], [2, 0]];
/** Points for 1, 2, 3 and 4 rows at once, times the level. */
const BLOCKS_ROW_POINTS = [0, 10, 30, 60, 100];
/** A straight drop in the stamp: one character for the turn and the leftmost column. */
const BLOCKS_DROPS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcd";
/** The stamp has to fit in one transaction: a game this long ends with the piece that reaches it. */
export const BLOCKS_MOVES_LIMIT = 12_000;

/** A board 10 wide and 18 high. Pieces of four squares come one at a time from the top, dealt from
 *  shuffled bags of the seven shapes; a full row goes, and the game ends when a new piece has no
 *  room. Called Blocks, never by the well-known trademark (owner, 2026-12-25). Time isn't part of
 *  it: the screen decides when a piece falls (`fall`), the stamp keeps only where each piece went. */
export class BlocksEngine {
  constructor(seed) {
    this.random = new ArcadeRandom(seed);
    this.bag = [];
    /** Row by row: cells[y * 10 + x], 0 for empty, else the shape's number + 1. */
    this.cells = new Array(BLOCKS_WIDTH * BLOCKS_HEIGHT).fill(0);
    this.score = 0;
    this.rows = 0;
    this.pieces = 0;
    this.moves = "";
    this.isOver = false;
    /** This piece's own moves so far, kept only when a straight drop doesn't lead to the same place. */
    this.steps = "";
    const first = this.deal();
    this.nextKind = this.deal();
    this.piece = this.startOf(first);
  }

  /** Every ten rows is a level: faster, and worth more. */
  get level() { return 1 + Math.floor(this.rows / 10); }
  /** Nothing under it to fall into. */
  get isResting() { return !this.fits(this.moved(0, 1)); }
  /** Where it would land straight down from here. */
  get landing() { return this.dropped(this.piece); }

  cellsOf(piece) { return BLOCKS_SHAPES[piece.kind][piece.rotation].map(([x, y]) => ({ x: x + piece.x, y: y + piece.y })); }

  /** One column left (-1) or right (1). */
  shift(dx) {
    if (this.isOver || (dx !== 1 && dx !== -1) || !this.fits(this.moved(dx, 0))) return false;
    this.piece = this.moved(dx, 0);
    this.steps += dx < 0 ? "L" : "R";
    return true;
  }

  /** A quarter turn clockwise, nudged aside when there's no room for it where it is. */
  turn() {
    if (this.isOver) return false;
    const rotation = (this.piece.rotation + 1) % 4;
    for (const [dx, dy] of BLOCKS_NUDGES) {
      const tried = { ...this.piece, rotation, x: this.piece.x + dx, y: this.piece.y + dy };
      if (!this.fits(tried)) continue;
      this.piece = tried;
      this.steps += "C";
      return true;
    }
    return false;
  }

  /** One row down, or fixed where it is when it can't: true when it was fixed. */
  fall() {
    if (this.isOver) return false;
    if (!this.isResting) {
      this.piece = this.moved(0, 1);
      this.steps += "D";
      return false;
    }
    this.fix();
    return true;
  }

  /** Straight down, and fixed there. */
  drop() {
    if (this.isOver) return;
    while (!this.isResting) {
      this.piece = this.moved(0, 1);
      this.steps += "D";
    }
    this.fix();
  }

  startOf(kind) { return { kind, rotation: 0, x: BLOCKS_START_X[kind], y: 0 }; }

  /** The next shape: from the bag, a new one shuffled when it's empty. */
  deal() {
    if (!this.bag.length) {
      this.bag = [0, 1, 2, 3, 4, 5, 6];
      for (let i = 6; i > 0; i -= 1) {
        const j = this.random.below(i + 1);
        [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
      }
    }
    return this.bag.shift();
  }

  moved(dx, dy) { return { ...this.piece, x: this.piece.x + dx, y: this.piece.y + dy }; }

  fits(piece) {
    return this.cellsOf(piece).every(({ x, y }) =>
      x >= 0 && x < BLOCKS_WIDTH && y >= 0 && y < BLOCKS_HEIGHT && this.cells[y * BLOCKS_WIDTH + x] === 0);
  }

  dropped(from) {
    let to = from;
    for (let below = { ...to, y: to.y + 1 }; this.fits(below); below = { ...to, y: to.y + 1 }) to = below;
    return to;
  }

  /** What the stamp keeps of this piece: one character when dropping it straight down from the top,
   *  turned as it is, lands it in the same place; else its own moves in brackets. */
  get record() {
    const { kind, rotation, x, y } = this.piece;
    const left = Math.min(...BLOCKS_SHAPES[kind][rotation].map(([cx]) => cx));
    const top = { kind, rotation, x, y: 0 };
    if (this.fits(top) && this.dropped(top).y === y) return BLOCKS_DROPS[rotation * BLOCKS_WIDTH + x + left];
    return `(${this.steps})`;
  }

  fix() {
    this.moves += this.record;
    this.steps = "";
    this.pieces += 1;
    for (const { x, y } of this.cellsOf(this.piece)) this.cells[y * BLOCKS_WIDTH + x] = this.piece.kind + 1;
    const kept = [];
    for (let y = 0; y < BLOCKS_HEIGHT; y += 1) {
      const row = this.cells.slice(y * BLOCKS_WIDTH, (y + 1) * BLOCKS_WIDTH);
      if (row.includes(0)) kept.push(row);
    }
    const cleared = BLOCKS_HEIGHT - kept.length;
    if (cleared > 0) {
      // at the level it was cleared on
      this.score += BLOCKS_ROW_POINTS[cleared] * this.level;
      this.rows += cleared;
      this.cells = [...new Array(cleared * BLOCKS_WIDTH).fill(0), ...kept.flat()];
    }
    this.piece = this.startOf(this.nextKind);
    this.nextKind = this.deal();
    if (!this.fits(this.piece) || this.moves.length >= BLOCKS_MOVES_LIMIT) this.isOver = true;
  }
}

/** Replays a Blocks stamp: `{ score, rows, pieces, isOver }`, or null when it isn't a game (a bad
 *  character, a move there's no room for, brackets that don't end with the piece landed, or
 *  pieces after the end). */
export function replayBlocks(seed, moves) {
  const text = String(moves ?? "");
  const game = new BlocksEngine(seed);
  let i = 0;
  while (i < text.length) {
    if (game.isOver) return null;
    if (text[i] === "(") {
      const end = text.indexOf(")", i);
      if (end < 0) return null;
      for (const step of text.slice(i + 1, end)) {
        if (step === "L" || step === "R") { if (!game.shift(step === "L" ? -1 : 1)) return null; }
        else if (step === "C") { if (!game.turn()) return null; }
        else if (step === "D") { if (game.isResting) return null; game.fall(); }
        else return null;
      }
      if (!game.isResting) return null;
      i = end + 1;
    } else {
      const index = BLOCKS_DROPS.indexOf(text[i]);
      if (index < 0) return null;
      const { kind } = game.piece;
      const rotation = Math.floor(index / BLOCKS_WIDTH);
      const left = Math.min(...BLOCKS_SHAPES[kind][rotation].map(([x]) => x));
      const top = { kind, rotation, x: (index % BLOCKS_WIDTH) - left, y: 0 };
      if (!game.fits(top)) return null;
      game.piece = game.dropped(top);
      i += 1;
    }
    game.fix();
  }
  return { score: game.score, rows: game.rows, pieces: game.pieces, isOver: game.isOver };
}

/** How long a row takes: 800 ms to start with, faster with every level, never under 90. */
export function blocksStepMs(level) {
  return Math.max(90, 800 * 0.86 ** (Math.max(1, Number(level) || 1) - 1));
}
/** A piece that has landed can still be moved for this long, however fast it's going. */
export const BLOCKS_REST_MS = 450;
