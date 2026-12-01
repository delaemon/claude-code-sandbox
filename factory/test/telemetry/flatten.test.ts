import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  flattenContents,
  flattenDirs,
  normId,
  type FlatEvent,
  type FlatSpan,
} from "../../src/telemetry/flatten.ts";
import { logsRequest, tempDir, tracesRequest } from "./helpers.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const line = (name: string) => JSON.stringify(fixture(name));

function flat(files: Array<[string, string[]]>) {
  return flattenContents(files.map(([name, lines]) => ({ name, text: lines.join("\n") + "\n" })));
}

function byName<T extends { name: string }>(xs: T[], name: string): T {
  const x = xs.find((s) => s.name === name);
  assert.ok(x, `no record named ${name}`);
  return x;
}

test("ids: base64 and upper-case hex both become lower-case hex; empty parent is null", () => {
  const { spans } = flat([["traces-20261130.jsonl", [line("traces.json")]]]);
  const root = byName(spans, "GET /orders");
  assert.equal(root.trace_id, "000102030405060708090a0b0c0d0e0f");
  assert.equal(root.span_id, "0001020304050607");
  assert.equal(root.parent_span_id, null);
  const child = byName(spans, "db.query");
  assert.equal(child.trace_id, root.trace_id, "hex and base64 forms of one trace id must agree");
  assert.equal(child.parent_span_id, root.span_id);
  assert.equal(byName(spans, "cache.get").parent_span_id, "1111111111111111");
  assert.equal(normId("ABCDEF0123456789"), "abcdef0123456789");
  assert.equal(normId(""), null);
  assert.equal(normId(undefined), null);
});

test("timestamps: nanosecond strings to ms without float loss; duration exact", () => {
  const { spans } = flat([["traces-20261130.jsonl", [line("traces.json")]]]);
  const root = byName(spans, "GET /orders");
  assert.equal(root.start_ms, 1796000000123.456);
  assert.equal(root.end_ms, 1796000000223.456);
  assert.equal(root.duration_ms, 100);
  assert.equal(byName(spans, "db.query").duration_ms, 10.0005);
  assert.equal(byName(spans, "cache.get").duration_ms, 0);
});

test("attributes: every AnyValue kind, falsy values kept, nested arrays and kvlists", () => {
  const { spans } = flat([["traces-20261130.jsonl", [line("traces.json")]]]);
  const a = byName(spans, "GET /orders").attrs;
  assert.equal(a.s, "text");
  assert.equal(a.i, 42);
  assert.equal(a.big, "9007199254740993", "an int beyond 2^53 must not be silently rounded");
  assert.equal(a.d, 0.5);
  assert.equal(a.f, false);
  assert.equal(a.zero, 0);
  assert.equal(a.empty, "");
  assert.deepEqual(a.arr, ["a", 2, [true]]);
  assert.deepEqual(a.kv, { inner: 1.25, deeper: { x: "y" } });
});

test("status, service, and which resource attributes are carried", () => {
  const { spans } = flat([["traces-20261130.jsonl", [line("traces.json")]]]);
  const root = byName(spans, "GET /orders");
  assert.equal(root.status, "error");
  assert.equal(byName(spans, "db.query").status, "ok");
  assert.equal(byName(spans, "cache.get").status, "unset");
  for (const s of spans) assert.equal(s.service, "orders-api");
  assert.equal(root.attrs["factory.run_id"], "span-wins", "a span's own attribute beats the resource's");
  assert.equal(byName(spans, "db.query").attrs["factory.run_id"], "run-7", "factory.* resource attrs are carried");
  assert.equal(byName(spans, "db.query").attrs["host.name"], undefined, "other resource attrs are not");
});

test("re-sent batches are de-duplicated by trace and span id", () => {
  const { spans, stats } = flat([["traces-20261130.jsonl", [line("traces.json"), line("traces.json")]]]);
  assert.equal(spans.length, 3);
  assert.equal(stats.duplicateSpans, 3);
});

test("Claude Code log events: names from body, numeric fields become numbers", () => {
  const { events } = flat([["logs-20261130.jsonl", [line("claude-code-logs.json")]]]);
  const req = byName(events, "claude_code.api_request");
  assert.equal(req.service, "claude-code");
  assert.equal(req.ts_ms, 1796000001000);
  assert.equal(req.attrs.model, "claude-sonnet-5-5");
  assert.equal(req.attrs.cost_usd, 0.0123);
  assert.equal(req.attrs.input_tokens, 100);
  assert.equal(req.attrs.output_tokens, 50);
  assert.equal(req.attrs.cache_read_tokens, 1000);
  assert.equal(req.attrs.cache_creation_tokens, 20);
  assert.equal(req.attrs.duration_ms, 1500);
  assert.equal(req.attrs["factory.role"], "implementer", "resource factory.role reaches the event");

  const tool = byName(events, "claude_code.tool_result");
  assert.equal(tool.ts_ms, 1796000002000, "timeUnixNano 0 falls back to observed time");
  assert.equal(tool.attrs.tool_name, "Bash");
  assert.equal(tool.attrs.duration_ms, 12);
  assert.equal(tool.attrs.success, "true", "only the documented numeric fields are converted");

  const other = events.find((e) => e.attrs.severity === "WARN");
  assert.ok(other);
  assert.equal(other.name, "claude_code.user_prompt", "Claude Code event.name is namespaced");
});

test("Claude Code metrics: token.usage and cost.usage data points become events", () => {
  const { events } = flat([["metrics-20261130.jsonl", [line("claude-code-metrics.json")]]]);
  const tokens = events.filter((e) => e.name === "claude_code.token.usage");
  assert.equal(tokens.length, 2);
  const input = tokens.find((e) => e.attrs.type === "input")!;
  const output = tokens.find((e) => e.attrs.type === "output")!;
  assert.equal(input.attrs.value, 100);
  assert.equal(output.attrs.value, 50, "asInt as a string is a number");
  assert.equal(input.attrs.temporality, "delta");
  assert.equal(input.attrs.unit, "tokens");
  assert.equal(input.ts_ms, 1796000001500);
  const cost = byName(events, "claude_code.cost.usage");
  assert.equal(cost.attrs.value, 0.0123);
  assert.equal(cost.attrs.temporality, "cumulative");
  assert.equal(cost.attrs.model, "claude-sonnet-5-5");
});

test("payload shape decides the signal, so otelcol's single-file output works", () => {
  const { spans, events } = flat([["logs.jsonl", [line("claude-code-metrics.json"), line("traces.json")]]]);
  assert.equal(spans.length, 3);
  assert.equal(events.length, 3);
});

test("unparseable lines are counted and skipped, not fatal", () => {
  const { spans, stats } = flat([["traces-20261130.jsonl", ["{not json", line("traces.json"), "42"]]]);
  assert.equal(spans.length, 3);
  assert.equal(stats.badLines, 2);
});

test("idempotent: same output bytes on re-run and regardless of file order", () => {
  const raw = tempDir();
  const out = tempDir();
  writeFileSync(join(raw, "traces-20261130.jsonl"), line("traces.json") + "\n");
  writeFileSync(join(raw, "logs-20261130.jsonl"), line("claude-code-logs.json") + "\n");
  writeFileSync(join(raw, "metrics-20261201.jsonl"), line("claude-code-metrics.json") + "\n");
  writeFileSync(join(raw, "README.txt"), "not telemetry");
  const s1 = flattenDirs(raw, out);
  const spans1 = readFileSync(join(out, "spans.jsonl"), "utf8");
  const events1 = readFileSync(join(out, "events.jsonl"), "utf8");
  const s2 = flattenDirs(raw, out);
  assert.deepEqual(s2, s1);
  assert.equal(readFileSync(join(out, "spans.jsonl"), "utf8"), spans1);
  assert.equal(readFileSync(join(out, "events.jsonl"), "utf8"), events1);
  assert.equal(s1!.files, 3, "only {traces,metrics,logs}*.jsonl are read");

  const a = flat([
    ["a.jsonl", []],
    ["traces-1.jsonl", [line("traces.json")]],
    ["logs-1.jsonl", [line("claude-code-logs.json")]],
  ]);
  const b = flat([
    ["logs-1.jsonl", [line("claude-code-logs.json")]],
    ["traces-1.jsonl", [line("traces.json")]],
  ]);
  assert.deepEqual(a.spans, b.spans);
  assert.deepEqual(a.events, b.events);

  // Spans and events arriving in a different order still come out sorted by time.
  const late = JSON.stringify(tracesRequest("svc", [{ trace: "t2", id: "late", name: "late", startMs: 50, durMs: 1 }]));
  const early = JSON.stringify(tracesRequest("svc", [{ trace: "t1", id: "early", name: "early", startMs: 10, durMs: 1 }]));
  const lateLog = JSON.stringify(logsRequest("claude-code", [{ body: "claude_code.api_request", tsMs: 9, attrs: { n: 2 } }]));
  const earlyLog = JSON.stringify(logsRequest("claude-code", [{ body: "claude_code.api_request", tsMs: 3, attrs: { n: 1 } }]));
  const x = flat([["traces-1.jsonl", [late, early]], ["logs-1.jsonl", [lateLog, earlyLog]]]);
  const y = flat([["traces-1.jsonl", [early, late]], ["logs-1.jsonl", [earlyLog, lateLog]]]);
  assert.deepEqual(x.spans.map((s) => s.name), ["early", "late"]);
  assert.deepEqual(x.events.map((e) => e.attrs.n), [1, 2]);
  assert.deepEqual(x, y);

  // Each output line is one record in the contract's shape.
  const first = JSON.parse(spans1.split("\n")[0]) as FlatSpan;
  assert.deepEqual(Object.keys(first), [
    "trace_id", "span_id", "parent_span_id", "name", "service", "start_ms", "end_ms", "duration_ms", "status", "attrs",
  ]);
  const ev = JSON.parse(events1.split("\n")[0]) as FlatEvent;
  assert.deepEqual(Object.keys(ev), ["ts_ms", "service", "name", "attrs"]);
});

test("no raw files: flattenDirs reports null and writes nothing", () => {
  const raw = tempDir();
  const out = join(tempDir(), "flat");
  mkdirSync(raw, { recursive: true });
  assert.equal(flattenDirs(raw, out), null);
  assert.equal(flattenDirs(join(raw, "missing"), out), null);
});
