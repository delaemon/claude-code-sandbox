import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { guardWeakening, effectivePermissions, comparePermissions } from "../../src/gates/checks/guard-weakening.ts";
import { GATES } from "../../src/gates/registry.ts";
import { findRoot } from "../../src/gates/config.ts";
import type { FactoryConfig } from "../../src/gates/types.ts";
import { ctx, fakeGate, GATES_SRC, git, gitInit, tmpdir, write, writeConfig } from "./helpers.ts";

const BASE: FactoryConfig = {
  git: { baseBranch: "main" },
  app: { test: "npm test", testReportsFailures: "# fail [1-9]", mutants: [
    { name: "m1", file: "a.ts", find: "x", replace: "y" },
    { name: "m2", file: "b.ts", find: "p", replace: "q" },
  ] },
  boundary: { pureGlobs: ["core"], forbidden: ["Date.now"], allowedFileSuffixes: [".shell.ts"] },
  autonomy: { autoMerge: false, maxAttempts: 3, askBelowConfidence: 0.5 },
};

const WF = `name: x
on: push
permissions:
  contents: read
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - run: echo
  b:
    permissions:
      issues: write
    runs-on: ubuntu-latest
`;

// A repo whose base commit carries the real gates runner at the same relative
// path, so the gate can ask the base's runner which gates it knew.
function repo(): string {
  const root = tmpdir("guard-");
  gitInit(root);
  const rel = path.relative(findRoot(GATES_SRC)!, GATES_SRC);
  fs.cpSync(GATES_SRC, path.join(root, rel), { recursive: true });
  writeConfig(root, BASE);
  write(root, ".github/workflows/ci.yml", WF);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}

const clone = (c: FactoryConfig): FactoryConfig => JSON.parse(JSON.stringify(c));

test("unchanged: passes", async () => {
  const root = repo();
  const r = await guardWeakening.run(ctx(root, BASE, { baseRef: "main" }));
  assert.equal(r.exit, 0, r.evidence.join("\n"));
});

test("a removed mutant fails", async () => {
  const root = repo();
  const cur = clone(BASE);
  cur.app!.mutants = cur.app!.mutants!.slice(0, 1);
  const r = await guardWeakening.run(ctx(root, cur, { baseRef: "main" }));
  assert.equal(r.exit, 1);
  assert.ok(r.evidence.some((e) => /mutant removed or altered: m2/.test(e)), r.evidence.join("\n"));
});

test("an added gate and an added mutant never fail", async () => {
  const root = repo();
  const cur = clone(BASE);
  cur.app!.mutants!.push({ name: "m3", file: "c.ts", find: "1", replace: "2" });
  const r = await guardWeakening.run(ctx(root, cur, { baseRef: "main", allGates: [...GATES, fakeGate("brand-new", "fast", 0)] }));
  assert.equal(r.exit, 0, r.evidence.join("\n"));
  assert.ok(r.evidence.includes("gate added: brand-new"));
  assert.ok(r.evidence.includes("mutant added: m3"));
});

test("a removed gate fails (the base's runner is asked, not its source grepped)", async () => {
  const root = repo();
  const r = await guardWeakening.run(ctx(root, BASE, { baseRef: "main", allGates: GATES.filter((g) => g.name !== "boundary") }));
  assert.equal(r.exit, 1);
  assert.ok(r.evidence.includes("gate removed: boundary"), r.evidence.join("\n"));
});

test("loosened autonomy and a shrunk boundary fail", async () => {
  const root = repo();
  const cur = clone(BASE);
  cur.autonomy = { autoMerge: true, maxAttempts: 5, askBelowConfidence: 0.2 };
  cur.boundary!.forbidden = [];
  const r = await guardWeakening.run(ctx(root, cur, { baseRef: "main" }));
  assert.equal(r.exit, 1);
  const ev = r.evidence.join("\n");
  for (const s of ["autoMerge loosened", "maxAttempts loosened", "askBelowConfidence loosened", "forbidden no longer lists Date.now"]) assert.match(ev, new RegExp(s));
});

test("widened workflow permissions fail; a rewrite with the same effective permissions passes", async () => {
  const root = repo();
  write(root, ".github/workflows/ci.yml", WF.replace("  contents: read\n", "  contents: write\n"));
  const r = await guardWeakening.run(ctx(root, BASE, { baseRef: "main" }));
  assert.equal(r.exit, 1);
  assert.ok(r.evidence.some((e) => /job a: contents widened read → write/.test(e)), r.evidence.join("\n"));

  // Same effective state, different text: top-level block moved onto the job.
  const rewritten = WF.replace("permissions:\n  contents: read\n", "").replace("  a:\n", "  a:\n    permissions: { contents: read }\n")
    .replace("      issues: write\n", "      issues: write\n");
  assert.deepEqual(comparePermissions("ci.yml", WF, rewritten), []);
  // Dropping the top-level block leaves job a on the repo default: widened.
  assert.ok(comparePermissions("ci.yml", WF, WF.replace("permissions:\n  contents: read\n", "")).length > 0);
});

test("effectivePermissions: write-all, read-all, {} and inheritance", () => {
  const p = effectivePermissions("permissions: read-all\njobs:\n  a:\n    runs-on: x\n  b:\n    permissions: write-all\n  c:\n    permissions: {}\n");
  assert.deepEqual(p.get("a"), { "*": 1 });
  assert.deepEqual(p.get("b"), { "*": 2 });
  assert.deepEqual(p.get("c"), { "*": 0 });
});

test("no base ref: did not run (3), never a pass", async () => {
  const root = repo();
  const r = await guardWeakening.run(ctx(root, BASE, { baseRef: "nope" }));
  assert.equal(r.exit, 3);
});
