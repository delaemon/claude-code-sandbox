import { test } from "node:test";
import assert from "node:assert/strict";
import { validate, type Schema } from "../src/index.ts";

const order: Schema = {
  type: "object",
  required: ["id", "state"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, pattern: "^ord_" },
    state: { enum: ["pending", "reserved"] },
    total: { type: "integer", minimum: 0 },
    tags: { type: "array", items: { type: "string" }, maxItems: 2 },
    reason: { type: ["string", "null"] },
  },
};

test("valid documents produce no errors", () => {
  assert.deepEqual(validate(order, { id: "ord_1", state: "pending", total: 5, tags: ["a"], reason: null }), []);
});

test("each keyword rejects what it should", () => {
  const cases: Array<[unknown, RegExp]> = [
    [{ state: "pending" }, /missing required "id"/],
    [{ id: "x_1", state: "pending" }, /does not match/],
    [{ id: "ord_1", state: "paid" }, /not in enum/],
    [{ id: "ord_1", state: "pending", total: -1 }, /below minimum/],
    [{ id: "ord_1", state: "pending", total: 1.5 }, /expected integer/],
    [{ id: "ord_1", state: "pending", tags: ["a", "b", "c"] }, /more than 2/],
    [{ id: "ord_1", state: "pending", tags: [1] }, /\$\.tags\[0\]: expected string/],
    [{ id: "ord_1", state: "pending", extra: 1 }, /unexpected property "extra"/],
    [{ id: "ord_1", state: "pending", reason: 3 }, /expected string\|null/],
    ["nope", /expected object/],
  ];
  for (const [doc, re] of cases) {
    const errs = validate(order, doc);
    assert.ok(errs.some((e) => re.test(e)), `${JSON.stringify(doc)} -> ${JSON.stringify(errs)}`);
  }
});

test("an unknown keyword is an error, not silently ignored", () => {
  assert.match(validate({ type: "integer", minimun: 0 } as Schema, -5).join(), /unsupported keyword "minimun"/);
});

test("$ref resolves through the resolver; an unresolvable ref is an error", () => {
  const defs: Record<string, Schema> = { "defs#/id": { type: "string", pattern: "^ord_" } };
  const resolve = (r: string) => defs[r];
  assert.deepEqual(validate({ $ref: "defs#/id" }, "ord_9", resolve), []);
  assert.equal(validate({ $ref: "defs#/id" }, "x", resolve).length, 1);
  assert.match(validate({ $ref: "defs#/missing" }, "x", resolve).join(), /unresolvable/);
});

test("anyOf and const", () => {
  const s: Schema = { anyOf: [{ const: "a" }, { type: "integer" }] };
  assert.deepEqual(validate(s, "a"), []);
  assert.deepEqual(validate(s, 3), []);
  assert.equal(validate(s, "b").length, 1);
});
