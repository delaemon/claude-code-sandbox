import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BACKOFF, backoffMs, mulberry32, shouldDeadLetter } from "../src/index.ts";

test("exponential schedule from the attempt number", () => {
  const p = { baseMs: 100, factor: 2, maxMs: 10_000, jitter: "none" as const };
  assert.deepEqual([1, 2, 3, 4, 5].map((a) => backoffMs(a, p)), [100, 200, 400, 800, 1600]);
});

test("the schedule is capped at maxMs, however many attempts", () => {
  const p = { baseMs: 100, factor: 2, maxMs: 1_000, jitter: "none" as const };
  assert.equal(backoffMs(5, p), 1_000);
  assert.equal(backoffMs(60, p), 1_000);
  assert.equal(backoffMs(2000, p), 1_000); // 2^1999 is Infinity
});

test("full jitter stays inside [0, capped delay) and is reproducible for a seed", () => {
  const p = { ...DEFAULT_BACKOFF, jitter: "full" as const };
  const a = mulberry32(7), b = mulberry32(7);
  for (let attempt = 1; attempt <= 30; attempt++) {
    const d = backoffMs(attempt, p, a);
    assert.ok(d >= 0 && d < Math.min(p.maxMs, p.baseMs * 2 ** (attempt - 1)), `attempt ${attempt}: ${d}`);
    assert.equal(d, backoffMs(attempt, p, b));
  }
  assert.throws(() => backoffMs(1, p));
});

test("attempt numbers below 1 or fractional are rejected", () => {
  assert.throws(() => backoffMs(0, DEFAULT_BACKOFF), RangeError);
  assert.throws(() => backoffMs(1.5, DEFAULT_BACKOFF), RangeError);
});

test("dead-letter after exactly maxAttempts deliveries", () => {
  assert.equal(shouldDeadLetter(2, 3), false);
  assert.equal(shouldDeadLetter(3, 3), true);
  assert.equal(shouldDeadLetter(4, 3), true);
});
