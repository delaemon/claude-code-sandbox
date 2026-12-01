// Gathers the facts merge-decision.ts needs from GitHub, and acts on its answer.
//
//   node factory/src/gates/merge-cli.ts (--pr N | --sha SHA) [--repo owner/name]
//        [--ignore-check NAME]... [--dry-run]
//
// Needs `gh` and GH_TOKEN. Exit 0 when it decided (merge, wait or needs-human
// all count), 2 when it could not look — a failed API call is never a "wait".
import fs from "node:fs";
import { parseArgs } from "node:util";
import { findRoot, loadConfig } from "./config.ts";
import { run } from "./exec.ts";
import { decide, type CheckRun, type MergeDecision, type PrComment } from "./merge-decision.ts";

const BRANCH_PREFIX = "factory/";

class ApiError extends Error {}

async function gh(args: string[]): Promise<string> {
  const r = await run("gh", ["api", ...args], process.cwd(), 120_000);
  if (r.code !== 0) throw new ApiError(`gh api ${args.join(" ")} failed: ${r.output.trim().slice(0, 500)}`);
  return r.output;
}
const ghJson = async <T>(args: string[]): Promise<T> => JSON.parse(await gh(args)) as T;
const ghLines = async <T>(args: string[]): Promise<T[]> =>
  (await gh(args)).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T);

interface PullJson {
  number: number; state: string; draft: boolean;
  user: { login: string }; head: { sha: string; ref: string };
  labels: { name: string }[]; base: { repo: { owner: { login: string } } };
}

async function decideFor(repo: string, n: number, ignore: string[]): Promise<{ d: MergeDecision; pr: PullJson } | null> {
  const pr = await ghJson<PullJson>([`repos/${repo}/pulls/${n}`]);
  if (!pr.head.ref.startsWith(BRANCH_PREFIX)) {
    console.log(`#${n}: head ${pr.head.ref} is not a ${BRANCH_PREFIX}* branch — not the factory's to merge`);
    return null;
  }
  const root = findRoot(process.cwd());
  if (!root) throw new ApiError("no factory.config.json: cannot read the autonomy policy");
  const [files, comments, checks, commit] = await Promise.all([
    ghLines<string>(["--paginate", `repos/${repo}/pulls/${n}/files`, "--jq", ".[] | .filename | @json"]),
    ghLines<PrComment>(["--paginate", `repos/${repo}/issues/${n}/comments`, "--jq", ".[] | {author: .user.login, body: .body, createdAt: .created_at}"]),
    ghLines<CheckRun>(["--paginate", `repos/${repo}/commits/${pr.head.sha}/check-runs`, "--jq", ".check_runs[] | {name, status, conclusion}"]),
    ghJson<{ commit: { committer: { date: string } } }>([`repos/${repo}/commits/${pr.head.sha}`]),
  ]);
  const d = decide({
    config: loadConfig(root),
    pr: {
      number: n, author: pr.user.login, headSha: pr.head.sha, headRef: pr.head.ref,
      headCommittedAt: commit.commit.committer.date, draft: pr.draft, state: pr.state,
      labels: pr.labels.map((l) => l.name), files,
    },
    repoOwner: pr.base.repo.owner.login,
    comments, checks, ignoreChecks: ignore,
  });
  return { d, pr };
}

function summary(line: string): void {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
}

/**
 * Prefer native auto-merge when the repository allows it: GitHub then waits
 * for the required checks itself, pinned to the decided head commit. If the
 * setting is off, or enabling fails (e.g. the PR is already mergeable, which
 * GitHub refuses as "clean status"), merge directly with the SHA pinned so a
 * later push cannot sneak in.
 */
async function merge(repo: string, pr: PullJson): Promise<string> {
  let allow = false;
  try {
    allow = (await ghJson<{ allow_auto_merge?: boolean }>([`repos/${repo}`])).allow_auto_merge === true;
  } catch (e) {
    console.log(`could not read allow_auto_merge (${(e as Error).message}); using a direct merge`);
  }
  if (allow) {
    const r = await run("gh", ["pr", "merge", String(pr.number), "--repo", repo, "--auto", "--squash", "--match-head-commit", pr.head.sha], process.cwd(), 120_000);
    if (r.code === 0) return `native auto-merge enabled (squash, head ${pr.head.sha})`;
    console.log(`enabling auto-merge failed, falling back to a direct merge: ${r.output.trim().slice(0, 300)}`);
  }
  await gh(["-X", "PUT", `repos/${repo}/pulls/${pr.number}/merge`, "-f", "merge_method=squash", "-f", `sha=${pr.head.sha}`]);
  return `direct PUT pulls/${pr.number}/merge (squash, sha ${pr.head.sha})${allow ? " after auto-merge failed" : " (allow_auto_merge is off)"}`;
}

async function act(repo: string, pr: PullJson, d: MergeDecision, dry: boolean): Promise<void> {
  summary(`#${pr.number}: ${d.action} — ${d.reasons.join("; ")}`);
  if (dry || d.action === "wait") return;
  if (d.action === "merge") {
    const how = await merge(repo, pr);
    summary(`#${pr.number}: merge path used — ${how}`);
    return;
  }
  if (pr.labels.some((l) => l.name === "needs-human")) return; // already asked; do not repeat on every event
  await gh(["-X", "POST", `repos/${repo}/issues/${pr.number}/labels`, "-f", "labels[]=needs-human"]);
  const body = ["**Factory auto-merge declined — a human is needed.**", "", ...d.reasons.map((r) => `- ${r}`)].join("\n");
  await gh(["-X", "POST", `repos/${repo}/issues/${pr.number}/comments`, "-f", `body=${body}`]);
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: {
    pr: { type: "string" }, sha: { type: "string" }, repo: { type: "string" },
    "ignore-check": { type: "string", multiple: true }, "dry-run": { type: "boolean", default: false },
  } });
  const repo = values.repo ?? process.env.GITHUB_REPOSITORY;
  if (!repo) { console.error("merge: --repo or GITHUB_REPOSITORY is required"); return 2; }
  try {
    let numbers: number[];
    if (values.pr) numbers = [Number(values.pr)];
    else if (values.sha) numbers = await ghLines<number>([`repos/${repo}/commits/${values.sha}/pulls`, "--jq", ".[] | select(.state == \"open\") | .number"]);
    else { console.error("merge: --pr or --sha is required"); return 2; }
    if (numbers.some((n) => !Number.isInteger(n) || n <= 0)) { console.error("merge: bad PR number"); return 2; }
    if (!numbers.length) console.log("no open pull request for that commit");
    for (const n of numbers) {
      const r = await decideFor(repo, n, values["ignore-check"] ?? []);
      if (r) await act(repo, r.pr, r.d, values["dry-run"]!);
    }
    return 0;
  } catch (e) {
    console.error(`merge: could not look: ${(e as Error).message}`);
    return 2;
  }
}

if (import.meta.main) main(process.argv.slice(2)).then((c) => process.exit(c));
