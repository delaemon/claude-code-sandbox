// No .env file and no key-looking string, staged or tracked.
//
// Staged content is checked so a pre-commit run catches a key before it lands;
// tracked files are checked so CI (where nothing is staged) still looks.
import fs from "node:fs";
import path from "node:path";
import { run } from "../exec.ts";
import type { Gate } from "../types.ts";

export const KEY_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "Anthropic API key", re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "OpenAI-style key", re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/ },
  { name: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
];

/** `.env`, `.env.local`, `x/.env.production` — but not `.env.example` / `.env.sample` / `.env.template`. */
export function isEnvFile(rel: string): boolean {
  const base = path.posix.basename(rel);
  if (!/^\.env(\..+)?$/.test(base)) return false;
  return !/\.(example|sample|template|dist)$/.test(base);
}

export function findKeys(text: string): { line: number; name: string }[] {
  const hits: { line: number; name: string }[] = [];
  text.split("\n").forEach((l, i) => {
    for (const p of KEY_PATTERNS) if (p.re.test(l)) hits.push({ line: i + 1, name: p.name });
  });
  return hits;
}

export const secrets: Gate = {
  name: "secrets",
  tier: "fast",
  description: "no .env file or key-looking string is staged or tracked",
  async run(ctx) {
    const tracked = await run("git", ["ls-files", "-z"], ctx.root, 60_000);
    if (tracked.code !== 0) return { exit: 3, summary: "not a git repository: nothing staged to inspect", evidence: [] };
    const staged = await run("git", ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"], ctx.root, 60_000);
    if (staged.code !== 0) return { exit: 2, summary: "git diff --cached failed", evidence: [staged.output.trim()] };

    const findings: string[] = [];
    const stagedFiles = staged.output.split("\0").filter(Boolean);
    const files = new Set([...tracked.output.split("\0").filter(Boolean), ...stagedFiles]);
    for (const rel of files) {
      if (isEnvFile(rel)) findings.push(`${rel}: an env file is ${stagedFiles.includes(rel) ? "staged" : "tracked"}`);
    }
    // Staged blobs: what would be committed, which may differ from the working tree.
    for (const rel of stagedFiles) {
      const blob = await run("git", ["show", `:${rel}`], ctx.root, 60_000);
      if (blob.code !== 0 || blob.output.includes("\0")) continue;
      for (const h of findKeys(blob.output)) findings.push(`${rel}:${h.line}: ${h.name} (staged)`);
    }
    for (const rel of files) {
      if (stagedFiles.includes(rel)) continue;
      const abs = path.join(ctx.root, rel);
      let st: fs.Stats;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile() || st.size > 2_000_000) continue;
      const text = fs.readFileSync(abs, "utf8");
      if (text.includes("\0")) continue;
      for (const h of findKeys(text)) findings.push(`${rel}:${h.line}: ${h.name}`);
    }
    if (findings.length) return { exit: 1, summary: `${findings.length} secret-looking finding(s)`, evidence: findings };
    return { exit: 0, summary: `${files.size} file(s) clean`, evidence: [] };
  },
};
