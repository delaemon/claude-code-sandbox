/**
 * The contract files themselves: well-formed, examples conform, and the route
 * tables and the contract files describe the same set of endpoints.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTelemetry } from "../../packages/platform/src/telemetry.ts";
import { DEFAULT_POLICY } from "../../packages/core/src/index.ts";
import { apiRoutes } from "../../services/api/src/routes.ts";
import { InMemoryOrderStore } from "../../services/api/src/store.ts";
import { DEFAULT_CATALOG } from "../../services/api/src/catalog.ts";
import { Broker } from "../../services/queue/src/broker.ts";
import { queueRoutes } from "../../services/queue/src/routes.ts";
import { workerRoutes } from "../../services/worker/src/worker.ts";
import { check, definitionNames, loadContracts, resolve, staticProblems, type HttpContract } from "../support/contracts.ts";

const contracts = loadContracts();
const http = contracts.filter((c): c is HttpContract => c.kind === "http");

test("there are contracts for every service and the message", () => {
  assert.ok(http.some((c) => c.service === "api"));
  assert.ok(http.some((c) => c.service === "queue"));
  assert.ok(http.some((c) => c.service === "worker"));
  assert.ok(contracts.some((c) => c.kind === "message"));
});

test("every schema in every contract uses only supported keywords and resolvable refs", () => {
  const problems: string[] = [];
  for (const name of definitionNames()) problems.push(...staticProblems(resolve(`definitions.json#/${name}`)).map((p) => `definitions.${name} ${p}`));
  for (const c of contracts) {
    const schemas: Array<[string, unknown]> = c.kind === "http"
      ? [
          ...Object.entries(c.request ?? {}).map(([k, s]) => [`request.${k}`, s] as [string, unknown]),
          ...Object.entries(c.responses).flatMap(([st, r]) => [[`${st}.body`, r.body], ...(r.headers ? [[`${st}.headers`, r.headers]] : [])] as Array<[string, unknown]>),
        ]
      : [["headers", c.headers], ["payload", c.payload]];
    for (const [where, s] of schemas) problems.push(...staticProblems(s).map((p) => `${c.name} ${where} ${p}`));
  }
  assert.deepEqual(problems, []);
});

test("every example in a contract conforms to its own schema", () => {
  const problems: string[] = [];
  let n = 0;
  for (const c of contracts) {
    if (c.kind === "http") {
      for (const ex of c.examples?.request ?? []) {
        n++;
        problems.push(...check(c.request?.body ?? {}, ex).map((e) => `${c.name} request example ${e}`));
      }
      for (const [status, list] of Object.entries(c.examples?.responses ?? {})) {
        const declared = c.responses[status];
        if (!declared) { problems.push(`${c.name}: example for undeclared status ${status}`); continue; }
        for (const ex of list) {
          n++;
          problems.push(...check(declared.body, ex).map((e) => `${c.name} ${status} example ${e}`));
        }
      }
    } else {
      for (const ex of c.examples?.payload ?? []) {
        n++;
        problems.push(...check(c.payload, ex).map((e) => `${c.name} payload example ${e}`));
      }
    }
  }
  assert.ok(n >= 15, `only ${n} examples — the contracts have lost their examples`);
  assert.deepEqual(problems, []);
});

test("route tables and contract files describe exactly the same endpoints", () => {
  const t = createTelemetry({ serviceName: "x", disabled: true });
  const tables: Record<string, Array<{ method: string; pattern: string }>> = {
    api: apiRoutes({ store: new InMemoryOrderStore(), events: { orderCreated: async () => {} }, clock: () => 0, newId: () => "x", catalog: DEFAULT_CATALOG, policy: DEFAULT_POLICY, telemetry: t }),
    queue: queueRoutes(new Broker({ clock: () => 0, newId: () => "x" }), t),
    worker: workerRoutes({}),
  };
  for (const [service, routes] of Object.entries(tables)) {
    const served = routes.map((r) => `${r.method} ${r.pattern}`).sort();
    const contracted = http.filter((c) => c.service === service).map((c) => `${c.method} ${c.path}`).sort();
    assert.deepEqual(served, contracted, `${service}: served routes vs contracts/${service}.*.json`);
  }
});

test("a contract names a unique endpoint", () => {
  const keys = http.map((c) => `${c.service} ${c.method} ${c.path}`);
  assert.equal(new Set(keys).size, keys.length);
  const names = contracts.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
});
