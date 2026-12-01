import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { startCollector } from "../../src/telemetry/collector.ts";
import { flattenDirs, type FlatSpan } from "../../src/telemetry/flatten.ts";
import { initTracer, shutdownTracer, withSpan } from "../../src/telemetry/tracer.ts";
import { tempDir } from "./helpers.ts";

async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

test("withSpan -> collector -> flatten: nesting, attributes, error status, service", async () => {
  const raw = tempDir();
  const flat = tempDir();
  const c = await startCollector({ rawDir: raw });
  try {
    initTracer({ serviceName: "factory-test", endpoint: c.url, simple: true, resource: { "factory.engine": "fake" } });
    const value = await withSpan("factory.run", { "factory.run_id": "r1" }, async () => {
      return withSpan("factory.node", { "factory.node": "plan", "factory.attempt": 2, "factory.ok": false }, () => 7);
    });
    assert.equal(value, 7, "withSpan returns its function's value");
    await assert.rejects(
      withSpan("factory.gate", { "factory.gate.name": "test" }, () => {
        throw new Error("boom");
      }),
      /boom/,
      "withSpan rethrows",
    );
    await shutdownTracer();
  } finally {
    await c.close();
  }
  flattenDirs(raw, flat);
  const spans = readFileSync(join(flat, "spans.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as FlatSpan);
  const get = (n: string) => spans.find((s) => s.name === n)!;
  assert.equal(spans.length, 3);
  const run = get("factory.run");
  const node = get("factory.node");
  const gate = get("factory.gate");
  assert.equal(node.parent_span_id, run.span_id, "the inner span is a child of the outer");
  assert.equal(node.trace_id, run.trace_id);
  assert.equal(run.parent_span_id, null);
  assert.notEqual(gate.trace_id, run.trace_id, "a span started outside any span is a new trace");
  assert.equal(node.attrs["factory.attempt"], 2);
  assert.equal(node.attrs["factory.ok"], false);
  assert.equal(node.attrs["factory.engine"], "fake", "resource factory.* attrs reach the span");
  assert.equal(gate.status, "error");
  assert.equal(run.status, "unset");
  assert.equal(run.service, "factory-test");
  assert.ok(run.duration_ms >= 0 && run.end_ms >= node.end_ms);
});

test("no collector listening: spans are dropped, the caller is unaffected and shutdown returns", async () => {
  const port = await closedPort();
  initTracer({ serviceName: "nobody-home", endpoint: `http://127.0.0.1:${port}`, simple: true, exportTimeoutMs: 500 });
  const v = await withSpan("factory.node", {}, async () => "fine");
  assert.equal(v, "fine");
  const t0 = performance.now();
  await shutdownTracer();
  assert.ok(performance.now() - t0 < 5000, "shutdown does not hang without a collector");
  await shutdownTracer(); // idempotent
});

test("SFF_TELEMETRY=off: withSpan still runs its function", async () => {
  process.env.SFF_TELEMETRY = "off";
  try {
    initTracer({ serviceName: "off" });
    assert.equal(await withSpan("x", {}, () => 3), 3);
    await shutdownTracer();
  } finally {
    delete process.env.SFF_TELEMETRY;
  }
});
