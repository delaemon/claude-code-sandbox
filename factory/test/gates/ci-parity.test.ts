import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ciParity, gatesInWorkflow } from "../../src/gates/checks/ci-parity.ts";
import { ctx, GATES_SRC, tmpdir, write } from "./helpers.ts";

const REAL = fs.readFileSync(path.resolve(GATES_SRC, "../../../.github/workflows/ci.yml"), "utf8");

test("the real ci.yml has a step for every gate", async () => {
  const root = tmpdir();
  write(root, ".github/workflows/ci.yml", REAL);
  const r = await ciParity.run(ctx(root, {}));
  assert.equal(r.exit, 0, r.evidence.join("\n"));
});

test("a removed step is caught, by gate name", async () => {
  const root = tmpdir();
  const lines = REAL.split("\n");
  const i = lines.findIndex((l) => l.includes("--gate mutation"));
  assert.ok(i > 0);
  write(root, ".github/workflows/ci.yml", [...lines.slice(0, i - 2), ...lines.slice(i + 1)].join("\n"));
  const r = await ciParity.run(ctx(root, {}));
  assert.equal(r.exit, 1);
  assert.deepEqual(r.evidence, ["missing: CI has no step running --gate mutation"]);
});

test("a commented-out step does not count; a missing workflow could not look (2)", async () => {
  const root = tmpdir();
  write(root, ".github/workflows/ci.yml", REAL.replace("run: node factory/src/gates/cli.ts --gate secrets", "# run: node factory/src/gates/cli.ts --gate secrets"));
  assert.equal((await ciParity.run(ctx(root, {}))).exit, 1);
  assert.equal((await ciParity.run(ctx(tmpdir(), {}))).exit, 2);
  assert.deepEqual([...gatesInWorkflow("run: x --gate a-b # --gate c\n  # --gate d")], ["a-b"]);
});
