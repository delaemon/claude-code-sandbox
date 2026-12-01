/**
 * Load smoke: N orders at concurrency C against the three real processes.
 * Passes when there are zero 5xx, every order settles, and p95 latency of
 * POST /orders is under the bound. Prints one JSON line either way.
 *
 * Env: LOAD_N (200), LOAD_CONCURRENCY (20), LOAD_P95_MS (250),
 *      LOAD_SETTLE_MS (30000).
 * Exit: 0 pass · 1 fail · 2 could not look (harness error) · 3 did not run
 * (cannot bind a port here).
 */
import { canBindLoopback } from "../support/ports.ts";
import { CannotBindError, startAll, type Proc } from "../support/procs.shell.ts";
import { call } from "../support/stack.shell.ts";
import { now, waitFor } from "../support/time.shell.ts";

const int = (name: string, d: number) => {
  const v = Number(process.env[name] ?? d);
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`${name} must be a positive number`);
    process.exit(2);
  }
  return v;
};
const N = int("LOAD_N", 200);
const C = int("LOAD_CONCURRENCY", 20);
const P95_MS = int("LOAD_P95_MS", 250);
const SETTLE_MS = int("LOAD_SETTLE_MS", 30_000);

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] as number;
}

const probe = await canBindLoopback();
if (!probe.ok) {
  console.log(JSON.stringify({ layer: "load", ran: false, reason: `cannot bind a loopback port: ${probe.reason}` }));
  process.exit(3);
}

let procs: Proc[] = [];
let exitCode = 2;
try {
  const { queue, api, worker } = await startAll({ OTEL_BSP_SCHEDULE_DELAY: "1000" });
  procs = [worker, api, queue];

  const latencies: number[] = [];
  const statuses = new Map<number, number>();
  const ids: string[] = [];
  let transportErrors = 0;
  let next = 0;
  const skus = ["WIDGET", "GADGET", "GIZMO", "DOOHICKEY", "RARE-ITEM"];

  const t0 = now();
  await Promise.all(Array.from({ length: C }, async () => {
    while (next < N) {
      const i = next++;
      const start = now();
      try {
        const r = await call(`${api.url}/orders`, {
          method: "POST",
          headers: { "idempotency-key": `load-${i}` },
          body: { customerId: `load-${i % 17}`, currency: "USD", lines: [{ sku: skus[i % skus.length] as string, quantity: 1 + (i % 120) }] },
        });
        latencies.push(now() - start);
        statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
        if (r.status === 201) ids.push(r.body.id);
      } catch {
        transportErrors++;
      }
    }
  }));
  const elapsedMs = now() - t0;

  // Every order must reach a post-worker state, not just be accepted.
  let unsettled = ids.length;
  try {
    await waitFor("all orders to settle", async () => {
      const s = (await call(`${queue.url}/topics/order.created/stats`)).body;
      return s.ready + s.delayed + s.inflight === 0 ? true : undefined;
    }, SETTLE_MS, 50);
    const states = await Promise.all(ids.map(async (id) => (await call(`${api.url}/orders/${id}`)).body.state as string));
    unsettled = states.filter((s) => s === "pending").length;
  } catch {
    /* unsettled stays as counted */
  }

  latencies.sort((a, b) => a - b);
  const count5xx = [...statuses].filter(([s]) => s >= 500).reduce((a, [, n]) => a + n, 0);
  const p95 = percentile(latencies, 95);
  const pass = count5xx === 0 && transportErrors === 0 && unsettled === 0 && (statuses.get(201) ?? 0) === N && p95 < P95_MS;
  const r = (x: number) => Math.round(x * 10) / 10;
  console.log(JSON.stringify({
    layer: "load", ran: true, pass, n: N, concurrency: C,
    status: Object.fromEntries([...statuses].sort()), errors5xx: count5xx, transportErrors, unsettled,
    p50_ms: r(percentile(latencies, 50)), p95_ms: r(p95), p99_ms: r(percentile(latencies, 99)), max_ms: r(latencies.at(-1) ?? NaN),
    p95_bound_ms: P95_MS, rps: r((N / elapsedMs) * 1000), worker_outcomes: (await call(`${worker.url}/healthz`)).body.outcomes,
  }));
  exitCode = pass ? 0 : 1;
} catch (err) {
  if (err instanceof CannotBindError) {
    console.log(JSON.stringify({ layer: "load", ran: false, reason: err.message }));
    exitCode = 3;
  } else {
    console.error(`load: harness error: ${err instanceof Error ? err.stack : String(err)}`);
    exitCode = 2;
  }
} finally {
  for (const p of procs) await p.stop("SIGTERM");
}
process.exit(exitCode);
