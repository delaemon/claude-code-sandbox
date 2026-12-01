import { test } from "node:test";
import assert from "node:assert/strict";
import { boundary, stripComments } from "../../src/gates/checks/boundary.ts";
import type { FactoryConfig } from "../../src/gates/types.ts";
import { ctx, tmpdir, write } from "./helpers.ts";

const cfg: FactoryConfig = {
  boundary: { pureGlobs: ["pkg/pure", "pkg/missing"], forbidden: ["Date.now", "Math.random", "setTimeout"], allowedFileSuffixes: [".shell.ts", "main.ts"] },
};

test("a planted Date.now in a pure dir fails with file:line", async () => {
  const root = tmpdir("boundary-");
  write(root, "pkg/pure/ok.ts", "export const f = (clock: () => number) => clock();\n");
  write(root, "pkg/pure/deep/bad.ts", "export const g = 1;\nexport const now = () => Date.now();\n");
  const r = await boundary.run(ctx(root, cfg));
  assert.equal(r.exit, 1);
  assert.ok(r.evidence.some((e) => e.startsWith("pkg/pure/deep/bad.ts:2: Date.now")), r.evidence.join("\n"));
});

test("allowed suffixes, comments and non-pure dirs are clean", async () => {
  const root = tmpdir("boundary-");
  write(root, "pkg/pure/clock.shell.ts", "export const now = () => Date.now();\n");
  write(root, "pkg/pure/main.ts", "setTimeout(() => {}, 1);\n");
  write(root, "pkg/pure/doc.ts", "// never call Date.now here\n/* Math.random */ export const s = 'http://x';\n");
  write(root, "pkg/impure/x.ts", "Math.random();\n");
  const r = await boundary.run(ctx(root, cfg));
  assert.equal(r.exit, 0, r.evidence.join("\n"));
});

test("unconfigured or empty pure dirs did not run (3)", async () => {
  assert.equal((await boundary.run(ctx(tmpdir(), {}))).exit, 3);
  assert.equal((await boundary.run(ctx(tmpdir(), cfg))).exit, 3);
});

test("stripComments keeps strings and line numbers", () => {
  const s = stripComments("a // x\n'//not' /* y\nz */ b");
  assert.equal(s.split("\n").length, 3);
  assert.match(s, /'\/\/not'/);
  assert.doesNotMatch(s, /[xyz]/);
});
