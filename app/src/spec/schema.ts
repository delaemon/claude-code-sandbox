// One definition, three consumers: a runtime validator, a static type, and a
// generator.
//
// The usual arrangement is a TypeScript `interface` for the compiler and a
// hand-written guard for the boundary, and they drift -- silently, because
// nothing compares them. Here the schema is the definition and the type is
// read out of it with `Infer`, so a field added to one is a field added to
// both, and a field that disagrees is a type error rather than a surprise at
// runtime.
//
// `node` is the schema's own structure, kept as data rather than hidden in a
// closure. spec/gen.ts walks it to build generators, which is the part that
// makes the properties type-driven: the inputs a law is tested on come from
// the same place the type does.
//
// No dependencies. The harness is allowed node and POSIX shell and nothing
// else, and a kernel that needed an npm install to run would be a kernel the
// gates could not run on a fresh checkout.

export interface Issue {
  /** Where in the value, as a dotted path. `""` is the value itself. */
  readonly path: string;
  readonly message: string;
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly Issue[] };

/** The structure of a schema, as data. spec/gen.ts is the reason it is data. */
export type Node =
  | { readonly kind: "bool" }
  | { readonly kind: "int"; readonly min: number; readonly max: number }
  | { readonly kind: "num"; readonly min: number; readonly max: number }
  | { readonly kind: "str"; readonly minLength: number; readonly maxLength: number }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "array"; readonly item: AnySchema; readonly min: number; readonly max: number }
  | { readonly kind: "object"; readonly fields: Readonly<Record<string, AnySchema>> }
  | { readonly kind: "union"; readonly options: readonly AnySchema[] }
  | { readonly kind: "refine"; readonly base: AnySchema; readonly label: string; readonly holds: (value: unknown) => boolean };

export interface Schema<T> {
  /** Set by `named`. The spec files name schemas, so schemas carry names. */
  readonly name: string | null;
  readonly node: Node;
  /** Every reason this value is not a T. Empty means it is one. */
  readonly check: (value: unknown, path: string) => Issue[];
  /**
   * Never read at runtime, and never assigned. It carries T through the type
   * system so `Infer` has something to pull on -- a schema with no mention of
   * its own type parameter would make every `Infer` return `unknown`.
   */
  readonly _type?: T;
}

// `any` rather than `unknown` on purpose: with `unknown` a Schema<boolean> in a
// field map widens on the way in, and every inferred field comes back
// `unknown`. This is the one place the file uses it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySchema = Schema<any>;

/** The static type a schema describes. The whole point of the file. */
export type Infer<S> = S extends Schema<infer T> ? T : never;

const issue = (path: string, message: string): Issue[] => [{ path, message }];
const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

function make<T>(node: Node, check: (value: unknown, path: string) => Issue[]): Schema<T> {
  return { name: null, node, check };
}

/** Give a schema the name the spec files refer to it by. */
export function named<S extends AnySchema>(name: string, schema: S): S {
  return { ...schema, name } as S;
}

export function bool(): Schema<boolean> {
  return make({ kind: "bool" }, (v, p) =>
    typeof v === "boolean" ? [] : issue(p, `expected a boolean, got ${typeOf(v)}`));
}

export function int(min = -0x7fffffff, max = 0x7fffffff): Schema<number> {
  return make({ kind: "int", min, max }, (v, p) => {
    if (typeof v !== "number" || !Number.isInteger(v)) return issue(p, `expected an integer, got ${typeOf(v)}`);
    if (v < min || v > max) return issue(p, `expected an integer in [${min}, ${max}], got ${v}`);
    return [];
  });
}

export function num(min = -Infinity, max = Infinity): Schema<number> {
  return make({ kind: "num", min, max }, (v, p) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return issue(p, `expected a finite number, got ${typeOf(v)}`);
    if (v < min || v > max) return issue(p, `expected a number in [${min}, ${max}], got ${v}`);
    return [];
  });
}

export function str(minLength = 0, maxLength = 256): Schema<string> {
  return make({ kind: "str", minLength, maxLength }, (v, p) => {
    if (typeof v !== "string") return issue(p, `expected a string, got ${typeOf(v)}`);
    if (v.length < minLength || v.length > maxLength) {
      return issue(p, `expected ${minLength}..${maxLength} characters, got ${v.length}`);
    }
    return [];
  });
}

/**
 * A closed set of string values.
 *
 * The literal types survive: `enumOf("hidden", "revealed")` infers
 * `"hidden" | "revealed"`, not `string`, so a typo in a comparison downstream
 * is a compile error rather than a branch that never runs.
 */
export function enumOf<const V extends readonly [string, ...string[]]>(...values: V): Schema<V[number]> {
  return make({ kind: "enum", values }, (v, p) =>
    typeof v === "string" && (values as readonly string[]).includes(v)
      ? []
      : issue(p, `expected one of ${values.join(" | ")}, got ${JSON.stringify(v)}`));
}

export function array<S extends AnySchema>(item: S, min = 0, max = 4096): Schema<readonly Infer<S>[]> {
  return make({ kind: "array", item, min, max }, (v, p) => {
    if (!Array.isArray(v)) return issue(p, `expected an array, got ${typeOf(v)}`);
    if (v.length < min || v.length > max) return issue(p, `expected ${min}..${max} items, got ${v.length}`);
    const issues: Issue[] = [];
    for (let i = 0; i < v.length; i++) issues.push(...item.check(v[i], `${p}[${i}]`));
    return issues;
  });
}

type Shape = Readonly<Record<string, AnySchema>>;
type InferShape<S extends Shape> = { readonly [K in keyof S]: Infer<S[K]> };

/**
 * An object with exactly these fields.
 *
 * Extra keys are an error rather than ignored. A validator that shrugs at a
 * field it does not know accepts last week's shape as this week's, which is
 * the same class of failure as a guard that cannot run: it reports success
 * without having looked at what changed.
 */
export function object<S extends Shape>(fields: S): Schema<InferShape<S>> {
  return make({ kind: "object", fields }, (v, p) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      return issue(p, `expected an object, got ${typeOf(v)}`);
    }
    const record = v as Record<string, unknown>;
    const issues: Issue[] = [];
    for (const [key, schema] of Object.entries(fields)) {
      const at = p === "" ? key : `${p}.${key}`;
      if (!(key in record)) issues.push({ path: at, message: "missing" });
      else issues.push(...schema.check(record[key], at));
    }
    for (const key of Object.keys(record)) {
      if (!(key in fields)) issues.push({ path: p === "" ? key : `${p}.${key}`, message: "unexpected field" });
    }
    return issues;
  });
}

export function union<S extends readonly [AnySchema, ...AnySchema[]]>(...options: S): Schema<Infer<S[number]>> {
  return make({ kind: "union", options }, (v, p) => {
    for (const option of options) if (option.check(v, p).length === 0) return [];
    return issue(p, `matched none of the ${options.length} alternatives`);
  });
}

/**
 * A schema narrowed by a predicate the type system cannot express -- "the
 * cells array is exactly width * height long", and such.
 *
 * `label` is what the failure says, so it is phrased as the thing that should
 * have been true rather than as the name of a function.
 */
export function refine<S extends AnySchema>(base: S, label: string, holds: (value: Infer<S>) => boolean): S {
  const node: Node = { kind: "refine", base, label, holds: holds as (value: unknown) => boolean };
  const check = (v: unknown, p: string): Issue[] => {
    const issues = base.check(v, p);
    if (issues.length > 0) return issues;
    return holds(v as Infer<S>) ? [] : issue(p, label);
  };
  return { name: base.name, node, check } as unknown as S;
}

/** Validate, and get the value back at its type when it is one. */
export function validate<S extends AnySchema>(schema: S, value: unknown): Result<Infer<S>> {
  const issues = schema.check(value, "");
  return issues.length === 0
    ? { ok: true, value: value as Infer<S> }
    : { ok: false, issues };
}

/** Validate or throw. For a boundary where carrying on is not an option. */
export function parse<S extends AnySchema>(schema: S, value: unknown): Infer<S> {
  const result = validate(schema, value);
  if (result.ok) return result.value;
  const where = schema.name ? `${schema.name}: ` : "";
  throw new TypeError(where + result.issues.map((i) => `${i.path || "value"} ${i.message}`).join("; "));
}
