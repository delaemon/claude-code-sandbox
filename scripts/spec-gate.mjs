// Is every requirement attached to something that ran, and did it ask anything?
//
// `spec/*.spec.json` names, for each requirement, the schemas it constrains and
// the properties that hold when it is met. This runs the application's property
// command and compares what the spec claims against what the run actually did.
//
// Both directions, because only one of them is ever remembered:
//
//   a requirement whose property did not run   -- a wish with an identifier
//   a property no requirement names            -- a test whose reason is lost
//
// And then the part that makes it a check rather than a bookkeeping exercise: a
// property that ran **zero cases** is green in every property-based testing
// library there is. An empty generator, a filter nothing survives, a run count
// someone set to 0 while debugging -- the law is never evaluated and the suite
// says nothing. Same for a schema: one that accepts everything validates
// everything you hand it. So the report carries case counts and rejection
// counts, and this refuses both vacuities by name.
//
// The report is deleted before the run and required afterwards. Reading a
// report left over from an earlier run is ledger row 32 -- a gate that reported
// on a build made before the change under test -- and an absent report is a
// failure here, never "nothing changed".
//
// Exit 0 when the spec holds, 1 when it does not, 2 when it could not look,
// 3 when no spec or no application is configured.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO, load } from "./config.mjs";

const cfg = load();
const spec = cfg.spec ?? {};

if (!spec.dir) {
  console.error("harness.config.json has no `spec.dir`, so there is no specification");
  console.error("to check the run against. Reporting this as did-not-run rather than");
  console.error("as a pass: a requirement nothing executes is exactly what this gate is for.");
  process.exit(3);
}
if (!cfg.app?.dir) {
  console.error("`spec.dir` is set and `app.dir` is not, so there is nothing to run the");
  console.error("properties against. Reporting did-not-run.");
  process.exit(3);
}

const specDir = path.join(REPO, spec.dir);
const appDir = path.join(REPO, cfg.app.dir);
const command = spec.properties;
const reportPath = path.join(REPO, spec.report ?? "audit_log/.spec-report.json");
const minCases = spec.minCases ?? 50;

const stop = (code, ...lines) => {
  for (const line of lines) console.error(line);
  process.exit(code);
};

if (!command) stop(2, "`spec.dir` is set but `spec.properties` names no command to run.");
if (!fs.existsSync(specDir)) stop(2, `harness.config.json names spec.dir "${spec.dir}", which does not exist.`);

// ── the specification ───────────────────────────────────────────────────────
const specFiles = fs.readdirSync(specDir).filter((f) => f.endsWith(".spec.json")).sort();
if (specFiles.length === 0) {
  stop(2, `No *.spec.json in ${spec.dir}/. Refusing to report that every requirement is`,
          "covered when there are no requirements to cover.");
}

const requirements = [];
for (const file of specFiles) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(specDir, file), "utf8"));
  } catch (e) {
    stop(2, `${spec.dir}/${file} is not valid JSON: ${e.message}`);
  }
  for (const requirement of parsed.requirements ?? []) {
    requirements.push({ ...requirement, file });
  }
}

if (requirements.length === 0) {
  stop(2, `No requirements in ${spec.dir}/. A specification with nothing in it cannot fail,`,
          "which is not the same as a specification that holds.");
}

// ── run the properties ──────────────────────────────────────────────────────
//
// Deleted first, so an absent report means the run did not write one rather
// than meaning the last run's numbers.
try {
  fs.rmSync(reportPath, { force: true });
} catch (e) {
  stop(2, `Could not clear ${path.relative(REPO, reportPath)}: ${e.message}`);
}
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const run = spawnSync("bash", ["-c", command], {
  cwd: appDir,
  encoding: "utf8",
  env: { ...process.env, SPEC_REPORT: reportPath },
  maxBuffer: 64 * 1024 * 1024,
});

if (run.error) stop(2, `Could not run \`${command}\` in ${cfg.app.dir}: ${run.error.message}`);

const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;

if (!fs.existsSync(reportPath)) {
  // Exit code alone would let a suite that collected nothing -- a renamed file,
  // a bad glob -- report a pass. What is asked for here is the record of what
  // ran, and there is none.
  stop(1,
    `\`${command}\` wrote no report to ${path.relative(REPO, reportPath)}.`,
    `It exited ${run.status}. A run that recorded nothing is not a run that passed:`,
    "the properties may not have been collected at all.",
    "",
    output.split("\n").slice(-25).join("\n"));
}

let report;
try {
  report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
} catch (e) {
  stop(2, `${path.relative(REPO, reportPath)} is not valid JSON: ${e.message}`);
}

const ranProperties = new Map((report.properties ?? []).map((p) => [p.name, p]));
const ranSchemas = new Map((report.schemas ?? []).map((s) => [s.name, s]));

// ── compare ─────────────────────────────────────────────────────────────────
const failures = [];
const seenIds = new Set();
const named = { properties: new Set(), schemas: new Set() };

for (const requirement of requirements) {
  const id = requirement.id;
  const where = `${requirement.file}`;

  if (!id) {
    failures.push(`${where}: a requirement with no id. The properties refer to these by id.`);
    continue;
  }
  if (seenIds.has(id)) failures.push(`${where}: ${id} appears twice.`);
  seenIds.add(id);

  for (const field of ["requirement", "spec"]) {
    if (typeof requirement[field] !== "string" || requirement[field].trim() === "") {
      failures.push(`${id}: \`${field}\` is empty. Both are kept because the gap between what`
        + " was asked for and what was implemented is where the damage happens.");
    }
  }

  const properties = requirement.properties ?? [];
  if (properties.length === 0) {
    failures.push(`${id}: names no property. A requirement nothing executes is a wish with an id.`);
  }

  for (const name of properties) {
    named.properties.add(name);
    const ran = ranProperties.get(name);
    if (!ran) {
      failures.push(`${id}: property "${name}" did not run. The requirement is not covered by anything.`);
      continue;
    }
    if (ran.outcome !== "held") {
      failures.push(`${id}: property "${name}" was falsified after ${ran.cases} case(s), seed ${ran.seed}.`);
      continue;
    }
    if (!Number.isInteger(ran.cases) || ran.cases < minCases) {
      failures.push(
        `${id}: property "${name}" evaluated ${ran.cases} case(s), and the floor is ${minCases}. `
        + "A law tested on nothing is green in every library there is.");
    }
  }

  for (const name of requirement.schemas ?? []) {
    named.schemas.add(name);
    const ran = ranSchemas.get(name);
    if (!ran) {
      failures.push(`${id}: schema "${name}" was not exercised by the run.`);
      continue;
    }
    if (!Number.isInteger(ran.rejections) || ran.rejections < 1) {
      failures.push(
        `${id}: schema "${name}" refused nothing in ${ran.cases} case(s). `
        + "A validator that accepts everything passes every round-trip test ever written.");
    }
    if (!Number.isInteger(ran.cases) || ran.cases < minCases) {
      failures.push(`${id}: schema "${name}" was checked on ${ran.cases} case(s), and the floor is ${minCases}.`);
    }
  }
}

// The inverse. A property with no requirement behind it is not a bonus: it is a
// test whose reason for existing leaves with whoever wrote it, and the first
// one deleted when it becomes inconvenient.
for (const name of ranProperties.keys()) {
  if (!named.properties.has(name)) {
    failures.push(`property "${name}" ran, and no requirement in ${spec.dir}/ names it.`);
  }
}
for (const name of ranSchemas.keys()) {
  if (!named.schemas.has(name)) {
    failures.push(`schema "${name}" was exercised, and no requirement in ${spec.dir}/ names it.`);
  }
}

// A suite that failed for some reason this gate did not model still failed.
if (run.status !== 0 && failures.length === 0) {
  failures.push(`\`${command}\` exited ${run.status} with every requirement covered. `
    + "Something failed that this gate does not model; the output is below.");
}

// ── say what happened ───────────────────────────────────────────────────────
if (failures.length > 0) {
  console.error("");
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error("");
  if (run.status !== 0) console.error(output.split("\n").slice(-25).join("\n"));
  process.exit(1);
}

const cases = [...ranProperties.values()].reduce((sum, p) => sum + p.cases, 0);
const rejections = [...ranSchemas.values()].reduce((sum, s) => sum + s.rejections, 0);
console.log(`  ok    ${requirements.length} requirements, every one traced to a property that ran`);
console.log(`  ok    ${ranProperties.size} properties held over ${cases} generated cases, seed ${report.seed}`);
console.log(`  ok    ${ranSchemas.size} schemas validated their own values and refused ${rejections} they must`);
