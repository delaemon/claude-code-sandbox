// The gates runner.
//
//   node factory/src/gates/cli.ts [--tier fast|quick|full] [--gate NAME]... [--json]
//                                 [--root DIR] [--base REF] [--timeout MS]
//   node factory/src/gates/cli.ts --list [--json]
//   node factory/src/gates/cli.ts --aggregate DIR [--json]   # merge per-gate CI reports
//   --report FILE  also write the JSON report to FILE (CI: one per gate step)
//
// Exit 0 when no asked gate failed, 1 when one did, 2 on a usage error or when
// the runner could not look. A did-not-run gate is reported, never a pass.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { findRoot, loadConfig } from "./config.ts";
import { GATES } from "./registry.ts";
import { aggregate, renderText, runGates, type Report } from "./runner.ts";
import { isTier } from "./types.ts";

function die(msg: string): never {
  process.stderr.write(`gates: ${msg}\n`);
  process.exit(2);
}

export async function main(argv: string[]): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        tier: { type: "string", default: "full" },
        gate: { type: "string", multiple: true },
        json: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        root: { type: "string" },
        base: { type: "string" },
        timeout: { type: "string" },
        aggregate: { type: "string" },
        report: { type: "string" },
      },
    }).values;
  } catch (e) {
    die((e as Error).message);
  }

  if (args.list) {
    const list = GATES.map((g) => ({ name: g.name, tier: g.tier, description: g.description }));
    process.stdout.write(args.json ? JSON.stringify(list) + "\n" : list.map((g) => `${g.tier.padEnd(5)}  ${g.name.padEnd(16)}  ${g.description}`).join("\n") + "\n");
    return 0;
  }

  if (args.aggregate) {
    const dir = path.resolve(args.aggregate);
    let reports: Report[];
    try {
      reports = fs.readdirSync(dir).filter((f) => f.endsWith(".json"))
        .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Report);
    } catch (e) {
      die(`cannot read reports from ${dir}: ${(e as Error).message}`);
    }
    const rep = aggregate(reports, GATES);
    process.stdout.write((args.json ? JSON.stringify(rep, null, 2) : renderText(rep)) + "\n");
    return rep.exit;
  }

  if (!isTier(args.tier)) die(`--tier must be fast, quick or full (got ${args.tier})`);
  const root = args.root ? path.resolve(args.root) : findRoot(process.cwd());
  if (!root) die("no factory.config.json here or above: cannot tell what to check");
  let config;
  try { config = loadConfig(root); } catch (e) { die(`factory.config.json is unreadable: ${(e as Error).message}`); }
  const timeoutMs = args.timeout ? Number(args.timeout) : undefined;
  if (timeoutMs !== undefined && !(timeoutMs > 0)) die("--timeout must be a positive number of ms");

  let rep: Report;
  try {
    rep = await runGates({
      root, config, tier: args.tier, gates: GATES, only: args.gate, baseRef: args.base, timeoutMs,
      onResult: args.json ? undefined : (r) => process.stderr.write(`  ${r.status.padEnd(4)}  ${r.name}\n`),
    });
  } catch (e) {
    die((e as Error).message);
  }
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    fs.writeFileSync(args.report, JSON.stringify(rep, null, 2) + "\n");
  }
  process.stdout.write((args.json ? JSON.stringify(rep, null, 2) : renderText(rep)) + "\n");
  return rep.exit;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => die(String(e?.stack ?? e)));
}
