import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";
import { once } from "node:events";
import { dayStamp, startCollector } from "../../src/telemetry/collector.ts";
import { tempDir, tracesRequest, workspace } from "./helpers.ts";

const FIXED = { now: () => Date.UTC(2026, 10, 30, 23, 59, 59) }; // 2026-11-30
const COLLECTOR = new URL("../../src/telemetry/collector.ts", import.meta.url).pathname;

const sample = tracesRequest("orders-api", [{ trace: "t1", id: "s1", name: "GET /x", startMs: 0, durMs: 5 }]);

async function post(url: string, body: string | Buffer, headers: Record<string, string> = { "content-type": "application/json" }) {
  const res = await fetch(url, { method: "POST", body: typeof body === "string" ? body : new Uint8Array(body), headers });
  return { status: res.status, body: await res.text() };
}

function lines(path: string): string[] {
  return readFileSync(path, "utf8").split("\n").filter(Boolean);
}

test("dayStamp is the UTC calendar date", () => {
  assert.equal(dayStamp(Date.UTC(2026, 10, 30, 23, 59, 59)), "20261130");
  assert.equal(dayStamp(Date.UTC(2026, 11, 1, 0, 0, 0)), "20261201");
  assert.equal(dayStamp(Date.UTC(2028, 1, 29, 12)), "20280229");
});

test("POST /v1/traces appends the body as exactly one line in traces-YYYYMMDD.jsonl", async () => {
  const raw = tempDir();
  const c = await startCollector({ rawDir: raw, clock: FIXED });
  try {
    // Pretty-printed on purpose: a body with newlines must still be one line.
    const r = await post(`${c.url}/v1/traces`, JSON.stringify(sample, null, 2));
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), {});
    const file = join(raw, "traces-20261130.jsonl");
    const ls = lines(file);
    assert.equal(ls.length, 1);
    assert.deepEqual(JSON.parse(ls[0]), sample);
  } finally {
    await c.close();
  }
});

test("each signal goes to its own file; charset parameter is accepted", async () => {
  const raw = tempDir();
  const c = await startCollector({ rawDir: raw, clock: FIXED });
  try {
    const h = { "content-type": "application/json; charset=utf-8" };
    assert.equal((await post(`${c.url}/v1/metrics`, JSON.stringify({ resourceMetrics: [] }), h)).status, 200);
    assert.equal((await post(`${c.url}/v1/logs`, JSON.stringify({ resourceLogs: [] }), h)).status, 200);
    assert.equal((await post(`${c.url}/v1/logs`, JSON.stringify({ resourceLogs: [{}] }), h)).status, 200);
    assert.deepEqual(readdirSync(raw).sort(), ["logs-20261130.jsonl", "metrics-20261130.jsonl"]);
    assert.equal(lines(join(raw, "logs-20261130.jsonl")).length, 2);
    assert.deepEqual(c.counts, { traces: 0, metrics: 1, logs: 2 });
  } finally {
    await c.close();
  }
});

test("protobuf is refused with 415 and a message naming http/json; nothing is written", async () => {
  const raw = tempDir();
  const c = await startCollector({ rawDir: raw, clock: FIXED });
  try {
    const r = await post(`${c.url}/v1/traces`, Buffer.from([0x0a, 0x02, 0x08, 0x01]), {
      "content-type": "application/x-protobuf",
    });
    assert.equal(r.status, 415);
    assert.match(JSON.parse(r.body).error, /http\/json/);
    assert.match(JSON.parse(r.body).error, /OTEL_EXPORTER_OTLP_PROTOCOL/);
    const other = await post(`${c.url}/v1/traces`, "x", { "content-type": "text/plain" });
    assert.equal(other.status, 415);
    assert.deepEqual(readdirSync(raw), []);
  } finally {
    await c.close();
  }
});

test("bad requests: invalid JSON 400, non-object 400, GET 405, unknown path 404", async () => {
  const raw = tempDir();
  const c = await startCollector({ rawDir: raw, clock: FIXED });
  try {
    assert.equal((await post(`${c.url}/v1/traces`, "{nope")).status, 400);
    assert.equal((await post(`${c.url}/v1/traces`, "[1,2]")).status, 400);
    assert.equal((await fetch(`${c.url}/v1/traces`)).status, 405);
    assert.equal((await post(`${c.url}/v2/traces`, "{}")).status, 404);
    assert.equal((await fetch(`${c.url}/health`)).status, 200);
    assert.deepEqual(readdirSync(raw), []);
  } finally {
    await c.close();
  }
});

test("gzip-encoded bodies are decoded", async () => {
  const raw = tempDir();
  const c = await startCollector({ rawDir: raw, clock: FIXED });
  try {
    const r = await post(`${c.url}/v1/traces`, gzipSync(JSON.stringify(sample)), {
      "content-type": "application/json",
      "content-encoding": "gzip",
    });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(lines(join(raw, "traces-20261130.jsonl"))[0]), sample);
  } finally {
    await c.close();
  }
});

test("concurrent posts never interleave: N requests, N parseable lines", async () => {
  const raw = tempDir();
  const c = await startCollector({ rawDir: raw, clock: FIXED });
  const big = "x".repeat(200_000);
  try {
    const rs = await Promise.all(
      Array.from({ length: 25 }, (_, i) => post(`${c.url}/v1/traces`, JSON.stringify({ resourceSpans: [], i, big }))),
    );
    assert.ok(rs.every((r) => r.status === 200));
  } finally {
    await c.close();
  }
  const ls = lines(join(raw, "traces-20261130.jsonl"));
  assert.equal(ls.length, 25);
  assert.deepEqual(ls.map((l) => JSON.parse(l).i).sort((a: number, b: number) => a - b), [...Array(25).keys()]);
});

test("CLI: listens, writes a pidfile, drains and removes it on SIGTERM", async () => {
  const { root, cfg } = workspace();
  const child = spawn(process.execPath, [COLLECTOR, "--port", "0"], {
    cwd: root,
    env: { ...process.env, SFF_CONFIG: "", SFF_TELEMETRY_DIR: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (d) => (stdout += d));
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", () => {
      const m = /listening on (http:\/\/\S+)/.exec(stdout);
      if (m) resolve(m[1]);
    });
    child.once("exit", (code) => reject(new Error(`collector exited ${code}: ${stdout}`)));
  });
  try {
    assert.equal(readFileSync(cfg.pidFile, "utf8").trim(), String(child.pid));
    assert.equal((await post(`${url}/v1/traces`, JSON.stringify(sample))).status, 200);
    const files = readdirSync(cfg.rawDir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^traces-\d{8}\.jsonl$/);
  } finally {
    child.kill("SIGTERM");
  }
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.equal(existsSync(cfg.pidFile), false, "pidfile removed on shutdown");
  assert.match(stdout, /stopped \(traces=1 metrics=0 logs=0\)/);
});
