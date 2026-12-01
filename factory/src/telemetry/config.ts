// Reads the telemetry section of factory.config.json. No directory name is
// known here: every path comes from that file, or from an env override.
//
// SFF_CONFIG          path to factory.config.json (default: walk up from cwd)
// SFF_TELEMETRY_DIR   telemetry root; overrides rawDir=<dir>/raw, flatDir=<dir>/flat
// OTEL_EXPORTER_OTLP_ENDPOINT overrides telemetry.endpoint

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export interface TelemetryConfig {
  root: string;
  configFile: string;
  endpoint: string;
  rawDir: string;
  flatDir: string;
  reportsDir: string;
  decisionsFile: string;
  pidFile: string;
}

export class ConfigError extends Error {}

/**
 * Paths the contract names but factory.config.json does not (yet) carry. These
 * are the only directory names in telemetry/ and analyst/; a key of the same
 * name under "telemetry" in factory.config.json always wins.
 */
const CONTRACT_DEFAULTS: Record<string, string> = {
  reportsDir: "reports",
  decisionsFile: "decisions/decisions.jsonl",
  pidFile: ".factory/collector.pid",
};

export function findConfigFile(cwd: string, env: NodeJS.ProcessEnv): string {
  if (env.SFF_CONFIG) {
    const p = resolve(cwd, env.SFF_CONFIG);
    if (!existsSync(p)) throw new ConfigError(`SFF_CONFIG points at ${p}, which does not exist`);
    return p;
  }
  let dir = resolve(cwd);
  for (;;) {
    const candidate = join(dir, "factory.config.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) throw new ConfigError(`no factory.config.json found above ${cwd}`);
    dir = parent;
  }
}

export function loadTelemetryConfig(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): TelemetryConfig {
  const configFile = findConfigFile(cwd, env);
  const root = dirname(configFile);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configFile, "utf8"));
  } catch (e) {
    throw new ConfigError(`cannot parse ${configFile}: ${(e as Error).message}`);
  }
  const t = (parsed as { telemetry?: Record<string, unknown> }).telemetry;
  if (!t || typeof t !== "object") throw new ConfigError(`${configFile} has no "telemetry" section`);
  const need = (k: string): string => {
    const v = t[k] ?? CONTRACT_DEFAULTS[k];
    if (typeof v !== "string" || v === "") {
      throw new ConfigError(`${configFile}: telemetry.${k} must be a non-empty string`);
    }
    return v;
  };
  const abs = (p: string) => (isAbsolute(p) ? p : join(root, p));
  let rawDir = abs(need("rawDir"));
  let flatDir = abs(need("flatDir"));
  if (env.SFF_TELEMETRY_DIR) {
    const base = resolve(cwd, env.SFF_TELEMETRY_DIR);
    rawDir = join(base, "raw");
    flatDir = join(base, "flat");
  }
  return {
    root,
    configFile,
    endpoint: (env.OTEL_EXPORTER_OTLP_ENDPOINT || need("endpoint")).replace(/\/+$/, ""),
    rawDir,
    flatDir,
    reportsDir: abs(need("reportsDir")),
    decisionsFile: abs(need("decisionsFile")),
    pidFile: abs(need("pidFile")),
  };
}
