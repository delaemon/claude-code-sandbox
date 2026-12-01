// Should this factory pull request be merged without a human?
//
// Pure: everything it needs is passed in (no clock, no network), so the whole
// policy is testable and the workflow only gathers facts and acts on the answer.
//
// The verdict comes from a PR comment holding a fenced ```sff-verdict JSON
// block, posted by the Claude Code session that reviewed the change. Only a
// comment by a trusted author counts (the repository owner or the account that
// opened the PR): anyone can comment, and a forged "approve" from a stranger
// must not merge anything.
//
// Three answers:
//   merge        — every condition holds; merge exactly `headSha`
//   wait         — not decidable yet (no verdict, CI still running); do nothing
//   needs-human  — a condition failed; label needs-human with the reasons
import type { FactoryConfig } from "./types.ts";

export interface PrComment { author: string; body: string; createdAt: string }
export interface CheckRun { name: string; status: string; conclusion: string | null }

export interface MergeFacts {
  config: FactoryConfig;
  pr: {
    number: number;
    author: string;
    headSha: string;
    headRef: string;
    /** ISO time of the head commit; a verdict older than it reviewed different code. */
    headCommittedAt?: string;
    draft?: boolean;
    state?: string;
    labels: string[];
    files: string[];
  };
  repoOwner: string;
  comments: PrComment[];
  checks: CheckRun[];
  /** Check names to disregard (this workflow's own job). */
  ignoreChecks?: string[];
}

export interface Verdict {
  verdict: "approve" | "request_changes";
  risk: "low" | "medium" | "high";
  run_id: string;
  engine: string;
}

export interface MergeDecision {
  action: "merge" | "wait" | "needs-human";
  reasons: string[];
  verdict: Verdict | null;
}

const FENCE = /```sff-verdict[^\S\n]*\n([\s\S]*?)\n?```/;

/** The sff-verdict block in a comment, or a string saying why it is unusable, or null if there is none. */
export function parseVerdict(body: string): Verdict | string | null {
  const m = FENCE.exec(body);
  if (!m) return null;
  let v: Partial<Verdict>;
  try { v = JSON.parse(m[1]); } catch { return "sff-verdict block is not valid JSON"; }
  if (v.verdict !== "approve" && v.verdict !== "request_changes") return `unknown verdict ${JSON.stringify(v.verdict)}`;
  if (v.risk !== "low" && v.risk !== "medium" && v.risk !== "high") return `unknown risk ${JSON.stringify(v.risk)}`;
  if (typeof v.engine !== "string" || !v.engine) return "verdict names no engine";
  if (typeof v.run_id !== "string" || !v.run_id) return "verdict names no run_id";
  return v as Verdict;
}

const sameUser = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const OK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

export function decide(f: MergeFacts): MergeDecision {
  const trusted = (who: string) => sameUser(who, f.repoOwner) || sameUser(who, f.pr.author);
  // Latest trusted comment carrying a verdict block wins.
  const candidates = f.comments
    .filter((c) => FENCE.test(c.body) && trusted(c.author))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const latest = candidates.at(-1);

  if (f.pr.state && f.pr.state !== "open") return { action: "wait", reasons: [`PR is ${f.pr.state}`], verdict: null };
  if (!latest) return { action: "wait", reasons: ["no sff-verdict comment from a trusted author yet"], verdict: null };
  const parsed = parseVerdict(latest.body);
  if (typeof parsed === "string" || parsed === null) {
    return { action: "needs-human", reasons: [`latest verdict is unusable: ${parsed ?? "no block"}`], verdict: null };
  }
  const v = parsed;
  if (f.pr.headCommittedAt && Date.parse(latest.createdAt) < Date.parse(f.pr.headCommittedAt)) {
    return { action: "wait", reasons: ["the latest verdict predates the head commit: it reviewed different code"], verdict: v };
  }

  // Checks: any failure is a human's problem; anything unfinished means wait.
  const ignore = new Set(f.ignoreChecks ?? []);
  const checks = f.checks.filter((c) => !ignore.has(c.name));
  const failed = checks.filter((c) => c.status === "completed" && !OK_CONCLUSIONS.has(c.conclusion ?? ""));
  const pending = checks.filter((c) => c.status !== "completed");

  const reasons: string[] = [];
  if (v.verdict !== "approve") reasons.push("reviewer requested changes");
  if (v.engine === "fake") reasons.push("verdict came from the fake engine — never a real review");
  if (failed.length) reasons.push(`CI not green: ${failed.map((c) => `${c.name}=${c.conclusion}`).join(", ")}`);
  const a = f.config.autonomy ?? {};
  if (a.autoMerge !== true) reasons.push("autonomy.autoMerge is not enabled");
  // Absent means the safe default: high risk needs a human.
  if (v.risk === "high" && a.highRiskRequiresHuman !== false) reasons.push("risk is high and autonomy.highRiskRequiresHuman is set");
  if (a.includeFactoryChanges !== true) {
    const appDir = f.config.app?.dir;
    const outside = f.pr.files.filter((p) => !appDir || !(p === appDir || p.startsWith(appDir.replace(/\/?$/, "/"))));
    if (outside.length) reasons.push(`touches files outside the app and autonomy.includeFactoryChanges is off: ${outside.slice(0, 5).join(", ")}`);
  }
  if (f.pr.draft) reasons.push("PR is a draft");
  if (f.pr.labels.includes("needs-human")) reasons.push("already labelled needs-human: a person must clear it");
  if (reasons.length) return { action: "needs-human", reasons, verdict: v };

  if (checks.length === 0) return { action: "wait", reasons: ["no CI checks have reported on the head commit yet"], verdict: v };
  if (pending.length) return { action: "wait", reasons: [`CI still running: ${pending.map((c) => c.name).join(", ")}`], verdict: v };
  return { action: "merge", reasons: [`approved (${v.risk} risk, run ${v.run_id}) and CI green`], verdict: v };
}
