/** Queue entry point: the only place the broker meets a real clock. */
import { randomUUID } from "node:crypto";
import { serve } from "../../../packages/platform/src/http.ts";
import { telemetryFromEnv } from "../../../packages/platform/src/telemetry.ts";
import { envInt, runService } from "../../../packages/platform/src/process.shell.ts";
import { Broker } from "./broker.ts";
import { SERVICE_NAME, queueRoutes } from "./routes.ts";

const env = process.env;
const telemetry = telemetryFromEnv(SERVICE_NAME, env);
const broker = new Broker({
  clock: Date.now,
  newId: randomUUID,
  maxAttempts: envInt(env, "QUEUE_MAX_ATTEMPTS", 5),
  defaultVisibilityMs: envInt(env, "QUEUE_VISIBILITY_MS", 30_000),
  backoff: { baseMs: envInt(env, "QUEUE_BACKOFF_BASE_MS", 100), factor: 2, maxMs: envInt(env, "QUEUE_BACKOFF_MAX_MS", 10_000), jitter: "none" },
});
await runService({ service: SERVICE_NAME, server: serve(queueRoutes(broker, telemetry), telemetry), port: envInt(env, "PORT", 7301), telemetry });
