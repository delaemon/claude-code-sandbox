// Does CI run every gate the runner knows?
//
// The runner and .github/workflows/ci.yml are two lists of the same questions,
// and a gate added to one and not the other errors nowhere. Matched on the
// command a step runs (`--gate <name>`), not on step names: a name is a label,
// the command is what actually executes. Commented-out lines do not count.
import fs from "node:fs";
import path from "node:path";
import type { Gate } from "../types.ts";

export const WORKFLOW = path.join(".github", "workflows", "ci.yml");

/** Gate names invoked with `--gate <name>` on non-comment lines. */
export function gatesInWorkflow(text: string): Set<string> {
  const found = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.replace(/(^|\s)#.*$/, "");
    for (const m of line.matchAll(/--gate[= ]+([a-z0-9][a-z0-9-]*)/g)) found.add(m[1]);
  }
  return found;
}

export const ciParity: Gate = {
  name: "ci-parity",
  tier: "fast",
  description: "CI runs every gate the runner knows as its own step",
  async run(ctx) {
    const file = path.join(ctx.root, WORKFLOW);
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); } catch {
      return { exit: 2, summary: `no workflow at ${WORKFLOW}: half the comparison is missing`, evidence: [] };
    }
    const inCi = gatesInWorkflow(text);
    const known = ctx.allGates.map((g) => g.name);
    const missing = known.filter((n) => !inCi.has(n));
    const unknown = [...inCi].filter((n) => !known.includes(n));
    const evidence = [
      ...missing.map((n) => `missing: CI has no step running --gate ${n}`),
      ...unknown.map((n) => `unknown: CI runs --gate ${n}, which the runner does not know`),
    ];
    if (missing.length || unknown.length) {
      return { exit: 1, summary: `${missing.length} gate(s) without a CI step, ${unknown.length} unknown`, evidence };
    }
    return { exit: 0, summary: `all ${known.length} gates have a CI step`, evidence: [] };
  },
};
