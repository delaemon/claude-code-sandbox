// The shapes of this game, defined once.
//
// `types.ts` used to hold four hand-written interfaces and nothing validated
// anything against them: TypeScript checks what the code says about a value,
// never what the value actually is, so a board arriving from a saved game or a
// URL was a `Board` because it had been asserted to be one.
//
// These are the definitions now, and `types.ts` reads the types out of them.
// One definition, three consumers: the compiler through `Infer`, the boundary
// through `validate`, and the property suite through `arbitrary`. There is no
// second copy to drift.
//
// The refinements are the part a type cannot say. "`cells` is exactly
// width * height long" and "`mines` is the number of mined cells" are true of
// every board this code builds and expressible in no interface, and they are
// exactly the invariants a bug breaks first.

import { array, bool, enumOf, int, named, object, refine, str } from "../spec/schema";

export const CellStateSchema = named("CellState", enumOf("hidden", "revealed", "flagged"));

export const StatusSchema = named("Status", enumOf("playing", "won", "lost"));

export const DimensionsSchema = named("Dimensions", object({
  width: int(1, 64),
  height: int(1, 64),
}));

export const CellSchema = named("Cell", object({
  mine: bool(),
  /** Mines among the up-to-eight neighbours, so never more than eight. */
  adjacent: int(0, 8),
  state: CellStateSchema,
}));

export const BoardSchema = named("Board", refine(
  object({
    width: int(1, 64),
    height: int(1, 64),
    cells: array(CellSchema, 1, 4096),
  }),
  "cells is exactly width * height long, row-major",
  (board) => board.cells.length === board.width * board.height,
));

export const GameSchema = named("Game", refine(
  object({
    board: BoardSchema,
    status: StatusSchema,
    mines: int(0, 4096),
  }),
  // The status bar reads this rather than counting the board, because before
  // the first click the board genuinely holds no mines -- which is how a fresh
  // ten-mine game came to display `0` mines remaining. Once the mines are laid
  // the two must agree, and that is what this says.
  "mines is the number of mined cells on the board",
  (game) => game.mines === game.board.cells.filter((cell) => cell.mine).length,
));

export const FaceSchema = named("Face", object({
  /** The character in the cell. Empty for an unopened or empty one. */
  text: str(0, 4),
  /** The class the stylesheet keys off. Never carries a colour itself. */
  kind: str(1, 32),
}));
