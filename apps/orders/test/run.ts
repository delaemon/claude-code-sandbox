/**
 * Runs one test layer with node --test and speaks the factory's exit codes:
 *   0 ran and passed · 1 ran and failed · 2 could not look · 3 did not run.
 *
 * Usage: node test/run.ts unit|contract|e2e
 *
 * Why a wrapper rather than a bare `node --test glob`:
 * - a glob that matches nothing runs zero tests and exits 0. Zero tests is
 *   reported here as exit 2, not as a pass;
 * - a layer that needs sockets, in an environment that cannot bind one, is
 *   exit 3 with a reason, not a wall of ECONNREFUSED;
 * - node --test's own non-zero codes are collapsed to 1, so nothing it does
 *   can be misread as one of the codes above.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { canBindLoopback } from "./support/ports.ts";

const APP = path.resolve(import.meta.dirname, "..");

const LAYERS: Record<string, { roots: string[]; needsPorts: boolean }> = {
  unit: { roots: ["packages", "services"], needsPorts: false },
  contract: { roots: ["test/contract"], needsPorts: true },
  e2e: { roots: ["test/e2e"], needsPorts: true },
};

function findTests(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findTests(full));
    else if (entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out.sort();
}

const layer = process.argv[2] ?? "";
const spec = LAYERS[layer];
if (!spec) {
  console.error(`usage: node test/run.ts ${Object.keys(LAYERS).join("|")}`);
  process.exit(2);
}

if (spec.needsPorts) {
  const probe = await canBindLoopback();
  if (!probe.ok) {
    console.log(`orders ${layer}: did not run — cannot bind a loopback port here (${probe.reason})`);
    process.exit(3);
  }
}

const files = spec.roots.flatMap((r) => findTests(path.join(APP, r)));
if (files.length === 0) {
  console.error(`orders ${layer}: found no *.test.ts files under ${spec.roots.join(", ")} — refusing to call that a pass`);
  process.exit(2);
}

const child = spawn(
  process.execPath,
  ["--test", "--test-reporter=spec", "--test-concurrency=1", "--test-timeout=180000", ...files],
  { cwd: APP, stdio: ["ignore", "pipe", "inherit"] },
);
let out = "";
child.stdout.on("data", (c: Buffer) => {
  out += c.toString("utf8");
  process.stdout.write(c);
});
const code: number = await new Promise((resolve) => child.on("close", (c) => resolve(c ?? 1)));

const plain = out.replace(/\x1b\[[0-9;]*m/g, "");
const count = (name: string) => Number(new RegExp(`(?:ℹ|#) ${name} (\\d+)`).exec(plain)?.[1] ?? NaN);
const tests = count("tests");
const failed = count("fail");

if (Number.isNaN(tests)) {
  console.error(`orders ${layer}: node --test printed no summary (exit ${code}) — could not look`);
  process.exit(2);
}
if (tests === 0) {
  console.error(`orders ${layer}: 0 tests ran — refusing to call that a pass`);
  process.exit(2);
}
console.log(`orders ${layer}: ${tests} tests, ${failed} failed, node --test exit ${code}`);
process.exit(code === 0 && failed === 0 ? 0 : 1);
