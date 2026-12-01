import { test } from "node:test";
import assert from "node:assert/strict";
import { TransportError } from "../../../packages/platform/src/http.ts";
import { createTelemetry } from "../../../packages/platform/src/telemetry.ts";
import type { Delivery } from "../../queue/src/broker.ts";
import { Inventory } from "../src/inventory.ts";
import { decodeOrderCreated } from "../src/messages.ts";
import { processDelivery, type ApiPort, type TransitionRequest, type WorkerDeps } from "../src/worker.ts";

const payload = (orderId: string, lines = [{ sku: "WIDGET", quantity: 2 }]) =>
  ({ type: "order.created", orderId, customerId: "c", currency: "USD", lines, totalCents: 100 });

const delivery = (p: unknown, attempt = 1): Delivery =>
  ({ leaseId: "L1", id: "M1", topic: "order.created", payload: p, headers: {}, attempt, leaseExpiresAt: 0 });

function setup(respond: (body: TransitionRequest) => { status: number; body?: unknown } | Error) {
  const calls: string[] = [];
  const sent: TransitionRequest[] = [];
  const inventory = new Inventory({ WIDGET: 5, "RARE-ITEM": 0 });
  const api: ApiPort = {
    async transition(_ctx, _id, body) {
      sent.push(body);
      calls.push("transition");
      const r = respond(body);
      if (r instanceof Error) throw r;
      return { status: r.status, body: r.body };
    },
  };
  const deps: WorkerDeps = {
    queue: {
      lease: async () => [],
      ack: async () => { calls.push("ack"); return "acked"; },
      nack: async (_c, _l, opts) => { calls.push(opts?.reject ? "reject" : "nack"); return "requeued"; },
    },
    api,
    inventory,
    telemetry: createTelemetry({ serviceName: "test", disabled: true }),
    visibilityMs: 1000,
    beforeAck: () => { calls.push("beforeAck"); },
  };
  return { deps, calls, sent, inventory };
}

test("in stock: reserves, asks for pending -> reserved with the message id as eventId, then acks", async () => {
  const { deps, calls, sent, inventory } = setup(() => ({ status: 200, body: { applied: true } }));
  assert.equal(await processDelivery(delivery(payload("o1"), 2), deps), "reserved");
  assert.deepEqual(sent, [{ from: "pending", to: "reserved", reason: null, eventId: "M1", attempt: 2 }]);
  assert.deepEqual(calls, ["transition", "beforeAck", "ack"]);
  assert.equal(inventory.available("WIDGET"), 3);
});

test("out of stock: asks for pending -> cancelled(out_of_stock) and acks", async () => {
  const { deps, calls, sent } = setup(() => ({ status: 200, body: { applied: true } }));
  assert.equal(await processDelivery(delivery(payload("o1", [{ sku: "RARE-ITEM", quantity: 1 }])), deps), "cancelled_out_of_stock");
  assert.equal(sent[0]?.to, "cancelled");
  assert.equal(sent[0]?.reason, "out_of_stock");
  assert.deepEqual(calls, ["transition", "beforeAck", "ack"]);
});

test("a replay (already applied) is acked, not retried", async () => {
  const { deps, calls } = setup(() => ({ status: 200, body: { applied: false } }));
  assert.equal(await processDelivery(delivery(payload("o1"), 2), deps), "replay");
  assert.deepEqual(calls, ["transition", "beforeAck", "ack"]);
});

test("409 conflict: stock goes back and the message is acked", async () => {
  const { deps, calls, inventory } = setup(() => ({ status: 409 }));
  assert.equal(await processDelivery(delivery(payload("o1")), deps), "conflict");
  assert.equal(inventory.available("WIDGET"), 5);
  assert.deepEqual(calls, ["transition", "ack"]);
});

test("5xx: nack for a retry, never ack — the message must not be lost", async () => {
  const { deps, calls, inventory } = setup(() => ({ status: 503 }));
  assert.equal(await processDelivery(delivery(payload("o1")), deps), "retry");
  assert.deepEqual(calls, ["transition", "nack"]);
  assert.equal(inventory.available("WIDGET"), 3, "reservation kept for the retry");
});

test("network failure: nack", async () => {
  const { deps, calls } = setup(() => new TransportError("ECONNREFUSED"));
  assert.equal(await processDelivery(delivery(payload("o1")), deps), "retry");
  assert.deepEqual(calls, ["transition", "nack"]);
});

test("404 or an undecodable message: rejected to the dead-letter queue at once", async () => {
  const a = setup(() => ({ status: 404 }));
  assert.equal(await processDelivery(delivery(payload("o1")), a.deps), "rejected");
  assert.deepEqual(a.calls, ["transition", "reject"]);
  assert.equal(a.inventory.available("WIDGET"), 5);
  const b = setup(() => ({ status: 200 }));
  assert.equal(await processDelivery(delivery({ type: "order.created" }), b.deps), "rejected");
  assert.deepEqual(b.calls, ["reject"]);
});

test("an unexpected error is a nack, not a crash", async () => {
  const { deps, calls } = setup(() => new Error("bug"));
  assert.equal(await processDelivery(delivery(payload("o1")), deps), "retry");
  assert.deepEqual(calls, ["transition", "nack"]);
});

test("inventory: all-or-nothing, idempotent per order, release returns stock", () => {
  const inv = new Inventory({ A: 3, B: 1 });
  assert.equal(inv.reserve("o1", [{ sku: "A", quantity: 2 }, { sku: "B", quantity: 2 }]), "out_of_stock");
  assert.equal(inv.available("A"), 3, "nothing held after a failed reservation");
  assert.equal(inv.reserve("o1", [{ sku: "A", quantity: 2 }]), "reserved");
  assert.equal(inv.reserve("o1", [{ sku: "A", quantity: 2 }]), "reserved");
  assert.equal(inv.available("A"), 1, "a repeated reservation holds stock once");
  assert.equal(inv.reserve("o2", [{ sku: "UNKNOWN", quantity: 1 }]), "out_of_stock");
  assert.equal(inv.release("o1"), true);
  assert.equal(inv.release("o1"), false);
  assert.equal(inv.available("A"), 3);
});

test("decodeOrderCreated reads what the worker needs and refuses the rest", () => {
  assert.deepEqual(decodeOrderCreated(payload("o1")), { orderId: "o1", lines: [{ sku: "WIDGET", quantity: 2 }] });
  for (const bad of [null, {}, { ...payload("o1"), type: "x" }, { ...payload("o1"), lines: [] }, { ...payload("o1"), lines: [{ sku: "A", quantity: 0 }] }]) {
    assert.equal(decodeOrderCreated(bad), null, JSON.stringify(bad));
  }
});
