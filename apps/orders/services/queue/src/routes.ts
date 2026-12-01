/** The broker over HTTP. Every route here has a contract in contracts/queue.*.json. */
import { type Route, json, problem } from "../../../packages/platform/src/http.ts";
import type { Telemetry } from "../../../packages/platform/src/telemetry.ts";
import type { Broker } from "./broker.ts";

export const SERVICE_NAME = "orders-queue";

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const TOPIC_RE = /^[a-z][a-z0-9._-]{0,63}$/;

export function queueRoutes(broker: Broker, telemetry: Telemetry): Route[] {
  return [
    { method: "GET", pattern: "/healthz", untraced: "always", handle: () => json(200, { status: "ok", service: SERVICE_NAME }) },
    {
      method: "POST",
      pattern: "/topics/:topic/messages",
      handle: (req) => {
        if (!TOPIC_RE.test(req.params.topic ?? "")) return problem(400, "invalid_topic");
        const body = req.body;
        if (!isObject(body) || !("payload" in body)) return problem(400, "invalid_request", "body must be {\"payload\": …}");
        // The message carries the trace context of THIS publish, so the
        // consumer's span joins the producer's trace.
        const headers = telemetry.inject(req.ctx);
        const m = broker.publish(req.params.topic as string, body.payload, headers);
        return json(201, { id: m.id });
      },
    },
    {
      method: "POST",
      pattern: "/topics/:topic/leases",
      untraced: "without-parent",
      handle: (req) => {
        const body = isObject(req.body) ? req.body : {};
        const max = body.max ?? 1;
        const visibilityMs = body.visibilityMs ?? broker.defaultVisibilityMs;
        if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 100) return problem(400, "invalid_request", "max must be 1-100");
        if (typeof visibilityMs !== "number" || !Number.isInteger(visibilityMs) || visibilityMs < 1 || visibilityMs > 3_600_000) {
          return problem(400, "invalid_request", "visibilityMs must be 1-3600000");
        }
        return json(200, { messages: broker.lease(req.params.topic as string, { max, visibilityMs }) });
      },
    },
    {
      method: "POST",
      pattern: "/leases/:leaseId/ack",
      handle: (req) => {
        const r = broker.ack(req.params.leaseId as string);
        return r === "acked" ? json(200, { status: r }) : problem(404, r, "lease expired, superseded or never existed");
      },
    },
    {
      method: "POST",
      pattern: "/leases/:leaseId/nack",
      handle: (req) => {
        const body = isObject(req.body) ? req.body : {};
        const delayMs = body.delayMs;
        if (delayMs !== undefined && (typeof delayMs !== "number" || !Number.isInteger(delayMs) || delayMs < 0)) {
          return problem(400, "invalid_request", "delayMs must be a non-negative integer");
        }
        const r = broker.nack(req.params.leaseId as string, { delayMs, reject: body.reject === true });
        return r === "unknown_lease" ? problem(404, r, "lease expired, superseded or never existed") : json(200, { status: r });
      },
    },
    {
      method: "GET",
      pattern: "/topics/:topic/dead-letters",
      handle: (req) => json(200, {
        messages: broker.deadLetters(req.params.topic as string).map((m) => ({
          id: m.id, topic: m.topic, payload: m.payload, attempts: m.attempts, reason: m.deadLetterReason,
        })),
      }),
    },
    { method: "GET", pattern: "/topics/:topic/stats", handle: (req) => json(200, broker.stats(req.params.topic as string)) },
  ];
}
