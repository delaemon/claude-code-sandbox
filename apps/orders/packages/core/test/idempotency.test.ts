import { test } from "node:test";
import assert from "node:assert/strict";
import { IdempotencyLedger, checkIdempotencyKey, fingerprint } from "../src/index.ts";

function ledger() {
  let now = 1_000;
  const l = new IdempotencyLedger<{ id: string }>({ clock: () => now, ttlMs: 60_000 });
  return { l, advance: (ms: number) => { now += ms; } };
}

test("first use is new; same key and body after completion replays the stored response", () => {
  const { l } = ledger();
  const fp = fingerprint({ a: 1 });
  assert.deepEqual(l.begin("k1", fp), { kind: "new" });
  l.complete("k1", { id: "order-1" });
  assert.deepEqual(l.begin("k1", fp), { kind: "replay", response: { id: "order-1" } });
});

test("same key with a different body is a mismatch, never a replay", () => {
  const { l } = ledger();
  l.begin("k1", fingerprint({ a: 1 }));
  l.complete("k1", { id: "order-1" });
  assert.deepEqual(l.begin("k1", fingerprint({ a: 2 })), { kind: "mismatch" });
});

test("a key whose first request has not finished reports in_progress", () => {
  const { l } = ledger();
  const fp = fingerprint({ a: 1 });
  l.begin("k1", fp);
  assert.deepEqual(l.begin("k1", fp), { kind: "in_progress" });
});

test("abort frees the key for a retry", () => {
  const { l } = ledger();
  const fp = fingerprint({ a: 1 });
  l.begin("k1", fp);
  l.abort("k1");
  assert.deepEqual(l.begin("k1", fp), { kind: "new" });
});

test("entries expire after the TTL and are swept", () => {
  const { l, advance } = ledger();
  const fp = fingerprint({ a: 1 });
  l.begin("k1", fp);
  l.complete("k1", { id: "o" });
  advance(59_999);
  assert.equal(l.begin("k1", fp).kind, "replay");
  advance(60_001);
  assert.equal(l.sweep(), 1);
  assert.equal(l.size, 0);
  assert.equal(l.begin("k1", fp).kind, "new");
});

test("fingerprint ignores key order but not values", () => {
  assert.equal(fingerprint({ a: 1, b: [1, { c: 2, d: 3 }] }), fingerprint({ b: [1, { d: 3, c: 2 }], a: 1 }));
  assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: "1" }));
  assert.notEqual(fingerprint({ lines: [1, 2] }), fingerprint({ lines: [2, 1] }));
});

test("key rules", () => {
  assert.ok(checkIdempotencyKey(undefined));
  assert.ok(checkIdempotencyKey(""));
  assert.ok(checkIdempotencyKey("has space"));
  assert.ok(checkIdempotencyKey("x".repeat(256)));
  assert.equal(checkIdempotencyKey("abc-123_XYZ"), null);
});
