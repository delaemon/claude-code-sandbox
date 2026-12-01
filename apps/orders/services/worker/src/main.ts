/**
 * Worker entry point: the polling loop, real timers, and fault injection.
 *
 * Env: QUEUE_URL, API_URL, PORT (health endpoint), WORKER_POLL_MS,
 * WORKER_VISIBILITY_MS, WORKER_STOCK_JSON (sku -> units), and
 * WORKER_CRASH_BEFORE_ACK=N: exit abruptly (code 70) after the Nth successful
 * transition and before its ack — the window in which only the API's
 * compare-and-set stands between a redelivery and a double transition.
 */
import { serve } from "../../../packages/platform/src/http.ts";
import { telemetryFromEnv } from "../../../packages/platform/src/telemetry.ts";
import { envInt, log, runService, sleep } from "../../../packages/platform/src/process.shell.ts";
import { QueueClient } from "../../queue/src/client.ts";
import { DEFAULT_STOCK, Inventory } from "./inventory.ts";
import { SERVICE_NAME, httpApi, pollOnce, workerRoutes, type Outcome } from "./worker.ts";

const env = process.env;
const telemetry = telemetryFromEnv(SERVICE_NAME, env);
const pollMs = envInt(env, "WORKER_POLL_MS", 50);
const crashAfter = envInt(env, "WORKER_CRASH_BEFORE_ACK", 0);
const counts: Partial<Record<Outcome, number>> = {};
let transitions = 0;

const server = serve(workerRoutes(counts), telemetry);
const handle = await runService({ service: SERVICE_NAME, server, port: envInt(env, "PORT", 7302), telemetry });

const deps = {
  queue: new QueueClient(env.QUEUE_URL ?? "http://127.0.0.1:7301", telemetry),
  api: httpApi(env.API_URL ?? "http://127.0.0.1:7300", telemetry),
  inventory: new Inventory(env.WORKER_STOCK_JSON ? JSON.parse(env.WORKER_STOCK_JSON) : DEFAULT_STOCK),
  telemetry,
  visibilityMs: envInt(env, "WORKER_VISIBILITY_MS", 5_000),
  log: (event: string, fields: Record<string, unknown>) => {
    const outcome = fields.outcome as Outcome;
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    log(SERVICE_NAME, event, fields);
  },
  beforeAck: async () => {
    transitions += 1;
    if (crashAfter > 0 && transitions === crashAfter) {
      log(SERVICE_NAME, "crash_injected", { transitions });
      await telemetry.flush();
      process.exit(70);
    }
  },
};

let running = true;
let idle: Promise<void> = Promise.resolve();
handle.onShutdown(async () => {
  running = false;
  await idle;
});

idle = (async () => {
  while (running) {
    let n = 0;
    try {
      n = await pollOnce(deps);
    } catch (err) {
      log(SERVICE_NAME, "poll_failed", { error: String(err) });
    }
    if (n === 0 && running) await sleep(pollMs);
  }
})();
