// Test helpers: build OTLP JSON export requests the way real SDKs do (hex ids,
// nanosecond timestamps as strings, typed AnyValues), and temp workspaces.

import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { TelemetryConfig } from "../../src/telemetry/config.ts";

export type AttrVal = string | number | boolean | AttrVal[];

export function anyValue(v: AttrVal): unknown {
  if (Array.isArray(v)) return { arrayValue: { values: v.map(anyValue) } };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
}

export function kv(attrs: Record<string, AttrVal>): unknown[] {
  return Object.entries(attrs).map(([key, v]) => ({ key, value: anyValue(v) }));
}

export const BASE_NS = 1_796_000_000_000_000_000n;

export interface SpanSpec {
  trace: string; // short label, expanded to a 32-hex id
  id: string; // short label, expanded to a 16-hex id
  parent?: string;
  name: string;
  startMs: number; // offset from BASE_NS
  durMs: number;
  status?: 0 | 1 | 2;
  attrs?: Record<string, AttrVal>;
}

/** A stable id per label, so fixtures can refer to spans by name. */
export function hexId(label: string, len: 16 | 32): string {
  return createHash("sha256").update(label).digest("hex").slice(0, len);
}

export function tracesRequest(service: string, spans: SpanSpec[], resource: Record<string, AttrVal> = {}): unknown {
  return {
    resourceSpans: [
      {
        resource: { attributes: kv({ "service.name": service, ...resource }) },
        scopeSpans: [
          {
            scope: { name: "test" },
            spans: spans.map((s) => ({
              traceId: hexId(s.trace, 32),
              spanId: hexId(s.id, 16),
              parentSpanId: s.parent ? hexId(s.parent, 16) : "",
              name: s.name,
              kind: 1,
              startTimeUnixNano: String(BASE_NS + BigInt(s.startMs) * 1_000_000n),
              endTimeUnixNano: String(BASE_NS + BigInt(s.startMs + s.durMs) * 1_000_000n),
              attributes: kv(s.attrs ?? {}),
              status: { code: s.status ?? 0 },
            })),
          },
        ],
      },
    ],
  };
}

export function logsRequest(service: string, records: Array<{ body: string; tsMs: number; attrs: Record<string, AttrVal> }>): unknown {
  return {
    resourceLogs: [
      {
        resource: { attributes: kv({ "service.name": service }) },
        scopeLogs: [
          {
            scope: { name: "com.anthropic.claude_code.events" },
            logRecords: records.map((r) => ({
              timeUnixNano: String(BASE_NS + BigInt(r.tsMs) * 1_000_000n),
              body: { stringValue: r.body },
              attributes: kv(r.attrs),
            })),
          },
        ],
      },
    ],
  };
}

export function tempDir(prefix = "sff-tel-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A throwaway workspace with its own factory.config.json. */
export function workspace(): { root: string; cfg: TelemetryConfig } {
  const root = tempDir("sff-ws-");
  writeFileSync(
    join(root, "factory.config.json"),
    JSON.stringify({
      telemetry: {
        endpoint: "http://127.0.0.1:4318",
        rawDir: "t/raw",
        flatDir: "t/flat",
        reportsDir: "out/reports",
        decisionsFile: "d/decisions.jsonl",
        pidFile: "state/collector.pid",
      },
    }),
  );
  mkdirSync(join(root, "d"), { recursive: true });
  return {
    root,
    cfg: {
      root,
      configFile: join(root, "factory.config.json"),
      endpoint: "http://127.0.0.1:4318",
      rawDir: join(root, "t/raw"),
      flatDir: join(root, "t/flat"),
      reportsDir: join(root, "out/reports"),
      decisionsFile: join(root, "d/decisions.jsonl"),
      pidFile: join(root, "state/collector.pid"),
    },
  };
}

export function writeRaw(rawDir: string, file: string, requests: unknown[]): void {
  mkdirSync(rawDir, { recursive: true });
  writeFileSync(join(rawDir, file), requests.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
