/**
 * The three services in ONE process, each on an ephemeral port, each with its
 * own in-memory span exporter. For contract and trace tests: real HTTP, real
 * serialization, no child processes.
 */
import { randomUUID } from "node:crypto";
import type http from "node:http";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { DEFAULT_POLICY } from "../../packages/core/src/index.ts";
import { close, listen, serve } from "../../packages/platform/src/http.ts";
import { createTelemetry, type Telemetry } from "../../packages/platform/src/telemetry.ts";
import { DEFAULT_CATALOG } from "../../services/api/src/catalog.ts";
import { ORDER_CREATED, apiRoutes, orderCreatedPayload, type OrderEvents } from "../../services/api/src/routes.ts";
import { InMemoryOrderStore } from "../../services/api/src/store.ts";
import { Broker } from "../../services/queue/src/broker.ts";
import { QueueClient } from "../../services/queue/src/client.ts";
import { queueRoutes } from "../../services/queue/src/routes.ts";
import { Inventory, DEFAULT_STOCK } from "../../services/worker/src/inventory.ts";
import { httpApi, type WorkerDeps } from "../../services/worker/src/worker.ts";
import { wallClock } from "./time.shell.ts";

export interface Traced {
  telemetry: Telemetry;
  exporter: InMemorySpanExporter;
}

function traced(serviceName: string): Traced {
  const exporter = new InMemorySpanExporter();
  return { exporter, telemetry: createTelemetry({ serviceName, exporter }) };
}

export interface Stack {
  queueUrl: string;
  apiUrl: string;
  broker: Broker;
  queue: Traced;
  api: Traced;
  worker: Traced & { deps: WorkerDeps };
  close(): Promise<void>;
}

/**
 * @param wrapEvents lets a test interpose on the API's publish (to hold it
 * open or make it fail) while still using the real queue underneath.
 */
export async function startStack(opts: { maxAttempts?: number; wrapEvents?: (real: OrderEvents) => OrderEvents } = {}): Promise<Stack> {
  const servers: http.Server[] = [];
  const q = traced("orders-queue");
  const broker = new Broker({ clock: wallClock, newId: randomUUID, maxAttempts: opts.maxAttempts ?? 3, defaultVisibilityMs: 5_000 });
  const qs = serve(queueRoutes(broker, q.telemetry), q.telemetry);
  servers.push(qs);
  const queueUrl = `http://127.0.0.1:${await listen(qs, 0)}`;

  const a = traced("orders-api");
  const apiQueue = new QueueClient(queueUrl, a.telemetry);
  const real: OrderEvents = { orderCreated: async (ctx, o) => { await apiQueue.publish(ctx, ORDER_CREATED, orderCreatedPayload(o)); } };
  const as = serve(apiRoutes({
    store: new InMemoryOrderStore(),
    events: opts.wrapEvents ? opts.wrapEvents(real) : real,
    clock: wallClock,
    newId: () => `ord_${randomUUID().replaceAll("-", "")}`,
    catalog: DEFAULT_CATALOG,
    policy: DEFAULT_POLICY,
    telemetry: a.telemetry,
  }), a.telemetry);
  servers.push(as);
  const apiUrl = `http://127.0.0.1:${await listen(as, 0)}`;

  const w = traced("orders-worker");
  const deps: WorkerDeps = {
    queue: new QueueClient(queueUrl, w.telemetry),
    api: httpApi(apiUrl, w.telemetry),
    inventory: new Inventory(DEFAULT_STOCK),
    telemetry: w.telemetry,
    visibilityMs: 5_000,
  };

  return {
    queueUrl, apiUrl, broker, queue: q, api: a, worker: { ...w, deps },
    async close() {
      for (const s of servers) await close(s);
    },
  };
}

export interface Exchange {
  status: number;
  body: any;
  headers: Record<string, string>;
}

/** Plain fetch, no tracing: the test is the client. */
export async function call(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; rawBody?: string } = {}): Promise<Exchange> {
  const res = await fetch(url, {
    method: init.method ?? (init.body === undefined && init.rawBody === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  const text = await res.text();
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k] = v; });
  return { status: res.status, body: text ? JSON.parse(text) : undefined, headers };
}
