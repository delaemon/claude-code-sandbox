// Application gates: the commands factory.config.json names under `app`.
//
// The command's exit code is translated, never passed through: zero is a pass
// and anything else is a failed gate. Only the absence of configuration is
// "did not run" — and that judgement is made here, not by the command.
import fs from "node:fs";
import path from "node:path";
import { sh, translate, tail, describeExit } from "../exec.ts";
import type { Gate, GateContext, GateResult, Tier } from "../types.ts";

export type AppKey = "typecheck" | "test" | "contract" | "e2e" | "load";

/** Why an app command cannot run here, or null when it can. */
export function appUnavailable(ctx: GateContext, key: string): string | null {
  const app = ctx.config.app;
  if (!app) return "no `app` section in factory.config.json";
  const cmd = app[key];
  if (typeof cmd !== "string" || cmd.trim() === "") return `app.${key} is not configured`;
  if (typeof app.dir === "string" && app.dir && !fs.existsSync(path.join(ctx.root, app.dir))) {
    return `app.dir ${app.dir} does not exist`;
  }
  return null;
}

export async function runAppCommand(ctx: GateContext, key: string): Promise<GateResult> {
  const why = appUnavailable(ctx, key);
  if (why) return { exit: 3, summary: why, evidence: [] };
  const cmd = ctx.config.app![key] as string;
  const out = await sh(cmd, ctx.root, ctx.timeoutMs);
  const exit = translate(out);
  return {
    exit,
    summary: exit === 0 ? `\`${cmd}\` passed` : `\`${cmd}\` failed (${describeExit(out)})`,
    evidence: exit === 0 ? [] : tail(out.output, 40),
  };
}

function appGate(key: AppKey, tier: Tier, description: string): Gate {
  return { name: `app-${key}`, tier, description, run: (ctx) => runAppCommand(ctx, key) };
}

export const appTypecheck = appGate("typecheck", "quick", "the application typechecks");
export const appTest = appGate("test", "quick", "the application's unit suite passes");
export const appContract = appGate("contract", "quick", "the application's contract tests pass");
export const appE2e = appGate("e2e", "full", "the application's end-to-end tests pass");
export const appLoad = appGate("load", "full", "the application meets its load test");
