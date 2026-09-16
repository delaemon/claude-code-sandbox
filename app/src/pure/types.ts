// The shapes the pure core works in -- read out of `schemas.ts`, not written
// again here.
//
// Everything here is readonly and every function in `pure/` returns a new
// value rather than editing one. That is not taste: the renderer compares the
// game it was last given against the one it is given now, and a mutated board
// is the same object, so an in-place update renders as no change at all.
//
// Each of these is `Infer<typeof …Schema>`. Adding a field to a schema adds it
// to the type; changing a field's type here is not possible, because there is
// nothing here to change. That is the point -- an interface and a validator
// kept in step by hand stay in step exactly until someone is in a hurry.

import type { Infer } from "../spec/schema";
import type {
  BoardSchema,
  CellSchema,
  CellStateSchema,
  DimensionsSchema,
  FaceSchema,
  GameSchema,
  StatusSchema,
} from "./schemas";

export type CellState = Infer<typeof CellStateSchema>;

export type Cell = Infer<typeof CellSchema>;

/** Cells are row-major: index = y * width + x. Nothing may assume otherwise. */
export type Board = Infer<typeof BoardSchema>;

export type Status = Infer<typeof StatusSchema>;

export type Game = Infer<typeof GameSchema>;

export type Dimensions = Infer<typeof DimensionsSchema>;

/** What one cell should show. `pure/view.ts` is what decides. */
export type Face = Infer<typeof FaceSchema>;
