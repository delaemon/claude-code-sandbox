/**
 * Telemetry contract: one order is one trace across api -> queue -> worker ->
 * api, with the span kinds, service names and orders.* attributes the
 * factory's analyst relies on.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { pollOnce } from "../../services/worker/src/worker.ts";
import { call, startStack, type Stack } from "../support/stack.shell.ts";

let stack: Stack;
before(async () => { stack = await startStack(); });
after(async () => { await stack.close(); });

const SERVER = 1, CLIENT = 2, CONSUMER = 4;

test("one order is one trace, and the parent links run api -> queue -> worker -> api", async () => {
  const created = await call(`${stack.apiUrl}/orders`, {
    method: "POST", headers: { "idempotency-key": "trace-1" },
    body: { customerId: "tracer", currency: "USD", lines: [{ sku: "GIZMO", quantity: 1 }] },
  });
  assert.equal(created.status, 201);
  assert.equal(await pollOnce(stack.worker.deps), 1);
  const order = (await call(`${stack.apiUrl}/orders/${created.body.id}`)).body;
  assert.equal(order.state, "reserved");

  const spans: ReadableSpan[] = [stack.api, stack.queue, stack.worker].flatMap((s) => s.exporter.getFinishedSpans());
  const service = (s: ReadableSpan) => s.resource.attributes["service.name"];
  const find = (svc: string, name: string, kind: number) => {
    const s = spans.find((x) => service(x) === svc && x.name === name && x.kind === kind);
    assert.ok(s, `no ${svc} span "${name}" (kind ${kind}); have: ${spans.map((x) => `${service(x)}:${x.name}:${x.kind}`).join(", ")}`);
    return s;
  };
  const create = find("orders-api", "POST /orders", SERVER);
  const publishClient = find("orders-api", "publish order.created", CLIENT);
  const publishServer = find("orders-queue", "POST /topics/:topic/messages", SERVER);
  const consume = find("orders-worker", "process order.created", CONSUMER);
  const txClient = find("orders-worker", "POST /internal/orders/:id/transitions", CLIENT);
  const txServer = find("orders-api", "POST /internal/orders/:id/transitions", SERVER);

  const traceId = create.spanContext().traceId;
  for (const s of [publishClient, publishServer, consume, txClient, txServer]) {
    assert.equal(s.spanContext().traceId, traceId, `${service(s)} ${s.name} is in a different trace`);
  }
  const parentOf = (s: ReadableSpan) => s.parentSpanContext?.spanId;
  assert.equal(parentOf(create), undefined, "the API's server span is the root");
  assert.equal(parentOf(publishClient), create.spanContext().spanId);
  assert.equal(parentOf(publishServer), publishClient.spanContext().spanId);
  assert.equal(parentOf(consume), publishServer.spanContext().spanId, "the consumer continues the publish, through the message headers");
  assert.equal(parentOf(txClient), consume.spanContext().spanId);
  assert.equal(parentOf(txServer), txClient.spanContext().spanId);

  assert.equal(create.attributes["orders.id"], created.body.id);
  assert.equal(create.attributes["http.response.status_code"], 201);
  assert.equal(create.attributes["http.route"], "/orders");
  assert.equal(consume.attributes["messaging.destination.name"], "order.created");
  assert.equal(consume.attributes["orders.outcome"], "reserved");
  assert.equal(txServer.attributes["orders.transition_outcome"], "applied");
});

test("idle polling and health checks produce no spans", async () => {
  for (const s of [stack.api, stack.queue, stack.worker]) s.exporter.reset();
  assert.equal(await pollOnce(stack.worker.deps), 0);
  await call(`${stack.apiUrl}/healthz`);
  await call(`${stack.queueUrl}/healthz`);
  const n = [stack.api, stack.queue, stack.worker].reduce((a, s) => a + s.exporter.getFinishedSpans().length, 0);
  assert.equal(n, 0);
});
