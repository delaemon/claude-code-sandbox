// raw OTLP JSON lines -> flat spans.jsonl / events.jsonl (docs/CONTRACT.md).
//
//   node factory/src/telemetry/flatten.ts
//
// Output is rebuilt from scratch on every run, sorted and de-duplicated, so
// re-running over the same raw files yields byte-identical output.
//
// Reads every {traces,metrics,logs}*.jsonl in rawDir: the Node collector's
// <signal>-YYYYMMDD.jsonl and otelcol-contrib's file exporter alike.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadTelemetryConfig } from "./config.ts";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Attrs = Record<string, Json>;

export interface FlatSpan {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  service: string;
  start_ms: number;
  end_ms: number;
  duration_ms: number;
  status: "ok" | "error" | "unset";
  attrs: Attrs;
}

export interface FlatEvent {
  ts_ms: number;
  service: string;
  name: string;
  attrs: Attrs;
}

export interface FlattenStats {
  files: number;
  lines: number;
  badLines: number;
  spans: number;
  events: number;
  duplicateSpans: number;
}

// ------------------------------------------------------------ OTLP value decoding

/** OTLP JSON ids are hex by spec; some producers send base64. Empty -> null. */
export function normId(id: unknown): string | null {
  if (typeof id !== "string" || id === "") return null;
  if (/^[0-9a-fA-F]+$/.test(id) && (id.length === 32 || id.length === 16)) return id.toLowerCase();
  const buf = Buffer.from(id, "base64");
  if ((buf.length === 16 || buf.length === 8) && buf.toString("base64").replace(/=+$/, "") === id.replace(/=+$/, "")) {
    return buf.toString("hex");
  }
  return id.toLowerCase();
}

function intValue(v: unknown): number | string {
  const s = String(v);
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : s;
}

/** OTLP AnyValue -> plain JSON. */
export function anyValue(v: unknown): Json {
  if (v === null || typeof v !== "object") return (v ?? null) as Json;
  const o = v as Record<string, unknown>;
  if ("stringValue" in o) return String(o.stringValue);
  if ("intValue" in o) return intValue(o.intValue);
  if ("doubleValue" in o) {
    const d = o.doubleValue;
    return typeof d === "number" ? d : Number(d);
  }
  if ("boolValue" in o) return Boolean(o.boolValue);
  if ("arrayValue" in o) {
    const vals = (o.arrayValue as { values?: unknown[] } | null)?.values ?? [];
    return vals.map(anyValue);
  }
  if ("kvlistValue" in o) {
    return attrsOf((o.kvlistValue as { values?: unknown[] } | null)?.values);
  }
  if ("bytesValue" in o) return String(o.bytesValue);
  return null;
}

export function attrsOf(list: unknown): Attrs {
  const out: Attrs = {};
  if (!Array.isArray(list)) return out;
  for (const kv of list) {
    if (kv && typeof kv === "object" && typeof (kv as { key?: unknown }).key === "string") {
      out[(kv as { key: string }).key] = anyValue((kv as { value?: unknown }).value);
    }
  }
  return out;
}

/** Nanoseconds (string or number) -> milliseconds, exact to the microsecond. */
export function nanosToMs(ns: unknown): number {
  if (ns === undefined || ns === null || ns === "") return 0;
  if (typeof ns === "number") return ns / 1e6;
  try {
    return Number(BigInt(String(ns)) / 1000n) / 1000;
  } catch {
    return 0;
  }
}

function nanosDiffMs(start: unknown, end: unknown): number {
  try {
    return Number(BigInt(String(end ?? 0)) - BigInt(String(start ?? 0))) / 1e6;
  } catch {
    return nanosToMs(end) - nanosToMs(start);
  }
}

function statusOf(s: unknown): FlatSpan["status"] {
  const code = (s as { code?: unknown } | undefined)?.code;
  if (code === 1 || code === "STATUS_CODE_OK" || code === "1") return "ok";
  if (code === 2 || code === "STATUS_CODE_ERROR" || code === "2") return "error";
  return "unset";
}

/** Resource attributes worth carrying onto every record: the factory's own. */
function carriedResource(res: Attrs): Attrs {
  const out: Attrs = {};
  for (const [k, v] of Object.entries(res)) if (k.startsWith("factory.")) out[k] = v;
  return out;
}

function serviceOf(res: Attrs): string {
  const s = res["service.name"];
  return typeof s === "string" && s !== "" ? s : "unknown";
}

// ------------------------------------------------------------ Claude Code

const CLAUDE_NUMERIC = [
  "cost_usd",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_creation_tokens",
  "duration_ms",
];

/** Claude Code sends numbers as strings; make them numbers so they sum. */
function normaliseClaudeCode(name: string, attrs: Attrs): Attrs {
  if (!name.startsWith("claude_code.")) return attrs;
  const out = { ...attrs };
  for (const k of CLAUDE_NUMERIC) {
    const v = out[k];
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) out[k] = Number(v);
  }
  return out;
}

function logName(rec: Record<string, unknown>, attrs: Attrs, service: string): string {
  const body = anyValue(rec.body);
  if (typeof body === "string" && body.startsWith("claude_code.")) return body;
  const ev =
    (typeof rec.eventName === "string" && rec.eventName) ||
    (typeof attrs["event.name"] === "string" && (attrs["event.name"] as string)) ||
    "";
  if (ev) {
    if (!ev.includes(".") && /claude/i.test(service)) return `claude_code.${ev}`;
    return ev;
  }
  return "log";
}

// ------------------------------------------------------------ per-signal

export function spansFromRequest(req: unknown): FlatSpan[] {
  const out: FlatSpan[] = [];
  for (const rs of (req as { resourceSpans?: unknown[] }).resourceSpans ?? []) {
    const r = rs as { resource?: { attributes?: unknown }; scopeSpans?: unknown[]; instrumentationLibrarySpans?: unknown[] };
    const res = attrsOf(r.resource?.attributes);
    const service = serviceOf(res);
    const carried = carriedResource(res);
    for (const ss of r.scopeSpans ?? r.instrumentationLibrarySpans ?? []) {
      for (const sp of (ss as { spans?: unknown[] }).spans ?? []) {
        const s = sp as Record<string, unknown>;
        const trace_id = normId(s.traceId);
        const span_id = normId(s.spanId);
        if (!trace_id || !span_id) continue;
        out.push({
          trace_id,
          span_id,
          parent_span_id: normId(s.parentSpanId),
          name: String(s.name ?? ""),
          service,
          start_ms: nanosToMs(s.startTimeUnixNano),
          end_ms: nanosToMs(s.endTimeUnixNano),
          duration_ms: nanosDiffMs(s.startTimeUnixNano, s.endTimeUnixNano),
          status: statusOf(s.status),
          attrs: { ...carried, ...attrsOf(s.attributes) },
        });
      }
    }
  }
  return out;
}

export function eventsFromMetrics(req: unknown): FlatEvent[] {
  const out: FlatEvent[] = [];
  for (const rm of (req as { resourceMetrics?: unknown[] }).resourceMetrics ?? []) {
    const r = rm as { resource?: { attributes?: unknown }; scopeMetrics?: unknown[] };
    const res = attrsOf(r.resource?.attributes);
    const service = serviceOf(res);
    const carried = carriedResource(res);
    for (const sm of r.scopeMetrics ?? []) {
      for (const m of (sm as { metrics?: unknown[] }).metrics ?? []) {
        const metric = m as Record<string, unknown>;
        const name = String(metric.name ?? "");
        const kinds: Array<[string, unknown]> = [
          ["sum", metric.sum],
          ["gauge", metric.gauge],
          ["histogram", metric.histogram],
        ];
        for (const [kind, body] of kinds) {
          if (!body) continue;
          const b = body as { dataPoints?: unknown[]; aggregationTemporality?: unknown };
          const temporality =
            b.aggregationTemporality === 1 || b.aggregationTemporality === "AGGREGATION_TEMPORALITY_DELTA"
              ? "delta"
              : b.aggregationTemporality === 2 || b.aggregationTemporality === "AGGREGATION_TEMPORALITY_CUMULATIVE"
                ? "cumulative"
                : null;
          for (const dp of b.dataPoints ?? []) {
            const p = dp as Record<string, unknown>;
            const attrs: Attrs = { ...carried, ...attrsOf(p.attributes) };
            if (kind === "histogram") {
              attrs.count = Number(p.count ?? 0);
              attrs.sum = p.sum === undefined ? null : Number(p.sum);
            } else {
              attrs.value = p.asDouble !== undefined ? Number(p.asDouble) : p.asInt !== undefined ? intValue(p.asInt) : null;
            }
            attrs.metric_kind = kind;
            if (temporality) attrs.temporality = temporality;
            if (typeof metric.unit === "string" && metric.unit) attrs.unit = metric.unit;
            out.push({ ts_ms: nanosToMs(p.timeUnixNano), service, name, attrs: normaliseClaudeCode(name, attrs) });
          }
        }
      }
    }
  }
  return out;
}

export function eventsFromLogs(req: unknown): FlatEvent[] {
  const out: FlatEvent[] = [];
  for (const rl of (req as { resourceLogs?: unknown[] }).resourceLogs ?? []) {
    const r = rl as { resource?: { attributes?: unknown }; scopeLogs?: unknown[] };
    const res = attrsOf(r.resource?.attributes);
    const service = serviceOf(res);
    const carried = carriedResource(res);
    for (const sl of r.scopeLogs ?? []) {
      for (const lr of (sl as { logRecords?: unknown[] }).logRecords ?? []) {
        const rec = lr as Record<string, unknown>;
        const own = attrsOf(rec.attributes);
        const name = logName(rec, own, service);
        const attrs: Attrs = { ...carried, ...own };
        const body = anyValue(rec.body);
        if (name === "log" && body !== null) attrs.body = body;
        if (typeof rec.severityText === "string" && rec.severityText) attrs.severity = rec.severityText;
        const traceId = normId(rec.traceId);
        if (traceId) attrs.trace_id = traceId;
        const ts = rec.timeUnixNano && rec.timeUnixNano !== "0" ? rec.timeUnixNano : rec.observedTimeUnixNano;
        out.push({ ts_ms: nanosToMs(ts), service, name, attrs: normaliseClaudeCode(name, attrs) });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ files

const RAW = /^(traces|metrics|logs)(?:[-_.].*)?\.jsonl$/;

export function rawFiles(rawDir: string): string[] {
  if (!existsSync(rawDir)) return [];
  return readdirSync(rawDir)
    .filter((f) => RAW.test(f))
    .sort()
    .map((f) => join(rawDir, f));
}

function cmp(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable JSON: keys sorted, so equal records serialise equally. */
function stable(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(",")}}`;
}

export interface FlattenResult {
  spans: FlatSpan[];
  events: FlatEvent[];
  stats: FlattenStats;
}

/** Pure over its inputs: (file name, contents) pairs -> sorted, de-duplicated records. */
export function flattenContents(files: Array<{ name: string; text: string }>): FlattenResult {
  const stats: FlattenStats = { files: files.length, lines: 0, badLines: 0, spans: 0, events: 0, duplicateSpans: 0 };
  const spans = new Map<string, FlatSpan>();
  const events = new Map<string, FlatEvent>();
  for (const { name, text } of files) {
    const signal = (RAW.exec(name.split(/[\\/]/).pop() ?? "")?.[1] ?? "") as string;
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      stats.lines++;
      let req: unknown;
      try {
        req = JSON.parse(line);
      } catch {
        stats.badLines++;
        continue;
      }
      if (!req || typeof req !== "object") {
        stats.badLines++;
        continue;
      }
      // otelcol writes every signal to whatever file it is pointed at, so
      // dispatch on the payload's shape, with the file name as a hint only.
      const r = req as Record<string, unknown>;
      if (r.resourceSpans || signal === "traces") {
        for (const s of spansFromRequest(req)) {
          const k = `${s.trace_id}/${s.span_id}`;
          if (spans.has(k)) stats.duplicateSpans++;
          else spans.set(k, s);
        }
      }
      const evs = [
        ...(r.resourceMetrics ? eventsFromMetrics(req) : []),
        ...(r.resourceLogs ? eventsFromLogs(req) : []),
      ];
      for (const e of evs) events.set(stable(e), e);
    }
  }
  const s = [...spans.values()].sort(
    (a, b) => cmp(a.start_ms, b.start_ms) || cmp(a.trace_id, b.trace_id) || cmp(a.span_id, b.span_id),
  );
  const ek = new Map<FlatEvent, string>();
  for (const [k, e] of events) ek.set(e, k);
  const e = [...events.values()].sort(
    (a, b) => cmp(a.ts_ms, b.ts_ms) || cmp(a.name, b.name) || cmp(ek.get(a)!, ek.get(b)!),
  );
  stats.spans = s.length;
  stats.events = e.length;
  return { spans: s, events: e, stats };
}

function writeAtomic(path: string, lines: string[]): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.length ? lines.join("\n") + "\n" : "");
  renameSync(tmp, path);
}

export function flattenDirs(rawDir: string, flatDir: string): FlattenStats | null {
  const files = rawFiles(rawDir);
  if (files.length === 0) return null;
  const result = flattenContents(files.map((f) => ({ name: f, text: readFileSync(f, "utf8") })));
  mkdirSync(flatDir, { recursive: true });
  writeAtomic(join(flatDir, "spans.jsonl"), result.spans.map((x) => JSON.stringify(x)));
  writeAtomic(join(flatDir, "events.jsonl"), result.events.map((x) => JSON.stringify(x)));
  return result.stats;
}

export function main(): number {
  let cfg;
  try {
    cfg = loadTelemetryConfig();
  } catch (e) {
    process.stderr.write(`flatten: ${(e as Error).message}\n`);
    return 2;
  }
  const stats = flattenDirs(cfg.rawDir, cfg.flatDir);
  if (!stats) {
    process.stdout.write(`flatten: did not run: no raw telemetry in ${cfg.rawDir}\n`);
    return 3;
  }
  process.stdout.write(
    `flatten: ${stats.files} files, ${stats.lines} lines (${stats.badLines} unparseable) -> ` +
      `${stats.spans} spans, ${stats.events} events in ${cfg.flatDir}\n`,
  );
  return stats.badLines > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
