/** API entry point: real clock, real ids, the real queue. */
import { randomUUID } from "node:crypto";
import { DEFAULT_POLICY } from "../../../packages/core/src/index.ts";
import { serve } from "../../../packages/platform/src/http.ts";
import { telemetryFromEnv } from "../../../packages/platform/src/telemetry.ts";
import { envInt, runService } from "../../../packages/platform/src/process.shell.ts";
import { QueueClient } from "../../queue/src/client.ts";
import { DEFAULT_CATALOG } from "./catalog.ts";
import { ORDER_CREATED, SERVICE_NAME, apiRoutes, orderCreatedPayload } from "./routes.ts";
import { InMemoryOrderStore } from "./store.ts";

const env = process.env;
const telemetry = telemetryFromEnv(SERVICE_NAME, env);
const queue = new QueueClient(env.QUEUE_URL ?? "http://127.0.0.1:7301", telemetry);
const routes = apiRoutes({
  store: new InMemoryOrderStore(),
  events: { orderCreated: async (ctx, order) => { await queue.publish(ctx, ORDER_CREATED, orderCreatedPayload(order)); } },
  clock: Date.now,
  newId: () => `ord_${randomUUID().replaceAll("-", "")}`,
  catalog: DEFAULT_CATALOG,
  policy: DEFAULT_POLICY,
  telemetry,
});
await runService({ service: SERVICE_NAME, server: serve(routes, telemetry), port: envInt(env, "PORT", 7300), telemetry });
