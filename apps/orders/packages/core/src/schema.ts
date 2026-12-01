/**
 * A deliberately small JSON-Schema subset, enough for the contracts in
 * contracts/*.json. Pure: no I/O; $ref targets come from a resolver.
 *
 * An unknown keyword is an ERROR, not ignored. A contract that says
 * "minimun": 0 must not quietly validate everything.
 */

export type JsonType = "string" | "integer" | "number" | "boolean" | "object" | "array" | "null";

export interface Schema {
  type?: JsonType | JsonType[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  anyOf?: Schema[];
  $ref?: string;
  description?: string;
  title?: string;
  examples?: unknown[];
  $comment?: string;
}

const KNOWN = new Set([
  "type", "enum", "const", "properties", "required", "additionalProperties", "items",
  "minItems", "maxItems", "minLength", "maxLength", "pattern", "minimum", "maximum",
  "anyOf", "$ref", "description", "title", "examples", "$comment",
]);

export type RefResolver = (ref: string) => Schema | undefined;

function typeOf(v: unknown): JsonType {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v as JsonType;
}

function typeMatches(actual: JsonType, wanted: JsonType): boolean {
  return actual === wanted || (wanted === "number" && actual === "integer");
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Returns a list of "path: problem" strings; empty means valid. */
export function validate(schema: Schema, value: unknown, resolve?: RefResolver, path = "$"): string[] {
  const errors: string[] = [];
  for (const k of Object.keys(schema)) {
    if (!KNOWN.has(k)) errors.push(`${path}: schema uses unsupported keyword "${k}"`);
  }
  if (errors.length > 0) return errors;

  if (schema.$ref !== undefined) {
    const target = resolve?.(schema.$ref);
    if (!target) return [`${path}: unresolvable $ref ${schema.$ref}`];
    errors.push(...validate(target, value, resolve, path));
  }
  if (schema.anyOf) {
    const results = schema.anyOf.map((s) => validate(s, value, resolve, path));
    if (!results.some((r) => r.length === 0)) {
      errors.push(`${path}: matches none of anyOf (${results.map((r) => r[0]).join(" | ")})`);
    }
  }

  const actual = typeOf(value);
  if (schema.type !== undefined) {
    const wanted = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!wanted.some((w) => typeMatches(actual, w))) {
      errors.push(`${path}: expected ${wanted.join("|")}, got ${actual}`);
      return errors;
    }
  }
  if (schema.const !== undefined && !deepEqual(schema.const, value)) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum && !schema.enum.some((e) => deepEqual(e, value))) {
    errors.push(`${path}: ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: does not match /${schema.pattern}/`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, i) => errors.push(...validate(schema.items as Schema, item, resolve, `${path}[${i}]`)));
  }
  if (actual === "object") {
    const obj = value as Record<string, unknown>;
    for (const req of schema.required ?? []) {
      if (!(req in obj)) errors.push(`${path}: missing required "${req}"`);
    }
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      const sub = props[k];
      if (sub) errors.push(...validate(sub, v, resolve, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}: unexpected property "${k}"`);
      else if (typeof schema.additionalProperties === "object") errors.push(...validate(schema.additionalProperties, v, resolve, `${path}.${k}`));
    }
  }
  return errors;
}

/**
 * Static check of a schema: every keyword known, every $ref resolvable,
 * including inside anyOf branches no example happens to take.
 */
export function schemaProblems(schema: unknown, resolve?: RefResolver, path = "$"): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return [`${path}: a schema must be an object`];
  const s = schema as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) out.push(`${path}: unsupported keyword "${k}"`);
  if (typeof s.$ref === "string" && !resolve?.(s.$ref)) out.push(`${path}: unresolvable $ref ${s.$ref}`);
  if (s.properties && typeof s.properties === "object") {
    for (const [k, v] of Object.entries(s.properties)) out.push(...schemaProblems(v, resolve, `${path}.properties.${k}`));
  }
  if (s.items !== undefined) out.push(...schemaProblems(s.items, resolve, `${path}.items`));
  if (typeof s.additionalProperties === "object") out.push(...schemaProblems(s.additionalProperties, resolve, `${path}.additionalProperties`));
  if (Array.isArray(s.anyOf)) s.anyOf.forEach((b, i) => out.push(...schemaProblems(b, resolve, `${path}.anyOf[${i}]`)));
  for (const req of Array.isArray(s.required) ? s.required : []) {
    if (s.properties && typeof s.properties === "object" && !(req in s.properties) && s.additionalProperties === false) {
      out.push(`${path}: "${req}" is required but can never be present`);
    }
  }
  return out;
}
