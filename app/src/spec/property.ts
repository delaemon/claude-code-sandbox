// A property runner that refuses to pass without having asked anything.
//
// A property-based test is a law plus a supply of values. When the supply dries
// up -- an empty generator, a filter nothing survives, a run count of zero --
// the law is never evaluated and the test is green. That is this repository's
// one rule wearing a different hat: a check that could not run must not look
// like a check that passed. So the count of cases actually evaluated is kept,
// reported, and asserted on by scripts/spec-gate.mjs, and a property that
// evaluated none fails here before the gate ever sees it.
//
// The same applies to schemas. `checkSchema` does not only ask whether valid
// values validate, which a schema of `unknown` also satisfies; it hands the
// schema values one of its own leaves has been seen to refuse, and requires
// the whole schema to refuse them too.
//
// No clock and no `Math.random`: scripts/clock-boundary.mjs keeps both out of
// everything but main.ts, and a property suite that drew from an unseeded
// source would report failures nobody could reproduce anyway.

import { corrupt, rngFrom, type Arb } from "./gen";
import { validate, type AnySchema, type Infer } from "./schema";

/** Changing this changes every board the suite draws. It is in the report. */
export const DEFAULT_SEED = 0x5eed_1234;
const DEFAULT_RUNS = 200;
const DEFAULT_SIZE = 12;

export interface PropertyOptions {
  readonly runs?: number;
  readonly seed?: number;
  /** Bounds generated collections. Bigger is slower, not stronger, past a point. */
  readonly size?: number;
}

export interface PropertyRun {
  readonly name: string;
  readonly cases: number;
  readonly outcome: "held" | "falsified";
  readonly seed: number;
  readonly shrinks: number;
}

export interface SchemaRun {
  readonly name: string;
  readonly cases: number;
  /** Corruptions the schema refused. Zero means it refuses nothing. */
  readonly rejections: number;
}

export interface SpecReport {
  readonly runner: string;
  readonly seed: number;
  readonly properties: readonly PropertyRun[];
  readonly schemas: readonly SchemaRun[];
}

const properties: PropertyRun[] = [];
const schemas: SchemaRun[] = [];

/** Everything this process has run. Written out by tests/spec-report.ts. */
export function report(): SpecReport {
  return { runner: "app/src/spec/property.ts", seed: DEFAULT_SEED, properties, schemas };
}

function claimName(kind: string, name: string, shape: RegExp, taken: readonly { name: string }[]): void {
  // The spec files refer to both by name, so a name has to be something a
  // person types the same way twice: a slug for a property, the schema's own
  // identifier for a schema.
  if (!shape.test(name)) {
    throw new Error(`${kind} name "${name}" does not match ${shape}; the spec files refer to these by name`);
  }
  if (taken.some((t) => t.name === name)) {
    // Two runs under one name means the report carries one of them and the
    // spec gate believes both were checked.
    throw new Error(`${kind} "${name}" has already run in this process`);
  }
}

/**
 * Assert a law holds for every value the generator produces.
 *
 * `law` may throw or return false; returning nothing is taken as holding, so
 * an expectation library works unchanged.
 */
export function forAll<T>(
  name: string,
  arb: Arb<T>,
  law: (value: T) => boolean | void,
  options: PropertyOptions = {},
): void {
  claimName("property", name, /^[a-z0-9][a-z0-9-]*$/, properties);

  const runs = options.runs ?? DEFAULT_RUNS;
  const seed = options.seed ?? DEFAULT_SEED;
  const size = options.size ?? DEFAULT_SIZE;

  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`property "${name}" asked for ${runs} cases. A law nobody evaluated is not a law that held.`);
  }

  const rng = rngFrom(seed);
  let cases = 0;

  const broken = (value: T): string | null => {
    try {
      return law(value) === false ? "the law returned false" : null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  for (let i = 0; i < runs; i++) {
    const value = arb.sample(rng, size);
    cases++;
    const why = broken(value);
    if (why === null) continue;

    // Shrink: keep taking the smallest candidate that still breaks the law,
    // so what gets reported is the minimal counterexample rather than whatever
    // happened to be drawn on case 137.
    let smallest = value;
    let reason = why;
    let shrinks = 0;
    for (let depth = 0; depth < 200; depth++) {
      const next = arb.shrink(smallest).find((candidate) => broken(candidate) !== null);
      if (next === undefined) break;
      reason = broken(next) ?? reason;
      smallest = next;
      shrinks++;
    }

    properties.push({ name, cases, outcome: "falsified", seed, shrinks });
    throw new Error(
      `property "${name}" is false.\n` +
        `  counterexample: ${JSON.stringify(smallest)}\n` +
        `  because:        ${reason}\n` +
        `  found on case ${cases} of ${runs}, shrunk ${shrinks} time(s), seed ${seed}`,
    );
  }

  if (cases === 0) {
    throw new Error(`property "${name}" evaluated no cases. It did not hold; it was never asked.`);
  }
  properties.push({ name, cases, outcome: "held", seed, shrinks: 0 });
}

/**
 * Exercise a schema in both directions.
 *
 * Forwards: everything the generator draws from the schema validates against
 * it. That alone proves very little -- a schema that accepts anything passes
 * it -- so backwards: a value one of the schema's own leaves has been seen to
 * refuse must be refused by the whole schema too. A schema that never managed
 * to refuse anything fails, rather than quietly reporting a hundred passes.
 */
export function checkSchema<S extends AnySchema>(
  name: string,
  schema: S,
  arb: Arb<Infer<S>>,
  options: PropertyOptions = {},
): void {
  claimName("schema", name, /^[A-Z][A-Za-z0-9]*$/, schemas);

  const runs = options.runs ?? 100;
  const seed = options.seed ?? DEFAULT_SEED;
  const size = options.size ?? DEFAULT_SIZE;

  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`schema "${name}" asked for ${runs} cases.`);
  }

  const rng = rngFrom(seed);
  let cases = 0;
  let rejections = 0;

  for (let i = 0; i < runs; i++) {
    const value = arb.sample(rng, size);
    cases++;

    const forwards = validate(schema, value);
    if (!forwards.ok) {
      throw new Error(
        `schema "${name}" rejected a value drawn from itself.\n` +
          `  value:  ${JSON.stringify(value)}\n` +
          `  issues: ${forwards.issues.map((issue) => `${issue.path || "value"} ${issue.message}`).join("; ")}`,
      );
    }

    const damaged = corrupt(schema, value, rng);
    if (damaged === null) continue;
    if (validate(schema, damaged.value).ok) {
      throw new Error(
        `schema "${name}" accepted a value it must refuse.\n` +
          `  value: ${JSON.stringify(damaged.value)}\n` +
          `  why it is invalid: ${damaged.why}\n` +
          "  A validator that accepts everything passes every round-trip test ever written.",
      );
    }
    rejections++;
  }

  if (rejections === 0) {
    throw new Error(
      `schema "${name}" refused nothing in ${cases} cases. Either it accepts everything, ` +
        "or nothing could be corrupted with certainty -- and neither is a check that passed.",
    );
  }
  schemas.push({ name, cases, rejections });
}
