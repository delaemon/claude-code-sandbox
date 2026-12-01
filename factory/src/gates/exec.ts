// Running commands, and translating what they say.
import { spawn } from "node:child_process";
import type { GateExit } from "./types.ts";

export interface CmdOutput {
  code: number | null;
  signal: string | null;
  output: string;
  timedOut: boolean;
  spawnError?: string;
}

/** Run a shell command, capturing stdout+stderr interleaved. Never throws. */
export function sh(command: string, cwd: string, timeoutMs = 600_000, env?: NodeJS.ProcessEnv): Promise<CmdOutput> {
  return run("sh", ["-c", command], cwd, timeoutMs, env);
}

export function run(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs = 600_000,
  env?: NodeJS.ProcessEnv,
): Promise<CmdOutput> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(file, args, { cwd, env: env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, signal: null, output: "", timedOut: false, spawnError: String(e) });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, signal: null, output, timedOut, spawnError: e.message });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output, timedOut });
    });
  });
}

/**
 * An arbitrary command's exit code is not a gate exit code. tsc exits 2 for
 * "type errors found"; a test runner may exit 3 for anything. Zero is a pass,
 * anything else — including a signal, a timeout or a failure to spawn — is a
 * failed gate. Only the harness decides "did not run".
 */
export function translate(out: CmdOutput): Exclude<GateExit, 2 | 3> {
  return out.code === 0 && !out.timedOut && !out.spawnError ? 0 : 1;
}

export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

export function tail(s: string, n = 25): string[] {
  const lines = stripAnsi(s).replace(/\s+$/, "").split("\n");
  return lines.length === 1 && lines[0] === "" ? [] : lines.slice(-n);
}

export function describeExit(out: CmdOutput): string {
  if (out.spawnError) return `could not spawn: ${out.spawnError}`;
  if (out.timedOut) return "timed out";
  if (out.signal) return `killed by ${out.signal}`;
  return `exit ${out.code}`;
}
