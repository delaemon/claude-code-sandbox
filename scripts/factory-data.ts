// The `factory-data` branch: where learned data (decisions, reports, raw
// telemetry from sessions and CI) accumulates without churning main.
//
//   node scripts/factory-data.ts pull <path>...          copy paths from origin/factory-data into the working tree
//   node scripts/factory-data.ts push -m MSG <path>...   commit paths from the working tree onto factory-data and push
//
// `pull` merges directories file by file: a file that exists in both places
// keeps the longer copy when either is a .jsonl (append-only logs only grow),
// otherwise the branch's copy wins. A branch that does not exist yet is not an
// error for `pull` (nothing to fetch); for `push` it is created as an orphan.
// Any git failure exits 2 — never a quiet "nothing to do".
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BRANCH = process.env.FACTORY_DATA_BRANCH ?? "factory-data";
const REMOTE = process.env.FACTORY_DATA_REMOTE ?? "origin";

function git(args: string[], cwd = process.cwd()): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 512 * 1024 * 1024 });
}
function tryGit(args: string[], cwd = process.cwd()): string | null {
  try { return git(args, cwd); } catch { return null; }
}

function fetchBranch(): boolean {
  // ls-remote distinguishes "no such branch" (empty) from "cannot reach remote" (throws).
  const remote = git(["ls-remote", "--heads", REMOTE, BRANCH]).trim();
  if (!remote) return false;
  git(["fetch", "--no-tags", REMOTE, `+refs/heads/${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}`]);
  return true;
}

function pull(paths: string[]): void {
  if (!fetchBranch()) { console.log(`${REMOTE}/${BRANCH} does not exist yet: nothing to pull`); return; }
  const ref = `${REMOTE}/${BRANCH}`;
  let n = 0;
  for (const p of paths) {
    const files = git(["ls-tree", "-r", "--name-only", ref, "--", p]).split("\n").filter(Boolean);
    for (const f of files) {
      const body = execFileSync("git", ["show", `${ref}:${f}`], { maxBuffer: 512 * 1024 * 1024 });
      const dst = path.resolve(f);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (f.endsWith(".jsonl") && fs.existsSync(dst) && fs.statSync(dst).size >= body.length) continue;
      fs.writeFileSync(dst, body);
      n++;
    }
  }
  console.log(`pulled ${n} file(s) from ${ref}`);
}

function push(message: string, paths: string[]): void {
  const exists = fetchBranch();
  const top = git(["rev-parse", "--show-toplevel"]).trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-data-"));
  const wt = path.join(tmp, "wt");
  try {
    if (exists) git(["worktree", "add", "--detach", wt, `${REMOTE}/${BRANCH}`], top);
    else {
      git(["worktree", "add", "--detach", wt], top);
      git(["checkout", "--orphan", BRANCH], wt);
      tryGit(["rm", "-rf", "--quiet", "."], wt);
    }
    for (const p of paths) {
      const src = path.join(top, p);
      if (!fs.existsSync(src)) { console.log(`skip ${p}: not present`); continue; }
      fs.cpSync(src, path.join(wt, p), { recursive: true, force: true });
      git(["add", "-f", "--", p], wt);
    }
    if (!git(["status", "--porcelain"], wt).trim()) { console.log("factory-data: nothing changed"); return; }
    git(["-c", "user.name=factory-bot", "-c", "user.email=factory-bot@users.noreply.github.com", "commit", "-q", "-m", message], wt);
    // Two writers (improve, learn) share the branch; their concurrency group
    // serialises them, so a rejected push here is a real failure, not a race to retry.
    git(["push", REMOTE, `HEAD:refs/heads/${BRANCH}`], wt);
    console.log(`pushed to ${REMOTE}/${BRANCH}`);
  } finally {
    tryGit(["worktree", "remove", "--force", wt], top);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "pull" && rest.length) { pull(rest); return 0; }
    if (cmd === "push") {
      const i = rest.indexOf("-m");
      if (i === -1 || !rest[i + 1]) throw new Error("push needs -m MESSAGE");
      const message = rest[i + 1];
      const paths = rest.filter((_, j) => j !== i && j !== i + 1);
      if (!paths.length) throw new Error("push needs at least one path");
      push(message, paths);
      return 0;
    }
    console.error("usage: factory-data.ts pull <path>... | push -m MSG <path>...");
    return 2;
  } catch (e) {
    const err = e as { message: string; stderr?: string };
    console.error(`factory-data: ${err.message}${err.stderr ? `\n${err.stderr}` : ""}`);
    return 2;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
