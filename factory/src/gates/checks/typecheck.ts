// Root typecheck: `tsc --noEmit -p .` against the repository's tsconfig.
import fs from "node:fs";
import path from "node:path";
import { run, translate, tail, describeExit } from "../exec.ts";
import type { Gate } from "../types.ts";

export const typecheck: Gate = {
  name: "typecheck",
  tier: "fast",
  description: "the repository typechecks (tsc --noEmit -p .)",
  async run(ctx) {
    if (!fs.existsSync(path.join(ctx.root, "tsconfig.json"))) {
      return { exit: 3, summary: "no tsconfig.json at the root", evidence: [] };
    }
    const tsc = path.join(ctx.root, "node_modules", "typescript", "bin", "tsc");
    if (!fs.existsSync(tsc)) {
      // Configured but cannot look: a missing compiler is not a clean compile.
      return { exit: 2, summary: "typescript is not installed (run npm ci)", evidence: [] };
    }
    const out = await run(process.execPath, [tsc, "--noEmit", "-p", "."], ctx.root, ctx.timeoutMs);
    const exit = translate(out);
    const errors = out.output.split("\n").filter((l) => /error TS\d+/.test(l));
    return {
      exit,
      summary: exit === 0 ? "no type errors" : `${errors.length || "?"} type error(s) (${describeExit(out)})`,
      evidence: exit === 0 ? [] : errors.length ? errors.slice(0, 50) : tail(out.output),
    };
  },
};
