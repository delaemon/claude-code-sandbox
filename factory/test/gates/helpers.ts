import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FactoryConfig, Gate, GateContext, Tier } from "../../src/gates/types.ts";
import { GATES } from "../../src/gates/registry.ts";

process.env.SFF_TELEMETRY = "off";

export const GATES_SRC = path.resolve(import.meta.dirname, "../../src/gates");

export function tmpdir(prefix = "gates-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function write(root: string, rel: string, body: string): string {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
}

export function writeConfig(root: string, cfg: FactoryConfig): void {
  write(root, "factory.config.json", JSON.stringify(cfg, null, 2));
}

export function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function gitInit(root: string): void {
  git(root, "init", "-q", "-b", "main");
}

export function ctx(root: string, config: FactoryConfig, extra: Partial<GateContext> = {}): GateContext {
  return { root, config, tier: "full" as Tier, allGates: GATES, ...extra };
}

export function fakeGate(name: string, tier: Tier, exit: 0 | 1 | 2 | 3): Gate {
  return { name, tier, description: name, run: async () => ({ exit, summary: `${name} said ${exit}`, evidence: [] }) };
}
