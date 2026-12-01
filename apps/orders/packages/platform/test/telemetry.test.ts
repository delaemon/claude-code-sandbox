import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { ROOT_CONTEXT, SpanKind, createTelemetry, traceIdOf, untraced } from "../src/telemetry.ts";

/** A port with nothing listening on it. */
async function deadPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

test("with no collector listening, spans, flush and shutdown neither throw nor reject", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const t = createTelemetry({ serviceName: "probe", endpoint: `http://127.0.0.1:${await deadPort()}`, scheduledDelayMillis: 10 });
    for (let i = 0; i < 20; i++) t.startSpan(`s${i}`, ROOT_CONTEXT, SpanKind.INTERNAL).span.end();
    await t.flush();
    await t.shutdown();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("inject then extract keeps the trace id: W3C traceparent round trip", () => {
  const t = createTelemetry({ serviceName: "probe", exporter: new InMemorySpanExporter() });
  const { ctx } = t.startSpan("parent", ROOT_CONTEXT, SpanKind.SERVER);
  const headers = t.inject(ctx);
  assert.match(headers.traceparent ?? "", /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const back = t.extract(headers);
  assert.equal(traceIdOf(back), traceIdOf(ctx));
});

test("a child span records its parent", () => {
  const exporter = new InMemorySpanExporter();
  const t = createTelemetry({ serviceName: "probe", exporter });
  const parent = t.startSpan("parent", ROOT_CONTEXT, SpanKind.SERVER);
  const child = t.startSpan("child", t.extract(t.inject(parent.ctx)), SpanKind.CONSUMER);
  child.span.end();
  parent.span.end();
  const [c, p] = exporter.getFinishedSpans();
  assert.equal(c?.spanContext().traceId, p?.spanContext().traceId);
  assert.equal(c?.parentSpanContext?.spanId, p?.spanContext().spanId);
  assert.equal(p?.resource.attributes["service.name"], "probe");
});

test("untraced contexts record nothing and send no traceparent", () => {
  const exporter = new InMemorySpanExporter();
  const t = createTelemetry({ serviceName: "probe", exporter });
  const { span, ctx } = t.startSpan("quiet", untraced(), SpanKind.CLIENT);
  span.end();
  assert.equal(exporter.getFinishedSpans().length, 0);
  assert.deepEqual(t.inject(ctx), {});
});
