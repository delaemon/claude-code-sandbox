// Turn a gate report into a work order: what broke, what it means, what to do,
// in the order that fixes causes before symptoms.
//
//   node factory/src/gates/autopilot.ts [--from report.json] [--tier fast|quick|full] [--json]
//
// Without --from it runs the gates (`cli.ts --json`) itself. Exit 0 when there
// is nothing to do, 1 when there is, 2 when it could not look.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import type { Report } from "./runner.ts";

interface Known { gate: string; means: string; next: string; pick: RegExp }

/**
 * Cause-first. A failure earlier here can make every failure after it
 * meaningless, so the first item is the one to fix — not whichever ran first.
 */
export const KNOWN: Known[] = [
  { gate: "secrets", means: "a credential is about to be (or has been) committed", next: "unstage/remove it and rotate the key — a pushed key is a leaked key", pick: /:\d+:|env file/ },
  { gate: "typecheck", means: "the repository does not compile", next: "fix the type errors first: every result below was produced against code that does not build", pick: /error TS\d+/ },
  { gate: "app-typecheck", means: "the application does not compile", next: "fix the type errors before reading any app test result", pick: /error TS\d+|error/i },
  { gate: "boundary", means: "a clock or random source escaped into pure code", next: "take it as an argument, or move it into a *.shell.ts / main.ts file — file:line is listed", pick: /:\d+:/ },
  { gate: "factory-tests", means: "the factory's own suite is failing", next: "fix the failing assertions, or the code they are right about", pick: /^\s*not ok\b|AssertionError|# fail/ },
  { gate: "app-test", means: "the application's unit suite is failing", next: "fix the failing assertions, or the code they are right about", pick: /not ok|✖|FAIL|AssertionError|# fail/ },
  { gate: "app-contract", means: "the application breaks a contract its consumers rely on", next: "restore the contract, or version it — do not edit the contract test to match", pick: /not ok|✖|FAIL|AssertionError|# fail/ },
  { gate: "app-e2e", means: "the running system misbehaves end to end", next: "reproduce the failing scenario locally; unit tests did not see this", pick: /not ok|✖|FAIL|AssertionError|# fail/ },
  { gate: "app-load", means: "the application misses its load budget", next: "find the regression in the latency/throughput numbers above", pick: /p\d\d|latency|throughput|FAIL|not ok/i },
  { gate: "mutation", means: "the suite would not notice a real bug", next: "a SURVIVED mutant names a claim nothing asserts: add the assertion, do not delete the mutant", pick: /^\s*(SURVIVED|BROKEN|MISS)\b/ },
  { gate: "ci-parity", means: "CI does not ask a question the runner asks", next: "add a `--gate <name>` step to .github/workflows/ci.yml", pick: /missing:|unknown:/ },
  { gate: "guard-weakening", means: "a guard is weaker than on the base branch", next: "restore the guard; if the weakening is intended, it needs a human's approval", pick: /removed|loosened|widened|no longer|now allows/ },
];

export interface WorkItem {
  gate: string;
  exit: number;
  summary: string;
  means: string;
  next: string;
  evidence: string[];
}

export interface WorkOrder {
  tier: string;
  items: WorkItem[];
  didNotRun: string[];
  notAsked: string[];
  exit: 0 | 1 | 2;
}

export function workOrder(rep: Report): WorkOrder {
  if (!rep || !Array.isArray(rep.results) || rep.results.length === 0) {
    return { tier: rep?.tier ?? "?", items: [], didNotRun: [], notAsked: [], exit: 2 };
  }
  const rank = (name: string) => {
    const i = KNOWN.findIndex((k) => k.gate === name);
    return i === -1 ? KNOWN.length : i;
  };
  const failing = rep.results.filter((r) => r.exit === 1 || r.exit === 2).sort((a, b) => rank(a.name) - rank(b.name));
  const items = failing.map((r): WorkItem => {
    const k = KNOWN.find((x) => x.gate === r.name);
    const picked = k ? r.evidence.filter((l) => k.pick.test(l)) : [];
    return {
      gate: r.name,
      exit: r.exit,
      summary: r.summary,
      means: r.exit === 2 ? "the gate could not look — treat as a failure, not a skip" : k?.means ?? "an unrecognised gate failed",
      next: k?.next ?? "read the evidence below",
      // Unknown shape is not a reason to say nothing: fall back to the tail.
      evidence: (picked.length ? picked : r.evidence.slice(-10)).slice(0, 20),
    };
  });
  return {
    tier: rep.tier,
    items,
    didNotRun: rep.results.filter((r) => r.exit === 3).map((r) => `${r.name}: ${r.summary}`),
    notAsked: rep.notAsked.map((g) => g.name),
    exit: items.length ? 1 : 0,
  };
}

export function renderWorkOrder(wo: WorkOrder): string {
  const out: string[] = [];
  if (wo.exit === 2) return "autopilot: the report lists no gates — refusing to call that green";
  if (!wo.items.length) out.push(`nothing to fix in tier ${wo.tier}.`);
  wo.items.forEach((it, i) => {
    out.push(`${i + 1}. ${it.gate} — ${it.summary}`);
    out.push(`   means: ${it.means}`);
    out.push(`   next:  ${it.next}`);
    for (const e of it.evidence) out.push(`     | ${e}`);
  });
  if (wo.didNotRun.length) out.push(`did not run (not a pass): ${wo.didNotRun.join("; ")}`);
  if (wo.notAsked.length) out.push(`not asked by this tier: ${wo.notAsked.join(", ")}`);
  return out.join("\n");
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: {
    from: { type: "string" }, tier: { type: "string", default: "quick" }, json: { type: "boolean", default: false },
  } });
  let rep: Report;
  if (values.from) {
    try { rep = JSON.parse(fs.readFileSync(values.from, "utf8")); } catch (e) {
      process.stderr.write(`autopilot: cannot read a report from ${values.from}: ${(e as Error).message}\n`);
      return 2;
    }
  } else {
    const cli = path.join(import.meta.dirname!, "cli.ts");
    const r = spawnSync(process.execPath, [cli, "--tier", values.tier!, "--json"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    try { rep = JSON.parse(r.stdout); } catch {
      process.stderr.write(`autopilot: the gates produced nothing parseable:\n${(r.stderr || r.stdout || "").split("\n").slice(-15).join("\n")}\n`);
      return 2;
    }
  }
  const wo = workOrder(rep);
  process.stdout.write((values.json ? JSON.stringify(wo, null, 2) : renderWorkOrder(wo)) + "\n");
  return wo.exit;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
