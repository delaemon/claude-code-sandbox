// Is any guard weaker than on the base branch?
//
// Compares *effective state*, never diff lines: "is this mutant still applied?",
// "what token permissions does this job actually get?", "which gates does the
// base's runner know?". A rewrite that keeps every protection passes; a guard
// hollowed out in place fails. Additions never fail — the asymmetry is the
// design, because a check that fires on every change to these files is ignored.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../exec.ts";
import { CONFIG_FILE, findRoot } from "../config.ts";
import type { FactoryConfig, Gate, GateContext, Mutant } from "../types.ts";

// ── git ────────────────────────────────────────────────────────────────────
async function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const r = await run("git", args, root, 60_000);
  return { ok: r.code === 0, out: r.output };
}

async function resolveBase(ctx: GateContext): Promise<string | null> {
  const b = ctx.baseRef ?? ctx.config.git?.baseBranch ?? "main";
  for (const cand of ctx.baseRef ? [b] : [`origin/${b}`, b]) {
    if ((await git(ctx.root, ["rev-parse", "--verify", "--quiet", `${cand}^{commit}`])).ok) return cand;
  }
  return null;
}

async function showAt(root: string, ref: string, file: string): Promise<string | null> {
  const r = await run("git", ["show", `${ref}:${file}`], root, 60_000);
  return r.code === 0 ? r.output : null;
}

// ── gates the base knew ──────────────────────────────────────────────────────
/** Run the base's own runner with --list: the effective gate set, not a regex over its source. */
async function baseGates(root: string, ref: string): Promise<{ names: Map<string, string> } | { error: string }> {
  // Where the runner lives inside its own repository — derived, not hardcoded.
  const gatesDir = path.resolve(import.meta.dirname!, "..");
  const ownRoot = findRoot(gatesDir) ?? path.resolve(gatesDir, "../../..");
  const dir = path.relative(ownRoot, gatesDir).split(path.sep).join("/");
  const ls = await git(root, ["ls-tree", "-r", "--name-only", ref, "--", dir]);
  if (!ls.ok) return { error: `git ls-tree failed: ${ls.out.trim()}` };
  const files = ls.out.split("\n").filter(Boolean);
  if (!files.includes(`${dir}/cli.ts`)) return { names: new Map() }; // base had no runner
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-base-gates-"));
  try {
    for (const f of files) {
      const body = await run("git", ["show", `${ref}:${f}`], root, 60_000);
      if (body.code !== 0) return { error: `cannot read ${f} at ${ref}` };
      fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
      fs.writeFileSync(path.join(tmp, f), body.output);
    }
    const r = await run(process.execPath, [path.join(tmp, dir, "cli.ts"), "--list", "--json"], tmp, 60_000);
    if (r.code !== 0) return { error: `the base's runner could not list its gates: ${r.output.trim().slice(0, 300)}` };
    const list = JSON.parse(r.output) as { name: string; tier: string }[];
    return { names: new Map(list.map((g) => [g.name, g.tier])) };
  } catch (e) {
    return { error: `could not list the base's gates: ${(e as Error).message}` };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ── config ─────────────────────────────────────────────────────────────────
const mutantKey = (m: Mutant) => `${m.file}\u0000${m.find}\u0000${m.replace}`;
const APP_KEYS = ["typecheck", "test", "contract", "e2e", "load"];
const TIER_RANK: Record<string, number> = { fast: 0, quick: 1, full: 2 };

export function compareConfig(base: FactoryConfig, cur: FactoryConfig): { weaker: string[]; notes: string[] } {
  const weaker: string[] = [];
  const notes: string[] = [];

  const curMutants = new Set((cur.app?.mutants ?? []).map(mutantKey));
  for (const m of base.app?.mutants ?? []) {
    if (!curMutants.has(mutantKey(m))) weaker.push(`mutant removed or altered: ${m.name} (${m.file})`);
  }
  const baseMutants = new Set((base.app?.mutants ?? []).map(mutantKey));
  for (const m of cur.app?.mutants ?? []) if (!baseMutants.has(mutantKey(m))) notes.push(`mutant added: ${m.name}`);

  for (const k of APP_KEYS) {
    const b = base.app?.[k];
    const c = cur.app?.[k];
    if (typeof b === "string" && b.trim() && !(typeof c === "string" && c.trim())) {
      weaker.push(`app.${k} removed: the app-${k} gate would stop running`);
    }
  }
  if (base.app?.testReportsFailures !== cur.app?.testReportsFailures && base.app?.testReportsFailures !== undefined) {
    notes.push(`app.testReportsFailures changed: ${JSON.stringify(base.app?.testReportsFailures)} → ${JSON.stringify(cur.app?.testReportsFailures)}`);
  }

  const bb = base.boundary ?? {};
  const cb = cur.boundary ?? {};
  for (const t of bb.forbidden ?? []) if (!(cb.forbidden ?? []).includes(t)) weaker.push(`boundary.forbidden no longer lists ${t}`);
  for (const d of bb.pureGlobs ?? []) if (!(cb.pureGlobs ?? []).includes(d)) weaker.push(`boundary.pureGlobs no longer lists ${d}`);
  for (const s of cb.allowedFileSuffixes ?? []) if (!(bb.allowedFileSuffixes ?? []).includes(s)) weaker.push(`boundary.allowedFileSuffixes now allows ${s}`);

  const ba = base.autonomy ?? {};
  const ca = cur.autonomy ?? {};
  for (const k of ["autoMerge", "includeFactoryChanges"] as const) {
    if (ba[k] !== true && ca[k] === true) weaker.push(`autonomy.${k} loosened: ${ba[k]} → true`);
  }
  if (typeof ba.maxAttempts === "number" && !(typeof ca.maxAttempts === "number" && ca.maxAttempts <= ba.maxAttempts)) {
    weaker.push(`autonomy.maxAttempts loosened: ${ba.maxAttempts} → ${ca.maxAttempts}`);
  }
  if (typeof ba.askBelowConfidence === "number" && !(typeof ca.askBelowConfidence === "number" && ca.askBelowConfidence >= ba.askBelowConfidence)) {
    weaker.push(`autonomy.askBelowConfidence loosened: ${ba.askBelowConfidence} → ${ca.askBelowConfidence}`);
  }
  const bBudget = base.engines?.budgetUsdPerRun;
  const cBudget = cur.engines?.budgetUsdPerRun;
  if (typeof bBudget === "number" && !(typeof cBudget === "number" && cBudget <= bBudget)) {
    weaker.push(`engines.budgetUsdPerRun loosened: ${bBudget} → ${cBudget}`);
  }
  return { weaker, notes };
}

// ── workflow permissions ─────────────────────────────────────────────────────
const SCOPES = ["actions", "attestations", "checks", "contents", "deployments", "discussions", "id-token", "issues",
  "models", "packages", "pages", "pull-requests", "repository-projects", "security-events", "statuses"];
const LEVEL: Record<string, number> = { none: 0, read: 1, write: 2 };
type Perms = Record<string, number>; // scope → level; "*" is the fallback

function parsePermValue(inline: string, block: string[]): Perms {
  const v = inline.trim().replace(/^["']|["']$/g, "");
  if (v === "write-all") return { "*": 2 };
  if (v === "read-all") return { "*": 1 };
  const p: Perms = { "*": 0 };
  const pairs = v.startsWith("{") ? v.slice(1, -1).split(",") : block;
  for (const pair of pairs) {
    const m = /^\s*([a-z-]+)\s*:\s*["']?([a-z]+)["']?\s*$/.exec(pair.replace(/\s#.*$/, ""));
    if (m) p[m[1]] = LEVEL[m[2]] ?? 2;
  }
  return p;
}

/** Effective token permissions per job. A job with no block anywhere gets the repo default: assume write-all. */
export function effectivePermissions(yaml: string): Map<string, Perms> {
  const lines = yaml.split("\n");
  const indent = (l: string) => l.length - l.trimStart().length;
  const meaningful = (l: string) => l.trim() !== "" && !l.trim().startsWith("#");
  let top: Perms | null = null;
  const jobs = new Map<string, Perms | null>();
  let inJobs = false;
  let jobIndent = -1;
  let job: string | null = null;
  let jobChildIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!meaningful(l)) continue;
    const ind = indent(l);
    const t = l.trim();
    if (ind === 0) {
      inJobs = /^jobs:\s*$/.test(t);
      job = null;
      jobIndent = -1;
      if (/^permissions:/.test(t)) top = readPerm(i);
      continue;
    }
    if (!inJobs) continue;
    if (jobIndent === -1) jobIndent = ind;
    if (ind === jobIndent) {
      const m = /^([A-Za-z0-9_-]+):\s*$/.exec(t);
      job = m ? m[1] : null;
      jobChildIndent = -1;
      if (job) jobs.set(job, null);
      continue;
    }
    if (job && ind > jobIndent) {
      if (jobChildIndent === -1) jobChildIndent = ind;
      if (ind === jobChildIndent && /^permissions:/.test(t)) jobs.set(job, readPerm(i));
    }
  }
  function readPerm(i: number): Perms {
    const l = lines[i];
    const inline = l.slice(l.indexOf("permissions:") + "permissions:".length).replace(/\s#.*$/, "");
    const block: string[] = [];
    if (inline.trim() === "") {
      const base = indent(l);
      for (let j = i + 1; j < lines.length; j++) {
        if (!meaningful(lines[j])) continue;
        if (indent(lines[j]) <= base) break;
        block.push(lines[j]);
      }
    }
    return parsePermValue(inline, block);
  }
  const out = new Map<string, Perms>();
  for (const [name, p] of jobs) out.set(name, p ?? top ?? { "*": 2 });
  return out;
}

const level = (p: Perms, s: string) => p[s] ?? p["*"] ?? 0;

export function comparePermissions(file: string, base: string, cur: string): string[] {
  const b = effectivePermissions(base);
  const c = effectivePermissions(cur);
  const weaker: string[] = [];
  for (const [job, bp] of b) {
    const cp = c.get(job);
    if (!cp) continue; // job removed: fewer permissions, not more
    const scopes = new Set([...SCOPES, ...Object.keys(bp), ...Object.keys(cp)].filter((s) => s !== "*"));
    for (const s of scopes) {
      if (level(cp, s) > level(bp, s)) {
        const names = ["none", "read", "write"];
        weaker.push(`${file} job ${job}: ${s} widened ${names[level(bp, s)]} → ${names[level(cp, s)]}`);
      }
    }
  }
  return weaker;
}

// ── the gate ─────────────────────────────────────────────────────────────────
export const guardWeakening: Gate = {
  name: "guard-weakening",
  tier: "fast",
  description: "no guard is weaker than on the base branch",
  async run(ctx) {
    if (!(await git(ctx.root, ["rev-parse", "--git-dir"])).ok) {
      return { exit: 3, summary: "not a git repository: nothing to compare against", evidence: [] };
    }
    const ref = await resolveBase(ctx);
    if (!ref) {
      return { exit: 3, summary: `no ref for base ${ctx.baseRef ?? ctx.config.git?.baseBranch ?? "main"} (CI needs fetch-depth: 0)`, evidence: [] };
    }
    const weaker: string[] = [];
    const notes: string[] = [`compared working tree against ${ref}`];

    const baseCfgText = await showAt(ctx.root, ref, CONFIG_FILE);
    if (baseCfgText !== null) {
      let baseCfg: FactoryConfig;
      try { baseCfg = JSON.parse(baseCfgText); } catch {
        return { exit: 2, summary: `${CONFIG_FILE} at ${ref} is not valid JSON`, evidence: [] };
      }
      const r = compareConfig(baseCfg, ctx.config);
      weaker.push(...r.weaker);
      notes.push(...r.notes);
    }

    const bg = await baseGates(ctx.root, ref);
    if ("error" in bg) return { exit: 2, summary: bg.error, evidence: [] };
    const current = new Map(ctx.allGates.map((g) => [g.name, g.tier as string]));
    for (const [name, tier] of bg.names) {
      const now = current.get(name);
      if (now === undefined) weaker.push(`gate removed: ${name}`);
      else if (TIER_RANK[now] > TIER_RANK[tier]) notes.push(`gate ${name} moved to a slower tier: ${tier} → ${now}`);
    }
    for (const name of current.keys()) if (!bg.names.has(name)) notes.push(`gate added: ${name}`);

    const wfDir = ".github/workflows";
    const ls = await git(ctx.root, ["ls-tree", "--name-only", `${ref}:${wfDir}`]);
    if (ls.ok) {
      for (const name of ls.out.split("\n").filter((n) => /\.ya?ml$/.test(n))) {
        const rel = `${wfDir}/${name}`;
        const baseText = await showAt(ctx.root, ref, rel);
        const curPath = path.join(ctx.root, rel);
        if (baseText === null || !fs.existsSync(curPath)) continue;
        weaker.push(...comparePermissions(rel, baseText, fs.readFileSync(curPath, "utf8")));
      }
    }

    if (weaker.length) {
      return { exit: 1, summary: `${weaker.length} guard(s) weaker than on ${ref}`, evidence: [...weaker, ...notes] };
    }
    return { exit: 0, summary: `no guard weaker than on ${ref}`, evidence: notes };
  },
};
