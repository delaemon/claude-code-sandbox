/**
 * End to end: queue, api and worker as three real processes on ephemeral
 * ports, exporting OTLP to a throwaway collector.
 *
 * What only this layer catches: process wiring (env, ports, main.ts), real
 * timers (visibility timeouts, polling), a process dying between a side
 * effect and its ack, and trace context surviving three process boundaries.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { Collector } from "../support/collector.ts";
import { startAll, startService, type Proc } from "../support/procs.shell.ts";
import { call } from "../support/stack.shell.ts";
import { sleep, waitFor } from "../support/time.shell.ts";

const VISIBILITY_MS = 600;
let collector: Collector;
let queue: Proc, api: Proc, worker: Proc;
let workerEnv: Record<string, string>;
let seq = 0;

before(async () => {
  collector = await new Collector().start();
  const env = { OTEL_EXPORTER_OTLP_ENDPOINT: collector.url, OTEL_BSP_SCHEDULE_DELAY: "100", OTEL_SDK_DISABLED: "false" };
  ({ queue, api, worker, workerEnv } = await startAll(env, { WORKER_VISIBILITY_MS: String(VISIBILITY_MS), WORKER_POLL_MS: "20" }));
});

after(async () => {
  for (const p of [worker, api, queue]) await p?.stop("SIGTERM");
  await collector?.stop();
});

type Order = { id: string; state: string; cancelReason: string | null; history: Array<{ to: string; attempt: number; eventId: string }>; transitionReplays: number };

async function create(lines: Array<{ sku: string; quantity: number }>, customerId = "e2e", key = `e2e-${++seq}`) {
  return call(`${api.url}/orders`, { method: "POST", headers: { "idempotency-key": key }, body: { customerId, currency: "USD", lines } });
}
const getOrder = async (id: string): Promise<Order> => (await call(`${api.url}/orders/${id}`)).body;
const settled = (id: string) => waitFor(`order ${id} to leave pending`, async () => {
  const o = await getOrder(id);
  return o.state === "pending" ? undefined : o;
});
const stats = async () => (await call(`${queue.url}/topics/order.created/stats`)).body;
const drained = () => waitFor("the queue to drain", async () => {
  const s = await stats();
  return s.ready + s.delayed + s.inflight === 0 ? s : undefined;
}, 15_000);

const firstTraceOrder: string[] = [];

test("in-stock orders reach reserved; out-of-stock orders reach cancelled(out_of_stock)", async () => {
  const ok = await Promise.all([
    create([{ sku: "WIDGET", quantity: 3 }]),
    create([{ sku: "GADGET", quantity: 1 }, { sku: "GIZMO", quantity: 120 }]),
  ]);
  const oos = await Promise.all([
    create([{ sku: "RARE-ITEM", quantity: 1 }]),
    create([{ sku: "WIDGET", quantity: 1 }, { sku: "RARE-ITEM", quantity: 2 }]),
  ]);
  for (const r of [...ok, ...oos]) assert.equal(r.status, 201, JSON.stringify(r.body));
  firstTraceOrder.push(ok[0]!.body.id);
  for (const r of ok) {
    const o = await settled(r.body.id);
    assert.equal(o.state, "reserved");
    assert.equal(o.history.length, 1);
  }
  for (const r of oos) {
    const o = await settled(r.body.id);
    assert.equal(o.state, "cancelled");
    assert.equal(o.cancelReason, "out_of_stock");
  }
});

test("idempotency across processes: one key, one order, one message — sequential and concurrent", async () => {
  await drained();
  const before = (await stats()).published;
  const body = [{ sku: "WIDGET", quantity: 1 }];
  const a = await create(body, "idem-seq", "idem-seq-key");
  const b = await create(body, "idem-seq", "idem-seq-key");
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(b.headers["idempotent-replayed"], "true");
  assert.equal(b.body.id, a.body.id);

  const burst = await Promise.all(Array.from({ length: 8 }, () => create(body, "idem-burst", "idem-burst-key")));
  const created = burst.filter((r) => r.status === 201);
  assert.ok(created.length >= 1, `statuses: ${burst.map((r) => r.status)}`);
  assert.ok(burst.every((r) => r.status === 201 || r.status === 409), `statuses: ${burst.map((r) => r.status)}`);
  assert.equal(new Set(created.map((r) => r.body.id)).size, 1, "every success names the same order");

  for (const c of ["idem-seq", "idem-burst"]) {
    assert.equal((await call(`${api.url}/orders?customerId=${c}`)).body.orders.length, 1, `${c}: exactly one order`);
  }
  await drained();
  assert.equal((await stats()).published - before, 2, "exactly one order.created per key");
});

test("worker crashes after the transition, before the ack: redelivery is a replay, not a second transition", async () => {
  await drained();
  await worker.stop("SIGTERM");
  const crashing = await startService("worker", { ...workerEnv, WORKER_CRASH_BEFORE_ACK: "1" });
  const r = await create([{ sku: "DOOHICKEY", quantity: 2 }], "crash");
  assert.equal(r.status, 201);
  assert.equal(await crashing.exited, 70, "the worker should have crashed by injection");

  const mid = await getOrder(r.body.id);
  assert.equal(mid.state, "reserved", "the transition happened before the crash");
  assert.equal((await stats()).inflight, 1, "and the message was never acked");

  worker = await startService("worker", workerEnv);
  const after = await waitFor("the redelivery to be seen as a replay", async () => {
    const o = await getOrder(r.body.id);
    return o.transitionReplays >= 1 ? o : undefined;
  }, 10_000);
  assert.equal(after.state, "reserved");
  assert.equal(after.history.length, 1, "exactly one transition");
  assert.equal(after.history[0]!.attempt, 1);
  const s = await drained();
  assert.equal(s.deadLettered, 0);
  // The worker logs `processed` on stdout after it acks, so the order state and
  // the drained queue can both be observed before the log line is read. A
  // one-shot find here raced on CI's slower runners (docs/LEDGER.md row 5).
  const processed = await waitFor("the restarted worker to log the replay", async () =>
    worker.events.find((e) => e.event === "processed" && e.outcome === "replay"), 10_000);
  assert.ok(processed, "the restarted worker processed the redelivery");
  assert.equal(processed.attempt, 2);
});

test("SIGKILL mid-stream, then restart: every order gets exactly one transition", async (t) => {
  await drained();
  const ids: string[] = [];
  const batch = async (n: number) => {
    for (let i = 0; i < n; i += 10) {
      const rs = await Promise.all(Array.from({ length: Math.min(10, n - i) }, (_, j) =>
        create([{ sku: (i + j) % 7 === 0 ? "RARE-ITEM" : "GIZMO", quantity: 1 + ((i + j) % 30) }], "kill")));
      for (const r of rs) {
        assert.equal(r.status, 201);
        ids.push(r.body.id);
      }
    }
  };
  // Queue a backlog with no worker running, then start one and kill it on its
  // first processed message, from inside the stdout handler: the rest of its
  // leased batch is in flight when the process dies.
  await worker.stop("SIGTERM");
  await batch(40);
  const victim = await startService("worker", workerEnv);
  let killed = false;
  victim.onEvent((e) => {
    if (e.event === "processed" && !killed) {
      killed = true;
      victim.child.kill("SIGKILL");
    }
  });
  assert.equal(await victim.exited, 128, "worker killed by signal");
  const atKill = await stats();
  t.diagnostic(`at SIGKILL: ${JSON.stringify(atKill)}`);
  assert.ok(atKill.inflight > 0, `the kill should strand leased messages; stats ${JSON.stringify(atKill)}`);
  await batch(20);
  await sleep(50);
  worker = await startService("worker", workerEnv);

  for (const id of ids) {
    const o = await waitFor(`order ${id} to settle`, async () => {
      const x = await getOrder(id);
      return x.state === "pending" ? undefined : x;
    }, 15_000);
    assert.equal(o.history.length, 1, `${id}: ${JSON.stringify(o.history)}`);
    assert.ok(o.state === "reserved" || (o.state === "cancelled" && o.cancelReason === "out_of_stock"), `${id}: ${o.state}`);
  }
  const s = await drained();
  assert.equal(s.deadLettered, 0);
});

test("one order is one trace across the three processes", async () => {
  const id = firstTraceOrder[0];
  assert.ok(id);
  const trace = await waitFor("spans from all three services for the first order", () => {
    const root = collector.spans.find((s) => s.service === "orders-api" && s.name === "POST /orders" && s.attrs["orders.id"] === id);
    if (!root) return undefined;
    const inTrace = collector.spans.filter((s) => s.traceId === root.traceId);
    const services = new Set(inTrace.map((s) => s.service));
    return services.size === 3 && inTrace.some((s) => s.name === "POST /internal/orders/:id/transitions" && s.service === "orders-api") ? inTrace : undefined;
  }, 10_000);
  const consume = trace.find((s) => s.service === "orders-worker" && s.name === "process order.created");
  assert.ok(consume);
  const parent = trace.find((s) => s.spanId === consume.parentSpanId);
  assert.equal(parent?.service, "orders-queue", "the consumer's parent is the queue's publish span");
  assert.equal(consume.attrs["orders.outcome"], "reserved");
});
