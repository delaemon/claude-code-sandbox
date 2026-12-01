/**
 * OpenTelemetry for the orders services.
 *
 * Context is passed EXPLICITLY (a `Context` argument) rather than through an
 * async-local context manager: every hop that must carry the trace is visible
 * in a signature, and a forgotten hop is a type error rather than a silently
 * broken trace.
 *
 * Exporting is best-effort. With no collector listening, spans are dropped and
 * flush()/shutdown() resolve; nothing throws into the request path.
 */
import {
  ROOT_CONTEXT, SpanKind, SpanStatusCode, defaultTextMapGetter, defaultTextMapSetter, trace,
  type Attributes, type Context, type Span, type Tracer,
} from "@opentelemetry/api";
import { W3CTraceContextPropagator, suppressTracing } from "@opentelemetry/core";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor, SimpleSpanProcessor, TracerProvider, type SpanExporter, type SpanProcessor,
} from "@opentelemetry/sdk-trace";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

export type { Context, Span };
export { ROOT_CONTEXT, SpanKind, SpanStatusCode };

export interface Telemetry {
  readonly serviceName: string;
  readonly tracer: Tracer;
  /** Start a span as a child of `parent`; returns the span and a context holding it. */
  startSpan(name: string, parent: Context, kind: SpanKind, attributes?: Attributes): { span: Span; ctx: Context };
  extract(headers: Record<string, string | string[] | undefined>): Context;
  inject(ctx: Context): Record<string, string>;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface TelemetryOptions {
  serviceName: string;
  /** Base OTLP/HTTP endpoint, e.g. http://127.0.0.1:4318. `/v1/traces` is appended. */
  endpoint?: string;
  /** Use this exporter instead of OTLP (tests). Exported synchronously on span end. */
  exporter?: SpanExporter;
  /** Batch delay for the OTLP exporter. */
  scheduledDelayMillis?: number;
  disabled?: boolean;
}

export const DEFAULT_ENDPOINT = "http://127.0.0.1:4318";

const propagator = new W3CTraceContextPropagator();

function swallow(p: Promise<void>): Promise<void> {
  // A collector that is not there is not an error for the service.
  return p.catch(() => undefined);
}

export function createTelemetry(opts: TelemetryOptions): Telemetry {
  const processors: SpanProcessor[] = [];
  if (!opts.disabled) {
    if (opts.exporter) {
      processors.push(new SimpleSpanProcessor({ exporter: opts.exporter }));
    } else {
      const base = (opts.endpoint ?? DEFAULT_ENDPOINT).replace(/\/+$/, "");
      processors.push(
        new BatchSpanProcessor({
          exporter: new OTLPTraceExporter({ url: `${base}/v1/traces`, timeoutMillis: 2_000 }),
          scheduledDelayMillis: opts.scheduledDelayMillis ?? 500,
          exportTimeoutMillis: 2_000,
        }),
      );
    }
  }
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": opts.serviceName }),
    spanProcessors: processors,
  });
  const tracer = provider.getTracer(opts.serviceName);
  return {
    serviceName: opts.serviceName,
    tracer,
    startSpan(name, parent, kind, attributes) {
      const span = tracer.startSpan(name, { kind, attributes }, parent);
      return { span, ctx: trace.setSpan(parent, span) };
    },
    extract(headers) {
      return propagator.extract(ROOT_CONTEXT, headers, defaultTextMapGetter);
    },
    inject(ctx) {
      const carrier: Record<string, string> = {};
      propagator.inject(ctx, carrier, defaultTextMapSetter);
      return carrier;
    },
    flush: () => swallow(provider.forceFlush()),
    shutdown: () => swallow(provider.shutdown()),
  };
}

/** Telemetry from the process environment, the way every main.ts sets it up. */
export function telemetryFromEnv(serviceName: string, env: NodeJS.ProcessEnv): Telemetry {
  return createTelemetry({
    serviceName,
    endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT || DEFAULT_ENDPOINT,
    disabled: env.OTEL_SDK_DISABLED === "true",
    scheduledDelayMillis: env.OTEL_BSP_SCHEDULE_DELAY ? Number(env.OTEL_BSP_SCHEDULE_DELAY) : undefined,
  });
}

export function traceIdOf(ctx: Context): string | undefined {
  return trace.getSpanContext(ctx)?.traceId;
}

/** Add attributes (e.g. `orders.id`) to the span active in `ctx`, if any. */
export function annotate(ctx: Context, attributes: Attributes): void {
  trace.getSpan(ctx)?.setAttributes(attributes);
}

/**
 * A context under which no spans are recorded and no traceparent is sent.
 * For polling: an empty lease every 50ms is not worth a trace.
 */
export function untraced(parent: Context = ROOT_CONTEXT): Context {
  return suppressTracing(parent);
}
