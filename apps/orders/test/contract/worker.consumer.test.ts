/**
 * Consumer side: the worker against the SAME contract files the API and queue
 * are held to.
 *
 * - The worker decodes every example payload in message.order-created.json.
 * - The worker's transition requests conform to api.transition.json's request
 *   schema; a stub API built from that contract checks every request.
 * - For every response status api.transition.json declares, replayed from the
 *   contract's own examples, the worker settles the message deliberately
 *   (ack or dead-letter), never by accident.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { close, listen } from "../../packages/platform/src/http.ts";
import { createTelemetry } from "../../packages/platform/src/telemetry.ts";
import { Broker } from "../../services/queue/src/broker.ts";
import { QueueClient } from "../../services/queue/src/client.ts";
import { queueRoutes } from "../../services/queue/src/routes.ts";
import { serve } from "../../packages/platform/src/http.ts";
import { Inventory } from "../../services/worker/src/inventory.ts";
import { decodeOrderCreated } from "../../services/worker/src/messages.ts";
import { TOPIC, httpApi, pollOnce, type Outcome, type WorkerDeps } from "../../services/worker/src/worker.ts";
import { httpContract, messageContract, requestProblems } from "../support/contracts.ts";
import { wallClock } from "../support/time.shell.ts";

const transition = httpContract("api.transition");
const message = messageContract("message.order-created");

/** A stub API that only knows what api.transition.json says. */
let reply: { status: number; body: unknown } = { status: 500, body: {} };
const violations: string[] = [];
const received: unknown[] = [];
const stub = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const m = /^\/internal\/orders\/([^/]+)\/transitions$/.exec(req.url ?? "");
    if (req.method !== transition.method || !m) {
      violations.push(`worker called an endpoint with no contract: ${req.method} ${req.url}`);
      res.writeHead(404).end();
      return;
    }
    const body = raw ? JSON.parse(raw) : null;
    received.push(body);
    violations.push(...requestProblems(transition, { body }));
    res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
  });
});

let broker: Broker;
let queueServer: http.Server;
let deps: WorkerDeps;

before(async () => {
  const telemetry = createTelemetry({ serviceName: "contract", disabled: true });
  broker = new Broker({ clock: wallClock, newId: (() => { let n = 0; return () => `m-${++n}`; })(), maxAttempts: 5 });
  queueServer = serve(queueRoutes(broker, telemetry), telemetry);
  const queueUrl = `http://127.0.0.1:${await listen(queueServer, 0)}`;
  const apiUrl = `http://127.0.0.1:${await listen(stub, 0)}`;
  deps = {
    queue: new QueueClient(queueUrl, telemetry),
    api: httpApi(apiUrl, telemetry),
    inventory: new Inventory({ WIDGET: 1_000_000, GIZMO: 1_000_000, "RARE-ITEM": 0 }),
    telemetry,
    visibilityMs: 60_000,
  };
});
after(async () => {
  await close(queueServer);
  await close(stub);
});

test("the worker decodes every payload example in the message contract", () => {
  const examples = message.examples?.payload ?? [];
  assert.ok(examples.length > 0);
  for (const ex of examples) assert.ok(decodeOrderCreated(ex), `worker cannot read contract example ${JSON.stringify(ex)}`);
});

/** What the worker must do with each declared transition response. */
const EXPECT: Record<string, { outcomes: Outcome[]; settles: "acked" | "dead_lettered" }> = {
  "200": { outcomes: ["reserved", "cancelled_out_of_stock", "replay"], settles: "acked" },
  "409": { outcomes: ["conflict"], settles: "acked" },
  "404": { outcomes: ["rejected"], settles: "dead_lettered" },
  "422": { outcomes: ["rejected"], settles: "dead_lettered" },
  "400": { outcomes: ["rejected"], settles: "dead_lettered" },
};

test("every declared transition response is handled deliberately, and every request conforms", async () => {
  const declared = Object.keys(transition.responses).sort();
  assert.deepEqual(declared, Object.keys(EXPECT).sort(), "api.transition.json changed its statuses: decide what the worker does with each");
  for (const status of declared) {
    const bodies = transition.examples?.responses?.[status] ?? [{ error: "invalid_request", message: "from contract" }];
    for (const body of bodies) {
      for (const payload of message.examples?.payload ?? []) {
        reply = { status: Number(status), body };
        const before = broker.stats(TOPIC);
        broker.publish(TOPIC, payload, {});
        const log: Outcome[] = [];
        deps.log = (_e, f) => log.push(f.outcome as Outcome);
        assert.equal(await pollOnce(deps), 1);
        const after = broker.stats(TOPIC);
        const ctx = `status ${status}, response ${JSON.stringify(body).slice(0, 80)}, payload ${JSON.stringify(payload).slice(0, 80)}`;
        assert.ok(EXPECT[status]!.outcomes.includes(log[0]!), `${ctx}: outcome ${log[0]}`);
        if (EXPECT[status]!.settles === "acked") assert.equal(after.acked, before.acked + 1, `${ctx}: not acked`);
        else assert.equal(after.deadLettered, before.deadLettered + 1, `${ctx}: not dead-lettered`);
        assert.equal(after.inflight + after.ready + after.delayed, 0, `${ctx}: message left in the queue`);
      }
    }
  }
  assert.ok(received.length > 0);
  assert.deepEqual(violations, []);
});

test("an undeclared 5xx is retried (nack), never acked", async () => {
  reply = { status: 503, body: { error: "unavailable" } };
  broker.publish(TOPIC, message.examples!.payload![0], {});
  await pollOnce(deps);
  const s = broker.stats(TOPIC);
  assert.equal(s.delayed + s.ready, 1, "the message must be back in the queue");
  assert.deepEqual(violations, []);
});
