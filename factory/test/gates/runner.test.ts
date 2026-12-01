import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runGates, renderText, selectGates, aggregate } from "../../src/gates/runner.ts";
import { runAppCommand } from "../../src/gates/checks/app.ts";
import { translate } from "../../src/gates/exec.ts";
import { GATES } from "../../src/gates/registry.ts";
import { ctx, fakeGate, GATES_SRC, tmpdir, write, writeConfig } from "./helpers.ts";

test("translate: only 0 passes; 2 and 3 from a command are failures, not the harness vocabulary", () => {
  assert.equal(translate({ code: 0, signal: null, output: "", timedOut: false }), 0);
  for (const code of [1, 2, 3, 127]) assert.equal(translate({ code, signal: null, output: "", timedOut: false }), 1);
  assert.equal(translate({ code: 0, signal: null, output: "", timedOut: true }), 1);
  assert.equal(translate({ code: null, signal: "SIGKILL", output: "", timedOut: false }), 1);
});

test("an app command exiting 3 is a FAIL, never a note", async () => {
  const root = tmpdir();
  const cfg = { app: { test: "echo suite died; exit 3" } };
  const r = await runAppCommand(ctx(root, cfg), "test");
  assert.equal(r.exit, 1);
  assert.match(r.evidence.join("\n"), /suite died/);

  const rep = await runGates({ root, config: cfg, tier: "full", gates: GATES, only: ["app-test"], record: false });
  assert.equal(rep.exit, 1);
  assert.deepEqual(rep.failed, ["app-test"]);
  const text = renderText(rep);
  assert.match(text, /FAIL\s+app-test/);
  assert.doesNotMatch(text, /did not run/);
});

test("app gates: a missing key or a missing app.dir is did-not-run (3)", async () => {
  const root = tmpdir();
  assert.equal((await runAppCommand(ctx(root, {}), "test")).exit, 3);
  assert.equal((await runAppCommand(ctx(root, { app: { test: "" } }), "test")).exit, 3);
  const r = await runAppCommand(ctx(root, { app: { dir: "apps/nowhere", test: "true" } }), "test");
  assert.equal(r.exit, 3);
  assert.match(r.summary, /apps\/nowhere does not exist/);
  fs.mkdirSync(path.join(root, "apps/here"), { recursive: true });
  assert.equal((await runAppCommand(ctx(root, { app: { dir: "apps/here", test: "true" } }), "test")).exit, 0);
});

test("a tier names every gate it did not ask, and never says all gates pass", async () => {
  const gates = [fakeGate("a", "fast", 0), fakeGate("b", "quick", 0), fakeGate("c", "full", 0)];
  const root = tmpdir();
  const fast = await runGates({ root, config: {}, tier: "fast", gates, record: false });
  assert.deepEqual(fast.results.map((r) => r.name), ["a"]);
  assert.deepEqual(fast.notAsked.map((g) => g.name), ["b", "c"]);
  assert.equal(fast.allPass, false);
  const text = renderText(fast);
  assert.match(text, /not asked by this run: b \(quick\), c \(full\)/);
  assert.doesNotMatch(text, /all gates pass/);

  const quick = await runGates({ root, config: {}, tier: "quick", gates, record: false });
  assert.deepEqual(quick.notAsked.map((g) => g.name), ["c"]);
  assert.doesNotMatch(renderText(quick), /all gates pass/);

  const full = await runGates({ root, config: {}, tier: "full", gates, record: false });
  assert.equal(full.allPass, true);
  assert.match(renderText(full), /verdict: all gates pass/);
});

test("full tier with a did-not-run gate is not 'all gates pass', but exits 0", async () => {
  const gates = [fakeGate("a", "fast", 0), fakeGate("m", "full", 3)];
  const rep = await runGates({ root: tmpdir(), config: {}, tier: "full", gates, record: false });
  assert.equal(rep.allPass, false);
  assert.equal(rep.exit, 0);
  assert.deepEqual(rep.didNotRun, ["m"]);
  const text = renderText(rep);
  assert.match(text, /note\s+m\s+did not run/);
  assert.doesNotMatch(text, /verdict: all gates pass/);
});

test("exit 2 fails, and a gate that throws could not look (2)", async () => {
  const boom = { name: "boom", tier: "fast" as const, description: "", run: async () => { throw new Error("kaboom"); } };
  const rep = await runGates({ root: tmpdir(), config: {}, tier: "fast", gates: [fakeGate("x", "fast", 2), boom], record: false });
  assert.deepEqual(rep.results.map((r) => r.exit), [2, 2]);
  assert.equal(rep.exit, 1);
  assert.match(rep.results[1].summary, /kaboom/);
});

test("--gate selection never claims all gates pass, and unknown names are refused", async () => {
  const gates = [fakeGate("a", "fast", 0), fakeGate("b", "full", 0)];
  const rep = await runGates({ root: tmpdir(), config: {}, tier: "full", gates, only: ["a", "b"], record: false });
  assert.equal(rep.allPass, false);
  assert.deepEqual(selectGates(gates, "full", ["zzz"]).unknown, ["zzz"]);
  await assert.rejects(runGates({ root: tmpdir(), config: {}, tier: "full", gates, only: ["zzz"], record: false }));
});

test("each gate run appends {ts,gate,tier,exit,ms,sha} to .factory/gate-results.jsonl", async () => {
  const root = tmpdir();
  await runGates({ root, config: {}, tier: "quick", gates: [fakeGate("a", "fast", 0), fakeGate("b", "quick", 1)] });
  const lines = fs.readFileSync(path.join(root, ".factory/gate-results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(Object.keys(lines[0]).sort(), ["exit", "gate", "ms", "sha", "tier", "ts"]);
  assert.deepEqual(lines.map((l) => [l.gate, l.tier, l.exit]), [["a", "quick", 0], ["b", "quick", 1]]);
});

test("aggregate: a gate with no CI report is a failure, not a skip", () => {
  const gates = [fakeGate("a", "fast", 0), fakeGate("b", "full", 0)];
  const partial = { tier: "full" as const, selected: ["a"], sha: null, notAsked: [], failed: [], didNotRun: [], allPass: false, exit: 0 as const,
    results: [{ name: "a", tier: "fast" as const, exit: 0 as const, status: "ok", ms: 1, summary: "", evidence: [] }] };
  const rep = aggregate([partial], gates);
  assert.equal(rep.exit, 1);
  assert.deepEqual(rep.failed, ["b"]);
  const both = aggregate([partial, { ...partial, results: [{ ...partial.results[0], name: "b", tier: "full" as const }] }], gates);
  assert.equal(both.allPass, true);
});

test("cli: process exit and text agree — app command exit 3 makes the CLI exit 1", () => {
  const root = tmpdir();
  writeConfig(root, { app: { test: "exit 3" } });
  write(root, "x.txt", "");
  const r = spawnSync(process.execPath, [path.join(GATES_SRC, "cli.ts"), "--root", root, "--gate", "app-test"], {
    encoding: "utf8", env: { ...process.env, SFF_TELEMETRY: "off" },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL\s+app-test/);
  const ok = spawnSync(process.execPath, [path.join(GATES_SRC, "cli.ts"), "--root", root, "--gate", "app-e2e", "--json"], {
    encoding: "utf8", env: { ...process.env, SFF_TELEMETRY: "off" },
  });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).results[0].exit, 3);
});
