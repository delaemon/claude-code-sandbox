/**
 * One delivery, start to finish. No timers: main.ts owns the polling loop.
 *
 *   lease -> decode -> reserve stock -> POST transition (from: pending)
 *         -> 200 applied | 200 replay   : ack
 *         -> 409 state_conflict         : release stock, ack (someone got there first)
 *         -> 404 / undecodable / 4xx    : reject (dead-letter now; retrying cannot help)
 *         -> 5xx / network error        : nack (retry with backoff, DLQ after N)
 *
 * State changes go through the API's internal endpoint, never a shared store:
 * the API stays the only writer of orders, and its compare-and-set with the
 * message id as eventId is what turns at-least-once delivery into exactly one
 * transition.
 */
import { SpanKind, SpanStatusCode, untraced, type Context, type Telemetry } from "../../../packages/platform/src/telemetry.ts";
import { TransportError, json, requestJson, type Route } from "../../../packages/platform/src/http.ts";
import type { Delivery } from "../../queue/src/broker.ts";
import type { Inventory } from "./inventory.ts";
import { decodeOrderCreated } from "./messages.ts";

export const SERVICE_NAME = "orders-worker";
export const TOPIC = "order.created";

/** The slice of QueueClient the worker uses. */
export interface QueuePort {
  lease(ctx: Context, topic: string, opts: { max?: number; visibilityMs?: number }): Promise<Delivery[]>;
  ack(ctx: Context, leaseId: string): Promise<string>;
  nack(ctx: Context, leaseId: string, opts?: { delayMs?: number; reject?: boolean }): Promise<string>;
}

export interface TransitionRequest {
  from: "pending";
  to: "reserved" | "cancelled";
  reason: "out_of_stock" | null;
  eventId: string;
  attempt: number;
}

/** The slice of the API the worker uses. Returns the HTTP status; throws TransportError on network failure. */
export interface ApiPort {
  transition(ctx: Context, orderId: string, body: TransitionRequest): Promise<{ status: number; body: unknown }>;
}

export function httpApi(baseUrl: string, telemetry: Telemetry): ApiPort {
  const base = baseUrl.replace(/\/+$/, "");
  return {
    async transition(ctx, orderId, body) {
      const r = await requestJson(telemetry, ctx, `${base}/internal/orders/${encodeURIComponent(orderId)}/transitions`, {
        body, spanName: "POST /internal/orders/:id/transitions",
      });
      return { status: r.status, body: r.body };
    },
  };
}

export type Outcome =
  | "reserved" | "cancelled_out_of_stock" | "replay" | "conflict"
  | "rejected" | "retry";

export interface WorkerDeps {
  queue: QueuePort;
  api: ApiPort;
  inventory: Inventory;
  telemetry: Telemetry;
  visibilityMs: number;
  batch?: number;
  log?: (event: string, fields: Record<string, unknown>) => void;
  /**
   * Fault injection: called after the transition succeeded and before the ack.
   * main.ts uses it to crash in exactly the window that makes redelivery
   * dangerous (WORKER_CRASH_BEFORE_ACK).
   */
  beforeAck?: (delivery: Delivery) => void | Promise<void>;
}

export async function processDelivery(d: Delivery, deps: WorkerDeps): Promise<Outcome> {
  const parent = deps.telemetry.extract(d.headers);
  const { span, ctx } = deps.telemetry.startSpan(`process ${d.topic}`, parent, SpanKind.CONSUMER, {
    "messaging.system": "orders-queue",
    "messaging.operation.type": "process",
    "messaging.destination.name": d.topic,
    "messaging.message.id": d.id,
    "orders.attempt": d.attempt,
  });
  const log = deps.log ?? (() => {});
  let outcome: Outcome;
  try {
    outcome = await handle(d, deps, ctx);
  } catch (err) {
    // Anything unexpected: give the message back rather than lose it.
    span.setStatus({ code: SpanStatusCode.ERROR, message: String(err) });
    await deps.queue.nack(ctx, d.leaseId).catch(() => undefined);
    outcome = "retry";
  }
  span.setAttribute("orders.outcome", outcome);
  span.end();
  log("processed", { messageId: d.id, attempt: d.attempt, outcome });
  return outcome;
}

async function handle(d: Delivery, deps: WorkerDeps, ctx: Context): Promise<Outcome> {
  const msg = decodeOrderCreated(d.payload);
  if (!msg) {
    await deps.queue.nack(ctx, d.leaseId, { reject: true });
    return "rejected";
  }
  const reserved = deps.inventory.reserve(msg.orderId, msg.lines) === "reserved";
  const body: TransitionRequest = reserved
    ? { from: "pending", to: "reserved", reason: null, eventId: d.id, attempt: d.attempt }
    : { from: "pending", to: "cancelled", reason: "out_of_stock", eventId: d.id, attempt: d.attempt };

  let status: number;
  let resBody: unknown;
  try {
    ({ status, body: resBody } = await deps.api.transition(ctx, msg.orderId, body));
  } catch (err) {
    if (!(err instanceof TransportError)) throw err;
    status = 0;
  }

  if (status === 200) {
    const applied = (resBody as { applied?: unknown } | undefined)?.applied === true;
    await deps.beforeAck?.(d);
    await deps.queue.ack(ctx, d.leaseId);
    if (!applied) return "replay";
    return reserved ? "reserved" : "cancelled_out_of_stock";
  }
  if (status === 409) {
    if (reserved) deps.inventory.release(msg.orderId);
    await deps.queue.ack(ctx, d.leaseId);
    return "conflict";
  }
  if (status >= 400 && status < 500) {
    if (reserved) deps.inventory.release(msg.orderId);
    await deps.queue.nack(ctx, d.leaseId, { reject: true });
    return "rejected";
  }
  // 5xx or no answer: the transition may or may not have happened. Keep the
  // reservation (reserve is idempotent per order) and retry later.
  await deps.queue.nack(ctx, d.leaseId);
  return "retry";
}

/** Lease a batch and process it. Returns how many deliveries were handled. */
export async function pollOnce(deps: WorkerDeps): Promise<number> {
  const deliveries = await deps.queue.lease(untraced(), TOPIC, { max: deps.batch ?? 10, visibilityMs: deps.visibilityMs });
  for (const d of deliveries) await processDelivery(d, deps);
  return deliveries.length;
}

/** The worker's own HTTP surface: health and outcome counts. Contract: contracts/worker.healthz.json. */
export function workerRoutes(counts: Partial<Record<Outcome, number>>): Route[] {
  return [
    { method: "GET", pattern: "/healthz", untraced: "always", handle: () => json(200, { status: "ok", service: SERVICE_NAME, outcomes: counts }) },
  ];
}
