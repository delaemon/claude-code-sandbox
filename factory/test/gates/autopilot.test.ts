import { test } from "node:test";
import assert from "node:assert/strict";
import { workOrder, renderWorkOrder } from "../../src/gates/autopilot.ts";
import { summarize, type GateRecord } from "../../src/gates/runner.ts";

const rec = (name: string, exit: 0 | 1 | 2 | 3, evidence: string[] = []): GateRecord =>
  ({ name, tier: "full", exit, status: ["ok", "FAIL", "FAIL", "note"][exit], ms: 1, summary: `${name} ${exit}`, evidence });

test("orders cause first: typecheck before tests before mutation, whatever order they ran in", () => {
  const rep = summarize("full", null, null, [
    rec("mutation", 1, ["killed a", "SURVIVED b — claim"]),
    rec("app-test", 1, ["noise", "not ok 3 - adds"]),
    rec("typecheck", 1, ["src/x.ts(1,1): error TS2322: nope", "Found 1 error"]),
    rec("boundary", 0),
    rec("app-e2e", 3),
  ], [{ name: "app-load", tier: "full" }]);
  const wo = workOrder(rep);
  assert.equal(wo.exit, 1);
  assert.deepEqual(wo.items.map((i) => i.gate), ["typecheck", "app-test", "mutation"]);
  assert.deepEqual(wo.items[0].evidence, ["src/x.ts(1,1): error TS2322: nope"]);
  assert.deepEqual(wo.items[1].evidence, ["not ok 3 - adds"]);
  assert.deepEqual(wo.items[2].evidence, ["SURVIVED b — claim"]);
  assert.deepEqual(wo.notAsked, ["app-load"]);
  assert.match(wo.didNotRun[0], /^app-e2e/);
  assert.match(renderWorkOrder(wo), /^1\. typecheck/);
});

test("exit 2 is work too; unknown gates keep their tail; an empty report could not look", () => {
  const wo = workOrder(summarize("fast", null, null, [rec("weird", 1, ["a", "b"]), rec("secrets", 2)], []));
  assert.deepEqual(wo.items.map((i) => i.gate), ["secrets", "weird"]);
  assert.match(wo.items[0].means, /could not look/);
  assert.deepEqual(wo.items[1].evidence, ["a", "b"]);
  assert.equal(workOrder(summarize("fast", null, null, [], [])).exit, 2);
  assert.equal(workOrder(summarize("fast", null, null, [rec("a", 0)], [])).exit, 0);
});
