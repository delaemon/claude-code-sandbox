import { test } from "node:test";
import assert from "node:assert/strict";
import { Broker } from "../src/broker.ts";

function setup(maxAttempts = 3) {
  let now = 10_000;
  let n = 0;
  const broker = new Broker({
    clock: () => now,
    newId: () => `id${++n}`,
    maxAttempts,
    defaultVisibilityMs: 1_000,
    backoff: { baseMs: 100, factor: 2, maxMs: 5_000, jitter: "none" },
  });
  return { broker, advance: (ms: number) => { now += ms; } };
}

test("publish then lease delivers in order, attempt 1, and hides the message", () => {
  const { broker } = setup();
  broker.publish("t", { n: 1 });
  broker.publish("t", { n: 2 });
  const [a, b] = broker.lease("t", { max: 5 });
  assert.deepEqual([a?.payload, b?.payload], [{ n: 1 }, { n: 2 }]);
  assert.equal(a?.attempt, 1);
  assert.deepEqual(broker.lease("t"), []);
  assert.equal(broker.stats("t").inflight, 2);
});

test("topics are isolated", () => {
  const { broker } = setup();
  broker.publish("a", 1);
  assert.deepEqual(broker.lease("b"), []);
  assert.equal(broker.lease("a").length, 1);
});

test("ack removes the message for good", () => {
  const { broker, advance } = setup();
  broker.publish("t", 1);
  const [d] = broker.lease("t");
  assert.equal(broker.ack(d!.leaseId), "acked");
  advance(60_000);
  assert.deepEqual(broker.lease("t"), []);
  assert.equal(broker.stats("t").acked, 1);
});

test("an expired lease is redelivered with the attempt count kept", () => {
  const { broker, advance } = setup();
  broker.publish("t", "x");
  const [first] = broker.lease("t", { visibilityMs: 500 });
  advance(499);
  assert.deepEqual(broker.lease("t"), [], "still invisible before the timeout");
  advance(1);
  const [second] = broker.lease("t");
  assert.equal(second?.id, first?.id);
  assert.equal(second?.attempt, 2);
});

test("the holder of an expired lease can no longer ack or nack: someone else may own the message", () => {
  const { broker, advance } = setup();
  broker.publish("t", "x");
  const [old] = broker.lease("t", { visibilityMs: 100 });
  advance(100);
  const [fresh] = broker.lease("t");
  assert.equal(broker.ack(old!.leaseId), "unknown_lease");
  assert.equal(broker.nack(old!.leaseId), "unknown_lease");
  assert.equal(broker.ack(fresh!.leaseId), "acked");
});

test("nack requeues after the backoff for its attempt number", () => {
  const { broker, advance } = setup(5);
  broker.publish("t", "x");
  let [d] = broker.lease("t");
  assert.equal(broker.nack(d!.leaseId), "requeued");
  advance(99);
  assert.deepEqual(broker.lease("t"), [], "attempt 1 backs off 100ms");
  advance(1);
  [d] = broker.lease("t");
  assert.equal(d?.attempt, 2);
  broker.nack(d!.leaseId);
  advance(199);
  assert.deepEqual(broker.lease("t"), [], "attempt 2 backs off 200ms");
  advance(1);
  assert.equal(broker.lease("t")[0]?.attempt, 3);
});

test("an explicit delay overrides the backoff", () => {
  const { broker, advance } = setup();
  broker.publish("t", "x");
  broker.nack(broker.lease("t")[0]!.leaseId, { delayMs: 0 });
  assert.equal(broker.lease("t").length, 1);
  void advance;
});

test("dead-letters after exactly maxAttempts failed deliveries (nack)", () => {
  const { broker, advance } = setup(3);
  broker.publish("t", "x");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const [d] = broker.lease("t");
    assert.equal(d?.attempt, attempt);
    assert.equal(broker.nack(d!.leaseId, { delayMs: 0 }), attempt < 3 ? "requeued" : "dead_lettered");
    advance(1);
  }
  assert.deepEqual(broker.lease("t"), []);
  const dead = broker.deadLetters("t");
  assert.equal(dead.length, 1);
  assert.equal(dead[0]?.attempts, 3);
  assert.equal(dead[0]?.deadLetterReason, "max_attempts");
});

test("dead-letters after maxAttempts expired leases too", () => {
  const { broker, advance } = setup(2);
  broker.publish("t", "x");
  broker.lease("t", { visibilityMs: 10 });
  advance(10);
  assert.equal(broker.lease("t", { visibilityMs: 10 })[0]?.attempt, 2);
  advance(10);
  assert.deepEqual(broker.lease("t"), []);
  assert.equal(broker.stats("t").deadLettered, 1);
});

test("reject dead-letters at once", () => {
  const { broker } = setup(5);
  broker.publish("t", "poison");
  assert.equal(broker.nack(broker.lease("t")[0]!.leaseId, { reject: true }), "dead_lettered");
  assert.equal(broker.deadLetters("t")[0]?.deadLetterReason, "rejected");
});

test("stats count ready, delayed, inflight", () => {
  const { broker } = setup();
  broker.publish("t", 1);
  broker.publish("t", 2);
  broker.publish("t", 3);
  const [a, b] = broker.lease("t", { max: 2 });
  broker.nack(a!.leaseId);
  void b;
  assert.deepEqual(broker.stats("t"), { ready: 1, delayed: 1, inflight: 1, deadLettered: 0, published: 3, acked: 0 });
});
