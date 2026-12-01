// OTLP/HTTP JSON receiver. A long-running dev microservice:
//
//   node factory/src/telemetry/collector.ts [--port 4318] [--host 127.0.0.1]
//
// POST /v1/traces | /v1/metrics | /v1/logs with Content-Type application/json
// appends the request body, re-serialised onto exactly one line, to
// <rawDir>/{traces,metrics,logs}-YYYYMMDD.jsonl (UTC date). Protobuf is
// answered 415: this factory requires OTLP http/json end to end, so a sender
// configured for protobuf must find out loudly rather than lose data quietly.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { appendFile, mkdir } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, inflateSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { systemClock, deadline, type Clock } from "./system.shell.ts";
import { ConfigError, loadTelemetryConfig } from "./config.ts";

export type Signal = "traces" | "metrics" | "logs";
const SIGNALS: Record<string, Signal> = {
  "/v1/traces": "traces",
  "/v1/metrics": "metrics",
  "/v1/logs": "logs",
};

export interface CollectorOptions {
  rawDir: string;
  port?: number;
  host?: string;
  clock?: Clock;
  maxBodyBytes?: number;
  log?: (line: string) => void;
}

export interface RunningCollector {
  port: number;
  host: string;
  url: string;
  /** Lines written since start, per signal. */
  counts: Record<Signal, number>;
  /** Stop accepting, wait for in-flight writes, close. */
  close(): Promise<void>;
}

/** UTC YYYYMMDD for a millisecond timestamp. */
export function dayStamp(ms: number): string {
  // Civil-from-days (H. Hinnant); pure arithmetic, no Date object needed.
  const z = Math.floor(ms / 86_400_000) + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}${p(m)}${p(d)}`;
}

export function rawFileFor(rawDir: string, signal: Signal, ms: number): string {
  return join(rawDir, `${signal}-${dayStamp(ms)}.jsonl`);
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `body exceeds ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function decode(body: Buffer, encoding: string | undefined): Buffer {
  const enc = (encoding || "identity").toLowerCase();
  if (enc === "identity") return body;
  try {
    if (enc === "gzip") return gunzipSync(body);
    if (enc === "deflate") return inflateSync(body);
  } catch (e) {
    throw new HttpError(400, `cannot decode ${enc} body: ${(e as Error).message}`);
  }
  throw new HttpError(415, `unsupported Content-Encoding "${enc}"; use gzip, deflate or none`);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

export function startCollector(opts: CollectorOptions): Promise<RunningCollector> {
  const clock = opts.clock ?? systemClock;
  const limit = opts.maxBodyBytes ?? 32 * 1024 * 1024;
  const host = opts.host ?? "127.0.0.1";
  const log = opts.log ?? (() => {});
  const counts: Record<Signal, number> = { traces: 0, metrics: 0, logs: 0 };
  // One promise chain for every append: lines never interleave, and close()
  // can wait for the tail.
  let writes: Promise<void> = Promise.resolve();
  let madeDir = false;

  const append = (signal: Signal, line: string): Promise<void> => {
    const next = writes.then(async () => {
      if (!madeDir) {
        await mkdir(opts.rawDir, { recursive: true });
        madeDir = true;
      }
      await appendFile(rawFileFor(opts.rawDir, signal, clock.now()), line + "\n");
      counts[signal]++;
    });
    writes = next.catch(() => {});
    return next;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url || "/").split("?")[0];
    if (path === "/health" || path === "/") {
      send(res, 200, { status: "ok", counts });
      return;
    }
    const signal = SIGNALS[path];
    if (!signal) throw new HttpError(404, `unknown path ${path}; use /v1/traces, /v1/metrics or /v1/logs`);
    if (req.method !== "POST") throw new HttpError(405, `${req.method} not allowed; POST OTLP JSON`);

    const ctype = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (ctype !== "application/json") {
      req.resume();
      const protobuf = ctype.includes("protobuf");
      throw new HttpError(
        415,
        protobuf
          ? "OTLP protobuf is not accepted: this collector requires http/json. " +
              "Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json (and the per-signal *_PROTOCOL variables) on the sender."
          : `unsupported Content-Type "${ctype || "(none)"}"; send application/json (OTLP http/json)`,
      );
    }

    const body = decode(await readBody(req, limit), req.headers["content-encoding"] as string | undefined);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch (e) {
      throw new HttpError(400, `body is not JSON: ${(e as Error).message}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "body must be an OTLP JSON export request object");
    }
    // Re-serialise so a pretty-printed body still lands on one line.
    await append(signal, JSON.stringify(parsed));
    send(res, 200, {});
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      if (status >= 500) log(`collector: ${message}`);
      if (!res.headersSent) send(res, status, { error: message });
      else res.end();
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => {
      server.off("error", reject);
      const addr = server.address() as AddressInfo;
      resolve({
        port: addr.port,
        host,
        url: `http://${host}:${addr.port}`,
        counts,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => {
              writes.then(() => done());
            });
            server.closeIdleConnections();
          }),
      });
    });
  });
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv: string[]): { port?: number; host?: string } {
  const out: { port?: number; host?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i];
    if (a.startsWith("--port")) {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new ConfigError(`--port must be 0-65535, got ${val}`);
      out.port = n;
    } else if (a.startsWith("--host")) {
      out.host = val;
    } else {
      throw new ConfigError(`unknown argument ${a}; usage: collector.ts [--port N] [--host H]`);
    }
  }
  return out;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function main(argv: string[]): Promise<number> {
  let cfg, args;
  try {
    cfg = loadTelemetryConfig();
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`collector: ${(e as Error).message}\n`);
    return 2;
  }
  const endpointPort = Number(new URL(cfg.endpoint).port || 4318);
  const port = args.port ?? endpointPort;

  if (existsSync(cfg.pidFile)) {
    const other = Number(readFileSync(cfg.pidFile, "utf8").trim());
    if (other && other !== process.pid && pidAlive(other)) {
      process.stderr.write(`collector: already running as pid ${other} (${cfg.pidFile})\n`);
      return 1;
    }
  }

  let running: RunningCollector;
  try {
    running = await startCollector({
      rawDir: cfg.rawDir,
      port,
      host: args.host,
      log: (l) => process.stderr.write(l + "\n"),
    });
  } catch (e) {
    process.stderr.write(`collector: cannot listen on ${port}: ${(e as Error).message}\n`);
    return 2;
  }
  mkdirSync(dirname(cfg.pidFile), { recursive: true });
  writeFileSync(cfg.pidFile, `${process.pid}\n`);
  process.stdout.write(`collector: listening on ${running.url} -> ${cfg.rawDir} (pid ${process.pid})\n`);

  return new Promise<number>((resolve) => {
    let stopping = false;
    const stop = (sig: string) => {
      if (stopping) return;
      stopping = true;
      process.stdout.write(`collector: ${sig}, draining\n`);
      const cancel = deadline(5000, () => {
        process.stderr.write("collector: drain timed out\n");
        cleanup();
        resolve(1);
      });
      running.close().then(() => {
        cancel();
        cleanup();
        process.stdout.write(
          `collector: stopped (traces=${running.counts.traces} metrics=${running.counts.metrics} logs=${running.counts.logs})\n`,
        );
        resolve(0);
      });
    };
    const cleanup = () => {
      try {
        if (readFileSync(cfg.pidFile, "utf8").trim() === String(process.pid)) rmSync(cfg.pidFile);
      } catch {
        /* already gone */
      }
    };
    process.once("SIGINT", () => stop("SIGINT"));
    process.once("SIGTERM", () => stop("SIGTERM"));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
