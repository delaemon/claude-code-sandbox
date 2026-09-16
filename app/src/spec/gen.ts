// Generators, read out of the schema rather than written beside it.
//
// This is the "type-driven" half. A property test is only as good as the
// values it is given, and values written by hand are values someone thought
// of -- which is the same set of cases the example tests already cover. Taking
// them from the schema instead means the inputs are, by construction, exactly
// the inhabitants of the type under test: change the schema and the generator
// changes with it, with nothing to keep in step by hand.
//
// `corrupt` is the other direction, and matters as much. A validator that
// accepts everything passes every round-trip test ever written; the only way
// to catch one is to hand it something it must refuse. A corruption is only
// produced when the leaf it damages has been *seen* to refuse it, so a
// corruption reaching the root and being accepted is a real finding about the
// schema rather than a bad guess by this file.

import type { AnySchema, Infer, Node } from "./schema";

/** A source of numbers in [0, 1). Seeded, never `Math.random`. */
export type Rng = () => number;

/**
 * mulberry32, the same generator app/src/pure/rng.ts uses.
 *
 * Seeded rather than drawn from the environment because a property suite that
 * fails one run in fifty, on a value nobody can reproduce, teaches people to
 * re-run it until it is green. The seed is in the report.
 */
export function rngFrom(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Arb<T> {
  /** Draw one value. `size` bounds how big a generated collection may get. */
  readonly sample: (rng: Rng, size: number) => T;
  /** Smaller candidates to try when a law has just been broken. */
  readonly shrink: (value: T) => T[];
}

const pick = <T,>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
const between = (rng: Rng, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789 -";

/** A string no enumeration here contains, for corruptions that must be refused. */
const NOT_A_MEMBER = "__not-a-member__";

/** The generator for a schema. `Arb<Infer<S>>`: the type comes along. */
export function arbitrary<S extends AnySchema>(schema: S): Arb<Infer<S>> {
  return arbFor(schema.node) as Arb<Infer<S>>;
}

function arbFor(node: Node): Arb<unknown> {
  switch (node.kind) {
    case "bool":
      return { sample: (rng) => rng() < 0.5, shrink: (v) => (v === true ? [false] : []) };

    case "int":
    case "num": {
      // Bounded so a draw is usable as an array length or a coordinate. An
      // unbounded integer generator spends its whole budget on values no
      // caller of this code could ever produce.
      const lo = Math.max(node.min, -1_000_000);
      const hi = Math.min(node.max, 1_000_000);
      // The edges are where the bugs are, so they are drawn on purpose rather
      // than left to chance: a uniform draw over a million values reaches the
      // boundary about never.
      const edges = [lo, hi, 0, 1, -1].filter((v) => v >= lo && v <= hi);
      return {
        sample: (rng, size) => {
          if (rng() < 0.15 && edges.length > 0) return pick(rng, edges);
          const span = Math.max(1, Math.min(hi - lo, size));
          return node.kind === "int"
            ? between(rng, lo, Math.min(hi, lo + span))
            : lo + rng() * Math.min(hi - lo, span);
        },
        shrink: (v) => {
          const value = v as number;
          const towards = [0, lo, Math.trunc(value / 2)]
            .filter((c) => c >= lo && c <= hi && Math.abs(c) < Math.abs(value));
          return [...new Set(towards)];
        },
      };
    }

    case "str":
      return {
        sample: (rng, size) => {
          const length = between(rng, node.minLength, Math.min(node.maxLength, Math.max(node.minLength, size)));
          let out = "";
          for (let i = 0; i < length; i++) out += pick(rng, [...ALPHABET]);
          return out;
        },
        shrink: (v) => {
          const value = v as string;
          const out: string[] = [];
          if (value.length > node.minLength) out.push(value.slice(0, Math.max(node.minLength, value.length - 1)));
          if (value.length > node.minLength + 1) out.push(value.slice(0, node.minLength));
          return out;
        },
      };

    case "enum":
      return {
        sample: (rng) => pick(rng, node.values),
        shrink: (v) => (v === node.values[0] ? [] : [node.values[0]!]),
      };

    case "array": {
      const item = arbFor(node.item.node);
      return {
        sample: (rng, size) => {
          const length = between(rng, node.min, Math.min(node.max, Math.max(node.min, size)));
          const out: unknown[] = [];
          for (let i = 0; i < length; i++) out.push(item.sample(rng, size));
          return out;
        },
        shrink: (v) => {
          const value = v as unknown[];
          const out: unknown[][] = [];
          if (value.length > node.min) {
            out.push(value.slice(0, Math.max(node.min, Math.floor(value.length / 2))));
            out.push(value.slice(1));
          }
          for (let i = 0; i < value.length; i++) {
            for (const smaller of item.shrink(value[i]).slice(0, 2)) {
              const copy = value.slice();
              copy[i] = smaller;
              out.push(copy);
            }
          }
          return out.slice(0, 12);
        },
      };
    }

    case "object": {
      const fields = Object.entries(node.fields).map(([key, schema]) => [key, arbFor(schema.node)] as const);
      return {
        sample: (rng, size) => {
          const out: Record<string, unknown> = {};
          for (const [key, arb] of fields) out[key] = arb.sample(rng, size);
          return out;
        },
        shrink: (v) => {
          const value = v as Record<string, unknown>;
          const out: Record<string, unknown>[] = [];
          for (const [key, arb] of fields) {
            for (const smaller of arb.shrink(value[key]).slice(0, 2)) out.push({ ...value, [key]: smaller });
          }
          return out.slice(0, 12);
        },
      };
    }

    case "union": {
      const options = node.options.map((o) => ({ schema: o, arb: arbFor(o.node) }));
      return {
        sample: (rng, size) => pick(rng, options).arb.sample(rng, size),
        shrink: (v) => {
          for (const option of options) {
            if (option.schema.check(v, "").length === 0) return option.arb.shrink(v);
          }
          return [];
        },
      };
    }

    case "refine": {
      const base = arbFor(node.base.node);
      return {
        // Rejection sampling, bounded. A refinement narrow enough that a
        // hundred draws miss it is a refinement that belongs in the generator,
        // and saying so beats silently testing the last value drawn.
        sample: (rng, size) => {
          for (let attempt = 0; attempt < 100; attempt++) {
            const candidate = base.sample(rng, size);
            if (node.holds(candidate)) return candidate;
          }
          throw new Error(`could not generate a value satisfying "${node.label}" in 100 draws`);
        },
        // Shrinking out of the domain would report a counterexample the law
        // was never claimed for, so candidates that leave it are dropped.
        shrink: (v) => base.shrink(v).filter((c) => node.holds(c)),
      };
    }
  }
}

/** A value a schema must refuse, and the reason it must. */
export interface Corruption {
  readonly value: unknown;
  readonly why: string;
}

/**
 * Damage one leaf of a valid value.
 *
 * Returns null when nothing could be damaged with certainty -- a union whose
 * alternatives cover the damage, say. Null means "no claim made", never "the
 * schema is fine": the caller counts how many corruptions it managed to try,
 * and a schema that could never be handed a bad value is reported rather than
 * passed.
 */
export function corrupt<S extends AnySchema>(schema: S, value: Infer<S>, rng: Rng): Corruption | null {
  return corruptNode(schema, value, rng, "");
}

function rejects(schema: AnySchema, value: unknown): boolean {
  return schema.check(value, "").length > 0;
}

function firstRejected(schema: AnySchema, candidates: readonly unknown[]): unknown | undefined {
  for (const candidate of candidates) if (rejects(schema, candidate)) return candidate;
  return undefined;
}

function corruptNode(schema: AnySchema, value: unknown, rng: Rng, path: string): Corruption | null {
  const node = schema.node;
  const where = path === "" ? "the value" : path;

  switch (node.kind) {
    case "refine":
      // The base's own leaves are what can be damaged with certainty. Breaking
      // the refinement itself needs knowledge this file does not have.
      return corruptNode(node.base, value, rng, path);

    case "object": {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(node.fields);
      if (keys.length === 0) return null;
      const key = pick(rng, keys);
      const choice = rng();

      if (choice < 0.34) {
        const rest: Record<string, unknown> = { ...record };
        delete rest[key];
        if (rejects(schema, rest)) return { value: rest, why: `${where}: ${key} missing` };
      } else if (choice < 0.5) {
        const extra = { ...record, __unexpected: 1 };
        if (rejects(schema, extra)) return { value: extra, why: `${where}: an unexpected field` };
      }

      const inner = corruptNode(node.fields[key]!, record[key], rng, path === "" ? key : `${path}.${key}`);
      if (inner === null) return null;
      const damaged = { ...record, [key]: inner.value };
      return rejects(schema, damaged) ? { value: damaged, why: inner.why } : null;
    }

    case "array": {
      const items = value as unknown[];
      if (items.length === 0) {
        const bad = firstRejected(schema, [{}, "not an array", null, 0]);
        return bad === undefined ? null : { value: bad, why: `${where}: not an array` };
      }
      const i = Math.floor(rng() * items.length);
      const inner = corruptNode(node.item, items[i], rng, `${path}[${i}]`);
      if (inner === null) return null;
      const damaged = items.slice();
      damaged[i] = inner.value;
      return rejects(schema, damaged) ? { value: damaged, why: inner.why } : null;
    }

    case "union": {
      const bad = firstRejected(schema, [NOT_A_MEMBER, {}, [], null, Number.NaN]);
      return bad === undefined ? null : { value: bad, why: `${where}: matches no alternative` };
    }

    case "int": {
      const bad = firstRejected(schema, [(value as number) + 0.5, node.min - 1, node.max + 1, String(value), null]);
      return bad === undefined ? null : { value: bad, why: `${where}: not an integer in range` };
    }

    case "num": {
      const bad = firstRejected(schema, [Number.NaN, node.min - 1, node.max + 1, String(value), null]);
      return bad === undefined ? null : { value: bad, why: `${where}: not a number in range` };
    }

    case "str": {
      const bad = firstRejected(schema, [42, null, "x".repeat(node.maxLength + 1), []]);
      return bad === undefined ? null : { value: bad, why: `${where}: not a string of the right length` };
    }

    case "bool": {
      const bad = firstRejected(schema, ["true", 1, null]);
      return bad === undefined ? null : { value: bad, why: `${where}: not a boolean` };
    }

    case "enum": {
      const bad = firstRejected(schema, [NOT_A_MEMBER, 0, null]);
      return bad === undefined ? null : { value: bad, why: `${where}: outside the enumeration` };
    }
  }
}

/**
 * A generator for values built out of another generator's values.
 *
 * Shrinking goes back through the source: a board is shrunk by shrinking the
 * recipe it was built from and rebuilding, because a board with two cells
 * taken out of it is not a board. The source is kept in a WeakMap rather than
 * asked for an inverse, since most of these mappings do not have one.
 */
export function mapped<A, B extends object>(arb: Arb<A>, f: (value: A) => B): Arb<B> {
  const source = new WeakMap<B, A>();
  const make = (value: A): B => {
    const out = f(value);
    source.set(out, value);
    return out;
  };
  return {
    sample: (rng, size) => make(arb.sample(rng, size)),
    shrink: (value) => {
      const from = source.get(value);
      return from === undefined ? [] : arb.shrink(from).map(make);
    },
  };
}
