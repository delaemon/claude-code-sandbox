// The laws in spec/minesweeper.spec.json, executed.
//
// Every `it` here is named after a property the spec names, and
// scripts/spec-gate.mjs fails if the two lists stop matching in either
// direction -- a requirement whose property did not run, or a property no
// requirement asked for.
//
// One file on purpose. Vitest runs test files in separate workers, and the run
// report is a module-level record; split across two files it would be two
// half-reports, and the gate would read whichever landed last as the whole run.
//
// The expected values are computed here rather than borrowed from the code
// under test. A property that asks `board.adjacent === countUsingTheSameHelper`
// is an identity, not a law: it holds just as well when the helper is wrong.
// So the neighbour arithmetic and the flood-fill closure below are written out
// again, from the definition, and a mutant that changes one and not the other
// is what proves it.

import { afterAll, describe, expect, it } from "vitest";

import { arbitrary, mapped, rngFrom, type Arb } from "../src/spec/gen";
import {
  array,
  bool,
  enumOf,
  int,
  num,
  object,
  refine,
  str,
  union,
  validate,
  type AnySchema,
  type Infer,
} from "../src/spec/schema";
import { checkSchema, forAll, report } from "../src/spec/property";
import {
  BoardSchema,
  CellSchema,
  DimensionsSchema,
  FaceSchema,
  GameSchema,
} from "../src/pure/schemas";
import type { Board, Game } from "../src/pure/types";
import { createBoard, inBounds, indexOf } from "../src/pure/board";
import { newGame, reveal, toggleFlag } from "../src/pure/game";
import { mulberry32, parseSeed, pickMines } from "../src/pure/rng";
import { cellFace, formatElapsed } from "../src/pure/view";
import { writeReport } from "./spec-report";

// ── recipes ─────────────────────────────────────────────────────────────────
//
// A board is not a random object of the right shape: `cells` has to be exactly
// width * height long and every count has to agree with the mines. So boards
// are generated from a *recipe* -- dimensions and a list of positions, each a
// fraction of the board rather than an index, so every draw is on the board by
// construction and no rejection sampling is needed. `mapped` keeps the recipe
// beside the board so shrinking a counterexample shrinks the recipe and
// rebuilds, which is the only way to get a smaller board that is still one.

const RecipeSchema = object({
  width: int(1, 10),
  height: int(1, 10),
  mineAt: array(num(0, 0.999999), 0, 24),
});
type Recipe = Infer<typeof RecipeSchema>;

const MoveSchema = object({
  atX: num(0, 0.999999),
  atY: num(0, 0.999999),
  flag: bool(),
});

const PlaySchema = object({
  recipe: RecipeSchema,
  moves: array(MoveSchema, 0, 14),
});
type Play = Infer<typeof PlaySchema>;

const minesOf = (recipe: Recipe): number[] => {
  const total = recipe.width * recipe.height;
  return [...new Set(recipe.mineAt.map((fraction) => Math.min(total - 1, Math.floor(fraction * total))))];
};

const boardOf = (recipe: Recipe): Board => createBoard(recipe.width, recipe.height, minesOf(recipe));
const gameOf = (recipe: Recipe): Game => newGame(recipe.width, recipe.height, minesOf(recipe));

/** Every state the game passed through, including the one it started in. */
const statesOf = (play: Play): Game[] => {
  let game = gameOf(play.recipe);
  const out: Game[] = [game];
  for (const move of play.moves) {
    const x = Math.floor(move.atX * game.board.width);
    const y = Math.floor(move.atY * game.board.height);
    game = move.flag ? toggleFlag(game, x, y) : reveal(game, x, y);
    out.push(game);
  }
  return out;
};

const recipes = arbitrary(RecipeSchema);
const plays = arbitrary(PlaySchema);
const boards: Arb<Board> = mapped(recipes, boardOf);
const games: Arb<Game> = mapped(recipes, gameOf);

// ── the definitions, written out again ──────────────────────────────────────

/** The eight directions, from the definition rather than from board.ts. */
const neighboursOf = (width: number, height: number, index: number): number[] => {
  const x = index % width;
  const y = Math.floor(index / width);
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height) out.push(ny * width + nx);
    }
  }
  return out;
};

/** What clicking `start` on an all-hidden board must open, by the rule. */
const regionFrom = (board: Board, start: number): Set<number> => {
  const opened = new Set<number>();
  const pending = [start];
  while (pending.length > 0) {
    const index = pending.pop()!;
    if (opened.has(index)) continue;
    const cell = board.cells[index];
    if (cell.mine || cell.state !== "hidden") continue;
    opened.add(index);
    if (cell.adjacent === 0) pending.push(...neighboursOf(board.width, board.height, index));
  }
  return opened;
};

const revealedIn = (game: Game): Set<number> => {
  const out = new Set<number>();
  game.board.cells.forEach((cell, index) => {
    if (cell.state === "revealed") out.add(index);
  });
  return out;
};

// ── the schemas the spec names ──────────────────────────────────────────────
//
// Each is generated from, validated against, and then handed a value one of
// its own leaves refuses. The last part is the one that bites: a schema that
// accepts anything passes the first two and is not a validator.

describe("schemas", () => {
  it("Dimensions", () => checkSchema("Dimensions", DimensionsSchema, arbitrary(DimensionsSchema)));
  it("Cell", () => checkSchema("Cell", CellSchema, arbitrary(CellSchema)));
  it("Face", () => checkSchema("Face", FaceSchema, arbitrary(FaceSchema)));
  // Board and Game carry refinements no random object satisfies, so they are
  // checked against values built the way the application builds them.
  it("Board", () => checkSchema("Board", BoardSchema, boards, { runs: 60 }));
  it("Game", () => checkSchema("Game", GameSchema, games, { runs: 60 }));
});

// ── R-BOARD-GEOMETRY ────────────────────────────────────────────────────────

describe("R-BOARD-GEOMETRY", () => {
  it("board-is-row-major", () => {
    forAll("board-is-row-major", boards, (board) => {
      for (let index = 0; index < board.cells.length; index++) {
        const x = index % board.width;
        const y = Math.floor(index / board.width);
        expect(indexOf(board, x, y)).toBe(index);
        expect(inBounds(board, x, y)).toBe(true);
      }
      expect(inBounds(board, -1, 0)).toBe(false);
      expect(inBounds(board, 0, -1)).toBe(false);
      expect(inBounds(board, board.width, 0)).toBe(false);
      expect(inBounds(board, 0, board.height)).toBe(false);
    });
  });

  it("adjacency-counts-mined-neighbours", () => {
    forAll("adjacency-counts-mined-neighbours", boards, (board) => {
      for (let index = 0; index < board.cells.length; index++) {
        const expected = neighboursOf(board.width, board.height, index)
          .filter((n) => board.cells[n].mine).length;
        expect(board.cells[index].adjacent).toBe(expected);
      }
    });
  });
});

// ── R-BOARD-MINES ───────────────────────────────────────────────────────────

describe("R-BOARD-MINES", () => {
  it("board-holds-exactly-the-mines-given", () => {
    forAll("board-holds-exactly-the-mines-given", recipes, (recipe) => {
      const wanted = new Set(minesOf(recipe));
      const board = boardOf(recipe);
      const laid = new Set<number>();
      board.cells.forEach((cell, index) => {
        if (cell.mine) laid.add(index);
      });
      expect([...laid].sort((a, b) => a - b)).toEqual([...wanted].sort((a, b) => a - b));
    });
  });

  it("board-refuses-an-index-off-the-board", () => {
    const offBoard = object({ recipe: RecipeSchema, over: int(0, 50), under: int(1, 50) });
    forAll("board-refuses-an-index-off-the-board", arbitrary(offBoard), (drawn) => {
      const { width, height } = drawn.recipe;
      const total = width * height;
      expect(() => createBoard(width, height, [total + drawn.over])).toThrow(RangeError);
      expect(() => createBoard(width, height, [-drawn.under])).toThrow(RangeError);
      expect(() => createBoard(width, height, [0.5])).toThrow(RangeError);
      expect(() => createBoard(0, height, [])).toThrow(RangeError);
      expect(() => createBoard(width, 0, [])).toThrow(RangeError);
    });
  });
});

// ── R-FIRST-CLICK ───────────────────────────────────────────────────────────

const PickSchema = object({
  width: int(1, 10),
  height: int(1, 10),
  fill: num(0, 1),
  seed: int(0, 0xffffff),
  safeAt: num(0, 0.999999),
});

describe("R-FIRST-CLICK", () => {
  it("mines-fit-and-are-distinct", () => {
    forAll("mines-fit-and-are-distinct", arbitrary(PickSchema), (drawn) => {
      const total = drawn.width * drawn.height;
      const count = Math.floor(drawn.fill * (total - 1));
      const mines = pickMines({ width: drawn.width, height: drawn.height }, count, mulberry32(drawn.seed));
      expect(mines).toHaveLength(count);
      expect(new Set(mines).size).toBe(count);
      for (const index of mines) {
        expect(Number.isInteger(index)).toBe(true);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(total);
      }
    });
  });

  it("first-click-is-never-a-mine", () => {
    forAll("first-click-is-never-a-mine", arbitrary(PickSchema), (drawn) => {
      const { width, height } = drawn;
      const total = width * height;
      const count = Math.floor(drawn.fill * (total - 1));
      const safe = Math.floor(drawn.safeAt * total);
      const mines = new Set(pickMines({ width, height }, count, mulberry32(drawn.seed), safe));

      expect(mines.has(safe)).toBe(false);

      // The opening region is kept clear whenever the board has room for it.
      // Too crowded, and the rule degrades to "the clicked cell only" -- which
      // is a documented fallback, so the law says when it applies rather than
      // going quiet about the crowded case.
      const around = new Set([safe, ...neighboursOf(width, height, safe)]);
      if (total - around.size >= count) {
        for (const index of around) expect(mines.has(index)).toBe(false);
      }
    });
  });
});

// ── R-REVEAL-FLOOD ──────────────────────────────────────────────────────────

describe("R-REVEAL-FLOOD", () => {
  it("an-empty-cell-opens-its-whole-region", () => {
    const clickSchema = object({ recipe: RecipeSchema, atX: num(0, 0.999999), atY: num(0, 0.999999) });
    forAll("an-empty-cell-opens-its-whole-region", arbitrary(clickSchema), (drawn) => {
      const game = gameOf(drawn.recipe);
      const x = Math.floor(drawn.atX * game.board.width);
      const y = Math.floor(drawn.atY * game.board.height);
      const start = indexOf(game.board, x, y);
      const clicked = game.board.cells[start];
      if (clicked.mine) return;

      const after = reveal(game, x, y);
      const opened = revealedIn(after);

      if (clicked.adjacent === 0) {
        // Both directions. "Everything expected is open" alone is satisfied by
        // a fill that opens the whole board.
        expect([...opened].sort((a, b) => a - b))
          .toEqual([...regionFrom(game.board, start)].sort((a, b) => a - b));
      } else {
        // A numbered cell opens itself and nothing else.
        expect([...opened]).toEqual([start]);
      }
    });
  });
});

// ── R-REVEAL-MONOTONE ───────────────────────────────────────────────────────

describe("R-REVEAL-MONOTONE", () => {
  it("revealing-never-closes-a-cell", () => {
    forAll("revealing-never-closes-a-cell", plays, (play) => {
      const states = statesOf(play);
      for (let i = 1; i < states.length; i++) {
        const before = revealedIn(states[i - 1]);
        const after = revealedIn(states[i]);
        for (const index of before) expect(after.has(index)).toBe(true);
      }
    });
  });
});

// ── R-FLAG-PROTECTS ─────────────────────────────────────────────────────────

describe("R-FLAG-PROTECTS", () => {
  it("a-flagged-cell-cannot-be-revealed", () => {
    const clickSchema = object({ recipe: RecipeSchema, atX: num(0, 0.999999), atY: num(0, 0.999999) });
    forAll("a-flagged-cell-cannot-be-revealed", arbitrary(clickSchema), (drawn) => {
      const game = gameOf(drawn.recipe);
      const x = Math.floor(drawn.atX * game.board.width);
      const y = Math.floor(drawn.atY * game.board.height);

      const flagged = toggleFlag(game, x, y);
      expect(flagged.board.cells[indexOf(game.board, x, y)].state).toBe("flagged");
      // Identity, not deep equality: a rule that declines to act returns the
      // game it was given, and the renderer's change detection depends on it.
      expect(reveal(flagged, x, y)).toBe(flagged);
    });
  });

  it("flagging-is-its-own-inverse", () => {
    const clickSchema = object({ recipe: RecipeSchema, atX: num(0, 0.999999), atY: num(0, 0.999999) });
    forAll("flagging-is-its-own-inverse", arbitrary(clickSchema), (drawn) => {
      const game = gameOf(drawn.recipe);
      const x = Math.floor(drawn.atX * game.board.width);
      const y = Math.floor(drawn.atY * game.board.height);
      expect(toggleFlag(toggleFlag(game, x, y), x, y)).toEqual(game);
    });
  });
});

// ── R-PURE-RULES ────────────────────────────────────────────────────────────

describe("R-PURE-RULES", () => {
  it("rules-never-mutate-the-game-given", () => {
    forAll("rules-never-mutate-the-game-given", plays, (play) => {
      let game = gameOf(play.recipe);
      for (const move of play.moves) {
        const before = JSON.stringify(game);
        const x = Math.floor(move.atX * game.board.width);
        const y = Math.floor(move.atY * game.board.height);
        const next = move.flag ? toggleFlag(game, x, y) : reveal(game, x, y);
        expect(JSON.stringify(game)).toBe(before);
        game = next;
      }
    });
  });
});

// ── R-LOSS and R-WIN ────────────────────────────────────────────────────────

describe("R-LOSS", () => {
  it("lost-exactly-when-a-mine-is-revealed", () => {
    forAll("lost-exactly-when-a-mine-is-revealed", plays, (play) => {
      for (const game of statesOf(play)) {
        const blown = game.board.cells.some((cell) => cell.mine && cell.state === "revealed");
        expect(game.status === "lost").toBe(blown);
      }
    });
  });
});

describe("R-WIN", () => {
  it("won-only-when-every-safe-cell-is-open", () => {
    forAll("won-only-when-every-safe-cell-is-open", plays, (play) => {
      for (const game of statesOf(play)) {
        const allSafeOpen = game.board.cells.every((cell) => cell.mine || cell.state === "revealed");
        if (game.status === "won") expect(allSafeOpen).toBe(true);
        // The converse, with the one board it is not claimed for: a board that
        // is nothing but mines satisfies "every safe cell is open" before a
        // move has been made, and is not won.
        const hasSafeCell = game.board.cells.some((cell) => !cell.mine);
        if (allSafeOpen && hasSafeCell) expect(game.status).toBe("won");
      }
    });
  });
});

// ── R-FACE-FLAG ─────────────────────────────────────────────────────────────

describe("R-FACE-FLAG", () => {
  it("a-flag-never-shows-what-is-under-it", () => {
    forAll("a-flag-never-shows-what-is-under-it", arbitrary(CellSchema), (cell) => {
      if (cell.state !== "flagged") return;
      expect(cellFace(cell, "playing")).toEqual({ text: "⚑", kind: "flagged" });
    });
  });
});

// ── R-CLOCK-FORMAT ──────────────────────────────────────────────────────────

describe("R-CLOCK-FORMAT", () => {
  it("elapsed-always-reads-two-second-digits", () => {
    forAll("elapsed-always-reads-two-second-digits", arbitrary(num(-100_000, 10_000_000)), (ms) => {
      expect(formatElapsed(ms)).toMatch(/^\d+:[0-5]\d$/);
      if (ms < 0) expect(formatElapsed(ms)).toBe("0:00");
    });
  });
});

// ── R-SEED ──────────────────────────────────────────────────────────────────

describe("R-SEED", () => {
  it("a-seed-is-honoured-only-when-it-round-trips", () => {
    // The generator alphabet contains digits, so a fair share of these draws
    // are seeds and the rest are the junk a URL actually arrives with.
    const seedSchema = object({ seed: int(0, 0xffffffff), typed: str(0, 8), past: int(1, 1_000_000) });
    forAll("a-seed-is-honoured-only-when-it-round-trips", arbitrary(seedSchema), (drawn) => {
      expect(parseSeed(`?seed=${drawn.seed}`)).toBe(drawn.seed);

      // A seed past the 32 bits mulberry32 takes is refused, not truncated.
      // The generated junk below is short, so it would almost never reach this
      // edge on its own -- and an edge nothing draws is an edge untested.
      expect(parseSeed(`?seed=${0x1_0000_0000 + drawn.past}`)).toBeNull();

      // Anything else is either refused or is exactly the number it reads as.
      // A coerced seed would be a silently different board from the one whose
      // link was pasted, which is the whole reason a seed is in the URL.
      const got = parseSeed(`?seed=${drawn.typed}`);
      if (got !== null) {
        expect(String(got)).toBe(drawn.typed.trim());
        expect(got).toBeGreaterThanOrEqual(0);
        expect(got).toBeLessThanOrEqual(0xffffffff);
      }
    });
  });
});

// ── the kernel's own laws (spec/kernel.spec.json) ───────────────────────────
//
// app/src/spec/ is what everything above is checked with, so it is checked too.
// These live in this file rather than beside the kernel because the run report
// is one module-level record and vitest gives every test file its own worker:
// split in two, the gate would read whichever half landed last as the whole run.
//
// Two of them catch a mutant no example test here notices -- a validator that
// shrugs at an undeclared field, and a shrinker that leaves the schema on its
// way to a smaller counterexample. Both are silent everywhere else.

/** A refinement no type can express, for the shrinking law to have teeth. */
const EvenSchema = refine(int(0, 100), "an even number", (n) => n % 2 === 0);

const SAMPLES: readonly AnySchema[] = [
  CellSchema,
  DimensionsSchema,
  FaceSchema,
  EvenSchema,
  array(EvenSchema, 0, 6),
  object({ left: EvenSchema, right: union(int(0, 9), enumOf("none")) }),
  RecipeSchema,
];

const DrawSchema = object({
  which: int(0, SAMPLES.length - 1),
  seed: int(1, 0x3fff_ffff),
  size: int(0, 16),
});

describe("R-KERNEL-CLOSED", () => {
  it("an-object-schema-refuses-a-shape-it-does-not-know", () => {
    const shapes = object({ cell: CellSchema, dims: DimensionsSchema, face: FaceSchema });
    forAll("an-object-schema-refuses-a-shape-it-does-not-know", arbitrary(shapes), (drawn) => {
      const cases: [AnySchema, Record<string, unknown>][] = [
        [CellSchema, drawn.cell],
        [DimensionsSchema, drawn.dims],
        [FaceSchema, drawn.face],
      ];
      for (const [schema, value] of cases) {
        expect(validate(schema, value).ok).toBe(true);
        expect(validate(schema, { ...value, __surprise: 1 }).ok).toBe(false);
        for (const key of Object.keys(value)) {
          const without: Record<string, unknown> = { ...value };
          delete without[key];
          expect(validate(schema, without).ok).toBe(false);
        }
      }
    });
  });
});

describe("R-KERNEL-DRAWS-VALID", () => {
  it("a-generator-only-draws-values-its-schema-accepts", () => {
    forAll("a-generator-only-draws-values-its-schema-accepts", arbitrary(DrawSchema), (drawn) => {
      const schema = SAMPLES[drawn.which];
      const value = arbitrary(schema).sample(rngFrom(drawn.seed), drawn.size);
      const checked = validate(schema, value);
      if (!checked.ok) {
        throw new Error(
          `sample ${drawn.which} drew ${JSON.stringify(value)}, which its own schema refuses: ` +
            checked.issues.map((issue) => `${issue.path || "value"} ${issue.message}`).join("; "),
        );
      }
    });
  });
});

describe("R-KERNEL-SHRINKS-IN-DOMAIN", () => {
  it("shrinking-stays-inside-the-schema", () => {
    forAll("shrinking-stays-inside-the-schema", arbitrary(DrawSchema), (drawn) => {
      const schema = SAMPLES[drawn.which];
      const arb = arbitrary(schema);
      const value = arb.sample(rngFrom(drawn.seed), drawn.size);
      for (const candidate of arb.shrink(value)) {
        // Outside the schema, and the counterexample reported is one the law
        // was never claimed for.
        expect(validate(schema, candidate).ok).toBe(true);
        // Equal to what it is shrinking, and the search never terminates.
        expect(JSON.stringify(candidate)).not.toBe(JSON.stringify(value));
      }
    });
  });
});

describe("R-KERNEL-NO-VACUOUS-PASS", () => {
  it("a-law-with-no-cases-is-refused", () => {
    forAll("a-law-with-no-cases-is-refused", arbitrary(object({ runs: int(-5, 0) })), (drawn) => {
      // The names below are never recorded: both throw before anything reaches
      // the report. If either stopped throwing, the run would carry a property
      // no requirement names, and the spec gate would say so.
      expect(() => forAll("never-recorded", arbitrary(bool()), () => true, { runs: drawn.runs }))
        .toThrow(/cases/);
      expect(() => checkSchema("NeverRecorded", CellSchema, arbitrary(CellSchema), { runs: drawn.runs }))
        .toThrow();
    });
  });
});

afterAll(() => {
  writeReport(report());
});
