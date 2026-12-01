// The one place engines touch processes and the clock. Shell file by name, so
// the boundary gate allows the timer and Date.now here (CONTRACT ground rules).
import { spawn } from 'node:child_process';

export interface ProcResult {
  code: number; stdout: string; stderr: string;
  durationMs: number; timedOut: boolean; spawnError?: string;
}

export interface ProcOptions {
  cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string;
}

export type ProcRunner = (cmd: string, args: string[], opts?: ProcOptions) => Promise<ProcResult>;

export const runProcess: ProcRunner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const started = Date.now();
    let stdout = ''; let stderr = ''; let timedOut = false; let settled = false;
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (r: Omit<ProcResult, 'durationMs'>) => {
      if (settled) return; settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...r, durationMs: Date.now() - started });
    };
    // Rule 19: the orchestrator, not the prompt, caps how long an agent runs.
    const timer = opts.timeoutMs ? setTimeout(() => {
      timedOut = true; child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, opts.timeoutMs) : undefined;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish({ code: 127, stdout, stderr, timedOut, spawnError: e.message }));
    child.on('close', (code) => finish({ code: code ?? (timedOut ? 124 : 1), stdout, stderr, timedOut }));
    if (opts.input !== undefined) child.stdin.end(opts.input); else child.stdin.end();
  });

/** Shell command string (from factory.config.json) run through sh -c. */
export const runShell = (command: string, opts?: ProcOptions) => runProcess('sh', ['-c', command], opts);

export const nowMs = () => Date.now();
