// The factory's own suite: node --test over factory/test.
import fs from "node:fs";
import path from "node:path";
import { run, translate, tail, describeExit, stripAnsi } from "../exec.ts";
import type { Gate } from "../types.ts";

const TEST_GLOB = "factory/test/**/*.test.ts";

export const factoryTests: Gate = {
  name: "factory-tests",
  tier: "quick",
  description: "the factory's own test suite passes",
  async run(ctx) {
    if (!fs.existsSync(path.join(ctx.root, "factory", "test"))) {
      return { exit: 3, summary: "no factory/test directory", evidence: [] };
    }
    const out = await run(
      process.execPath,
      ["--test", "--test-reporter=tap", TEST_GLOB],
      ctx.root,
      ctx.timeoutMs,
      // Keep a nested run from re-entering the runner or writing results.
      { ...process.env, FACTORY_GATES_NESTED: "1" },
    );
    const plain = stripAnsi(out.output);
    const tests = Number(/^# tests (\d+)/m.exec(plain)?.[1] ?? NaN);
    const fail = Number(/^# fail (\d+)/m.exec(plain)?.[1] ?? NaN);
    const exit = translate(out);
    if (exit === 0 && tests === 0) {
      // Zero tests run is not zero tests failing.
      return { exit: 3, summary: "the suite ran no tests", evidence: tail(plain, 5) };
    }
    const failing = plain.split("\n").filter((l) => /^\s*not ok\b/.test(l));
    return {
      exit,
      summary: exit === 0 ? `${tests} tests passed` : `${Number.isNaN(fail) ? "?" : fail} failed of ${Number.isNaN(tests) ? "?" : tests} (${describeExit(out)})`,
      evidence: exit === 0 ? [] : [...failing.slice(0, 30), ...tail(plain, 15)],
    };
  },
};
