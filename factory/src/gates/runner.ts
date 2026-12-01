// Runs a tier of gates and produces one report.
//
// Rules this file holds:
//   - a tier names every gate it did NOT ask;
//   - only the full tier, with every gate run and every gate passing, may say
//     "all gates pass" — a did-not-run (3) is not a pass;
//   - a gate that throws could not look: exit 2, never a pass;
//   - every gate run emits a `factory.gate` span and appends one line to
//     .factory/gate-results.jsonl.
import fs from "node:fs";
import path from "node:path";
import { run } from "./exec.ts";
import { gateSpan, flushTelemetry } from "./telemetry.ts";
import { STATUS, tierIncludes } from "./types.ts";
import type { FactoryConfig, Gate, GateContext, GateExit, GateResult, Tier } from "./types.ts";

export interface GateRecord extends GateResult {
  name: string;
  tier: Tier;
  status: string;
  ms: number;
}

export interface Report {
  tier: Tier;
  /** Set when specific gates were selected with --gate. */
  selected: string[] | null;
  sha: string | null;
  results: GateRecord[];
  notAsked: { name: string; tier: Tier }[];
  failed: string[];
  didNotRun: string[];
  allPass: boolean;
  exit: 0 | 1;
}

export interface RunOptions {
  root: string;
  config: FactoryConfig;
  tier: Tier;
  gates: readonly Gate[];
  only?: string[];
  baseRef?: string;
  timeoutMs?: number;
  /** Append to .factory/gate-results.jsonl (default true). */
  record?: boolean;
  onResult?: (r: GateRecord) => void;
}

export async function headSha(root: string): Promise<string | null> {
  const r = await run("git", ["rev-parse", "HEAD"], root, 10_000);
  return r.code === 0 ? r.output.trim() : null;
}

export function selectGates(gates: readonly Gate[], tier: Tier, only?: string[]): { asked: Gate[]; notAsked: Gate[]; unknown: string[] } {
  if (only && only.length) {
    const unknown = only.filter((n) => !gates.some((g) => g.name === n));
    const asked = gates.filter((g) => only.includes(g.name));
    return { asked, notAsked: gates.filter((g) => !asked.includes(g)), unknown };
  }
  const asked = gates.filter((g) => tierIncludes(tier, g.tier));
  return { asked, notAsked: gates.filter((g) => !asked.includes(g)), unknown: [] };
}

export function summarize(tier: Tier, selected: string[] | null, sha: string | null, results: GateRecord[], notAsked: { name: string; tier: Tier }[]): Report {
  const failed = results.filter((r) => r.exit === 1 || r.exit === 2).map((r) => r.name);
  const didNotRun = results.filter((r) => r.exit === 3).map((r) => r.name);
  const allPass = tier === "full" && selected === null && notAsked.length === 0 && results.length > 0 && results.every((r) => r.exit === 0);
  return { tier, selected, sha, results, notAsked, failed, didNotRun, allPass, exit: failed.length ? 1 : 0 };
}

function record(root: string, tier: Tier, sha: string | null, r: GateRecord): void {
  try {
    const dir = path.join(root, ".factory");
    fs.mkdirSync(dir, { recursive: true });
    const line = { ts: new Date().toISOString(), gate: r.name, tier, exit: r.exit, ms: r.ms, sha };
    fs.appendFileSync(path.join(dir, "gate-results.jsonl"), JSON.stringify(line) + "\n");
  } catch {
    /* a results log that cannot be written must not change a verdict */
  }
}

export async function runGates(opts: RunOptions): Promise<Report> {
  const { asked, notAsked, unknown } = selectGates(opts.gates, opts.tier, opts.only);
  if (unknown.length) throw new Error(`unknown gate(s): ${unknown.join(", ")}`);
  const sha = await headSha(opts.root);
  const ctx: GateContext = {
    root: opts.root, config: opts.config, tier: opts.tier, allGates: opts.gates,
    baseRef: opts.baseRef, timeoutMs: opts.timeoutMs,
  };
  const results: GateRecord[] = [];
  for (const g of asked) {
    const t0 = Date.now();
    let res: GateResult;
    try {
      res = await gateSpan(g.name, opts.tier, () => g.run(ctx));
      if (![0, 1, 2, 3].includes(res.exit)) res = { ...res, exit: 2, summary: `gate returned exit ${res.exit}: ${res.summary}` };
    } catch (e) {
      res = { exit: 2, summary: `the gate itself crashed: ${(e as Error).message}`, evidence: String((e as Error).stack ?? e).split("\n").slice(0, 10) };
    }
    const rec: GateRecord = { name: g.name, tier: g.tier, ...res, exit: res.exit as GateExit, status: STATUS[res.exit], ms: Date.now() - t0 };
    results.push(rec);
    if (opts.record !== false) record(opts.root, opts.tier, sha, rec);
    opts.onResult?.(rec);
  }
  await flushTelemetry();
  return summarize(opts.tier, opts.only?.length ? opts.only : null, sha, results, notAsked.map((g) => ({ name: g.name, tier: g.tier })));
}

/**
 * Merge per-gate reports (CI runs each gate as its own step) into one
 * full-tier verdict. A gate with no report could not be looked at: exit 2.
 */
export function aggregate(reports: Report[], gates: readonly Gate[]): Report {
  const byName = new Map<string, GateRecord>();
  let sha: string | null = null;
  for (const rep of reports) {
    sha ??= rep.sha;
    for (const r of rep.results) byName.set(r.name, r);
  }
  const results = gates.map((g): GateRecord => byName.get(g.name) ?? {
    name: g.name, tier: g.tier, exit: 2, status: STATUS[2], ms: 0,
    summary: "no report for this gate: its CI step did not run or did not write one", evidence: [],
  });
  return summarize("full", null, sha, results, []);
}

// ── text rendering ───────────────────────────────────────────────────────────
export function renderText(rep: Report): string {
  const out: string[] = [];
  const asked = rep.results.length;
  const total = asked + rep.notAsked.length;
  out.push(rep.selected ? `gates ${rep.selected.join(", ")} (${asked} of ${total})` : `tier ${rep.tier}: ${asked} of ${total} gates`);
  const w = Math.max(...rep.results.map((r) => r.name.length), 4);
  for (const r of rep.results) {
    const label = r.exit === 3 ? `${r.name.padEnd(w)}  did not run: ${r.summary}` : `${r.name.padEnd(w)}  ${r.summary}`;
    out.push(`  ${r.status.padEnd(4)}  ${label}  (${(r.ms / 1000).toFixed(1)}s)`);
    if (r.exit === 1 || r.exit === 2) for (const e of r.evidence.slice(0, 30)) out.push(`          ${e}`);
  }
  if (rep.notAsked.length) {
    out.push(`not asked by this run: ${rep.notAsked.map((g) => `${g.name} (${g.tier})`).join(", ")}`);
  }
  if (rep.failed.length) {
    out.push(`verdict: FAIL — ${rep.failed.length} gate(s) failed: ${rep.failed.join(", ")}`);
  } else if (rep.allPass) {
    out.push("verdict: all gates pass");
  } else {
    const parts = [`no failures among the ${asked - rep.didNotRun.length} gate(s) that ran`];
    if (rep.didNotRun.length) parts.push(`${rep.didNotRun.length} did not run (${rep.didNotRun.join(", ")})`);
    if (rep.notAsked.length) parts.push(`${rep.notAsked.length} not asked`);
    out.push(`verdict: ${parts.join("; ")} — not a full pass`);
  }
  return out.join("\n");
}
