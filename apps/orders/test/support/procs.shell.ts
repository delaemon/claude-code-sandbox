/**
 * Real processes for the e2e and load layers: `node services/<name>/src/main.ts`
 * on PORT=0, the bound port read from its "listening" line.
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

const APP = path.resolve(import.meta.dirname, "../..");

export type ServiceName = "queue" | "api" | "worker";

export class CannotBindError extends Error {}

export interface Proc {
  name: ServiceName;
  port: number;
  url: string;
  child: ChildProcess;
  /** Parsed JSON lines from stdout. */
  events: Array<Record<string, unknown>>;
  exited: Promise<number | null>;
  /** Called synchronously for each stdout event as it arrives. */
  onEvent(fn: (ev: Record<string, unknown>) => void): void;
  stop(signal?: NodeJS.Signals): Promise<number | null>;
}

export async function startService(name: ServiceName, env: Record<string, string> = {}, timeoutMs = 15_000): Promise<Proc> {
  const child = spawn(process.execPath, [path.join(APP, "services", name, "src", "main.ts")], {
    cwd: APP,
    env: { ...process.env, PORT: "0", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const events: Array<Record<string, unknown>> = [];
  const listeners: Array<(ev: Record<string, unknown>) => void> = [];
  let stderr = "";
  child.stderr!.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : null))));

  const port = await new Promise<number>((resolve, reject) => {
    let buf = "";
    child.stdout!.on("data", (c: Buffer) => {
      buf += c.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const ev = JSON.parse(line) as Record<string, unknown>;
          events.push(ev);
          for (const l of listeners) l(ev);
          if (ev.event === "listening") resolve(ev.port as number);
        } catch {
          /* not ours */
        }
      }
    });
    void exited.then((code) => {
      const msg = `${name} exited with ${code} before listening: ${stderr.trim()}`;
      reject(code === 3 ? new CannotBindError(msg) : new Error(msg));
    });
    const timer = setTimeout(() => reject(new Error(`${name} did not report listening within ${timeoutMs}ms: ${stderr.trim()}`)), timeoutMs);
    timer.unref();
  });

  return {
    name, port, url: `http://127.0.0.1:${port}`, child, events, exited,
    onEvent: (fn) => { listeners.push(fn); },
    async stop(signal: NodeJS.Signals = "SIGTERM") {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      return exited;
    },
  };
}

/** queue, api and worker wired together. */
export async function startAll(env: Record<string, string> = {}, workerEnv: Record<string, string> = {}): Promise<{ queue: Proc; api: Proc; worker: Proc; workerEnv: Record<string, string> }> {
  const queue = await startService("queue", env);
  const api = await startService("api", { ...env, QUEUE_URL: queue.url });
  const wenv = { ...env, QUEUE_URL: queue.url, API_URL: api.url, ...workerEnv };
  const worker = await startService("worker", wenv);
  return { queue, api, worker, workerEnv: wenv };
}
