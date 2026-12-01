/**
 * Loads contracts/*.json and checks documents against them. The provider
 * tests and the consumer tests both go through here, so both are held to the
 * same file.
 */
import fs from "node:fs";
import path from "node:path";
import { schemaProblems, validate, type Schema } from "../../packages/core/src/index.ts";

export const CONTRACTS_DIR = path.resolve(import.meta.dirname, "../../contracts");

export interface HttpContract {
  name: string;
  kind: "http";
  service: "api" | "queue" | "worker";
  method: "GET" | "POST";
  path: string;
  consumer?: string;
  request?: { headers?: Schema; query?: Schema; body?: Schema };
  responses: Record<string, { body: Schema; headers?: Schema }>;
  examples?: { request?: unknown[]; responses?: Record<string, unknown[]> };
}

export interface MessageContract {
  name: string;
  kind: "message";
  topic: string;
  producer: string;
  consumer: string;
  headers: Schema;
  payload: Schema;
  examples?: { payload?: unknown[] };
}

export type Contract = HttpContract | MessageContract;

const definitions: Record<string, Schema> = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, "definitions.json"), "utf8"));

export function resolve(ref: string): Schema | undefined {
  const m = /^definitions\.json#\/([A-Za-z0-9_]+)$/.exec(ref);
  return m ? definitions[m[1] as string] : undefined;
}

export function definitionNames(): string[] {
  return Object.keys(definitions).filter((k) => !k.startsWith("$"));
}

export function loadContracts(): Contract[] {
  return fs.readdirSync(CONTRACTS_DIR)
    .filter((f) => f.endsWith(".json") && f !== "definitions.json")
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, f), "utf8")) as Contract);
}

export function contract(name: string): Contract {
  const c = loadContracts().find((x) => x.name === name);
  if (!c) throw new Error(`no contract named ${name}`);
  return c;
}

export function httpContract(name: string): HttpContract {
  const c = contract(name);
  if (c.kind !== "http") throw new Error(`${name} is not an http contract`);
  return c;
}

export function messageContract(name: string): MessageContract {
  const c = contract(name);
  if (c.kind !== "message") throw new Error(`${name} is not a message contract`);
  return c;
}

export function check(schema: Schema, value: unknown): string[] {
  return validate(schema, value, resolve);
}

export function staticProblems(schema: unknown): string[] {
  return schemaProblems(schema, resolve);
}

/**
 * Problems with a response against a contract: an undeclared status is a
 * problem in itself, not a reason to skip the body.
 */
export function responseProblems(c: HttpContract, status: number, body: unknown, headers: Record<string, string> = {}): string[] {
  const declared = c.responses[String(status)];
  if (!declared) return [`${c.name}: status ${status} is not declared (declared: ${Object.keys(c.responses).join(", ")})`];
  const out = check(declared.body, body).map((e) => `${c.name} ${status} body ${e}`);
  if (declared.headers) out.push(...check(declared.headers, headers).map((e) => `${c.name} ${status} headers ${e}`));
  return out;
}

export function requestProblems(c: HttpContract, req: { body?: unknown; headers?: Record<string, string>; query?: Record<string, string> }): string[] {
  const out: string[] = [];
  if (c.request?.body) out.push(...check(c.request.body, req.body ?? null).map((e) => `${c.name} request body ${e}`));
  if (c.request?.headers) out.push(...check(c.request.headers, req.headers ?? {}).map((e) => `${c.name} request headers ${e}`));
  if (c.request?.query) out.push(...check(c.request.query, req.query ?? {}).map((e) => `${c.name} request query ${e}`));
  return out;
}

/** Records which (contract, status) pairs a test run has actually observed. */
export class Coverage {
  readonly seen = new Map<string, Set<string>>();
  hit(name: string, status: number): void {
    const s = this.seen.get(name) ?? new Set<string>();
    s.add(String(status));
    this.seen.set(name, s);
  }
  missing(contracts: HttpContract[]): string[] {
    return contracts.flatMap((c) => Object.keys(c.responses).filter((s) => !this.seen.get(c.name)?.has(s)).map((s) => `${c.name} ${s}`));
  }
}
