/**
 * Process wiring shared by every main.ts: bind, announce, shut down cleanly.
 * Lives in a *.shell.ts file because it owns signals and real timers.
 *
 * On start it prints exactly one JSON line to stdout:
 *   {"event":"listening","service":"orders-api","port":43121}
 * which is how the e2e and load harnesses learn an ephemeral port.
 *
 * Exit codes: 3 when the environment forbids binding (EACCES/EPERM) — "could
 * not run", never a pass; 1 for any other start failure.
 */
import type http from "node:http";
import { close, listen } from "./http.ts";
import type { Telemetry } from "./telemetry.ts";

export function log(service: string, event: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ event, service, ts: Date.now(), ...fields })}\n`);
}

export function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got ${JSON.stringify(raw)}`);
  return n;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface ServiceHandle {
  port: number;
  onShutdown(fn: () => Promise<void> | void): void;
}

export async function runService(opts: {
  service: string;
  server: http.Server;
  port: number;
  host?: string;
  telemetry: Telemetry;
}): Promise<ServiceHandle> {
  let port: number;
  try {
    port = await listen(opts.server, opts.port, opts.host ?? "127.0.0.1");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    process.stderr.write(`${opts.service}: cannot listen on port ${opts.port}: ${String(err)}\n`);
    process.exit(code === "EACCES" || code === "EPERM" ? 3 : 1);
  }
  const hooks: Array<() => Promise<void> | void> = [];
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(opts.service, "stopping", { signal });
    for (const h of hooks) await h();
    await close(opts.server);
    await opts.telemetry.shutdown();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  log(opts.service, "listening", { port });
  return { port, onShutdown: (fn) => hooks.push(fn) };
}
