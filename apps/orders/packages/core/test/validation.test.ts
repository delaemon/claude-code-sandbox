import { test } from "node:test";
import assert from "node:assert/strict";
import { validateOrderRequest } from "../src/index.ts";

const catalog = new Map([["WIDGET", 1299], ["GIZMO", 899]]);
const good = { customerId: "c-1", currency: "USD", lines: [{ sku: "WIDGET", quantity: 2 }] };

test("a valid request passes and is normalised", () => {
  const r = validateOrderRequest(good, catalog);
  assert.ok(r.ok);
  assert.deepEqual(r.value, good);
});

test("every problem is reported, with a path", () => {
  const r = validateOrderRequest(
    { customerId: "", currency: "EUR", lines: [{ sku: "NOPE", quantity: 0 }, { sku: "WIDGET", quantity: 1.5, extra: 1 }], x: 1 },
    catalog,
  );
  assert.equal(r.ok, false);
  const paths = !r.ok ? r.errors.map((e) => e.path).sort() : [];
  assert.deepEqual(paths, ["currency", "customerId", "lines[0].quantity", "lines[0].sku", "lines[1].extra", "lines[1].quantity", "x"]);
});

test("duplicate skus, too many lines, and non-object bodies are rejected", () => {
  assert.equal(validateOrderRequest({ ...good, lines: [{ sku: "WIDGET", quantity: 1 }, { sku: "WIDGET", quantity: 1 }] }, catalog).ok, false);
  const many = Array.from({ length: 21 }, () => ({ sku: "WIDGET", quantity: 1 }));
  assert.equal(validateOrderRequest({ ...good, lines: many }, catalog).ok, false);
  for (const bad of [null, [], "x", 3]) assert.equal(validateOrderRequest(bad, catalog).ok, false);
  assert.equal(validateOrderRequest({ ...good, lines: [] }, catalog).ok, false);
  assert.equal(validateOrderRequest({ ...good, lines: [{ sku: "WIDGET", quantity: 1000 }] }, catalog).ok, false);
  assert.equal(validateOrderRequest({ ...good, customerId: "has space" }, catalog).ok, false);
});
