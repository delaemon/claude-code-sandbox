// otelcol-contrib cannot run in CI here, so this checks the one thing that
// would silently lose data: that the files it writes are files flatten reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { rawFiles } from "../../src/telemetry/flatten.ts";
import { tempDir } from "./helpers.ts";

const infra = (f: string) => readFileSync(new URL(`../../../infra/${f}`, import.meta.url), "utf8");

test("otelcol file exporters write JSON to files flatten picks up, one per signal", () => {
  const yaml = infra("otelcol.yaml");
  const paths = [...yaml.matchAll(/^\s+path:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  assert.equal(paths.length, 3);
  assert.equal([...yaml.matchAll(/^\s+format:\s*json\s*$/gm)].length, 3, "every file exporter writes JSON");
  const dir = tempDir();
  // A rotated backup as otelcol names it must be read too.
  const names = [...paths.map((p) => basename(p)), "traces-2026-12-01T10-00-00.000.jsonl"];
  for (const n of names) writeFileSync(join(dir, n), "");
  assert.deepEqual(rawFiles(dir).map((f) => basename(f)).sort(), [...names].sort());
  for (const sig of ["traces", "metrics", "logs"]) {
    assert.match(yaml, new RegExp(`^    ${sig}:\\n      receivers: \\[otlp\\]`, "m"), `${sig} pipeline`);
  }
  const mount = paths.map((p) => p.slice(0, p.lastIndexOf("/")));
  assert.ok(mount.every((m) => m === mount[0]));
  assert.match(infra("docker-compose.yml"), new RegExp(`:${mount[0]}\\s*$`, "m"), "compose mounts the dir otelcol writes to");
});
